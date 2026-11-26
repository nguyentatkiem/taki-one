/**
 * M30 AI Agent và tự động hoá (đặc tả mục 14, 20; AC30).
 * - Định nghĩa: nhiệm vụ, trigger, điều kiện, công cụ, quyền dữ liệu, giới hạn chi phí/quota/timeout/retry, phiên bản, người chịu trách nhiệm.
 * - Quy trình: đề xuất (agent.propose) → duyệt nghiệp vụ (agent.approve, không tự duyệt đề xuất của mình) → cấu hình kỹ thuật
 *   (agent.configure) → chạy bộ đánh giá golden set cho ĐÚNG phiên bản → bật. Đổi phiên bản/công cụ → tắt, phải đánh giá lại.
 * - Chạy thử trên dữ liệu mô phỏng (is_dry_run, không tác dụng thật). Chạy thật theo bước (ai_runs.steps), mỗi bước một job:
 *   kiểm tra Dừng, quyền công cụ, ngân sách, ACL của người kích hoạt TẠI LÚC CHẠY trước mỗi bước.
 * - Nút Dừng: automation_freezes (agent/tenant) + stop_requested; bước chưa chạy bị dừng, bước đã chạy được ghi nhận;
 *   chạy lại cùng run_key tiếp tục các bước còn lại, tác dụng đã hoàn tất không lặp (id bản nháp tất định, ON CONFLICT).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_FORBIDDEN_TOOLS, DomainError, type AiOutput } from "@taki/contracts";
import { AGENT_TOOLS, AI_MODEL_DEMO, GOLDEN_SET_VERSION, answerQuestion, estimateCost, planAgent, runAgentTarget, runGoldenSet, sampleBundle, type PlannedStep } from "@taki/ai";
import { localToUtc, newId } from "@taki/domain";
import { enqueueJob, registerJobHandler, type RuntimeDeps } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, isFrozen, membersLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import { realtime } from "../../realtime";
import { TOOL_FOR_KIND } from "./g7-assistant";
import { loadBundle, memberCtx, openAlert, redactOutput, readableIds, runCode } from "./g7-shared";

export interface RunStep extends PlannedStep {
  status: "pending" | "done" | "skipped" | "stopped" | "denied" | "failed";
  started_at: string | null;
  finished_at: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  cost_vnd: number;
  attempt: number;
}

const FINAL = ["succeeded", "stopped", "blocked", "failed"];
const BUSINESS_FIELDS = ["name", "description", "trigger", "conditions", "inputs", "allowed_data", "output_quality", "monthly_budget_vnd", "owner_member_id"] as const;
const STATUS_LABEL: Record<string, string> = { draft: "Chờ duyệt nghiệp vụ", testing: "Thử nghiệm", enabled: "Đang bật", disabled: "Đang tắt" };
const TRIGGER_LABEL: Record<string, string> = { user_question: "Người dùng hỏi trên Trợ lý AI", lead_ready: "Lead mới đủ liên hệ", user_request: "Sales yêu cầu", activity_done: "Hoạt động hoàn thành có transcript hợp lệ", schedule_weekly: "Theo lịch hằng tuần", opportunity_won: "Cơ hội chốt thắng", manual: "Chạy tay" };
const ALLOWED_TOOL_KEYS = Object.keys(AGENT_TOOLS);

const zReason = z.string().trim().min(5, "Ghi lý do (tối thiểu 5 ký tự)").max(500);
const zPropose = z.strictObject({
  reason: zReason,
  changes: z.strictObject({
    name: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().min(10).max(1000).optional(),
    trigger: z.string().trim().min(2).max(60).optional(),
    conditions: z.record(z.string(), z.unknown()).optional(),
    inputs: z.array(z.string().max(120)).max(12).optional(),
    allowed_data: z.array(z.enum(["lead", "customer", "contact", "opportunity", "activity", "message", "quote", "product", "handoff", "payment", "report"])).max(11).optional(),
    output_quality: z.string().trim().max(500).optional(),
    monthly_budget_vnd: z.string().regex(/^\d{1,12}$/, "Số tiền nguyên VND").optional(),
    owner_member_id: z.string().max(80).optional(),
    enable_request: z.boolean().optional()
  })
});
const zApprove = z.strictObject({ expected_version: z.number().int(), decision: z.enum(["approved", "rejected"]).default("approved"), reason: zReason });
const zConfigure = z.strictObject({
  expected_version: z.number().int(),
  reason: zReason,
  tools: z.array(z.string().max(60)).max(10).optional(),
  daily_quota: z.number().int().min(1).max(10_000).nullable().optional(),
  timeout_seconds: z.number().int().min(5).max(600).optional(),
  max_retries: z.number().int().min(0).max(5).optional(),
  agent_version: z.string().trim().regex(/^v\d+(\.\d+){0,2}$/, "Dạng v1.2").optional()
});
const zToggle = z.strictObject({ expected_version: z.number().int(), reason: zReason });
const zRun = z.strictObject({ run_key: z.string().trim().regex(/^[\w:.-]{4,80}$/, "Khoá chạy 4-80 ký tự") });
const zStop = z.strictObject({ reason: zReason, scope: z.enum(["agent", "tenant", "run"]).default("agent") });
const zFreeze = z.strictObject({ scope_type: z.enum(["tenant", "agent"]), scope_id: z.string().max(80).nullable().optional(), reason: zReason });

function startOfToday(ctx: { today(): string; member: { timezone: string }; tenant: { timezone: string } }): string {
  return new Date(localToUtc(ctx.today(), "00:00", ctx.member.timezone || ctx.tenant.timezone)).toISOString();
}

async function loadAgent(ctx: Ctx, id: string) {
  const a = (await ctx.q("SELECT * FROM ai_agents WHERE id = $1", [id]))[0];
  if (!a) throw new DomainError("NOT_FOUND");
  return a;
}

function evalOk(a: Record<string, any>): { ok: boolean; reason: string | null } {
  const e = a.last_eval;
  if (!e) return { ok: false, reason: "Chưa chạy bộ đánh giá golden set" };
  if (e.agent_version !== a.agent_version) return { ok: false, reason: `Bộ đánh giá gần nhất cho ${e.agent_version}, phiên bản hiện tại ${a.agent_version}: cần chạy lại` };
  if (Number(e.permission_errors) !== 0) return { ok: false, reason: `Còn ${e.permission_errors} lỗi quyền trong bộ đánh giá (phải bằng 0)` };
  if (Number(e.passed) / Math.max(1, Number(e.cases_total)) < 0.95) return { ok: false, reason: `Tỷ lệ đạt ${e.passed}/${e.cases_total} chưa đủ 95%` };
  return { ok: true, reason: null };
}

function enableBlockers(a: Record<string, any>, frozen: { frozen: boolean; reason: string | null }): string[] {
  const out: string[] = [];
  if (!a.approved_by) out.push("Chưa được duyệt nghiệp vụ");
  if (!a.configured_by) out.push("Chưa cấu hình kỹ thuật");
  if (a.pending_change) out.push("Có thay đổi đang chờ duyệt");
  const e = evalOk(a);
  if (!e.ok && e.reason) out.push(e.reason);
  if (frozen.frozen) out.push(`Tự động hoá đang dừng: ${frozen.reason}`);
  return out;
}

async function usage(ctx: Ctx, agentIds: string[]) {
  if (!agentIds.length) return new Map<string, { runs_today: number; cost_month: string; runs_total: number }>();
  const month = `${ctx.nowIso().slice(0, 7)}-01T00:00:00Z`;
  const rows = await ctx.q("SELECT agent_id, count(*) FILTER (WHERE created_at >= $2 AND is_dry_run = false)::int AS runs_today, COALESCE(sum(cost_vnd) FILTER (WHERE created_at >= $3), 0)::text AS cost_month, count(*)::int AS runs_total FROM ai_runs WHERE agent_id = ANY($1) GROUP BY agent_id", [agentIds, startOfToday(ctx), month]);
  return new Map(rows.map((r) => [r.agent_id, { runs_today: r.runs_today, cost_month: money(r.cost_month) ?? "0", runs_total: r.runs_total }]));
}

function agentView(a: Record<string, any>, extra: { usage?: { runs_today: number; cost_month: string; runs_total: number }; frozen: { frozen: boolean; reason: string | null; freeze_id: string | null }; people: Map<string, any> }) {
  const lite = (id: string | null) => (id ? extra.people.get(id) ?? { id, display_name: id } : null);
  const blockers = enableBlockers(a, extra.frozen);
  return {
    id: a.id,
    key: a.key,
    name: a.name,
    description: a.description,
    agent_version: a.agent_version,
    status: a.status,
    status_label: STATUS_LABEL[a.status] ?? a.status,
    enabled: a.enabled,
    trigger: a.trigger,
    trigger_label: TRIGGER_LABEL[a.trigger] ?? a.trigger,
    conditions: a.conditions ?? {},
    inputs: a.inputs ?? [],
    allowed_data: a.allowed_data ?? [],
    tools: (a.tools ?? []).map((t: string) => ({ key: t, label: (AGENT_TOOLS as Record<string, string>)[t] ?? t })),
    output_quality: a.output_quality,
    limits: { monthly_budget_vnd: money(a.monthly_budget_vnd), daily_quota: a.daily_quota, timeout_seconds: a.timeout_seconds, max_retries: a.max_retries },
    usage: extra.usage ?? { runs_today: 0, cost_month: "0", runs_total: 0 },
    owner: lite(a.owner_member_id),
    workflow: {
      proposed_by: lite(a.proposed_by),
      approved_by: lite(a.approved_by),
      approved_at: iso(a.approved_at),
      configured_by: lite(a.configured_by),
      configured_at: iso(a.configured_at),
      pending_change: a.pending_change ? { ...a.pending_change, proposed_by: lite(a.pending_change.proposed_by) } : null
    },
    last_eval: a.last_eval ?? null,
    eval_ok: evalOk(a),
    enable_blockers: blockers,
    frozen: extra.frozen,
    updated_at: iso(a.updated_at),
    version: a.version
  };
}

/** Lần chạy hiển thị cho người xem: nội dung AI lọc theo quyền hiện tại; nhãn bước của bản ghi ngoài quyền bị ẩn. */
async function runView(ctx: Ctx, r: Record<string, any>, people: Map<string, any>, full = false) {
  const steps: RunStep[] = Array.isArray(r.steps) ? r.steps : [];
  const targets = steps.filter((s) => s.target_type && s.target_id);
  const byType = new Map<string, string[]>();
  for (const s of targets) byType.set(s.target_type!, [...(byType.get(s.target_type!) ?? []), s.target_id!]);
  const ok = new Set<string>();
  if (!r.is_dry_run) for (const [t, ids] of byType) for (const id of await readableIds(ctx, t as any, ids)) ok.add(`${t}:${id}`);
  const visibleStep = (s: RunStep) => r.is_dry_run || !s.target_type || ok.has(`${s.target_type}:${s.target_id}`);
  const out = full ? await redactOutput(ctx, r.output) : null;
  const done = steps.filter((s) => s.status === "done").length;
  return {
    id: r.id,
    code: runCode(r.id),
    agent_id: r.agent_id,
    agent_key: r.agent_key,
    agent_version: r.agent_version,
    kind: r.kind,
    title: r.title,
    trigger: r.trigger,
    is_dry_run: r.is_dry_run,
    status: r.status,
    output_status: (r.output as AiOutput | null)?.status ?? null,
    progress: r.progress,
    error: r.error,
    cost_vnd: money(r.cost_vnd),
    tokens: r.tokens,
    delegated_by: r.delegated_by ? people.get(r.delegated_by) ?? { id: r.delegated_by, display_name: r.delegated_by } : null,
    mine: r.delegated_by === ctx.member.id,
    stop_requested_at: iso(r.stop_requested_at),
    stop_requested_by: r.stop_requested_by ? people.get(r.stop_requested_by) ?? null : null,
    started_at: iso(r.started_at),
    finished_at: iso(r.finished_at),
    created_at: iso(r.created_at),
    steps_done: done,
    steps_total: steps.length,
    steps: full ? steps.map((s, i) => (visibleStep(s) ? s : { ...s, key: `hidden:${i}`, label: "Bước trên bản ghi ngoài phạm vi đọc của bạn", target_id: null, result: s.result ? { hidden: true } : null })) : undefined,
    tool_calls: full ? r.tool_calls : undefined,
    output: full ? out?.output ?? null : undefined,
    retries: Number(r.scope?.retry_count ?? 0)
  };
}

async function peopleFor(ctx: Ctx, rows: Record<string, any>[]) {
  return membersLite(ctx, rows.flatMap((r) => [r.owner_member_id, r.proposed_by, r.approved_by, r.configured_by, r.pending_change?.proposed_by, r.delegated_by, r.stop_requested_by, r.frozen_by, r.unfrozen_by, r.run_by]));
}

// ---------------------------------------------------------------- Thực thi bước (job nền)

async function activeFreeze(db: RuntimeDeps["db"], tenant: string, agentId: string | null): Promise<{ id: string; reason: string } | null> {
  return (await db.tq<{ id: string; reason: string }>(tenant, "SELECT id, reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'agent' AND scope_id = $1)) ORDER BY frozen_at DESC LIMIT 1", [agentId ?? ""]))[0] ?? null;
}

async function finishRun(q: Queryable, run: Record<string, any>, steps: RunStep[], status: string, now: string, error: string | null, extra: { tool_calls?: unknown[] } = {}) {
  const done = steps.filter((s) => s.status === "done").length;
  await q.query("UPDATE ai_runs SET status = $2, steps = $3, error = $4, finished_at = $5, progress = $6, duration_ms = GREATEST(0, (EXTRACT(EPOCH FROM ($5::timestamptz - COALESCE(started_at, created_at))) * 1000)::int), tool_calls = COALESCE($7::jsonb, tool_calls) WHERE id = $1", [run.id, status, JSON.stringify(steps), error, now, steps.length ? Math.round((done / steps.length) * 100) : 100, extra.tool_calls ? JSON.stringify(extra.tool_calls) : null]);
}

function stopRemaining(steps: RunStep[], reason: string) {
  for (const s of steps) if (s.status === "pending") { s.status = "stopped"; s.error = reason; }
}

async function processStep(deps: RuntimeDeps, tenant: string, runId: string): Promise<void> {
  const db = deps.db;
  const now = deps.clock.nowIso();
  const run = (await db.tq(tenant, "SELECT * FROM ai_runs WHERE id = $1", [runId]))[0];
  if (!run || FINAL.includes(run.status)) return;
  const steps: RunStep[] = Array.isArray(run.steps) ? run.steps : [];
  const agent = run.agent_id ? (await db.tq(tenant, "SELECT * FROM ai_agents WHERE id = $1", [run.agent_id]))[0] : null;
  const freeze = await activeFreeze(db, tenant, run.agent_id);
  const toolCalls: any[] = Array.isArray(run.tool_calls) ? run.tool_calls : [];
  // 1) Dừng: bước chưa chạy bị dừng, bước đã chạy giữ nguyên
  if (run.stop_requested_at || freeze) {
    const reason = freeze ? `Dừng theo yêu cầu: ${freeze.reason}` : "Dừng theo yêu cầu";
    stopRemaining(steps, "Dừng theo yêu cầu trước khi chạy bước này");
    await db.tenantTx(tenant, (q) => finishRun(q, run, steps, "stopped", now, reason));
    return;
  }
  const idx = steps.findIndex((s) => s.status === "pending");
  if (idx < 0) {
    await db.tenantTx(tenant, (q) => finishRun(q, run, steps, "succeeded", now, null));
    return;
  }
  if (!agent || (!run.is_dry_run && !agent.enabled)) {
    stopRemaining(steps, "Agent đã tắt");
    await db.tenantTx(tenant, (q) => finishRun(q, run, steps, "stopped", now, "Agent đã tắt trước khi chạy bước này"));
    return;
  }
  const s = steps[idx];
  // 2) Quyền công cụ: ngoài danh sách được phép hoặc thuộc nhóm cấm → TOOL_DENIED, dừng
  if ((AI_FORBIDDEN_TOOLS as readonly string[]).includes(s.tool) || !(agent.tools ?? []).includes(s.tool)) {
    s.status = "denied";
    s.error = `TOOL_DENIED: công cụ ${s.tool} nằm ngoài danh sách được phép của agent`;
    s.finished_at = now;
    stopRemaining(steps, "Không chạy vì bước trước bị chặn quyền");
    await db.tenantTx(tenant, async (q) => {
      await finishRun(q, run, steps, "blocked", now, `TOOL_DENIED: Công cụ ${s.tool} nằm ngoài danh sách được phép của agent`, { tool_calls: [...toolCalls, { tool: s.tool, result: "denied", code: "TOOL_DENIED", at: now }] });
      await openAlert(q, { tenant_id: tenant, now }, { kind: "ai_tool_denied", severity: "medium", detail: `Agent ${agent.name} bị chặn khi dùng công cụ ${s.tool}`, object_type: "ai_run", object_id: run.id });
    });
    return;
  }
  // 3) Ngân sách (agent + doanh nghiệp) trước khi chạy
  const est = estimateCost(1600);
  const month = now.slice(0, 7);
  const used = Number((await db.tq<{ s: string }>(tenant, "SELECT COALESCE(sum(cost_vnd), 0)::text AS s FROM ai_runs WHERE agent_id = $1 AND created_at >= $2", [agent.id, `${month}-01T00:00:00Z`]))[0]?.s ?? 0);
  const tb = (await db.tq<{ limit_vnd: string; spent_vnd: string }>(tenant, "SELECT limit_vnd::text AS limit_vnd, spent_vnd::text AS spent_vnd FROM ai_budgets WHERE month = $1", [month]))[0];
  const overAgent = agent.monthly_budget_vnd !== null && used + est.cost_vnd > Number(agent.monthly_budget_vnd);
  const overTenant = tb && Number(tb.spent_vnd) + est.cost_vnd > Number(tb.limit_vnd);
  if (overAgent || overTenant) {
    stopRemaining(steps, "Không chạy vì vượt ngân sách");
    await db.tenantTx(tenant, async (q) => {
      await finishRun(q, run, steps, "blocked", now, `BUDGET_EXCEEDED: ${overAgent ? "Agent đã dùng hết hạn mức chi phí tháng" : "Doanh nghiệp đã hết hạn mức chi phí AI tháng"}`, { tool_calls: [...toolCalls, { tool: s.tool, result: "denied", code: "BUDGET_EXCEEDED", at: now }] });
      await openAlert(q, { tenant_id: tenant, now }, { kind: "agent_budget", severity: "medium", detail: `Agent ${agent.name} dừng vì vượt ngân sách`, object_type: "ai_agent", object_id: agent.id });
    });
    return;
  }
  // 4) Quá thời gian chạy (timeout tổng = timeout_seconds × số bước)
  const started = Date.parse(iso(run.started_at) ?? iso(run.created_at) ?? now);
  if (Date.parse(now) - started > Number(agent.timeout_seconds) * 1000 * Math.max(1, steps.length)) {
    s.status = "failed";
    s.error = "Quá thời gian chạy cho phép";
    stopRemaining(steps, "Không chạy vì lần chạy quá thời gian");
    await db.tenantTx(tenant, (q) => finishRun(q, run, steps, "failed", now, "Quá thời gian chạy (timeout)"));
    return;
  }
  // 5) ACL của người kích hoạt TẠI LÚC CHẠY
  let ctx: Ctx;
  try {
    ctx = await memberCtx(deps, tenant, run.delegated_by, `run_${run.id}`);
  } catch {
    stopRemaining(steps, "Người kích hoạt không còn quyền");
    await db.tenantTx(tenant, (q) => finishRun(q, run, steps, "blocked", now, "Người kích hoạt không còn quyền trong doanh nghiệp (ACL kiểm tra tại lúc chạy)"));
    return;
  }
  const draftRows: Record<string, any>[] = [];
  let output: AiOutput | null = null;
  s.started_at = now;
  s.attempt = (s.attempt ?? 0) + 1;
  if (s.tool === "crm.read") {
    const b = await loadBundle(ctx);
    s.result = { records: b.opportunities.length + b.leads.length + b.customers.length + b.activities.length, scope: ctx.scope };
  } else if (s.tool === "create_draft") {
    const b = await loadBundle(ctx);
    const visible = !s.target_id || (s.target_type === "opportunity" ? b.opportunities.some((o) => o.id === s.target_id) : s.target_type === "lead" ? b.leads.some((l) => l.id === s.target_id) : b.customers.some((c) => c.id === s.target_id));
    if (!visible) {
      s.status = "skipped";
      s.error = "Bản ghi đích không còn trong phạm vi quyền của người kích hoạt tại lúc chạy";
    } else {
      output = runAgentTarget(agent.key, b, s);
      output.proposals.forEach((p, k) => {
        draftRows.push({ id: `aid_${run.id.replace(/^air_/, "")}_${idx}_${k}`, kind: p.kind, target_type: p.target_type, target_id: p.target_id, payload: { ...p, tool: TOOL_FOR_KIND[p.kind], proposal_index: k, agent_key: agent.key }, source_ids: p.source_ids });
      });
      s.result = { output_status: output.status, draft_ids: draftRows.map((d) => d.id) };
    }
  } else if (s.tool === "notify_owner") {
    const n = steps.filter((x) => x.status === "done" && Array.isArray(x.result?.draft_ids)).reduce((a, x) => a + (x.result!.draft_ids as string[]).length, 0);
    s.result = { drafts: n };
  }
  if (s.status === "pending") s.status = "done";
  s.finished_at = now;
  s.cost_vnd = s.status === "done" ? est.cost_vnd : 0;
  const pendingLeft = steps.some((x) => x.status === "pending");
  const retry = Number(run.scope?.retry_count ?? 0);
  await db.tenantTx(tenant, async (q) => {
    for (const d of draftRows) {
      await q.query("INSERT INTO ai_drafts (id, tenant_id, run_id, kind, target_type, target_id, payload, source_ids, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,1) ON CONFLICT (id) DO NOTHING", [d.id, tenant, run.id, d.kind, d.target_type, d.target_id, JSON.stringify(d.payload), d.source_ids, run.delegated_by, now]);
    }
    if (s.tool === "notify_owner") {
      await notify(q, { tenant_id: tenant, member_ids: [run.delegated_by], kind: "ai_run", title: `${agent.name} đã chạy xong`, body: `${(s.result?.drafts as number) ?? 0} bản nháp chờ bạn xác nhận; chưa thực hiện thay đổi nào`, link: `/agents?agent=${agent.id}&run=${run.id}`, object_type: "ai_run", object_id: run.id, dedupe_key: `ai_run:${run.id}`, at: now, skip_actor: false });
    }
    const sources = output ? JSON.stringify(output.sources) : null;
    const done = steps.filter((x) => x.status === "done").length;
    await q.query(
      `UPDATE ai_runs SET steps = $2, status = $3, progress = $4, cost_vnd = cost_vnd + $5, tokens = tokens + $6, started_at = COALESCE(started_at, $7), tool_calls = $8,
              output = COALESCE($9::jsonb, output), sources = CASE WHEN $10::jsonb IS NULL THEN sources ELSE sources || $10::jsonb END, finished_at = $11,
              duration_ms = CASE WHEN $11::timestamptz IS NULL THEN duration_ms ELSE GREATEST(0, (EXTRACT(EPOCH FROM ($11::timestamptz - COALESCE(started_at, $7::timestamptz))) * 1000)::int) END
        WHERE id = $1 AND status IN ('queued','running')`,
      [run.id, JSON.stringify(steps), pendingLeft ? "running" : "succeeded", Math.round((done / Math.max(1, steps.length)) * 100), s.cost_vnd, s.cost_vnd ? est.tokens : 0, now, JSON.stringify([...toolCalls, { tool: s.tool, result: s.status === "done" ? "ok" : s.status, step: s.key, at: now, records: draftRows.length || undefined }]), output ? JSON.stringify(output) : null, sources, pendingLeft ? null : now]
    );
    if (s.cost_vnd) await q.query("INSERT INTO ai_budgets (tenant_id, month, limit_vnd, spent_vnd, updated_at) VALUES ($1,$2,2000000,$3,$4) ON CONFLICT (tenant_id, month) DO UPDATE SET spent_vnd = ai_budgets.spent_vnd + $3, updated_at = $4", [tenant, now.slice(0, 7), s.cost_vnd, now]);
    if (pendingLeft) await enqueueJob(q, { tenant_id: tenant, queue: "ai", kind: "g7_agent_step", payload: { run_id: run.id }, dedupe_key: `g7step:${run.id}:${idx + 1}:${retry}`, correlation_id: `trc_${run.id}`, run_after: now, created_by: run.delegated_by });
  });
}

registerJobHandler("ai", "g7_agent_step", async (deps, job) => {
  const runId = String(job.payload.run_id);
  await processStep(deps, job.tenant_id, runId);
  // Báo giao diện tải lại (sự kiện chỉ mang id; dữ liệu đọc lại qua API có kiểm quyền)
  const r = (await deps.db.tq<{ delegated_by: string | null; status: string }>(job.tenant_id, "SELECT delegated_by, status FROM ai_runs WHERE id = $1", [runId]))[0];
  if (r?.delegated_by) realtime.publish(job.tenant_id, [r.delegated_by], { type: "ai.run_updated", data: { run_id: runId, status: r.status }, at: deps.clock.nowIso() });
  return { state: "done" };
});

async function enqueueStep(q: Queryable, ctx: Ctx, runId: string, idx: number, retry: number) {
  await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "ai", kind: "g7_agent_step", payload: { run_id: runId }, dedupe_key: `g7step:${runId}:${idx}:${retry}`, correlation_id: ctx.traceId, run_after: ctx.nowIso(), created_by: ctx.member.id });
}

/** Tiếp tục lần chạy đã dừng/bị chặn/lỗi: các bước đã xong giữ nguyên (không lặp tác dụng), bước còn lại chạy lại. */
async function resumeRun(ctx: Ctx, run: Record<string, any>, agent: Record<string, any>) {
  if (!["stopped", "blocked", "failed"].includes(run.status)) throw new DomainError("CONFLICT", "Chỉ chạy lại lần chạy đã dừng, bị chặn hoặc lỗi");
  const fr = await isFrozen(ctx, { agent_id: agent.id });
  if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}. Mở lại trước khi chạy tiếp.`, { context: { freeze_id: fr.freeze_id } });
  if (!agent.enabled) throw new DomainError("AUTOMATION_FROZEN", "Agent đang tắt");
  const retry = Number(run.scope?.retry_count ?? 0) + 1;
  if (retry > Number(agent.max_retries)) throw new DomainError("CONFLICT", `Đã vượt số lần chạy lại tối đa (${agent.max_retries})`);
  const steps: RunStep[] = (run.steps ?? []).map((s: RunStep) => (s.status === "done" ? s : { ...s, status: "pending", error: null }));
  const idx = steps.findIndex((s) => s.status === "pending");
  await ctx.tx(async (q) => {
    await q.query("UPDATE ai_runs SET status = 'queued', steps = $2, error = NULL, stop_requested_at = NULL, stop_requested_by = NULL, finished_at = NULL, scope = scope || $3::jsonb WHERE id = $1", [run.id, JSON.stringify(steps), JSON.stringify({ retry_count: retry })]);
    await enqueueStep(q, ctx, run.id, Math.max(0, idx), retry);
    await ctx.audit(q, { action: "ai.run_retried", object_type: "ai_run", object_id: run.id, summary: `Chạy tiếp ${runCode(run.id)} (lần ${retry}); bước đã xong không chạy lại`, actor_type: "user" });
  });
  return retry;
}

export async function registerAgents(app: FastifyInstance, _deps: ServerDeps) {
  const canView = (ctx: Ctx) => ctx.requireAny("ai.use", "agent.propose", "agent.approve", "agent.configure", "automation.stop", "audit.read");

  app.get("/api/v1/agents", async (req, reply) => {
    const ctx = req.ctx;
    canView(ctx);
    const rows = await ctx.q("SELECT * FROM ai_agents ORDER BY CASE status WHEN 'enabled' THEN 0 WHEN 'testing' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, name");
    const people = await peopleFor(ctx, rows);
    const u = await usage(ctx, rows.map((r) => r.id));
    const freezes = await ctx.q("SELECT * FROM automation_freezes WHERE active OR frozen_at > $1 ORDER BY frozen_at DESC LIMIT 20", [new Date(ctx.now().getTime() - 14 * 86_400_000).toISOString()]);
    const fPeople = await peopleFor(ctx, freezes);
    const tenantFreeze = freezes.find((f) => f.active && f.scope_type === "tenant");
    const list = rows.map((a) => {
      const af = freezes.find((f) => f.active && (f.scope_type === "tenant" || (f.scope_type === "agent" && f.scope_id === a.id)));
      return agentView(a, { usage: u.get(a.id), frozen: af ? { frozen: true, reason: af.reason, freeze_id: af.id } : { frozen: false, reason: null, freeze_id: null }, people });
    });
    return sendOk(reply, {
      agents: list,
      tools: Object.entries(AGENT_TOOLS).map(([key, label]) => ({ key, label })),
      forbidden_tools: [...AI_FORBIDDEN_TOOLS],
      freezes: freezes.map((f) => ({ id: f.id, scope_type: f.scope_type, scope_id: f.scope_id, reason: f.reason, active: f.active, frozen_by: fPeople.get(f.frozen_by) ?? null, frozen_at: iso(f.frozen_at), unfrozen_by: f.unfrozen_by ? fPeople.get(f.unfrozen_by) ?? null : null, unfrozen_at: iso(f.unfrozen_at), unfreeze_reason: f.unfreeze_reason })),
      tenant_frozen: tenantFreeze ? { id: tenantFreeze.id, reason: tenantFreeze.reason } : null,
      golden_set_version: GOLDEN_SET_VERSION,
      model: AI_MODEL_DEMO
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.get("/api/v1/agents/:id", async (req, reply) => {
    const ctx = req.ctx;
    canView(ctx);
    const { id } = req.params as { id: string };
    const a = await loadAgent(ctx, id);
    const seeAll = ctx.has("agent.approve") || ctx.has("agent.configure") || ctx.has("automation.stop") || ctx.has("audit.read") || ctx.has("agent.propose");
    const runs = await ctx.q(`SELECT * FROM ai_runs WHERE agent_id = $1 ${seeAll ? "" : "AND delegated_by = $2"} ORDER BY created_at DESC, id DESC LIMIT 30`, seeAll ? [id] : [id, ctx.member.id]);
    const evals = await ctx.q("SELECT id, agent_version, cases_total, passed, permission_errors, content_errors, details, run_by, run_at FROM ai_evaluations WHERE agent_id = $1 ORDER BY run_at DESC LIMIT 10", [id]);
    const people = await peopleFor(ctx, [a, ...runs, ...evals]);
    const fr = await isFrozen(ctx, { agent_id: id });
    const u = await usage(ctx, [id]);
    return sendOk(reply, {
      agent: agentView(a, { usage: u.get(id), frozen: fr, people }),
      runs: await Promise.all(runs.map((r) => runView(ctx, r, people))),
      evaluations: evals.map((e, i) => ({ id: e.id, agent_version: e.agent_version, cases_total: e.cases_total, passed: e.passed, permission_errors: e.permission_errors, content_errors: e.content_errors, run_by: people.get(e.run_by) ?? null, run_at: iso(e.run_at), details: i === 0 ? e.details : undefined })),
      plan_preview: planAgent(a.key, sampleBundle()).map((s) => ({ key: s.key, label: s.label, tool: s.tool, allowed: (a.tools ?? []).includes(s.tool) && !(AI_FORBIDDEN_TOOLS as readonly string[]).includes(s.tool) }))
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** Đề xuất thay đổi nghiệp vụ (trưởng nhóm). Không có hiệu lực cho tới khi được duyệt. */
  app.post("/api/v1/agents/:id/propose", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/propose", async () => {
      const ctx = req.ctx;
      ctx.require("agent.propose");
      const { id } = req.params as { id: string };
      const body = zPropose.parse(req.body ?? {});
      const a = await loadAgent(ctx, id);
      if (!Object.keys(body.changes).length) throw new DomainError("VALIDATION_FAILED", "Chưa có nội dung đề xuất", { fieldErrors: { changes: "Bắt buộc" } });
      if (body.changes.owner_member_id) {
        const m = (await ctx.q("SELECT id FROM members WHERE id = $1 AND status IN ('active','on_leave')", [body.changes.owner_member_id]))[0];
        if (!m) throw new DomainError("VALIDATION_FAILED", "Người chịu trách nhiệm không hợp lệ", { fieldErrors: { owner_member_id: "Không hợp lệ" } });
      }
      const pending = { fields: body.changes, proposed_by: ctx.member.id, proposed_at: ctx.nowIso(), reason: body.reason };
      await ctx.tx(async (q) => {
        await q.query("UPDATE ai_agents SET pending_change = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, JSON.stringify(pending), ctx.nowIso()]);
        await ctx.audit(q, { action: "agent.proposed", object_type: "ai_agent", object_id: id, summary: `Đề xuất thay đổi ${a.name}`, reason: body.reason, after: { fields: Object.keys(body.changes) } });
      });
      ctx.emit({ to: [ctx.member.id], type: "ai.run_updated", data: { agent_id: id } });
      return { status: 200, body: { data: { agent_id: id, pending_change: pending }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Duyệt nghiệp vụ (GĐ kinh doanh). Người đề xuất không tự duyệt. */
  app.post("/api/v1/agents/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("agent.approve");
      const { id } = req.params as { id: string };
      const body = zApprove.parse(req.body ?? {});
      const a = await loadAgent(ctx, id);
      assertVersion(a.version, body.expected_version, "Agent");
      const pc = a.pending_change;
      if (!pc && a.approved_by) throw new DomainError("CONFLICT", "Không có thay đổi nào đang chờ duyệt");
      const proposer = pc?.proposed_by ?? (a.approved_by ? null : a.proposed_by);
      if (proposer && proposer === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người đề xuất không tự duyệt đề xuất của mình");
      const now = ctx.nowIso();
      const sets: string[] = ["pending_change = NULL", "updated_at = $3", "version = version + 1"];
      const params: unknown[] = [id, body.expected_version, now];
      let requiresRetest = false;
      if (body.decision === "approved") {
        params.push(ctx.member.id);
        sets.push(`approved_by = $${params.length}`, "approved_at = $3");
        const f = (pc?.fields ?? {}) as Record<string, unknown>;
        for (const k of BUSINESS_FIELDS) if (k in f) {
          params.push(Array.isArray(f[k]) ? f[k] : k === "conditions" ? JSON.stringify(f[k]) : f[k]);
          sets.push(`${k} = $${params.length}`);
        }
        requiresRetest = ["trigger", "allowed_data", "conditions"].some((k) => k in f);
        if (a.status === "draft" || requiresRetest) sets.push("status = 'testing'", "enabled = false");
        if (f.enable_request && !requiresRetest && a.status === "disabled") sets.push("status = 'testing'");
      }
      const ok = await ctx.tx(async (q) => {
        const r = await q.query(`UPDATE ai_agents SET ${sets.join(", ")} WHERE id = $1 AND version = $2 RETURNING id`, params);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: body.decision === "approved" ? "agent.approved" : "agent.rejected", object_type: "ai_agent", object_id: id, summary: `${body.decision === "approved" ? "Duyệt" : "Từ chối"} nghiệp vụ ${a.name}${requiresRetest ? " (phải chạy thử lại trước khi bật)" : ""}`, reason: body.reason, before: { pending_change: pc ?? null }, after: { decision: body.decision } });
        if (pc?.proposed_by) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [pc.proposed_by], kind: "agent_decision", title: `${body.decision === "approved" ? "Đã duyệt" : "Từ chối"} đề xuất ${a.name}`, body: body.reason, link: `/agents?agent=${id}`, object_type: "ai_agent", object_id: id, actor_member_id: ctx.member.id, at: now });
        return true;
      });
      if (!ok) throw new DomainError("VERSION_CONFLICT", "Agent vừa thay đổi", { currentVersion: a.version + 1 });
      return { status: 200, body: { data: { agent_id: id, decision: body.decision, requires_retest: requiresRetest }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Cấu hình kỹ thuật (quản trị kỹ thuật): công cụ, quota, timeout, retry, phiên bản. Công cụ cấm → TOOL_DENIED. */
  app.post("/api/v1/agents/:id/configure", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/configure", async () => {
      const ctx = req.ctx;
      ctx.require("agent.configure");
      const { id } = req.params as { id: string };
      const body = zConfigure.parse(req.body ?? {});
      const a = await loadAgent(ctx, id);
      assertVersion(a.version, body.expected_version, "Agent");
      if (!a.approved_by) throw new DomainError("VALIDATION_FAILED", "Agent chưa được duyệt nghiệp vụ; chưa cấu hình kỹ thuật được");
      if (body.tools) {
        const bad = body.tools.filter((t) => (AI_FORBIDDEN_TOOLS as readonly string[]).includes(t));
        if (bad.length) {
          await ctx.tx((q) => ctx.audit(q, { action: "agent.configure_denied", object_type: "ai_agent", object_id: id, summary: `Từ chối cấu hình công cụ cấm: ${bad.join(", ")}`, outcome: "denied", reason: body.reason }));
          throw new DomainError("TOOL_DENIED", `Công cụ bị cấm cho AI: ${bad.join(", ")}`);
        }
        const unknown = body.tools.filter((t) => !ALLOWED_TOOL_KEYS.includes(t));
        if (unknown.length) throw new DomainError("VALIDATION_FAILED", `Công cụ chưa được hỗ trợ: ${unknown.join(", ")}`, { fieldErrors: { tools: "Không hợp lệ" } });
      }
      const versionChanged = body.agent_version !== undefined && body.agent_version !== a.agent_version;
      const toolsChanged = body.tools !== undefined && [...body.tools].sort().join(",") !== [...(a.tools ?? [])].sort().join(",");
      const mustReeval = versionChanged || toolsChanged;
      const now = ctx.nowIso();
      const params: unknown[] = [id, body.expected_version, now, ctx.member.id];
      const sets = ["configured_by = $4", "configured_at = $3", "updated_at = $3", "version = version + 1"];
      const put = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (body.tools) put("tools", body.tools);
      if (body.daily_quota !== undefined) put("daily_quota", body.daily_quota);
      if (body.timeout_seconds !== undefined) put("timeout_seconds", body.timeout_seconds);
      if (body.max_retries !== undefined) put("max_retries", body.max_retries);
      if (body.agent_version !== undefined) put("agent_version", body.agent_version);
      if (mustReeval && a.enabled) sets.push("enabled = false", "status = 'testing'");
      const ok = await ctx.tx(async (q) => {
        const r = await q.query(`UPDATE ai_agents SET ${sets.join(", ")} WHERE id = $1 AND version = $2 RETURNING id`, params);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "agent.configured", object_type: "ai_agent", object_id: id, summary: `Cấu hình kỹ thuật ${a.name}${mustReeval ? " (đổi phiên bản/công cụ: cần chạy lại đánh giá trước khi bật)" : ""}`, reason: body.reason, before: { tools: a.tools, agent_version: a.agent_version, daily_quota: a.daily_quota, timeout_seconds: a.timeout_seconds, max_retries: a.max_retries }, after: { tools: body.tools, agent_version: body.agent_version, daily_quota: body.daily_quota, timeout_seconds: body.timeout_seconds, max_retries: body.max_retries } });
        return true;
      });
      if (!ok) throw new DomainError("VERSION_CONFLICT", "Agent vừa thay đổi", { currentVersion: a.version + 1 });
      return { status: 200, body: { data: { agent_id: id, requires_evaluation: mustReeval, disabled: mustReeval && a.enabled }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/agents/:id/enable", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/enable", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.approve", "agent.configure");
      const { id } = req.params as { id: string };
      const body = zToggle.parse(req.body ?? {});
      const a = await loadAgent(ctx, id);
      assertVersion(a.version, body.expected_version, "Agent");
      const fr = await isFrozen(ctx, { agent_id: id });
      const blockers = enableBlockers(a, fr);
      if (blockers.length) throw new DomainError("VALIDATION_FAILED", `Chưa bật được: ${blockers.join("; ")}`, { context: { blockers } });
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE ai_agents SET enabled = true, status = 'enabled', updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, body.expected_version, ctx.nowIso()]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "agent.enabled", object_type: "ai_agent", object_id: id, summary: `Bật ${a.name} ${a.agent_version} (đánh giá ${a.last_eval?.passed}/${a.last_eval?.cases_total}, lỗi quyền ${a.last_eval?.permission_errors})`, reason: body.reason });
        return true;
      });
      if (!ok) throw new DomainError("VERSION_CONFLICT", "Agent vừa thay đổi", { currentVersion: a.version + 1 });
      return { status: 200, body: { data: { agent_id: id, enabled: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/agents/:id/disable", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/disable", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.approve", "agent.configure", "automation.stop");
      const { id } = req.params as { id: string };
      const body = zToggle.parse(req.body ?? {});
      const a = await loadAgent(ctx, id);
      assertVersion(a.version, body.expected_version, "Agent");
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE ai_agents SET enabled = false, status = 'disabled', updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, body.expected_version, ctx.nowIso()]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "agent.disabled", object_type: "ai_agent", object_id: id, summary: `Tắt ${a.name}`, reason: body.reason });
        return true;
      });
      if (!ok) throw new DomainError("VERSION_CONFLICT", "Agent vừa thay đổi", { currentVersion: a.version + 1 });
      return { status: 200, body: { data: { agent_id: id, enabled: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Bộ đánh giá golden set 50 tình huống mô phỏng cho phiên bản hiện tại (tất định, không đọc dữ liệu thật). */
  app.post("/api/v1/agents/:id/evaluate", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/evaluate", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.propose", "agent.approve", "agent.configure");
      const { id } = req.params as { id: string };
      const a = await loadAgent(ctx, id);
      const r = runGoldenSet();
      const evId = newId("aev");
      const now = ctx.nowIso();
      const last = { evaluation_id: evId, agent_version: a.agent_version, set_version: r.set_version, cases_total: r.cases_total, passed: r.passed, permission_errors: r.permission_errors, content_errors: r.content_errors, run_at: now };
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO ai_evaluations (id, tenant_id, agent_id, agent_version, cases_total, passed, permission_errors, content_errors, draft_acceptance_rate, details, run_by, run_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,$10,$11)", [evId, ctx.tenant.id, id, a.agent_version, r.cases_total, r.passed, r.permission_errors, r.content_errors, JSON.stringify(r.details), ctx.member.id, now]);
        await q.query("UPDATE ai_agents SET last_eval = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, JSON.stringify(last), now]);
        await ctx.audit(q, { action: "agent.evaluated", object_type: "ai_agent", object_id: id, summary: `Đánh giá ${a.name} ${a.agent_version}: đạt ${r.passed}/${r.cases_total}, lỗi quyền ${r.permission_errors}`, after: last });
      });
      return { status: 200, body: { data: { ...last, details: r.details }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  /** Chạy thử trên dữ liệu MÔ PHỎNG (không đọc dữ liệu khách thật, không tạo bản nháp thật). */
  app.post("/api/v1/agents/:id/dry-run", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/dry-run", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.propose", "agent.approve", "agent.configure");
      const { id } = req.params as { id: string };
      const a = await loadAgent(ctx, id);
      const fr = await isFrozen(ctx, { agent_id: id });
      if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}`);
      const b = sampleBundle();
      const plan = a.key === "assistant" ? [{ key: "read", label: "Đọc dữ liệu mô phỏng", tool: "crm.read", target_type: null, target_id: null }, { key: "ask", label: "Trả lời câu hỏi mẫu", tool: "create_draft", target_type: null, target_id: null }] as PlannedStep[] : planAgent(a.key, b);
      const now = ctx.nowIso();
      const steps: RunStep[] = [];
      let output: AiOutput | null = null;
      let status = "succeeded";
      let error: string | null = null;
      const calls: unknown[] = [];
      let cost = 0;
      for (const p of plan) {
        const s: RunStep = { ...p, status: "pending", started_at: now, finished_at: now, result: null, error: null, cost_vnd: 0, attempt: 1 };
        if (status !== "succeeded") { s.status = "stopped"; s.error = "Không chạy vì bước trước bị chặn"; steps.push(s); continue; }
        if ((AI_FORBIDDEN_TOOLS as readonly string[]).includes(p.tool) || !(a.tools ?? []).includes(p.tool)) {
          s.status = "denied";
          s.error = `TOOL_DENIED: công cụ ${p.tool} nằm ngoài danh sách được phép`;
          status = "blocked";
          error = s.error;
          calls.push({ tool: p.tool, result: "denied", code: "TOOL_DENIED" });
          steps.push(s);
          continue;
        }
        if (p.tool === "create_draft") {
          const o = a.key === "assistant" ? answerQuestion("Hôm nay nên ưu tiên cơ hội nào?", b).output : runAgentTarget(a.key, b, p);
          output = output ?? o;
          s.result = { output_status: o.status, drafts_simulated: o.proposals.length };
          calls.push({ tool: "create_draft", result: "skipped", detail: "Chạy thử: không tạo bản nháp thật", records: o.proposals.length });
        } else {
          s.result = { simulated: true };
          calls.push({ tool: p.tool, result: "ok", detail: "Dữ liệu mô phỏng" });
        }
        s.status = "done";
        s.cost_vnd = 1;
        cost += 1;
        steps.push(s);
      }
      const runId = newId("air");
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO ai_runs (id, tenant_id, agent_id, agent_key, agent_version, kind, title, trigger, delegated_by, actor, scope, sources, tool_calls, steps, status, progress, input_redacted, output, error, cost_vnd, tokens, is_dry_run, started_at, finished_at, duration_ms, created_at)
           VALUES ($1,$2,$3,$4,$5,'agent.dry_run',$6,'manual',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,true,$20,$20,0,$20)`,
          [runId, ctx.tenant.id, id, a.key, a.agent_version, `Chạy thử ${a.name} trên dữ liệu mô phỏng`, ctx.member.id, `agent:${a.key}`, JSON.stringify({ dataset: "mô phỏng" }), JSON.stringify(output?.sources ?? []), JSON.stringify(calls), JSON.stringify(steps), status, Math.round((steps.filter((s) => s.status === "done").length / Math.max(1, steps.length)) * 100), JSON.stringify({ dataset: "golden-sample" }), output ? JSON.stringify(output) : null, error, cost, cost * 30, now]
        );
        await ctx.audit(q, { action: "agent.dry_run", object_type: "ai_agent", object_id: id, summary: `Chạy thử ${a.name} trên dữ liệu mô phỏng: ${status === "succeeded" ? "đạt" : "bị chặn"}`, outcome: status === "succeeded" ? "allowed" : "denied" });
      });
      const people = await membersLite(ctx, [ctx.member.id]);
      const row = (await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [runId]))[0];
      return { status: 200, body: { data: await runView(ctx, row, people, true), meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  /**
   * Chạy thật (người dùng AI kích hoạt với quyền của chính mình). run_key là khoá nghiệp vụ: gửi lại cùng run_key → trả lần chạy cũ
   * (đã xong thì không chạy lại; đã dừng/bị chặn thì tiếp tục bước còn lại, không lặp tác dụng đã hoàn tất).
   */
  app.post("/api/v1/agents/:id/runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /agents/:id/runs", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = zRun.parse(req.body ?? {});
      const a = await loadAgent(ctx, id);
      const key = `agent:${a.id}:${body.run_key}`;
      const existing = (await ctx.q("SELECT * FROM ai_runs WHERE idempotency_key = $1", [key]))[0];
      const people = await membersLite(ctx, [ctx.member.id]);
      if (existing) {
        if (existing.delegated_by !== ctx.member.id) throw new DomainError("IDEMPOTENCY_CONFLICT", "Khoá chạy đã được dùng bởi người khác");
        if (["stopped", "blocked", "failed"].includes(existing.status)) {
          await resumeRun(ctx, existing, a);
          const row = (await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [existing.id]))[0];
          return { status: 202, body: { data: { ...(await runView(ctx, row, people, true)), resumed: true }, meta: ctx.meta() } };
        }
        return { status: existing.status === "succeeded" ? 200 : 202, body: { data: { ...(await runView(ctx, existing, people, true)), replayed: true }, meta: ctx.meta() } };
      }
      if (!a.enabled) throw new DomainError("AUTOMATION_FROZEN", "Agent chưa bật hoặc đang tắt; chỉ chạy thử trên dữ liệu mô phỏng");
      if (a.key === "assistant") throw new DomainError("VALIDATION_FAILED", "Trợ lý AI chạy qua màn hỏi đáp");
      const fr = await isFrozen(ctx, { agent_id: id });
      if (fr.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${fr.reason}`, { context: { freeze_id: fr.freeze_id } });
      const today = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM ai_runs WHERE agent_id = $1 AND is_dry_run = false AND created_at >= $2", [id, startOfToday(ctx)]))[0]?.n ?? 0;
      if (a.daily_quota !== null && today >= Number(a.daily_quota)) throw new DomainError("RATE_LIMITED", `Đã dùng hết quota ${a.daily_quota} lượt/ngày của agent`);
      const month = ctx.nowIso().slice(0, 7);
      const used = Number((await ctx.q<{ s: string }>("SELECT COALESCE(sum(cost_vnd), 0)::text AS s FROM ai_runs WHERE agent_id = $1 AND created_at >= $2", [id, `${month}-01T00:00:00Z`]))[0]?.s ?? 0);
      if (a.monthly_budget_vnd !== null && used >= Number(a.monthly_budget_vnd)) throw new DomainError("BUDGET_EXCEEDED", "Agent đã dùng hết hạn mức chi phí tháng");
      const bundle = await loadBundle(ctx);
      const plan = planAgent(a.key, bundle);
      const steps: RunStep[] = plan.map((p) => ({ ...p, status: "pending", started_at: null, finished_at: null, result: null, error: null, cost_vnd: 0, attempt: 0 }));
      const runId = newId("air");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO ai_runs (id, tenant_id, agent_id, agent_key, agent_version, kind, title, trigger, delegated_by, actor, scope, steps, status, progress, input_redacted, idempotency_key, is_dry_run, created_at)
           VALUES ($1,$2,$3,$4,$5,'agent.run',$6,'manual',$7,$8,$9,$10,'queued',0,$11,$12,false,$13)`,
          [runId, ctx.tenant.id, id, a.key, a.agent_version, `${a.name}: ${plan.length - 2 > 0 ? `${plan.length - 2} bản ghi` : "không có bản ghi cần xử lý"}`, ctx.member.id, `agent:${a.key}`, JSON.stringify({ member_id: ctx.member.id, scope: ctx.scope, retry_count: 0, run_key: body.run_key }), JSON.stringify(steps), JSON.stringify({ targets: plan.length - 2 }), key, now]
        );
        await enqueueStep(q, ctx, runId, 0, 0);
        await ctx.audit(q, { action: "agent.run_started", object_type: "ai_run", object_id: runId, summary: `Chạy ${a.name} ${a.agent_version} với quyền của người kích hoạt (${plan.length} bước)`, actor_type: "user" });
      });
      ctx.emit({ to: [ctx.member.id], type: "ai.run_updated", data: { run_id: runId, agent_id: id } });
      const row = (await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [runId]))[0];
      return { status: 202, body: { data: await runView(ctx, row, people, true), meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  app.get("/api/v1/ai/runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    canView(ctx);
    const { id } = req.params as { id: string };
    const r = (await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [id]))[0];
    const seeAll = ctx.has("agent.approve") || ctx.has("agent.configure") || ctx.has("automation.stop") || ctx.has("audit.read") || ctx.has("agent.propose");
    if (!r || (!seeAll && r.delegated_by !== ctx.member.id)) throw new DomainError("NOT_FOUND");
    const people = await membersLite(ctx, [r.delegated_by, r.stop_requested_by]);
    const drafts = await ctx.q("SELECT id, kind, status, target_type, target_id FROM ai_drafts WHERE run_id = $1 AND created_by = $2 ORDER BY id", [id, ctx.member.id]);
    return sendOk(reply, { ...(await runView(ctx, r, people, true)), drafts }, ctx.meta({ as_of: ctx.nowIso(), freshness: FINAL.includes(r.status) ? "fresh" : "delayed" }));
  });

  app.post("/api/v1/ai/runs/:id/retry", async (req, reply) =>
    withIdempotency(req, reply, "POST /ai/runs/:id/retry", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const r = (await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [id]))[0];
      if (!r || r.is_dry_run) throw new DomainError("NOT_FOUND");
      if (r.delegated_by !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người kích hoạt chạy tiếp lần chạy này (chạy bằng quyền của họ)");
      const a = await loadAgent(ctx, r.agent_id);
      const retry = await resumeRun(ctx, r, a);
      return { status: 202, body: { data: { run_id: id, status: "queued", retry_count: retry }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nút Dừng: tạo automation_freezes (agent/tenant) + đánh dấu stop_requested; bước chưa chạy bị dừng ở lần xử lý kế tiếp. */
  app.post("/api/v1/ai/runs/:id/stop", async (req, reply) =>
    withIdempotency(req, reply, "POST /ai/runs/:id/stop", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = zStop.parse(req.body ?? {});
      const r = (await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      if (body.scope === "run") {
        if (r.delegated_by !== ctx.member.id) ctx.require("automation.stop");
      } else ctx.require("automation.stop");
      const now = ctx.nowIso();
      let freezeId: string | null = null;
      if (body.scope !== "run") {
        const scopeId = body.scope === "agent" ? r.agent_id : null;
        const ex = (await ctx.q("SELECT id FROM automation_freezes WHERE active AND scope_type = $1 AND COALESCE(scope_id, '') = $2 LIMIT 1", [body.scope, scopeId ?? ""]))[0];
        freezeId = ex?.id ?? newId("frz");
      }
      await ctx.tx(async (q) => {
        if (freezeId && body.scope !== "run") {
          await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, active, frozen_by, frozen_at) VALUES ($1,$2,$3,$4,$5,true,$6,$7) ON CONFLICT (id) DO NOTHING", [freezeId, ctx.tenant.id, body.scope, body.scope === "agent" ? r.agent_id : null, body.reason, ctx.member.id, now]);
        }
        const cond = body.scope === "tenant" ? "status IN ('queued','running')" : body.scope === "agent" ? "status IN ('queued','running') AND agent_id = $3" : "id = $3 AND status IN ('queued','running')";
        await q.query(`UPDATE ai_runs SET stop_requested_at = $1, stop_requested_by = $2 WHERE ${cond}`, body.scope === "tenant" ? [now, ctx.member.id] : [now, ctx.member.id, body.scope === "agent" ? r.agent_id : id]);
        await ctx.audit(q, { action: "automation.stopped", object_type: "ai_run", object_id: id, summary: `Dừng ${body.scope === "tenant" ? "toàn bộ AI/tự động hoá" : body.scope === "agent" ? "agent" : "lần chạy"} (${runCode(id)})`, reason: body.reason });
        await openAlert(q, { tenant_id: ctx.tenant.id, now }, { kind: "agent_stopped", severity: "low", detail: `Dừng ${body.scope === "tenant" ? "toàn bộ AI" : "agent"} theo yêu cầu: ${body.reason}`, object_type: "ai_run", object_id: id });
      });
      ctx.emit({ to: [ctx.member.id, r.delegated_by].filter(Boolean), type: "ai.run_updated", data: { run_id: id } });
      return { status: 200, body: { data: { run_id: id, stop_requested: true, freeze_id: freezeId, scope: body.scope }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/automation/freezes", async (req, reply) => {
    const ctx = req.ctx;
    canView(ctx);
    const rows = await ctx.q("SELECT * FROM automation_freezes ORDER BY active DESC, frozen_at DESC LIMIT 50");
    const people = await peopleFor(ctx, rows);
    return sendOk(reply, rows.map((f) => ({ id: f.id, scope_type: f.scope_type, scope_id: f.scope_id, reason: f.reason, active: f.active, frozen_by: people.get(f.frozen_by) ?? null, frozen_at: iso(f.frozen_at), unfrozen_by: f.unfrozen_by ? people.get(f.unfrozen_by) ?? null : null, unfrozen_at: iso(f.unfrozen_at), unfreeze_reason: f.unfreeze_reason })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Kill switch: dừng toàn bộ AI/tự động hoá của doanh nghiệp hoặc một agent. */
  app.post("/api/v1/automation/freezes", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/freezes", async () => {
      const ctx = req.ctx;
      ctx.require("automation.stop");
      const body = zFreeze.parse(req.body ?? {});
      if (body.scope_type === "agent") {
        if (!body.scope_id) throw new DomainError("VALIDATION_FAILED", "Chọn agent cần dừng", { fieldErrors: { scope_id: "Bắt buộc" } });
        await loadAgent(ctx, body.scope_id);
      }
      const id = newId("frz");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, active, frozen_by, frozen_at) VALUES ($1,$2,$3,$4,$5,true,$6,$7)", [id, ctx.tenant.id, body.scope_type, body.scope_type === "agent" ? body.scope_id : null, body.reason, ctx.member.id, now]);
        await q.query(`UPDATE ai_runs SET stop_requested_at = $1, stop_requested_by = $2 WHERE status IN ('queued','running') ${body.scope_type === "agent" ? "AND agent_id = $3" : ""}`, body.scope_type === "agent" ? [now, ctx.member.id, body.scope_id] : [now, ctx.member.id]);
        await ctx.audit(q, { action: "automation.frozen", object_type: "automation_freeze", object_id: id, summary: `Dừng ${body.scope_type === "tenant" ? "toàn bộ AI/tự động hoá" : "agent"}`, reason: body.reason });
      });
      return { status: 201, body: { data: { id }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/freezes/:id/unfreeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/freezes/:id/unfreeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.stop");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE automation_freezes SET active = false, unfrozen_by = $2, unfrozen_at = $3, unfreeze_reason = $4 WHERE id = $1 AND active RETURNING id", [id, ctx.member.id, ctx.nowIso(), body.reason]);
        if (r.rows.length) await ctx.audit(q, { action: "automation.unfrozen", object_type: "automation_freeze", object_id: id, summary: "Mở lại tự động hoá/AI", reason: body.reason });
        return r.rows.length > 0;
      });
      if (!ok) throw new DomainError("NOT_FOUND");
      return { status: 200, body: { data: { id, active: false }, meta: ctx.meta() } };
    }, { required: true })
  );
}

