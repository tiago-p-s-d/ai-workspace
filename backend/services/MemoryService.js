const crypto = require('crypto');
const db = require('../db');
const externalLlmService = require('./ExternalLlmService');

const VALID_CATEGORIES = new Set([
  'identity',
  'career',
  'goal',
  'tech_stack',
  'preference',
  'project',
  'constraint'
]);

const FAST_FACT_RULES = [
  {
    category: 'identity',
    key: 'user_name',
    isPinned: true,
    regex: /\b(?:me chamo|meu nome [ée]|my name is|i am called)\s+([A-Za-zÀ-ÖØ-öø-ÿ]{2,40}(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ]{2,40})?)/i,
    format: (m) => `Nome do usuário: ${m[1].trim()}`
  },
  {
    category: 'goal',
    key: 'active_objective',
    isPinned: false,
    regex: /\b(?:quero|gostaria de|preciso|meu objetivo [ée]|estou tentando|i want to|my goal is)\s+([^.!?\n]{6,160})/i,
    format: (m) => `Objetivo mencionado: ${m[0].trim()}`
  },
  {
    category: 'career',
    key: 'current_role',
    isPinned: false,
    regex: /\b(?:trabalho como|atuo como|sou desenvolvedor(?:a)?|sou engenheiro(?:a)?|i work as)\s+([^.!?\n]{4,140})/i,
    format: (m) => `Atuação profissional: ${m[0].trim()}`
  },
  {
    category: 'tech_stack',
    key: 'preferred_stack',
    isPinned: false,
    regex: /\b(?:minha stack [ée]|uso|utilizo|desenvolvo com|trabalho com)\s+([^.!?\n]{4,140})/i,
    format: (m) => `Stack/ferramentas citadas: ${m[0].trim()}`
  },
  {
    category: 'preference',
    key: 'response_preference',
    isPinned: false,
    regex: /\b(?:prefiro respostas|sempre responda|responda sempre)\s+([^.!?\n]{4,140})/i,
    format: (m) => `Preferência do usuário: ${m[0].trim()}`
  }
];

const CONSOLIDATION_ELIGIBILITY_REGEX =
  /\b(me chamo|meu nome|my name|trabalho|atuo|sou |quero |preciso |objetivo|curr[ií]culo|resume|stack|uso |utilizo|prefiro|sempre |projeto|moro em|estudo )\b/i;

const PROFILE_DOC_REGEX =
  /\b(curr[ií]culo|curriculum|resume|cv|perfil|sobre|experi[eê]ncia|educa[cç][aã]o|skills)\b/i;

class MemoryService {
  constructor() {
    this.activeUserStreams = 0;
    this.activeBgController = null;
    this.queue = [];
    this.isProcessingQueue = false;
  }

  estimateTokens(text) {
    return Math.ceil((text || '').length / 3.5) + 6;
  }

  stripUntrustedBlocks(text) {
    return String(text || '')
      .replace(/<attachment\s+[^>]*>[\s\S]*?<\/attachment>/gi, '')
      .replace(/```[\s\S]*?```/g, '')
      .trim();
  }

  sanitizeValue(value) {
    return String(value || '')
      .replace(/<\/?(?:system|user_profile_memory|knowledge_context|attachment)[^>]*>/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 580);
  }

  normalizeKey(rawKey, fallbackPrefix = 'fact') {
    const slug = String(rawKey || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 90);

    if (slug) return slug;
    return `${fallbackPrefix}_${crypto.randomBytes(4).toString('hex')}`;
  }

  markStreamStart() {
    this.activeUserStreams++;
    this.preemptActiveJob();
  }

  markStreamEnd() {
    this.activeUserStreams = Math.max(0, this.activeUserStreams - 1);
    if (this.activeUserStreams === 0 && this.queue.length > 0 && !this.isProcessingQueue) {
      setImmediate(() => this.drainQueue());
    }
  }

  preemptActiveJob() {
    if (this.activeBgController) {
      this.activeBgController.abort();
      this.activeBgController = null;
    }
  }

  /**
   * Faz UPSERT de memória para o user_id, preservando registros 'manual' contra sobrescrita automática.
   */
  async upsertMemory({
    userId,
    category = 'preference',
    memoryKey,
    memoryValue,
    confidence = 0.9,
    sourceType = 'chat_auto',
    sourceChatId = null,
    sourceDocumentId = null,
    isPinned = false
  }) {
    const safeCategory = VALID_CATEGORIES.has(category) ? category : 'preference';
    const safeKey = this.normalizeKey(memoryKey, safeCategory);
    const safeValue = this.sanitizeValue(memoryValue);

    if (!safeValue) return null;

    const existing = await db('user_memories')
      .where({ user_id: userId, category: safeCategory, memory_key: safeKey })
      .first();

    if (existing) {
      if (existing.source_type === 'manual' && sourceType !== 'manual') {
        return existing;
      }

      await db('user_memories')
        .where({ id: existing.id, user_id: userId })
        .update({
          memory_value: safeValue,
          confidence,
          source_type: sourceType,
          source_chat_id: sourceChatId || existing.source_chat_id,
          source_document_id: sourceDocumentId || existing.source_document_id,
          is_pinned: isPinned || existing.is_pinned,
          is_active: true,
          last_confirmed_at: db.fn.now(),
          updated_at: db.fn.now()
        });

      return this.getMemoryById(existing.id, userId);
    }

    const [id] = await db('user_memories').insert({
      user_id: userId,
      category: safeCategory,
      memory_key: safeKey,
      memory_value: safeValue,
      confidence,
      source_type: sourceType,
      source_chat_id: sourceChatId,
      source_document_id: sourceDocumentId,
      is_pinned: Boolean(isPinned || safeCategory === 'identity' || sourceType === 'manual'),
      is_active: true
    });

    return this.getMemoryById(id, userId);
  }

  async getMemoryById(memoryId, userId) {
    const row = await db('user_memories')
      .select(
        'id',
        'user_id as userId',
        'category',
        'memory_key as memoryKey',
        'memory_value as memoryValue',
        'confidence',
        'source_type as sourceType',
        'source_chat_id as sourceChatId',
        'source_document_id as sourceDocumentId',
        'is_pinned as isPinned',
        'is_active as isActive',
        'last_confirmed_at as lastConfirmedAt',
        'created_at as createdAt',
        'updated_at as updatedAt'
      )
      .where({ id: memoryId, user_id: userId })
      .first();

    if (!row) throw new Error('MEMORY_NOT_FOUND');
    return row;
  }

  /**
   * Camada 1: Extração instantânea (< 5ms) de fatos explícitos da fala do usuário.
   * Ignora blocos <attachment> para prevenir Memory Poisoning por arquivos externos.
   */
  async extractAndSaveFastFacts(userId, chatId, rawUserMessage) {
    const cleanText = this.stripUntrustedBlocks(rawUserMessage);
    if (!cleanText) return [];

    const saved = [];
    for (const rule of FAST_FACT_RULES) {
      const match = cleanText.match(rule.regex);
      if (!match) continue;

      const value = rule.format(match);
      const row = await this.upsertMemory({
        userId,
        category: rule.category,
        memoryKey: rule.key,
        memoryValue: value,
        confidence: 0.92,
        sourceType: 'chat_auto',
        sourceChatId: chatId,
        isPinned: rule.isPinned
      });
      if (row) saved.push(row);
    }
    return saved;
  }

  /**
   * Recupera memórias ativas do usuário dentro do orçamento de tokens (default 280 tokens).
   */
  async getRelevantMemories(userId, maxTokens = 280) {
    const rows = await db('user_memories')
      .select(
        'id',
        'category',
        'memory_key as memoryKey',
        'memory_value as memoryValue',
        'is_pinned as isPinned'
      )
      .where({ user_id: userId, is_active: true })
      .orderBy('is_pinned', 'desc')
      .orderBy('last_confirmed_at', 'desc')
      .orderBy('id', 'desc')
      .limit(30);

    const selected = [];
    let usedTokens = 0;

    for (const row of rows) {
      const line = `- [${row.category}] ${row.memoryValue}`;
      const lineTokens = this.estimateTokens(line);
      if (selected.length > 0 && usedTokens + lineTokens > maxTokens) break;
      selected.push(row);
      usedTokens += lineTokens;
    }

    return selected;
  }

  enqueueConsolidation({ userId, chatId, rawUserMessage, model }) {
    if (process.env.MEMORY_EXTRACTION_ENABLED === 'false') return;
    const cleanText = this.stripUntrustedBlocks(rawUserMessage);
    if (cleanText.length < 8 || !CONSOLIDATION_ELIGIBILITY_REGEX.test(cleanText)) return;

    this.queue.push({
      kind: 'chat',
      userId,
      chatId,
      text: cleanText.slice(0, 1500),
      model
    });

    if (this.activeUserStreams === 0 && !this.isProcessingQueue) {
      setImmediate(() => this.drainQueue());
    }
  }

  enqueueDocumentProfileExtraction({ userId, documentId, fileName, rawText, model }) {
    if (process.env.MEMORY_EXTRACTION_ENABLED === 'false') return;
    const sample = String(rawText || '').slice(0, 2200);
    if (!PROFILE_DOC_REGEX.test(fileName || '') && !PROFILE_DOC_REGEX.test(sample.slice(0, 400))) {
      return;
    }

    this.queue.push({
      kind: 'document',
      userId,
      documentId,
      fileName,
      text: sample,
      model
    });

    if (this.activeUserStreams === 0 && !this.isProcessingQueue) {
      setImmediate(() => this.drainQueue());
    }
  }

  async drainQueue() {
    if (this.isProcessingQueue || this.activeUserStreams > 0 || this.queue.length === 0) return;
    this.isProcessingQueue = true;

    try {
      while (this.queue.length > 0 && this.activeUserStreams === 0) {
        const job = this.queue.shift();
        const controller = new AbortController();
        this.activeBgController = controller;

        try {
          await this.runConsolidationJob(job, controller.signal);
        } catch (err) {
          if (err.name === 'AbortError' || controller.signal.aborted) {
            // Preemptado por um chat ao vivo: devolve para a fila e cede a GPU
            this.queue.unshift(job);
            break;
          }
          console.warn('[Memory Consolidation] Ignorando erro em background:', err.message);
        } finally {
          if (this.activeBgController === controller) {
            this.activeBgController = null;
          }
        }
      }
    } finally {
      this.isProcessingQueue = false;
    }
  }

  async runConsolidationJob(job, signal) {
    const model =
      (job.model && !externalLlmService.parseExternalModel(job.model) ? job.model : null) ||
      process.env.OLLAMA_MODEL ||
      'qwen2.5-coder:7b';
    const ollamaUrl = (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/+$/, '');

    const prompt = [
      'Extraia APENAS fatos pessoais, profissionais, objetivos ou preferências duráveis do usuário.',
      'Responda SOMENTE com JSON válido no formato: {"facts":[{"category":"identity|career|goal|tech_stack|preference|project|constraint","key":"slug_snake_case","value":"fato curto em português"}]}.',
      'Se não houver fatos duráveis novos, responda {"facts":[]}.',
      `Texto (${job.kind}):\n${job.text}`
    ].join('\n\n');

    const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
    const res = await fetch(`${ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: combinedSignal,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        format: 'json',
        keep_alive: process.env.OLLAMA_KEEP_ALIVE || '10m',
        options: { num_ctx: 2048, num_predict: 256, temperature: 0.1 }
      })
    });

    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const rawContent = data?.message?.content;
    if (!rawContent) return;

    let parsed;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      return;
    }

    const facts = Array.isArray(parsed?.facts) ? parsed.facts.slice(0, 6) : [];
    for (const fact of facts) {
      if (!fact?.value || !fact?.category) continue;
      await this.upsertMemory({
        userId: job.userId,
        category: fact.category,
        memoryKey: fact.key || fact.category,
        memoryValue: fact.value,
        confidence: 0.85,
        sourceType: job.kind === 'document' ? 'document_auto' : 'chat_auto',
        sourceChatId: job.chatId || null,
        sourceDocumentId: job.documentId || null,
        isPinned: fact.category === 'identity'
      });
    }
  }

  async listMemories(userId) {
    return db('user_memories')
      .select(
        'id',
        'category',
        'memory_key as memoryKey',
        'memory_value as memoryValue',
        'confidence',
        'source_type as sourceType',
        'is_pinned as isPinned',
        'is_active as isActive',
        'updated_at as updatedAt'
      )
      .where({ user_id: userId })
      .orderBy('is_pinned', 'desc')
      .orderBy('updated_at', 'desc');
  }

  async createManualMemory(userId, { category = 'preference', memoryKey, memoryValue, isPinned = true }) {
    return this.upsertMemory({
      userId,
      category,
      memoryKey: memoryKey || `manual_${crypto.randomBytes(4).toString('hex')}`,
      memoryValue,
      confidence: 1.0,
      sourceType: 'manual',
      isPinned
    });
  }

  async updateMemory(memoryId, userId, patch = {}) {
    const existing = await db('user_memories').where({ id: memoryId, user_id: userId }).first();
    if (!existing) throw new Error('MEMORY_NOT_FOUND');

    const updates = { updated_at: db.fn.now() };
    if (typeof patch.memoryValue === 'string' && patch.memoryValue.trim()) {
      updates.memory_value = this.sanitizeValue(patch.memoryValue);
      updates.source_type = 'manual';
    }
    if (typeof patch.category === 'string' && VALID_CATEGORIES.has(patch.category)) {
      updates.category = patch.category;
    }
    if (typeof patch.isActive === 'boolean') {
      updates.is_active = patch.isActive;
    }
    if (typeof patch.isPinned === 'boolean') {
      updates.is_pinned = patch.isPinned;
    }

    await db('user_memories').where({ id: memoryId, user_id: userId }).update(updates);
    return this.getMemoryById(memoryId, userId);
  }

  async deleteMemory(memoryId, userId) {
    const deleted = await db('user_memories').where({ id: memoryId, user_id: userId }).del();
    if (!deleted) throw new Error('MEMORY_NOT_FOUND');
    return true;
  }
}

module.exports = new MemoryService();
