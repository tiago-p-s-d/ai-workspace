const { Router } = require('express');
const chatController = require('../controllers/ChatController.js');
const authMiddleware = require('../middlewares/auth.middleware.js');

const chatRoutes = Router();

// Aplica autenticação a todos os endpoints
chatRoutes.use(authMiddleware);

// Rota de Modelos disponíveis no Ollama (deve vir antes de rotas com :chatId)
chatRoutes.get('/models', (req, res) => chatController.listModels(req, res));

// Rota de extração de texto de documentos anexados (.docx, .xlsx, .csv, .pdf, .txt, código)
chatRoutes.post('/documents/extract', (req, res) => chatController.extractDocument(req, res));

// Rotas de gerenciamento de Chats
chatRoutes.get('/', (req, res) => chatController.listChats(req, res));
chatRoutes.post('/', (req, res) => chatController.createChat(req, res));
chatRoutes.get('/:chatId', (req, res) => chatController.getChat(req, res));
chatRoutes.delete('/:chatId', (req, res) => chatController.deleteChat(req, res));
chatRoutes.patch('/:chatId', (req, res) => chatController.updateTitle(req, res));

// Rotas de Mensagens (REST tradicional e Streaming SSE)
chatRoutes.get('/:chatId/messages', (req, res) => chatController.getMessages(req, res));
chatRoutes.post('/:chatId/messages', (req, res) => chatController.sendMessage(req, res));
chatRoutes.post('/:chatId/messages/stream', (req, res) => chatController.streamMessage(req, res));
chatRoutes.post('/:chatId/messages/stop', (req, res) => chatController.stopStream(req, res));

module.exports = chatRoutes;