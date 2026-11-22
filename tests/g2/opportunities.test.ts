import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { burstFromRatio, type Pool } from '@tva/domain';
import { CHANNELS, USERS, WS_DEMO, WS_MAIN } from '../../fixtures/demo/ids';
import { createVideo } from '../factories';
import { login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let demo: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g2_opps'));
  app = await makeApp(pool);
  demo = await login(app, undefined, WS_DEMO);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const H = 3_600_000;
async function refWithSnaps(url: string, publishedHoursAgo: number, snaps: [number, number][], competitorId?: string) {
  const t0 = Math.floor(Date.now() / 60_000) * 60_000;
  const ref = (await demo.post('/radar/references', { url, competitor_id: competitorId, published_at: new Date(t0 - publishedHoursAgo * H).toISOString() })).body.data;
  for (const [hoursAgo, views] of snaps) await demo.post(`/radar/references/${ref.id}/snapshots`, { observed_at: new Date(t0 - hoursAgo * H).toISOString(), views });
  return ref;
}

describe('điểm cơ hội (mục 07)', () => {
  it('10.000 và 16.000 view cách 2 giờ cho v = 3.000 view/giờ, lưu trong bằng chứng', async () => {
    const ref = await refWithSnaps('https://www.tiktok.com/@a.demo/video/10', 30, [[3, 10000], [1, 16000]]);
    const r = await demo.post('/opportunities', { title: 'Cơ hội thử tốc độ', reference_ids: [ref.id] });
    expect(r.status).toBe(201);
    const s = r.body.data.scores;
    expect(s.evidence.burst.velocity).toBe(3000);
    expect(s.burst).toBeNull(); // chưa đủ 5 video nền
    expect(s.burst_reason).toMatch(/5 video nền/);
    expect(r.body.data.algorithm_version).toBe('opp-score/1.0');
    expect(r.body.data.scored_at).toBeTruthy();
  });
  it('AT02: chỉ một snapshot thì B null, giải thích thiếu dữ liệu, vào danh sách đánh giá thủ công', async () => {
    const ref = await refWithSnaps('https://www.tiktok.com/@a.demo/video/11', 10, [[1, 5000]]);
    const r = await demo.post('/opportunities', { title: 'Cơ hội một mốc', reference_ids: [ref.id] });
    const o = r.body.data;
    expect(o.scores.burst).toBeNull();
    expect(o.scores.burst_reason).toMatch(/một mốc/);
    expect(o.scores.priority).toBeNull();
    expect(o.scores.needs_manual_review).toBe(true);
    expect(o.status).toBe('evaluating');
    const list = await demo.get('/opportunities?manual_review=true');
    expect(list.body.data.some((x: any) => x.id === o.id)).toBe(true);
    expect(list.body.meta.counts.manual_review).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(o)).not.toMatch(/chắc chắn viral/i);
  });
  it('đủ 5 video nền cùng nhóm tuổi thì tính B, P = 0,45B + 0,35F + 0,20T', async () => {
    const comp = (await demo.post('/radar/competitors', { url: 'https://www.tiktok.com/@nen.demo' })).body.data;
    for (let i = 0; i < 5; i++) await refWithSnaps(`https://www.tiktok.com/@nen.demo/video/${100 + i}`, 40, [[6, 4000 + i * 100], [1, 4500 + i * 100]], comp.id);
    const target = await refWithSnaps('https://www.tiktok.com/@nen.demo/video/200', 40, [[6, 10000], [1, 20000]], comp.id);
    const r = await demo.post('/opportunities', { title: 'Cơ hội có nền', reference_ids: [target.id], window_end: new Date(Date.now() + 5 * 24 * H).toISOString() });
    const s = r.body.data.scores;
    expect(s.evidence.burst.baseline_count).toBe(5);
    expect(s.evidence.burst.ratio).toBeCloseTo(20, 5);
    expect(s.burst).toBeCloseTo(Math.round(burstFromRatio(20) * 10) / 10, 5);
    expect(s.priority).toBeCloseTo(Math.round((0.45 * s.burst + 0.35 * s.fit + 0.2 * s.timeliness) * 10) / 10, 0);
    const fit = { audience: { score: 90, reason: 'Đúng khách' }, topic: { score: 80, reason: 'Đúng chủ đề' }, goal: { score: 70, reason: 'Đúng mục tiêu' } };
    const re = await demo.post(`/opportunities/${r.body.data.id}/score`, { fit });
    expect(re.body.data.scores.fit).toBe(81);
    expect(re.body.data.scores.fit_components.audience.reason).toBe('Đúng khách');
  });
});

describe('giao việc từ cơ hội', () => {
  it('cùng Idempotency-Key không tạo hai nhiệm vụ; giao lại bằng khoá khác bị chặn', async () => {
    const ref = await refWithSnaps('https://www.tiktok.com/@a.demo/video/20', 10, [[1, 100]]);
    const o = (await demo.post('/opportunities', { title: 'Cơ hội giao việc', reference_ids: [ref.id] })).body.data;
    const body = { channel_ids: [CHANNELS.taki_tt], variants: 2, budget: { amount_minor: 150000, currency: 'VND' } };
    const missing = await demo.post(`/opportunities/${o.id}/assign`, body);
    expect(missing.status).toBe(400);
    const a = await demo.post(`/opportunities/${o.id}/assign`, body, { 'idempotency-key': 'giao-viec-0001' });
    expect(a.status).toBe(201);
    const b = await demo.post(`/opportunities/${o.id}/assign`, body, { 'idempotency-key': 'giao-viec-0001' });
    expect(b.status).toBe(200);
    expect(b.body.meta.replayed).toBe(true);
    expect(b.body.data.task_id).toBe(a.body.data.task_id);
    const n = (await pool.query(`select count(*)::int n from tasks where opportunity_id = $1`, [o.id])).rows[0].n;
    expect(n).toBe(1);
    const again = await demo.post(`/opportunities/${o.id}/assign`, body, { 'idempotency-key': 'giao-viec-0002' });
    expect(again.status).toBe(409);
    const task = (await pool.query(`select * from tasks where id = $1`, [a.body.data.task_id])).rows[0];
    expect(task.opportunity_id).toBe(o.id);
    expect(task.brief_snapshot.opportunity.id).toBe(o.id);
    expect(task.brief_snapshot.scores.algorithm_version).toBe('opp-score/1.0');
    expect(task.variants).toBe(2);
    expect(Number(task.budget_minor)).toBe(150000);

    // biến thể có chủ đích: thao tác riêng, tạo task mới
    const v = await demo.post(`/opportunities/${o.id}/variants`, { ...body, reason: 'Thử hook khác' }, { 'idempotency-key': 'bien-the-0001' });
    expect(v.status).toBe(201);
    expect(v.body.data.variant_of_task_id).toBe(a.body.data.task_id);

    // truy nguyên cơ hội → nhiệm vụ → video
    const vid = await createVideo(pool, { title: 'Video từ cơ hội' });
    await pool.query(`update videos set task_id = $2 where id = $1`, [vid, a.body.data.task_id]);
    const d = (await demo.get(`/opportunities/${o.id}`)).body.data;
    expect(d.status).toBe('assigned');
    expect(d.tasks).toHaveLength(2);
    expect(d.videos.map((x: any) => x.id)).toContain(vid);
  });
  it('kênh ngoài phạm vi trả 404; người duyệt không được giao việc', async () => {
    const ref = await refWithSnaps('https://www.tiktok.com/@a.demo/video/30', 10, [[1, 100]]);
    const o = (await demo.post('/opportunities', { title: 'Cơ hội phạm vi', reference_ids: [ref.id] })).body.data;
    const op = await login(app, USERS.operator.email!, WS_DEMO);
    const r = await op.post(`/opportunities/${o.id}/assign`, { channel_ids: [CHANNELS.remin_tt] }, { 'idempotency-key': 'pham-vi-0001' });
    expect(r.status).toBe(404);
    const rv = await login(app, USERS.reviewer.email!, WS_DEMO);
    const r2 = await rv.post(`/opportunities/${o.id}/assign`, { channel_ids: [CHANNELS.taki_tt] }, { 'idempotency-key': 'pham-vi-0002' });
    expect(r2.status).toBe(403);
    const ok = await op.post(`/opportunities/${o.id}/assign`, { channel_ids: [CHANNELS.taki_tt] }, { 'idempotency-key': 'pham-vi-0003' });
    expect(ok.status).toBe(201);
  });
  it('chuyển trạng thái theo máy trạng thái; cơ hội workspace khác trả 404', async () => {
    const ref = await refWithSnaps('https://www.tiktok.com/@a.demo/video/40', 10, [[1, 100]]);
    const o = (await demo.post('/opportunities', { title: 'Cơ hội trạng thái', reference_ids: [ref.id] })).body.data;
    const s1 = await demo.patch(`/opportunities/${o.id}`, { expected_revision: o.revision, status: 'skipped' });
    expect(s1.body.data.status).toBe('skipped');
    const s2 = await demo.post(`/opportunities/${o.id}/assign`, { channel_ids: [CHANNELS.taki_tt] }, { 'idempotency-key': 'trang-thai-0001' });
    expect(s2.status).toBe(422);
    const main = await login(app, undefined, WS_MAIN);
    expect((await main.get(`/opportunities/${o.id}`)).status).toBe(404);
  });
});
