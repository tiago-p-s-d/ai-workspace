const db = require('../db');
const bcrypt = require('bcryptjs');

/**
 * @param {Object} userData
 * @param {string} userData.name
 * @param {string} userData.email
 * @param {string} userData.password - Plain text password
 * @returns {Promise<number>} ID of the created user
 */
const createUser = async ({ name, email, password }) => {
    const saltRounds = 10;
    const normalizedEmail = email.trim().toLowerCase();
    const trimmedName = name.trim();

    const password_hash = await bcrypt.hash(password, saltRounds);

    try {
        const [id] = await db('users').insert({
            name: trimmedName,
            email: normalizedEmail,
            password_hash
        });

        return id;
    } catch (error) {
        if (error && error.code === 'ER_DUP_ENTRY') {
            const dupError = new Error('EMAIL_ALREADY_EXISTS');
            throw dupError;
        }
        throw error;
    }
};

/**
 * @param {string} email
 * @param {string} password
 * @returns {Promise<Object>} User object if authentication is successful
 * @throws {Error} If credentials are invalid
 */
const authenticate = async (email, password) => {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await db('users').where({ email: normalizedEmail }).first();
    
    if (!user) {
        throw new Error('Invalid credentials');
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
        throw new Error('Invalid credentials');
    }

    return { id: user.id, name: user.name, email: user.email };
};

module.exports = { createUser, authenticate };