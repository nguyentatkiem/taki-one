import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assignmentBody, channelBody, channelListQuery, channelPatch, contentPlanSchema } from '@tva/contracts';
import { audit, capabilityVerified, DomainError, emit, isValidTimeZone, one, q, tx, type Db, type Pool } from '@tva/domain';
import { requireCtx, requirePermission, type Ctx } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import { getChannelInScope } from './common';

const idParam = z.object({ id: z.uuid({ message: 'Mã không hợp lệ' }) });

/** content_plan cũ có thể lưu trụ cột dạng chuỗi; chuẩn hoá về đối tượng. */
export function normalizePlan(raw: any) {
  const plan = { ...(raw ?? {}) };
  plan.pillars = (plan.pillars ?? []).map((p: any) => (typeof p === 'string' ? { name: p, description: null, share: null, active: true } : { active: true, ...p }));
  plan.funnel ??= { awareness: 50, nurture: 30, conversion: 20 };
  plan.frequency_per_week ??= 0;
  plan.preferred_hours ??= [];
  plan.goals ??= { window_days: 30 };
  return plan;
}

async function validateConnection(db: Db, ws: string, connectionId: string | null | undefined) {
  if (!connectionId) return;
  const c = await one(db, `select 1 from connections where id = $1 and workspace_id = $2`, [connectionId, ws]);
  if (!c) throw new DomainError('validation_failed', 'Kết nối không thuộc workspace', { fieldErrors: { connection_id: 'Không tồn tại' } });
}

async function assertCanManageChannel(ctx: Ctx, channelId: string | null) {
  requirePermission(ctx, 'brands.manage');
  if (channelId && ctx.channelScope != null && !ctx.channelScope.includes(channelId)) throw new DomainError('not_found', 'Kênh không tồn tại trong phạm vi của bạn');
}

/** S03 Kênh: danh sách, hồ sơ, mục tiêu, kế hoạch nội dung, lịch, agent, hiệu quả, kết nối. */
export async function channelRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/channels', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(channelListQuery, req.query);
    const params: unknown[] = [ctx.ws];
    let where = 'c.workspace_id = $1';
    if (!qy.status || qy.status !== 'all') {
      if (qy.status) {
        params.push(qy.status);
        where += ` and c.status = $${params.length}`;
      } else where += ` and c.archived_at is null`;
    }
    if (qy.brand_id) {
      params.push(qy.brand_id);
      where += ` and c.brand_id = $${params.length}`;
    }
    if (qy.platform) {
      params.push(qy.platform);
      where += ` and c.platform = $${params.length}`;
    }
    if (qy.q) {
      params.push(`%${qy.q.replace(/[%_]/g, (m) => '\\' + m)}%`);
      where += ` and (c.name ilike $${params.length} or c.handle ilike $${params.length})`;
    }
    if (ctx.channelScope != null) {
      params.push(ctx.channelScope);
      where += ` and c.id = any($${params.length}::uuid[])`;
    }
    const ks = keyset(qy.cursor, qy.limit, params, 'c');
    const rows = await q<any>(
      pool,
      `select c.id, c.name, c.platform, c.handle, c.brand_id, b.name as brand_name, c.status, c.timezone, c.language, c.is_demo, c.revision, c.created_at, c.updated_at,
              c.external_id_source, coalesce(cn.status, 'not_connected') as connection_status, cn.provider as connection_provider, cn.is_mock as connection_is_mock,
              (select (s.metrics->>'followers')::bigint from metric_snapshots s where s.channel_id = c.id and s.metrics->>'followers' is not null order by s.observed_at desc limit 1) as followers,
              (select max(s.observed_at) from metric_snapshots s where s.channel_id = c.id) as last_synced_at,
              (select coalesce(json_agg(json_build_object('id', a.id, 'name', a.name, 'agent_type', a.agent_type)), '[]') from channel_agent_assignments x join agents a on a.id = x.agent_id where x.channel_id = c.id) as agents
         from channels c join brands b on b.id = c.brand_id left join connections cn on cn.id = c.connection_id
        where ${where}${ks.where}${ks.limitSql}`,
      ks.params,
    );
    const page = ks.finish(rows);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor });
  });

  app.get('/channels/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const c = await getChannelInScope<any>(pool, ctx, id);
    const brand = await one<any>(pool, `select id, name, status from brands where id = $1`, [c.brand_id]);
    const connection = c.connection_id
      ? await one<any>(pool, `select id, provider, account_label, status, capabilities, expires_at, last_checked_at, is_mock, is_demo from connections where id = $1`, [c.connection_id])
      : null;
    const assignments = await q<any>(
      pool,
      `select x.id, x.agent_id, a.name as agent_name, a.agent_type, a.status as agent_status, x.task_type, x.topic, x.created_at
         from channel_agent_assignments x join agents a on a.id = x.agent_id where x.channel_id = $1 and x.workspace_id = $2 order by x.created_at`,
      [id, ctx.ws],
    );
    const conflicts = assignmentConflicts(assignments);
    const upcoming = await q<any>(
      pool,
      `select p.id, p.status, p.scheduled_at, p.published_at, p.mode, p.caption, v.title as video_title, v.code as video_code, vv.version_number, p.is_demo
         from publications p join video_versions vv on vv.id = p.video_version_id join videos v on v.id = vv.video_id
        where p.channel_id = $1 and p.workspace_id = $2 and (p.scheduled_at >= now() - interval '1 day' or p.status in ('scheduled','submitting','processing','unknown','blocked'))
        order by p.scheduled_at nulls last limit 20`,
      [id, ctx.ws],
    );
    const recent = await q<any>(
      pool,
      `select v.id, v.code, v.title, v.stage, v.exec_state, v.created_at, a.name as agent_name, v.is_demo,
              (select json_build_object('id', p.id, 'status', p.status, 'published_at', p.published_at) from publications p join video_versions vv on vv.id = p.video_version_id where vv.video_id = v.id order by p.created_at desc limit 1) as publication,
              (select (s.metrics->>'views')::bigint from metric_snapshots s join publications p on p.id = s.publication_id join video_versions vv on vv.id = p.video_version_id where vv.video_id = v.id and s.metrics->>'views' is not null order by s.observed_at desc limit 1) as views
         from videos v left join agents a on a.id = v.agent_id where v.channel_id = $1 and v.workspace_id = $2 and v.archived_at is null order by v.created_at desc limit 10`,
      [id, ctx.ws],
    );
    const snaps = await q<any>(pool, `select observed_at, metrics, source, collection_method, completeness, is_demo from metric_snapshots where channel_id = $1 and workspace_id = $2 and error_code is null order by observed_at`, [id, ctx.ws]);
    const followers = snaps.filter((s) => s.metrics?.followers != null);
    const last = followers[followers.length - 1] ?? null;
    const base30 = followers.find((s) => new Date(s.observed_at).getTime() >= Date.now() - 30 * 86_400_000) ?? null;
    const pubViews = await one<{ views: number | null; n: number }>(
      pool,
      `select sum(lv.views)::bigint views, count(*)::int n from (
          select distinct on (s.publication_id) (s.metrics->>'views')::bigint views from metric_snapshots s join publications p on p.id = s.publication_id
           where p.channel_id = $1 and s.metrics->>'views' is not null order by s.publication_id, s.observed_at desc) lv`,
      [id],
    );
    const policy = await one<any>(pool, `select enabled, daily_limit, reschedule_window_minutes, revoked_at, revision from publish_policies where channel_id = $1 and workspace_id = $2`, [id, ctx.ws]);
    const styles = c.content_plan?.style_id ? await one<any>(pool, `select id, name from styles where id = $1 and workspace_id = $2`, [c.content_plan.style_id, ctx.ws]) : null;
    const blocked: string[] = [];
    if (c.status === 'disconnected') blocked.push('Kênh mất kết nối: chặn đăng trực tiếp và lấy chỉ số mới; vẫn xem được lịch sử. Kết nối lại trong Cài đặt > Kết nối.');
    if (connection && connection.status === 'reconnect_required') blocked.push('Kết nối cần cấp lại quyền.');
    return ok(req, reply, {
      ...c,
      content_plan: normalizePlan(c.content_plan),
      external_id_label: c.external_id ? (c.external_id_source === 'adapter' ? 'Đã xác nhận bởi adapter' : 'Nhập thủ công, chưa xác minh') : null,
      brand,
      connection: connection ? { ...connection, publish_verified: capabilityVerified(connection, 'publish'), metrics_verified: capabilityVerified(connection, 'fetch_metrics') } : null,
      blocked_actions: blocked,
      assignments,
      assignment_conflicts: conflicts,
      upcoming,
      recent_videos: recent,
      performance: {
        followers: last ? Number(last.metrics.followers) : null,
        followers_reason: last ? null : 'Chưa có snapshot người theo dõi cho kênh',
        followers_growth_30d: last && base30 && base30 !== last ? Number(last.metrics.followers) - Number(base30.metrics.followers) : null,
        views_total: pubViews?.n ? pubViews.views : null,
        views_reason: pubViews?.n ? null : 'Chưa có số liệu lượt xem bản đăng',
        synced_at: last?.observed_at ?? null,
        source: last ? `${last.source} (${last.collection_method})` : null,
        series: followers.map((s) => ({ observed_at: s.observed_at, followers: Number(s.metrics.followers), is_demo: s.is_demo })),
      },
      policy,
      style: styles,
    });
  });

  app.post('/channels', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    await assertCanManageChannel(ctx, null);
    if (ctx.channelScope != null) throw new DomainError('forbidden', 'Thành viên giới hạn kênh không tạo được kênh mới');
    const body = parse(channelBody, req.body);
    if (!isValidTimeZone(body.timezone)) throw new DomainError('validation_failed', 'Múi giờ không hợp lệ', { fieldErrors: { timezone: 'Múi giờ IANA không hợp lệ' } });
    const brand = await one<any>(pool, `select id, status from brands where id = $1 and workspace_id = $2`, [body.brand_id, ctx.ws]);
    if (!brand) throw new DomainError('validation_failed', 'Thương hiệu không tồn tại', { fieldErrors: { brand_id: 'Không tồn tại' } });
    if (brand.status === 'archived') throw new DomainError('business_rule', 'Thương hiệu đã lưu trữ');
    await validateConnection(pool, ctx.ws, body.connection_id);
    const plan = body.content_plan ?? contentPlanSchema.parse({});
    const row = await tx(pool, async (c) => {
      // định danh ngoài do người dùng nhập luôn gắn nhãn thủ công; chỉ adapter mới xác nhận được
      const ch = await one<any>(
        c,
        `insert into channels (workspace_id, brand_id, platform, name, handle, external_id, external_id_source, language, timezone, audience, goal, content_plan, connection_id, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active') returning *`,
        [ctx.ws, body.brand_id, body.platform, body.name, body.handle ?? null, body.external_id ?? null, body.external_id ? 'manual' : null, body.language, body.timezone, body.audience ?? null, body.goal ?? null, JSON.stringify(plan), body.connection_id ?? null],
      );
      await c.query(`insert into publish_policies (workspace_id, channel_id, enabled, daily_limit) values ($1,$2,false,0) on conflict do nothing`, [ctx.ws, ch.id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'channel.create', entity_type: 'channel', entity_id: ch.id, after: body, request_id: req.id });
      await emit(c, ctx.ws, 'channel.created', { channel_id: ch.id });
      return ch;
    });
    return ok(req, reply, row, {}, 201);
  });

  app.patch('/channels/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    await getChannelInScope(pool, ctx, id);
    await assertCanManageChannel(ctx, id);
    const body = parse(channelPatch, req.body);
    const d = body.data;
    if (d.timezone && !isValidTimeZone(d.timezone)) throw new DomainError('validation_failed', 'Múi giờ không hợp lệ', { fieldErrors: { timezone: 'Múi giờ IANA không hợp lệ' } });
    await validateConnection(pool, ctx.ws, d.connection_id);
    if (d.brand_id) {
      const b = await one(pool, `select 1 from brands where id = $1 and workspace_id = $2 and status <> 'archived'`, [d.brand_id, ctx.ws]);
      if (!b) throw new DomainError('validation_failed', 'Thương hiệu không tồn tại', { fieldErrors: { brand_id: 'Không tồn tại' } });
    }
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from channels where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Kênh không tồn tại trong phạm vi của bạn');
      if (cur.status === 'archived') throw new DomainError('business_rule', 'Kênh đã lưu trữ');
      assertRevision(cur, body.expected_revision);
      const sets: string[] = [];
      const params: unknown[] = [id, ctx.ws];
      const put = (col: string, v: unknown) => {
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      };
      for (const k of ['name', 'handle', 'language', 'timezone', 'audience', 'goal', 'connection_id', 'brand_id'] as const) if (d[k] !== undefined) put(k, d[k]);
      if (d.content_plan !== undefined) put('content_plan', JSON.stringify(d.content_plan));
      if (d.external_id !== undefined && d.external_id !== cur.external_id) {
        put('external_id', d.external_id);
        put('external_id_source', d.external_id ? 'manual' : null);
      }
      if (!sets.length) return cur;
      const ch = await one<any>(c, `update channels set ${sets.join(', ')}, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning *`, params);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'channel.update', entity_type: 'channel', entity_id: id, before: Object.fromEntries(Object.keys(d).map((k) => [k, cur[k]])), after: d, request_id: req.id });
      return ch;
    });
    return ok(req, reply, row);
  });

  app.post('/channels/:id/archive', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    await getChannelInScope(pool, ctx, id);
    await assertCanManageChannel(ctx, id);
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from channels where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      const pending = await one<{ n: number }>(c, `select count(*)::int n from publications where channel_id = $1 and status in ('scheduled','submitting','processing')`, [id]);
      if (pending!.n) throw new DomainError('business_rule', `Kênh còn ${pending!.n} bản đăng đang lên lịch hoặc đang gửi`);
      const ch = await one<any>(c, `update channels set status = 'archived', archived_at = now(), revision = revision + 1, updated_at = now() where id = $1 returning *`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'channel.archive', entity_type: 'channel', entity_id: id, before: { status: cur.status }, request_id: req.id });
      return ch;
    });
    return ok(req, reply, row);
  });

  app.post('/channels/:id/agents', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const ch = await getChannelInScope<any>(pool, ctx, id);
    await assertCanManageChannel(ctx, id);
    if (ch.status === 'archived') throw new DomainError('business_rule', 'Kênh đã lưu trữ');
    const body = parse(assignmentBody, req.body);
    const agent = await one<any>(pool, `select id, name, status from agents where id = $1 and workspace_id = $2 and archived_at is null`, [body.agent_id, ctx.ws]);
    if (!agent) throw new DomainError('validation_failed', 'Agent không tồn tại', { fieldErrors: { agent_id: 'Không tồn tại' } });
    const row = await tx(pool, async (c) => {
      const dup = await one(c, `select 1 from channel_agent_assignments where channel_id = $1 and agent_id = $2 and coalesce(task_type,'') = coalesce($3,'') and coalesce(topic,'') = coalesce($4,'')`, [id, body.agent_id, body.task_type ?? null, body.topic ?? null]);
      if (dup) throw new DomainError('conflict', 'Agent đã được phân công đúng phạm vi này');
      const a = await one<any>(c, `insert into channel_agent_assignments (workspace_id, channel_id, agent_id, task_type, topic, created_by) values ($1,$2,$3,$4,$5,$6) returning *`, [ctx.ws, id, body.agent_id, body.task_type ?? null, body.topic ?? null, ctx.userId]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'channel.assign_agent', entity_type: 'channel', entity_id: id, after: body, request_id: req.id });
      return a;
    });
    const all = await q<any>(pool, `select x.id, x.agent_id, a.name as agent_name, x.task_type, x.topic from channel_agent_assignments x join agents a on a.id = x.agent_id where x.channel_id = $1`, [id]);
    return ok(req, reply, { assignment: row, conflicts: assignmentConflicts(all) }, {}, 201);
  });

  app.delete('/channels/:id/agents/:assignmentId', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id, assignmentId } = parse(z.object({ id: z.uuid(), assignmentId: z.uuid() }), req.params);
    await getChannelInScope(pool, ctx, id);
    await assertCanManageChannel(ctx, id);
    const r = await tx(pool, async (c) => {
      const del = await q(c, `delete from channel_agent_assignments where id = $1 and channel_id = $2 and workspace_id = $3 returning id, agent_id`, [assignmentId, id, ctx.ws]);
      if (!del.length) throw new DomainError('not_found', 'Phân công không tồn tại');
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'channel.unassign_agent', entity_type: 'channel', entity_id: id, before: del[0], request_id: req.id });
      return del[0];
    });
    return ok(req, reply, r);
  });
}

/** Cảnh báo khi hai agent cùng phạm vi (cùng loại nhiệm vụ hoặc cùng chủ đề, hoặc phạm vi trống = toàn kênh). */
export function assignmentConflicts(rows: { id: string; agent_id: string; agent_name?: string; task_type: string | null; topic: string | null }[]) {
  const out: { a: string; b: string; reason: string }[] = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const x = rows[i];
      const y = rows[j];
      if (x.agent_id === y.agent_id) continue;
      const allX = !x.task_type && !x.topic;
      const allY = !y.task_type && !y.topic;
      const sameType = !!x.task_type && x.task_type === y.task_type;
      const sameTopic = !!x.topic && !!y.topic && x.topic.toLowerCase() === y.topic.toLowerCase();
      if (allX || allY || sameType || sameTopic) {
        out.push({ a: x.agent_name ?? x.agent_id, b: y.agent_name ?? y.agent_id, reason: sameType ? `cùng loại nhiệm vụ "${x.task_type}"` : sameTopic ? `cùng chủ đề "${x.topic}"` : 'một agent nhận toàn bộ kênh' });
      }
    }
  }
  return out;
}
