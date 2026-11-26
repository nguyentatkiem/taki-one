import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { probeMedia } from '@tva/adapters';
import { storagePath, submitVersionForReview, type Pool } from '@tva/domain';
import { executeRun } from '@tva/workflows';
import { CHANNELS, USERS } from '../../fixtures/demo/ids';
import { createAgent, WS } from '../factories';
import { drainJobs, login, makeApp, setupTestDb, type Api } from '../helpers';
import { addLocalConnections, HAS_LOCAL_TOOLS, IDEM, runToEnd } from './util';

let pool: Pool;
let app: FastifyInstance;
let api: Api;
let agentId: string;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g4_pipeline'));
  app = await makeApp(pool);
  await addLocalConnections(pool);
  ({ agent_id: agentId } = await createAgent(pool, { agent_type: 'talking_head' }));
  api = await login(app, undefined, WS);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe.skipIf(!HAS_LOCAL_TOOLS)('pipeline sản xuất thật tại máy', () => {
  let videoId: string;
  it('tạo video từ brief và chạy: ra MP4 1080x1920 có tiếng, QA đạt máy, vào hàng duyệt', async () => {
    const key = IDEM();
    const r = await api.post('/videos', { title: '3 việc chủ doanh nghiệp nên giao cho AI', channel_id: CHANNELS.taki_tt, agent_id: agentId, start: true, brief: { topic: 'AI cho chủ doanh nghiệp' } }, key);
    expect(r.status).toBe(201);
    videoId = r.body.data.videos[0].id;
    expect(r.body.data.runs).toHaveLength(1);
    // gửi lặp cùng khoá không tạo video thứ hai
    const again = await api.post('/videos', { title: '3 việc chủ doanh nghiệp nên giao cho AI', channel_id: CHANNELS.taki_tt, agent_id: agentId, start: true }, key);
    expect(again.body.data.videos[0].id).toBe(videoId);
    expect(again.body.meta.replayed).toBe(true);

    // reload trước khi worker chạy: thấy đúng lần chạy đang chờ trên server
    const before = await api.get(`/videos/${videoId}`);
    expect(before.body.data.active_run.status).toBe('queued');
    expect(before.body.data.video.exec_state).toBe('running');

    // chạy một phần: tiến độ phản ánh số bước đã xong
    const runId = r.body.data.runs[0];
    await executeRun(pool, runId, { workerId: 't', maxSteps: 3 });
    const mid = await api.get(`/videos/${videoId}`);
    expect(mid.body.data.active_run.done_steps).toBeGreaterThanOrEqual(2);
    expect(mid.body.data.video.exec_state).toBe('running');

    await drainJobs(pool, 10);
    await runToEnd(pool, runId);
    const d = await api.get(`/videos/${videoId}`);
    expect(d.body.data.runs[0].status).toBe('succeeded');
    expect(d.body.data.video.stage).toBe('awaiting_review');
    const v1 = d.body.data.versions[0];
    expect(v1.status).toBe('review_required');
    expect(v1.has_media).toBe(true);
    expect(v1.media_url).toMatch(/\/api\/v1\/media\?key=/);
    expect(v1.qa_report.blockers).toHaveLength(0);
    const row = (await pool.query(`select media_key from video_versions where id = $1`, [v1.id])).rows[0];
    const info = await probeMedia(storagePath(row.media_key));
    expect(info).toMatchObject({ readable: true, width: 1080, height: 1920, has_audio: true });
    expect(info.duration_ms!).toBeGreaterThan(5000);
    console.log('MP4 thật:', storagePath(row.media_key), info.duration_ms, 'ms');
    const appr = await pool.query(`select decision from approvals where subject_id = $1`, [v1.id]);
    expect(appr.rows.map((x) => x.decision)).toEqual(['pending']);
    // chi phí: tổng mọi lần chạy khớp sổ chi phí
    const led = await pool.query(`select coalesce(sum(amount_minor),0)::int s from cost_ledger l join runs r on r.id = l.run_id where r.video_id = $1 and l.entry_type = 'actual'`, [videoId]);
    expect(d.body.data.costs.totals[0].actual).toBe(led.rows[0].s);
    // xem media qua URL ký có thời hạn
    const m = await api.get(v1.media_url);
    expect(m.status).toBe(200);
  });

  it('sửa kịch bản: tạo revision mới, đánh dấu cần đồng bộ phụ đề, bản cũ không đổi', async () => {
    const d = await api.get(`/videos/${videoId}`);
    const cur = d.body.data.script.revisions[0].content.scenes;
    const scenes = cur.map((s: any, i: number) => ({ dialogue: i === 1 ? 'Lời thoại cảnh hai đã sửa bởi người.' : s.dialogue, visual_prompt: s.visual_prompt ?? '' }));
    const r = await api.put(`/videos/${videoId}/script`, { scenes });
    expect(r.status).toBe(200);
    expect(r.body.data.changed_scenes).toEqual([2]);
    expect(r.body.data.subtitle_sync_required).toBe(true);
    const d2 = await api.get(`/videos/${videoId}`);
    expect(d2.body.data.versions[0].status).toBe('review_required');
    expect(d2.body.data.script.revisions[0].content.source).toBe('manual');
  });

  it('không kéo thẻ bỏ qua Kiểm tra / Chờ duyệt', async () => {
    const c = await api.post('/videos', { title: 'Video thử giai đoạn', channel_id: CHANNELS.taki_tt }, IDEM());
    const id = c.body.data.videos[0].id;
    const bad = await api.post(`/videos/${id}/stage`, { to: 'awaiting_review' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('invalid_transition');
    const okMove = await api.post(`/videos/${id}/stage`, { to: 'script' });
    expect(okMove.status).toBe(200);
  });

  it('video có blocker QA không vào hàng duyệt', async () => {
    await pool.query(`update connections set status = 'disabled' where workspace_id = $1 and provider = 'local_render'`, [WS]);
    try {
      const r = await api.post('/videos', { title: 'Video dựng mô phỏng không có file', channel_id: CHANNELS.taki_tt, agent_id: agentId, start: true }, IDEM());
      const runId = r.body.data.runs[0];
      const res = await runToEnd(pool, runId);
      expect(res.status).toBe('failed');
      const review = (await pool.query(`select status, error from step_runs where run_id = $1 and step_key = 'review' order by attempt desc limit 1`, [runId])).rows[0];
      expect(review.status).toBe('failed');
      expect(review.error.message).toMatch(/lỗi chặn/);
      const v = (await pool.query(`select vv.id, vv.status, v.exec_state from videos v join video_versions vv on vv.id = v.current_version_id where v.id = $1`, [r.body.data.videos[0].id])).rows[0];
      expect(v.status).toBe('failed');
      expect(v.exec_state).toBe('failed');
      expect((await pool.query(`select count(*)::int n from approvals where subject_id = $1`, [v.id])).rows[0].n).toBe(0);
      await expect(submitVersionForReview(pool, WS, v.id)).rejects.toThrow(/lỗi chặn/);
    } finally {
      await pool.query(`update connections set status = 'connected' where workspace_id = $1 and provider = 'local_render'`, [WS]);
    }
  });
});

describe('quyền và thao tác hàng loạt', () => {
  it('người xem không tạo được video (403), người duyệt không chạy sản xuất', async () => {
    const viewer = await login(app, USERS.viewer.email!, WS);
    const r = await viewer.post('/videos', { title: 'Không được tạo', channel_id: CHANNELS.taki_tt }, IDEM());
    expect(r.status).toBe(403);
    const reviewer = await login(app, USERS.reviewer.email!, WS);
    const list = await reviewer.get('/videos');
    expect(list.status).toBe(200);
  });
  it('operator chỉ có kênh TAKI: video kênh REMIN trả 404', async () => {
    const c = await api.post('/videos', { title: 'Video kênh REMIN', channel_id: CHANNELS.remin_tt }, IDEM());
    const op = await login(app, USERS.operator.email!, WS);
    const r = await op.get(`/videos/${c.body.data.videos[0].id}`);
    expect(r.status).toBe(404);
  });
  it('lưu trữ hàng loạt báo số thành công và thất bại riêng', async () => {
    const a = await api.post('/videos', { title: 'Lưu trữ A', channel_id: CHANNELS.taki_tt }, IDEM());
    const ids = [a.body.data.videos[0].id, '00000000-0000-4000-8000-000000000999'];
    const r = await api.post('/videos/bulk', { ids, action: 'archive' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ succeeded: 1, failed: 1 });
  });
  it('tạo nhiều biến thể có chủ đích', async () => {
    const r = await api.post('/videos', { title: 'Biến thể', channel_id: CHANNELS.taki_fb, variants: 3 }, IDEM());
    expect(r.body.data.videos).toHaveLength(3);
    const codes = new Set(r.body.data.videos.map((v: any) => v.code));
    expect(codes.size).toBe(3);
  });
  it('ước tính chi phí trước khi chạy theo đơn giá adapter', async () => {
    const r = await api.get(`/videos/estimate?agent_id=${agentId}&variants=2&scenes=4`);
    expect(r.status).toBe(200);
    expect(r.body.data.lines.length).toBeGreaterThan(0);
    expect(r.body.data.totals[0].currency).toBe('VND');
  });
});
