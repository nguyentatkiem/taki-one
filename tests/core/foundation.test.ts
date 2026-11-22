import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { USERS, WS_DEMO, WS_MAIN } from '../../fixtures/demo/ids';
import { login, makeApp, setupTestDb } from '../helpers';

let pool: Pool;
let app: FastifyInstance;

beforeAll(async () => {
  ({ pool } = await setupTestDb('core'));
  app = await makeApp(pool);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('nền tảng API', () => {
  it('chưa đăng nhập trả 401 theo phong bì lỗi chuẩn', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/me' });
    expect(r.statusCode).toBe(401);
    const b = r.json();
    expect(b.error.code).toBe('unauthenticated');
    expect(b.request_id).toMatch(/^req_/);
    expect(JSON.stringify(b)).not.toMatch(/stack|at Object/);
  });
  it('đăng nhập, xem me, đổi workspace demo', async () => {
    const api = await login(app);
    const me = await api.get('/me');
    expect(me.status).toBe(200);
    expect(me.body.data.workspace.id).toBe(WS_MAIN);
    expect(me.body.data.workspaces.length).toBe(2);
    const sw = await api.post('/session/workspace', { workspace_id: WS_DEMO });
    expect(sw.status).toBe(200);
    const me2 = await api.get('/me');
    expect(me2.body.data.workspace.is_demo).toBe(true);
  });
  it('mutation thiếu header x-tva-client bị chặn', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/session/workspace', payload: { workspace_id: WS_DEMO } });
    expect(r.statusCode).toBe(403);
  });
  it('người dùng không thuộc workspace không đổi sang được (404)', async () => {
    const api = await login(app, USERS.viewer.email!);
    const r = await api.post('/session/workspace', { workspace_id: WS_MAIN });
    expect(r.status).toBe(404);
  });
  it('tìm kiếm toàn cục trả kết quả trong workspace', async () => {
    const api = await login(app, undefined, WS_DEMO);
    const r = await api.get('/search?q=REMIN');
    expect(r.status).toBe(200);
    expect(r.body.data.some((x: any) => x.type === 'brand')).toBe(true);
  });
});
