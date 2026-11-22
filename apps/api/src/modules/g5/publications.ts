import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { confirmManualBody, createPublicationBody, patchPublicationBody, publicationsQuery, PUBLISH_MIN_GAP_MINUTES, type PublicationItem } from '@tva/contracts';
import {
  audit, DomainError, emit, hasCapability, invalidateApprovals, isValidTimeZone, localToUtc, mockAllowed, one, q, rescheduleKeepsApproval, tx, utcToLocal, type Db, type Pool,
} from '@tva/domain';
import { assertChannelScope, requireCtx, requirePermission, scopeSql, type Ctx } from '../../context';
import { decodeCursor, encodeCursor, ok, parse } from '../../http';
import { assertRevision, idempotencyKey, withIdempotency } from '../../idempotency';
import {
  CONNECTION_BLOCKERS, confirmManualPublication, evaluatePublication, exportPublicationPackage, mediaUrl, publicationPath, reconcilePublication, setPublicationStatus, type Evaluation, type PubRow,
} from './shared';

const idParam = z.object({ id: z.uuid({ message: 'Mã không hợp lệ' }) });

/** Lỗi chặn khi tạo hoặc đổi bản đăng (cần duyệt bản đăng thì không tính là lỗi chặn). */
function hardBlockers(ev: Evaluation, mode: 'direct' | 'manual') {
  return ev.blockers.filter((b) => {
    if (['publication_approval_required', 'approval_pending', 'media_missing'].includes(b.code)) return false;
    if (mode === 'manual' && CONNECTION_BLOCKERS.has(b.code)) return false;
    if (ev.path === 'publication' && b.code === 'approval_invalid') return false; // sẽ tạo yêu cầu duyệt bản đăng mới
    return true;
  });
}

async function assertSpacing(db: Db, ws: string, channelId: string, at: Date, exceptId: string | null) {
  const near = await one<{ id: string; scheduled_at: Date }>(
    db,
    `select id, scheduled_at from publications where workspace_id = $1 and channel_id = $2 and ($4::uuid is null or id <> $4)
       and status in ('scheduled','submitting','processing','published')
       and abs(extract(epoch from (coalesce(scheduled_at, published_at) - $3::timestamptz))) < $5 * 60 limit 1`,
    [ws, channelId, at, exceptId, PUBLISH_MIN_GAP_MINUTES],
  );
  if (near) {
    throw new DomainError('business_rule', `Kênh đã có bài đăng cách dưới ${PUBLISH_MIN_GAP_MINUTES} phút`, {
      fieldErrors: { scheduled_local: `Cách bài khác ít nhất ${PUBLISH_MIN_GAP_MINUTES} phút` },
      details: { conflict_publication_id: near.id },
    });
  }
}

async function assertNoDuplicate(db: Db, ws: string, versionId: string, channelId: string, exceptId: string | null) {
  const dup = await one<{ id: string }>(
    db,
    `select id from publications where workspace_id = $1 and video_version_id = $2 and channel_id = $3 and ($4::uuid is null or id <> $4) and status not in ('canceled','failed') limit 1`,
    [ws, versionId, channelId, exceptId],
  );
  if (dup) throw new DomainError('conflict', 'Phiên bản này đã có bản đăng còn hiệu lực trên kênh này', { details: { publication_id: dup.id } });
}

async function createPubApproval(db: Db, ws: string, pubId: string, hash: string, isDemo: boolean) {
  const prev = await one<{ n: number }>(db, `select count(*)::int n from approvals where subject_type = 'publication' and subject_id = $1`, [pubId]);
  return one<{ id: string }>(
    db,
    `insert into approvals (workspace_id, subject_type, subject_id, subject_version, payload_hash, gate, due_at, is_demo)
     values ($1,'publication',$2,$3,$4,'publication', now() + interval '24 hours', $5) returning id`,
    [ws, pubId, prev!.n + 1, hash, isDemo],
  );
}

function toUtc(body: { scheduled_at?: string | null; scheduled_local?: string | null }, tz: string): Date | null | undefined {
  if (body.scheduled_at) return new Date(body.scheduled_at);
  if (body.scheduled_local) return localToUtc(body.scheduled_local, tz);
  if (body.scheduled_at === null || body.scheduled_local === null) return null;
  return undefined;
}

async function walkTo(db: Db, pub: { id: string; status: string }, to: string, finalSets: Record<string, unknown> = {}) {
  const path = publicationPath(pub.status, to);
  if (!path) throw new DomainError('invalid_transition', `Không thể chuyển bản đăng từ ${pub.status} sang ${to}`);
  let cur = pub;
  for (const s of path) cur = await setPublicationStatus(db, cur, s, s === to ? finalSets : {});
  return cur;
}

const PUB_SELECT = `
  select p.*, ch.name as ch_name, ch.platform, ch.timezone, vid.id as video_id, vid.title, vid.code, vid.thumbnail_url as video_thumb,
         vid.current_version_id, vv.version_number, vv.status as v_status, vv.caption as v_caption, vv.thumbnail_key as v_thumb
    from publications p
    join channels ch on ch.id = p.channel_id
    join video_versions vv on vv.id = p.video_version_id
    join videos vid on vid.id = vv.video_id`;

async function toItems(db: Db, ctx: Ctx, rows: any[], displayTz: string): Promise<PublicationItem[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const pubApprovals = await q<{ subject_id: string; id: string; decision: string }>(
    db,
    `select distinct on (subject_id) subject_id, id, decision from approvals where workspace_id = $1 and subject_type = 'publication' and subject_id = any($2) and decision <> 'invalidated' order by subject_id, created_at desc`,
    [ctx.ws, ids],
  );
  const byPub = new Map(pubApprovals.map((a) => [a.subject_id, a]));
  const out: PublicationItem[] = [];
  for (const r of rows) {
    let blockers: { code: string; message: string }[] = [];
    let approval: PublicationItem['approval'] = { id: r.approval_id, decision: null, gate: null, effective: false, pending_id: null };
    if (['draft', 'scheduled', 'blocked', 'failed'].includes(r.status)) {
      const ev = await evaluatePublication(db, ctx.ws, r).catch(() => null);
      if (ev) {
        blockers = r.mode === 'manual' ? ev.blockers.filter((b) => !CONNECTION_BLOCKERS.has(b.code)) : ev.blockers;
        approval = {
          id: ev.approval?.id ?? null,
          decision: ev.approval?.decision ?? null,
          gate: ev.approval?.gate ?? null,
          effective: !!ev.approval && ev.approval.decision === 'approved' && ev.approval.payload_hash === ev.hash,
          pending_id: ev.approval?.decision === 'pending' ? ev.approval.id : null,
        };
      }
    } else {
      const pa = byPub.get(r.id);
      const a = r.approval_id ? await one<{ id: string; decision: string; gate: string }>(db, `select id, decision, gate from approvals where id = $1`, [r.approval_id]) : null;
      approval = { id: a?.id ?? pa?.id ?? null, decision: a?.decision ?? pa?.decision ?? null, gate: a?.gate ?? null, effective: a?.decision === 'approved', pending_id: pa?.decision === 'pending' ? pa.id : null };
    }
    out.push({
      id: r.id,
      status: r.status,
      mode: r.mode,
      revision: r.revision,
      scheduled_at: r.scheduled_at,
      scheduled_local: r.scheduled_at ? utcToLocal(r.scheduled_at, r.timezone) : null,
      display_local: r.scheduled_at ? utcToLocal(r.scheduled_at, displayTz) : null,
      channel: { id: r.channel_id, name: r.ch_name, platform: r.platform, timezone: r.timezone },
      video: { id: r.video_id, title: r.title, code: r.code, thumbnail_url: mediaUrl(r.thumbnail_key ?? r.v_thumb ?? r.video_thumb, ctx.ws) },
      version: { id: r.video_version_id, version_number: r.version_number, status: r.v_status, is_current: r.current_version_id === r.video_version_id },
      caption: r.caption,
      effective_caption: r.caption ?? r.v_caption ?? null,
      approval,
      external_url: r.external_url,
      external_post_id: r.external_post_id,
      published_at: r.published_at,
      confirmed_method: r.confirmed_method,
      blocked_reason: r.blocked_reason,
      last_error: r.last_error,
      is_demo: r.is_demo,
      blockers,
    });
  }
  return out;
}

async function loadPub(db: Db, ctx: Ctx, id: string, lock = false): Promise<PubRow> {
  const p = await one<PubRow>(db, `select * from publications where id = $1 and workspace_id = $2${lock ? ' for update' : ''}`, [id, ctx.ws]);
  if (!p) throw new DomainError('not_found', 'Bản đăng không tồn tại trong phạm vi của bạn');
  assertChannelScope(ctx, p.channel_id);
  return p;
}

async function channelTz(db: Db, ws: string, channelId: string) {
  const ch = await one<{ timezone: string; status: string; name: string }>(db, `select timezone, status, name from channels where id = $1 and workspace_id = $2`, [channelId, ws]);
  if (!ch) throw new DomainError('not_found', 'Kênh không tồn tại trong phạm vi của bạn');
  if (ch.status === 'archived') throw new DomainError('business_rule', 'Kênh đã lưu trữ, không lên lịch mới');
  return ch;
}

export async function publicationRoutes(app: FastifyInstance, pool: Pool) {
  /** Kênh có thể đăng và khả năng đăng trực tiếp của từng kênh. */
  app.get('/publications/channels', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const params: unknown[] = [ctx.ws];
    const rows = await q<any>(
      pool,
      `select ch.id, ch.name, ch.platform, ch.timezone, ch.status, ch.brand_id, b.name as brand_name, c.id as conn_id, c.provider, c.status as conn_status, c.capabilities, c.is_mock,
              coalesce(pp.reschedule_window_minutes, 60) as reschedule_window_minutes, coalesce(pp.enabled, false) as autopublish_enabled, w.is_demo
         from channels ch join workspaces w on w.id = ch.workspace_id left join brands b on b.id = ch.brand_id
         left join connections c on c.id = ch.connection_id left join publish_policies pp on pp.channel_id = ch.id
        where ch.workspace_id = $1 and ch.status <> 'archived'${scopeSql(ctx, params, 'ch.id', false)} order by ch.name`,
      params,
    );
    return ok(req, reply, rows.map((r) => {
      const conn = r.conn_id && !(r.is_mock && !mockAllowed(r.is_demo)) ? { status: r.conn_status, capabilities: r.capabilities ?? {} } : null;
      const can = !!conn && hasCapability(conn, 'publish');
      return {
        id: r.id, name: r.name, platform: r.platform, timezone: r.timezone, status: r.status, brand_id: r.brand_id, brand_name: r.brand_name,
        connection: r.conn_id ? { id: r.conn_id, provider: r.provider, status: r.conn_status, is_mock: r.is_mock } : null,
        can_direct: can,
        direct_reason: can ? null : !r.conn_id ? 'Kênh chưa có kết nối đăng trực tiếp' : r.conn_status === 'reconnect_required' ? 'Kết nối hết hạn hoặc mất quyền, cần kết nối lại' : 'Kết nối chưa có quyền đăng đã xác minh',
        reschedule_window_minutes: r.reschedule_window_minutes,
        autopublish_enabled: r.autopublish_enabled,
      };
    }));
  });

  /** Phiên bản đã duyệt, là bản hiện hành, có thể lên lịch. */
  app.get('/publications/eligible-versions', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(z.object({ channel_id: z.uuid().optional(), q: z.string().trim().max(200).optional() }), req.query);
    const params: unknown[] = [ctx.ws];
    let where = '';
    if (f.channel_id) { params.push(f.channel_id); where += ` and vid.channel_id = $${params.length}`; }
    if (f.q) { params.push(`%${f.q}%`); where += ` and (vid.title ilike $${params.length} or vid.code ilike $${params.length})`; }
    const rows = await q<any>(
      pool,
      `select vv.id as version_id, vv.version_number, vv.caption, vv.thumbnail_key, vid.id as video_id, vid.title, vid.code, vid.channel_id, ch.name as channel_name, ch.platform, ch.timezone,
              (select count(*) from publications p where p.video_version_id = vv.id and p.status not in ('canceled','failed'))::int as active_publications
         from video_versions vv join videos vid on vid.id = vv.video_id and vid.current_version_id = vv.id
         left join channels ch on ch.id = vid.channel_id
        where vv.workspace_id = $1 and vv.status = 'approved' and vid.archived_at is null${where}${scopeSql(ctx, params, 'vid.channel_id')}
        order by vv.updated_at desc limit 100`,
      params,
    );
    return ok(req, reply, rows.map((r) => ({ ...r, thumbnail_url: mediaUrl(r.thumbnail_key, ctx.ws) })));
  });

  app.get('/publications', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(publicationsQuery, req.query);
    const tz = f.tz && isValidTimeZone(f.tz) ? f.tz : 'Asia/Ho_Chi_Minh';
    const params: unknown[] = [ctx.ws];
    let where = ` where p.workspace_id = $1`;
    where += scopeSql(ctx, params, 'p.channel_id', false);
    if (f.channel_id) { params.push(f.channel_id); where += ` and p.channel_id = $${params.length}`; }
    if (f.brand_id) { params.push(f.brand_id); where += ` and ch.brand_id = $${params.length}`; }
    if (f.video_id) { params.push(f.video_id); where += ` and vid.id = $${params.length}`; }
    if (f.video_version_id) { params.push(f.video_version_id); where += ` and p.video_version_id = $${params.length}`; }
    if (f.status) { params.push(f.status.split(',').map((s) => s.trim()).filter(Boolean)); where += ` and p.status = any($${params.length})`; }
    if (f.from) { params.push(f.from); where += ` and coalesce(p.scheduled_at, p.published_at, p.created_at) >= $${params.length}`; }
    if (f.to) { params.push(f.to); where += ` and coalesce(p.scheduled_at, p.published_at, p.created_at) < $${params.length}`; }
    const cur = decodeCursor<{ t: string; id: string }>(f.cursor);
    if (cur) {
      params.push(cur.t, cur.id);
      where += ` and (coalesce(p.scheduled_at, p.published_at, p.created_at), p.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    params.push(f.limit + 1);
    const rows = await q<any>(pool, `${PUB_SELECT} ${where} order by coalesce(p.scheduled_at, p.published_at, p.created_at) asc, p.id asc limit $${params.length}`, params);
    const has = rows.length > f.limit;
    const page = has ? rows.slice(0, f.limit) : rows;
    const last = page[page.length - 1];
    const items = await toItems(pool, ctx, page, tz);
    // cảnh báo kết nối: kênh có bản đăng sắp tới nhưng kết nối không sẵn sàng
    const aparams: unknown[] = [ctx.ws];
    const alerts = await q<any>(
      pool,
      `select distinct ch.id as channel_id, ch.name as channel_name, ch.status as channel_status, c.status as connection_status
         from publications p join channels ch on ch.id = p.channel_id left join connections c on c.id = ch.connection_id
        where p.workspace_id = $1 and p.mode = 'direct' and p.status in ('scheduled','blocked') and (ch.status <> 'active' or c.id is null or c.status <> 'connected')${scopeSql(ctx, aparams, 'p.channel_id', false)}`,
      aparams,
    );
    return ok(req, reply, items, {
      next_cursor: has && last ? encodeCursor({ t: new Date(last.scheduled_at ?? last.published_at ?? last.created_at).toISOString(), id: last.id }) : null,
      display_timezone: tz,
      alerts: alerts.map((a) => ({
        ...a,
        message: a.channel_status !== 'active' ? `Kênh "${a.channel_name}" đang mất kết nối; bản đăng trực tiếp sẽ bị chặn` : a.connection_status === 'reconnect_required' ? `Kết nối kênh "${a.channel_name}" đã hết hạn; hãy kết nối lại để bản đăng không bị chặn` : `Kênh "${a.channel_name}" chưa có kết nối đăng trực tiếp`,
      })),
    });
  });

  app.get('/publications/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    await loadPub(pool, ctx, id);
    const tz = (req.query as any)?.tz && isValidTimeZone((req.query as any).tz) ? (req.query as any).tz : 'Asia/Ho_Chi_Minh';
    const row = await one<any>(pool, `${PUB_SELECT} where p.id = $1`, [id]);
    const [item] = await toItems(pool, ctx, [row], tz);
    const attempts = await q(pool, `select id, idempotency_key, provider, provider_id, request_id, response_state, response, created_at, updated_at from publish_attempts where publication_id = $1 order by created_at desc`, [id]);
    const packages = await q<any>(pool, `select id, storage_key, checklist, created_at, downloaded_at from export_packages where publication_id = $1 order by created_at desc limit 10`, [id]);
    const history = await q(pool, `select e.id, e.action, e.after, e.created_at, e.actor_type, u.name as actor_name from audit_events e left join users u on u.id = e.actor_id where e.workspace_id = $1 and e.entity_type = 'publication' and e.entity_id = $2 order by e.created_at desc limit 30`, [ctx.ws, id]);
    const vv = await one<any>(pool, `select media_key from video_versions where id = $1`, [row.video_version_id]);
    return ok(req, reply, {
      ...item,
      media_url: mediaUrl(vv?.media_key, ctx.ws),
      attempts,
      packages: packages.map((p) => ({ ...p, url: mediaUrl(p.storage_key, ctx.ws) })),
      history,
    });
  });

  app.post('/publications', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'publications.schedule');
    const body = parse(createPublicationBody, req.body);
    assertChannelScope(ctx, body.channel_id);
    const key = idempotencyKey(req, false);
    const run = async (c: Db) => {
      const ch = await channelTz(c, ctx.ws, body.channel_id);
      const at = toUtc(body, ch.timezone) ?? null;
      if (at && at.getTime() < Date.now() + 60_000) throw new DomainError('validation_failed', 'Giờ đăng phải ở tương lai', { fieldErrors: { scheduled_local: 'Giờ đăng phải ở tương lai' } });
      const draft = { id: null, video_version_id: body.video_version_id, channel_id: body.channel_id, caption: body.caption ?? null, thumbnail_key: body.thumbnail_key ?? null, mode: body.mode };
      const ev = await evaluatePublication(c, ctx.ws, draft);
      if (body.mode === 'direct' && !ev.can_direct) {
        throw new DomainError('capability_missing', `Không thể hẹn đăng trực tiếp: ${ev.direct_reason}`, { fieldErrors: { mode: ev.direct_reason ?? 'Không hỗ trợ đăng trực tiếp' } });
      }
      const hard = hardBlockers(ev, body.mode);
      if (hard.length) throw new DomainError('business_rule', hard.map((b) => b.message).join('; '), { details: { blockers: hard } });
      await assertNoDuplicate(c, ctx.ws, body.video_version_id, body.channel_id, null);
      if (at) await assertSpacing(c, ctx.ws, body.channel_id, at, null);
      const isDemo = (await one<{ is_demo: boolean }>(c, `select is_demo from workspaces where id = $1`, [ctx.ws]))!.is_demo;
      const p = await one<PubRow>(
        c,
        `insert into publications (workspace_id, video_version_id, channel_id, caption, thumbnail_key, scheduled_at, status, mode, created_by, is_demo)
         values ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9) returning *`,
        [ctx.ws, body.video_version_id, body.channel_id, body.caption ?? null, body.thumbnail_key ?? null, at, body.mode, ctx.userId, isDemo],
      );
      let needsApproval = false;
      let status = 'draft';
      if (ev.path === 'publication_required') {
        await createPubApproval(c, ctx.ws, p!.id, ev.publication_hash, isDemo);
        needsApproval = true;
      } else {
        await q(c, `update publications set approval_id = $2 where id = $1`, [p!.id, ev.approval?.id ?? null]);
        if (at) {
          await setPublicationStatus(c, p!, 'scheduled');
          status = 'scheduled';
        }
      }
      await emit(c, ctx.ws, 'publication.created', { publication_id: p!.id, needs_approval: needsApproval });
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'publication.create', entity_type: 'publication', entity_id: p!.id, after: { ...body, scheduled_at: at, status, needs_approval: needsApproval }, request_id: req.id });
      return { id: p!.id, status, needs_approval: needsApproval, scheduled_at: at, scheduled_local: at ? utcToLocal(at, ch.timezone) : null };
    };
    const result = key ? (await withIdempotency(pool, ctx.ws, 'publication.create', key, run)).result : await tx(pool, run);
    return ok(req, reply, result, {}, 201);
  });

  app.patch('/publications/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'publications.schedule');
    const { id } = parse(idParam, req.params);
    const body = parse(patchPublicationBody, req.body);
    const result = await tx(pool, async (c) => {
      const p = await loadPub(c, ctx, id, true);
      assertRevision(p as any, body.expected_revision);
      if (!['draft', 'scheduled', 'blocked', 'failed'].includes(p.status)) throw new DomainError('invalid_transition', 'Bản đăng đang gửi hoặc đã kết thúc, không sửa được');
      const channelId = body.channel_id ?? p.channel_id;
      if (body.channel_id) assertChannelScope(ctx, body.channel_id);
      const ch = await channelTz(c, ctx.ws, channelId);
      const newAt = toUtc(body, ch.timezone);
      const at = newAt === undefined ? (p.scheduled_at ? new Date(p.scheduled_at) : null) : newAt;
      if (newAt && newAt.getTime() < Date.now() + 60_000) throw new DomainError('validation_failed', 'Giờ đăng phải ở tương lai', { fieldErrors: { scheduled_local: 'Giờ đăng phải ở tương lai' } });
      const caption = body.caption !== undefined ? body.caption : p.caption;
      const thumb = body.thumbnail_key !== undefined ? body.thumbnail_key : p.thumbnail_key;
      const mode = body.mode ?? p.mode;
      const payloadChanged = caption !== p.caption || thumb !== p.thumbnail_key || channelId !== p.channel_id;
      const timeChanged = (at?.getTime() ?? null) !== (p.scheduled_at ? new Date(p.scheduled_at).getTime() : null);
      if (channelId !== p.channel_id) await assertNoDuplicate(c, ctx.ws, p.video_version_id, channelId, p.id);
      if (at && (timeChanged || channelId !== p.channel_id)) await assertSpacing(c, ctx.ws, channelId, at, p.id);

      let keptApproval: boolean | null = null;
      let reapproval = false;
      if (payloadChanged) {
        await invalidateApprovals(c, ctx.ws, 'publication', p.id, 'Caption, thumbnail hoặc kênh đích của bản đăng đã thay đổi', ctx.userId);
      } else if (timeChanged && p.scheduled_at && at) {
        const pol = await one<{ reschedule_window_minutes: number }>(c, `select reschedule_window_minutes from publish_policies where channel_id = $1`, [channelId]);
        keptApproval = rescheduleKeepsApproval(new Date(p.scheduled_at), at, pol?.reschedule_window_minutes ?? 60);
        if (!keptApproval) {
          await invalidateApprovals(c, ctx.ws, 'publication', p.id, 'Đổi lịch ngoài khung cho phép, cần duyệt lại', ctx.userId);
          reapproval = true;
        }
      }
      await q(c, `update publications set caption = $2, thumbnail_key = $3, channel_id = $4, scheduled_at = $5, mode = $6, revision = revision + 1, blocked_reason = null, updated_at = now() where id = $1`, [p.id, caption, thumb, channelId, at, mode]);
      const updated = (await one<PubRow>(c, `select * from publications where id = $1`, [p.id]))!;
      let ev = await evaluatePublication(c, ctx.ws, updated);
      if (mode === 'direct' && !ev.can_direct) throw new DomainError('capability_missing', `Không thể đăng trực tiếp: ${ev.direct_reason}`, { fieldErrors: { mode: ev.direct_reason ?? '' } });
      const isDemo = updated.is_demo;
      if (reapproval || ev.path === 'publication_required') {
        await createPubApproval(c, ctx.ws, p.id, ev.publication_hash, isDemo);
        ev = await evaluatePublication(c, ctx.ws, updated);
      }
      // trạng thái mới: chờ duyệt → nháp; đủ điều kiện và có giờ → đã lên lịch
      let target = updated.status;
      const pendingApproval = ev.approval?.decision === 'pending';
      const hard = hardBlockers(ev, mode);
      if (pendingApproval || !at) target = 'draft';
      else if (!hard.length && !ev.blockers.some((b) => b.code === 'approval_pending' || b.code === 'publication_approval_required')) target = 'scheduled';
      else if (updated.status === 'scheduled') target = 'scheduled';
      if (target !== updated.status) await walkTo(c, updated, target);
      await audit(c, {
        workspace_id: ctx.ws, actor_id: ctx.userId, action: timeChanged && !payloadChanged ? 'publication.reschedule' : 'publication.update', entity_type: 'publication', entity_id: p.id,
        before: { scheduled_at: p.scheduled_at, caption: p.caption, channel_id: p.channel_id, status: p.status, mode: p.mode },
        after: { scheduled_at: at, caption, channel_id: channelId, status: target, mode, kept_approval: keptApproval, needs_approval: pendingApproval },
        request_id: req.id,
      });
      return { id: p.id, status: target, kept_approval: keptApproval, needs_approval: pendingApproval, scheduled_at: at, scheduled_local: at ? utcToLocal(at, ch.timezone) : null, blockers: hard };
    });
    return ok(req, reply, result);
  });

  app.post('/publications/:id/cancel', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'publications.schedule');
    const { id } = parse(idParam, req.params);
    const r = await tx(pool, async (c) => {
      const p = await loadPub(c, ctx, id, true);
      if (!['draft', 'scheduled', 'blocked', 'failed'].includes(p.status)) throw new DomainError('invalid_transition', 'Chỉ huỷ được bản đăng chưa gửi; bản đã gửi phải đối soát');
      await walkTo(c, p, 'canceled', { locked_by: null, locked_until: null });
      await invalidateApprovals(c, ctx.ws, 'publication', p.id, 'Bản đăng đã huỷ', ctx.userId);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'publication.cancel', entity_type: 'publication', entity_id: p.id, before: { status: p.status }, request_id: req.id });
      return { id: p.id, status: 'canceled' };
    });
    return ok(req, reply, r);
  });

  app.post('/publications/:id/reconcile', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'publications.schedule');
    const { id } = parse(idParam, req.params);
    await loadPub(pool, ctx, id);
    return ok(req, reply, await reconcilePublication(pool, ctx.ws, id, ctx.userId, req.id));
  });

  app.post('/publications/:id/export', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'publications.schedule');
    const { id } = parse(idParam, req.params);
    await loadPub(pool, ctx, id);
    return ok(req, reply, await exportPublicationPackage(pool, ctx.ws, id, ctx.userId, req.id));
  });

  app.post('/publications/:id/confirm-manual', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'publications.schedule');
    const { id } = parse(idParam, req.params);
    const body = parse(confirmManualBody, req.body);
    await loadPub(pool, ctx, id);
    const p = await confirmManualPublication(pool, ctx.ws, id, body, ctx.userId, req.id);
    return ok(req, reply, { id: p.id, status: p.status, external_url: p.external_url, published_at: p.published_at, confirmed_method: p.confirmed_method });
  });
}
