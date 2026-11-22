import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { activationBlockers, agentConfigSchema, CAPABILITIES, createAgentBody, createAgentTypeBody, putAgentConfigBody, agentRunBody, type AgentConfig } from '@tva/contracts';
import {
  assertTransition, audit, capabilityVerified, costSummary, DomainError, emit, hashObject, mockAllowed, one, q, resolveCapability, tx, type Pool, type Db,
} from '@tva/domain';
import { buildRunSnapshot, cancelRun, createRun, requiredCapabilities, type WorkflowGraph } from '@tva/workflows';
import { assertChannelScope, inChannelScope, requireCtx, requirePermission, type Ctx } from '../../context';
import { ok, parse } from '../../http';
import { assertRevision, idempotencyKey, withIdempotency } from '../../idempotency';

const idParam = z.object({ id: z.uuid() });

/** Capability có kết nối đã xác minh trong workspace (mock chỉ tính ở demo/test). */
export async function availableCapabilities(db: Db, ws: string): Promise<string[]> {
  const w = await one<{ is_demo: boolean }>(db, `select is_demo from workspaces where id = $1`, [ws]);
  const conns = await q<any>(db, `select provider, status, capabilities, is_mock from connections where workspace_id = $1 and status = 'connected'`, [ws]);
  const out = new Set<string>();
  for (const c of conns) {
    if (c.is_mock && !mockAllowed(!!w?.is_demo)) continue;
    for (const cap of CAPABILITIES) if (capabilityVerified(c, cap)) out.add(cap);
  }
  return [...out];
}

async function workflowGraph(db: Db, ws: string, workflowVersionId: string | null | undefined): Promise<WorkflowGraph | null> {
  if (!workflowVersionId) return null;
  const w = await one<{ graph: WorkflowGraph }>(db, `select graph from workflow_versions where id = $1 and workspace_id = $2`, [workflowVersionId, ws]);
  return w?.graph ?? null;
}

/** Kiểm tra tham chiếu trong cấu hình đều thuộc workspace; trả lỗi theo trường. */
async function referenceErrors(db: Db, ctx: Ctx, cfg: Partial<AgentConfig>, strict: boolean): Promise<Record<string, string>> {
  const fe: Record<string, string> = {};
  if (cfg.skill_version_ids?.length) {
    const rows = await q<{ id: string; status: string; name: string; version_number: number }>(db, `select sv.id, sv.status, s.name, sv.version_number from skill_versions sv join skills s on s.id = sv.skill_id where sv.workspace_id = $1 and sv.id = any($2) and sv.archived_at is null`, [ctx.ws, cfg.skill_version_ids]);
    if (rows.length !== cfg.skill_version_ids.length) fe.skill_version_ids = 'Có phiên bản skill không tồn tại trong workspace';
    else if (strict) {
      const bad = rows.filter((r) => !['released', 'testing'].includes(r.status));
      if (bad.length) fe.skill_version_ids = `Skill chưa phát hành: ${bad.map((b) => `${b.name} v${b.version_number}`).join(', ')}`;
    }
  }
  if (cfg.style_version_id) {
    const s = await one(db, `select id from style_versions where id = $1 and workspace_id = $2`, [cfg.style_version_id, ctx.ws]);
    if (!s) fe.style_version_id = 'Phiên bản phong cách không tồn tại';
  }
  if (cfg.workflow_version_id) {
    const w = await one(db, `select id from workflow_versions where id = $1 and workspace_id = $2`, [cfg.workflow_version_id, ctx.ws]);
    if (!w) fe.workflow_version_id = 'Workflow không tồn tại';
  }
  if (cfg.target_channels?.length) {
    const rows = await q<{ id: string }>(db, `select id from channels where workspace_id = $1 and id = any($2) and archived_at is null`, [ctx.ws, cfg.target_channels]);
    if (rows.length !== cfg.target_channels.length || cfg.target_channels.some((c) => !inChannelScope(ctx, c))) fe.target_channels = 'Có kênh không tồn tại hoặc ngoài phạm vi của bạn';
  }
  if (cfg.escalation_owner) {
    const m = await one(db, `select 1 from memberships where workspace_id = $1 and user_id = $2`, [ctx.ws, cfg.escalation_owner]);
    if (!m) fe.escalation_owner = 'Người nhận sự cố không phải thành viên workspace';
  }
  if (cfg.approval_policy?.reviewer_ids?.length) {
    const r = await q(db, `select user_id from memberships where workspace_id = $1 and user_id = any($2)`, [ctx.ws, cfg.approval_policy.reviewer_ids]);
    if (r.length !== cfg.approval_policy.reviewer_ids.length) fe['approval_policy.reviewer_ids'] = 'Có người duyệt không thuộc workspace';
  }
  return fe;
}

/** Lý do chặn kích hoạt (đặc tả mục 10): thiếu người nhận sự cố, thiếu công cụ bắt buộc... */
export async function computeBlockers(db: Db, ws: string, agent: { agent_type: string }, rawConfig: unknown) {
  const parsed = agentConfigSchema.safeParse(rawConfig ?? {});
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!parsed.success) {
    for (const i of parsed.error.issues.slice(0, 8)) blockers.push(`Cấu hình chưa hợp lệ: ${i.path.join('.') || 'cấu hình'} (${i.message})`);
    return { blockers, warnings, required: [] as string[], available: [] as string[] };
  }
  const cfg = parsed.data;
  const t = await one<{ required_capabilities: string[] }>(db, `select required_capabilities from agent_types where key = $1 and (workspace_id = $2 or workspace_id is null) order by workspace_id nulls last limit 1`, [agent.agent_type, ws]);
  const graph = await workflowGraph(db, ws, cfg.workflow_version_id);
  const required = [...new Set([...(t?.required_capabilities ?? []), ...(graph ? requiredCapabilities(graph) : [])])];
  const available = await availableCapabilities(db, ws);
  blockers.push(...activationBlockers(cfg, available, required));
  if (cfg.skill_version_ids.length) {
    const sk = await q<any>(db, `select sv.status, s.name, sv.version_number from skill_versions sv join skills s on s.id = sv.skill_id where sv.id = any($1) and sv.workspace_id = $2`, [cfg.skill_version_ids, ws]);
    for (const s of sk) if (s.status !== 'released') blockers.push(`Skill ${s.name} v${s.version_number} chưa phát hành (đang ${s.status})`);
  } else warnings.push('Chưa gắn skill nào');
  if (cfg.style_version_id) {
    const st = await one<any>(db, `select sv.status, sv.version_label, s.name from style_versions sv join styles s on s.id = sv.style_id where sv.id = $1`, [cfg.style_version_id]);
    if (st && st.status !== 'released') blockers.push(`Phong cách ${st.name} v${st.version_label} chưa phát hành`);
  } else warnings.push('Chưa chọn phong cách; dùng mặc định hệ thống');
  if (cfg.mode === 'policy_publish') {
    const pol = await q<any>(db, `select channel_id from publish_policies where workspace_id = $1 and channel_id = any($2) and enabled and revoked_at is null`, [ws, cfg.target_channels]);
    if (pol.length < cfg.target_channels.length) warnings.push('Chế độ xuất bản theo chính sách: có kênh chưa bật chính sách đăng; agent sẽ dừng tại cổng duyệt cho kênh đó');
  }
  return { blockers, warnings, required, available };
}

/** Ước tính chi phí một lần chạy (giả định 4 cảnh cho bước nhân bản). */
export async function estimateRun(db: Db, ws: string, graph: WorkflowGraph) {
  const items: { step: string; capability: string; amount_minor: number; currency: string; basis: string; multiplier: number }[] = [];
  const missing: string[] = [];
  for (const s of graph.steps) {
    if (!s.paid || !s.capability) continue;
    try {
      const { adapter } = await resolveCapability(db, ws, s.capability);
      const e = adapter.estimate(s.capability, {});
      const mult = s.foreach ? 4 : 1;
      items.push({ step: s.label, capability: s.capability, amount_minor: e.amount_minor * mult, currency: e.currency, basis: e.basis + (s.foreach ? ' × 4 cảnh (ước tính)' : ''), multiplier: mult });
    } catch {
      missing.push(s.capability);
    }
  }
  const totals: Record<string, number> = {};
  for (const i of items) totals[i.currency] = (totals[i.currency] ?? 0) + i.amount_minor;
  return { items, totals: Object.entries(totals).map(([currency, amount_minor]) => ({ currency, amount_minor })), missing_capabilities: [...new Set(missing)], is_estimate: true };
}

function defaultConfig(name: string, agentType: string, workflowVersionId: string | null, ownerId: string): Record<string, unknown> {
  return {
    name, agent_type: agentType, mode: 'guided', goal: '', knowledge_refs: [], skill_version_ids: [], style_version_id: null, workflow_version_id: workflowVersionId,
    target_channels: [], trigger: { type: 'manual' }, timezone: 'Asia/Ho_Chi_Minh', concurrency_limit: 1, daily_budget: null, per_task_budget: null,
    approval_policy: { gates: ['video'], reviewer_ids: [], sla_hours: 24 }, retry_policy: { max_retries: 2, backoff: 'exponential' }, escalation_owner: ownerId,
  };
}

async function loadAgent(db: Db, ws: string, id: string) {
  const a = await one<any>(db, `select a.*, acv.config, acv.version_number as config_version, acv.hash as config_hash from agents a left join agent_config_versions acv on acv.id = a.current_config_version_id where a.id = $1 and a.workspace_id = $2`, [id, ws]);
  if (!a) throw new DomainError('not_found', 'Agent không tồn tại');
  return a;
}

function assertAgentScope(ctx: Ctx, a: { config: any }) {
  const ch: string[] = a.config?.target_channels ?? [];
  if (ctx.channelScope != null && ch.length && !ch.some((c) => ctx.channelScope!.includes(c))) throw new DomainError('not_found', 'Agent không tồn tại trong phạm vi của bạn');
}

export default async function agentRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------- S13 danh sách ---------- */
  app.get('/agents', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(z.object({ q: z.string().max(100).optional(), status: z.string().optional(), agent_type: z.string().optional(), channel_id: z.uuid().optional() }), req.query);
    const rows = await q<any>(
      pool,
      `select a.id, a.name, a.agent_type, a.status, a.mode, a.is_demo, a.description, a.updated_at, acv.version_number as config_version, acv.config,
              (select count(*)::int from tasks t where t.agent_id = a.id) as task_count,
              (select count(*)::int from videos v where v.agent_id = a.id and v.stage in ('awaiting_review','done')) as video_count,
              (select count(*)::int from runs r where r.agent_id = a.id and r.status in ('queued','running','cancel_requested')) as active_runs,
              (select coalesce(r.error->'error'->>'message', r.error->>'step_key') from runs r where r.agent_id = a.id and r.status = 'failed' order by r.created_at desc limit 1) as last_error,
              (select max(r.created_at) from runs r where r.agent_id = a.id) as last_run_at,
              (select coalesce(json_agg(x), '[]') from (select currency, sum(case entry_type when 'actual' then amount_minor when 'refunded' then -amount_minor else 0 end)::bigint as actual
                   from cost_ledger where agent_id = a.id group by currency) x) as cost
         from agents a left join agent_config_versions acv on acv.id = a.current_config_version_id
        where a.workspace_id = $1 and a.archived_at is null
          and ($2::text is null or a.name ilike $2) and ($3::text[] is null or a.status = any($3)) and ($4::text is null or a.agent_type = $4)
        order by a.created_at desc limit 200`,
      [ctx.ws, qs.q ? `%${qs.q}%` : null, qs.status ? qs.status.split(',') : null, qs.agent_type ?? null],
    );
    const chIds = [...new Set(rows.flatMap((r) => r.config?.target_channels ?? []))];
    const chs = chIds.length ? await q<any>(pool, `select id, name, platform from channels where workspace_id = $1 and id = any($2)`, [ctx.ws, chIds]) : [];
    const byId = new Map(chs.map((c) => [c.id, c]));
    const out = rows
      .filter((r) => !qs.channel_id || (r.config?.target_channels ?? []).includes(qs.channel_id))
      .filter((r) => ctx.channelScope == null || !(r.config?.target_channels ?? []).length || (r.config.target_channels as string[]).some((c) => ctx.channelScope!.includes(c)))
      .map(({ config, ...r }) => ({ ...r, channels: (config?.target_channels ?? []).map((c: string) => byId.get(c)).filter(Boolean) }));
    const summary = { total: out.length, active: out.filter((r) => r.status === 'active').length, paused: out.filter((r) => r.status === 'paused').length, failing: out.filter((r) => r.last_error).length };
    return ok(req, reply, out, { summary });
  });

  /* ---------- Dữ liệu cho wizard ---------- */
  app.get('/agents/options', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const [types, workflows, skills, styles, channels, members, available] = await Promise.all([
      q<any>(pool, `select key, name, description, required_capabilities, default_workflow_key, is_preset from agent_types where workspace_id is null or workspace_id = $1 order by is_preset desc, name`, [ctx.ws]),
      q<any>(pool, `select id, workflow_key, version_number, graph->>'label' as label, status from workflow_versions where workspace_id = $1 order by workflow_key, version_number desc`, [ctx.ws]),
      q<any>(pool, `select sv.id, s.name, s.type, sv.version_number, sv.status from skill_versions sv join skills s on s.id = sv.skill_id where sv.workspace_id = $1 and sv.archived_at is null and sv.status in ('released','testing') order by s.name, sv.version_number desc`, [ctx.ws]),
      q<any>(pool, `select sv.id, s.name, s.video_type, sv.version_label, sv.status from style_versions sv join styles s on s.id = sv.style_id where sv.workspace_id = $1 and s.archived_at is null and sv.status in ('released','draft','testing') order by s.name, sv.version_number desc`, [ctx.ws]),
      q<any>(pool, `select c.id, c.name, c.platform, c.status, b.name as brand_name from channels c join brands b on b.id = c.brand_id where c.workspace_id = $1 and c.archived_at is null order by b.name, c.name`, [ctx.ws]),
      q<any>(pool, `select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 order by u.name`, [ctx.ws]),
      availableCapabilities(pool, ctx.ws),
    ]);
    return ok(req, reply, { types, workflows, skills, styles, channels: channels.filter((c) => inChannelScope(ctx, c.id)), members, available_capabilities: available });
  });

  app.get('/agent-types', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const rows = await q(pool, `select * from agent_types where workspace_id is null or workspace_id = $1 order by is_preset desc, name`, [ctx.ws]);
    return ok(req, reply, rows);
  });

  app.post('/agent-types', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const b = parse(createAgentTypeBody, req.body);
    const wf = await one(pool, `select id from workflow_versions where workspace_id = $1 and workflow_key = $2`, [ctx.ws, b.default_workflow_key]);
    if (!wf) throw new DomainError('validation_failed', 'Workflow mặc định không tồn tại', { fieldErrors: { default_workflow_key: 'Không tồn tại trong workspace' } });
    const dup = await one(pool, `select 1 from agent_types where key = $1 and (workspace_id is null or workspace_id = $2)`, [b.key, ctx.ws]);
    if (dup) throw new DomainError('conflict', 'Khoá loại agent đã tồn tại', { fieldErrors: { key: 'Đã tồn tại' } });
    const row = await tx(pool, async (c) => {
      const r = await one<any>(c, `insert into agent_types (workspace_id, key, name, description, config_schema, required_capabilities, default_workflow_key, is_preset) values ($1,$2,$3,$4,$5,$6,$7,false) returning *`, [ctx.ws, b.key, b.name, b.description ?? null, JSON.stringify(b.config_schema), b.required_capabilities, b.default_workflow_key]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent_type.create', entity_type: 'agent_type', entity_id: r.id, after: { key: b.key }, request_id: req.id });
      return r;
    });
    return ok(req, reply, row, {}, 201);
  });

  /* ---------- S14 tạo bản nháp ---------- */
  app.post('/agents', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const b = parse(createAgentBody, req.body);
    const t = await one<{ default_workflow_key: string }>(pool, `select default_workflow_key from agent_types where key = $1 and (workspace_id is null or workspace_id = $2) order by workspace_id nulls last limit 1`, [b.agent_type, ctx.ws]);
    if (!t) throw new DomainError('validation_failed', 'Loại agent không tồn tại', { fieldErrors: { agent_type: 'Không tồn tại' } });
    const wf = await one<{ id: string }>(pool, `select id from workflow_versions where workspace_id = $1 and workflow_key = $2 order by version_number desc limit 1`, [ctx.ws, t.default_workflow_key]);
    const cfg = { ...defaultConfig(b.name, b.agent_type, wf?.id ?? null, ctx.userId), ...(b.config ?? {}), name: b.name, agent_type: b.agent_type };
    const fe = await referenceErrors(pool, ctx, cfg as Partial<AgentConfig>, false);
    if (Object.keys(fe).length) throw new DomainError('validation_failed', 'Cấu hình tham chiếu dữ liệu không hợp lệ', { fieldErrors: fe });
    const out = await tx(pool, async (c) => {
      const a = await one<{ id: string }>(c, `insert into agents (workspace_id, name, agent_type, description, status, mode, escalation_owner, created_by) values ($1,$2,$3,$4,'draft','guided',$5,$6) returning id`, [ctx.ws, b.name, b.agent_type, b.description ?? null, (cfg as any).escalation_owner ?? null, ctx.userId]);
      const v = await one<{ id: string }>(c, `insert into agent_config_versions (workspace_id, agent_id, version_number, config, hash, change_note, created_by) values ($1,$2,1,$3,$4,'Bản nháp đầu tiên',$5) returning id`, [ctx.ws, a!.id, JSON.stringify(cfg), hashObject(cfg), ctx.userId]);
      await q(c, `update agents set current_config_version_id = $2 where id = $1`, [a!.id, v!.id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.create', entity_type: 'agent', entity_id: a!.id, after: { name: b.name, agent_type: b.agent_type }, request_id: req.id });
      return { id: a!.id, config_version_id: v!.id };
    });
    return ok(req, reply, out, {}, 201);
  });

  app.get('/agents/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const a = await loadAgent(pool, ctx.ws, id);
    assertAgentScope(ctx, a);
    const versions = await q<any>(pool, `select v.id, v.version_number, v.hash, v.change_note, v.created_at, u.name as created_by_name, v.config->'skill_version_ids' as skill_version_ids, v.config->>'style_version_id' as style_version_id from agent_config_versions v left join users u on u.id = v.created_by where v.agent_id = $1 order by v.version_number desc`, [id]);
    const skills = a.config?.skill_version_ids?.length ? await q<any>(pool, `select sv.id, sv.skill_id, s.name, s.type, sv.version_number, sv.status, (select max(x.version_number) from skill_versions x where x.skill_id = s.id and x.status = 'released') as latest_released from skill_versions sv join skills s on s.id = sv.skill_id where sv.id = any($1) and sv.workspace_id = $2`, [a.config.skill_version_ids, ctx.ws]) : [];
    const style = a.config?.style_version_id ? await one<any>(pool, `select sv.id, s.id as style_id, s.name, sv.version_label, sv.status from style_versions sv join styles s on s.id = sv.style_id where sv.id = $1 and sv.workspace_id = $2`, [a.config.style_version_id, ctx.ws]) : null;
    const channels = a.config?.target_channels?.length ? await q<any>(pool, `select id, name, platform, status from channels where id = any($1) and workspace_id = $2`, [a.config.target_channels, ctx.ws]) : [];
    const runs = await q<any>(pool, `select r.id, r.kind, r.status, r.trigger, r.created_at, r.started_at, r.finished_at, r.agent_config_version_id, t.title as task_title, v.code as video_code, (select sum(amount_minor)::bigint from cost_ledger l where l.run_id = r.id and l.entry_type = 'actual') as cost_minor from runs r left join tasks t on t.id = r.task_id left join videos v on v.id = r.video_id where r.agent_id = $1 order by r.created_at desc limit 20`, [id]);
    const owner = a.escalation_owner ? await one<any>(pool, `select id, name from users where id = $1`, [a.escalation_owner]) : null;
    const check = await computeBlockers(pool, ctx.ws, a, a.config);
    const cost = await costSummary(pool, ctx.ws, { agent_id: id });
    const assignments = await q<any>(pool, `select caa.id, caa.task_type, caa.topic, c.id as channel_id, c.name as channel_name, c.platform from channel_agent_assignments caa join channels c on c.id = caa.channel_id where caa.agent_id = $1 and caa.workspace_id = $2`, [id, ctx.ws]);
    return ok(req, reply, { ...a, versions, skills, style, channels, runs, escalation_owner_user: owner, activation: check, cost, assignments });
  });

  /* ---------- Lưu cấu hình: mỗi lần lưu tạo AgentConfigVersion mới ---------- */
  app.put('/agents/:id/config', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(putAgentConfigBody, req.body);
    const a = await loadAgent(pool, ctx.ws, id);
    assertAgentScope(ctx, a);
    const raw = { ...(a.config ?? {}), ...b.config, agent_type: a.agent_type };
    let cfg: Record<string, unknown> = raw;
    let valid = false;
    const parsed = agentConfigSchema.safeParse(raw);
    if (parsed.success) {
      cfg = parsed.data;
      valid = true;
    } else if (!b.draft) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[i.path.join('.') || 'config'] ??= i.message;
      throw new DomainError('validation_failed', 'Cấu hình chưa hợp lệ', { fieldErrors: fe });
    }
    const fe = await referenceErrors(pool, ctx, cfg as Partial<AgentConfig>, false);
    if (Object.keys(fe).length) throw new DomainError('validation_failed', 'Cấu hình tham chiếu dữ liệu không hợp lệ', { fieldErrors: fe });
    const out = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from agents where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      assertRevision(cur, b.expected_revision);
      const hash = hashObject(cfg);
      if (hash === a.config_hash) return { id, config_version_id: cur.current_config_version_id, unchanged: true, status: cur.status, revision: cur.revision };
      const n = await one<{ n: number }>(c, `select coalesce(max(version_number),0)+1 n from agent_config_versions where agent_id = $1`, [id]);
      const v = await one<{ id: string }>(c, `insert into agent_config_versions (workspace_id, agent_id, version_number, config, hash, change_note, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [ctx.ws, id, n!.n, JSON.stringify(cfg), hash, b.change_note ?? null, ctx.userId]);
      let status = cur.status;
      if (cur.status === 'stopped') status = 'draft';
      if (status === 'draft' && valid) status = 'ready';
      if (status === 'ready' && !valid) status = 'draft';
      const row = await one<any>(
        c,
        `update agents set current_config_version_id = $3, name = $4, mode = $5, escalation_owner = $6, status = $7, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2 returning id, status, revision, current_config_version_id`,
        [id, ctx.ws, v!.id, String((cfg as any).name ?? cur.name), (cfg as any).mode ?? cur.mode, (cfg as any).escalation_owner ?? null, status],
      );
      // ngân sách ngày của agent áp dụng khi reserve chi phí
      const daily = (cfg as any).daily_budget as { amount_minor: number; currency: string } | null | undefined;
      await q(c, `delete from budgets where workspace_id = $1 and scope_type = 'agent' and scope_id = $2 and period = 'daily'`, [ctx.ws, id]);
      if (daily) await q(c, `insert into budgets (workspace_id, scope_type, scope_id, period, limit_minor, currency, updated_by) values ($1,'agent',$2,'daily',$3,$4,$5)`, [ctx.ws, id, daily.amount_minor, daily.currency, ctx.userId]);
      const beforeSkills: string[] = a.config?.skill_version_ids ?? [];
      const afterSkills: string[] = ((cfg as any).skill_version_ids as string[]) ?? [];
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.config_update', entity_type: 'agent', entity_id: id, before: { config_version: a.config_version, hash: a.config_hash }, after: { config_version: n!.n, hash, draft: !valid, change_note: b.change_note }, request_id: req.id });
      if (JSON.stringify([...beforeSkills].sort()) !== JSON.stringify([...afterSkills].sort())) {
        await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.skill_versions_switch', entity_type: 'agent', entity_id: id, before: { skill_version_ids: beforeSkills }, after: { skill_version_ids: afterSkills }, request_id: req.id });
      }
      if ((a.config?.style_version_id ?? null) !== ((cfg as any).style_version_id ?? null)) {
        await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.style_version_switch', entity_type: 'agent', entity_id: id, before: { style_version_id: a.config?.style_version_id ?? null }, after: { style_version_id: (cfg as any).style_version_id ?? null }, request_id: req.id });
      }
      await emit(c, ctx.ws, 'agent.config_updated', { agent_id: id, config_version: n!.n });
      return { ...row, config_version_id: v!.id, config_version: n!.n, valid };
    });
    return ok(req, reply, out);
  });

  /* ---------- Kích hoạt, tạm dừng, tiếp tục, dừng ---------- */
  app.post('/agents/:id/activate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'versions.release');
    const { id } = parse(idParam, req.params);
    const a = await loadAgent(pool, ctx.ws, id);
    assertAgentScope(ctx, a);
    if (ctx.emergencyStop) throw new DomainError('business_rule', 'Hệ thống đang dừng khẩn: không kích hoạt agent');
    const check = await computeBlockers(pool, ctx.ws, a, a.config);
    if (check.blockers.length) throw new DomainError('business_rule', `Chưa thể kích hoạt: ${check.blockers.join('; ')}`, { details: check });
    const out = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select status from agents where id = $1 for update`, [id]);
      let s = cur.status;
      if (s === 'draft') {
        assertTransition('agent', 'draft', 'ready');
        s = 'ready';
      }
      assertTransition('agent', s, 'active');
      await q(c, `update agents set status = 'active', revision = revision + 1, updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.activate', entity_type: 'agent', entity_id: id, before: { status: cur.status }, after: { status: 'active', warnings: check.warnings }, request_id: req.id });
      return { id, status: 'active', warnings: check.warnings };
    });
    return ok(req, reply, out);
  });

  for (const [action, from, to] of [['pause', ['active'], 'paused'], ['resume', ['paused'], 'active']] as const) {
    app.post(`/agents/:id/${action}`, async (req, reply) => {
      const ctx = await requireCtx(pool, req);
      requirePermission(ctx, 'production.run');
      const { id } = parse(idParam, req.params);
      const a = await loadAgent(pool, ctx.ws, id);
      assertAgentScope(ctx, a);
      if (!(from as readonly string[]).includes(a.status)) throw new DomainError('invalid_transition', `Không thể ${action === 'pause' ? 'tạm dừng' : 'tiếp tục'} agent đang ở trạng thái ${a.status}`);
      if (action === 'resume') {
        if (ctx.emergencyStop) throw new DomainError('business_rule', 'Hệ thống đang dừng khẩn');
        const check = await computeBlockers(pool, ctx.ws, a, a.config);
        if (check.blockers.length) throw new DomainError('business_rule', `Chưa thể tiếp tục: ${check.blockers.join('; ')}`, { details: check });
      }
      await tx(pool, async (c) => {
        await q(c, `update agents set status = $2, revision = revision + 1, updated_at = now() where id = $1`, [id, to]);
        await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: `agent.${action}`, entity_type: 'agent', entity_id: id, before: { status: a.status }, after: { status: to }, request_id: req.id });
      });
      return ok(req, reply, { id, status: to, note: action === 'pause' ? 'Agent ngừng nhận việc mới; bước đang chạy được kết thúc' : undefined });
    });
  }

  app.post('/agents/:id/stop', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const a = await loadAgent(pool, ctx.ws, id);
    assertAgentScope(ctx, a);
    assertTransition('agent', a.status, 'stopped');
    await tx(pool, async (c) => {
      await q(c, `update agents set status = 'stopped', revision = revision + 1, updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'agent.stop', entity_type: 'agent', entity_id: id, before: { status: a.status }, after: { status: 'stopped' }, request_id: req.id });
    });
    const active = await q<{ id: string }>(pool, `select id from runs where agent_id = $1 and workspace_id = $2 and status in ('queued','running')`, [id, ctx.ws]);
    let requested = 0;
    for (const r of active) {
      await cancelRun(pool, ctx.ws, r.id, ctx.userId, req.id);
      requested++;
    }
    return ok(req, reply, { id, status: 'stopped', cancel_requested: requested, note: 'Đã yêu cầu huỷ các lần chạy đang hoạt động. Video đã đăng ngoài nền tảng không tự được gỡ.' });
  });

  /* ---------- Chạy thử và chạy sản xuất ---------- */
  app.get('/agents/:id/estimate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const a = await loadAgent(pool, ctx.ws, id);
    const graph = await workflowGraph(pool, ctx.ws, a.config?.workflow_version_id);
    if (!graph) throw new DomainError('business_rule', 'Agent chưa có workflow');
    return ok(req, reply, await estimateRun(pool, ctx.ws, graph));
  });

  const startRun = async (ctx: Ctx, id: string, body: z.infer<typeof agentRunBody>, kind: 'test' | 'production', requestId: string) => {
    const a = await loadAgent(pool, ctx.ws, id);
    assertAgentScope(ctx, a);
    const parsed = agentConfigSchema.safeParse(a.config ?? {});
    if (!parsed.success) throw new DomainError('business_rule', 'Cấu hình agent chưa đủ để chạy; hoàn tất thiết lập trước', { details: { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) } });
    if (kind === 'production' && a.status !== 'active') throw new DomainError('business_rule', a.status === 'paused' ? 'Agent đang tạm dừng, không nhận việc mới' : 'Agent chưa kích hoạt; dùng Chạy thử hoặc kích hoạt trước');
    if (kind === 'test' && ['stopped', 'paused'].includes(a.status)) throw new DomainError('business_rule', 'Agent đang tạm dừng hoặc đã dừng');
    if (body.channel_id) assertChannelScope(ctx, body.channel_id);
    let task: any = null;
    if (body.task_id) {
      task = await one<any>(pool, `select * from tasks where id = $1 and workspace_id = $2`, [body.task_id, ctx.ws]);
      if (!task) throw new DomainError('not_found', 'Nhiệm vụ không tồn tại');
      for (const c of task.channel_ids ?? []) assertChannelScope(ctx, c);
      if (task.agent_id && task.agent_id !== id) throw new DomainError('business_rule', 'Nhiệm vụ đã giao cho agent khác');
      const busy = await one(pool, `select id from runs where task_id = $1 and status in ('queued','running','cancel_requested')`, [task.id]);
      if (busy) throw new DomainError('conflict', 'Nhiệm vụ đang có lần chạy chưa kết thúc');
      if (['completed', 'canceled', 'cancel_requested'].includes(task.status)) throw new DomainError('business_rule', 'Nhiệm vụ đã kết thúc hoặc đang huỷ');
    }
    if (body.video_id) {
      const v = await one<any>(pool, `select id, channel_id from videos where id = $1 and workspace_id = $2`, [body.video_id, ctx.ws]);
      if (!v) throw new DomainError('not_found', 'Video không tồn tại');
      assertChannelScope(ctx, v.channel_id);
    }
    if (kind === 'production') {
      const running = await one<{ n: number }>(pool, `select count(*)::int n from runs where agent_id = $1 and status in ('queued','running','cancel_requested') and kind = 'production'`, [id]);
      if (running!.n >= parsed.data.concurrency_limit) throw new DomainError('business_rule', `Agent đã chạy đủ ${parsed.data.concurrency_limit} tác vụ song song; chờ lần chạy hiện tại xong hoặc tăng giới hạn`);
    }
    const snap = await buildRunSnapshot(pool, ctx.ws, { agent_id: id, task_id: body.task_id ?? null, video_id: body.video_id ?? null, channel_id: body.channel_id ?? null, brief: body.brief ?? null });
    if (task && !task.agent_id) await q(pool, `update tasks set agent_id = $2, updated_at = now() where id = $1`, [task.id, id]);
    // ngân sách mỗi tác vụ: nhiệm vụ chưa đặt ngân sách thì lấy theo cấu hình agent
    const perTask = parsed.data.per_task_budget;
    if (task && task.budget_minor == null && perTask) await q(pool, `update tasks set budget_minor = $2, currency = $3, updated_at = now() where id = $1`, [task.id, perTask.amount_minor, perTask.currency]);
    const run = await createRun(pool, {
      workspace_id: ctx.ws, kind, task_id: body.task_id ?? null, agent_id: id, video_id: body.video_id ?? null, agent_config_version_id: snap.agent_config_version_id,
      graph: snap.graph, config_snapshot: snap.config_snapshot, created_by: ctx.userId, trigger: kind === 'test' ? 'test' : 'manual', is_demo: ctx.wsIsDemo, request_id: requestId,
    });
    const estimate = await estimateRun(pool, ctx.ws, snap.graph);
    return { run_id: run.id, status: run.status, kind, agent_config_version_id: snap.agent_config_version_id, estimate };
  };

  app.post('/agents/:id/test-run', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const body = parse(agentRunBody, req.body);
    return ok(req, reply, await startRun(ctx, id, body, 'test', req.id), {}, 202);
  });

  app.post('/agents/:id/runs', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const body = parse(agentRunBody, req.body);
    const key = idempotencyKey(req, false);
    if (key) {
      // khoá chống gửi lặp: cùng khoá trả về đúng lần chạy đã tạo
      const prev = await one<{ response: any }>(pool, `select response from idempotency_keys where workspace_id = $1 and scope = 'agent.run' and key = $2`, [ctx.ws, key]);
      if (prev) return ok(req, reply, prev.response, { replayed: true }, 202);
      const out = await startRun(ctx, id, body, 'production', req.id);
      await withIdempotency(pool, ctx.ws, 'agent.run', key, async () => out);
      return ok(req, reply, out, {}, 202);
    }
    return ok(req, reply, await startRun(ctx, id, body, 'production', req.id), {}, 202);
  });
}
