import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AdapterError, getAdapter } from '@tva/adapters';
import { publicationPayloadHash } from '../../approval';
import { DomainError } from '../../errors';
import { hasCapability, publishBlockers, type Blocker } from '../../publication';
import { assertTransition, MACHINES } from '../../state';
import { utcToLocal } from '../../time';
import { versionHash } from '../approvals';
import { audit, emit, notify, openIncident, redact } from '../audit';
import { mockAllowed } from '../connections';
import { one, q, tx, type Db, type Pool } from '../db';
import { objectExists, putFile, putObject, signedUrl, storagePath } from '../storage';

const execFileP = promisify(execFile);

/**
 * Nhóm G5: duyệt bản đăng và quy trình đăng đáng tin cậy (đặc tả mục 12, 16, 18).
 * - Publication trỏ VideoVersion; phê duyệt kiểm theo hash nội dung đang đăng.
 * - Worker khoá bản đăng đến hạn, kiểm tra lại, tạo attempt có idempotency_key rồi mới gọi adapter.
 * - Timeout không rõ kết quả chuyển unknown và đối soát, không tự gửi lại.
 */
export type PubRow = {
  id: string;
  workspace_id: string;
  video_version_id: string;
  channel_id: string;
  caption: string | null;
  thumbnail_key: string | null;
  scheduled_at: Date | string | null;
  status: string;
  mode: 'direct' | 'manual';
  approval_id: string | null;
  external_post_id: string | null;
  external_url: string | null;
  published_at: Date | string | null;
  confirmed_method: string | null;
  blocked_reason: string | null;
  last_error: any;
  revision: number;
  created_by: string | null;
  is_demo: boolean;
};

export type ApprovalRow = {
  id: string;
  subject_type: string;
  subject_id: string;
  subject_version: number;
  payload_hash: string;
  gate: string;
  decision: string;
  reviewer_id: string | null;
  decided_by: string | null;
  reason: string | null;
  decided_at: string | null;
  due_at: string | null;
  created_at: string;
  is_demo: boolean;
};

export type Evaluation = {
  blockers: Blocker[];
  /** video: dùng phê duyệt cổng video; publication: phê duyệt riêng cho bản đăng; publication_required: cần tạo duyệt bản đăng */
  path: 'video' | 'publication' | 'publication_required';
  approval: ApprovalRow | null;
  hash: string;
  video_hash: string;
  publication_hash: string;
  effective_caption: string | null;
  effective_thumbnail: string | null;
  can_direct: boolean;
  direct_reason: string | null;
  info: {
    video_id: string;
    version_number: number;
    version_status: string;
    is_current: boolean;
    media_key: string | null;
    checksum: string | null;
    channel_name: string;
    platform: string;
    timezone: string;
    channel_status: string;
    video_channel_id: string | null;
    connection: { id: string; provider: string; status: string; is_mock: boolean } | null;
    channel_external_id: string | null;
    brand_manager: string | null;
    video_title: string;
  };
};

type PubLike = Pick<PubRow, 'video_version_id' | 'channel_id' | 'caption' | 'thumbnail_key' | 'mode'> & { id?: string | null };

/** Đánh giá một bản đăng (hoặc bản đăng dự định): lý do chặn, đường phê duyệt, hash hiện hành. */
export async function evaluatePublication(db: Db, ws: string, pub: PubLike, opts: { userCanSchedule?: boolean; inChannelScope?: boolean; mode?: 'direct' | 'manual' } = {}): Promise<Evaluation> {
  const r = await one<any>(
    db,
    `select vv.id as v_id, vv.status as v_status, vv.checksum, vv.caption as v_caption, vv.thumbnail_key as v_thumb, vv.qa_report, vv.media_key,
            vv.version_number, vv.video_id, vid.current_version_id, vid.channel_id as video_channel_id, vid.title as video_title,
            ch.name as ch_name, ch.platform, ch.timezone, ch.status as ch_status, ch.external_id as ch_external_id,
            b.manager_user_id as brand_manager,
            coalesce((w.settings->'emergency_stop'->>'active')::boolean, false) as estop, w.is_demo as ws_demo,
            c.id as conn_id, c.status as conn_status, c.capabilities, c.is_mock, c.provider
       from video_versions vv
       join videos vid on vid.id = vv.video_id and vid.workspace_id = vv.workspace_id
       join channels ch on ch.id = $3 and ch.workspace_id = $1
       left join brands b on b.id = ch.brand_id
       join workspaces w on w.id = $1
       left join connections c on c.id = ch.connection_id and c.workspace_id = $1
      where vv.id = $2 and vv.workspace_id = $1`,
    [ws, pub.video_version_id, pub.channel_id],
  );
  if (!r) throw new DomainError('not_found', 'Phiên bản video hoặc kênh không tồn tại trong phạm vi');
  const effCaption = pub.caption ?? r.v_caption ?? null;
  const effThumb = pub.thumbnail_key ?? r.v_thumb ?? null;
  const vHash = versionHash({ id: r.v_id, checksum: r.checksum, caption: r.v_caption, thumbnail_key: r.v_thumb });
  const pHash = publicationPayloadHash({ video_version_id: r.v_id, media_checksum: r.checksum, caption: effCaption, thumbnail_key: effThumb, channel_id: pub.channel_id });

  const pubGate = pub.id
    ? await one<ApprovalRow>(db, `select * from approvals where workspace_id = $1 and subject_type = 'publication' and subject_id = $2 and decision <> 'invalidated' order by created_at desc limit 1`, [ws, pub.id])
    : null;
  const matchesVideo = effCaption === (r.v_caption ?? null) && effThumb === (r.v_thumb ?? null) && (!r.video_channel_id || r.video_channel_id === pub.channel_id);

  let path: Evaluation['path'];
  let approval: ApprovalRow | null = null;
  let hash: string;
  if (pubGate) {
    path = 'publication';
    approval = pubGate;
    hash = pHash;
  } else if (matchesVideo) {
    path = 'video';
    hash = vHash;
    approval = await one<ApprovalRow>(
      db,
      `select * from approvals where workspace_id = $1 and subject_type = 'video_version' and subject_id = $2
        order by (decision = 'approved' and payload_hash = $3) desc, created_at desc limit 1`,
      [ws, r.v_id, vHash],
    );
  } else {
    path = 'publication_required';
    hash = pHash;
  }

  let conn = r.conn_id ? { id: r.conn_id, provider: r.provider, status: r.conn_status, is_mock: r.is_mock, capabilities: r.capabilities ?? {} } : null;
  if (conn?.is_mock && !mockAllowed(r.ws_demo)) conn = null;
  const mode = opts.mode ?? pub.mode;
  const blockers = publishBlockers({
    emergencyStop: !!r.estop,
    mode,
    videoVersion: { id: r.v_id, status: r.v_status, is_current: r.current_version_id === r.v_id, qa_blockers: r.qa_report?.blockers?.length ?? 0 },
    approval,
    currentPayloadHash: hash,
    channel: { status: r.ch_status, timezone: r.timezone },
    connection: conn ? { status: conn.status, capabilities: conn.capabilities } : null,
    userCanSchedule: opts.userCanSchedule ?? true,
    inChannelScope: opts.inChannelScope ?? true,
  }).map((b) =>
    b.code === 'approval_invalid' && path === 'publication_required'
      ? { code: 'publication_approval_required', message: 'Bản đăng khác nội dung đã duyệt (caption, thumbnail hoặc kênh đích) nên cần duyệt riêng bản đăng' }
      : b.code === 'approval_invalid' && approval?.decision === 'pending'
        ? { code: 'approval_pending', message: 'Đang chờ duyệt, chưa thể đăng' }
        : b,
  );
  if (!r.media_key) blockers.push({ code: 'media_missing', message: 'Phiên bản chưa có file video' });

  const canDirect = !!conn && hasCapability({ status: conn.status, capabilities: conn.capabilities }, 'publish');
  let directReason: string | null = null;
  if (!canDirect) {
    if (!r.conn_id) directReason = 'Kênh chưa có kết nối đăng trực tiếp; dùng xuất gói thủ công';
    else if (!conn) directReason = 'Kết nối mô phỏng chỉ dùng trong workspace demo';
    else if (conn.status === 'reconnect_required') directReason = 'Kết nối hết hạn hoặc mất quyền; cần kết nối lại';
    else if (conn.status !== 'connected') directReason = 'Kết nối chưa sẵn sàng';
    else directReason = 'Kết nối không có quyền đăng (publish) đã xác minh';
  }
  return {
    blockers,
    path,
    approval,
    hash,
    video_hash: vHash,
    publication_hash: pHash,
    effective_caption: effCaption,
    effective_thumbnail: effThumb,
    can_direct: canDirect,
    direct_reason: directReason,
    info: {
      video_id: r.video_id,
      version_number: r.version_number,
      version_status: r.v_status,
      is_current: r.current_version_id === r.v_id,
      media_key: r.media_key,
      checksum: r.checksum,
      channel_name: r.ch_name,
      platform: r.platform,
      timezone: r.timezone,
      channel_status: r.ch_status,
      video_channel_id: r.video_channel_id,
      connection: conn ? { id: conn.id, provider: conn.provider, status: conn.status, is_mock: conn.is_mock } : null,
      channel_external_id: r.ch_external_id,
      brand_manager: r.brand_manager,
      video_title: r.video_title,
    },
  };
}

/** Lỗi chặn liên quan kết nối không áp dụng cho đăng thủ công. */
export const CONNECTION_BLOCKERS = new Set(['not_connected', 'reconnect_required', 'capability_missing']);

/** Chuyển trạng thái bản đăng qua máy trạng thái; nhiều bước (ví dụ failed → scheduled → submitting → published) đi đường ngắn nhất. */
export function publicationPath(from: string, to: string): string[] | null {
  if (from === to) return [];
  const table = MACHINES.publication as Record<string, readonly string[]>;
  const prev = new Map<string, string>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const cur = queue.shift()!;
    for (const n of table[cur] ?? []) {
      if (seen.has(n)) continue;
      seen.add(n);
      prev.set(n, cur);
      if (n === to) {
        const path = [to];
        let p = cur;
        while (p !== from) {
          path.unshift(p);
          p = prev.get(p)!;
        }
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}

export async function setPublicationStatus(db: Db, pub: Pick<PubRow, 'id' | 'status'>, to: string, sets: Record<string, unknown> = {}) {
  assertTransition('publication', pub.status, to);
  const cols = Object.keys(sets);
  const assigns = cols.map((c, i) => `${c} = $${i + 4}`).join(', ');
  const rows = await q<PubRow>(
    db,
    `update publications set status = $3, updated_at = now()${assigns ? ', ' + assigns : ''} where id = $1 and status = $2 returning *`,
    [pub.id, pub.status, to, ...cols.map((c) => (sets[c] !== null && typeof sets[c] === 'object' && !(sets[c] instanceof Date) ? JSON.stringify(sets[c]) : sets[c]))],
  );
  if (!rows.length) throw new DomainError('revision_conflict', 'Trạng thái bản đăng vừa thay đổi, hãy tải lại');
  return rows[0];
}

function responsibleUser(pub: Pick<PubRow, 'created_by'>, ev: Evaluation | null) {
  return pub.created_by ?? ev?.info.brand_manager ?? null;
}

/* =============================== Worker =============================== */

/**
 * Nhận các bản đăng trực tiếp đến hạn bằng khoá hàng (SKIP LOCKED) + locked_until.
 * Hai worker cùng chạy không nhận trùng một bản đăng.
 */
export async function claimDuePublications(pool: Pool | Db, workerId: string, limit = 10): Promise<PubRow[]> {
  return q<PubRow>(
    pool,
    `update publications p set locked_by = $1, locked_until = now() + interval '5 minutes', updated_at = now()
      where p.id in (
        select id from publications
         where status = 'scheduled' and mode = 'direct' and scheduled_at <= now()
           and (locked_until is null or locked_until < now())
         order by scheduled_at limit $2
         for update skip locked)
      returning p.*`,
    [workerId, limit],
  );
}

export async function processDuePublications(pool: Pool, workerId: string, limit = 10) {
  const claimed = await claimDuePublications(pool, workerId, limit);
  const results: { id: string; status: string }[] = [];
  for (const p of claimed) {
    try {
      results.push({ id: p.id, status: await publishOne(pool, p, workerId) });
    } catch (e) {
      await q(pool, `update publications set locked_by = null, locked_until = null where id = $1`, [p.id]);
      results.push({ id: p.id, status: `error: ${(e as Error).message}` });
    }
  }
  return results;
}

/** Gửi một bản đăng đã được khoá. Trả trạng thái mới. */
export async function publishOne(pool: Pool, pub: PubRow, workerId: string): Promise<string> {
  const ws = pub.workspace_id;
  const ev = await evaluatePublication(pool, ws, pub);
  if (ev.blockers.length) {
    const reason = ev.blockers.map((b) => b.message).join('; ');
    await tx(pool, async (c) => {
      await setPublicationStatus(c, pub, 'blocked', { blocked_reason: reason, locked_by: null, locked_until: null, last_error: { codes: ev.blockers.map((b) => b.code) } });
      await audit(c, { workspace_id: ws, actor_type: 'worker', action: 'publication.blocked', entity_type: 'publication', entity_id: pub.id, after: { blockers: ev.blockers } });
      await emit(c, ws, 'publication.blocked', { publication_id: pub.id, codes: ev.blockers.map((b) => b.code) });
      await notify(c, { workspace_id: ws, user_id: responsibleUser(pub, ev), kind: 'publication_blocked', severity: 'error', title: `Bản đăng bị chặn: ${ev.info.video_title}`, body: reason, link: `/calendar?pub=${pub.id}`, entity_type: 'publication', entity_id: pub.id });
    });
    return 'blocked';
  }

  const key = `pub:${pub.id}:r${pub.revision}`;
  const provider = ev.info.connection?.provider ?? 'unknown';
  const att = await one<{ id: string }>(
    pool,
    `insert into publish_attempts (workspace_id, publication_id, idempotency_key, provider, worker_id) values ($1,$2,$3,$4,$5)
     on conflict (idempotency_key) do nothing returning id`,
    [ws, pub.id, key, provider, workerId],
  );
  if (!att) {
    await q(pool, `update publications set locked_by = null, locked_until = null where id = $1 and locked_by = $2`, [pub.id, workerId]);
    return 'duplicate_skipped';
  }
  const moved = await q(pool, `update publications set status = 'submitting', updated_at = now() where id = $1 and status = 'scheduled' and revision = $2 returning id`, [pub.id, pub.revision]);
  if (!moved.length) {
    await q(pool, `update publish_attempts set response_state = 'failed', response = $2, updated_at = now() where id = $1`, [att.id, JSON.stringify({ message: 'Bản đăng thay đổi trước khi gửi, huỷ lượt gửi' })]);
    return 'changed_before_submit';
  }
  const submitting = { ...pub, status: 'submitting' };
  const adapter = getAdapter(provider);
  if (!adapter) {
    await finishFailure(pool, submitting, att.id, ev, { code: 'adapter_missing', message: `Không có adapter ${provider}` });
    return 'failed';
  }
  try {
    const res = await adapter.invoke(
      'publish',
      { idempotency_key: key, video_key: ev.info.media_key, caption: ev.effective_caption ?? '', thumbnail_key: ev.effective_thumbnail, channel_external_id: ev.info.channel_external_id },
      { workspace_id: ws, connection: { id: ev.info.connection!.id, is_mock: ev.info.connection!.is_mock }, idempotency_key: key, timeout_ms: 60_000 },
    );
    const extId = res.output?.external_post_id ?? null;
    if (res.state === 'ok' && extId) {
      await tx(pool, async (c) => {
        await q(c, `update publish_attempts set response_state = 'confirmed', provider_id = $2, request_id = $3, response = $4, updated_at = now() where id = $1`, [att.id, extId, res.provider_request_id ?? null, JSON.stringify(redact(res.output ?? {}))]);
        await setPublicationStatus(c, submitting, 'published', { external_post_id: extId, external_url: res.output?.url ?? null, published_at: new Date(), confirmed_method: 'platform', approval_id: ev.approval?.id ?? null, locked_by: null, locked_until: null, last_error: null });
        await emit(c, ws, 'publication.confirmed', { publication_id: pub.id, external_post_id: extId, method: 'platform' });
        await audit(c, { workspace_id: ws, actor_type: 'worker', action: 'publication.published', entity_type: 'publication', entity_id: pub.id, after: { external_post_id: extId, attempt_id: att.id } });
      });
      return 'published';
    }
    if (res.state === 'processing') {
      await tx(pool, async (c) => {
        await q(c, `update publish_attempts set response_state = 'processing', provider_id = $2, request_id = $2, updated_at = now() where id = $1`, [att.id, res.provider_request_id ?? null]);
        await setPublicationStatus(c, submitting, 'processing', { locked_by: null, locked_until: null });
        await audit(c, { workspace_id: ws, actor_type: 'worker', action: 'publication.processing', entity_type: 'publication', entity_id: pub.id, after: { request_id: res.provider_request_id } });
      });
      return 'processing';
    }
    await markUnknown(pool, submitting, att.id, ev, res.provider_request_id ?? null, 'Nền tảng chưa trả mã bài đăng');
    return 'unknown';
  } catch (e) {
    if (e instanceof AdapterError && e.kind === 'timeout') {
      await markUnknown(pool, submitting, att.id, ev, e.provider_request_id ?? null, e.message);
      return 'unknown';
    }
    if (e instanceof AdapterError && e.kind === 'auth') {
      await tx(pool, async (c) => {
        if (ev.info.connection) await q(c, `update connections set status = 'reconnect_required', updated_at = now(), revision = revision + 1 where id = $1`, [ev.info.connection.id]);
        await finishFailure(c, submitting, att.id, ev, { code: 'reconnect_required', message: `${e.message}. Kết nối cần được kết nối lại.` });
      });
      return 'failed';
    }
    const ae = e instanceof AdapterError ? e : null;
    await finishFailure(pool, submitting, att.id, ev, { code: ae?.kind ?? 'internal', message: (e as Error).message, retryable: ae?.retryable ?? false, retry_after_s: ae?.retry_after_s });
    // lỗi tạm thời chắc chắn chưa đăng (rate limit, chưa sẵn sàng): xếp lịch thử lại với khoá mới, tối đa 3 lượt
    if (ae && (ae.kind === 'rate_limit' || ae.kind === 'unavailable')) {
      const n = await one<{ n: number }>(pool, `select count(*)::int n from publish_attempts where publication_id = $1`, [pub.id]);
      if (n!.n < 3) {
        const delay = (ae.retry_after_s ?? 60) * (1 + Math.random() * 0.3);
        await q(pool, `update publications set status = 'scheduled', scheduled_at = now() + make_interval(secs => $2), revision = revision + 1, updated_at = now() where id = $1 and status = 'failed'`, [pub.id, delay]);
        return 'rescheduled';
      }
    }
    return 'failed';
  }
}

async function markUnknown(db: Db, pub: PubRow, attemptId: string, ev: Evaluation, requestId: string | null, message: string) {
  await tx(db, async (c) => {
    await q(c, `update publish_attempts set response_state = 'unknown', request_id = coalesce($2, request_id), response = $3, updated_at = now() where id = $1`, [attemptId, requestId, JSON.stringify({ message })]);
    await setPublicationStatus(c, pub, 'unknown', { locked_by: null, locked_until: null, last_error: { code: 'unknown_outcome', message, request_id: requestId } });
    await audit(c, { workspace_id: pub.workspace_id, actor_type: 'worker', action: 'publication.unknown', entity_type: 'publication', entity_id: pub.id, after: { request_id: requestId, message } });
    await openIncident(c, { workspace_id: pub.workspace_id, title: `Chưa rõ kết quả đăng: ${ev.info.video_title}`, severity: 'error', source: 'publish', owner_id: responsibleUser(pub, ev), entity_type: 'publication', entity_id: pub.id, detail: { request_id: requestId, message } });
    await notify(c, { workspace_id: pub.workspace_id, user_id: responsibleUser(pub, ev), kind: 'publication_unknown', severity: 'error', title: 'Bản đăng chưa rõ kết quả, cần đối soát', body: `${ev.info.video_title}: ${message}. Không tự gửi lại để tránh đăng trùng.`, link: `/calendar?pub=${pub.id}`, entity_type: 'publication', entity_id: pub.id });
  });
}

async function finishFailure(db: Db, pub: PubRow, attemptId: string, ev: Evaluation, err: { code: string; message: string; retryable?: boolean; retry_after_s?: number }) {
  await tx(db, async (c) => {
    await q(c, `update publish_attempts set response_state = 'failed', response = $2, updated_at = now() where id = $1`, [attemptId, JSON.stringify(err)]);
    await setPublicationStatus(c, pub, 'failed', { locked_by: null, locked_until: null, last_error: err });
    await audit(c, { workspace_id: pub.workspace_id, actor_type: 'worker', action: 'publication.failed', entity_type: 'publication', entity_id: pub.id, after: err });
    await notify(c, { workspace_id: pub.workspace_id, user_id: responsibleUser(pub, ev), kind: 'publication_failed', severity: 'error', title: `Đăng lỗi: ${ev.info.video_title}`, body: err.message, link: `/calendar?pub=${pub.id}`, entity_type: 'publication', entity_id: pub.id });
  });
}

/** Hỏi lại nền tảng cho bản đăng đang xử lý; quá 30 phút chưa xong thì chuyển unknown. */
export async function pollProcessingPublications(pool: Pool, limit = 20) {
  const rows = await q<PubRow & { attempt_id: string; idem: string; request_id: string | null; att_at: Date }>(
    pool,
    `select p.*, a.id as attempt_id, a.idempotency_key as idem, coalesce(a.provider_id, a.request_id) as request_id, a.created_at as att_at
       from publications p
       join lateral (select * from publish_attempts where publication_id = p.id order by created_at desc limit 1) a on true
      where p.status = 'processing' order by p.updated_at limit $1`,
    [limit],
  );
  const out: { id: string; status: string }[] = [];
  for (const p of rows) {
    const ev = await evaluatePublication(pool, p.workspace_id, p).catch(() => null);
    const adapter = ev?.info.connection ? getAdapter(ev.info.connection.provider) : undefined;
    try {
      if (!adapter) throw new AdapterError('unavailable', 'Không có adapter đối soát');
      const r = await adapter.invoke('poll_publish', { idempotency_key: p.idem, provider_request_id: p.request_id }, { workspace_id: p.workspace_id, connection: ev?.info.connection ? { id: ev.info.connection.id, is_mock: ev.info.connection.is_mock } : null });
      const st = r.output?.status;
      if (st === 'published') {
        await confirmFromPlatform(pool, p, p.attempt_id, r.output, 'worker');
        out.push({ id: p.id, status: 'published' });
        continue;
      }
      if (st === 'failed') {
        await tx(pool, async (c) => {
          await q(c, `update publish_attempts set response_state = 'failed', response = $2, updated_at = now() where id = $1`, [p.attempt_id, JSON.stringify(r.output)]);
          await setPublicationStatus(c, p, 'failed', { last_error: { code: 'platform_failed', message: r.output?.message ?? 'Nền tảng báo lỗi' } });
        });
        out.push({ id: p.id, status: 'failed' });
        continue;
      }
    } catch {
      /* giữ processing, xét quá hạn bên dưới */
    }
    if (Date.now() - new Date(p.att_at).getTime() > 30 * 60_000) {
      await markUnknown(pool, p, p.attempt_id, ev!, p.request_id, 'Quá 30 phút nền tảng chưa xác nhận');
      out.push({ id: p.id, status: 'unknown' });
    } else out.push({ id: p.id, status: 'processing' });
  }
  return out;
}

async function confirmFromPlatform(db: Db, pub: PubRow, attemptId: string | null, output: any, actorType: 'worker' | 'user', actorId?: string | null) {
  await tx(db, async (c) => {
    if (attemptId) await q(c, `update publish_attempts set response_state = 'confirmed', provider_id = coalesce($2, provider_id), response = $3, updated_at = now() where id = $1`, [attemptId, output?.external_post_id ?? null, JSON.stringify(redact(output ?? {}))]);
    const path = publicationPath(pub.status, 'published');
    if (!path) throw new DomainError('invalid_transition', 'Không thể chuyển bản đăng sang đã xuất bản');
    let cur: { id: string; status: string } = pub;
    for (const s of path) {
      const last = s === 'published';
      cur = await setPublicationStatus(c, cur, s, last ? { external_post_id: output?.external_post_id ?? null, external_url: output?.url ?? null, published_at: new Date(), confirmed_method: 'platform', locked_by: null, locked_until: null, last_error: null } : {});
    }
    await q(c, `update incidents set status = 'resolved', resolved_at = now(), updated_at = now() where entity_type = 'publication' and entity_id = $1 and status <> 'resolved'`, [pub.id]);
    await emit(c, pub.workspace_id, 'publication.confirmed', { publication_id: pub.id, external_post_id: output?.external_post_id ?? null, method: 'platform' });
    await audit(c, { workspace_id: pub.workspace_id, actor_id: actorId ?? null, actor_type: actorType, action: 'publication.reconciled_published', entity_type: 'publication', entity_id: pub.id, after: { external_post_id: output?.external_post_id } });
  });
}

/* ============================ Thao tác người dùng ============================ */

/** Đối soát bản đăng unknown hoặc processing bằng capability poll_publish. Không tự gửi lại. */
export async function reconcilePublication(pool: Pool, ws: string, pubId: string, actorId: string, requestId?: string | null) {
  const pub = await one<PubRow>(pool, `select * from publications where id = $1 and workspace_id = $2`, [pubId, ws]);
  if (!pub) throw new DomainError('not_found', 'Bản đăng không tồn tại');
  if (!['unknown', 'processing'].includes(pub.status)) throw new DomainError('invalid_transition', 'Chỉ đối soát bản đăng đang chưa rõ kết quả hoặc đang xử lý');
  const att = await one<{ id: string; idempotency_key: string; provider_id: string | null; request_id: string | null }>(pool, `select * from publish_attempts where publication_id = $1 order by created_at desc limit 1`, [pubId]);
  const ev = await evaluatePublication(pool, ws, pub);
  const conn = ev.info.connection;
  const caps = conn ? await one<{ capabilities: any; status: string }>(pool, `select capabilities, status from connections where id = $1`, [conn.id]) : null;
  const canPoll = !!caps && caps.status !== 'disabled' && !!caps.capabilities?.poll_publish?.supported && !!caps.capabilities?.poll_publish?.verified;
  if (!att || !conn || !canPoll) {
    throw new DomainError('capability_missing', 'Kết nối không có chức năng đối soát (poll_publish). Hãy kiểm tra trực tiếp trên nền tảng rồi xác nhận đăng tay bằng URL.');
  }
  const adapter = getAdapter(conn.provider);
  if (!adapter) throw new DomainError('capability_missing', `Không có adapter ${conn.provider}`);
  let out: any;
  try {
    const r = await adapter.invoke('poll_publish', { idempotency_key: att.idempotency_key, provider_request_id: att.provider_id ?? att.request_id }, { workspace_id: ws, connection: { id: conn.id, is_mock: conn.is_mock } });
    out = r.output;
  } catch (e) {
    throw new DomainError('provider_unavailable', `Nền tảng chưa trả lời đối soát: ${(e as Error).message}`, { retryable: true });
  }
  if (out?.status === 'published') {
    await confirmFromPlatform(pool, pub, att.id, out, 'user', actorId);
    return { result: 'published', publication_status: 'published' };
  }
  if (out?.status === 'absent' || out?.status === 'failed') {
    await tx(pool, async (c) => {
      await q(c, `update publish_attempts set response_state = 'reconciled_absent', response = $2, updated_at = now() where id = $1`, [att.id, JSON.stringify(out)]);
      await setPublicationStatus(c, pub, 'failed', { locked_by: null, locked_until: null, last_error: { code: 'absent_after_reconcile', message: 'Đối soát: nền tảng không có bài với khoá gửi này. Có thể lên lịch gửi lại có chủ đích.' } });
      await q(c, `update incidents set status = 'resolved', resolved_at = now(), updated_at = now() where entity_type = 'publication' and entity_id = $1 and status <> 'resolved'`, [pubId]);
      await audit(c, { workspace_id: ws, actor_id: actorId, action: 'publication.reconciled_absent', entity_type: 'publication', entity_id: pubId, after: out, request_id: requestId });
    });
    return { result: 'absent', publication_status: 'failed' };
  }
  await audit(pool, { workspace_id: ws, actor_id: actorId, action: 'publication.reconcile_pending', entity_type: 'publication', entity_id: pubId, after: out, request_id: requestId });
  return { result: 'still_processing', publication_status: pub.status };
}

/** Xác nhận đăng thủ công: người vận hành nhập URL đã đăng. Lưu người xác nhận và thời điểm. */
export async function confirmManualPublication(pool: Pool, ws: string, pubId: string, input: { url: string; published_at?: string | null }, actorId: string, requestId?: string | null) {
  return tx(pool, async (c) => {
    const pub = await one<PubRow>(c, `select * from publications where id = $1 and workspace_id = $2 for update`, [pubId, ws]);
    if (!pub) throw new DomainError('not_found', 'Bản đăng không tồn tại');
    if (['published', 'canceled', 'blocked'].includes(pub.status)) {
      throw new DomainError('invalid_transition', pub.status === 'blocked' ? 'Bản đăng đang bị chặn; xử lý lý do chặn trước khi xác nhận' : 'Bản đăng đã kết thúc');
    }
    if (['draft', 'scheduled'].includes(pub.status)) {
      const ev = await evaluatePublication(c, ws, pub, { mode: 'manual' });
      const hard = ev.blockers.filter((b) => !CONNECTION_BLOCKERS.has(b.code) && b.code !== 'media_missing');
      if (hard.length) throw new DomainError('business_rule', `Chưa thể xác nhận đăng: ${hard.map((b) => b.message).join('; ')}`, { details: { blockers: hard } });
    }
    const path = publicationPath(pub.status, 'published');
    if (!path) throw new DomainError('invalid_transition', 'Không thể chuyển sang đã xuất bản');
    let cur: { id: string; status: string } = pub;
    for (const s of path) {
      cur = await setPublicationStatus(c, cur, s, s === 'published'
        ? { external_url: input.url, published_at: input.published_at ? new Date(input.published_at) : new Date(), confirmed_method: 'manual', confirmed_by: actorId, locked_by: null, locked_until: null, last_error: null }
        : {});
    }
    await q(c, `update publications set revision = revision + 1 where id = $1`, [pubId]);
    await q(c, `update incidents set status = 'resolved', resolved_at = now(), updated_at = now() where entity_type = 'publication' and entity_id = $1 and status <> 'resolved'`, [pubId]);
    await emit(c, ws, 'publication.confirmed', { publication_id: pubId, method: 'manual', url: input.url });
    await audit(c, { workspace_id: ws, actor_id: actorId, action: 'publication.confirm_manual', entity_type: 'publication', entity_id: pubId, before: { status: pub.status }, after: { url: input.url, path }, request_id: requestId });
    return (await one<PubRow>(c, `select * from publications where id = $1`, [pubId]))!;
  });
}

/** Gói đăng thủ công: video, caption, thumbnail, checklist. Tải gói KHÔNG đồng nghĩa đã xuất bản. */
export async function exportPublicationPackage(pool: Pool, ws: string, pubId: string, actorId: string, requestId?: string | null) {
  const pub = await one<PubRow>(pool, `select * from publications where id = $1 and workspace_id = $2`, [pubId, ws]);
  if (!pub) throw new DomainError('not_found', 'Bản đăng không tồn tại');
  if (['published', 'canceled'].includes(pub.status)) throw new DomainError('invalid_transition', 'Bản đăng đã kết thúc, không xuất gói');
  const ev = await evaluatePublication(pool, ws, pub, { mode: 'manual' });
  const hard = ev.blockers.filter((b) => !CONNECTION_BLOCKERS.has(b.code) && b.code !== 'media_missing');
  if (hard.length) throw new DomainError('business_rule', `Chưa thể xuất gói: ${hard.map((b) => b.message).join('; ')}`, { details: { blockers: hard } });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = `ws/${ws}/exports/${pubId}/${stamp}`;
  const files: string[] = [];
  const local = pub.scheduled_at ? utcToLocal(pub.scheduled_at, ev.info.timezone).replace('T', ' ') : 'chưa đặt giờ';
  await putObject(`${dir}/caption.txt`, ev.effective_caption ?? '');
  files.push('caption.txt');
  let hasVideo = false;
  if (ev.info.media_key && objectExists(ev.info.media_key)) {
    const ext = ev.info.media_key.split('.').pop() ?? 'mp4';
    await putFile(`${dir}/video-v${ev.info.version_number}.${ext}`, storagePath(ev.info.media_key));
    files.push(`video-v${ev.info.version_number}.${ext}`);
    hasVideo = true;
  }
  if (ev.effective_thumbnail && objectExists(ev.effective_thumbnail)) {
    const ext = ev.effective_thumbnail.split('.').pop() ?? 'jpg';
    await putFile(`${dir}/thumbnail.${ext}`, storagePath(ev.effective_thumbnail));
    files.push(`thumbnail.${ext}`);
  }
  const checklist = [
    { key: 'channel', label: `Đăng đúng kênh ${ev.info.channel_name} (${ev.info.platform})` },
    { key: 'time', label: `Đăng vào ${local} (giờ kênh ${ev.info.timezone})` },
    { key: 'version', label: `Dùng đúng file video phiên bản v${ev.info.version_number}${hasVideo ? '' : ' (gói này chưa có file video, lấy từ kho trước khi đăng)'}` },
    { key: 'caption', label: 'Dán nguyên văn caption trong caption.txt' },
    { key: 'confirm', label: 'Sau khi đăng, nhập URL bài đã đăng vào hệ thống để xác nhận' },
  ];
  const md = [
    `# Gói đăng thủ công`,
    ``,
    `Video: ${ev.info.video_title}`,
    `Kênh: ${ev.info.channel_name} (${ev.info.platform})`,
    `Giờ đăng dự kiến: ${local} (${ev.info.timezone})`,
    `Phiên bản: v${ev.info.version_number}`,
    pub.is_demo ? `Ghi chú: dữ liệu Demo, không đăng thật.` : ``,
    ``,
    `## Checklist`,
    ...checklist.map((c) => `- [ ] ${c.label}`),
    ``,
    `Tải gói này chưa có nghĩa là đã xuất bản. Trạng thái chỉ chuyển "Đã xuất bản" khi xác nhận URL.`,
  ].join('\n');
  await putObject(`${dir}/checklist.md`, md);
  files.push('checklist.md');
  let key = `${dir}/checklist.md`;
  try {
    const zipKey = `ws/${ws}/exports/${pubId}/goi-dang-${stamp}.zip`;
    await execFileP('zip', ['-r', '-q', storagePath(zipKey), '.'], { cwd: storagePath(dir) });
    key = zipKey;
  } catch {
    /* không có lệnh zip: trả checklist và danh sách file */
  }
  await q(pool, `insert into export_packages (workspace_id, publication_id, storage_key, checklist, created_by) values ($1,$2,$3,$4,$5)`, [ws, pubId, key, JSON.stringify(checklist), actorId]);
  await audit(pool, { workspace_id: ws, actor_id: actorId, action: 'publication.export_package', entity_type: 'publication', entity_id: pubId, after: { storage_key: key, files }, request_id: requestId });
  return { url: signedUrl(key, ws), storage_key: key, files, checklist, publication_status: pub.status, note: 'Tải gói chưa phải đã xuất bản; xác nhận URL sau khi đăng' };
}
