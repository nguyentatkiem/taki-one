import { createPool } from '@tva/domain';
import { buildApp } from './app';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Thiếu DATABASE_URL (xem .env.example)');
  process.exit(1);
}
const pool = createPool(url);
const app = await buildApp({ pool, logger: true });
const port = Number(process.env.API_PORT || 8995);
await app.listen({ host: '127.0.0.1', port });
const stop = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
