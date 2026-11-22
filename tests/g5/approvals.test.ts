import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { one, submitVersionForReview, type Pool } from '@tva/domain';
import { CHANNELS, USERS } from '../../fixtures/demo/ids';
import { approveVersion, createVersion, createVideo, WS } from '../factories';
import { login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let owner: Api;
let reviewer: Api;
let operator: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g5_approvals'));
  app = await makeApp(pool);
  owner = await login(app, undefined, WS);
  reviewer = await login(app, USERS.reviewer.email!, WS);
  operator = await login(app, USERS.operator.email!, WS);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

/** Video + phiên bản chờ duyệt + yêu cầu duyệt pending. */
async function pendingReview(channel = CHANNELS.taki_tt) {
  const videoId = await createVideo(pool, { channel_id: channel, stage: 'checking' });
  const v = await createVersion(pool, videoId, { status: 'checking' });
  const a = await submitVersionForReview(pool, WS, v.id);
  const row = await one<{ payload_hash: string }>(pool, `select payload_hash from approvals where id = $1`, [a.id]);
  return { videoId, versionId: v.id, approvalId: a.id, hash: row!.payload_hash };
}

describe('G5 duyệt nội dung', () => {
  it('AT09: Operator gọi API duyệt trực tiếp → 403, trạng thái không đổi', async () => {
    const r = await pendingReview();
    const res = await operator.post(`/approvals/${r.approvalId}/decide`, { decision: 'approved', payload_hash: r.hash });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
    const a = await one<{ decision: string }>(pool, `select decision from approvals where id = $1`, [r.approvalId]);
    const v = await one<{ status: string }>(pool, `select status from video_versions where id = $1`, [r.versionId]);
    expect(a!.decision).toBe('pending');
    expect(v!.status).toBe('review_required');
  });

  it('hash khác bản đang hiển thị → 409; từ chối thiếu lý do → 400', async () => {
    const r = await pendingReview();
    const bad = await reviewer.post(`/approvals/${r.approvalId}/decide`, { decision: 'approved', payload_hash: 'x'.repeat(64) });
    expect(bad.status).toBe(409);
    const noReason = await reviewer.post(`/approvals/${r.approvalId}/decide`, { decision: 'rejected', payload_hash: r.hash });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.field_errors.reason).toBeTruthy();
  });

  it('Reviewer duyệt: phiên bản approved, video về giai đoạn hoàn tất, có audit và sự kiện', async () => {
    const r = await pendingReview();
    const res = await reviewer.post(`/approvals/${r.approvalId}/decide`, { decision: 'approved', payload_hash: r.hash });
    expect(res.status).toBe(200);
    const v = await one<{ status: string }>(pool, `select status from video_versions where id = $1`, [r.versionId]);
    const vid = await one<{ stage: string }>(pool, `select stage from videos where id = $1`, [r.videoId]);
    expect(v!.status).toBe('approved');
    expect(vid!.stage).toBe('done');
    const audit = await one<{ n: number }>(pool, `select count(*)::int n from audit_events where entity_id = $1 and action = 'approval.approved'`, [r.approvalId]);
    const ev = await one<{ n: number }>(pool, `select count(*)::int n from outbox_events where event_type = 'approval.decided' and payload->>'approval_id' = $1`, [r.approvalId]);
    expect(audit!.n).toBe(1);
    expect(ev!.n).toBe(1);
    const again = await reviewer.post(`/approvals/${r.approvalId}/decide`, { decision: 'approved', payload_hash: r.hash });
    expect(again.status).toBe(422);
  });

  it('Duyệt hàng loạt ghi quyết định từng mục, báo số thành công và thất bại riêng', async () => {
    const a = await pendingReview();
    const b = await pendingReview();
    const c = await pendingReview();
    const res = await reviewer.post('/approvals/bulk-decide', {
      decision: 'changes_requested',
      reason: 'Sửa phụ đề cảnh 2',
      items: [
        { approval_id: a.approvalId, payload_hash: a.hash },
        { approval_id: b.approvalId, payload_hash: b.hash },
        { approval_id: c.approvalId, payload_hash: 'y'.repeat(64) },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.success_count).toBe(2);
    expect(res.body.data.failure_count).toBe(1);
    expect(res.body.data.failed[0].id).toBe(c.approvalId);
    const rows = await pool.query(`select id, decision, reason from approvals where id = any($1)`, [[a.approvalId, b.approvalId, c.approvalId]]);
    const by = Object.fromEntries(rows.rows.map((x) => [x.id, x]));
    expect(by[a.approvalId].decision).toBe('changes_requested');
    expect(by[a.approvalId].reason).toBe('Sửa phụ đề cảnh 2');
    expect(by[c.approvalId].decision).toBe('pending');
  });

  it('AT04 (phần duyệt): đổi caption sau duyệt → phê duyệt mất hiệu lực, phiên bản phải duyệt lại', async () => {
    const videoId = await createVideo(pool);
    const v = await createVersion(pool, videoId, { status: 'review_required' });
    const apprId = await approveVersion(pool, v.id);
    const res = await owner.patch(`/video-versions/${v.id}/payload`, { caption: 'Caption mới sau duyệt' });
    expect(res.status).toBe(200);
    expect(res.body.data.invalidated).toBe(1);
    const a = await one<{ decision: string }>(pool, `select decision from approvals where id = $1`, [apprId]);
    expect(a!.decision).toBe('invalidated');
    const vv = await one<{ status: string }>(pool, `select status from video_versions where id = $1`, [v.id]);
    expect(vv!.status).toBe('review_required');
    expect(res.body.data.pending_approval_id).toBeTruthy();
  });

  it('Sửa caption của bản đang chờ duyệt mở yêu cầu duyệt mới trên nội dung mới', async () => {
    const r = await pendingReview();
    const res = await owner.patch(`/video-versions/${r.versionId}/payload`, { caption: 'Caption chỉnh lúc chờ duyệt' });
    expect(res.status).toBe(200);
    expect(res.body.data.pending_approval_id).not.toBe(r.approvalId);
    const old = await one<{ decision: string }>(pool, `select decision from approvals where id = $1`, [r.approvalId]);
    expect(old!.decision).toBe('invalidated');
  });

  it('Danh sách hàng đợi có đếm, chi tiết phòng duyệt có hash hiện hành và quyền quyết định', async () => {
    const r = await pendingReview();
    const list = await reviewer.get('/approvals?decision=pending&limit=100');
    expect(list.status).toBe(200);
    expect(list.body.meta.counts.pending).toBeGreaterThan(0);
    expect(list.body.data.some((x: any) => x.id === r.approvalId)).toBe(true);
    const detail = await reviewer.get(`/approvals/${r.approvalId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.current_payload_hash).toBe(r.hash);
    expect(detail.body.data.can_decide).toBe(true);
    const opDetail = await operator.get(`/approvals/${r.approvalId}`);
    expect(opDetail.body.data.can_decide).toBe(false);
  });

  it('Operator chỉ thấy yêu cầu thuộc kênh trong phạm vi (ngoài phạm vi → 404)', async () => {
    const r = await pendingReview(CHANNELS.remin_tt);
    const res = await operator.get(`/approvals/${r.approvalId}`);
    expect(res.status).toBe(404);
    const list = await operator.get('/approvals?decision=all&limit=100');
    expect(list.body.data.some((x: any) => x.id === r.approvalId)).toBe(false);
  });
});
