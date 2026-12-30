// Valores de mentira: las pruebas no leen `.env` ni salen a ningún servicio.
const { createHash } = require('node:crypto')
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://nadie:nada@127.0.0.1:1/prueba',
  REDIS_URL: 'redis://127.0.0.1:1',
  JWT_SECRET: 'prueba-prueba-prueba',
  JWT_REFRESH_SECRET: 'prueba-prueba-prueba',
  PUBLIC_SITE_URL: 'https://freaknenglish.com',
  CHAT_MCP_KEYS: `chat:${createHash('sha256').update('k'.repeat(43)).digest('hex')}`,
  CHAT_MCP_PER_MINUTE: '40',
})
