import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mockControl } from '@tva/adapters';
import type { Pool } from '@tva/domain';
import { retryStep } from '@tva/workflows';
import { CHANNELS } from '../../fixtures/demo/ids';
import { createAgent, WS } from '../factories';
import { login, makeApp, setupTestDb, type Api } from '../helpers';
import { addLocalConnections, HAS_LOCAL_TOOLS, IDEM, runToEnd } from './util';

let pool: Pool;
let app: FastifyInstance;
let api: Api;
let agentId: string;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g4_at11'));
  app = await makeApp(pool);
  if (HAS_LOCAL_TOOLS) await addLocalConnections(pool);
  // tin tức ngắn: mỗi cảnh gọi nhà cung cấp tạo hình (mô phỏng) để đếm lời gọi theo step_key
  ({ agent_id: agentId } = await createAgent(pool, { agent_type: 'news_short' }));
  api = await login(app, undefined, WS);
});
afterAll(async () => {
  mockControl.reset();
  await app?.close();
  await pool?.end();
});

const imageCalls = () => mockControl.calls.filter((c) => c.cap === 'generate_image').map((c) => c.key);
const latest = async (runId: string) =>
  (await pool.query(`select distinct on (step_key) step_key, status, attempt from step_runs where run_id = $1 order by step_key, attempt desc`, [runId])).rows as { step_key: string; status: string; attempt: number }[];

describe('AT11: cảnh thứ 3 lỗi, thử lại chỉ tạo lại cảnh và phần phía sau cần thiết', () => {
  let videoId: string;
  let runId: string;

  it('cảnh 3 lỗi hết số lần thử: run dừng, cảnh 4 và bước dựng chưa chạy', async () => {
    mockControl.reset();
    mockControl.failKeys.add('scene:3');
    const r = await api.post('/videos', { title: 'Tin AI tuần này cho chủ doanh nghiệp', channel_id: CHANNELS.taki_tt, agent_id: agentId, start: true }, IDEM());
    videoId = r.body.data.videos[0].id;
    runId = r.body.data.runs[0];
    const res = await runToEnd(pool, runId);
    expect(res.status).toBe('failed');
    expect(imageCalls()).toEqual(['scene:1', 'scene:2', 'scene:3', 'scene:3', 'scene:3']);
    const steps = await latest(runId);
    expect(steps.find((s) => s.step_key === 'scene:3')).toMatchObject({ status: 'failed', attempt: 3 });
    expect(steps.find((s) => s.step_key === 'render')?.status).toBe('pending');
    const v = await api.get(`/videos/${videoId}`);
    expect(v.body.data.video.exec_state).toBe('failed');
    // chi phí mọi lần thử xem được; lần thử lỗi được giải phóng, không tính phí
    expect(v.body.data.costs.steps.filter((s: any) => s.step_key === 'scene:3' && s.status === 'failed')).toHaveLength(3);
  });

  it('thử lại cảnh 3: không gọi lại nhà cung cấp cho cảnh 1, 2', async () => {
    mockControl.failKeys.clear();
    mockControl.calls = [];
    await retryStep(pool, WS, runId, 'scene:3', null);
    const res = await runToEnd(pool, runId);
    expect(imageCalls()).toEqual(['scene:3', 'scene:4']);
    const steps = await latest(runId);
    expect(steps.find((s) => s.step_key === 'scene:1')?.attempt).toBe(1);
    expect(steps.find((s) => s.step_key === 'scene:3')).toMatchObject({ status: 'succeeded', attempt: 4 });
    if (HAS_LOCAL_TOOLS) {
      expect(res.status).toBe('succeeded');
      const d = await api.get(`/videos/${videoId}`);
      expect(d.body.data.versions).toHaveLength(1);
      expect(d.body.data.versions[0].status).toBe('review_required');
    }
  });

  it.skipIf(!HAS_LOCAL_TOOLS)('tạo lại một cảnh: revision cảnh mới, run mới tái sử dụng cảnh khác, phiên bản mới không kế thừa duyệt', async () => {
    const scene3 = (await pool.query(`select id from scenes where video_id = $1 and order_index = 3`, [videoId])).rows[0].id;
    const v1 = (await pool.query(`select id from video_versions where video_id = $1 and version_number = 1`, [videoId])).rows[0].id;
    mockControl.calls = [];
    const rg = await api.post(`/videos/${videoId}/scenes/${scene3}/regenerate`, { dialogue: 'Lời thoại mới cho cảnh ba, ngắn gọn hơn.' });
    expect(rg.status).toBe(202);
    expect(rg.body.data.reused_steps).toEqual(expect.arrayContaining(['brief', 'script', 'scene:1', 'scene:2', 'scene:4', 'voice:1', 'voice:2', 'voice:4']));
    expect(rg.body.data.reused_steps).not.toContain('scene:3');
    expect(rg.body.data.reused_steps).not.toContain('voice:3');
    const res = await runToEnd(pool, rg.body.data.run_id);
    expect(res.status).toBe('succeeded');
    expect(imageCalls()).toEqual(['scene:3']);
    const executed = (await latest(rg.body.data.run_id)).filter((s) => s.status === 'succeeded').map((s) => s.step_key).sort();
    expect(executed).toEqual(['qa', 'render', 'review', 'scene:3', 'voice:3']);
    const revs = (await pool.query(`select s.order_index, count(r.*)::int n from scenes s join scene_revisions r on r.scene_id = s.id where s.video_id = $1 group by s.order_index order by s.order_index`, [videoId])).rows;
    expect(revs.find((r) => r.order_index === 3).n).toBe(2);
    expect(revs.find((r) => r.order_index === 1).n).toBe(1);
    const d = await api.get(`/videos/${videoId}`);
    expect(d.body.data.versions).toHaveLength(2);
    const v2 = d.body.data.versions.find((x: any) => x.version_number === 2);
    expect(v2.is_current).toBe(true);
    expect(v2.approval.decision).toBe('pending');
    const v1appr = (await pool.query(`select decision, invalidated_reason from approvals where subject_id = $1`, [v1])).rows[0];
    expect(v1appr.decision).toBe('invalidated');
    // lời thoại đổi thì kịch bản có revision mới, đánh dấu cần đồng bộ phụ đề
    expect(d.body.data.script.revisions[0].content.subtitle_sync_required).toBe(true);
  });

  it('không tạo lại cảnh khi video đang có lần chạy', async () => {
    const r = await api.post('/videos', { title: 'Video đang chạy', channel_id: CHANNELS.taki_tt, agent_id: agentId, start: true }, IDEM());
    const vid = r.body.data.videos[0].id;
    const fake = '00000000-0000-4000-8000-000000000123';
    const rg = await api.post(`/videos/${vid}/scenes/${fake}/regenerate`, {});
    expect(rg.status).toBe(409);
  });
});
