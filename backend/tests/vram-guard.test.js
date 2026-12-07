const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// ChatService importa ../db, que abre conexão MySQL ao ser carregado: injeta um stub no cache do CommonJS.
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: () => {} };

const chatService = require('../services/ChatService');

function mockOllamaPs(t, runningNames) {
  const unloaded = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    if (String(url).endsWith('/api/ps')) {
      return { ok: true, json: async () => ({ models: runningNames.map((name) => ({ name })) }) };
    }
    if (String(url).endsWith('/api/generate')) {
      unloaded.push(JSON.parse(init.body).model);
      return { ok: true, json: async () => ({}) };
    }
    throw new Error(`unexpected url ${url}`);
  });
  return unloaded;
}

test.beforeEach(() => {
  process.env.OLLAMA_URL = 'http://ollama:11434';
  process.env.OLLAMA_EMBED_MODEL = 'granite-embedding:278m';
});

test('descarrega apenas LLM diferente, preservando modelo alvo e embedder', async (t) => {
  const unloaded = mockOllamaPs(t, ['llama3.1:8b', 'qwen2.5-coder:7b', 'granite-embedding:278m']);

  await chatService.ensureTargetModelReady('qwen2.5-coder:7b');

  assert.deepEqual(unloaded, ['llama3.1:8b']);
});

test('tag :latest implícita não causa descarga indevida do embedder nem do alvo', async (t) => {
  const unloaded = mockOllamaPs(t, ['granite-embedding:278m:latest', 'qwen2.5-coder:7b:latest']);

  await chatService.ensureTargetModelReady('qwen2.5-coder:7b');

  assert.deepEqual(unloaded, []);
});

test('isSameModel ignora :latest e caixa', () => {
  assert.equal(chatService.isSameModel('Nomic-Embed-Text:latest', 'nomic-embed-text'), true);
  assert.equal(chatService.isSameModel('a:7b', 'a:14b'), false);
});

test('arquivo de migration expõe up/down reversíveis', () => {
  const migration = require(path.join('..', 'migrations', '20261203120000_create_rag_and_user_memories_tables.js'));
  assert.equal(typeof migration.up, 'function');
  assert.equal(typeof migration.down, 'function');
});
