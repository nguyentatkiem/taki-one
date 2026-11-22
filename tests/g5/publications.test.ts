import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mockControl } from '@tva/adapters';
import { one, q, type Pool } from '@tva/domain';
import { CHANNELS, CONNECTIONS, USERS } from '../../fixtures/demo/ids';
import { processDuePublications } from '../../packages/domain/src/services/groups/g5-publishing';
import { approveVersion, createVersion, createVideo, WS } from '../factories';
import { login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let owner: Api;
let reviewer: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g5_publications'));
  app = await makeApp(pool);
  owner = await login(app, undefined, WS);
  reviewer = await login(app, USERS.reviewer.email!, WS);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});
beforeEach(async () => {
  mockControl.reset();
  await q(pool, `update connections set status = 'connected' where id = $1`, [CONNECTIONS.demo_mock]);
  await q(pool, `update workspaces set settings = settings - 'emergency_stop' where id = $1`, [WS]);
});

let dayOffset = 10;
/** Giờ tương lai riêng cho mỗi bản đăng để không vướng khoảng cách tối thiểu giữa hai bài. */
function futureLocal(hour = 20) {
  dayOffset += 1;
  const d = new Date(Date.now() + dayOffset * 86_400_000).toISOString().slice(0, 10);
  return `${d}T${String(hour).padStart(2, '0')}:00`;
}

async function approved(channel = CHANNELS.taki_tt) {
  const videoId = await createVideo(pool, { channel_id: channel, stage: 'done' });
  const v = await createVersion(pool, videoId, { status: 'review_required' });
  await approveVersion(pool, v.id);
  return { videoId, versionId: v.id };
}

async function scheduleDirect(channel = CHANNELS.taki_tt) {
  const a = await approved(channel);
  const res = await owner.post('/publications', { video_version_id: a.versionId, channel_id: channel, mode: 'direct', scheduled_local: futureLocal() });
  expect(res.status).toBe(201);
  expect(res.body.data.status).toBe('scheduled');
  return { ...a, pubId: res.body.data.id as string };
}

const makeDue = (id: string) => q(pool, `update publications set scheduled_at = now() - interval '1 minute' where id = $1`, [id]);
const pub = (id: string) => one<any>(pool, `select * from publications where id = $1`, [id]);
const publishCalls = () => mockControl.calls.filter((c) => c.cap === 'publish').length;

describe('G5 lịch và xuất bản', () => {
  it('AT05: hai worker cùng nhận một bản đăng → chỉ một lượt gửi có hiệu lực', async () => {
    const s = await scheduleDirect();
    await makeDue(s.pubId);
    await Promise.all([processDuePublications(pool, 'worker-a'), processDuePublications(pool, 'worker-b'), processDuePublications(pool, 'worker-c')]);
    const n = await one<{ n: number }>(pool, `select count(*)::int n from publish_attempts where publication_id = $1`, [s.pubId]);
    expect(n!.n).toBe(1);
    expect(publishCalls()).toBe(1);
    const p = await pub(s.pubId);
    expect(p.status).toBe('published');
    expect(p.confirmed_method).toBe('platform');
    expect(p.external_post_id).toBeTruthy();
    await processDuePublications(pool, 'worker-d');
    expect(publishCalls()).toBe(1);
  });

  it('AT06: provider timeout sau khi gửi → unknown, không tự gửi lại; đối soát trước khi gửi lại', async () => {
    const s = await scheduleDirect();
    await makeDue(s.pubId);
    mockControl.behavior.publish = 'timeout';
    await processDuePublications(pool, 'w1');
    let p = await pub(s.pubId);
    expect(p.status).toBe('unknown');
    const att = await one<any>(pool, `select * from publish_attempts where publication_id = $1`, [s.pubId]);
    expect(att.response_state).toBe('unknown');
    const inc = await one<{ n: number }>(pool, `select count(*)::int n from incidents where entity_id = $1 and status = 'open'`, [s.pubId]);
    expect(inc!.n).toBe(1);
    mockControl.behavior.publish = 'ok';
    await processDuePublications(pool, 'w2');
    expect(publishCalls()).toBe(1);
    // đối soát: nền tảng không có bài → lỗi đăng, có thể lên lịch lại có chủ đích
    const r = await owner.post(`/publications/${s.pubId}/reconcile`);
    expect(r.status).toBe(200);
    expect(r.body.data.result).toBe('absent');
    p = await pub(s.pubId);
    expect(p.status).toBe('failed');
    expect(publishCalls()).toBe(1);
  });

  it('AT06: đối soát thấy nền tảng đã nhận bài → chuyển đã xuất bản, không gửi lần hai', async () => {
    const s = await scheduleDirect();
    await makeDue(s.pubId);
    mockControl.behavior.publish = 'timeout';
    await processDuePublications(pool, 'w1');
    const att = await one<any>(pool, `select * from publish_attempts where publication_id = $1`, [s.pubId]);
    mockControl.publishedByKey.set(att.idempotency_key, { external_post_id: 'mockpost_daden', at: new Date().toISOString() });
    const r = await owner.post(`/publications/${s.pubId}/reconcile`);
    expect(r.body.data.result).toBe('published');
    const p = await pub(s.pubId);
    expect(p.status).toBe('published');
    expect(p.external_post_id).toBe('mockpost_daden');
    expect(publishCalls()).toBe(1);
  });

  it('AT07: mất quyền kênh trước giờ đăng → blocked, có thông báo, không gửi', async () => {
    const s = await scheduleDirect();
    await makeDue(s.pubId);
    await q(pool, `update connections set status = 'reconnect_required' where id = $1`, [CONNECTIONS.demo_mock]);
    await processDuePublications(pool, 'w1');
    const p = await pub(s.pubId);
    expect(p.status).toBe('blocked');
    expect(p.blocked_reason).toMatch(/kết nối lại/i);
    expect(publishCalls()).toBe(0);
    const n = await one<{ n: number }>(pool, `select count(*)::int n from notifications where entity_id = $1 and kind = 'publication_blocked'`, [s.pubId]);
    expect(n!.n).toBe(1);
    const att = await one<{ n: number }>(pool, `select count(*)::int n from publish_attempts where publication_id = $1`, [s.pubId]);
    expect(att!.n).toBe(0);
  });

  it('AT04: v1 đã duyệt nhưng chuyển sang v2 → chặn đăng v1', async () => {
    const s = await scheduleDirect();
    await createVersion(pool, s.videoId, { status: 'review_required' }); // v2 thành bản hiện hành
    await makeDue(s.pubId);
    await processDuePublications(pool, 'w1');
    const p = await pub(s.pubId);
    expect(p.status).toBe('blocked');
    expect(p.last_error.codes).toContain('version_superseded');
    expect(publishCalls()).toBe(0);
    const again = await owner.post('/publications', { video_version_id: s.versionId, channel_id: CHANNELS.taki_fb, mode: 'direct', scheduled_local: futureLocal() });
    expect(again.status).toBe(422);
  });

  it('AT04: đổi caption phiên bản sau khi lên lịch → bản đăng bị chặn khi đến hạn', async () => {
    const s = await scheduleDirect();
    const r = await owner.patch(`/video-versions/${s.versionId}/payload`, { caption: 'Caption đổi sau duyệt' });
    expect(r.body.data.affected_publications).toBe(1);
    await makeDue(s.pubId);
    await processDuePublications(pool, 'w1');
    const p = await pub(s.pubId);
    expect(p.status).toBe('blocked');
    expect(publishCalls()).toBe(0);
  });

  it('AT12: đổi múi giờ hiển thị không đổi UTC; giờ địa phương theo múi giờ kênh', async () => {
    const a = await approved(CHANNELS.taki_fb);
    const res = await owner.post('/publications', { video_version_id: a.versionId, channel_id: CHANNELS.taki_fb, mode: 'manual', scheduled_local: '2030-12-01T20:00' });
    expect(res.status).toBe(201);
    const id = res.body.data.id;
    const p = await pub(id);
    expect(new Date(p.scheduled_at).toISOString()).toBe('2030-12-01T13:00:00.000Z');
    const list = await owner.get(`/publications?from=2030-12-01T00:00:00Z&to=2030-12-02T00:00:00Z&tz=Asia/Tokyo`);
    const item = list.body.data.find((x: any) => x.id === id);
    expect(item.scheduled_local).toBe('2030-12-01T20:00');
    expect(item.display_local).toBe('2030-12-01T22:00');
    await q(pool, `update channels set timezone = 'Asia/Tokyo' where id = $1`, [CHANNELS.taki_fb]);
    const after = await owner.get(`/publications/${id}?tz=UTC`);
    expect(new Date(after.body.data.scheduled_at).toISOString()).toBe('2030-12-01T13:00:00.000Z');
    expect(after.body.data.scheduled_local).toBe('2030-12-01T22:00');
    expect(after.body.data.display_local).toBe('2030-12-01T13:00');
    await q(pool, `update channels set timezone = 'Asia/Ho_Chi_Minh' where id = $1`, [CHANNELS.taki_fb]);
  });

  it('AT14: provider không có publish → chỉ xuất gói thủ công, không báo đã đăng; xác nhận URL mới published', async () => {
    await q(pool, `update channels set connection_id = $2 where id = $1`, [CHANNELS.remin_tt, CONNECTIONS.demo_tiktok]);
    const a = await approved(CHANNELS.remin_tt);
    const direct = await owner.post('/publications', { video_version_id: a.versionId, channel_id: CHANNELS.remin_tt, mode: 'direct', scheduled_local: futureLocal() });
    expect(direct.status).toBe(422);
    expect(direct.body.error.code).toBe('capability_missing');
    const ch = await owner.get('/publications/channels');
    expect(ch.body.data.find((x: any) => x.id === CHANNELS.remin_tt).can_direct).toBe(false);
    const manual = await owner.post('/publications', { video_version_id: a.versionId, channel_id: CHANNELS.remin_tt, mode: 'manual', scheduled_local: futureLocal() });
    expect(manual.status).toBe(201);
    const id = manual.body.data.id;
    await makeDue(id);
    await processDuePublications(pool, 'w1');
    expect((await pub(id)).status).toBe('scheduled'); // worker không gửi bản thủ công
    const exp = await owner.post(`/publications/${id}/export`);
    expect(exp.status).toBe(200);
    expect(exp.body.data.files).toContain('checklist.md');
    expect(exp.body.data.url).toMatch(/^\/api\/v1\/media\?/);
    expect((await pub(id)).status).toBe('scheduled'); // tải gói không phải đã xuất bản
    const bad = await owner.post(`/publications/${id}/confirm-manual`, { url: 'not a url' });
    expect(bad.status).toBe(400);
    const ok = await owner.post(`/publications/${id}/confirm-manual`, { url: 'https://example.invalid/bai-dang/1' });
    expect(ok.status).toBe(200);
    const p = await pub(id);
    expect(p.status).toBe('published');
    expect(p.confirmed_method).toBe('manual');
    expect(p.confirmed_by).toBe(USERS.owner.id);
    expect(publishCalls()).toBe(0);
    await q(pool, `update channels set connection_id = $2 where id = $1`, [CHANNELS.remin_tt, CONNECTIONS.demo_mock]);
  });

  it('Đổi lịch trong khung giữ duyệt; ngoài khung về nháp và phải duyệt lại', async () => {
    const s = await scheduleDirect();
    let p = await pub(s.pubId);
    const base = new Date(p.scheduled_at).getTime();
    const within = await owner.patch(`/publications/${s.pubId}`, { expected_revision: p.revision, scheduled_at: new Date(base + 30 * 60_000).toISOString() });
    expect(within.status).toBe(200);
    expect(within.body.data.kept_approval).toBe(true);
    expect(within.body.data.status).toBe('scheduled');
    const log = await one<{ n: number }>(pool, `select count(*)::int n from audit_events where entity_id = $1 and action = 'publication.reschedule'`, [s.pubId]);
    expect(log!.n).toBe(1);
    p = await pub(s.pubId);
    const stale = await owner.patch(`/publications/${s.pubId}`, { expected_revision: p.revision - 1, scheduled_at: new Date(base + 40 * 60_000).toISOString() });
    expect(stale.status).toBe(409);
    const outside = await owner.patch(`/publications/${s.pubId}`, { expected_revision: p.revision, scheduled_at: new Date(base + 5 * 3_600_000).toISOString() });
    expect(outside.body.data.kept_approval).toBe(false);
    expect(outside.body.data.status).toBe('draft');
    expect(outside.body.data.needs_approval).toBe(true);
    const appr = await one<any>(pool, `select * from approvals where subject_type = 'publication' and subject_id = $1 and decision = 'pending'`, [s.pubId]);
    expect(appr.gate).toBe('publication');
    const d = await reviewer.post(`/approvals/${appr.id}/decide`, { decision: 'approved', payload_hash: appr.payload_hash });
    expect(d.status).toBe(200);
    expect(d.body.data.publication_status).toBe('scheduled');
    expect((await pub(s.pubId)).status).toBe('scheduled');
  });

  it('Trùng phiên bản + kênh → 409; cách bài khác dưới 60 phút → 422; caption khác bản duyệt → cần duyệt bản đăng', async () => {
    const s = await scheduleDirect();
    const p = await pub(s.pubId);
    const dup = await owner.post('/publications', { video_version_id: s.versionId, channel_id: CHANNELS.taki_tt, mode: 'direct', scheduled_local: futureLocal() });
    expect(dup.status).toBe(409);
    const other = await approved();
    const near = await owner.post('/publications', { video_version_id: other.versionId, channel_id: CHANNELS.taki_tt, mode: 'direct', scheduled_at: new Date(new Date(p.scheduled_at).getTime() + 20 * 60_000).toISOString() });
    expect(near.status).toBe(422);
    expect(near.body.error.field_errors.scheduled_local).toBeTruthy();
    const custom = await owner.post('/publications', { video_version_id: other.versionId, channel_id: CHANNELS.taki_tt, mode: 'direct', scheduled_local: futureLocal(), caption: 'Caption riêng cho TikTok' });
    expect(custom.status).toBe(201);
    expect(custom.body.data.needs_approval).toBe(true);
    expect(custom.body.data.status).toBe('draft');
  });

  it('Dừng khẩn chặn xuất bản bản đến hạn', async () => {
    const s = await scheduleDirect();
    await makeDue(s.pubId);
    await q(pool, `update workspaces set settings = settings || '{"emergency_stop":{"active":true}}'::jsonb where id = $1`, [WS]);
    await processDuePublications(pool, 'w1');
    expect((await pub(s.pubId)).status).toBe('blocked');
    expect(publishCalls()).toBe(0);
  });

  it('Reviewer không được lên lịch (403); hiển thị lịch có cảnh báo kết nối', async () => {
    const a = await approved();
    const r = await reviewer.post('/publications', { video_version_id: a.versionId, channel_id: CHANNELS.taki_tt, mode: 'manual', scheduled_local: futureLocal() });
    expect(r.status).toBe(403);
    const list = await owner.get('/publications?limit=100');
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.meta.alerts)).toBe(true);
  });
});
