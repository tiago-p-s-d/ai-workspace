const { Router } = require('express');
const memoryController = require('../controllers/MemoryController');
const authMiddleware = require('../middlewares/auth.middleware');

const memoryRoutes = Router();

memoryRoutes.use(authMiddleware);

// Rotas estáticas /documents antes de rotas dinâmicas /:memoryId
memoryRoutes.get('/documents', (req, res) => memoryController.listDocuments(req, res));
memoryRoutes.patch('/documents/:documentId', (req, res) => memoryController.updateDocumentScope(req, res));
memoryRoutes.delete('/documents/:documentId', (req, res) => memoryController.deleteDocument(req, res));

// Rotas de Memória Global do Usuário
memoryRoutes.get('/', (req, res) => memoryController.listMemories(req, res));
memoryRoutes.post('/', (req, res) => memoryController.createMemory(req, res));
memoryRoutes.patch('/:memoryId', (req, res) => memoryController.updateMemory(req, res));
memoryRoutes.delete('/:memoryId', (req, res) => memoryController.deleteMemory(req, res));

module.exports = memoryRoutes;
