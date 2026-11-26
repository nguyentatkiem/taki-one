import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assignBody, fitInput, listQuery, opportunityCreate, opportunityPatch, variantBody } from '@tva/contracts';
import { assertTransition } from '@tva/domain';
import { assertChannelScope, requireCtx, requirePermission } from '../../context';
import { decodeCursor, encodeCursor, ok, parse } from '../../http';
import { assertRevision, idempotencyKey, withIdempotency } from '../../idempotency';
import { audit, DomainError, one, q, tx, type Pool } from './deps';
import { assignOpportunity, scoreOpportunityById } from './service';

const idParam = z.object({ id: z.uuid() });

const PRIORITY_SQL = `(o.scores->>'priority')::numeric`;

export async function opportunityRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------------- S07 Danh sách cơ hội ---------------- */
  app.get('/opportunities', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(
      listQuery.extend({
        status: z.enum(['new', 'evaluating', 'selected', 'assigned', 'skipped', 'expired', 'open']).optional(),
        topic: z.string().max(120).optional(),
        brand_id: z.uuid().optional(),
        priority: z.enum(['high', 'mid', 'low', 'none']).optional(),
        platform: z.string().max(20).optional(),
        manual_review: z.enum(['true']).optional(),
      }),
      req.query,
    );
    const params: unknown[] = [ctx.ws];
    let where = 'o.workspace_id = $1';
    if (f.status === 'open') where += ` and o.status in ('new','evaluating','selected')`;
    else if (f.status) { params.push(f.status); where += ` and o.status = $${params.length}`; }
    if (f.topic) { params.push(`%${f.topic}%`); where += ` and o.topic ilike $${params.length}`; }
    if (f.brand_id) { params.push(f.brand_id); where += ` and o.brand_id = $${params.length}`; }
    if (f.q) { params.push(`%${f.q}%`); where += ` and (o.title ilike $${params.length} or o.topic ilike $${params.length})`; }
    if (f.priority === 'high') where += ` and ${PRIORITY_SQL} >= 70`;
    if (f.priority === 'mid') where += ` and ${PRIORITY_SQL} >= 50 and ${PRIORITY_SQL} < 70`;
    if (f.priority === 'low') where += ` and ${PRIORITY_SQL} < 50`;
    if (f.priority === 'none' || f.manual_review) where += ` and ${PRIORITY_SQL} is null`;
    if (f.platform) { params.push(f.platform); where += ` and exists (select 1 from reference_videos r where r.id = o.reference_ids[1] and r.platform = $${params.length})`; }
    // Sắp theo điểm ưu tiên (null cuối), cursor là vị trí trong danh sách đã sắp
    const cur = decodeCursor<{ o: number }>(f.cursor);
    const offset = cur?.o ?? 0;
    params.push(f.limit + 1, offset);
    const rows = await q<any>(
      pool,
      `select o.*, b.name as brand_name,
         (select row_to_json(x) from (select r.id, r.title, r.platform, r.thumbnail_url, r.duration_s, r.url from reference_videos r where r.id = o.reference_ids[1]) x) as main_reference,
         (select count(*)::int from tasks t where t.opportunity_id = o.id) as task_count
       from opportunities o left join brands b on b.id = o.brand_id
       where ${where}
       order by ${PRIORITY_SQL} desc nulls last, o.created_at desc, o.id desc
       limit $${params.length - 1} offset $${params.length}`,
      params,
    );
    const has = rows.length > f.limit;
    const page = has ? rows.slice(0, f.limit) : rows;
    const counts = await one<any>(
      pool,
      `select count(*)::int as total,
              count(*) filter (where o.status in ('new','evaluating','selected') and ${PRIORITY_SQL} >= 70)::int as ready_now,
              count(*) filter (where o.status in ('new','evaluating','selected') and (${PRIORITY_SQL} is null or ${PRIORITY_SQL} < 70))::int as needs_review,
              count(*) filter (where o.status in ('new','evaluating','selected') and ${PRIORITY_SQL} is null)::int as manual_review,
              count(*) filter (where o.status = 'assigned')::int as assigned,
              coalesce(array_agg(distinct o.topic) filter (where o.topic is not null), '{}') as topics
         from opportunities o where o.workspace_id = $1${f.brand_id ? ' and o.brand_id = $2' : ''}`,
      f.brand_id ? [ctx.ws, f.brand_id] : [ctx.ws],
    );
    return ok(req, reply, page, { next_cursor: has ? encodeCursor({ o: offset + f.limit }) : null, counts });
  });

  app.post('/opportunities', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const b = parse(opportunityCreate, req.body);
    const row = await tx(pool, async (c) => {
      const refs = await q<{ id: string; topic: string | null; title: string | null }>(c, `select id, topic, title from reference_videos where workspace_id = $1 and id = any($2)`, [ctx.ws, b.reference_ids]);
      if (refs.length !== new Set(b.reference_ids).size) throw new DomainError('validation_failed', 'Có video tham chiếu không tồn tại trong phạm vi', { fieldErrors: { reference_ids: 'Không hợp lệ' } });
      if (b.brand_id) {
        const br = await one(c, `select 1 from brands where id = $1 and workspace_id = $2`, [b.brand_id, ctx.ws]);
        if (!br) throw new DomainError('validation_failed', 'Thương hiệu không tồn tại', { fieldErrors: { brand_id: 'Không hợp lệ' } });
      }
      const o = await one<any>(
        c,
        `insert into opportunities (workspace_id, title, topic, brand_id, reference_ids, brief, window_end, window_source, status, created_by, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'new',$9,$10) returning *`,
        [ctx.ws, b.title, b.topic ?? refs.find((r) => r.topic)?.topic ?? null, b.brand_id ?? null, b.reference_ids, JSON.stringify({ title: b.title }), b.window_end ?? null, b.window_end ? 'user' : null, ctx.userId, ctx.wsIsDemo],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'opportunity.create', entity_type: 'opportunity', entity_id: o.id, after: { title: o.title, reference_ids: b.reference_ids }, request_id: req.id });
      return o;
    });
    // Chấm điểm ngay bằng dữ liệu hiện có (thiếu dữ liệu thì P null, vào danh sách đánh giá thủ công)
    const scored = await scoreOpportunityById(pool, ctx.ws, row.id, { actor_id: ctx.userId, request_id: req.id });
    return ok(req, reply, scored, {}, 201);
  });

  app.get('/opportunities/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const o = await one<any>(pool, `select o.*, b.name as brand_name from opportunities o left join brands b on b.id = o.brand_id where o.id = $1 and o.workspace_id = $2`, [id, ctx.ws]);
    if (!o) throw new DomainError('not_found', 'Cơ hội không tồn tại trong phạm vi của bạn');
    const references = await q<any>(
      pool,
      `select r.*, c.name as competitor_name from reference_videos r left join competitors c on c.id = r.competitor_id where r.workspace_id = $1 and r.id = any($2)`,
      [ctx.ws, o.reference_ids],
    );
    references.sort((a, b) => o.reference_ids.indexOf(a.id) - o.reference_ids.indexOf(b.id));
    const mainId = o.reference_ids?.[0];
    const snapshots = mainId
      ? await q<any>(pool, `select observed_at, metrics, source, collection_method, error_code from metric_snapshots where workspace_id = $1 and reference_video_id = $2 order by observed_at`, [ctx.ws, mainId])
      : [];
    const tasks = await q<any>(
      pool,
      `select t.id, t.title, t.status, t.variants, t.variant_of_task_id, t.channel_ids, t.agent_id, a.name as agent_name, t.budget_minor, t.currency, t.created_at, u.name as created_by_name
         from tasks t left join agents a on a.id = t.agent_id left join users u on u.id = t.created_by
        where t.workspace_id = $1 and t.opportunity_id = $2 order by t.created_at`,
      [ctx.ws, id],
    );
    const videos = await q<any>(
      pool,
      `select v.id, v.code, v.title, v.stage, v.exec_state, v.channel_id, v.task_id from videos v
        where v.workspace_id = $1 and v.archived_at is null and (v.opportunity_id = $2 or v.task_id = any($3)) order by v.created_at`,
      [ctx.ws, id, tasks.map((t) => t.id)],
    );
    const history = await q<any>(pool, `select e.id, e.action, e.created_at, e.actor_type, e.after, u.name as actor_name from audit_events e left join users u on u.id = e.actor_id where e.workspace_id = $1 and e.entity_type = 'opportunity' and e.entity_id = $2 order by e.created_at desc limit 30`, [ctx.ws, id]);
    return ok(req, reply, { ...o, references, main_snapshots: snapshots, tasks, videos, history });
  });

  app.patch('/opportunities/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const b = parse(opportunityPatch, req.body);
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from opportunities where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Cơ hội không tồn tại trong phạm vi của bạn');
      assertRevision(cur, b.expected_revision);
      if (b.status && b.status !== cur.status) assertTransition('opportunity', cur.status, b.status);
      if (b.window_start && b.window_end && new Date(b.window_start) > new Date(b.window_end)) {
        throw new DomainError('validation_failed', 'Cửa sổ thời điểm không hợp lệ', { fieldErrors: { window_end: 'Kết thúc phải sau bắt đầu' } });
      }
      if (b.brand_id) {
        const br = await one(c, `select 1 from brands where id = $1 and workspace_id = $2`, [b.brand_id, ctx.ws]);
        if (!br) throw new DomainError('validation_failed', 'Thương hiệu không tồn tại', { fieldErrors: { brand_id: 'Không hợp lệ' } });
      }
      const windowChanged = b.window_start !== undefined || b.window_end !== undefined;
      const next = await one<any>(
        c,
        `update opportunities set title = $3, topic = $4, brand_id = $5, brief = $6, window_start = $7, window_end = $8, window_source = $9, status = $10,
                revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning *`,
        [
          id, ctx.ws, b.title ?? cur.title, b.topic !== undefined ? b.topic : cur.topic, b.brand_id !== undefined ? b.brand_id : cur.brand_id,
          JSON.stringify(b.brief ?? cur.brief), b.window_start !== undefined ? b.window_start : cur.window_start, b.window_end !== undefined ? b.window_end : cur.window_end,
          windowChanged ? 'user' : cur.window_source, b.status ?? cur.status,
        ],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: b.status && b.status !== cur.status ? `opportunity.status_${b.status}` : 'opportunity.update', entity_type: 'opportunity', entity_id: id, before: { title: cur.title, status: cur.status, brief: cur.brief, window_end: cur.window_end }, after: b, request_id: req.id });
      return { next, windowChanged };
    });
    // Cửa sổ thời điểm đổi thì T đổi: chấm lại với cùng điểm phù hợp
    const out = row.windowChanged ? await scoreOpportunityById(pool, ctx.ws, id, { actor_id: ctx.userId, request_id: req.id }) : row.next;
    return ok(req, reply, out);
  });

  app.post('/opportunities/:id/score', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ fit: fitInput.optional() }), req.body);
    const row = await scoreOpportunityById(pool, ctx.ws, id, { fit: b.fit, actor_id: ctx.userId, request_id: req.id });
    return ok(req, reply, row);
  });

  app.post('/opportunities/:id/assign', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const key = idempotencyKey(req, true)!;
    const b = parse(assignBody, req.body);
    for (const ch of b.channel_ids) assertChannelScope(ctx, ch);
    const { result, replayed } = await withIdempotency(pool, ctx.ws, `opportunity.assign:${id}`, key, (c) =>
      assignOpportunity(c, ctx.ws, id, b, { user_id: ctx.userId, request_id: req.id, idempotency_key: `assign:${key}` }),
    );
    return ok(req, reply, result, { replayed }, replayed ? 200 : 201);
  });

  app.post('/opportunities/:id/variants', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const key = idempotencyKey(req, true)!;
    const b = parse(variantBody, req.body);
    for (const ch of b.channel_ids) assertChannelScope(ctx, ch);
    const { result, replayed } = await withIdempotency(pool, ctx.ws, `opportunity.variant:${id}`, key, (c) =>
      assignOpportunity(c, ctx.ws, id, b, { user_id: ctx.userId, request_id: req.id, idempotency_key: `variant:${key}`, variant: true }),
    );
    return ok(req, reply, result, { replayed }, replayed ? 200 : 201);
  });
}
