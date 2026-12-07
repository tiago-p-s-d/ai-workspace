const test = require('node:test');
const assert = require('node:assert/strict');

const embedding = require('../services/EmbeddingService');

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

test.beforeEach(() => {
  embedding.missingModelWarned = false;
  process.env.OLLAMA_URL = 'http://ollama:11434';
  process.env.OLLAMA_EMBED_MODEL = 'granite-embedding:278m';
  delete process.env.OLLAMA_EMBED_NUM_GPU;
});

test('normalização L2, serialização Buffer e cosseno', () => {
  const a = embedding.normalizeL2([3, 4]);
  assert.ok(Math.abs(a[0] - 0.6) < 1e-6 && Math.abs(a[1] - 0.8) < 1e-6);

  const roundTrip = embedding.fromBuffer(embedding.toBuffer(a));
  assert.deepEqual(Array.from(roundTrip), Array.from(a));

  // Buffer com byteOffset desalinhado (como vindo do driver MySQL) continua legível
  const raw = Buffer.concat([Buffer.from([0]), embedding.toBuffer(a)]);
  const misaligned = raw.subarray(1);
  assert.deepEqual(Array.from(embedding.fromBuffer(misaligned)), Array.from(a));

  assert.ok(Math.abs(embedding.cosineSimilarity(a, a) - 1) < 1e-6);
  assert.equal(embedding.cosineSimilarity(a, new Float32Array(3)), 0);
  assert.equal(embedding.fromBuffer(Buffer.alloc(3)), null);
});

test('embedTexts divide em lotes de 16 e devolve vetores normalizados', async (t) => {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, size: body.input.length, model: body.model, options: body.options });
    return jsonResponse(200, { embeddings: body.input.map(() => [1, 2, 2]) });
  });

  const vectors = await embedding.embedTexts(Array.from({ length: 20 }, (_, i) => `texto ${i}`));

  assert.equal(vectors.length, 20);
  assert.deepEqual(calls.map((c) => c.size), [16, 4]);
  assert.equal(calls[0].url, 'http://ollama:11434/api/embed');
  assert.equal(calls[0].model, 'granite-embedding:278m');
  assert.equal(calls[0].options.num_gpu, undefined);
  assert.ok(Math.abs(vectors[0][2] - 2 / 3) < 1e-6);
});

test('modelo de embedding ausente (404) degrada para null sem lançar', async (t) => {
  t.mock.method(global, 'fetch', async () => jsonResponse(404, {}));
  t.mock.method(console, 'warn', () => {});

  assert.equal(await embedding.embedTexts(['qualquer']), null);
  assert.equal(await embedding.embedOne('qualquer'), null);
});

test('erro 500 em GPU faz retry automático em CPU (num_gpu: 0)', async (t) => {
  const seen = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body.options.num_gpu);
    if (seen.length === 1) return jsonResponse(500, {});
    return jsonResponse(200, { embeddings: [[1, 0]] });
  });

  const vectors = await embedding.embedTexts(['x']);

  assert.deepEqual(seen, [undefined, 0]);
  assert.equal(vectors.length, 1);
});

test('OLLAMA_EMBED_NUM_GPU=0 força CPU já na primeira chamada', async (t) => {
  process.env.OLLAMA_EMBED_NUM_GPU = '0';
  let options;
  t.mock.method(global, 'fetch', async (url, init) => {
    options = JSON.parse(init.body).options;
    return jsonResponse(200, { embeddings: [[0, 1]] });
  });

  await embedding.embedTexts(['x']);
  assert.equal(options.num_gpu, 0);
});

test('Ollama fora do ar e resposta malformada lançam erros tipados', async (t) => {
  t.mock.method(global, 'fetch', async () => {
    throw new Error('ECONNREFUSED');
  });
  t.mock.method(console, 'error', () => {});
  await assert.rejects(() => embedding.embedTexts(['x']), { message: 'EMBEDDING_UNAVAILABLE' });

  t.mock.restoreAll();
  t.mock.method(global, 'fetch', async () => jsonResponse(200, { embeddings: [] }));
  await assert.rejects(() => embedding.embedTexts(['x']), { message: 'EMBEDDING_FAILED' });
});
