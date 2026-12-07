const memoryService = require('../services/MemoryService');
const ragService = require('../services/RagService');

class MemoryController {
  async listMemories(req, res) {
    try {
      const memories = await memoryService.listMemories(req.user.id);
      return res.status(200).json(memories);
    } catch (error) {
      console.error('Error listing user memories:', error);
      return res.status(500).json({ message: 'Internal server error while listing memories.' });
    }
  }

  async createMemory(req, res) {
    try {
      const { category, memoryKey, memoryValue, isPinned } = req.body || {};
      if (!memoryValue || typeof memoryValue !== 'string' || !memoryValue.trim()) {
        return res.status(400).json({ message: 'memoryValue is required.' });
      }

      const created = await memoryService.createManualMemory(req.user.id, {
        category,
        memoryKey,
        memoryValue,
        isPinned
      });
      return res.status(201).json(created);
    } catch (error) {
      console.error('Error creating memory:', error);
      return res.status(500).json({ message: 'Internal server error while creating memory.' });
    }
  }

  async updateMemory(req, res) {
    try {
      const memoryId = Number(req.params.memoryId);
      if (!Number.isInteger(memoryId) || memoryId <= 0) {
        return res.status(400).json({ message: 'Invalid memory ID.' });
      }

      const updated = await memoryService.updateMemory(memoryId, req.user.id, req.body || {});
      return res.status(200).json(updated);
    } catch (error) {
      if (error.message === 'MEMORY_NOT_FOUND') {
        return res.status(404).json({ message: 'Memory not found or access denied.' });
      }
      console.error('Error updating memory:', error);
      return res.status(500).json({ message: 'Internal server error while updating memory.' });
    }
  }

  async deleteMemory(req, res) {
    try {
      const memoryId = Number(req.params.memoryId);
      if (!Number.isInteger(memoryId) || memoryId <= 0) {
        return res.status(400).json({ message: 'Invalid memory ID.' });
      }

      await memoryService.deleteMemory(memoryId, req.user.id);
      return res.status(204).send();
    } catch (error) {
      if (error.message === 'MEMORY_NOT_FOUND') {
        return res.status(404).json({ message: 'Memory not found or access denied.' });
      }
      console.error('Error deleting memory:', error);
      return res.status(500).json({ message: 'Internal server error while deleting memory.' });
    }
  }

  async listDocuments(req, res) {
    try {
      const docs = await ragService.listUserDocuments(req.user.id);
      return res.status(200).json(docs);
    } catch (error) {
      console.error('Error listing indexed documents:', error);
      return res.status(500).json({ message: 'Internal server error while listing documents.' });
    }
  }

  async updateDocumentScope(req, res) {
    try {
      const { documentId } = req.params;
      const { scope, chatId } = req.body || {};

      if (scope !== 'global' && scope !== 'chat') {
        return res.status(400).json({ message: 'scope must be "global" or "chat".' });
      }

      const updated = await ragService.updateDocumentScope(documentId, req.user.id, scope, chatId || null);
      return res.status(200).json(updated);
    } catch (error) {
      if (error.message === 'DOCUMENT_NOT_FOUND') {
        return res.status(404).json({ message: 'Document not found or access denied.' });
      }
      console.error('Error updating document scope:', error);
      return res.status(500).json({ message: 'Internal server error while updating document.' });
    }
  }

  async deleteDocument(req, res) {
    try {
      const { documentId } = req.params;
      await ragService.deleteDocument(documentId, req.user.id);
      return res.status(204).send();
    } catch (error) {
      if (error.message === 'DOCUMENT_NOT_FOUND') {
        return res.status(404).json({ message: 'Document not found or access denied.' });
      }
      console.error('Error deleting document:', error);
      return res.status(500).json({ message: 'Internal server error while deleting document.' });
    }
  }
}

module.exports = new MemoryController();
