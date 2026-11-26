import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { mockControl } from '@tva/adapters';
import { USERS, WS_DEMO } from '../../fixtures/demo/ids';
import { createSkillVersion } from '../factories';
import { drainJobs, login, makeApp, setupTestDb, type Api } from '../helpers';
import { loginCookie, publishedPublication } from './_util';

let pool: Pool;
let app: FastifyInstance;
let api: Api;
let old: Awaited<ReturnType<typeof publishedPublication>>;
let young: Awaited<ReturnType<typeof publishedPublication>>;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g6_analytics'));
  app = await makeApp(pool);
  api = await login(app, undefined, WS_DEMO);
  old = await publishedPublication(pool, { hoursAgo: 72, snapshots: [{ h: 3, views: 900 }, { h: 23, views: 5000 }, { h: 47, views: 9000 }] });
  young = await publishedPublication(pool, { hoursAgo: 2, snapshots: [{ h: 1, views: 300 }] });
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('S21 phân tích hiệu quả', () => {
  it('chỉ so cùng cửa sổ tuổi: lấy mốc gần 24 giờ, tách video chưa đủ tuổi', async () => {
    const r = await api.get('/analytics/videos?window=24h&period=7d');
    expect(r.status).toBe(200);
    const row = r.body.data.items.find((x: any) => x.id === old.publication_id);
    expect(row.mature).toBe(true);
    expect(row.views.value).toBe(5000); // mốc 23 giờ, không lấy mốc 47 giờ
    expect(r.body.data.young.map((x: any) => x.id)).toContain(young.publication_id);
    expect(r.body.data.items.map((x: any) => x.id)).not.toContain(young.publication_id);
  });

  it('cửa sổ 7 ngày: video 3 ngày tuổi chưa đủ tuổi đánh giá', async () => {
    const r = await api.get('/analytics/videos?window=7d&period=30d');
    expect(r.body.data.items.find((x: any) => x.id === old.publication_id)).toBeUndefined();
    expect(r.body.data.young.find((x: any) => x.id === old.publication_id)).toBeTruthy();
  });

  it('tỷ lệ xem hết không suy từ lượt thích: nguồn không cung cấp thì báo không hỗ trợ', async () => {
    const r = await api.get('/analytics/videos?window=24h&period=7d');
    const row = r.body.data.items.find((x: any) => x.id === old.publication_id);
    expect(row.completion_rate.value).toBeNull();
    expect(row.completion_rate.unsupported).toBe(true);
  });

  it('chưa có attribution: lead, đơn, doanh thu là null có lý do; KPI kèm bao phủ', async () => {
    const r = await api.get('/analytics/summary?window=24h&period=7d');
    expect(r.status).toBe(200);
    const k = r.body.data.kpis;
    expect(k.business.revenue.value).toBeNull();
    expect(k.business.revenue.reason).toMatch(/Chưa kết nối/);
    expect(k.views.value).toBe(5000);
    expect(k.views.coverage).toBe(1);
    expect(r.body.data.counts.young).toBeGreaterThanOrEqual(1);
    expect(k.completion_rate.unsupported).toBe(true);
  });

  it('nhập chỉ số thủ công và CSV; báo riêng số dòng thành công, thất bại', async () => {
    const m = await api.post(`/publications/${young.publication_id}/metrics`, { views: 1200, likes: 50 });
    expect(m.status).toBe(201);
    const bad = await api.post(`/publications/${young.publication_id}/metrics`, {});
    expect(bad.status).toBe(400);
    const csv = `publication_id,observed_at,views,likes\n${old.publication_id},${new Date(old.published_at.getTime() + 24 * 3_600_000).toISOString()},5100,200\n00000000-0000-4000-8000-000000000000,,10,1\n${old.publication_id},sai-ngay,1,1\n`;
    const r = await api.post('/analytics/import', { csv });
    expect(r.status).toBe(200);
    expect(r.body.data.succeeded).toBe(1);
    expect(r.body.data.failed).toBe(2);
  });

  it('video tăng view không tự động cập nhật skill', async () => {
    const sv = await createSkillVersion(pool, { name: 'Viết hook' });
    const before = (await pool.query(`select count(*)::int n, max(updated_at) u from skill_versions where skill_id = $1`, [sv.skill_id])).rows[0];
    await api.post(`/publications/${old.publication_id}/metrics`, { views: 999_999, observed_at: new Date(old.published_at.getTime() + 24 * 3_600_000).toISOString() });
    await api.get('/analytics/summary?window=24h&period=7d');
    await api.get('/learning/proposals');
    const after = (await pool.query(`select count(*)::int n, max(updated_at) u from skill_versions where skill_id = $1`, [sv.skill_id])).rows[0];
    expect(after.n).toBe(before.n);
    expect(String(after.u)).toBe(String(before.u));
  });

  it('đồng bộ chỉ số qua adapter mock ở demo, gắn nhãn mock', async () => {
    mockControl.reset();
    const r = await api.post('/analytics/sync', {});
    expect(r.status).toBe(202);
    expect(r.body.data.enqueued).toBeGreaterThanOrEqual(1);
    await drainJobs(pool);
    const s = await pool.query(`select collection_method, source from metric_snapshots where publication_id = $1 and collection_method = 'mock'`, [old.publication_id]);
    expect(s.rowCount).toBeGreaterThanOrEqual(1);
    expect(s.rows[0].source).toBe('mock');
  });

  it('chi phí đối chiếu được về từng run và request id', async () => {
    const run = await pool.query(`insert into runs (workspace_id, video_id, kind, status) values ($1,$2,'production','succeeded') returning id`, [WS_DEMO, old.video_id]);
    const runId = run.rows[0].id;
    await pool.query(`insert into cost_ledger (workspace_id, entry_type, provider, request_id, amount_minor, currency, run_id) values ($1,'actual','mock','req_abc',12000,'VND',$2)`, [WS_DEMO, runId]);
    const r = await api.get(`/analytics/costs/runs/${runId}`);
    expect(r.status).toBe(200);
    expect(r.body.data.entries[0].request_id).toBe('req_abc');
    const v = await api.get('/analytics/videos?window=24h&period=7d');
    expect(v.body.data.items.find((x: any) => x.id === old.publication_id).cost[0]).toMatchObject({ currency: 'VND', amount_minor: 12000 });
    const cookie = await loginCookie(app);
    const csv = await app.inject({ method: 'GET', url: '/api/v1/analytics/export.csv?tab=videos&window=24h&period=7d', headers: { cookie } });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.body).toContain('luot_xem');
  });

  it('người xem (viewer) không nhập chỉ số được', async () => {
    const viewer = await login(app, USERS.viewer.email!, WS_DEMO);
    const r = await viewer.post(`/publications/${young.publication_id}/metrics`, { views: 1 });
    expect(r.status).toBe(403);
    const ok = await viewer.get('/analytics/channels?window=24h&period=7d');
    expect(ok.status).toBe(200);
  });
});
