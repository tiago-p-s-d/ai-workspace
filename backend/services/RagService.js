const crypto = require('crypto');
const db = require('../db');
const chunkingService = require('./ChunkingService');
const embeddingService = require('./EmbeddingService');

const RRF_K = 60;
const MIN_COSINE_SCORE = 0.45;
const MIN_SPARSE_VERIFY_COSINE = 0.25;
const MAX_CHUNKS_PER_DOC = 2;

const CASUAL_GREETING_REGEX =
  /^(?:ol[aá]|oi+|e\s*a[ií]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem(?:\s+com\s+voc[eê])?|como\s+vai|quem\s+[eé]\s+voc[eê]|o\s+que\s+voc[eê]\s+faz|obrigad[oa]|valeu|hi+|hello|hey|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|thanks|thank\s+you)[!?.,\s]*$/i;

class RagService {
  constructor() {
    this.cacheMaxUsers = Number(process.env.RAG_CACHE_MAX_USERS) || 8;
    this.cacheMaxChunksPerUser = Number(process.env.RAG_CACHE_MAX_CHUNKS_PER_USER) || 5000;
    this.userChunkCache = new Map();
  }

  invalidateUserCache(userId) {
    this.userChunkCache.delete(Number(userId));
  }

  computeSha256(text) {
    return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
  }

  parseMetadata(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  /**
   * Ingere um documento no banco (com deduplicação por SHA-256) e gera embeddings locais.
   */
  async ingestDocument({ userId, chatId = null, scope = 'global', fileName, fileType, rawText, summaryMeta }) {
    const normalizedScope = scope === 'chat' ? 'chat' : 'global';
    const effectiveChatId = normalizedScope === 'chat' ? chatId : null;
    const sha256Hash = this.computeSha256(rawText);

    // Verifica duplicata para o mesmo usuário e mesmo escopo
    const existingQuery = db('documents')
      .where({
        user_id: userId,
        sha256_hash: sha256Hash,
        scope: normalizedScope,
        status: 'ready'
      });

    if (normalizedScope === 'chat') {
      existingQuery.andWhere({ chat_id: effectiveChatId });
    }

    const existing = await existingQuery.first();
    if (existing) {
      return {
        documentId: existing.id,
        scope: existing.scope,
        chunkCount: existing.chunk_count,
        indexed: true,
        deduplicated: true
      };
    }

    const chunks = chunkingService.chunkDocument({ fileName, fileType, rawText });
    if (chunks.length === 0) {
      return {
        documentId: null,
        scope: normalizedScope,
        chunkCount: 0,
        indexed: false,
        deduplicated: false
      };
    }

    // Gera vetores fora da transação SQL (não segura lock de banco durante inferência)
    let vectors = null;
    try {
      vectors = await embeddingService.embedTexts(chunks.map((c) => c.content));
    } catch (err) {
      console.warn('[RAG] Embeddings indisponíveis no momento; indexando apenas FULLTEXT:', err.message);
      vectors = null;
    }

    const documentId = crypto.randomUUID();

    await db.transaction(async (trx) => {
      await trx('documents').insert({
        id: documentId,
        user_id: userId,
        chat_id: effectiveChatId,
        scope: normalizedScope,
        file_name: fileName,
        file_type: fileType,
        sha256_hash: sha256Hash,
        original_char_count: rawText.length,
        chunk_count: chunks.length,
        summary_meta: summaryMeta || '',
        status: 'ready'
      });

      const chunkRows = chunks.map((chunk, idx) => {
        const vec = vectors && vectors[idx] ? vectors[idx] : null;
        return {
          document_id: documentId,
          user_id: userId,
          chunk_index: chunk.chunkIndex,
          content: chunk.content,
          token_count: chunk.tokenCount,
          metadata_json: JSON.stringify(chunk.metadata || {}),
          embedding: vec ? embeddingService.toBuffer(vec) : null,
          embedding_dim: vec ? vec.length : null
        };
      });

      // Insere em lotes de 100 linhas para evitar limites de pacote MySQL
      for (let i = 0; i < chunkRows.length; i += 100) {
        await trx('document_chunks').insert(chunkRows.slice(i, i + 100));
      }
    });

    this.invalidateUserCache(userId);

    return {
      documentId,
      scope: normalizedScope,
      chunkCount: chunks.length,
      indexed: true,
      deduplicated: false
    };
  }

  /**
   * Carrega e mantém cache LRU de chunks vetorizados isolados por userId.
   */
  async getUserChunksCached(userId) {
    const key = Number(userId);
    if (this.userChunkCache.has(key)) {
      const cached = this.userChunkCache.get(key);
      // Atualiza posição LRU
      this.userChunkCache.delete(key);
      this.userChunkCache.set(key, cached);
      return cached;
    }

    const rows = await db('document_chunks as dc')
      .join('documents as d', 'd.id', 'dc.document_id')
      .select(
        'dc.id',
        'dc.document_id as documentId',
        'dc.chunk_index as chunkIndex',
        'dc.content',
        'dc.token_count as tokenCount',
        'dc.metadata_json as metadataJson',
        'dc.embedding',
        'd.file_name as fileName',
        'd.file_type as fileType',
        'd.scope',
        'd.chat_id as chatId'
      )
      .where('dc.user_id', userId)
      .andWhere('d.user_id', userId)
      .andWhere('d.status', 'ready')
      .limit(this.cacheMaxChunksPerUser);

    const parsed = rows.map((row) => ({
      id: row.id,
      documentId: row.documentId,
      chunkIndex: row.chunkIndex,
      content: row.content,
      tokenCount: row.tokenCount || chunkingService.estimateTokens(row.content),
      metadata: this.parseMetadata(row.metadataJson),
      vec: embeddingService.fromBuffer(row.embedding),
      fileName: row.fileName,
      fileType: row.fileType,
      scope: row.scope,
      chatId: row.chatId
    }));

    if (this.userChunkCache.size >= this.cacheMaxUsers) {
      const oldestKey = this.userChunkCache.keys().next().value;
      this.userChunkCache.delete(oldestKey);
    }
    this.userChunkCache.set(key, parsed);
    return parsed;
  }

  async lexicalSearch(userId, chatId, query, limit = 25) {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) return [];

    try {
      const rows = await db('document_chunks as dc')
        .join('documents as d', 'd.id', 'dc.document_id')
        .select('dc.id', db.raw('MATCH(dc.content) AGAINST (? IN NATURAL LANGUAGE MODE) as ft_score', [cleanQuery]))
        .where('dc.user_id', userId)
        .andWhere('d.user_id', userId)
        .andWhere('d.status', 'ready')
        .andWhere((qb) => {
          qb.where('d.scope', 'global');
          if (chatId) qb.orWhere({ 'd.scope': 'chat', 'd.chat_id': chatId });
        })
        .whereRaw('MATCH(dc.content) AGAINST (? IN NATURAL LANGUAGE MODE)', [cleanQuery])
        .orderBy('ft_score', 'desc')
        .limit(limit);

      return rows.map((r) => r.id);
    } catch {
      return [];
    }
  }

  isCasualGreeting(query) {
    const normalized = String(query || '')
      .replace(/[^\p{L}\p{N}\s?!.,]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!normalized) return true;
    if (CASUAL_GREETING_REGEX.test(normalized)) return true;

    // Combined short greeting + identity question like "olá. quem é você?"
    const parts = normalized
      .split(/[.!?\n]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    return parts.length > 0 && parts.every((part) => CASUAL_GREETING_REGEX.test(part));
  }

  /**
   * Busca Híbrida (Similaridade de Cosseno Float32 + FULLTEXT MySQL) com fusão RRF e isolamento por user_id.
   */
  async searchRelevantChunks({ userId, chatId = null, query, topK, maxTokens = 900 }) {
    const effectiveTopK = topK || Number(process.env.RAG_TOP_K) || 5;
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery || this.isCasualGreeting(cleanQuery)) {
      return { chunks: [], sources: [] };
    }

    const allUserChunks = await this.getUserChunksCached(userId);
    const eligibleChunks = allUserChunks.filter(
      (c) => c.scope === 'global' || (c.scope === 'chat' && chatId && c.chatId === chatId)
    );

    if (eligibleChunks.length === 0) {
      return { chunks: [], sources: [] };
    }

    const chunkById = new Map(eligibleChunks.map((c) => [c.id, c]));

    // Ramo Denso + Ramo Esparso em paralelo
    const [queryVec, sparseIds] = await Promise.all([
      embeddingService.embedOne(cleanQuery).catch(() => null),
      this.lexicalSearch(userId, chatId, cleanQuery, 25)
    ]);

    const denseScoreById = new Map();
    const denseRanked = [];
    if (queryVec) {
      for (const chunk of eligibleChunks) {
        if (!chunk.vec) continue;
        const cosine = embeddingService.cosineSimilarity(queryVec, chunk.vec);
        denseScoreById.set(chunk.id, cosine);
        if (cosine >= MIN_COSINE_SCORE) {
          denseRanked.push({ id: chunk.id, score: cosine });
        }
      }
      denseRanked.sort((a, b) => b.score - a.score);
    }

    const topDense = denseRanked.slice(0, 25);
    const rrfScores = new Map();

    topDense.forEach((item, idx) => {
      const rank = idx + 1;
      rrfScores.set(item.id, (rrfScores.get(item.id) || 0) + 1 / (RRF_K + rank));
    });

    sparseIds.forEach((id, idx) => {
      if (!chunkById.has(id)) return;
      // When embeddings are available, discard sparse hits that are semantically unrelated
      if (queryVec && denseScoreById.has(id) && denseScoreById.get(id) < MIN_SPARSE_VERIFY_COSINE) {
        return;
      }
      const rank = idx + 1;
      rrfScores.set(id, (rrfScores.get(id) || 0) + 1 / (RRF_K + rank));
    });

    // Fallback lexical simples em memória quando FULLTEXT não retorna nada e não há embeddings
    if (rrfScores.size === 0 && !queryVec) {
      const terms = cleanQuery.toLowerCase().split(/\s+/).filter((t) => t.length >= 3);
      if (terms.length > 0) {
        eligibleChunks.forEach((c) => {
          const hay = c.content.toLowerCase();
          const hits = terms.reduce((acc, term) => acc + (hay.includes(term) ? 1 : 0), 0);
          if (hits > 0) rrfScores.set(c.id, hits / (RRF_K + 1));
        });
      }
    }

    if (rrfScores.size === 0) {
      return { chunks: [], sources: [] };
    }

    const scoredCandidates = Array.from(rrfScores.entries())
      .map(([id, baseScore]) => {
        const chunk = chunkById.get(id);
        const scopeBoost = chatId && chunk.chatId === chatId ? 1.15 : 1.0;
        return { chunk, score: Number((baseScore * scopeBoost).toFixed(5)) };
      })
      .sort((a, b) => b.score - a.score);

    const uniqueDocs = new Set(scoredCandidates.map((c) => c.chunk.documentId));
    const enforceDocCap = uniqueDocs.size > 1;
    const perDocCount = new Map();

    const selectedChunks = [];
    let usedTokens = 0;

    for (const candidate of scoredCandidates) {
      if (selectedChunks.length >= effectiveTopK) break;
      const docId = candidate.chunk.documentId;
      const currentDocHits = perDocCount.get(docId) || 0;
      if (enforceDocCap && currentDocHits >= MAX_CHUNKS_PER_DOC) continue;

      if (selectedChunks.length > 0 && usedTokens + candidate.chunk.tokenCount > maxTokens) {
        continue;
      }

      selectedChunks.push({ ...candidate.chunk, score: candidate.score });
      perDocCount.set(docId, currentDocHits + 1);
      usedTokens += candidate.chunk.tokenCount;
    }

    const sources = selectedChunks.map((c) => {
      const cleanBody = String(c.content || '')
        .replace(/^\[(Documento|Planilha):[^\]]+\]\s*\n?/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      const excerpt = cleanBody.length > 220 ? `${cleanBody.slice(0, 217).trimEnd()}...` : cleanBody;

      let locationLabel = `Part ${c.chunkIndex + 1}`;
      if (c.metadata?.part && c.metadata?.totalParts) {
        locationLabel = `Part ${c.metadata.part}/${c.metadata.totalParts}`;
      }
      if (c.metadata?.sheet) {
        locationLabel = `Sheet "${c.metadata.sheet}"${c.metadata.rowRange ? ` (rows ${c.metadata.rowRange})` : ''}`;
      }
      if (c.metadata?.section) {
        locationLabel += ` • ${c.metadata.section}`;
      }

      return {
        documentId: c.documentId,
        fileName: c.fileName,
        chunkIndex: c.chunkIndex,
        section: c.metadata?.section || c.metadata?.sheet || null,
        locationLabel,
        excerpt,
        score: c.score
      };
    });

    return { chunks: selectedChunks, sources };
  }

  async listUserDocuments(userId) {
    return db('documents')
      .select(
        'id',
        'chat_id as chatId',
        'scope',
        'file_name as fileName',
        'file_type as fileType',
        'chunk_count as chunkCount',
        'original_char_count as originalCharCount',
        'summary_meta as summaryMeta',
        'status',
        'created_at as createdAt'
      )
      .where({ user_id: userId })
      .orderBy('created_at', 'desc');
  }

  async updateDocumentScope(documentId, userId, scope, chatId = null) {
    const doc = await db('documents').where({ id: documentId, user_id: userId }).first();
    if (!doc) throw new Error('DOCUMENT_NOT_FOUND');

    const normalizedScope = scope === 'chat' ? 'chat' : 'global';
    const nextChatId = normalizedScope === 'chat' ? chatId || doc.chat_id : null;

    await db('documents')
      .where({ id: documentId, user_id: userId })
      .update({
        scope: normalizedScope,
        chat_id: nextChatId,
        updated_at: db.fn.now()
      });

    this.invalidateUserCache(userId);

    return db('documents')
      .select(
        'id',
        'chat_id as chatId',
        'scope',
        'file_name as fileName',
        'file_type as fileType',
        'chunk_count as chunkCount',
        'original_char_count as originalCharCount',
        'summary_meta as summaryMeta',
        'status',
        'created_at as createdAt'
      )
      .where({ id: documentId, user_id: userId })
      .first();
  }

  async deleteDocument(documentId, userId) {
    const deleted = await db('documents').where({ id: documentId, user_id: userId }).del();
    if (!deleted) throw new Error('DOCUMENT_NOT_FOUND');
    this.invalidateUserCache(userId);
    return true;
  }

  async deleteChatScopedDocuments(chatId, userId) {
    const deleted = await db('documents')
      .where({ chat_id: chatId, user_id: userId, scope: 'chat' })
      .del();
    if (deleted > 0) this.invalidateUserCache(userId);
    return deleted;
  }
}

module.exports = new RagService();
