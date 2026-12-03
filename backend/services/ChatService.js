const crypto = require('crypto');
const db = require('../db');

const DEFAULT_SYSTEM_PROMPT = [
  'You are a senior AI software engineering assistant running locally inside AI Workspace.',
  'You have full access to the messages in the current conversation history provided in this request; always consult and reference earlier messages in this chat when answering follow-up questions.',
  'Reply in the same language used by the user, follow all constraints strictly, avoid repetitive disclaimers, and stop immediately once the requested answer is complete.'
].join(' ');

/**
 * Service responsible for chat, messages database operations, and Ollama integration.
 */
class ChatService {
  getOllamaUrl() {
    return (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/+$/, '');
  }

  /**
   * 1. Lists all models currently installed locally in Ollama.
   */
  async getInstalledModels() {
    const OLLAMA_URL = this.getOllamaUrl();
    try {
      const res = await fetch(`${OLLAMA_URL}/api/tags`, {
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) {
        throw new Error(`OLLAMA_HTTP_${res.status}`);
      }

      const data = await res.json();
      return (data.models || []).map((m) => ({
        name: m.name,
        size: (m.size / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
      }));
    } catch (error) {
      console.error('Error fetching installed Ollama models:', error.message);
      const err = new Error('OLLAMA_UNAVAILABLE');
      err.cause = error;
      throw err;
    }
  }

  /**
   * 2. Unloads only OTHER active models from VRAM, keeping targetModel warm if already loaded.
   */
  async ensureTargetModelReady(targetModel) {
    const OLLAMA_URL = this.getOllamaUrl();
    try {
      const res = await fetch(`${OLLAMA_URL}/api/ps`, {
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return;

      const data = await res.json();
      if (Array.isArray(data.models) && data.models.length > 0) {
        for (const runningModel of data.models) {
          if (runningModel.name !== targetModel) {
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
    return Math.ceil((text || '').length / 3.5) + 6;
  }

  /**
   * Keeps the most recent messages that fit safely inside the input token budget,
   * preventing llama.cpp context-shifting from erasing the system prompt or user instructions.
   */
  fitHistoryToBudget(messagesHistory, maxHistoryTokens) {
    if (!Array.isArray(messagesHistory) || messagesHistory.length === 0) {
      return [];
    }

    const selected = [];
    let usedTokens = 0;

    for (let i = messagesHistory.length - 1; i >= 0; i--) {
      const msg = messagesHistory[i];
      const msgTokens = this.estimateTokens(msg.content);
      const isLatestUserPrompt = i === messagesHistory.length - 1;

      if (!isLatestUserPrompt && usedTokens + msgTokens > maxHistoryTokens) {
        break;
      }

      selected.unshift(msg);
      usedTokens += msgTokens;
    }

    return selected;
  }

  /**
   * 3. Calls Ollama with dynamic system prompt, anti-loop sampling, and context budget protection.
   */
  async getOllamaResponse(messagesHistory, selectedModel, systemPrompt) {
    const OLLAMA_URL = this.getOllamaUrl();
    const MODEL =
      (typeof selectedModel === 'string' && selectedModel.trim()) ||
      process.env.OLLAMA_MODEL ||
      'qwen2.5-coder:7b';
    const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX) || 6144;
    const CONFIGURED_PREDICT = Number(process.env.OLLAMA_NUM_PREDICT) || 2048;
    const NUM_PREDICT = Math.min(CONFIGURED_PREDICT, Math.floor(NUM_CTX * 0.55));
    const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '10m';
    const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 180000;

    // Reasoning models (<think>) require higher temperature (~0.6) to avoid endless thought loops
    const isReasoningModel = /(deepseek-r1|qwq|qwen3)/i.test(MODEL);

    // Only free VRAM when switching to a different model
    await this.ensureTargetModelReady(MODEL);

    const activeSystemPrompt =
      typeof systemPrompt === 'string' && systemPrompt.trim()
        ? systemPrompt.trim()
        : DEFAULT_SYSTEM_PROMPT;

    const systemTokens = this.estimateTokens(activeSystemPrompt);
    const maxHistoryTokens = Math.max(512, NUM_CTX - NUM_PREDICT - systemTokens - 128);
    const boundedHistory = this.fitHistoryToBudget(messagesHistory, maxHistoryTokens);

    const messagesPayload = [
      { role: 'system', content: activeSystemPrompt },
      ...boundedHistory
    ];

    let response;
    try {
      response = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        body: JSON.stringify({
          model: MODEL,
          messages: messagesPayload,
          stream: false,
          keep_alive: KEEP_ALIVE,
          options: {
            num_ctx: NUM_CTX,
            num_predict: NUM_PREDICT,
            temperature: isReasoningModel ? 0.6 : 0.3,
            top_p: isReasoningModel ? 0.95 : 0.9,
            min_p: 0.05,
            repeat_penalty: isReasoningModel ? 1.05 : 1.1,
            repeat_last_n: 128
          }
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

    // Log inference telemetry for AI Engineering observability
    const loadMs = data.load_duration ? (data.load_duration / 1e6).toFixed(0) : '0';
    const evalSec = data.eval_duration ? data.eval_duration / 1e9 : 0;
    const tokPerSec = evalSec > 0 && data.eval_count ? (data.eval_count / evalSec).toFixed(2) : 'n/a';
    console.log(
      `[Ollama Telemetry] model=${MODEL} | stop=${data.done_reason ?? 'unknown'} | load=${loadMs}ms | prompt_tokens=${data.prompt_eval_count ?? 0}/${NUM_CTX} | completion_tokens=${data.eval_count ?? 0}/${NUM_PREDICT} | speed=${tokPerSec} tok/s`
    );

    return content;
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
   * 5. Fetches metadata for a single chat verifying user ownership.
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

    return chat;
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
   * 8. Requests Ollama completion first and atomically persists both messages only on success.
   */
  async sendMessage(chatId, userId, content, selectedModel, systemPrompt) {
    const chat = await db('chats')
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    const trimmedContent = content.trim();

    // 1. Fetch existing context history without writing tentative data yet
    const history = await db('messages')
      .select('sender', 'content')
      .where({ chat_id: chatId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');

    const formattedMessages = [
      ...history.map((msg) => ({
        role: msg.sender === 'assistant' ? 'assistant' : 'user',
        content:
          msg.sender === 'assistant'
            ? msg.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
            : msg.content
      })),
      { role: 'user', content: trimmedContent }
    ];

    // 2. Request LLM completion (throws typed errors if Ollama fails — zero DB pollution)
    const assistantContent = await this.getOllamaResponse(
      formattedMessages,
      selectedModel,
      systemPrompt
    );

    // 3. Persist user turn + assistant turn + chat activity timestamp atomically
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
   * 8. Deletes a chat session and all associated messages.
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

      return true;
    });
  }

  /**
   * 10. Updates the title of an existing chat.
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