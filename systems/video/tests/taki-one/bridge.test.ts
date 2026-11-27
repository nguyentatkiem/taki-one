import { createHmac, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { NAV_ITEMS } from '../../packages/contracts/src/nav';
import { submitVersionForReview } from '@tva/domain';
import { CHANNELS, USERS } from '../../fixtures/demo/ids';
import { createVersion, createVideo, WS } from '../factories';
import { makeApp, OWNER_EMAIL, setupTestDb } from '../helpers';

const SECRET = randomBytes(32).toString('hex');
let pool: Pool;
let app: FastifyInstance;

const sign = (payload: object, key = SECRET) => {
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${p}.${createHmac('sha256', key).update(p).digest('base64url')}`;
};
const claims = (over: Record<string, unknown> = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return { v: 1, aud: 'video', email: OWNER_EMAIL, iat: now, exp: now + 60, jti: randomBytes(8).toString('hex'), ...over };
};
const bearerApr = (key = SECRET, id = 'video') => `Bearer ${createHmac('sha256', key).update(`approvals:${id}`).digest('hex')}`;
const sso = (assertion: string) => app.inject({ method: 'POST', url: '/api/taki/v1/sso', payload: { assertion } });
const bearer = (key = SECRET, id = 'video') => `Bearer ${createHmac('sha256', key).update(`summary:${id}`).digest('hex')}`;

beforeAll(async () => {
  process.env.TAKI_ONE_SECRET = SECRET;
  ({ pool } = await setupTestDb('taki_one'));
  app = await makeApp(pool);
});
afterAll(async () => {
  delete process.env.TAKI_ONE_SECRET;
  await app?.close();
  await pool?.end();
});

describe('TAKI ONE SSO', () => {
  it('assertion hợp lệ tạo phiên, cookie gọi được /api/v1/me', async () => {
    const r = await sso(sign(claims({ email: OWNER_EMAIL.toUpperCase() })));
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.data.ok).toBe(true);
    expect(b.data.user.email).toBe(OWNER_EMAIL);
    expect(b.data.tenant_id).toBeTruthy();
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    expect(cookie).toMatch(/^tva_session=/);
    const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe(OWNER_EMAIL);
    const a = await pool.query(`select after from audit_events where action = 'auth.login' order by created_at desc limit 1`);
    expect(JSON.stringify(a.rows[0].after)).toContain('TAKI ONE SSO');
  });
  it('chữ ký sai bị từ chối', async () => {
    expect((await sso(sign(claims(), randomBytes(32).toString('hex')))).statusCode).toBe(401);
  });
  it('sai aud bị từ chối', async () => {
    expect((await sso(sign(claims({ aud: 'crm' })))).statusCode).toBe(401);
  });
  it('hết hạn và thời hạn quá 120 giây bị từ chối', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(sign(claims({ iat: now - 100, exp: now - 10 })))).statusCode).toBe(401);
    expect((await sso(sign(claims({ iat: now, exp: now + 600 })))).statusCode).toBe(401);
  });
  it('jti dùng lại bị từ chối', async () => {
    const a = sign(claims());
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
  });
  it('email không tồn tại trả 403 SSO_USER_NOT_FOUND', async () => {
    const r = await sso(sign(claims({ email: 'khong.co@nowhere.test' })));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'SSO_USER_NOT_FOUND' });
  });
});

describe('TAKI ONE summary', () => {
  it('trường nav đúng cấu trúc và khớp menu web', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer(), 'x-taki-one-email': OWNER_EMAIL } });
    const nav = r.json().nav;
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThanOrEqual(1);
    const items = nav.flatMap((g: any) => {
      expect(typeof g.group).toBe('string');
      expect(g.group.length).toBeGreaterThan(0);
      return g.items;
    });
    expect(items.length).toBe(NAV_ITEMS.length);
    expect(items.length).toBeLessThanOrEqual(60);
    for (const it of items) {
      expect(it.label.length).toBeGreaterThan(0);
      expect(it.label.length).toBeLessThanOrEqual(60);
      expect(it.path.startsWith('/')).toBe(true);
    }
    expect(items.map((i: any) => i.path)).toEqual(NAV_ITEMS.map((n) => n.to));
    expect(items.map((i: any) => i.label)).toEqual(NAV_ITEMS.map((n) => n.label));
  });

  it('sai token 401, thiếu token 401', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/taki/v1/summary' })).statusCode).toBe(401);
    const r = await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer(randomBytes(32).toString('hex')) } });
    expect(r.statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer(SECRET, 'crm') } })).statusCode).toBe(401);
  });
  it('đúng token trả đúng schema', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer(), 'x-taki-one-email': OWNER_EMAIL } });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe('1.0');
    expect(b.moduleId).toBe('video');
    expect(typeof b.tenantId).toBe('string');
    expect(typeof b.tenantName).toBe('string');
    expect(Number.isNaN(Date.parse(b.updatedAt))).toBe(false);
    expect(b.metrics.length).toBeGreaterThanOrEqual(4);
    expect(b.metrics.length).toBeLessThanOrEqual(8);
    const keys = new Set<string>();
    for (const m of b.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(keys.has(m.key)).toBe(false);
      keys.add(m.key);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(['VND', 'count', 'percent']).toContain(m.unit);
    }
    expect(b.links.length).toBeGreaterThanOrEqual(3);
    for (const l of b.links) expect(l.path.startsWith('/')).toBe(true);
  });
  it('số liệu phản ánh dữ liệu thật của workspace', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer(), 'x-taki-one-email': USERS.manager.email! } });
    const b = r.json();
    const real = await pool.query(`select count(*)::int n from channels where workspace_id = $1 and status = 'active'`, [b.tenantId]);
    expect(b.metrics.find((m: any) => m.key === 'active_channels').value).toBe(real.rows[0].n);
  });
  it('access (v1.3) phản ánh quyền thật theo vai trò, không có email thì bỏ access', async () => {
    const call = async (email?: string) => (await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer(), ...(email ? { 'x-taki-one-email': email } : {}) } })).json();
    const mgr = await call(USERS.manager.email!);
    expect(mgr.access.account.toLowerCase()).toBe(USERS.manager.email!.toLowerCase());
    expect(mgr.access.roles[0].key).toBe('manager');
    expect(mgr.access.can).toEqual({ read: true, create: true, approve: true, export: true, admin: false });
    expect(mgr.access.adminPath).toBeNull();
    expect(mgr.access.mfa).toBeNull();
    expect(mgr.access.sensitive.length).toBeLessThanOrEqual(6);
    const op = await call(USERS.operator.email!);
    expect(op.access.can.approve).toBe(false);
    expect(op.access.can.create).toBe(true);
    const own = await call(OWNER_EMAIL);
    expect(own.access.can.admin).toBe(true);
    expect(own.access.adminPath).toBe('/settings?tab=members');
    expect((await call()).access).toBeUndefined();
    expect(mgr.links.length).toBeLessThanOrEqual(8);
    expect(mgr.links.some((l: any) => l.path === '/runs')).toBe(true);
  });
});

describe('TAKI ONE approvals', () => {
  const get = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/taki/v1/approvals', headers });
  it('sai token 401, thiếu token 401, token của summary không dùng được', async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get({ authorization: bearerApr(randomBytes(32).toString('hex')) })).statusCode).toBe(401);
    expect((await get({ authorization: bearer() })).statusCode).toBe(401);
  });
  it('đúng token trả đúng schema, total khớp đếm DB', async () => {
    // Tạo dữ liệu thật trong database kiểm thử riêng: 2 yêu cầu duyệt, một cái quá hạn.
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const videoId = await createVideo(pool, { channel_id: CHANNELS.taki_tt, stage: 'checking', title: `Video chờ duyệt ${i}` });
      const v = await createVersion(pool, videoId, { status: 'checking' });
      ids.push((await submitVersionForReview(pool, WS, v.id)).id);
    }
    await pool.query(`update approvals set due_at = now() - interval '1 day' where id = $1`, [ids[0]]);
    const r = await get({ authorization: bearerApr(), 'x-taki-one-email': USERS.manager.email! });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe('1.0');
    expect(b.moduleId).toBe('video');
    expect(typeof b.tenantId).toBe('string');
    const real = await pool.query(`select count(*)::int n from approvals where workspace_id = $1 and decision = 'pending'`, [b.tenantId]);
    expect(b.total).toBe(real.rows[0].n);
    expect(b.items.length).toBe(Math.min(50, b.total));
    expect(b.total).toBeGreaterThan(0);
    for (const it of b.items) {
      expect(typeof it.id).toBe('string');
      expect(it.title.length).toBeGreaterThan(0);
      expect(it.kind.length).toBeLessThanOrEqual(40);
      expect(['pending', 'overdue']).toContain(it.status);
      expect([null, 'high', 'medium', 'low']).toContain(it.priority);
      expect(it.amountVnd === null || Number.isInteger(it.amountVnd)).toBe(true);
      expect(it.requester === null || typeof it.requester === 'string').toBe(true);
      expect(Number.isNaN(Date.parse(it.createdAt))).toBe(false);
      expect(it.path).toBe(`/approvals/${it.id}`);
    }
    expect(b.tenantId).toBe(WS);
    expect(b.items.find((i: any) => i.id === ids[0]).status).toBe('overdue');
    expect(b.items.find((i: any) => i.id === ids[1]).status).toBe('pending');
    expect(b.items.find((i: any) => i.id === ids[1]).title).toContain('Video chờ duyệt 1');
    const times = b.items.map((i: any) => Date.parse(i.createdAt));
    expect([...times].sort((x, y) => y - x)).toEqual(times);
  });
});

describe('TAKI ONE approvals theo phạm vi kênh', () => {
  it('operator chỉ thấy yêu cầu thuộc kênh được giao; manager thấy tất cả', async () => {
    const videoId = await createVideo(pool, { channel_id: CHANNELS.remin_fb, stage: 'checking', title: 'Video kênh ngoài phạm vi' });
    const v = await createVersion(pool, videoId, { status: 'checking' });
    const out = (await submitVersionForReview(pool, WS, v.id)).id;
    const call = (email: string) => app.inject({ method: 'GET', url: '/api/taki/v1/approvals', headers: { authorization: bearerApr(), 'x-taki-one-email': email } });
    const mgr = (await call(USERS.manager.email!)).json();
    const op = (await call(USERS.operator.email!)).json();
    expect(mgr.items.some((i: any) => i.id === out)).toBe(true);
    expect(op.items.some((i: any) => i.id === out)).toBe(false);
    expect(op.total).toBe(mgr.total - 1);
  });
});

describe('TAKI ONE search (v1.6)', () => {
  const sb = (key = SECRET) => `Bearer ${createHmac('sha256', key).update('search:video').digest('hex')}`;
  const search = (qq: string, email?: string, auth = sb()) =>
    app.inject({ method: 'GET', url: `/api/taki/v1/search?q=${encodeURIComponent(qq)}`, headers: { authorization: auth, ...(email ? { 'x-taki-one-email': email } : {}) } });
  it('401 sai token/token summary; 403 khi không xác định người xem', async () => {
    expect((await search('video', USERS.manager.email!, 'Bearer sai')).statusCode).toBe(401);
    expect((await search('video', USERS.manager.email!, bearer())).statusCode).toBe(401);
    expect((await search('video')).statusCode).toBe(403);
    expect((await search('video', 'khongco@example.com')).statusCode).toBe(403);
  });
  it('khớp không dấu, đúng schema; operator không thấy video kênh ngoài phạm vi', async () => {
    const inId = await createVideo(pool, { channel_id: CHANNELS.taki_tt, stage: 'script', title: 'Bí Quyết Đặc Biệt Trong Phạm Vi' });
    const outId = await createVideo(pool, { channel_id: CHANNELS.remin_fb, stage: 'script', title: 'Bí Quyết Đặc Biệt Ngoài Phạm Vi' });
    const mgr = (await search('bi quyet dac biet', USERS.manager.email!)).json();
    expect(mgr).toMatchObject({ schemaVersion: '1.0', moduleId: 'video' });
    expect(mgr.items.map((i: any) => i.path)).toEqual(expect.arrayContaining([`/production/videos/${inId}`, `/production/videos/${outId}`]));
    for (const i of mgr.items) {
      expect(typeof i.type).toBe('string');
      expect(i.path.startsWith('/')).toBe(true);
    }
    const op = (await search('bi quyet dac biet', USERS.operator.email!)).json();
    expect(op.items.some((i: any) => i.path === `/production/videos/${outId}`)).toBe(false);
    expect((await search('b', USERS.manager.email!)).json().items).toEqual([]);
  });
});

describe('TAKI ONE khi không có TAKI_ONE_SECRET', () => {
  it('mọi route trả 404', async () => {
    const saved = process.env.TAKI_ONE_SECRET;
    delete process.env.TAKI_ONE_SECRET;
    try {
      expect((await sso(sign(claims()))).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/taki/v1/summary', headers: { authorization: bearer() } })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/taki/v1/approvals', headers: { authorization: bearerApr() } })).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = saved;
    }
  });
});
