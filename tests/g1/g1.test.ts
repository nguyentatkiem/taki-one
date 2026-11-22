import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { DomainError, type Pool } from '@tva/domain';
import { createRun, PRESET_WORKFLOWS } from '@tva/workflows';
import { BRANDS, CHANNELS, CONNECTIONS, USERS, WS_DEMO, WS_MAIN } from '../../fixtures/demo/ids';
import { createVideo } from '../factories';
import { login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let owner: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g1_main'));
  app = await makeApp(pool);
  owner = await login(app, undefined, WS_DEMO);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('S02 thương hiệu', () => {
  it('tạo nháp, tên dưới 2 ký tự báo lỗi tại trường', async () => {
    const bad = await owner.post('/brands', { name: 'A' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.field_errors.name).toBeTruthy();
    const draft = await owner.post('/brands', { name: 'Thương hiệu nháp', status: 'draft' });
    expect(draft.status).toBe(201);
    expect(draft.body.data.status).toBe('draft');
    const active = await owner.post('/brands', { name: 'Kích hoạt thiếu', status: 'active' });
    expect(active.status).toBe(400);
    expect(active.body.error.field_errors.audience).toBeTruthy();
  });
  it('PATCH sai revision trả 409, đúng revision thì tăng revision', async () => {
    const b = await owner.get(`/brands/${BRANDS.taki}`);
    const rev = b.body.data.revision;
    const okRes = await owner.patch(`/brands/${BRANDS.taki}`, { expected_revision: rev, data: { cta: 'Nhắn tin nhận tài liệu' } });
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.revision).toBe(rev + 1);
    const stale = await owner.patch(`/brands/${BRANDS.taki}`, { expected_revision: rev, data: { cta: 'Khác' } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('revision_conflict');
    const audit = await owner.get(`/audit?entity_type=brand&entity_id=${BRANDS.taki}`);
    expect(audit.body.data.some((a: any) => a.action === 'brand.update')).toBe(true);
  });
  it('danh sách có số kênh và người quản lý', async () => {
    const r = await owner.get('/brands?limit=100&status=active');
    expect(r.status).toBe(200);
    const taki = r.body.data.find((x: any) => x.id === BRANDS.taki);
    expect(taki.channel_count).toBe(2);
    expect(taki.manager_name).toMatch(/Quân/);
  });
  it('viewer gọi POST /brands bị 403, không đổi dữ liệu', async () => {
    const viewer = await login(app, USERS.viewer.email!, WS_DEMO);
    const before = (await pool.query(`select count(*)::int n from brands`)).rows[0].n;
    const r = await viewer.post('/brands', { name: 'Không được tạo' });
    expect(r.status).toBe(403);
    expect((await pool.query(`select count(*)::int n from brands`)).rows[0].n).toBe(before);
  });
});

describe('AT10 cách ly workspace và phạm vi kênh', () => {
  it('người dùng workspace A hỏi ID thuộc workspace B: 404, không lộ dữ liệu', async () => {
    const mainOwner = await login(app);
    const b = await mainOwner.post('/brands', { name: 'Thương hiệu workspace thật', audience: 'Chủ doanh nghiệp', voice: 'Thẳng', status: 'active' });
    expect(b.status).toBe(201);
    const ch = await mainOwner.post('/channels', { brand_id: b.body.data.id, platform: 'tiktok', name: 'Kênh workspace thật' });
    expect(ch.status).toBe(201);
    const videoId = await createVideo(pool, { ws: WS_MAIN, channel_id: ch.body.data.id, title: 'Video bí mật workspace thật' });
    const demoUser = await login(app, USERS.reviewer.email!, WS_DEMO);
    for (const path of [`/brands/${b.body.data.id}`, `/channels/${ch.body.data.id}`, `/videos/${videoId}`]) {
      const r = await demoUser.get(path);
      expect([403, 404]).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toContain('workspace thật');
    }
    const s = await demoUser.get('/search?q=workspace thật');
    expect(s.body.data.length).toBe(0);
    // gửi workspace_id giả trong body không có tác dụng: server lấy workspace từ phiên
    const p = await demoUser.patch(`/channels/${ch.body.data.id}`, { expected_revision: 1, data: { name: 'Sửa trộm' } });
    expect([403, 404]).toContain(p.status);
  });
  it('người vận hành giới hạn kênh không xem được kênh ngoài phạm vi qua URL trực tiếp', async () => {
    const op = await login(app, USERS.operator.email!, WS_DEMO);
    const out = await op.get(`/channels/${CHANNELS.remin_tt}`);
    expect(out.status).toBe(404);
    const inside = await op.get(`/channels/${CHANNELS.taki_tt}`);
    expect(inside.status).toBe(200);
    const list = await op.get('/channels?limit=100');
    expect(list.body.data.map((c: any) => c.id).sort()).toEqual([CHANNELS.taki_fb, CHANNELS.taki_tt].sort());
    const brand = await op.get(`/brands/${BRANDS.remin}`);
    expect(brand.status).toBe(404);
  });
});

describe('S01 tổng quan', () => {
  it('KPI chưa có dữ liệu trả null kèm lý do, không dùng 0', async () => {
    const main = await login(app);
    const r = await main.get('/overview?period=7d');
    expect(r.status).toBe(200);
    const k = r.body.data.kpis;
    expect(k.views.value).toBeNull();
    expect(k.views.reason).toBeTruthy();
    expect(k.follower_growth.value).toBeNull();
    expect(k.cost_per_video.value).toBeNull();
    expect(k.completed_videos.value).toBe(0);
    expect(k.views.delta).toBeNull();
  });
  it('lọc theo kênh và tính tăng người theo dõi từ snapshot cấp kênh', async () => {
    await pool.query(`insert into metric_snapshots (workspace_id, channel_id, observed_at, metrics, source, collection_method, is_demo) values ($1,$2, now() - interval '10 days', '{"followers":1000}','demo','demo',true), ($1,$2, now() - interval '1 hour', '{"followers":1300}','demo','demo',true)`, [WS_DEMO, CHANNELS.taki_tt]);
    const r = await owner.get(`/overview?period=7d&channel_id=${CHANNELS.taki_tt}`);
    expect(r.body.data.kpis.follower_growth.value).toBe(300);
    expect(r.body.data.kpis.follower_growth.coverage).toBe(1);
    expect(r.body.data.trend.length).toBe(7);
  });
});

describe('S24 vận hành', () => {
  it('dừng khẩn chặn createRun và ghi audit', async () => {
    const r = await owner.post('/system/emergency-stop', { active: true, reason: 'Kiểm thử dừng khẩn' });
    expect(r.status).toBe(200);
    await expect(createRun(pool, { workspace_id: WS_DEMO, graph: PRESET_WORKFLOWS['wf.talking_head'], config_snapshot: {}, no_enqueue: true })).rejects.toBeInstanceOf(DomainError);
    const me = await owner.get('/me');
    expect(me.body.data.workspace.emergency_stop).toBe(true);
    const viewer = await login(app, USERS.viewer.email!, WS_DEMO);
    expect((await viewer.post('/system/emergency-stop', { active: false, reason: 'không được' })).status).toBe(403);
    await owner.post('/system/emergency-stop', { active: false, reason: 'Hết kiểm thử' });
    const run = await createRun(pool, { workspace_id: WS_DEMO, graph: PRESET_WORKFLOWS['wf.talking_head'], config_snapshot: {}, no_enqueue: true });
    expect(run.id).toBeTruthy();
    const audit = await owner.get('/audit?action=system.');
    expect(audit.body.data.map((a: any) => a.action)).toEqual(expect.arrayContaining(['system.emergency_stop', 'system.resume']));
  });
  it('ngắt kết nối không xoá lịch sử; kênh mất kết nối vẫn xem được, chặn bật tự đăng', async () => {
    await pool.query(`insert into metric_snapshots (workspace_id, channel_id, observed_at, metrics, source, collection_method, is_demo) values ($1,$2, now() - interval '3 days', '{"followers":500}','demo','demo',true)`, [WS_DEMO, CHANNELS.remin_tt]);
    const d = await owner.post(`/connections/${CONNECTIONS.demo_mock}/disconnect`);
    expect(d.status).toBe(200);
    expect(d.body.data.status).toBe('disabled');
    const ch = await owner.get(`/channels/${CHANNELS.remin_tt}`);
    expect(ch.status).toBe(200);
    expect(ch.body.data.status).toBe('disconnected');
    expect(ch.body.data.blocked_actions.length).toBeGreaterThan(0);
    expect(ch.body.data.performance.followers).toBe(500);
    const snaps = (await pool.query(`select count(*)::int n from metric_snapshots where channel_id = $1`, [CHANNELS.remin_tt])).rows[0].n;
    expect(snaps).toBeGreaterThan(0);
    const pol = await owner.put(`/publish-policies/${CHANNELS.remin_tt}`, { enabled: true, daily_limit: 2, reschedule_window_minutes: 60 });
    expect(pol.status).toBe(422);
    // kiểm tra lại kết nối mô phỏng → kênh hoạt động trở lại
    const t = await owner.post(`/connections/${CONNECTIONS.demo_mock}/test`);
    expect(t.status).toBe(200);
    expect(t.body.data.status).toBe('connected');
    expect((await owner.get(`/channels/${CHANNELS.remin_tt}`)).body.data.status).toBe('active');
  });
  it('không hạ chủ sở hữu cuối cùng; quản lý không đổi được vai trò', async () => {
    const members = await owner.get('/members');
    const me = members.body.data.find((m: any) => m.role === 'owner');
    const r = await owner.patch(`/members/${me.id}`, { expected_revision: me.revision, role: 'manager' });
    expect(r.status).toBe(422);
    const mgr = await login(app, USERS.manager.email!, WS_DEMO);
    const op = members.body.data.find((m: any) => m.role === 'operator');
    expect((await mgr.patch(`/members/${op.id}`, { expected_revision: op.revision, role: 'manager' })).status).toBe(403);
  });
  it('ngân sách và job vận hành trả số liệu', async () => {
    const b = await owner.get('/budgets');
    expect(b.status).toBe(200);
    expect(b.body.data.some((x: any) => x.period === 'monthly')).toBe(true);
    const put = await owner.put('/budgets', { scope_type: 'workspace', period: 'monthly', limit_minor: 6_000_000, currency: 'VND' });
    expect(put.status).toBe(200);
    const j = await owner.get('/operations/jobs');
    expect(j.status).toBe(200);
    expect(j.body.data).toHaveProperty('counts');
  });
  it('kết nối không lộ secret', async () => {
    await pool.query(`update connections set secret_ref = 'vault://demo/tiktok' where id = $1`, [CONNECTIONS.demo_tiktok]);
    const r = await owner.get('/connections');
    expect(JSON.stringify(r.body)).not.toContain('vault://');
    expect(r.body.data.find((c: any) => c.id === CONNECTIONS.demo_tiktok).has_secret).toBe(true);
  });
});

describe('khói: mọi endpoint đọc của G1 chạy được', () => {
  it('chủ sở hữu và vận hành giới hạn kênh', async () => {
    const op = await login(app, USERS.operator.email!, WS_DEMO);
    for (const period of ['24h', '7d', '30d', '90d']) {
      const r = await owner.get(`/overview?period=${period}&brand_id=${BRANDS.taki}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await op.get(`/overview?period=${period}`)).status).toBe(200);
    }
    const paths = ['/brands?limit=100&status=active', `/brands/${BRANDS.remin}`, '/channels?limit=100', `/channels/${CHANNELS.taki_fb}`, '/connections', '/members', '/budgets', '/publish-policies', '/system/status', '/incidents?status=all', '/audit?limit=5', '/operations/jobs', '/brands-meta/managers'];
    for (const p of paths) {
      const r = await owner.get(p);
      expect(r.status, `${p} ${JSON.stringify(r.body)}`).toBe(200);
    }
    expect((await op.get('/members')).status).toBe(403);
    expect((await op.get('/audit')).status).toBe(403);
    const pol = await op.get('/publish-policies');
    expect(pol.body.data.every((x: any) => [CHANNELS.taki_tt, CHANNELS.taki_fb].includes(x.channel_id))).toBe(true);
  });
  it('lưu kế hoạch nội dung: tổng phễu khác 100 báo lỗi tại trường', async () => {
    const ch = (await owner.get(`/channels/${CHANNELS.taki_tt}`)).body.data;
    const bad = await owner.patch(`/channels/${CHANNELS.taki_tt}`, { expected_revision: ch.revision, data: { content_plan: { ...ch.content_plan, funnel: { awareness: 50, nurture: 30, conversion: 10 } } } });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.field_errors).some((k) => k.includes('funnel'))).toBe(true);
    const good = await owner.patch(`/channels/${CHANNELS.taki_tt}`, { expected_revision: ch.revision, data: { content_plan: { ...ch.content_plan, pillars: [{ name: 'AI cho CEO', share: 60, active: true }, { name: 'Tự động hoá', share: 40, active: true }] }, external_id: '123456' } });
    expect(good.status, JSON.stringify(good.body)).toBe(200);
    expect(good.body.data.external_id_source).toBe('manual');
  });
});
