import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { brandBody, brandListQuery, brandPatch } from '@tva/contracts';
import { audit, DomainError, emit, one, q, tx, type Pool } from '@tva/domain';
import { requireCtx, requirePermission } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import { getBrand } from './common';

const idParam = z.object({ id: z.uuid({ message: 'Mã không hợp lệ' }) });

const BRAND_FIELDS = ['name', 'audience', 'positioning', 'products', 'voice', 'topics', 'cta', 'documents', 'content_rules', 'manager_user_id', 'logo_url', 'status'] as const;

/** S02 Thương hiệu: danh sách, tìm kiếm, tạo, sửa có kiểm tra revision, lưu trữ. */
export async function brandRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/brands', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(brandListQuery, req.query);
    const params: unknown[] = [ctx.ws];
    let where = 'b.workspace_id = $1';
    if (!qy.status || qy.status !== 'all') {
      if (qy.status) {
        params.push(qy.status);
        where += ` and b.status = $${params.length}`;
      } else where += ` and b.status <> 'archived'`;
    }
    if (qy.q) {
      params.push(`%${qy.q.replace(/[%_]/g, (m) => '\\' + m)}%`);
      where += ` and (b.name ilike $${params.length} or exists (select 1 from channels c where c.brand_id = b.id and (c.name ilike $${params.length} or c.handle ilike $${params.length})))`;
    }
    if (ctx.channelScope != null) {
      params.push(ctx.channelScope);
      where += ` and exists (select 1 from channels c where c.brand_id = b.id and c.id = any($${params.length}::uuid[]))`;
    }
    const ks = keyset(qy.cursor, qy.limit, params, 'b', 'updated_at');
    const scopeCh = ctx.channelScope == null ? '' : ` and c.id = any('{${ctx.channelScope.join(',')}}'::uuid[])`;
    const rows = await q<any>(
      pool,
      `select b.id, b.name, b.status, b.audience, b.voice, b.logo_url, b.is_demo, b.revision, b.created_at, b.updated_at, b.manager_user_id,
              u.name as manager_name,
              (select count(*)::int from channels c where c.brand_id = b.id and c.archived_at is null${scopeCh}) as channel_count,
              (select count(*)::int from publications p join channels c on c.id = p.channel_id where c.brand_id = b.id and p.status = 'published'${scopeCh}) as published_count,
              (select sum(lv.views)::bigint from (
                  select distinct on (s.publication_id) (s.metrics->>'views')::bigint as views
                    from metric_snapshots s join publications p on p.id = s.publication_id join channels c on c.id = p.channel_id
                   where c.brand_id = b.id and s.metrics->>'views' is not null${scopeCh}
                   order by s.publication_id, s.observed_at desc) lv) as views_total
         from brands b left join users u on u.id = b.manager_user_id
        where ${where}${ks.where}${ks.limitSql}`,
      ks.params,
    );
    const page = ks.finish(rows);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor });
  });

  app.get('/brands/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const b = await getBrand<any>(pool, ctx, id);
    const manager = b.manager_user_id ? await one<{ name: string }>(pool, `select name from users where id = $1`, [b.manager_user_id]) : null;
    const params: unknown[] = [ctx.ws, id];
    let scope = '';
    if (ctx.channelScope != null) {
      params.push(ctx.channelScope);
      scope = ` and c.id = any($3::uuid[])`;
    }
    const channels = await q<any>(
      pool,
      `select c.id, c.name, c.platform, c.handle, c.status, c.is_demo, c.timezone, coalesce(cn.status, 'not_connected') as connection_status,
              (select (s.metrics->>'followers')::bigint from metric_snapshots s where s.channel_id = c.id and s.metrics->>'followers' is not null order by s.observed_at desc limit 1) as followers,
              (select max(s.observed_at) from metric_snapshots s where s.channel_id = c.id) as last_synced_at,
              (select coalesce(json_agg(json_build_object('id', a.id, 'name', a.name)), '[]') from channel_agent_assignments x join agents a on a.id = x.agent_id where x.channel_id = c.id) as agents
         from channels c left join connections cn on cn.id = c.connection_id
        where c.workspace_id = $1 and c.brand_id = $2 and c.archived_at is null${scope} order by c.name`,
      params,
    );
    return ok(req, reply, { ...b, manager_name: manager?.name ?? null, channels });
  });

  app.post('/brands', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'brands.manage');
    const body = parse(brandBody, req.body);
    if (body.manager_user_id) await assertMember(pool, ctx.ws, body.manager_user_id);
    const row = await tx(pool, async (c) => {
      const b = await one<any>(
        c,
        `insert into brands (workspace_id, name, audience, positioning, products, voice, topics, cta, documents, content_rules, manager_user_id, logo_url, status, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
        [ctx.ws, body.name, body.audience ?? null, body.positioning ?? null, body.products ?? null, body.voice ?? null, body.topics, body.cta ?? null, JSON.stringify(body.documents), body.content_rules ?? null, body.manager_user_id ?? null, body.logo_url ?? null, body.status, false],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'brand.create', entity_type: 'brand', entity_id: b.id, after: body, request_id: req.id });
      await emit(c, ctx.ws, 'brand.created', { brand_id: b.id });
      return b;
    });
    return ok(req, reply, row, {}, 201);
  });

  app.patch('/brands/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'brands.manage');
    const { id } = parse(idParam, req.params);
    const body = parse(brandPatch, req.body);
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from brands where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Thương hiệu không tồn tại trong phạm vi của bạn');
      if (cur.status === 'archived') throw new DomainError('business_rule', 'Thương hiệu đã lưu trữ, không sửa được');
      assertRevision(cur, body.expected_revision);
      const next = { ...cur, ...Object.fromEntries(Object.entries(body.data).filter(([, v]) => v !== undefined)) };
      const parsed = brandBody.safeParse({ ...next, documents: next.documents ?? [], topics: next.topics ?? [] });
      if (!parsed.success) {
        const fe: Record<string, string> = {};
        for (const i of parsed.error.issues) fe[i.path.join('.') || '_'] ??= i.message;
        throw new DomainError('validation_failed', 'Dữ liệu chưa hợp lệ', { fieldErrors: fe });
      }
      if (body.data.manager_user_id) await assertMember(c, ctx.ws, body.data.manager_user_id);
      const sets: string[] = [];
      const params: unknown[] = [id, ctx.ws];
      for (const k of BRAND_FIELDS) {
        if ((body.data as any)[k] === undefined) continue;
        params.push(k === 'documents' ? JSON.stringify((body.data as any)[k]) : (body.data as any)[k]);
        sets.push(`${k} = $${params.length}`);
      }
      if (!sets.length) return cur;
      // Cấu hình mới chỉ áp dụng cho việc tạo sau; video và run cũ giữ bản chụp cấu hình riêng, không sửa hồi tố
      const b = await one<any>(c, `update brands set ${sets.join(', ')}, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning *`, params);
      const before = Object.fromEntries(Object.keys(body.data).map((k) => [k, cur[k]]));
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'brand.update', entity_type: 'brand', entity_id: id, before, after: body.data, request_id: req.id });
      return b;
    });
    return ok(req, reply, row);
  });

  app.post('/brands/:id/archive', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'brands.manage');
    const { id } = parse(idParam, req.params);
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from brands where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Thương hiệu không tồn tại trong phạm vi của bạn');
      if (cur.status === 'archived') return cur;
      const active = await one<{ n: number }>(c, `select count(*)::int n from channels where brand_id = $1 and archived_at is null`, [id]);
      if (active!.n > 0) throw new DomainError('business_rule', `Thương hiệu còn ${active!.n} kênh đang dùng. Lưu trữ hoặc chuyển các kênh trước.`);
      const b = await one<any>(c, `update brands set status = 'archived', archived_at = now(), revision = revision + 1, updated_at = now() where id = $1 returning *`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'brand.archive', entity_type: 'brand', entity_id: id, before: { status: cur.status }, after: { status: 'archived' }, request_id: req.id });
      return b;
    });
    return ok(req, reply, row);
  });

  /** Thành viên để chọn người quản lý. */
  app.get('/brands-meta/managers', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const rows = await q(pool, `select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 and m.role in ('owner','manager','operator') order by u.name`, [ctx.ws]);
    return ok(req, reply, rows);
  });
}

async function assertMember(db: Pool | any, ws: string, userId: string) {
  const m = await one(db, `select 1 from memberships where workspace_id = $1 and user_id = $2`, [ws, userId]);
  if (!m) throw new DomainError('validation_failed', 'Người quản lý không thuộc workspace', { fieldErrors: { manager_user_id: 'Không thuộc workspace' } });
}
