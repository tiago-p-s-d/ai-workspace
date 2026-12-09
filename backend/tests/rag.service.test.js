const test = require('node:test');
const assert = require('node:assert/strict');

// Stubs in-memory para db e embeddingService antes de carregar RagService
const docsStore = [];
const chunksStore = [];
let nextChunkId = 1;

function makeQuery(tableRaw) {
  const table = tableRaw.split(' ')[0];
  const filters = {};
  let scopeFilterFn = null;

  const q = {
    select: () => q,
    join: () => q,
    where: (arg1, arg2) => {
      if (typeof arg1 === 'object') Object.assign(filters, arg1);
      else if (arg2 !== undefined) filters[arg1] = arg2;
      return q;
    },
    andWhere: (arg1, arg2) => {
      if (typeof arg1 === 'function') scopeFilterFn = arg1;
      else if (typeof arg1 === 'object') Object.assign(filters, arg1);
      else if (arg2 !== undefined) filters[arg1] = arg2;
      return q;
    },
    orWhere: () => q,
    whereRaw: () => q,
    orderBy: () => q,
    limit: () => q,
    first: async () => {
      const list = await q;
      return list[0] || null;
    },
    insert: async (rows) => {
      const arr = Array.isArray(rows) ? rows : [rows];
      for (const r of arr) {
        if (table === 'documents') docsStore.push({ ...r, created_at: new Date().toISOString() });
        if (table === 'document_chunks') chunksStore.push({ id: nextChunkId++, ...r });
      }
      return [1];
    },
    update: async (patch) => {
      let updated = 0;
      for (const d of docsStore) {
        if (d.id === filters.id && d.user_id === filters.user_id) {
          Object.assign(d, patch);
          updated++;
        }
      }
      return updated;
    },
    del: async () => {
      let deleted = 0;
      for (let i = docsStore.length - 1; i >= 0; i--) {
        const d = docsStore[i];
        const matchId = !filters.id || d.id === filters.id;
        const matchUser = !filters.user_id || d.user_id === filters.user_id;
        const matchChat = !filters.chat_id || d.chat_id === filters.chat_id;
        const matchScope = !filters.scope || d.scope === filters.scope;
        if (matchId && matchUser && matchChat && matchScope) {
          docsStore.splice(i, 1);
          for (let j = chunksStore.length - 1; j >= 0; j--) {
            if (chunksStore[j].document_id === d.id) chunksStore.splice(j, 1);
          }
          deleted++;
        }
      }
      return deleted;
    },
    then: (resolve, reject) => {
      if (table === 'documents') {
        const res = docsStore.filter((d) => {
          for (const [k, v] of Object.entries(filters)) {
            if (d[k] !== v) return false;
          }
          return true;
        });
        return Promise.resolve(res).then(resolve, reject);
      }
      if (table === 'document_chunks') {
        const userId = filters['dc.user_id'];
        const joined = chunksStore
          .filter((c) => c.user_id === userId)
          .map((c) => {
            const doc = docsStore.find((d) => d.id === c.document_id && d.user_id === userId);
            if (!doc) return null;
            return {
              id: c.id,
              documentId: c.document_id,
              chunkIndex: c.chunk_index,
              content: c.content,
              tokenCount: c.token_count,
              metadataJson: c.metadata_json,
              embedding: c.embedding,
              fileName: doc.file_name,
              fileType: doc.file_type,
              scope: doc.scope,
              chatId: doc.chat_id
            };
          })
          .filter(Boolean);
        return Promise.resolve(joined).then(resolve, reject);
      }
      return Promise.resolve([]).then(resolve, reject);
    }
  };
  return q;
}

const fakeDb = (table) => makeQuery(table);
fakeDb.fn = { now: () => new Date().toISOString() };
fakeDb.raw = () => '';
fakeDb.transaction = async (cb) => cb(fakeDb);

const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const ragService = require('../services/RagService');
const embeddingService = require('../services/EmbeddingService');
const externalLlmService = require('../services/ExternalLlmService');

test.beforeEach(() => {
  docsStore.length = 0;
  chunksStore.length = 0;
  nextChunkId = 1;
  ragService.userChunkCache.clear();
});

test('ingestDocument deduplica SHA-256 e isola chunks estritamente por user_id', async (t) => {
  t.mock.method(embeddingService, 'embedTexts', async (texts) =>
    texts.map((txt) =>
      txt.toLowerCase().includes('currículo')
        ? embeddingService.normalizeL2([1, 0, 0])
        : embeddingService.normalizeL2([0, 1, 0])
    )
  );
  t.mock.method(embeddingService, 'embedOne', async () => embeddingService.normalizeL2([1, 0, 0]));

  const first = await ragService.ingestDocument({
    userId: 1,
    chatId: 'chat-a',
    scope: 'global',
    fileName: 'curriculo_tiago.pdf',
    fileType: 'pdf',
    rawText: 'Tiago Dantas possui experiência em Node.js, Angular e currículo técnico atualizado.',
    summaryMeta: 'PDF • 1 página'
  });

  assert.equal(first.indexed, true);
  assert.equal(first.deduplicated, false);
  assert.ok(first.documentId);

  // Mesmo arquivo enviado novamente pelo mesmo usuário no mesmo escopo deve deduplicar
  const dup = await ragService.ingestDocument({
    userId: 1,
    chatId: 'chat-b',
    scope: 'global',
    fileName: 'curriculo_tiago.pdf',
    fileType: 'pdf',
    rawText: 'Tiago Dantas possui experiência em Node.js, Angular e currículo técnico atualizado.',
    summaryMeta: 'PDF • 1 página'
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.documentId, first.documentId);

  // Usuário 1 recupera em qualquer outro chat porque o documento é global
  const resUser1 = await ragService.searchRelevantChunks({
    userId: 1,
    chatId: 'chat-z',
    query: 'meu currículo'
  });
  assert.equal(resUser1.chunks.length, 1);
  assert.equal(resUser1.sources[0].fileName, 'curriculo_tiago.pdf');

  // Usuário 2 NÃO pode enxergar o documento do Usuário 1
  const resUser2 = await ragService.searchRelevantChunks({
    userId: 2,
    chatId: 'chat-z',
    query: 'meu currículo'
  });
  assert.equal(resUser2.chunks.length, 0);

  // Usuário 2 recebe DOCUMENT_NOT_FOUND ao tentar apagar ou alterar escopo do doc do Usuário 1
  await assert.rejects(() => ragService.deleteDocument(first.documentId, 2), {
    message: 'DOCUMENT_NOT_FOUND'
  });
});

test('documento com scope=chat só aparece no próprio chat e é removido ao apagar chat', async (t) => {
  t.mock.method(embeddingService, 'embedTexts', async (texts) =>
    texts.map(() => embeddingService.normalizeL2([1, 0, 0]))
  );
  t.mock.method(embeddingService, 'embedOne', async () => embeddingService.normalizeL2([1, 0, 0]));

  await ragService.ingestDocument({
    userId: 1,
    chatId: 'chat-1',
    scope: 'chat',
    fileName: 'erro.log',
    fileType: 'text',
    rawText: 'ERROR ECONNREFUSED 127.0.0.1:11434',
    summaryMeta: 'Texto'
  });

  const inChat1 = await ragService.searchRelevantChunks({ userId: 1, chatId: 'chat-1', query: 'ECONNREFUSED' });
  const inChat2 = await ragService.searchRelevantChunks({ userId: 1, chatId: 'chat-2', query: 'ECONNREFUSED' });

  assert.equal(inChat1.chunks.length, 1);
  assert.equal(inChat2.chunks.length, 0);

  await ragService.deleteChatScopedDocuments('chat-1', 1);
  const afterDelete = await ragService.searchRelevantChunks({ userId: 1, chatId: 'chat-1', query: 'ECONNREFUSED' });
  assert.equal(afterDelete.chunks.length, 0);
});

test('ExternalLlmService lista APIs gratuitas configuradas e faz streaming SSE OpenAI', async (t) => {
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite';
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  externalLlmService.modelsCache.clear();

  t.mock.method(global, 'fetch', async (url) => {
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        json: async () => ({ data: [{ id: 'models/gemini-3.5-flash-lite' }] })
      };
    }
    return {
      ok: true,
      status: 200,
      body: (async function* () {
        yield Buffer.from('data: {"choices":[{"delta":{"content":"Olá "}}]}\n\n');
        yield Buffer.from('data: {"choices":[{"delta":{"content":"API!"}}]}\n\n');
        yield Buffer.from('data: [DONE]\n\n');
      })()
    };
  });

  const list = await externalLlmService.getAvailableExternalModels();
  assert.deepEqual(list, [{ name: 'gemini:gemini-3.5-flash-lite', size: 'Gemini Free' }]);

  const tokens = [];
  const out = await externalLlmService.streamChat({
    modelName: 'gemini:gemini-3.5-flash-lite',
    messages: [{ role: 'user', content: 'oi' }],
    onToken: (tok) => tokens.push(tok)
  });

  assert.equal(out.content, 'Olá API!');
  assert.deepEqual(tokens, ['Olá ', 'API!']);
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODELS;
});

test('não consulta fontes RAG em saudações casuais ou chunks semanticamente irrelevantes', async (t) => {
  t.mock.method(embeddingService, 'embedTexts', async (texts) =>
    texts.map(() => embeddingService.normalizeL2([1, 0, 0]))
  );
  // Orthogonal vector -> cosine = 0 (< MIN_COSINE_SCORE)
  t.mock.method(embeddingService, 'embedOne', async () => embeddingService.normalizeL2([0, 1, 0]));

  await ragService.ingestDocument({
    userId: 10,
    chatId: 'chat-a',
    scope: 'global',
    fileName: 'cartas.docx',
    fileType: 'word',
    rawText: 'Carta de recomendação acadêmica.',
    summaryMeta: 'Word • 1 paragraph(s)'
  });

  const greetingRes = await ragService.searchRelevantChunks({
    userId: 10,
    chatId: 'chat-a',
    query: 'olá. quem é você?'
  });
  assert.equal(greetingRes.chunks.length, 0);
  assert.equal(greetingRes.sources.length, 0);

  const unrelatedRes = await ragService.searchRelevantChunks({
    userId: 10,
    chatId: 'chat-a',
    query: 'qual a capital da frança?'
  });
  assert.equal(unrelatedRes.chunks.length, 0);
  assert.equal(unrelatedRes.sources.length, 0);
});
