const { Router } = require('express');
const chatController = require('../controllers/ChatController.js');
const authMiddleware = require('../middlewares/auth.middleware.js');

const chatRoutes = Router();

// Aplica autenticação a todos os endpoints
chatRoutes.use(authMiddleware);

// Rota de Modelos disponíveis no Ollama (deve vir antes de rotas com :chatId)
chatRoutes.get('/models', (req, res) => chatController.listModels(req, res));

// Rotas de gerenciamento de Chats
chatRoutes.get('/', (req, res) => chatController.listChats(req, res));
chatRoutes.post('/', (req, res) => chatController.createChat(req, res));
chatRoutes.get('/:chatId', (req, res) => chatController.getChat(req, res));
chatRoutes.delete('/:chatId', (req, res) => chatController.deleteChat(req, res));
chatRoutes.patch('/:chatId', (req, res) => chatController.updateTitle(req, res));

// Rotas de Mensagens
chatRoutes.get('/:chatId/messages', (req, res) => chatController.getMessages(req, res));
chatRoutes.post('/:chatId/messages', (req, res) => chatController.sendMessage(req, res));

module.exports = chatRoutes;