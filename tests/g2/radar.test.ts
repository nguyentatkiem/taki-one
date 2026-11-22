import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mockControl } from '@tva/adapters';
import type { Pool } from '@tva/domain';
import { WS_DEMO, WS_MAIN } from '../../fixtures/demo/ids';
import { drainJobs, login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let demo: Api;
let main: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g2_radar'));
  app = await makeApp(pool);
  demo = await login(app, undefined, WS_DEMO);
  main = await login(app, undefined, WS_MAIN);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const snapCount = async (refId: string) => (await pool.query(`select count(*)::int n from metric_snapshots where reference_video_id = $1`, [refId])).rows[0].n;

describe('AT01: chống trùng nguồn đối thủ', () => {
  it('nhập lại cùng kênh (URL khác dạng, @handle) chỉ giữ một bản và báo đã theo dõi', async () => {
    const a = await demo.post('/radar/sources', { url: 'https://www.tiktok.com/@abc.demo?lang=vi#top', niche: 'AI' });
    expect(a.status).toBe(201);
    expect(a.body.data.status).toBe('pending');
    expect(a.body.data.normalized_url).toBe('https://tiktok.com/@abc.demo');
    const b = await demo.post('/radar/competitors', { url: 'tiktok.com/@ABC.demo/' });
    expect(b.status).toBe(200);
    expect(b.body.meta.already_tracked).toBe(true);
    expect(b.body.data.id).toBe(a.body.data.id);
    const c = await demo.post('/radar/competitors', { url: '@abc.demo', platform: 'tiktok' });
    expect(c.body.data.id).toBe(a.body.data.id);
    const n = (await pool.query(`select count(*)::int n from competitors where workspace_id = $1 and normalized_url = 'https://tiktok.com/@abc.demo'`, [WS_DEMO])).rows[0].n;
    expect(n).toBe(1);
  });
  it('nhập danh sách báo số thành công và thất bại riêng', async () => {
    const r = await demo.post('/radar/competitors/import', { lines: ['https://www.facebook.com/trangmoi.demo', 'https://facebook.com/TrangMoi.demo/', '%%%', 'tiktok.com/@abc.demo'] });
    expect(r.status).toBe(200);
    expect(r.body.meta.created).toBe(1);
    expect(r.body.meta.already_tracked).toBe(2);
    expect(r.body.meta.failed).toBe(1);
  });
  it('URL không hợp lệ trả lỗi tại trường', async () => {
    const r = await demo.post('/radar/competitors', { url: 'khong co url' });
    expect(r.status).toBe(400);
    expect(r.body.error.field_errors.url).toBeTruthy();
  });
});

describe('thu thập chỉ số', () => {
  it('workspace thật không có kết nối: không sinh snapshot, ghi trạng thái chưa kết nối', async () => {
    const comp = (await main.post('/radar/competitors', { url: 'https://www.tiktok.com/@thật.demo' })).body.data;
    const ref = (await main.post('/radar/references', { url: 'https://www.tiktok.com/@that.demo/video/111', competitor_id: comp.id })).body.data;
    await main.post(`/radar/references/${ref.id}/snapshots`, { observed_at: new Date(Date.now() - 3_600_000).toISOString(), views: 500 });
    const r = await main.post(`/radar/sources/${comp.id}/collect`);
    expect(r.status).toBe(202);
    expect(r.body.data.job_id).toBeTruthy();
    await drainJobs(pool);
    const job = (await main.get(`/radar/jobs/${r.body.data.job_id}`)).body.data;
    expect(job.result.code).toBe('capability_missing');
    expect(job.result.retryable).toBe(true);
    const after = (await main.get(`/radar/competitors/${comp.id}`)).body.data;
    expect(after.source_status).toBe('not_connected');
    expect(after.last_collected_at).toBeNull();
    expect(await snapCount(ref.id)).toBe(1);
  });
  it('workspace demo dùng adapter mô phỏng: ghi snapshot gắn nhãn mock, xác thực nguồn', async () => {
    mockControl.reset();
    const comp = (await demo.post('/radar/competitors', { url: 'https://www.tiktok.com/@kenhthu.demo' })).body.data;
    const ref = (await demo.post('/radar/references', { url: 'https://www.tiktok.com/@kenhthu.demo/video/222', competitor_id: comp.id })).body.data;
    const r = await demo.post(`/radar/competitors/${comp.id}/collect`);
    const dup = await demo.post(`/radar/competitors/${comp.id}/collect`);
    expect(dup.body.data.deduped).toBe(true);
    expect(dup.body.data.job_id).toBe(r.body.data.job_id);
    await drainJobs(pool);
    const s = (await pool.query(`select collection_method, source, metrics from metric_snapshots where reference_video_id = $1`, [ref.id])).rows;
    expect(s).toHaveLength(1);
    expect(s[0].collection_method).toBe('mock');
    const c = (await demo.get(`/radar/competitors/${comp.id}`)).body.data;
    expect(c.status).toBe('active');
    expect(c.source_status).toBe('ok');
    expect(c.last_collected_at).toBeTruthy();
  });
  it('thu thập lỗi không ghi đè snapshot tốt trước đó và có thể thử lại', async () => {
    const comp = (await demo.post('/radar/competitors', { url: 'https://www.tiktok.com/@kenhloi.demo' })).body.data;
    const ref = (await demo.post('/radar/references', { url: 'https://www.tiktok.com/@kenhloi.demo/video/333', competitor_id: comp.id })).body.data;
    await demo.post(`/radar/competitors/${comp.id}/collect`);
    await drainJobs(pool);
    const before = (await pool.query(`select id, metrics, observed_at from metric_snapshots where reference_video_id = $1`, [ref.id])).rows;
    const lastCollected = (await demo.get(`/radar/competitors/${comp.id}`)).body.data.last_collected_at;
    mockControl.behavior.fetch_metrics = 'fail';
    await demo.post(`/radar/competitors/${comp.id}/collect`);
    await drainJobs(pool);
    mockControl.reset();
    const after = (await pool.query(`select id, metrics, observed_at from metric_snapshots where reference_video_id = $1`, [ref.id])).rows;
    expect(after).toEqual(before);
    const c = (await demo.get(`/radar/competitors/${comp.id}`)).body.data;
    expect(c.source_status).toBe('error');
    expect(c.last_error).toMatch(/Mô phỏng/);
    expect(c.last_collected_at).toBe(lastCollected);
    // thử lại thành công
    await demo.post(`/radar/competitors/${comp.id}/collect`);
    await drainJobs(pool);
    expect(await snapCount(ref.id)).toBe(2);
  });
  it('tạm dừng thì không cho thu thập', async () => {
    const comp = (await demo.post('/radar/competitors', { url: 'https://www.tiktok.com/@kenhdung.demo' })).body.data;
    const p = await demo.patch(`/radar/competitors/${comp.id}`, { expected_revision: comp.revision, status: 'paused' });
    expect(p.body.data.status).toBe('paused');
    const r = await demo.post(`/radar/competitors/${comp.id}/collect`);
    expect(r.status).toBe(422);
    const stale = await demo.patch(`/radar/competitors/${comp.id}`, { expected_revision: comp.revision, niche: 'X' });
    expect(stale.status).toBe(409);
  });
});

describe('tham chiếu, snapshot, phân tích', () => {
  it('snapshot thủ công: chỉ số có thể null, sắp theo thời điểm quan sát', async () => {
    const ref = (await demo.post('/radar/references', { url: 'https://youtu.be/demoABC', title: 'Video thử' })).body.data;
    expect(ref.platform).toBe('youtube');
    expect(ref.external_id).toBe('demoABC');
    const again = await demo.post('/radar/references', { url: 'https://www.youtube.com/watch?v=demoABC&t=10' });
    expect(again.body.meta.created).toBe(false);
    await demo.post(`/radar/references/${ref.id}/snapshots`, { observed_at: '2026-11-20T10:00:00Z', views: 2000, likes: null });
    await demo.post(`/radar/references/${ref.id}/snapshots`, { observed_at: '2026-11-20T08:00:00Z', views: 1000 });
    const d = (await demo.get(`/radar/references/${ref.id}`)).body.data;
    expect(d.snapshots.map((s: any) => s.metrics.views)).toEqual([1000, 2000]);
    expect(d.snapshots[1].metrics.likes).toBeNull();
    expect(d.snapshots[0].collection_method).toBe('manual');
    const bad = await demo.post(`/radar/references/${ref.id}/snapshots`, { observed_at: '2026-11-20T10:00:00Z' });
    expect(bad.status).toBe(400);
  });
  it('phân tích: ước tính trước, chạy bằng mô phỏng, người dùng xác nhận tạo bản mới', async () => {
    mockControl.reset();
    const ref = (await demo.post('/radar/references', { url: 'https://www.tiktok.com/@x.demo/video/999', title: 'Video phân tích' })).body.data;
    const est = await demo.post(`/radar/references/${ref.id}/analyze`, { kind: 'hook' });
    expect(est.body.data.created).toBe(false);
    expect(est.body.data.estimate.is_mock).toBe(true);
    const r = await demo.post(`/radar/references/${ref.id}/analyze`, { kind: 'hook', confirm: true });
    expect(r.status).toBe(202);
    await drainJobs(pool);
    const d = (await demo.get(`/radar/references/${ref.id}`)).body.data;
    const a = d.analyses.find((x: any) => x.kind === 'hook');
    expect(a.status).toBe('succeeded');
    expect(a.performer_type).toBe('mock');
    expect(a.content.mock).toBe(true);
    const p = await demo.patch(`/radar/analyses/${a.id}`, { summary: 'Hook nói thẳng lợi ích', items: [{ start_s: 0, end_s: 3, text: 'Câu mở đầu' }] });
    expect(p.body.data.version).toBe(2);
    expect(p.body.data.performer_type).toBe('human');
    expect(p.body.data.confirmed).toBe(true);
  });
  it('workspace thật chưa có bộ sinh văn bản: báo thiếu kết nối, không tạo phân tích giả', async () => {
    const ref = (await main.post('/radar/references', { url: 'https://www.tiktok.com/@y.demo/video/1' })).body.data;
    const r = await main.post(`/radar/references/${ref.id}/analyze`, { kind: 'topic', confirm: true });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('capability_missing');
    const n = (await pool.query(`select count(*)::int n from reference_analyses where reference_video_id = $1`, [ref.id])).rows[0].n;
    expect(n).toBe(0);
  });
  it('khám phá trả lý do xuất hiện và dữ liệu quan sát, không suy luận người theo dõi', async () => {
    const r = await demo.get('/radar/discover?topic=video&since=all');
    expect(r.status).toBe(200);
    expect(r.body.meta.discover_capability.available).toBe(false);
    for (const ch of r.body.data.channels) expect(ch.followers).toBeNull();
    for (const v of r.body.data.videos) expect(v.reasons.length).toBeGreaterThan(0);
  });
  it('tham chiếu workspace khác trả 404', async () => {
    const ref = (await demo.post('/radar/references', { url: 'https://www.tiktok.com/@z.demo/video/5' })).body.data;
    const r = await main.get(`/radar/references/${ref.id}`);
    expect(r.status).toBe(404);
  });
});
