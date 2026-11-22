/**
 * Sinh docs/API.md từ các route đã đăng ký trong Fastify (hợp đồng nội bộ /api/v1).
 * Dùng: tsx --env-file-if-exists=.env scripts/gen-api-doc.ts
 */
import { writeFileSync } from 'node:fs';
import { createPool } from '@tva/domain';
import { buildApp } from '../apps/api/src/app';

const pool = createPool(process.env.DATABASE_URL!, 1);
const app = await buildApp({ pool });
const routes: { method: string; url: string }[] = [];
app.addHook('onRoute', (r) => {
  const methods = Array.isArray(r.method) ? r.method : [r.method];
  for (const m of methods) if (m !== 'HEAD') routes.push({ method: m, url: r.url });
});
await app.ready();
await app.close();
await pool.end();
