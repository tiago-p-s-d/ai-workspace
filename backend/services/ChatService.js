const crypto = require('crypto');
const db = require('../db');
const ragService = require('./RagService');
const externalLlmService = require('./ExternalLlmService');
const memoryService = require('./MemoryService');
const contextBudget = require('./ContextBudgetService');

/**
 * Service responsible for chat, messages database operations, context memory management, and Ollama integration.
 */
class ChatService {
  // Streams SSE em andamento, por `${userId}:${chatId}`, para suportar parada explícita do usuário
  activeStreams = new Map();

  getOllamaUrl() {
    return (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/+$/, '');
  }

  /**
   * 1. Lists all models currently installed locally in Ollama plus any configured free external APIs.
   */
  async getInstalledModels() {
    const externalModels = await externalLlmService.getAvailableExternalModels();
    const OLLAMA_URL = this.getOllamaUrl();

    try {
      const res = await fetch(`${OLLAMA_URL}/api/tags`, {
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) {
        throw new Error(`OLLAMA_HTTP_${res.status}`);
      }

      const data = await res.json();
      const localModels = (data.models || []).map((m) => ({
        name: m.name,
        size: (m.size / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
      }));
      return [...localModels, ...externalModels];
    } catch (error) {
      if (externalModels.length > 0) {
        console.warn('Ollama unavailable, returning configured external API models only.');
        return externalModels;
      }
      console.error('Error fetching installed Ollama models:', error.message);
      const err = new Error('OLLAMA_UNAVAILABLE');
      err.cause = error;
      throw err;
    }
  }

  /**
   * Compara nomes de modelos Ollama ignorando a tag implícita ":latest".
   */
  isSameModel(a, b) {
    const normalize = (name) => String(name || '').replace(/:latest$/i, '').toLowerCase();
    return normalize(a) === normalize(b);
  }

  /**
   * 2. Unloads only OTHER generative models from VRAM, keeping targetModel and the embedding model warm.
   */
  async ensureTargetModelReady(targetModel) {
    const OLLAMA_URL = this.getOllamaUrl();
    const embedModel = process.env.OLLAMA_EMBED_MODEL || 'granite-embedding:278m';
    try {
      const res = await fetch(`${OLLAMA_URL}/api/ps`, {
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return;

      const data = await res.json();
      if (Array.isArray(data.models) && data.models.length > 0) {
        for (const runningModel of data.models) {
          if (
            !this.isSameModel(runningModel.name, targetModel) &&
            !this.isSameModel(runningModel.name, embedModel)
          ) {
            await fetch(`${OLLAMA_URL}/api/generate`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: runningModel.name, keep_alive: 0 }),
              signal: AbortSignal.timeout(10000)
            });
          }
        }
      }
    } catch (error) {
      console.warn('Warning: Could not inspect/unload active models from VRAM:', error.message);
    }
  }

  estimateTokens(text) {
    return contextBudget.estimateTokens(text);
  }

  stripAttachmentBodiesForPreview(text) {
    return contextBudget.stripAttachmentBodiesForPreview(text);
  }

  extractSessionMemoryAnchor(evictedMessages, maxAnchorTokens = 320) {
    return contextBudget.extractSessionMemoryAnchor(evictedMessages, maxAnchorTokens);
  }

  buildBoundedContext(messagesHistory, selectedModel, systemPrompt, options = {}) {
    return contextBudget.buildBoundedContext(messagesHistory, selectedModel, systemPrompt, options);
  }

  getSamplingOptions(contextPlan) {
    return contextBudget.getSamplingOptions(contextPlan);
  }

  /**
   * 3. Non-streaming Ollama completion (kept for REST compatibility).
   */
  async getOllamaResponse(messagesHistory, selectedModel, systemPrompt) {
    const OLLAMA_URL = this.getOllamaUrl();
    const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '10m';
    const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 180000;

    const plan = this.buildBoundedContext(messagesHistory, selectedModel, systemPrompt);
    await this.ensureTargetModelReady(plan.model);

    let response;
    try {
      response = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        body: JSON.stringify({
          model: plan.model,
          messages: plan.messagesPayload,
          stream: false,
          keep_alive: KEEP_ALIVE,
          options: this.getSamplingOptions(plan)
        })
      });
    } catch (error) {
      console.error('Error connecting to Ollama:', error.message);
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new Error('OLLAMA_TIMEOUT');
      }
      throw new Error('OLLAMA_UNAVAILABLE');
    }

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      console.error(`Ollama HTTP ${response.status}:`, errorBody);
      if (response.status === 404) {
        throw new Error('OLLAMA_MODEL_NOT_FOUND');
      }
      throw new Error('OLLAMA_BAD_RESPONSE');
    }

    const data = await response.json();
    const content = data?.message?.content;

    if (!content || !content.trim()) {
      throw new Error('OLLAMA_EMPTY_RESPONSE');
    }

    const loadMs = data.load_duration ? Math.round(data.load_duration / 1e6) : 0;
    const evalSec = data.eval_duration ? data.eval_duration / 1e9 : 0;
    const tokPerSec = evalSec > 0 && data.eval_count ? Number((data.eval_count / evalSec).toFixed(2)) : 0;

    console.log(
      `[Ollama Telemetry] model=${plan.model} | stop=${data.done_reason ?? 'unknown'} | load=${loadMs}ms | prompt_tokens=${data.prompt_eval_count ?? plan.estimatedPromptTokens}/${plan.numCtx} | completion_tokens=${data.eval_count ?? 0}/${plan.numPredict} | msgs=${plan.activeMessages}/${plan.totalMessages} | speed=${tokPerSec} tok/s`
    );

    return content;
  }

  deriveAutoTitle(rawUserContent) {
    return contextBudget.deriveAutoTitle(rawUserContent);
  }

  formatHistoryRows(historyRows) {
    return contextBudget.formatHistoryRows(historyRows);
  }

  /**
   * 4. Fetches all chats owned by a specific user, ordered by most recent activity.
   */
  async getUserChats(userId) {
    return db('chats')
      .select(
        'id',
        'user_id as userId',
        'title',
        'created_at as createdAt',
        'updated_at as updatedAt'
      )
      .where({ user_id: userId })
      .orderBy('updated_at', 'desc');
  }

  /**
   * 5. Fetches metadata + live context memory metrics for a single chat.
   */
  async getChatById(chatId, userId) {
    const chat = await db('chats')
      .select(
        'id',
        'user_id as userId',
        'title',
        'created_at as createdAt',
        'updated_at as updatedAt'
      )
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    const history = await db('messages')
      .select('sender', 'content')
      .where({ chat_id: chatId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');

    const formatted = this.formatHistoryRows(history);
    const plan = this.buildBoundedContext(formatted, undefined, undefined);

    return {
      ...chat,
      contextStats: {
        promptTokens: plan.estimatedPromptTokens,
        completionTokens: 0,
        numCtx: plan.numCtx,
        numPredict: plan.numPredict,
        maxHistoryTokens: plan.maxHistoryTokens,
        totalMessages: plan.totalMessages,
        activeMessages: plan.activeMessages,
        evictedMessagesCount: plan.evictedMessagesCount,
        memoryAnchorActive: plan.memoryAnchorActive,
        tokPerSec: 0
      }
    };
  }

  /**
   * 6. Creates a new chat session with an application-generated UUID v4.
   */
  async createChat(userId, title = 'New Chat') {
    const chatId = crypto.randomUUID();
    const safeTitle = typeof title === 'string' && title.trim() ? title.trim() : 'New Chat';

    await db('chats').insert({
      id: chatId,
      user_id: userId,
      title: safeTitle
    });

    const chat = await this.getChatById(chatId, userId);

    if (!chat) {
      throw new Error('FAILED_TO_CREATE_CHAT');
    }

    return chat;
  }

  /**
   * 7. Retrieves message history for a given chat ID.
   */
  async getChatMessages(chatId, userId) {
    const chat = await db('chats')
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    return db('messages')
      .select(
        'id',
        'chat_id as chatId',
        'sender',
        'content',
        'created_at as createdAt'
      )
      .where({ chat_id: chatId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');
  }

  /**
   * 8. Real-time SSE Streaming completion with AbortSignal GPU cancellation & atomic persistence.
   */
  async streamMessage(chatId, userId, content, selectedModel, systemPrompt, { signal, onToken, onContextMeta }) {
    const streamKey = `${userId}:${chatId}`;
    const entry = { stopRequested: false, stopController: new AbortController() };
    this.activeStreams.set(streamKey, entry);
    memoryService.markStreamStart();

    try {
      return await this.executeStream(chatId, userId, content, selectedModel, systemPrompt, {
        signal,
        onToken,
        onContextMeta,
        entry
      });
    } finally {
      memoryService.markStreamEnd();
      if (this.activeStreams.get(streamKey) === entry) {
        this.activeStreams.delete(streamKey);
      }
    }
  }

  /**
   * Pede a parada explícita (botão Parar) do stream ativo do próprio usuário naquele chat.
   * O stream continua aberto: grava a resposta parcial e a devolve no evento `done`.
   * A chave inclui userId (do JWT), então um usuário nunca interrompe o stream de outro.
   * @returns {boolean} true se havia um stream ativo
   */
  requestStop(userId, chatId) {
    const entry = this.activeStreams.get(`${userId}:${chatId}`);
    if (!entry) return false;

    entry.stopRequested = true;
    entry.stopController.abort();
    return true;
  }

  async executeStream(chatId, userId, content, selectedModel, systemPrompt, { signal, onToken, onContextMeta, entry }) {
    const chat = await db('chats')
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    const trimmedContent = content.trim();
    const cleanQuestionForSearch = this.stripAttachmentBodiesForPreview(trimmedContent)
      .replace(/\[Documento anexado:[^\]]+\]/gi, '')
      .trim() || trimmedContent;

    const history = await db('messages')
      .select('sender', 'content')
      .where({ chat_id: chatId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');

    const formattedMessages = [
      ...this.formatHistoryRows(history),
      { role: 'user', content: trimmedContent }
    ];

    try {
      await memoryService.extractAndSaveFastFacts(userId, chatId, cleanQuestionForSearch);
    } catch (memErr) {
      console.warn('[Memory] Falha na extração rápida:', memErr.message);
    }

    let userMemories = [];
    let ragResult = { chunks: [], sources: [] };
    await Promise.all([
      memoryService
        .getRelevantMemories(userId)
        .then((m) => { userMemories = m; })
        .catch((err) => console.warn('[Memory] Busca indisponível:', err.message)),
      ragService
        .searchRelevantChunks({ userId, chatId, query: cleanQuestionForSearch })
        .then((r) => { ragResult = r; })
        .catch((ragErr) => console.warn('[RAG] Busca indisponível nesta requisição:', ragErr.message))
    ]);

    if (onContextMeta) {
      onContextMeta({
        memoriesUsed: userMemories.length,
        ragChunksUsed: ragResult.chunks.length,
        ragSources: ragResult.sources
      });
    }

    const plan = this.buildBoundedContext(formattedMessages, selectedModel, systemPrompt, {
      userMemories,
      ragChunks: ragResult.chunks
    });

    const signals = [entry.stopController.signal, AbortSignal.timeout(Number(process.env.OLLAMA_TIMEOUT_MS) || 180000)];
    if (signal) signals.push(signal);
    const combinedSignal = AbortSignal.any(signals);
    const discarded = { stoppedByUser: false, discarded: true, message: null, telemetry: null, updatedTitle: null };

    let fullContent = '';
    let finalMeta = {};
    let stoppedByUser = false;
    let clientDisconnected = false;

    if (externalLlmService.parseExternalModel(plan.model)) {
      const extResult = await externalLlmService.streamChat({
        modelName: plan.model,
        messages: plan.messagesPayload,
        temperature: plan.isReasoningModel ? 0.6 : 0.3,
        maxTokens: plan.numPredict,
        signal: combinedSignal,
        onToken
      });

      if (extResult.abortedByClient) {
        if (signal && signal.aborted) clientDisconnected = true;
        else if (entry.stopRequested) stoppedByUser = true;
      }
      fullContent = extResult.content;
    } else {
      const OLLAMA_URL = this.getOllamaUrl();
      const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '10m';

      await this.ensureTargetModelReady(plan.model);

      let response;
      try {
        response = await fetch(`${OLLAMA_URL}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: combinedSignal,
          body: JSON.stringify({
            model: plan.model,
            messages: plan.messagesPayload,
            stream: true,
            keep_alive: KEEP_ALIVE,
            options: this.getSamplingOptions(plan)
          })
        });
      } catch (error) {
        if (signal && signal.aborted) {
          return discarded;
        }
        if (entry.stopRequested) {
          return { stoppedByUser: true, message: null, telemetry: null, updatedTitle: null };
        }
        if (error.name === 'TimeoutError' || error.name === 'AbortError') {
          throw new Error('OLLAMA_TIMEOUT');
        }
        throw new Error('OLLAMA_UNAVAILABLE');
      }

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        console.error(`Ollama stream HTTP ${response.status}:`, errorBody);
        if (response.status === 404) {
          throw new Error('OLLAMA_MODEL_NOT_FOUND');
        }
        throw new Error('OLLAMA_BAD_RESPONSE');
      }

      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      try {
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const trimmedLine = line.trim();
            if (!trimmedLine) continue;

            const parsed = JSON.parse(trimmedLine);
            if (parsed.error) {
              throw new Error('OLLAMA_BAD_RESPONSE');
            }

            if (parsed.message?.content) {
              fullContent += parsed.message.content;
              onToken(parsed.message.content);
            }

            if (parsed.done) {
              finalMeta = parsed;
            }
          }
        }

        if (buffer.trim()) {
          const parsed = JSON.parse(buffer.trim());
          if (parsed.message?.content) {
            fullContent += parsed.message.content;
            onToken(parsed.message.content);
          }
          if (parsed.done) {
            finalMeta = parsed;
          }
        }
      } catch (streamErr) {
        if (signal && signal.aborted) {
          clientDisconnected = true;
        } else if (entry.stopRequested) {
          stoppedByUser = true;
        } else if (streamErr.name === 'TimeoutError') {
          throw new Error('OLLAMA_TIMEOUT');
        } else {
          throw streamErr;
        }
      }
    }

    if (clientDisconnected) {
      console.log(
        `[Ollama Stream] model=${plan.model} | stop=client_disconnected | gen=${this.estimateTokens(fullContent)} tok descartados (nada persistido)`
      );
      return discarded;
    }

    if (!fullContent.trim()) {
      if (stoppedByUser) {
        return { stoppedByUser: true, message: null, telemetry: null, updatedTitle: null };
      }
      throw new Error('OLLAMA_EMPTY_RESPONSE');
    }

    const shouldAutoTitle =
      history.length === 0 && (!chat.title || chat.title === 'New Chat' || chat.title === 'Novo Chat');
    const updatedTitle = shouldAutoTitle ? this.deriveAutoTitle(trimmedContent) : null;

    const savedAssistantMessage = await db.transaction(async (trx) => {
      await trx('messages').insert({
        chat_id: chatId,
        sender: 'user',
        content: trimmedContent
      });

      const [assistantMessageId] = await trx('messages').insert({
        chat_id: chatId,
        sender: 'assistant',
        content: fullContent
      });

      const chatUpdatePayload = { updated_at: trx.fn.now() };
      if (updatedTitle) {
        chatUpdatePayload.title = updatedTitle;
      }

      await trx('chats')
        .where({ id: chatId, user_id: userId })
        .update(chatUpdatePayload);

      return trx('messages')
        .select(
          'id',
          'chat_id as chatId',
          'sender',
          'content',
          'created_at as createdAt'
        )
        .where({ id: assistantMessageId })
        .first();
    });

    const loadMs = finalMeta.load_duration ? Math.round(finalMeta.load_duration / 1e6) : 0;
    const evalSec = finalMeta.eval_duration ? finalMeta.eval_duration / 1e9 : 0;
    const tokPerSec =
      evalSec > 0 && finalMeta.eval_count
        ? Number((finalMeta.eval_count / evalSec).toFixed(2))
        : 0;

    const promptTokens = finalMeta.prompt_eval_count ?? plan.estimatedPromptTokens;
    const completionTokens = finalMeta.eval_count ?? this.estimateTokens(fullContent);

    // Total messages in DB is now previous history + 2 (user + assistant)
    const updatedTotalMessages = plan.totalMessages + 1;
    const updatedActiveMessages = Math.min(updatedTotalMessages, plan.activeMessages + 1);

    const telemetry = {
      promptTokens,
      completionTokens,
      numCtx: plan.numCtx,
      numPredict: plan.numPredict,
      maxHistoryTokens: plan.maxHistoryTokens,
      totalMessages: updatedTotalMessages,
      activeMessages: updatedActiveMessages,
      evictedMessagesCount: plan.evictedMessagesCount,
      memoryAnchorActive: plan.memoryAnchorActive,
      userMemoriesUsed: userMemories.length,
      ragChunksUsed: ragResult.chunks.length,
      ragSources: ragResult.sources,
      tokPerSec,
      loadMs
    };

    console.log(
      `[Ollama Stream] model=${plan.model} | stop=${stoppedByUser ? 'aborted_by_user' : (finalMeta.done_reason ?? 'stop')} | load=${loadMs}ms | prompt=${promptTokens}/${plan.numCtx} | gen=${completionTokens}/${plan.numPredict} | msgs=${updatedActiveMessages}/${updatedTotalMessages} | memories=${userMemories.length} | rag=${ragResult.chunks.length} | speed=${tokPerSec} tok/s`
    );

    if (!stoppedByUser) {
      memoryService.enqueueConsolidation({
        userId,
        chatId,
        rawUserMessage: cleanQuestionForSearch,
        model: plan.model
      });
    }

    return {
      stoppedByUser,
      message: savedAssistantMessage,
      telemetry,
      updatedTitle
    };
  }

  /**
   * 9. Non-streaming sendMessage (kept for REST clients).
   */
  async sendMessage(chatId, userId, content, selectedModel, systemPrompt) {
    const chat = await db('chats')
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    const trimmedContent = content.trim();

    const history = await db('messages')
      .select('sender', 'content')
      .where({ chat_id: chatId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');

    const formattedMessages = [
      ...this.formatHistoryRows(history),
      { role: 'user', content: trimmedContent }
    ];

    const assistantContent = await this.getOllamaResponse(
      formattedMessages,
      selectedModel,
      systemPrompt
    );

    return db.transaction(async (trx) => {
      await trx('messages').insert({
        chat_id: chatId,
        sender: 'user',
        content: trimmedContent
      });

      const [assistantMessageId] = await trx('messages').insert({
        chat_id: chatId,
        sender: 'assistant',
        content: assistantContent
      });

      await trx('chats')
        .where({ id: chatId, user_id: userId })
        .update({ updated_at: trx.fn.now() });

      return trx('messages')
        .select(
          'id',
          'chat_id as chatId',
          'sender',
          'content',
          'created_at as createdAt'
        )
        .where({ id: assistantMessageId })
        .first();
    });
  }

  /**
   * 10. Deletes a chat session and all associated messages.
   */
  async deleteChat(chatId, userId) {
    return db.transaction(async (trx) => {
      const chat = await trx('chats')
        .where({ id: chatId, user_id: userId })
        .first();

      if (!chat) {
        throw new Error('CHAT_NOT_FOUND');
      }

      await trx('messages')
        .where({ chat_id: chatId })
        .del();

      await trx('chats')
        .where({ id: chatId, user_id: userId })
        .del();

      await ragService.deleteChatScopedDocuments(chatId, userId).catch(() => {});

      return true;
    });
  }

  /**
   * 11. Updates the title of an existing chat.
   */
  async updateChatTitle(chatId, userId, title) {
    const chat = await db('chats')
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    await db('chats')
      .where({ id: chatId, user_id: userId })
      .update({
        title,
        updated_at: db.fn.now()
      });

    return this.getChatById(chatId, userId);
  }
}

module.exports = new ChatService();
