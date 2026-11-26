import type { ClientBase } from 'pg';
import { localToUtc, utcToLocal, versionHash } from '@tva/domain';
import { CHANNELS, DEMO_VIDEOS, USERS, demoId, publicationId, versionId, videoId } from './ids';
import type { SeedFn } from './types';

/**
 * Seed nhóm G5 (Duyệt và lịch đăng): phê duyệt cho các phiên bản trong DEMO_VIDEOS và bản đăng
 * ở đủ trạng thái published, scheduled, failed, unknown, blocked. Mọi dòng is_demo = true.
 * Bản đăng "đã đăng" chỉ là mô phỏng: không có URL bài thật, không gắn tài khoản thật.
 * Chạy sau G4; phiên bản nào chưa có (G4 chưa seed) thì bỏ qua.
 */
const TZ = 'Asia/Ho_Chi_Minh';

const CHANGE_REASONS = [
  'Rút hook xuống dưới 3 giây và đưa con số chính lên đầu.',
  'Phụ đề cảnh 2 che mặt người nói, cần dời lên vùng an toàn.',
  'Caption chưa có lời kêu gọi hành động theo quy tắc thương hiệu.',
];

/** Giờ địa phương kênh (ngày lệch so với hiện tại, giờ:phút) → UTC */
function at(now: Date, dayOffset: number, hhmm: string) {
  const day = utcToLocal(new Date(now.getTime() + dayOffset * 86_400_000), TZ).slice(0, 10);
  return localToUtc(`${day}T${hhmm}`, TZ);
}

async function versionRow(c: ClientBase, id: string) {
  const r = await c.query(`select id, checksum, caption, thumbnail_key, revision, status, created_at from video_versions where id = $1`, [id]);
  return r.rows[0] as { id: string; checksum: string | null; caption: string | null; thumbnail_key: string | null; revision: number; status: string; created_at: Date } | undefined;
}

export const seed: SeedFn = async (c, env) => {
  const ws = env.ws;
  const now = env.now;
  const approvedByVersion = new Map<string, string>();

  for (const dv of DEMO_VIDEOS) {
    const vid = await c.query(`select current_version_id from videos where id = $1 and workspace_id = $2`, [videoId(dv.n), ws]);
    if (!vid.rowCount) continue;
    const currentId: string | null = vid.rows[0].current_version_id;
    for (const [idx, status] of dv.versions.entries()) {
      const v = await versionRow(c, versionId(dv.n, idx));
      if (!v) continue;
      if (!['review_required', 'approved', 'changes_requested', 'rejected'].includes(v.status)) continue;
      const apprId = demoId('appr', dv.n * 10 + idx + 1);
      const isCurrent = currentId === v.id;
      const created = new Date(Math.max(new Date(v.created_at).getTime(), now.getTime() - (6 + dv.n * 2) * 3_600_000));
      // chờ duyệt của bản cũ (không còn hiện hành) là yêu cầu đã mất hiệu lực
      const decision = v.status === 'review_required' ? (isCurrent ? 'pending' : 'invalidated') : v.status;
      const reviewer = dv.n % 2 ? USERS.reviewer.id : USERS.manager.id;
      const decidedAt = decision === 'pending' || decision === 'invalidated' ? null : new Date(created.getTime() + 2 * 3_600_000);
      const reason = decision === 'changes_requested' ? CHANGE_REASONS[dv.n % CHANGE_REASONS.length] : decision === 'rejected' ? 'Nội dung trùng ý với video đã đăng tuần trước.' : null;
      // một vài yêu cầu quá hạn để minh hoạ SLA
      const dueAt = new Date(created.getTime() + (dv.n === 13 ? 4 : 24) * 3_600_000);
      await c.query(
        `insert into approvals (id, workspace_id, subject_type, subject_id, subject_version, payload_hash, gate, reviewer_id, decided_by, decision, reason, decided_at, due_at, invalidated_at, invalidated_reason, is_demo, created_at, updated_at)
         values ($1,$2,'video_version',$3,$4,$5,'video',$6,$7,$8,$9,$10,$11,$12,$13,true,$14,$14)
         on conflict (id) do nothing`,
        [
          apprId, ws, v.id, v.revision, versionHash(v), reviewer,
          decidedAt ? (decision === 'approved' && dv.n % 3 === 0 ? env.ownerId : reviewer) : null,
          decision, reason, decidedAt, dueAt,
          decision === 'invalidated' ? created : null, decision === 'invalidated' ? 'Đã có phiên bản mới thay thế' : null,
          created,
        ],
      );
      if (decision === 'approved') approvedByVersion.set(v.id, apprId);
    }
  }

  let slot = 0;
  for (const dv of DEMO_VIDEOS) {
    for (const [i, p] of (dv.publications ?? []).entries()) {
      const v = await versionRow(c, versionId(dv.n, p.version));
      if (!v) continue;
      const channelKey = p.channel ?? dv.channel;
      const channelId = CHANNELS[channelKey];
      const id = publicationId(dv.n, i);
      const approvalId = approvedByVersion.get(v.id) ?? null;
      slot++;
      let scheduled: Date;
      let status = p.status;
      let mode: 'direct' | 'manual' = 'direct';
      let extra: Record<string, unknown> = {};
      let attempt: { state: string; response: unknown; request_id?: string } | null = null;
      switch (p.status) {
        case 'published':
          scheduled = at(now, -((dv.n % 4) + 1), dv.n % 2 ? '20:00' : '11:30');
          if (p.note === 'manual') {
            mode = 'manual';
            extra = { published_at: new Date(scheduled.getTime() + 6 * 60_000), confirmed_method: 'manual', confirmed_by: USERS.operator.id, external_url: `https://example.invalid/demo-post/${dv.n}` };
          } else {
            extra = { published_at: new Date(scheduled.getTime() + 60_000), confirmed_method: 'platform', external_post_id: `demo-post-${dv.n}` };
            attempt = { state: 'confirmed', response: { external_post_id: `demo-post-${dv.n}`, mock: true, note: 'Mô phỏng (Demo)' } };
          }
          break;
        case 'scheduled':
          scheduled = at(now, 1 + (slot % 3), slot % 2 ? '20:00' : '11:30');
          break;
        case 'failed':
          scheduled = at(now, -1, '12:00');
          extra = { last_error: { code: 'provider', message: 'Mô phỏng (Demo): nền tảng từ chối định dạng video' } };
          attempt = { state: 'failed', response: { code: 'provider', message: 'Mô phỏng: định dạng không hợp lệ' } };
          break;
        case 'unknown':
          scheduled = new Date(now.getTime() - 3 * 3_600_000);
          extra = { last_error: { code: 'unknown_outcome', message: 'Mô phỏng (Demo): hết thời gian chờ sau khi gửi, chưa rõ nền tảng đã nhận bài', request_id: `mock_req_demo_${dv.n}` } };
          attempt = { state: 'unknown', response: { message: 'Hết thời gian chờ' }, request_id: `mock_req_demo_${dv.n}` };
          break;
        case 'blocked':
        default:
          status = 'blocked';
          scheduled = at(now, 2, '19:30');
          extra = {
            blocked_reason: p.note === 'version_superseded'
              ? 'Phiên bản này không còn là bản hiện hành của video; cần duyệt bản mới'
              : 'Kết nối hết hạn hoặc mất quyền; cần kết nối lại',
            last_error: { codes: [p.note === 'version_superseded' ? 'version_superseded' : 'reconnect_required'] },
          };
          break;
      }
      await c.query(
        `insert into publications (id, workspace_id, video_version_id, channel_id, caption, scheduled_at, status, mode, approval_id, external_post_id, external_url, published_at,
                                   confirmed_by, confirmed_method, blocked_reason, last_error, is_demo, created_by, created_at, updated_at)
         values ($1,$2,$3,$4,null,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16,$17,$17)
         on conflict (id) do nothing`,
        [
          id, ws, v.id, channelId, scheduled, status, mode, approvalId,
          extra.external_post_id ?? null, extra.external_url ?? null, extra.published_at ?? null,
          extra.confirmed_by ?? null, extra.confirmed_method ?? null, extra.blocked_reason ?? null,
          extra.last_error ? JSON.stringify(extra.last_error) : null, USERS.operator.id,
          new Date(Math.min(now.getTime(), scheduled.getTime()) - 2 * 86_400_000),
        ],
      );
      if (attempt) {
        await c.query(
          `insert into publish_attempts (workspace_id, publication_id, idempotency_key, provider, provider_id, request_id, response_state, response, worker_id, created_at, updated_at)
           values ($1,$2,$3,'mock',$4,$5,$6,$7,'demo-worker',$8,$8) on conflict (idempotency_key) do nothing`,
          [ws, id, `pub:${id}:r1`, attempt.state === 'confirmed' ? `demo-post-${dv.n}` : null, attempt.request_id ?? null, attempt.state, JSON.stringify(attempt.response), scheduled],
        );
      }
      if (p.status === 'unknown') {
        await c.query(
          `insert into incidents (workspace_id, title, severity, status, source, owner_id, entity_type, entity_id, detail, is_demo, created_at)
           values ($1,$2,'error','open','publish',$3,'publication',$4,$5,true,$6)`,
          [ws, `Chưa rõ kết quả đăng (Demo): ${dv.title}`, USERS.operator.id, id, JSON.stringify({ request_id: attempt?.request_id }), scheduled],
        );
      }
      if (status === 'blocked' || p.status === 'failed' || p.status === 'unknown') {
        await c.query(
          `insert into notifications (workspace_id, user_id, kind, severity, title, body, link, entity_type, entity_id, is_demo, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,'publication',$8,true,$9)`,
          [
            ws, env.ownerId, `publication_${status}`, status === 'unknown' ? 'error' : 'warning',
            status === 'blocked' ? `Bản đăng bị chặn (Demo): ${dv.title}` : status === 'failed' ? `Đăng lỗi (Demo): ${dv.title}` : `Cần đối soát (Demo): ${dv.title}`,
            (extra.blocked_reason as string) ?? (extra.last_error as any)?.message ?? null, `/calendar?view=list&pub=${id}`, id, scheduled,
          ],
        );
      }
    }
  }
};

/** Workspace thật không cần dữ liệu G5. */
export const seedMain: SeedFn = async () => {};
