const test = require('node:test');
const assert = require('node:assert/strict');

const inserted = [];

// Banco falso: só o suficiente para ChatService.streamMessage (consultas encadeáveis + transação)
function makeFakeDb(chat, history) {
  const query = (table) => {
    const q = {
      select: () => q,
      where: () => q,
      orderBy: () => q,
      first: async () => (table === 'chats' ? chat : null),
      then: (resolve, reject) => Promise.resolve(table === 'messages' ? history : []).then(resolve, reject)
    };
    return q;
  };
  const db = (table) => query(table);
  db.fn = { now: () => 'now' };
  db.transaction = async (callback) => {
    const trx = (table) => ({
      insert: async (row) => {
        inserted.push({ table, row });
        return [inserted.length];
      },
      where: () => ({ update: async () => 1 }),
      select: () => ({
        where: () => ({
          first: async () => {
            const last = [...inserted].reverse().find((i) => i.row.sender === 'assistant');
            return { id: 99, chatId: 'chat-1', sender: 'assistant', content: last.row.content };
          }
        })
      })
    });
    trx.fn = { now: () => 'now' };
    return callback(trx);
  };
  return db;
}

const dbPath = require.resolve('../db');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: makeFakeDb({ id: 'chat-1', user_id: 1, title: 'New Chat' }, [])
};

const chatService = require('../services/ChatService');

/**
 * Simula /api/ps e o stream NDJSON de /api/chat. Com holdOpen, o stream fica aberto até ser abortado.
 */
function mockOllama(t, { tokens, holdOpen }) {
  t.mock.method(global, 'fetch', async (url, init) => {
    if (String(url).endsWith('/api/ps')) {
      return { ok: true, json: async () => ({ models: [] }) };
    }

    const body = (async function* () {
      for (const token of tokens) {
        yield Buffer.from(JSON.stringify({ message: { content: token }, done: false }) + '\n');
      }
      if (holdOpen) {
        await new Promise((resolve, reject) => {
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (init.signal.aborted) return fail();
          init.signal.addEventListener('abort', fail, { once: true });
        });
      }
      yield Buffer.from(JSON.stringify({ done: true, done_reason: 'stop', eval_count: tokens.length }) + '\n');
    })();

    return { ok: true, status: 200, body };
  });
  t.mock.method(console, 'log', () => {});
}

test.beforeEach(() => {
  inserted.length = 0;
  chatService.activeStreams.clear();
  process.env.OLLAMA_URL = 'http://ollama:11434';
});

test('conclusão normal grava mensagem do usuário e do assistente', async (t) => {
  mockOllama(t, { tokens: ['Olá', ' mundo'], holdOpen: false });

  const result = await chatService.streamMessage('chat-1', 1, 'oi', 'qwen2.5-coder:7b', undefined, {
    signal: new AbortController().signal,
    onToken: () => {}
  });

  assert.equal(result.stoppedByUser, false);
  assert.equal(result.message.content, 'Olá mundo');
  assert.deepEqual(inserted.map((i) => i.row.sender), ['user', 'assistant']);
  assert.equal(chatService.activeStreams.size, 0, 'registro do stream deve ser limpo');
});

test('parada explícita (requestStop) grava a resposta parcial e devolve a mensagem', async (t) => {
  mockOllama(t, { tokens: ['Este', ' texto'], holdOpen: true });
  let stopped = false;

  const result = await chatService.streamMessage('chat-1', 1, 'resuma', 'qwen2.5-coder:7b', undefined, {
    signal: new AbortController().signal,
    onToken: () => {
      if (!stopped) {
        stopped = true;
        assert.equal(chatService.requestStop(1, 'chat-1'), true);
      }
    }
  });

  assert.equal(result.stoppedByUser, true);
  assert.ok(result.message, 'parcial deve ser persistido e devolvido');
  assert.ok(result.message.content.startsWith('Este'));
  assert.equal(inserted.filter((i) => i.row.sender === 'assistant').length, 1);
  assert.equal(chatService.activeStreams.size, 0);
});

test('desconexão do cliente (reload/troca de chat) NÃO persiste resposta parcial', async (t) => {
  mockOllama(t, { tokens: ['Este'], holdOpen: true });
  const client = new AbortController();

  const result = await chatService.streamMessage('chat-1', 1, 'resuma', 'qwen2.5-coder:7b', undefined, {
    signal: client.signal,
    onToken: () => client.abort()
  });

  assert.equal(result.discarded, true);
  assert.equal(result.message, null);
  assert.equal(inserted.length, 0, 'nenhuma mensagem pode ser gravada');
  assert.equal(chatService.activeStreams.size, 0);
});

test('requestStop só atinge o stream do próprio usuário e do chat correto', async (t) => {
  mockOllama(t, { tokens: ['a', 'b'], holdOpen: true });
  const client = new AbortController();
  let outsiderResult;
  let otherChatResult;

  await chatService.streamMessage('chat-1', 1, 'oi', 'qwen2.5-coder:7b', undefined, {
    signal: client.signal,
    onToken: () => {
      outsiderResult = chatService.requestStop(2, 'chat-1'); // outro usuário
      otherChatResult = chatService.requestStop(1, 'chat-2'); // outro chat
      client.abort();
    }
  });

  assert.equal(outsiderResult, false);
  assert.equal(otherChatResult, false);
  assert.equal(chatService.requestStop(1, 'chat-1'), false, 'sem stream ativo depois de terminar');
});
