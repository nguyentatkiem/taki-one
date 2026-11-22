import { hostname } from 'node:os';
import { configureStorage, createPool } from '@tva/domain';
import './handlers/core';
import './handlers/g1';
import './handlers/g2';
import './handlers/g3';
import './handlers/g4';
import './handlers/g5';
import './handlers/g6';
import { runWorker } from './loop';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Thiếu DATABASE_URL (xem .env.example)');
  process.exit(1);
}
configureStorage({ dir: process.env.STORAGE_DIR || './storage', secret: process.env.APP_SECRET || 'dev-only-secret' });
const pool = createPool(url, 6);
const workerId = `${hostname()}:${process.pid}`;
const ac = new AbortController();
process.on('SIGINT', () => ac.abort());
process.on('SIGTERM', () => ac.abort());
console.log(`[worker] ${workerId} bắt đầu`);
await runWorker(pool, { workerId, concurrency: Number(process.env.WORKER_CONCURRENCY || 2), signal: ac.signal });
await pool.end();
console.log('[worker] đã dừng');
