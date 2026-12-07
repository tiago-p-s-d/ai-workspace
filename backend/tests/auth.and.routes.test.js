const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'test-secret-key-for-unit-tests';

const fakeChats = [
  { id: 'chat-u1', user_id: 1, title: 'Chat do Usuario 1', created_at: '2026-12-01', updated_at: '2026-12-01' }
];

// Stub de banco no cache do CommonJS para testar rotas Express reais sem MySQL
const dbPath = require.resolve('../db');
const makeFakeQuery = (table) => {
  const filters = {};
  const q = {
    select: () => q,
    where: (obj) => {
      if (typeof obj === 'object') Object.assign(filters, obj);
      return q;
    },
    orderBy: () => q,
    first: async () => {
      if (table === 'chats') {
        return fakeChats.find((c) => c.id === filters.id && c.user_id === filters.user_id) || null;
      }
      return null;
    },
    then: (resolve, reject) => {
      if (table === 'chats') {
        const res = fakeChats
          .filter((c) => c.user_id === filters.user_id)
          .map((c) => ({ id: c.id, userId: c.user_id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at }));
        return Promise.resolve(res).then(resolve, reject);
      }
      return Promise.resolve([]).then(resolve, reject);
    }
  };
  return q;
};
const fakeDb = (table) => makeFakeQuery(table);
fakeDb.fn = { now: () => '2026-12-01' };
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const app = require('../app');

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('GET /health responde 200 OK sem autenticação', async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
});

test('rotas protegidas (/chats) rejeitam requisição sem token ou com token inválido (401)', async () => {
  const noToken = await fetch(`${baseUrl}/chats`);
  assert.equal(noToken.status, 401);

  const badToken = await fetch(`${baseUrl}/chats`, {
    headers: { Authorization: 'Bearer token.invalido.aqui' }
  });
  assert.equal(badToken.status, 401);
});

test('isolamento multi-usuário: Usuário 1 acessa seu chat (200) e Usuário 2 recebe 404 para o mesmo UUID', async () => {
  const tokenUser1 = jwt.sign({ id: 1, email: 'u1@test.com', name: 'User 1' }, process.env.JWT_SECRET);
  const tokenUser2 = jwt.sign({ id: 2, email: 'u2@test.com', name: 'User 2' }, process.env.JWT_SECRET);

  const resList1 = await fetch(`${baseUrl}/chats`, {
    headers: { Authorization: `Bearer ${tokenUser1}` }
  });
  assert.equal(resList1.status, 200);
  const chats1 = await resList1.json();
  assert.equal(chats1.length, 1);
  assert.equal(chats1[0].id, 'chat-u1');

  // Usuário 2 tentando ler detalhes do chat do Usuário 1 deve receber 404 (anti-enumeração)
  const resCrossRead = await fetch(`${baseUrl}/chats/chat-u1`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resCrossRead.status, 404);
});
