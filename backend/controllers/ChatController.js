const chatService = require('../services/ChatService');
const documentService = require('../services/DocumentService');
const ragService = require('../services/RagService');
const memoryService = require('../services/MemoryService');

/**
 * Controller handling HTTP requests related to chats, streaming messages, and document extraction.
 */
class ChatController {
  mapOllamaError(error) {
    if (error.message === 'CHAT_NOT_FOUND') {
      return { status: 404, message: 'Chat not found or access denied.' };
    }
    if (error.message === 'OLLAMA_MODEL_NOT_FOUND') {
      return { status: 404, message: 'Selected model is not installed in Ollama.' };
    }
    if (error.message === 'OLLAMA_UNAVAILABLE') {
      return {
        status: 503,
        message: 'Local LLM service (Ollama) is unreachable. Check if it is running.'
      };
    }
    if (error.message === 'OLLAMA_TIMEOUT') {
      return {
        status: 504,
        message: 'Model inference timed out before completing the response.'
      };
    }
    if (error.message === 'OLLAMA_BAD_RESPONSE' || error.message === 'OLLAMA_EMPTY_RESPONSE') {
      return {
        status: 502,
        message: 'Local model returned an invalid or empty response.'
      };
    }
    if (error.message === 'EXTERNAL_API_KEY_MISSING' || error.message === 'EXTERNAL_API_UNAUTHORIZED') {
      return {
        status: 401,
        message: 'External API key is missing or invalid in backend .env.'
      };
    }
    if (error.message === 'EXTERNAL_API_RATE_LIMIT') {
      return {
        status: 429,
        message: 'External free API rate limit reached. Wait a moment or switch to a local Ollama model.'
      };
    }
    if (error.message === 'EXTERNAL_API_UNAVAILABLE') {
      return {
        status: 503,
        message: 'External LLM API is unreachable. Check your internet connection or use local Ollama.'
      };
    }
    if (error.message === 'EXTERNAL_API_MODEL_NOT_FOUND') {
      return {
        status: 404,
        message: error.detail || 'Selected external API model is not available for your key.'
      };
    }
    if (error.message === 'EXTERNAL_API_BAD_RESPONSE') {
      return {
        status: 502,
        message: error.detail || 'External LLM API returned an invalid response.'
      };
    }
    if (error.message === 'EXTERNAL_MODEL_INVALID') {
      return {
        status: 400,
        message: 'Invalid external model identifier.'
      };
    }
    return { status: 500, message: 'Internal server error while processing message.' };
  }

  async listChats(req, res) {
    try {
      const userId = req.user.id;
      const chats = await chatService.getUserChats(userId);

      return res.status(200).json(chats);
    } catch (error) {
      console.error('Error fetching chats:', error);
      return res.status(500).json({ message: 'Internal server error while fetching chats.' });
    }
  }

  async listModels(req, res) {
    try {
      const models = await chatService.getInstalledModels();
      return res.status(200).json(models);
    } catch (error) {
      if (error.message === 'OLLAMA_UNAVAILABLE') {
        return res.status(503).json({
          message: 'Ollama service is currently unavailable.'
        });
      }
      return res.status(500).json({ message: 'Failed to retrieve installed models.' });
    }
  }

  async extractDocument(req, res) {
    try {
      const userId = req.user.id;
      const { fileName, contentBase64, chatId = null, scope } = req.body || {};
      const extracted = await documentService.extractDocument({ fileName, contentBase64 });

      const defaultScope = fileName && String(fileName).toLowerCase().endsWith('.log') ? 'chat' : 'global';
      const targetScope = scope === 'chat' || scope === 'global' ? scope : defaultScope;

      let ragInfo = {
        documentId: null,
        scope: targetScope,
        chunkCount: 0,
        indexed: false,
        deduplicated: false
      };

      try {
        ragInfo = await ragService.ingestDocument({
          userId,
          chatId,
          scope: targetScope,
          fileName: extracted.fileName,
          fileType: extracted.fileType,
          rawText: extracted.rawText,
          summaryMeta: extracted.baseSummaryMeta
        });
      } catch (ragErr) {
        console.warn('[RAG] Falha ao indexar documento (seguindo com anexo inline):', ragErr.message);
      }

      if (ragInfo.indexed && !ragInfo.deduplicated && ragInfo.scope === 'global') {
        memoryService.enqueueDocumentProfileExtraction({
          userId,
          documentId: ragInfo.documentId,
          fileName: extracted.fileName,
          rawText: extracted.rawText
        });
      }

      let inlineText = extracted.extractedText;
      let inlineTokens = extracted.estimatedTokens;
      let summaryMeta = extracted.summaryMeta;

      if (ragInfo.indexed && extracted.rawText.length > 4000) {
        const preview = extracted.rawText.slice(0, 1400).trimEnd();
        inlineText = `[Document indexed in RAG (id=${ragInfo.documentId}, ${ragInfo.chunkCount} chunks). Initial excerpt:]\n${preview}\n\n[... Full content available automatically via RAG semantic search ...]`;
        inlineTokens = documentService.estimateTokens(inlineText);
        summaryMeta = `${extracted.baseSummaryMeta} • ${ragInfo.chunkCount} RAG chunks`;
      } else if (ragInfo.indexed) {
        summaryMeta = `${extracted.baseSummaryMeta} • ${ragInfo.chunkCount} RAG chunks`;
      }

      return res.status(200).json({
        documentId: ragInfo.documentId,
        scope: ragInfo.scope,
        chunkCount: ragInfo.chunkCount,
        indexed: ragInfo.indexed,
        deduplicated: ragInfo.deduplicated,
        fileName: extracted.fileName,
        fileType: extracted.fileType,
        summaryMeta,
        charCount: inlineText.length,
        originalCharCount: extracted.originalCharCount,
        estimatedTokens: inlineTokens,
        truncated: extracted.truncated && !ragInfo.indexed,
        extractedText: inlineText
      });
    } catch (error) {
      if (error.message === 'INVALID_DOCUMENT_NAME' || error.message === 'EMPTY_DOCUMENT_CONTENT') {
        return res.status(400).json({ message: 'Invalid or empty document file.' });
      }
      if (error.message === 'DOCUMENT_TOO_LARGE') {
        return res.status(413).json({ message: 'Document exceeds the 15 MB size limit.' });
      }
      if (error.message === 'UNSUPPORTED_DOCUMENT_TYPE') {
        return res.status(415).json({
          message: 'Unsupported file format. Upload Word (.docx), Excel/CSV (.xlsx, .xls, .csv, .ods), PDF (.pdf), or text/code files.'
        });
      }
      if (error.message === 'DOCUMENT_NO_READABLE_TEXT') {
        return res.status(422).json({
          message: 'No readable text could be extracted from this file (e.g. scanned image PDF).'
        });
      }
      console.error('Error extracting document:', error);
      return res.status(500).json({ message: 'Failed to read document content.' });
    }
  }

  async createChat(req, res) {
    try {
      const userId = req.user.id;
      const { title } = req.body;

      const newChat = await chatService.createChat(userId, title);

      return res.status(201).json(newChat);
    } catch (error) {
      console.error('Error creating chat:', error);
      return res.status(500).json({ message: 'Internal server error while creating chat.' });
    }
  }

  async getChat(req, res) {
    try {
      const userId = req.user.id;
      const { chatId } = req.params;

      const chat = await chatService.getChatById(chatId, userId);

      return res.status(200).json(chat);
    } catch (error) {
      if (error.message === 'CHAT_NOT_FOUND') {
        return res.status(404).json({ message: 'Chat not found or access denied.' });
      }

      console.error('Error fetching chat:', error);
      return res.status(500).json({ message: 'Internal server error while fetching chat.' });
    }
  }

  async getMessages(req, res) {
    try {
      const userId = req.user.id;
      const { chatId } = req.params;

      const messages = await chatService.getChatMessages(chatId, userId);

      return res.status(200).json(messages);
    } catch (error) {
      if (error.message === 'CHAT_NOT_FOUND') {
        return res.status(404).json({ message: 'Chat not found or access denied.' });
      }

      console.error('Error fetching messages:', error);
      return res.status(500).json({ message: 'Internal server error while fetching messages.' });
    }
  }

  async sendMessage(req, res) {
    try {
      const userId = req.user.id;
      const { chatId } = req.params;
      const { content, model, systemPrompt } = req.body;

      if (!content || !content.trim()) {
        return res.status(400).json({ message: 'Message content cannot be empty.' });
      }

      const response = await chatService.sendMessage(
        chatId,
        userId,
        content,
        model,
        systemPrompt
      );

      return res.status(201).json(response);
    } catch (error) {
      const mapped = this.mapOllamaError(error);
      if (mapped.status === 500) {
        console.error('Error sending message:', error);
      }
      return res.status(mapped.status).json({ message: mapped.message });
    }
  }

  /**
   * Streams assistant tokens in real time via Server-Sent Events (SSE)
   * and aborts Ollama GPU generation immediately if the client disconnects.
   */
  async streamMessage(req, res) {
    const userId = req.user.id;
    const { chatId } = req.params;
    const { content, model, systemPrompt } = req.body || {};

    if (!content || !content.trim()) {
      return res.status(400).json({ message: 'Message content cannot be empty.' });
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const writeEvent = (payload) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    try {
      const result = await chatService.streamMessage(
        chatId,
        userId,
        content,
        model,
        systemPrompt,
        {
          signal: abortController.signal,
          onContextMeta: (meta) => writeEvent({ type: 'context_meta', ...meta }),
          onToken: (token) => writeEvent({ type: 'token', token })
        }
      );

      writeEvent({
        type: 'done',
        stoppedByUser: result.stoppedByUser,
        message: result.message,
        telemetry: result.telemetry,
        updatedTitle: result.updatedTitle
      });
      res.end();
    } catch (error) {
      const mapped = this.mapOllamaError(error);
      if (mapped.status === 500) {
        console.error('Error streaming message:', error);
      }
      writeEvent({
        type: 'error',
        status: mapped.status,
        message: mapped.message
      });
      res.end();
    }
  }

  /**
   * Parada explícita da geração em andamento (botão Parar). Responde 202 imediatamente;
   * a resposta parcial salva chega pelo próprio stream SSE aberto, no evento `done`.
   */
  async stopStream(req, res) {
    const stopped = chatService.requestStop(req.user.id, req.params.chatId);
    return res.status(202).json({ stopped });
  }

  async deleteChat(req, res) {
    try {
      const userId = req.user.id;
      const { chatId } = req.params;

      await chatService.deleteChat(chatId, userId);

      return res.status(204).send();
    } catch (error) {
      if (error.message === 'CHAT_NOT_FOUND') {
        return res.status(404).json({ message: 'Chat not found or access denied.' });
      }

      console.error('Error deleting chat:', error);
      return res.status(500).json({ message: 'Internal server error while deleting chat.' });
    }
  }

  async updateTitle(req, res) {
    try {
      const userId = req.user.id;
      const { chatId } = req.params;
      const { title } = req.body;

      if (!title || !title.trim()) {
        return res.status(400).json({ message: 'Title cannot be empty.' });
      }

      const updatedChat = await chatService.updateChatTitle(chatId, userId, title.trim());

      return res.status(200).json(updatedChat);
    } catch (error) {
      if (error.message === 'CHAT_NOT_FOUND') {
        return res.status(404).json({ message: 'Chat not found or access denied.' });
      }

      console.error('Error updating chat title:', error);
      return res.status(500).json({ message: 'Internal server error while updating chat title.' });
    }
  }
}

module.exports = new ChatController();
