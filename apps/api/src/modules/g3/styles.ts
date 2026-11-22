import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { configLayerBody, createStyleBody, listQuery, patchStyleVersionBody } from '@tva/contracts';
import {
  assertNoLockedOverride, assertTransition, audit, DomainError, emit, enqueue, flatten, one, q, resolveCapability, resolveLayers, SYSTEM_STYLE_DEFAULTS, tx, unflatten, type Pool,
} from '@tva/domain';
import { loadLayersFor } from '@tva/workflows';
import { assertChannelScope, requireCtx, requirePermission, type Ctx } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import { diffConfigs, styleAgentUsage, styleReleaseChecks, styleVersionHash, upperLayersFor, withDefaults } from '../../../../../packages/domain/src/services/groups/g3-styles';

const idParam = z.object({ id: z.uuid() });
const KNOWN_FIELDS = new Set(Object.keys(SYSTEM_STYLE_DEFAULTS));
const GROUPS = ['content', 'visual', 'character', 'editing', 'text', 'audio', 'output', 'fallbacks'];

function assertKnownFields(values: Record<string, unknown>, field = 'values') {
  const bad = Object.keys(values).filter((k) => !KNOWN_FIELDS.has(k) && !GROUPS.some((g) => k === g || (g === 'fallbacks' && k.startsWith('fallbacks.'))));
  if (bad.length) throw new DomainError('validation_failed', 'Có trường cấu hình không thuộc danh mục phong cách', { fieldErrors: Object.fromEntries(bad.map((b) => [`${field}.${b}`, 'Trường không hỗ trợ'])) });
}

function nextLabel(label: string): string {
  const [maj, min] = label.split('.').map((x) => Number(x) || 0);
  return `${maj}.${min + 1}`;
}

async function permissionForScope(pool: Pool, ctx: Ctx, scope: string, scopeId: string) {
  if (scope === 'system') requirePermission(ctx, 'workspace.manage');
  else if (scope === 'brand') {
    requirePermission(ctx, 'brands.manage');
    const b = await one(pool, `select id from brands where id = $1 and workspace_id = $2`, [scopeId, ctx.ws]);
    if (!b) throw new DomainError('not_found', 'Thương hiệu không tồn tại');
  } else if (scope === 'channel') {
    requirePermission(ctx, 'brands.manage');
    assertChannelScope(ctx, scopeId);
    const c = await one(pool, `select id from channels where id = $1 and workspace_id = $2`, [scopeId, ctx.ws]);
    if (!c) throw new DomainError('not_found', 'Kênh không tồn tại');
  } else if (scope === 'agent') {
    requirePermission(ctx, 'drafts.create');
    const a = await one(pool, `select id from agents where id = $1 and workspace_id = $2`, [scopeId, ctx.ws]);
    if (!a) throw new DomainError('not_found', 'Agent không tồn tại');
  } else if (scope === 'task') {
    requirePermission(ctx, 'drafts.create');
    const t = await one<{ channel_ids: string[] }>(pool, `select channel_ids from tasks where id = $1 and workspace_id = $2`, [scopeId, ctx.ws]);
    if (!t) throw new DomainError('not_found', 'Nhiệm vụ không tồn tại');
    for (const c of t.channel_ids ?? []) assertChannelScope(ctx, c);
  }
}

export default async function styleRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------- S11 thư viện ---------- */
  app.get('/styles', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(listQuery.extend({ video_type: z.string().optional(), brand_id: z.uuid().optional() }), req.query);
    const params: unknown[] = [ctx.ws];
    let where = 's.workspace_id = $1 and s.archived_at is null';
    if (qs.q) {
      params.push(`%${qs.q}%`);
      where += ` and (s.name ilike $${params.length} or s.description ilike $${params.length})`;
    }
    if (qs.video_type) {
      params.push(qs.video_type);
      where += ` and s.video_type = $${params.length}`;
    }
    if (qs.brand_id) {
      params.push(qs.brand_id);
      where += ` and (s.brand_id = $${params.length} or s.brand_id is null)`;
    }
    const ks = keyset(qs.cursor, qs.limit, params, 's');
    const rows = await q<any>(
      pool,
      `select s.id, s.name, s.video_type, s.description, s.thumbnail_url, s.brand_id, b.name as brand_name, s.is_demo, s.created_at, s.updated_at,
              rv.id as released_version_id, rv.version_label as released_label, rv.config as released_config,
              lv.id as latest_version_id, lv.version_label as latest_label, lv.status as latest_status,
              (select count(*)::int from style_versions x where x.style_id = s.id) as version_count,
              (select count(distinct a.id)::int from agents a join agent_config_versions acv on acv.id = a.current_config_version_id
                 join style_versions sv on sv.id::text = acv.config->>'style_version_id' where sv.style_id = s.id and a.archived_at is null) as agent_count,
              (select a2.name from assets a2 where a2.id::text = coalesce(rv.config, lv.config)->'character'->>'character_asset_id') as character_name
         from styles s
         left join brands b on b.id = s.brand_id
         left join lateral (select * from style_versions where style_id = s.id and status = 'released' order by version_number desc limit 1) rv on true
         left join lateral (select * from style_versions where style_id = s.id order by version_number desc limit 1) lv on true
        where ${where}${ks.where}${ks.limitSql}`,
      ks.params,
    );
    const page = ks.finish(rows);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor });
  });

  app.post('/styles', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const b = parse(createStyleBody, req.body);
    if (b.config) assertKnownFields(flatten(b.config), 'config');
    if (b.brand_id) {
      const br = await one(pool, `select id from brands where id = $1 and workspace_id = $2`, [b.brand_id, ctx.ws]);
      if (!br) throw new DomainError('not_found', 'Thương hiệu không tồn tại');
    }
    const config = unflatten({ ...SYSTEM_STYLE_DEFAULTS, ...flatten(b.config ?? {}) });
    const out = await tx(pool, async (c) => {
      const s = await one<{ id: string }>(c, `insert into styles (workspace_id, name, video_type, brand_id, description) values ($1,$2,$3,$4,$5) returning id`, [ctx.ws, b.name, b.video_type ?? null, b.brand_id ?? null, b.description ?? null]);
      const v = await one<{ id: string }>(
        c,
        `insert into style_versions (workspace_id, style_id, version_label, version_number, config, locked_fields, status, change_note, hash, created_by)
         values ($1,$2,'1.0',1,$3,'{}','draft','Phiên bản đầu tiên',$4,$5) returning id`,
        [ctx.ws, s!.id, JSON.stringify(config), styleVersionHash(config, []), ctx.userId],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'style.create', entity_type: 'style', entity_id: s!.id, after: { name: b.name }, request_id: req.id });
      return { id: s!.id, version_id: v!.id };
    });
    return ok(req, reply, out, {}, 201);
  });

  app.get('/styles/resolve', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(z.object({ brand_id: z.uuid().optional(), channel_id: z.uuid().optional(), agent_id: z.uuid().optional(), task_id: z.uuid().optional(), style_version_id: z.uuid().optional() }), req.query);
    if (qs.channel_id) assertChannelScope(ctx, qs.channel_id);
    let brandId = qs.brand_id;
    if (qs.channel_id && !brandId) brandId = (await one<{ brand_id: string }>(pool, `select brand_id from channels where id = $1 and workspace_id = $2`, [qs.channel_id, ctx.ws]))?.brand_id;
    const layers = await loadLayersFor(pool, ctx.ws, { brand_id: brandId, channel_id: qs.channel_id, agent_id: qs.agent_id, task_id: qs.task_id, style_version_id: qs.style_version_id });
    const r = resolveLayers(layers);
    return ok(req, reply, { values: r.values, fields: r.fields, violations: r.violations, layers: layers.map((l) => ({ scope: l.scope, label: l.label, locked_fields: l.locked_fields ?? [], field_count: Object.keys(l.values).length })) });
  });

  app.get('/styles/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const s = await one<any>(pool, `select s.*, b.name as brand_name from styles s left join brands b on b.id = s.brand_id where s.id = $1 and s.workspace_id = $2`, [id, ctx.ws]);
    if (!s) throw new DomainError('not_found', 'Phong cách không tồn tại');
    const versions = await q<any>(pool, `select sv.*, u.name as created_by_name from style_versions sv left join users u on u.id = sv.created_by where sv.style_id = $1 order by sv.version_number desc`, [id]);
    const agents = await styleAgentUsage(pool, ctx.ws, id);
    return ok(req, reply, { ...s, versions, agents });
  });

  app.post('/styles/:id/versions', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ base_version_id: z.uuid().optional(), change_note: z.string().max(1000).optional() }), req.body);
    const out = await tx(pool, async (c) => {
      const s = await one(c, `select id from styles where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!s) throw new DomainError('not_found', 'Phong cách không tồn tại');
      const base = await one<any>(c, `select * from style_versions where style_id = $1 and ($2::uuid is null or id = $2) order by version_number desc limit 1`, [id, b.base_version_id ?? null]);
      if (!base) throw new DomainError('not_found', 'Phiên bản gốc không tồn tại');
      const top = await one<any>(c, `select version_number, version_label from style_versions where style_id = $1 order by version_number desc limit 1`, [id]);
      const v = await one<any>(
        c,
        `insert into style_versions (workspace_id, style_id, version_label, version_number, config, locked_fields, asset_refs, status, change_note, hash, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10) returning id, version_label, version_number`,
        [ctx.ws, id, nextLabel(top.version_label), top.version_number + 1, JSON.stringify(base.config), base.locked_fields, base.asset_refs, b.change_note ?? `Bản nháp từ v${base.version_label}`, base.hash, ctx.userId],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'style_version.create', entity_type: 'style_version', entity_id: v.id, after: { base_version_id: base.id }, request_id: req.id });
      return v;
    });
    return ok(req, reply, out, {}, 201);
  });

  app.get('/style-versions', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(z.object({ status: z.string().optional() }), req.query);
    const statuses = qs.status ? qs.status.split(',') : null;
    const rows = await q<any>(
      pool,
      `select sv.id, sv.style_id, s.name as style_name, s.video_type, sv.version_label, sv.version_number, sv.status, sv.released_at
         from style_versions sv join styles s on s.id = sv.style_id
        where sv.workspace_id = $1 and s.archived_at is null and ($2::text[] is null or sv.status = any($2)) order by s.name, sv.version_number desc limit 300`,
      [ctx.ws, statuses],
    );
    return ok(req, reply, rows);
  });

  app.get('/style-versions/compare', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(z.object({ a: z.uuid(), b: z.uuid() }), req.query);
    const rows = await q<any>(pool, `select sv.id, sv.version_label, sv.config, sv.locked_fields, s.name from style_versions sv join styles s on s.id = sv.style_id where sv.workspace_id = $1 and sv.id = any($2)`, [ctx.ws, [qs.a, qs.b]]);
    const a = rows.find((r) => r.id === qs.a);
    const b = rows.find((r) => r.id === qs.b);
    if (!a || !b) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
    const locked = { only_a: (a.locked_fields as string[]).filter((x) => !b.locked_fields.includes(x)), only_b: (b.locked_fields as string[]).filter((x) => !a.locked_fields.includes(x)) };
    return ok(req, reply, { a: { id: a.id, label: `${a.name} v${a.version_label}` }, b: { id: b.id, label: `${b.name} v${b.version_label}` }, diff: diffConfigs(a.config, b.config), locked });
  });

  app.get('/style-versions/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const v = await one<any>(pool, `select sv.*, s.name as style_name from style_versions sv join styles s on s.id = sv.style_id where sv.id = $1 and sv.workspace_id = $2`, [id, ctx.ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
    return ok(req, reply, { ...v, checks: await styleReleaseChecks(pool, ctx.ws, v.config) });
  });

  /* ---------- S12 sửa bản nháp ---------- */
  app.patch('/style-versions/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(patchStyleVersionBody, req.body);
    const out = await tx(pool, async (c) => {
      const v = await one<any>(c, `select * from style_versions where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
      if (!['draft', 'testing'].includes(v.status)) throw new DomainError('business_rule', 'Phiên bản đã phát hành không sửa được; hãy tạo bản nháp mới để không đổi video cũ');
      assertRevision(v, b.expected_revision);
      if (b.config) assertKnownFields(flatten(b.config), 'config');
      const config = b.config ? withDefaults(b.config) : v.config;
      const locked = b.locked_fields ?? v.locked_fields;
      const bad = locked.filter((f: string) => !KNOWN_FIELDS.has(f) && !GROUPS.includes(f));
      if (bad.length) throw new DomainError('validation_failed', 'Trường khoá không hợp lệ', { fieldErrors: { locked_fields: bad.join(', ') } });
      const assetRefs = Object.entries(flatten(config)).filter(([k, val]) => /asset_id$/.test(k) && typeof val === 'string' && /^[0-9a-f-]{36}$/i.test(val)).map(([, val]) => val);
      const row = await one<any>(
        c,
        `update style_versions set config = $3, locked_fields = $4, asset_refs = $5, change_note = coalesce($6, change_note), version_label = coalesce($7, version_label), hash = $8, revision = revision + 1, updated_at = now()
          where id = $1 and workspace_id = $2 returning *`,
        [id, ctx.ws, JSON.stringify(config), locked, assetRefs, b.change_note ?? null, b.version_label ?? null, styleVersionHash(config, locked)],
      );
      if (b.style) {
        await q(c, `update styles set name = coalesce($3, name), video_type = coalesce($4, video_type), description = coalesce($5, description), thumbnail_url = coalesce($6, thumbnail_url), updated_at = now(), revision = revision + 1 where id = $1 and workspace_id = $2`, [v.style_id, ctx.ws, b.style.name ?? null, b.style.video_type ?? null, b.style.description ?? null, b.style.thumbnail_url ?? null]);
      } else await q(c, `update styles set updated_at = now() where id = $1`, [v.style_id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'style_version.update', entity_type: 'style_version', entity_id: id, before: { hash: v.hash }, after: { hash: row.hash, changed_fields: diffConfigs(v.config, config).map((d) => d.field) }, request_id: req.id });
      return row;
    });
    return ok(req, reply, { ...out, checks: await styleReleaseChecks(pool, ctx.ws, out.config) });
  });

  app.post('/style-versions/:id/release', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(idParam, req.params);
    const out = await tx(pool, async (c) => {
      const v = await one<any>(c, `select * from style_versions where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
      assertTransition('version', v.status, 'released');
      const checks = await styleReleaseChecks(c, ctx.ws, v.config);
      const fails = checks.filter((x) => x.status === 'fail');
      if (fails.length) throw new DomainError('business_rule', `Chưa đạt kiểm tra trước phát hành: ${fails.map((f) => f.label).join('; ')}`, { details: { checks } });
      const row = await one<any>(c, `update style_versions set status = 'released', released_at = now(), released_by = $3, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning *`, [id, ctx.ws, ctx.userId]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'style_version.release', entity_type: 'style_version', entity_id: id, before: { status: v.status }, after: { status: 'released', warnings: checks.filter((x) => x.status === 'warn').length }, request_id: req.id });
      await emit(c, ctx.ws, 'style.released', { style_id: v.style_id, style_version_id: id });
      return { ...row, checks };
    });
    return ok(req, reply, out);
  });

  app.post('/style-versions/:id/deprecate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(idParam, req.params);
    const v = await one<any>(pool, `select * from style_versions where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
    assertTransition('version', v.status, 'deprecated');
    await tx(pool, async (c) => {
      await q(c, `update style_versions set status = 'deprecated', revision = revision + 1, updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'style_version.deprecate', entity_type: 'style_version', entity_id: id, request_id: req.id });
    });
    return ok(req, reply, { id, status: 'deprecated' });
  });

  /* ---------- Preview: tác vụ có chi phí, gắn nhãn bản thử ---------- */
  app.post('/style-versions/:id/preview', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const v = await one<any>(pool, `select id, config from style_versions where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!v) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
    const { adapter } = await resolveCapability(pool, ctx.ws, 'render');
    const est = adapter.estimate('render', {});
    const job = await enqueue(pool, { workspace_id: ctx.ws, kind: 'style.preview', payload: { style_version_id: id, user_id: ctx.userId }, max_attempts: 1, correlation_id: req.id });
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'style_version.preview', entity_type: 'style_version', entity_id: id, after: { job_id: job.id, estimate: est }, request_id: req.id });
    return ok(req, reply, { job_id: job.id, estimate: est, label: 'Bản thử (preview), không dùng để đăng', provider: adapter.id, is_mock: adapter.is_mock }, {}, 202);
  });

  app.get('/style-previews/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const j = await one<any>(pool, `select id, status, result, last_error, created_at, updated_at from jobs where id = $1 and workspace_id = $2 and kind = 'style.preview'`, [id, ctx.ws]);
    if (!j) throw new DomainError('not_found', 'Tác vụ preview không tồn tại');
    return ok(req, reply, j);
  });

  /* ---------- Lớp cấu hình kế thừa ---------- */
  app.get('/config-layers/:scope/:scopeId', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const p = parse(z.object({ scope: z.enum(['system', 'brand', 'channel', 'agent', 'task']), scopeId: z.uuid() }), req.params);
    if (p.scope === 'channel') assertChannelScope(ctx, p.scopeId);
    const row = await one<any>(pool, `select * from config_layers where workspace_id = $1 and scope_type = $2 and scope_id = $3`, [ctx.ws, p.scope, p.scopeId]);
    const upper = await upperLayersFor(pool, ctx.ws, p.scope, p.scopeId);
    const lockedAbove = upper.flatMap((l) => (l.locked_fields ?? []).map((f) => ({ field: f, by: l.label ?? l.scope })));
    return ok(req, reply, { layer: row ?? { scope_type: p.scope, scope_id: p.scopeId, values: {}, locked_fields: [], revision: null }, locked_above: lockedAbove });
  });

  app.put('/config-layers/:scope/:scopeId', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const p = parse(z.object({ scope: z.enum(['system', 'brand', 'channel', 'agent', 'task']), scopeId: z.uuid() }), req.params);
    const b = parse(configLayerBody, req.body);
    await permissionForScope(pool, ctx, p.scope, p.scopeId);
    const values = flatten(b.values);
    assertKnownFields(values);
    const upper = await upperLayersFor(pool, ctx.ws, p.scope, p.scopeId);
    assertNoLockedOverride(upper, values);
    const out = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from config_layers where workspace_id = $1 and scope_type = $2 and scope_id = $3 for update`, [ctx.ws, p.scope, p.scopeId]);
      if (cur) assertRevision(cur, b.expected_revision);
      const row = await one<any>(
        c,
        `insert into config_layers (workspace_id, scope_type, scope_id, values, locked_fields, updated_by) values ($1,$2,$3,$4,$5,$6)
         on conflict (workspace_id, scope_type, scope_id) do update set values = excluded.values, locked_fields = excluded.locked_fields, updated_by = excluded.updated_by, revision = config_layers.revision + 1, updated_at = now()
         returning *`,
        [ctx.ws, p.scope, p.scopeId, JSON.stringify(values), b.locked_fields, ctx.userId],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'config_layer.update', entity_type: `config_layer_${p.scope}`, entity_id: p.scopeId, before: cur ? { values: cur.values, locked_fields: cur.locked_fields } : null, after: { values, locked_fields: b.locked_fields }, request_id: req.id });
      return row;
    });
    return ok(req, reply, out);
  });
}
