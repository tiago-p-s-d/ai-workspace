const db = require('../db');

/**
 * Service responsible for chat, messages database operations, and Ollama integration.
 */
class ChatService {
  /**
   * 1. Lists all models currently installed locally in Ollama.
   */
  async getInstalledModels() {
    const OLLAMA_URL = process.env.OLLAMA_URL || 'http://host.docker.internal:11434';
    try {
      const res = await fetch(`${OLLAMA_URL}/api/tags`);
      if (!res.ok) throw new Error(`Ollama returned status ${res.status}`);

      const data = await res.json();
      return (data.models || []).map((m) => ({
        name: m.name,
        size: (m.size / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
      }));
    } catch (error) {
      console.error('Error fetching installed Ollama models:', error.message);
      return [];
    }
  }

  /**
   * 2. Unloads active models from GPU/RAM to free up VRAM for the incoming request.
   */
  async unloadActiveModels() {
    const OLLAMA_URL = process.env.OLLAMA_URL || 'http://host.docker.internal:11434';
    try {
      const res = await fetch(`${OLLAMA_URL}/api/ps`);
      if (!res.ok) return;

      const data = await res.json();
      if (data.models && data.models.length > 0) {
        for (const runningModel of data.models) {
          await fetch(`${OLLAMA_URL}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: runningModel.name, keep_alive: 0 })
          });
        }
      }
    } catch (error) {
      console.warn('Warning: Could not unload active models from VRAM:', error.message);
    }
  }

  /**
   * 3. Calls Ollama with dynamic system prompt, custom model, and deterministic settings.
   */
  async getOllamaResponse(messagesHistory, selectedModel, systemPrompt) {
    const OLLAMA_URL = process.env.OLLAMA_URL || 'http://host.docker.internal:11434';
    const MODEL = selectedModel || process.env.OLLAMA_MODEL || 'qwen2.5-coder:14b-instruct-q4_K_M';

    // Free VRAM before loading the target model
    await this.unloadActiveModels();

    // Se o usuário passou um systemPrompt, injeta no início; se não, envia apenas o histórico puro
    const messagesPayload = systemPrompt && systemPrompt.trim()
      ? [{ role: 'system', content: systemPrompt.trim() }, ...messagesHistory]
      : messagesHistory;

    try {
      const response = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          messages: messagesPayload,
          stream: false,
          options: {
            temperature: 0.1,    // Precisão determinística para código
            top_p: 0.85,
            num_ctx: 8192        // Tamanho de contexto seguro para 6GB VRAM + 16GB RAM
            // Remova num_gpu: 99 para permitir a divisão automática com a RAM
          }
        })
      });

      if (!response.ok) {
        throw new Error(`Ollama returned status ${response.status}`);
      }

      const data = await response.json();
      return data.message?.content || 'Unable to retrieve a response from the model.';
    } catch (error) {
      console.error('Error connecting to Ollama:', error.message);
      return 'Sorry, an error occurred while communicating with the local model.';
    }
  }

  /**
   * 4. Fetches all chats owned by a specific user.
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
      .orderBy('created_at', 'desc');
  }

  /**
   * 5. Creates a new chat session for a user (garante retorno seguro do objeto inserido).
   */
  async createChat(userId, title = 'New Chat') {
    const [insertedId] = await db('chats').insert({
      user_id: userId,
      title: title
    });

    const chat = await db('chats')
      .select(
        'id',
        'user_id as userId',
        'title',
        'created_at as createdAt',
        'updated_at as updatedAt'
      )
      .where({ id: insertedId })
      .first();

    if (!chat) {
      throw new Error('FAILED_TO_CREATE_CHAT');
    }

    return chat;
  }

  /**
   * 6. Retrieves message history for a given chat ID.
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
      .orderBy('created_at', 'asc');
  }

  /**
   * 7. Sends user message, generates Ollama response, and stores both in MySQL.
   */
  async sendMessage(chatId, userId, content, selectedModel, systemPrompt) {
    const chat = await db('chats')
      .where({ id: chatId, user_id: userId })
      .first();

    if (!chat) {
      throw new Error('CHAT_NOT_FOUND');
    }

    // 1. Persist user message
    await db('messages').insert({
      chat_id: chatId,
      sender: 'user',
      content
    });

    // 2. Fetch context history
    const history = await db('messages')
      .select('sender', 'content')
      .where({ chat_id: chatId })
      .orderBy('created_at', 'asc');

    const formattedMessages = history.map((msg) => ({
      role: msg.sender === 'assistant' ? 'assistant' : 'user',
      content: msg.content
    }));

    // 3. Request LLM completion with dynamic model and custom systemPrompt
    const assistantContent = await this.getOllamaResponse(
      formattedMessages,
      selectedModel,
      systemPrompt
    );

    // 4. Persist assistant message
    const [messageId] = await db('messages').insert({
      chat_id: chatId,
      sender: 'assistant',
      content: assistantContent
    });

    // 5. Return persisted assistant message
    return db('messages')
      .select(
        'id',
        'chat_id as chatId',
        'sender',
        'content',
        'created_at as createdAt'
      )
      .where({ id: messageId })
      .first();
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
   * 9. Updates the title of an existing chat.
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

    return {
      id: chat.id,
      title,
      createdAt: chat.created_at
    };
  }
}

module.exports = new ChatService();