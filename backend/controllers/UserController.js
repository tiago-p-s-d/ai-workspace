const UserService = require('../services/UserService');

/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
exports.store = async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !name.trim() || !email || !email.trim() || !password) {
            return res.status(400).json({ error: 'Name, email, and password are required.' });
        }

        if (password.length < 6) {
            return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
        }

        const userId = await UserService.createUser({ name, email, password });
        
        return res.status(201).json({ id: userId, name: name.trim() });
    } catch (error) {
        if (error.message === 'EMAIL_ALREADY_EXISTS') {
            return res.status(409).json({ error: 'An account with this email already exists.' });
        }
        console.error('Error in UserController:', error);
        return res.status(500).json({ error: 'Internal server error while creating user.' });
    }
};