require('dotenv').config({ path: '../.env', quiet: true });

const connection = {
  host: process.env.NODE_ENV === 'docker' ? 'db' : process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  ...(process.env.DB_SSL === 'true' ? { ssl: { rejectUnauthorized: false } } : {})
};

const baseConfig = {
  client: 'mysql2',
  connection,
  migrations: {
    directory: './migrations'
  }
};

module.exports = {
  development: baseConfig,
  production: baseConfig
};