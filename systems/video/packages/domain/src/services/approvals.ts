import { videoPayloadHash, type VideoPayload } from '../approval';
import { DomainError } from '../errors';
import { assertTransition } from '../state';
import { audit, emit, notify } from './audit';
import { one, q, tx, type Db } from './db';

/**
 * Dịch vụ duyệt dùng chung (đặc tả mục 12):
 * - Approval gắn subject_version + payload_hash của đúng phiên bản.
 * - Đổi video, caption, thumbnail sau duyệt làm vô hiệu phê duyệt liên quan.
 * - Tạo bản mới không kế thừa phê duyệt.
 */
export type VersionRow = {
  id: string;
  workspace_id: string;
  video_id: string;
  version_number: number;
  status: string;
  checksum: string | null;
  caption: string | null;
  thumbnail_key: string | null;
  revision: number;
  qa_report: any;
  is_demo: boolean;
};

export function versionPayload(v: Pick<VersionRow, 'id' | 'checksum' | 'caption' | 'thumbnail_key'>): VideoPayload {
  return { video_version_id: v.id, media_checksum: v.checksum, caption: v.caption, thumbnail_key: v.thumbnail_key };
}

export function versionHash(v: Pick<VersionRow, 'id' | 'checksum' | 'caption' | 'thumbnail_key'>): string {
  return videoPayloadHash(versionPayload(v));
}

/** Gửi một phiên bản vào hàng duyệt (cổng video). Có blocker QA thì không cho vào. */
export async function submitVersionForReview(
  db: Db,
  ws: string,
  versionId: string,
  opts: { actor_id?: string | null; actor_type?: 'user' | 'worker'; reviewer_id?: string | null; sla_hours?: number; request_id?: string | null } = {},
) {
  return tx(db, async (c) => {
    const v = await one<VersionRow>(c, `select * from video_versions where id = $1 and workspace_id = $2 for update`, [versionId, ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản video không tồn tại');
    const blockers = v.qa_report?.blockers?.length ?? 0;
    if (blockers > 0) throw new DomainError('business_rule', 'Video còn lỗi chặn từ kiểm tra chất lượng, không thể gửi duyệt');
    if (v.status !== 'review_required') {
      assertTransition('video_version', v.status, 'review_required');
      await q(c, `update video_versions set status = 'review_required', updated_at = now() where id = $1`, [v.id]);
    }
    const existing = await one<{ id: string }>(c, `select id from approvals where workspace_id = $1 and subject_type = 'video_version' and subject_id = $2 and decision = 'pending'`, [ws, v.id]);
    if (existing) return existing;
    const a = await one<{ id: string }>(
      c,
      `insert into approvals (workspace_id, subject_type, subject_id, subject_version, payload_hash, gate, reviewer_id, due_at, is_demo)
       values ($1,'video_version',$2,$3,$4,'video',$5, now() + make_interval(hours => $6), $7) returning id`,
      [ws, v.id, v.revision, versionHash(v), opts.reviewer_id ?? null, opts.sla_hours ?? 24, v.is_demo],
    );
    await q(c, `update videos set stage = 'awaiting_review', exec_state = 'idle', updated_at = now() where id = $1 and workspace_id = $2`, [v.video_id, ws]);
    await audit(c, { workspace_id: ws, actor_id: opts.actor_id ?? null, actor_type: opts.actor_type, action: 'approval.request', entity_type: 'video_version', entity_id: v.id, after: { approval_id: a!.id }, request_id: opts.request_id });
    if (opts.reviewer_id) await notify(c, { workspace_id: ws, user_id: opts.reviewer_id, kind: 'review_requested', title: 'Có video chờ bạn duyệt', link: `/approvals/${a!.id}`, entity_type: 'approval', entity_id: a!.id });
    return a!;
  });
}

/** Vô hiệu phê duyệt (pending hoặc approved) của một subject, kèm lý do. */
export async function invalidateApprovals(db: Db, ws: string, subjectType: string, subjectId: string, reason: string, actorId?: string | null) {
  const rows = await q<{ id: string }>(
    db,
    `update approvals set decision = 'invalidated', invalidated_at = now(), invalidated_reason = $4, updated_at = now()
      where workspace_id = $1 and subject_type = $2 and subject_id = $3 and decision in ('pending','approved') returning id`,
    [ws, subjectType, subjectId, reason],
  );
  for (const r of rows) await audit(db, { workspace_id: ws, actor_id: actorId ?? null, action: 'approval.invalidate', entity_type: 'approval', entity_id: r.id, after: { reason } });
  return rows.length;
}

/**
 * Sửa payload (caption, thumbnail) của một phiên bản: tăng revision, vô hiệu phê duyệt cũ,
 * bản đã duyệt quay lại chờ duyệt. Publication đang lên lịch dùng bản này bị chặn ở bước kiểm tra trước khi đăng.
 */
export async function updateVersionPayload(db: Db, ws: string, versionId: string, patch: { caption?: string | null; thumbnail_key?: string | null }, actorId: string | null, requestId?: string | null) {
  return tx(db, async (c) => {
    const v = await one<VersionRow>(c, `select * from video_versions where id = $1 and workspace_id = $2 for update`, [versionId, ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản video không tồn tại');
    const next = { ...v, caption: patch.caption !== undefined ? patch.caption : v.caption, thumbnail_key: patch.thumbnail_key !== undefined ? patch.thumbnail_key : v.thumbnail_key };
    if (versionHash(next) === versionHash(v)) return { changed: false, invalidated: 0 };
    await q(c, `update video_versions set caption = $3, thumbnail_key = $4, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2`, [v.id, ws, next.caption, next.thumbnail_key]);
    const invalidated = await invalidateApprovals(c, ws, 'video_version', v.id, 'Nội dung (caption hoặc thumbnail) đã thay đổi sau khi duyệt', actorId);
    // Bản đã duyệt quay lại chờ duyệt; bản đang chờ duyệt có yêu cầu bị vô hiệu thì mở lại yêu cầu với hash mới
    if (v.status === 'approved' || (v.status === 'review_required' && invalidated > 0)) {
      await q(c, `update video_versions set status = 'review_required' where id = $1`, [v.id]);
      const a = await one<{ id: string }>(
        c,
        `insert into approvals (workspace_id, subject_type, subject_id, subject_version, payload_hash, gate, due_at, is_demo)
         values ($1,'video_version',$2,$3,$4,'video', now() + interval '24 hours', $5) returning id`,
        [ws, v.id, v.revision + 1, versionHash(next), v.is_demo],
      );
      await emit(c, ws, 'approval.reopened', { approval_id: a!.id, video_version_id: v.id });
    }
    await audit(c, { workspace_id: ws, actor_id: actorId, action: 'video_version.payload_update', entity_type: 'video_version', entity_id: v.id, before: { caption: v.caption, thumbnail_key: v.thumbnail_key }, after: patch, request_id: requestId });
    return { changed: true, invalidated };
  });
}
