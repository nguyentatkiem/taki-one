import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createSkillBody, extractSkillBody, listQuery, patchSkillVersionBody, SKILL_TYPES } from '@tva/contracts';
import { assertTransition, audit, DomainError, emit, enqueue, getObject, one, q, resolveCapability, tx, type Pool } from '@tva/domain';
import { requireCtx, requirePermission } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import { skillVersionHash, skillVersionReferences, staticErrors } from '../../../../../packages/domain/src/services/groups/g3-skills';

const idParam = z.object({ id: z.uuid() });

const DEFAULT_INPUT_SCHEMA = { type: 'object', properties: { topic: { type: 'string' }, audience: { type: 'string' } }, required: ['topic'] };
const DEFAULT_OUTPUT_SCHEMA = { type: 'object', properties: { hook: { type: 'string' }, script: { type: 'string' }, cta: { type: 'string' } }, required: ['hook', 'script'] };

export async function loadVersion(pool: Pool, ws: string, id: string) {
  const v = await one<any>(pool, `select sv.*, s.name as skill_name, s.type as skill_type, s.description as skill_description from skill_versions sv join skills s on s.id = sv.skill_id where sv.id = $1 and sv.workspace_id = $2`, [id, ws]);
  if (!v) throw new DomainError('not_found', 'Phiên bản skill không tồn tại');
  return v;
}

export default async function skillRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------- S09 danh sách ---------- */
  app.get('/skills', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(listQuery.extend({ type: z.enum(SKILL_TYPES).optional(), status: z.enum(['draft', 'testing', 'released', 'deprecated']).optional() }), req.query);
    const params: unknown[] = [ctx.ws];
    let where = `s.workspace_id = $1 and s.archived_at is null`;
    if (qs.type) {
      params.push(qs.type);
      where += ` and s.type = $${params.length}`;
    }
    if (qs.q) {
      params.push(`%${qs.q}%`);
      where += ` and (s.name ilike $${params.length} or s.description ilike $${params.length} or u.name ilike $${params.length})`;
    }
    if (qs.status) {
      params.push(qs.status);
      where += ` and lv.status = $${params.length}`;
    }
    const ks = keyset(qs.cursor, qs.limit, params, 's');
    const rows = await q<any>(
      pool,
      `select s.id, s.name, s.type, s.description, s.is_demo, s.created_at, s.updated_at,
              json_build_object('id', u.id, 'name', u.name) as owner,
              lv.id as latest_version_id, lv.version_number as latest_version, lv.status as latest_status,
              rv.id as released_version_id, rv.version_number as released_version,
              (select count(distinct a.id)::int from agents a join agent_config_versions acv on acv.id = a.current_config_version_id
                 where a.workspace_id = s.workspace_id and a.archived_at is null
                   and acv.config->'skill_version_ids' ?| array(select x.id::text from skill_versions x where x.skill_id = s.id)) as agent_count,
              (select json_build_object('status', t.status, 'summary', t.summary, 'finished_at', t.finished_at)
                 from skill_test_runs t where t.skill_version_id = coalesce(rv.id, lv.id) order by t.created_at desc limit 1) as last_test
         from skills s
         left join users u on u.id = s.owner_user_id
         left join lateral (select * from skill_versions where skill_id = s.id and archived_at is null order by version_number desc limit 1) lv on true
         left join lateral (select * from skill_versions where skill_id = s.id and status = 'released' and archived_at is null order by version_number desc limit 1) rv on true
        where ${where}${ks.where}${ks.limitSql}`,
      ks.params,
    );
    const page = ks.finish(rows);
    const total = await one<{ n: number }>(pool, `select count(*)::int n from skills where workspace_id = $1 and archived_at is null`, [ctx.ws]);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor, total: total!.n });
  });

  /* ---------- Tạo skill + bản nháp v1 ---------- */
  app.post('/skills', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const b = parse(createSkillBody, req.body);
    const out = await tx(pool, async (c) => {
      const s = await one<{ id: string }>(c, `insert into skills (workspace_id, name, type, description, owner_user_id) values ($1,$2,$3,$4,$5) returning id`, [ctx.ws, b.name, b.type, b.description ?? null, ctx.userId]);
      const content = {
        input_schema: b.input_schema ?? DEFAULT_INPUT_SCHEMA,
        output_schema: b.output_schema ?? DEFAULT_OUTPUT_SCHEMA,
        instructions: b.instructions ?? '',
        decision_rules: b.decision_rules ?? [],
        required_capabilities: b.required_capabilities ?? [],
        quality_rubric: b.quality_rubric ?? { criteria: [], blocking: [], pass_threshold: 70 },
        test_cases: b.test_cases ?? [],
      };
      const v = await one<{ id: string }>(
        c,
        `insert into skill_versions (workspace_id, skill_id, version_number, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, status, change_note, owner_user_id, hash)
         values ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12,$13) returning id`,
        [ctx.ws, s!.id, JSON.stringify(content.input_schema), JSON.stringify(content.output_schema), content.instructions, JSON.stringify(content.decision_rules), content.required_capabilities, JSON.stringify(content.quality_rubric), JSON.stringify(content.test_cases), JSON.stringify(b.sources ?? []), b.change_note ?? 'Phiên bản đầu tiên', ctx.userId, skillVersionHash(content)],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill.create', entity_type: 'skill', entity_id: s!.id, after: { name: b.name, type: b.type, version_id: v!.id }, request_id: req.id });
      return { id: s!.id, version_id: v!.id };
    });
    return ok(req, reply, out, {}, 201);
  });

  /* ---------- Chi tiết skill (các phiên bản) ---------- */
  app.get('/skills/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const s = await one<any>(pool, `select s.*, json_build_object('id', u.id, 'name', u.name) as owner from skills s left join users u on u.id = s.owner_user_id where s.id = $1 and s.workspace_id = $2`, [id, ctx.ws]);
    if (!s) throw new DomainError('not_found', 'Skill không tồn tại');
    const versions = await q<any>(
      pool,
      `select sv.id, sv.version_number, sv.status, sv.change_note, sv.released_at, sv.created_at, sv.updated_at, sv.revision, sv.hash, sv.base_version_id, sv.archived_at, sv.is_demo,
              (select json_build_object('id', t.id, 'status', t.status, 'summary', t.summary, 'finished_at', t.finished_at) from skill_test_runs t where t.skill_version_id = sv.id order by t.created_at desc limit 1) as last_test,
              (select count(*)::int from agent_config_versions acv join agents a on a.current_config_version_id = acv.id where acv.workspace_id = sv.workspace_id and acv.config->'skill_version_ids' ? sv.id::text) as agents_pinned
         from skill_versions sv where sv.skill_id = $1 and sv.workspace_id = $2 order by sv.version_number desc`,
      [id, ctx.ws],
    );
    const agents = await q<any>(
      pool,
      `select a.id, a.name, a.status, sv.id as version_id, sv.version_number from agents a
         join agent_config_versions acv on acv.id = a.current_config_version_id
         join skill_versions sv on sv.skill_id = $1 and acv.config->'skill_version_ids' ? sv.id::text
        where a.workspace_id = $2 and a.archived_at is null order by a.name`,
      [id, ctx.ws],
    );
    return ok(req, reply, { ...s, versions, agents });
  });

  /* ---------- Nhân bản: identity mới ---------- */
  app.post('/skills/:id/clone', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ name: z.string().trim().min(2).max(100).optional(), version_id: z.uuid().optional() }), req.body);
    const src = await one<any>(
      pool,
      `select sv.*, s.name, s.type, s.description from skill_versions sv join skills s on s.id = sv.skill_id where sv.skill_id = $1 and sv.workspace_id = $2 and ($3::uuid is null or sv.id = $3)
        order by (sv.status = 'released') desc, sv.version_number desc limit 1`,
      [id, ctx.ws, b.version_id ?? null],
    );
    if (!src) throw new DomainError('not_found', 'Skill không tồn tại');
    const out = await tx(pool, async (c) => {
      const s = await one<{ id: string }>(c, `insert into skills (workspace_id, name, type, description, owner_user_id, cloned_from_version_id) values ($1,$2,$3,$4,$5,$6) returning id`, [ctx.ws, b.name ?? `${src.name} (bản sao)`, src.type, src.description, ctx.userId, src.id]);
      const v = await one<{ id: string }>(
        c,
        `insert into skill_versions (workspace_id, skill_id, version_number, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, status, change_note, owner_user_id, hash)
         select workspace_id, $2, 1, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, 'draft', $3, $4, hash from skill_versions where id = $1 returning id`,
        [src.id, s!.id, `Nhân bản từ ${src.name} v${src.version_number}`, ctx.userId],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill.clone', entity_type: 'skill', entity_id: s!.id, after: { from_version_id: src.id }, request_id: req.id });
      return { id: s!.id, version_id: v!.id };
    });
    return ok(req, reply, out, {}, 201);
  });

  /* ---------- Bản nháp mới từ revision gốc ---------- */
  app.post('/skills/:id/versions', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ base_version_id: z.uuid().optional(), change_note: z.string().max(1000).optional() }), req.body);
    const out = await tx(pool, async (c) => {
      const s = await one<{ id: string }>(c, `select id from skills where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!s) throw new DomainError('not_found', 'Skill không tồn tại');
      const base = await one<any>(c, `select * from skill_versions where skill_id = $1 and workspace_id = $2 and ($3::uuid is null or id = $3) order by version_number desc limit 1`, [id, ctx.ws, b.base_version_id ?? null]);
      if (!base) throw new DomainError('not_found', 'Phiên bản gốc không tồn tại');
      const n = await one<{ n: number }>(c, `select coalesce(max(version_number),0)+1 n from skill_versions where skill_id = $1`, [id]);
      const v = await one<{ id: string; version_number: number }>(
        c,
        `insert into skill_versions (workspace_id, skill_id, version_number, base_version_id, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, status, change_note, owner_user_id, hash)
         select workspace_id, skill_id, $2, id, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, 'draft', $3, $4, hash from skill_versions where id = $1
         returning id, version_number`,
        [base.id, n!.n, b.change_note ?? `Bản nháp từ v${base.version_number}`, ctx.userId],
      );
      await q(c, `update skills set updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill_version.create', entity_type: 'skill_version', entity_id: v!.id, after: { base_version_id: base.id, version_number: v!.version_number }, request_id: req.id });
      return v!;
    });
    return ok(req, reply, out, {}, 201);
  });

  /* ---------- Danh sách phiên bản cho form chọn ---------- */
  app.get('/skill-versions', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(z.object({ status: z.string().optional(), type: z.string().optional(), ids: z.string().optional() }), req.query);
    const statuses = qs.status ? qs.status.split(',') : null;
    const ids = qs.ids ? qs.ids.split(',').filter((x) => /^[0-9a-f-]{36}$/i.test(x)) : null;
    const rows = await q<any>(
      pool,
      `select sv.id, sv.skill_id, s.name as skill_name, s.type, sv.version_number, sv.status, sv.released_at, sv.required_capabilities, sv.change_note
         from skill_versions sv join skills s on s.id = sv.skill_id
        where sv.workspace_id = $1 and sv.archived_at is null and s.archived_at is null
          and ($2::text[] is null or sv.status = any($2)) and ($3::text is null or s.type = $3) and ($4::uuid[] is null or sv.id = any($4))
        order by s.name, sv.version_number desc limit 300`,
      [ctx.ws, statuses, qs.type ?? null, ids],
    );
    return ok(req, reply, rows);
  });

  app.get('/skill-versions/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const v = await loadVersion(pool, ctx.ws, id);
    const tests = await q<any>(pool, `select id, status, summary, results, started_at, finished_at, created_at from skill_test_runs where skill_version_id = $1 order by created_at desc limit 10`, [id]);
    const refs = await skillVersionReferences(pool, ctx.ws, id);
    const siblings = await q<any>(pool, `select id, version_number, status from skill_versions where skill_id = $1 order by version_number desc`, [v.skill_id]);
    return ok(req, reply, { ...v, static_errors: staticErrors(v), tests, references: refs, versions: siblings, hash_current: skillVersionHash(v) });
  });

  /* ---------- Sửa bản nháp (giữ nguyên bản đang chạy) ---------- */
  app.patch('/skill-versions/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(patchSkillVersionBody, req.body);
    const out = await tx(pool, async (c) => {
      const v = await one<any>(c, `select * from skill_versions where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Phiên bản skill không tồn tại');
      if (!['draft', 'testing'].includes(v.status)) throw new DomainError('business_rule', 'Chỉ sửa được bản nháp hoặc đang kiểm thử; phiên bản đã phát hành không thay đổi ngầm. Hãy tạo bản nháp mới.');
      assertRevision(v, b.expected_revision);
      const next = {
        input_schema: b.input_schema ?? v.input_schema,
        output_schema: b.output_schema ?? v.output_schema,
        instructions: b.instructions ?? v.instructions,
        decision_rules: b.decision_rules ?? v.decision_rules,
        required_capabilities: b.required_capabilities ?? v.required_capabilities,
        quality_rubric: b.quality_rubric ?? v.quality_rubric,
        test_cases: b.test_cases ?? v.test_cases,
      };
      const hash = skillVersionHash(next);
      const changed = hash !== skillVersionHash(v);
      const row = await one<any>(
        c,
        `update skill_versions set input_schema = $3, output_schema = $4, instructions = $5, decision_rules = $6, required_capabilities = $7, quality_rubric = $8, test_cases = $9,
                sources = coalesce($10, sources), change_note = coalesce($11, change_note), hash = $12,
                status = case when $13 and status = 'testing' then 'draft' else status end, revision = revision + 1, updated_at = now()
          where id = $1 and workspace_id = $2 returning *`,
        [id, ctx.ws, JSON.stringify(next.input_schema), JSON.stringify(next.output_schema), next.instructions, JSON.stringify(next.decision_rules), next.required_capabilities, JSON.stringify(next.quality_rubric), JSON.stringify(next.test_cases), b.sources ? JSON.stringify(b.sources) : null, b.change_note ?? null, hash, changed],
      );
      if (b.name || b.description !== undefined) {
        await q(c, `update skills set name = coalesce($3, name), description = coalesce($4, description), updated_at = now(), revision = revision + 1 where id = $1 and workspace_id = $2`, [v.skill_id, ctx.ws, b.name ?? null, b.description ?? null]);
      } else await q(c, `update skills set updated_at = now() where id = $1`, [v.skill_id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill_version.update', entity_type: 'skill_version', entity_id: id, before: { hash: v.hash, status: v.status }, after: { hash, content_changed: changed }, request_id: req.id });
      return row;
    });
    return ok(req, reply, { ...out, static_errors: staticErrors(out) });
  });

  /* ---------- Chạy bộ kiểm thử bất đồng bộ ---------- */
  app.post('/skill-versions/:id/test', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const out = await tx(pool, async (c) => {
      const v = await one<any>(c, `select * from skill_versions where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Phiên bản skill không tồn tại');
      if (v.status === 'deprecated') throw new DomainError('business_rule', 'Phiên bản đã ngừng dùng');
      if (!Array.isArray(v.test_cases) || !v.test_cases.length) throw new DomainError('business_rule', 'Chưa có mẫu kiểm thử nào', { fieldErrors: { test_cases: 'Thêm ít nhất một mẫu kiểm thử' } });
      if (v.status === 'draft') {
        assertTransition('version', 'draft', 'testing');
        await q(c, `update skill_versions set status = 'testing', updated_at = now() where id = $1`, [id]);
      }
      const tr = await one<{ id: string }>(c, `insert into skill_test_runs (workspace_id, skill_version_id, status, created_by) values ($1,$2,'queued',$3) returning id`, [ctx.ws, id, ctx.userId]);
      const job = await enqueue(c, { workspace_id: ctx.ws, kind: 'skill.test', payload: { test_run_id: tr!.id }, max_attempts: 2, correlation_id: req.id });
      await q(c, `update skill_test_runs set job_id = $2 where id = $1`, [tr!.id, job.id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill_version.test', entity_type: 'skill_version', entity_id: id, after: { test_run_id: tr!.id }, request_id: req.id });
      return { test_run_id: tr!.id, job_id: job.id };
    });
    return ok(req, reply, out, {}, 202);
  });

  app.get('/skill-test-runs/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const r = await one<any>(pool, `select * from skill_test_runs where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!r) throw new DomainError('not_found', 'Lần kiểm thử không tồn tại');
    return ok(req, reply, r);
  });

  /* ---------- Phát hành: chỉ khi schema hợp lệ và mọi test bắt buộc đạt ---------- */
  app.post('/skill-versions/:id/release', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(idParam, req.params);
    const out = await tx(pool, async (c) => {
      const v = await one<any>(c, `select * from skill_versions where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Phiên bản skill không tồn tại');
      assertTransition('version', v.status, 'released');
      const errs = staticErrors(v);
      const schemaErrs = errs.filter((e) => e.startsWith('input_schema') || e.startsWith('output_schema'));
      if (schemaErrs.length) throw new DomainError('business_rule', 'Schema chưa hợp lệ, chưa thể phát hành', { details: { errors: schemaErrs } });
      const last = await one<any>(c, `select status, summary from skill_test_runs where skill_version_id = $1 order by created_at desc limit 1`, [id]);
      if (!last) throw new DomainError('business_rule', 'Chưa chạy kiểm thử; cần chạy và đạt toàn bộ test bắt buộc trước khi phát hành');
      if (last.status !== 'passed') throw new DomainError('business_rule', `Lần kiểm thử gần nhất chưa đạt (${last.summary?.required_passed ?? 0}/${last.summary?.required_total ?? 0} test bắt buộc)`);
      const hash = skillVersionHash(v);
      if (last.summary?.tested_hash && last.summary.tested_hash !== hash) throw new DomainError('business_rule', 'Nội dung đã thay đổi sau lần kiểm thử gần nhất; hãy chạy lại kiểm thử');
      const row = await one<any>(c, `update skill_versions set status = 'released', released_at = now(), released_by = $3, hash = $4, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning *`, [id, ctx.ws, ctx.userId, hash]);
      await q(c, `update skills set updated_at = now() where id = $1`, [v.skill_id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill_version.release', entity_type: 'skill_version', entity_id: id, before: { status: v.status }, after: { status: 'released', hash }, request_id: req.id });
      await emit(c, ctx.ws, 'skill.released', { skill_id: v.skill_id, skill_version_id: id, version_number: v.version_number });
      return row;
    });
    return ok(req, reply, out);
  });

  app.post('/skill-versions/:id/deprecate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(idParam, req.params);
    const out = await tx(pool, async (c) => {
      const v = await one<any>(c, `select * from skill_versions where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Phiên bản skill không tồn tại');
      assertTransition('version', v.status, 'deprecated');
      const refs = await skillVersionReferences(c, ctx.ws, id);
      await q(c, `update skill_versions set status = 'deprecated', revision = revision + 1, updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill_version.deprecate', entity_type: 'skill_version', entity_id: id, after: { references: refs }, request_id: req.id });
      return { id, status: 'deprecated', warning: refs.agent_configs ? `Còn ${refs.agent_configs} cấu hình agent đang khoá phiên bản này; agent vẫn chạy bản cũ tới khi được chuyển` : null };
    });
    return ok(req, reply, out);
  });

  /* ---------- Xoá: không xoá cứng; đang tham chiếu thì chặn ---------- */
  app.delete('/skill-versions/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const v = await loadVersion(pool, ctx.ws, id);
    const refs = await skillVersionReferences(pool, ctx.ws, id);
    if (refs.agent_configs || refs.runs) {
      throw new DomainError('business_rule', `Không thể xoá phiên bản đang được tham chiếu (${refs.agent_configs} cấu hình agent, ${refs.runs} lần chạy). Có thể chuyển sang Ngừng dùng.`, { details: refs });
    }
    if (v.status === 'released') throw new DomainError('business_rule', 'Phiên bản đã phát hành chỉ được chuyển sang Ngừng dùng');
    await tx(pool, async (c) => {
      await q(c, `update skill_versions set archived_at = now(), updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill_version.archive', entity_type: 'skill_version', entity_id: id, request_id: req.id });
    });
    return ok(req, reply, { id, archived: true });
  });

  /* ---------- AI bóc tách tài liệu thành bản nháp ---------- */
  app.post('/skills/extract', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const b = parse(extractSkillBody, req.body);
    const draft = b.draft ?? {};
    const fail = (message: string, code: 'business_rule' | 'capability_missing' | 'provider_unavailable' = 'business_rule') => {
      throw new DomainError(code, message, { details: { draft } });
    };
    let text = b.content ?? '';
    if (b.source_type === 'url') fail('Chưa hỗ trợ đọc URL tự động (tránh truy cập địa chỉ tuỳ ý từ máy chủ). Hãy dán nội dung vào ô văn bản.');
    if (b.source_type === 'document') {
      if (!b.asset_id) fail('Chọn tài liệu trong Kho tài nguyên');
      const a = await one<any>(pool, `select av.storage_key, av.mime, a.rights_status from assets a join asset_versions av on av.id = a.current_version_id where a.id = $1 and a.workspace_id = $2 and a.archived_at is null`, [b.asset_id, ctx.ws]);
      if (!a) fail('Tài liệu không tồn tại trong kho');
      if (a.rights_status === 'restricted' || a.rights_status === 'expired') fail('Tài liệu bị hạn chế quyền sử dụng');
      if (!/^text\/|json|markdown/.test(a.mime ?? '')) fail('Chỉ bóc tách được tài liệu dạng văn bản (txt, md, json)');
      text = (await getObject(a.storage_key)).toString('utf8').slice(0, 60000);
    }
    if (text.trim().length < 30) fail('Nội dung nguồn quá ngắn (cần ít nhất 30 ký tự)');
    let resolved;
    try {
      resolved = await resolveCapability(pool, ctx.ws, 'generate_text');
    } catch (e) {
      fail(`${(e as Error).message}. Bản nháp bạn đã chỉnh vẫn được giữ.`, 'capability_missing');
    }
    const { adapter, connection } = resolved!;
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' }, type: { type: 'string', enum: [...SKILL_TYPES] }, description: { type: 'string' }, instructions: { type: 'string' },
        decision_rules: { type: 'array', items: { type: 'object', properties: { when: { type: 'string' }, then: { type: 'string' } } } },
        input_schema: { type: 'object' }, output_schema: { type: 'object' },
      },
      required: ['name', 'type', 'instructions'],
    };
    const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const mockJson = {
      name: (draft.name as string) || lines[0]?.slice(0, 80) || 'Skill bóc tách',
      type: (draft.type as string) || 'script',
      description: `Bóc tách mô phỏng từ ${lines.length} dòng nguồn`,
      instructions: lines.slice(0, 12).join('\n'),
      decision_rules: lines.filter((l) => /^(nếu|khi)\b/i.test(l)).slice(0, 5).map((l) => ({ when: l, then: 'Áp dụng theo tài liệu nguồn' })),
    };
    try {
      const res = await adapter.invoke(
        'generate_text',
        {
          system: 'Bạn bóc tách quy trình thành skill có cấu trúc. Chỉ dùng thông tin có trong nguồn, không bịa số liệu.',
          prompt: `Mục tiêu: ${b.goal ?? 'tạo skill tái sử dụng'}\n\nNguồn:\n${text}\n\nTrả JSON gồm name, type, description, instructions, decision_rules, input_schema, output_schema.`,
          json_schema: schema,
          ...(adapter.is_mock ? { mock_json: mockJson } : {}),
        },
        { workspace_id: ctx.ws, connection, timeout_ms: 180_000 },
      );
      const extracted = (res.output?.json ?? null) as Record<string, unknown> | null;
      if (!extracted) fail('AI không trả về bản nháp có cấu trúc. Bản nháp bạn đã chỉnh vẫn được giữ.', 'provider_unavailable');
      // trường người dùng đã chỉnh được ưu tiên giữ nguyên
      const merged = { ...extracted, ...Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== '' && v != null)) };
      await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'skill.extract', entity_type: 'skill', after: { source_type: b.source_type, provider: adapter.id, mock: adapter.is_mock }, request_id: req.id });
      return ok(req, reply, { draft: merged, extracted, provider: adapter.id, is_mock: adapter.is_mock, note: adapter.is_mock ? 'Bóc tách MÔ PHỎNG (Demo): không phải kết quả AI thật' : 'Bản nháp do AI bóc tách, cần người kiểm tra lại' });
    } catch (e) {
      if (e instanceof DomainError) throw e;
      fail(`Bóc tách lỗi: ${(e as Error).message}. Bản nháp bạn đã chỉnh vẫn được giữ.`, 'provider_unavailable');
    }
  });
}
