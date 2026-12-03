const UserService = require('../services/UserService');
const jwt = require('jsonwebtoken');

/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
exports.login = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !email.trim() || !password) {
            return res.status(400).json({ error: 'Email and password are required.' });
        }

        const user = await UserService.authenticate(email, password);

        const payload = {
            id: user.id,
            email: user.email,
            name: user.name
        };

        const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '8h' });

        return res.status(200).json({
            message: 'successful login!',
            token,
            user: payload
        });
    } catch (error) {
        return res.status(401).json({ error: error.message });
    }
};