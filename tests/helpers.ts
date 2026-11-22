import type { FastifyInstance } from 'fastify';
import { createPool, type Pool } from '@tva/domain';
import { mockControl } from '@tva/adapters';
import { buildApp } from '../apps/api/src/app';
import { runWorker } from '../apps/worker/src/index';
import { ensureDatabase, migrate } from '../database/migrate';
import { seedAll } from '../fixtures/seed';

export const OWNER_EMAIL = 'owner@test.local';
export const PASSWORD = 'mat-khau-kiem-thu-123';

/**
 * Mỗi file kiểm thử dùng database riêng tva_test_<name>: tạo mới, migrate, seed.
 * Mặc định chỉ seed phần nền demo (workspace, người dùng, vai trò, thương hiệu, kênh, kết nối, ngân sách, preset).
 * groups: [2] để seed thêm dữ liệu demo của nhóm 2... Test nên tự tạo dữ liệu mình cần (tests/factories.ts).
 */
export async function setupTestDb(name: string, opts: { demo?: boolean; groups?: number[] } = {}): Promise<{ pool: Pool; url: string }> {
  const base = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!base) throw new Error('Thiếu TEST_DATABASE_URL');
  const u = new URL(base);
  u.pathname = `/tva_test_${name.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}`;
  const url = u.toString();
  await ensureDatabase(url, { recreate: true });
  await migrate(url);
  await seedAll(url, { demo: opts.demo !== false, ownerEmail: OWNER_EMAIL, ownerPassword: PASSWORD, groups: opts.groups ?? [] });
  mockControl.reset();
  return { pool: createPool(url, 8), url };
}

export type Api = {
  get: (url: string) => Promise<{ status: number; body: any }>;
  post: (url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  put: (url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  patch: (url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  del: (url: string, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
};

export async function makeApp(pool: Pool): Promise<FastifyInstance> {
  const app = await buildApp({ pool });
  await app.ready();
  return app;
}

/** Đăng nhập và (tuỳ chọn) chuyển sang workspace chỉ định; trả client API có cookie. */
export async function login(app: FastifyInstance, email = OWNER_EMAIL, workspaceId?: string, password = PASSWORD): Promise<Api> {
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  if (r.statusCode !== 200) throw new Error(`Đăng nhập lỗi ${r.statusCode}: ${r.body}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({
      method: method as any,
      url: url.startsWith('/api') ? url : `/api/v1${url}`,
      payload: body === undefined ? undefined : (body as any),
      headers: { cookie, 'x-tva-client': 'web', ...headers },
    });
    let json: any = null;
    try {
      json = res.json();
    } catch {
      json = res.body;
    }
    return { status: res.statusCode, body: json };
  };
  const api: Api = {
    get: (u) => call('GET', u),
    post: (u, b, h) => call('POST', u, b ?? {}, h),
    put: (u, b, h) => call('PUT', u, b ?? {}, h),
    patch: (u, b, h) => call('PATCH', u, b ?? {}, h),
    del: (u, h) => call('DELETE', u, undefined, h),
  };
  if (workspaceId) {
    const s = await api.post('/session/workspace', { workspace_id: workspaceId });
    if (s.status !== 200) throw new Error(`Đổi workspace lỗi: ${JSON.stringify(s.body)}`);
  }
  return api;
}

/** Chạy worker tới khi hàng đợi trống (tối đa n lượt). */
export async function drainJobs(pool: Pool, rounds = 20) {
  for (let i = 0; i < rounds; i++) {
    const r = await pool.query(`select count(*)::int n from jobs where status = 'queued' and run_at <= now()`);
    if (!r.rows[0].n) return;
    await runWorker(pool, { workerId: `test-${i}`, concurrency: 4, once: true });
  }
}
