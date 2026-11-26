import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { approvalsQuery, bulkDecideBody, decideBody, payloadPatchBody, type ApprovalListItem, type DecideBody } from '@tva/contracts';
import {
  assertTransition, audit, DomainError, emit, notify, one, q, submitVersionForReview, tx, updateVersionPayload, versionHash, type Db, type Pool,
} from '@tva/domain';
import { assertChannelScope, inChannelScope, requireCtx, requirePermission, scopeSql, type Ctx } from '../../context';
import { decodeCursor, encodeCursor, ok, parse } from '../../http';
import { evaluatePublication, mediaUrl, qaSummary, setPublicationStatus, type ApprovalRow, type PubRow } from './shared';

const idParam = z.object({ id: z.uuid({ message: 'Mã không hợp lệ' }) });

const BASE_FROM = `
  from approvals a
  left join publications p on a.subject_type = 'publication' and p.id = a.subject_id
  left join video_versions vv on vv.id = (case when a.subject_type = 'video_version' then a.subject_id when a.subject_type = 'publication' then p.video_version_id end)
  left join videos vid on vid.id = vv.video_id
  left join channels ch on ch.id = coalesce(p.channel_id, vid.channel_id)
  left join users ru on ru.id = a.reviewer_id
  left join users du on du.id = a.decided_by`;

type SubjectInfo = {
  channel_id: string | null;
  current_hash: string;
  version: any | null;
  video: any | null;
  publication: PubRow | null;
};

async function subjectInfo(db: Db, ws: string, a: ApprovalRow): Promise<SubjectInfo> {
  if (a.subject_type === 'video_version') {
    const v = await one<any>(db, `select * from video_versions where id = $1 and workspace_id = $2`, [a.subject_id, ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản video của yêu cầu duyệt không còn tồn tại');
    const video = await one<any>(db, `select * from videos where id = $1`, [v.video_id]);
    return { channel_id: video?.channel_id ?? null, current_hash: versionHash(v), version: v, video, publication: null };
  }
  if (a.subject_type === 'publication') {
    const p = await one<PubRow>(db, `select * from publications where id = $1 and workspace_id = $2`, [a.subject_id, ws]);
    if (!p) throw new DomainError('not_found', 'Bản đăng của yêu cầu duyệt không còn tồn tại');
    const ev = await evaluatePublication(db, ws, p);
    const v = await one<any>(db, `select * from video_versions where id = $1`, [p.video_version_id]);
    const video = await one<any>(db, `select * from videos where id = $1`, [v.video_id]);
    return { channel_id: p.channel_id, current_hash: ev.publication_hash, version: v, video, publication: p };
  }
  return { channel_id: null, current_hash: a.payload_hash, version: null, video: null, publication: null };
}

/** Quyết định một yêu cầu duyệt trên đúng subject_version + hash (đặc tả mục 12, AT09). */
export async function decideApproval(pool: Pool, ctx: Ctx, approvalId: string, body: DecideBody) {
  requirePermission(ctx, 'content.review');
  return tx(pool, async (c) => {
    const a = await one<ApprovalRow>(c, `select * from approvals where id = $1 and workspace_id = $2 for update`, [approvalId, ctx.ws]);
    if (!a) throw new DomainError('not_found', 'Yêu cầu duyệt không tồn tại trong phạm vi của bạn');
    const s = await subjectInfo(c, ctx.ws, a);
    assertChannelScope(ctx, s.channel_id);
    if (a.decision !== 'pending') throw new DomainError('invalid_transition', 'Yêu cầu duyệt này đã được quyết định hoặc đã mất hiệu lực', { details: { decision: a.decision } });
    if (body.payload_hash !== a.payload_hash) {
      throw new DomainError('revision_conflict', 'Bạn đang xem nội dung khác với bản cần duyệt. Hãy tải lại phòng duyệt.', { details: { expected: a.payload_hash } });
    }
    if (s.current_hash !== a.payload_hash) {
      throw new DomainError('revision_conflict', 'Nội dung (video, caption, thumbnail hoặc kênh) đã thay đổi sau khi gửi duyệt. Hãy tải lại.', { details: { current_hash: s.current_hash } });
    }
    assertTransition('approval', 'pending', body.decision);
    const reason = body.reason?.trim() || null;
    await q(c, `update approvals set decision = $2, reason = $3, decided_by = $4, decided_at = now(), updated_at = now() where id = $1`, [a.id, body.decision, reason, ctx.userId]);

    if (a.subject_type === 'video_version' && s.version) {
      assertTransition('video_version', s.version.status, body.decision);
      await q(c, `update video_versions set status = $2, updated_at = now() where id = $1`, [s.version.id, body.decision]);
      if (s.video?.current_version_id === s.version.id) {
        if (body.decision === 'approved') await q(c, `update videos set stage = 'done', exec_state = 'idle', updated_at = now() where id = $1`, [s.video.id]);
        else await q(c, `update videos set stage = 'editing', exec_state = 'idle', updated_at = now() where id = $1`, [s.video.id]);
      }
    }
    let publicationStatus: string | null = null;
    if (a.subject_type === 'publication' && s.publication) {
      const p = s.publication;
      if (body.decision === 'approved') {
        await q(c, `update publications set approval_id = $2, updated_at = now() where id = $1`, [p.id, a.id]);
        publicationStatus = p.status;
        if (['draft', 'blocked'].includes(p.status) && p.scheduled_at && new Date(p.scheduled_at).getTime() > Date.now()) {
          const ev = await evaluatePublication(c, ctx.ws, p);
          const hard = ev.blockers.filter((b) => !(p.mode === 'manual' && ['not_connected', 'reconnect_required', 'capability_missing'].includes(b.code)));
          if (!hard.length) {
            await setPublicationStatus(c, p, 'scheduled', { blocked_reason: null });
            publicationStatus = 'scheduled';
          }
        }
      }
    }
    await emit(c, ctx.ws, 'approval.decided', { approval_id: a.id, decision: body.decision, subject_type: a.subject_type, subject_id: a.subject_id });
    await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: `approval.${body.decision}`, entity_type: 'approval', entity_id: a.id, before: { decision: 'pending' }, after: { decision: body.decision, reason, payload_hash: a.payload_hash, subject_type: a.subject_type, subject_id: a.subject_id }, request_id: ctx.requestId });
    if (body.decision !== 'approved') {
      const owner = s.publication?.created_by ?? s.video?.created_by ?? null;
      await notify(c, {
        workspace_id: ctx.ws, user_id: owner, kind: `approval_${body.decision}`, severity: 'warning',
        title: body.decision === 'rejected' ? `Bị từ chối: ${s.video?.title ?? 'nội dung'}` : `Cần sửa: ${s.video?.title ?? 'nội dung'}`,
        body: reason ?? undefined, link: s.video ? `/production/videos/${s.video.id}` : undefined, entity_type: 'approval', entity_id: a.id,
      });
    }
    return { id: a.id, decision: body.decision, reason, decided_at: new Date().toISOString(), publication_status: publicationStatus };
  });
}

export async function approvalRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/approvals', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(approvalsQuery, req.query);
    const params: unknown[] = [ctx.ws];
    let where = ` where a.workspace_id = $1`;
    const scope = scopeSql(ctx, params, 'ch.id');
    where += scope;
    if (f.channel_id) { params.push(f.channel_id); where += ` and ch.id = $${params.length}`; }
    if (f.brand_id) { params.push(f.brand_id); where += ` and ch.brand_id = $${params.length}`; }
    const countWhere = where;
    const countParams = [...params];
    if (f.decision !== 'all') { params.push(f.decision); where += ` and a.decision = $${params.length}`; }
    if (f.gate) { params.push(f.gate); where += ` and a.gate = $${params.length}`; }
    if (f.reviewer_id) { params.push(f.reviewer_id); where += ` and a.reviewer_id = $${params.length}`; }
    if (f.overdue === '1') where += ` and a.decision = 'pending' and a.due_at < now()`;
    if (f.min_age_hours != null) { params.push(f.min_age_hours); where += ` and a.created_at <= now() - make_interval(hours => $${params.length}::int)`; }
    if (f.q) { params.push(`%${f.q}%`); where += ` and (vid.title ilike $${params.length} or vid.code ilike $${params.length})`; }
    const cur = decodeCursor<{ t: string; id: string }>(f.cursor);
    const asc = f.sort === 'oldest';
    if (cur) {
      params.push(cur.t, cur.id);
      where += ` and (a.created_at, a.id) ${asc ? '>' : '<'} ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    params.push(f.limit + 1);
    const rows = await q<any>(
      pool,
      `select a.id, a.gate, a.subject_type, a.subject_id, a.decision, a.reason, a.payload_hash, a.due_at, a.decided_at, a.created_at, a.is_demo,
              a.reviewer_id, ru.name as reviewer_name, a.decided_by, du.name as decided_by_name,
              vv.id as version_id, vv.version_number, vv.status as version_status, vv.qa_report, vv.thumbnail_key, vv.duration_ms,
              vid.id as video_id, vid.title, vid.code, vid.thumbnail_url,
              ch.id as channel_id, ch.name as channel_name, ch.platform, p.id as publication_id
       ${BASE_FROM} ${where}
       order by a.created_at ${asc ? 'asc' : 'desc'}, a.id ${asc ? 'asc' : 'desc'} limit $${params.length}`,
      params,
    );
    const has = rows.length > f.limit;
    const page = has ? rows.slice(0, f.limit) : rows;
    const last = page[page.length - 1];
    const now = Date.now();
    const data: ApprovalListItem[] = page.map((r) => ({
      id: r.id,
      gate: r.gate,
      subject_type: r.subject_type,
      subject_id: r.subject_id,
      decision: r.decision,
      reason: r.reason,
      payload_hash: r.payload_hash,
      reviewer: r.reviewer_id ? { id: r.reviewer_id, name: r.reviewer_name } : null,
      decided_by: r.decided_by ? { id: r.decided_by, name: r.decided_by_name } : null,
      due_at: r.due_at,
      decided_at: r.decided_at,
      created_at: r.created_at,
      wait_ms: (r.decided_at ? new Date(r.decided_at).getTime() : now) - new Date(r.created_at).getTime(),
      overdue: r.decision === 'pending' && !!r.due_at && new Date(r.due_at).getTime() < now,
      is_demo: r.is_demo,
      video: r.video_id ? { id: r.video_id, title: r.title, code: r.code, thumbnail_url: mediaUrl(r.thumbnail_key ?? r.thumbnail_url, ctx.ws), duration_ms: r.duration_ms } : null,
      version: r.version_id ? { id: r.version_id, version_number: r.version_number, status: r.version_status, qa: qaSummary(r.qa_report) } : null,
      channel: r.channel_id ? { id: r.channel_id, name: r.channel_name, platform: r.platform } : null,
      publication_id: r.publication_id,
    }));
    const counts = await one<any>(
      pool,
      `select count(*) filter (where a.decision = 'pending')::int as pending,
              count(*) filter (where a.decision = 'pending' and a.due_at < now())::int as overdue,
              count(*) filter (where a.decision = 'changes_requested' and vid.current_version_id = vv.id)::int as changes_requested
       ${BASE_FROM} ${countWhere}`,
      countParams,
    );
    return ok(req, reply, data, {
      next_cursor: has && last ? encodeCursor({ t: new Date(last.created_at).toISOString(), id: last.id }) : null,
      counts,
    });
  });

  app.get('/approvals/reviewers', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const rows = await q(pool, `select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 and m.role in ('owner','manager','reviewer') and u.disabled_at is null order by u.name`, [ctx.ws]);
    return ok(req, reply, rows);
  });

  app.get('/approvals/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const a = await one<ApprovalRow & { reviewer_name: string | null; decided_by_name: string | null }>(
      pool,
      `select a.*, ru.name as reviewer_name, du.name as decided_by_name from approvals a left join users ru on ru.id = a.reviewer_id left join users du on du.id = a.decided_by where a.id = $1 and a.workspace_id = $2`,
      [id, ctx.ws],
    );
    if (!a) throw new DomainError('not_found', 'Yêu cầu duyệt không tồn tại trong phạm vi của bạn');
    const s = await subjectInfo(pool, ctx.ws, a);
    assertChannelScope(ctx, s.channel_id);
    const v = s.version;
    const video = s.video;
    const channelId = s.channel_id;
    const channel = channelId
      ? await one<any>(pool, `select ch.id, ch.name, ch.platform, ch.handle, ch.timezone, ch.status, b.name as brand_name, b.topics from channels ch left join brands b on b.id = ch.brand_id where ch.id = $1`, [channelId])
      : null;
    const versions = video
      ? await q<any>(pool, `select id, version_number, label, status, created_at, checksum from video_versions where video_id = $1 order by version_number desc`, [video.id])
      : [];
    const history = video
      ? await q<any>(
          pool,
          `select a.id, a.gate, a.subject_type, a.decision, a.reason, a.created_at, a.decided_at, a.invalidated_reason, du.name as decided_by_name, vv.version_number
             from approvals a
             left join publications p on a.subject_type = 'publication' and p.id = a.subject_id
             join video_versions vv on vv.id = (case when a.subject_type = 'video_version' then a.subject_id else p.video_version_id end)
             left join users du on du.id = a.decided_by
            where a.workspace_id = $1 and vv.video_id = $2 order by a.created_at desc limit 50`,
          [ctx.ws, video.id],
        )
      : [];
    const pub = s.publication
      ?? (v ? await one<any>(pool, `select * from publications where video_version_id = $1 and status in ('draft','scheduled','blocked') order by scheduled_at nulls last limit 1`, [v.id]) : null);
    const pending = await one<{ id: string }>(
      pool,
      `select a.id ${BASE_FROM} where a.workspace_id = $1 and a.decision = 'pending' and a.id <> $2${scopeSql(ctx, [ctx.ws, id], 'ch.id')} order by a.created_at asc limit 1`,
      ctx.channelScope == null ? [ctx.ws, id] : [ctx.ws, id, ctx.channelScope],
    );
    const counts = await one<any>(
      pool,
      `select (select count(*) from approvals where workspace_id = $1 and decision = 'pending' and gate = 'video')::int as pending_video,
              (select count(*) from publications where workspace_id = $1 and status = 'scheduled')::int as scheduled,
              (select count(*) from approvals where workspace_id = $1 and decision = 'approved')::int as approved`,
      [ctx.ws],
    );
    const mediaKey = v?.media_key ?? null;
    const media = mediaUrl(mediaKey, ctx.ws);
    const canReview = ['owner', 'manager', 'reviewer'].includes(ctx.role);
    const hashMatches = s.current_hash === a.payload_hash;
    let denyReason: string | null = null;
    if (!canReview) denyReason = 'Vai trò của bạn không có quyền duyệt nội dung';
    else if (a.decision !== 'pending') denyReason = 'Yêu cầu này đã được quyết định hoặc mất hiệu lực';
    else if (!hashMatches) denyReason = 'Nội dung đã thay đổi sau khi gửi duyệt; cần gửi duyệt lại';
    else if (!inChannelScope(ctx, channelId)) denyReason = 'Kênh nằm ngoài phạm vi';
    return ok(req, reply, {
      approval: {
        id: a.id, gate: a.gate, subject_type: a.subject_type, subject_id: a.subject_id, subject_version: a.subject_version, decision: a.decision, reason: a.reason,
        payload_hash: a.payload_hash, due_at: a.due_at, created_at: a.created_at, decided_at: a.decided_at, is_demo: a.is_demo,
        reviewer: a.reviewer_id ? { id: a.reviewer_id, name: a.reviewer_name } : null,
        decided_by: a.decided_by ? { id: a.decided_by, name: a.decided_by_name } : null,
      },
      current_payload_hash: s.current_hash,
      hash_matches: hashMatches,
      can_decide: !denyReason,
      deny_reason: denyReason,
      version: v
        ? {
            id: v.id, version_number: v.version_number, label: v.label, status: v.status, caption: v.caption, duration_ms: v.duration_ms, width: v.width, height: v.height,
            media_url: media, media_reason: media ? null : mediaKey ? 'File video không còn trên kho lưu trữ' : v.is_demo ? 'Dữ liệu Demo: chưa có file video' : 'Phiên bản chưa có file video',
            thumbnail_url: mediaUrl(v.thumbnail_key, ctx.ws), qa_report: v.qa_report, qa: qaSummary(v.qa_report), is_current: video?.current_version_id === v.id, created_at: v.created_at,
          }
        : null,
      video: video ? { id: video.id, title: video.title, code: video.code, goal: video.goal, brief: video.brief, thumbnail_url: mediaUrl(video.thumbnail_url, ctx.ws), is_demo: video.is_demo } : null,
      channel,
      publication: pub ? { id: pub.id, status: pub.status, mode: pub.mode, scheduled_at: pub.scheduled_at, caption: pub.caption, channel_id: pub.channel_id } : null,
      versions: versions.map((x) => ({ ...x, is_current: video?.current_version_id === x.id })),
      history,
      next_pending_id: pending?.id ?? null,
      counts,
    });
  });

  app.post('/approvals/:id/decide', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const body = parse(decideBody, req.body);
    return ok(req, reply, await decideApproval(pool, ctx, id, body));
  });

  app.post('/approvals/bulk-decide', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'content.review');
    const body = parse(bulkDecideBody, req.body);
    const succeeded: string[] = [];
    const failed: { id: string; code: string; message: string }[] = [];
    for (const it of body.items) {
      try {
        await decideApproval(pool, ctx, it.approval_id, { decision: body.decision, reason: body.reason, payload_hash: it.payload_hash });
        succeeded.push(it.approval_id);
      } catch (e) {
        const de = e instanceof DomainError ? e : null;
        failed.push({ id: it.approval_id, code: de?.code ?? 'internal', message: de?.message ?? 'Lỗi không rõ' });
      }
    }
    return ok(req, reply, { succeeded, failed, success_count: succeeded.length, failure_count: failed.length });
  });

  app.patch('/approvals/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'content.review');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ reviewer_id: z.uuid().nullable().optional(), due_at: z.iso.datetime({ offset: true }).nullable().optional() }), req.body);
    const a = await one<ApprovalRow>(pool, `select * from approvals where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!a) throw new DomainError('not_found', 'Yêu cầu duyệt không tồn tại');
    const s = await subjectInfo(pool, ctx.ws, a);
    assertChannelScope(ctx, s.channel_id);
    if (a.decision !== 'pending') throw new DomainError('invalid_transition', 'Chỉ giao lại yêu cầu đang chờ duyệt');
    if (b.reviewer_id) {
      const m = await one(pool, `select 1 from memberships where workspace_id = $1 and user_id = $2 and role in ('owner','manager','reviewer')`, [ctx.ws, b.reviewer_id]);
      if (!m) throw new DomainError('validation_failed', 'Người được giao không có quyền duyệt', { fieldErrors: { reviewer_id: 'Không có quyền duyệt' } });
    }
    await q(pool, `update approvals set reviewer_id = coalesce($3, reviewer_id), due_at = coalesce($4, due_at), updated_at = now() where id = $1 and workspace_id = $2`, [id, ctx.ws, b.reviewer_id ?? null, b.due_at ?? null]);
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'approval.assign', entity_type: 'approval', entity_id: id, before: { reviewer_id: a.reviewer_id, due_at: a.due_at }, after: b, request_id: req.id });
    if (b.reviewer_id) await notify(pool, { workspace_id: ctx.ws, user_id: b.reviewer_id, kind: 'review_requested', title: 'Có nội dung chờ bạn duyệt', link: `/approvals/${id}`, entity_type: 'approval', entity_id: id });
    return ok(req, reply, { id });
  });

  /** Sửa caption, thumbnail của phiên bản: vô hiệu phê duyệt cũ (AT04). */
  app.patch('/video-versions/:id/payload', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const body = parse(payloadPatchBody, req.body);
    const v = await one<any>(pool, `select vv.id, vid.channel_id from video_versions vv join videos vid on vid.id = vv.video_id where vv.id = $1 and vv.workspace_id = $2`, [id, ctx.ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản video không tồn tại');
    assertChannelScope(ctx, v.channel_id);
    const r = await updateVersionPayload(pool, ctx.ws, id, body, ctx.userId, req.id);
    // bản đang chờ duyệt bị vô hiệu yêu cầu cũ: mở yêu cầu mới trên nội dung mới
    let pendingId = (await one<{ id: string }>(pool, `select id from approvals where workspace_id = $1 and subject_type = 'video_version' and subject_id = $2 and decision = 'pending' order by created_at desc limit 1`, [ctx.ws, id]))?.id ?? null;
    const cur = await one<{ status: string }>(pool, `select status from video_versions where id = $1`, [id]);
    if (r.changed && !pendingId && cur?.status === 'review_required') {
      pendingId = (await submitVersionForReview(pool, ctx.ws, id, { actor_id: ctx.userId, request_id: req.id })).id;
    }
    const affected = await one<{ n: number }>(pool, `select count(*)::int n from publications where video_version_id = $1 and status in ('scheduled','draft') and caption is null`, [id]);
    return ok(req, reply, { ...r, pending_approval_id: pendingId, affected_publications: affected!.n });
  });
}
