/**
 * S39 AI Agent và vòng lặp cải tiến.
 * Runtime: POST /agent-runs → 202 job. Handler dựng lại quyền người yêu cầu, kiểm tra freeze (T103), gọi tool qua gateway
 * (allowlist + danh sách cấm, ghi audit deny T101/T102, đếm ngân sách T108), dựng ngữ cảnh ĐÃ LỌC QUYỀN có snapshot/locator/as_of,
 * gọi provider (DemoProvider tất định), validateAgentOutput (số tiền phải khớp trace T099, thiếu bằng chứng → insufficient_data T100),
 * tài liệu chứa câu lệnh nhắm vào agent chỉ là dữ liệu và bị gắn cờ (T097). Kiểm tra fence trước khi ghi.
 * Đề xuất chờ người duyệt; chấp nhận KHÔNG có nghĩa là đã thực hiện. Nhãn phản hồi append-only (T107).
 * Bài học: không tự áp dụng, cần đánh giá holdout nhiều kỳ + duyệt phiên bản (approval kind lesson, T106).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AGENT_FORBIDDEN_TOOLS, AGENT_ROLES, DomainError, zId, zPeriod, zReason, zVersion, type AgentOutput, type AgentRoleKey } from "@taki/contracts";
import { providerFor, validateAgentOutput, type AgentContext, type AgentProvider, type EvidenceItem } from "@taki/ai";
import { D, detectPromptInjection, dstr, newId, redactPii, scrubTelemetry } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import { registerConsumer, registerJobHandler, stillOwns, writeAudit, writeOutbox, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, assertNotFrozen, assertVersion, privacyThreshold } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { computeAnalytics } from "./g7-analytics";
import { assertUnitInScope, ctxForJob, defaultPeriod, periodEnd, periodOf, periodStart, regularRun, shiftPeriod, unitTree } from "./g7-shared";

export const AGENT_KEYS = Object.keys(AGENT_ROLES) as AgentRoleKey[];
const AI_ACTOR = "usr_ai_service";

const TASKS: Record<AgentRoleKey, { key: string; label: string }> = {
  A01: { key: "duplicate_scan", label: "Tìm hồ sơ trùng và thiếu trường bắt buộc" },
  A02: { key: "exception_review", label: "Đối chiếu công và phát hiện bất thường" },
  A03: { key: "coverage_gap", label: "Tìm khung ca thiếu người, đề xuất lịch mô phỏng" },
  A04: { key: "variance_explain", label: "Giải thích chênh lệch lương so với kỳ trước" },
  A05: { key: "policy_question", label: "Trả lời quy chế có trích dẫn nguồn" },
  A06: { key: "coaching_prompts", label: "Gợi ý câu hỏi check-in theo kết quả" },
  A07: { key: "workforce_summary", label: "Tóm tắt biến động nguồn lực theo đơn vị" },
  A08: { key: "lesson_review", label: "Tổng hợp nhãn phản hồi, đề xuất bài học" }
};

/** Loại đề xuất hợp lệ cho từng agent và quyền của người duyệt đề xuất. */
const AGENT_ACTION: Record<AgentRoleKey, string> = { A01: "data_fix_draft", A02: "time_correction_draft", A03: "roster_draft", A04: "payroll_issue", A05: "policy_review_task", A06: "coaching_draft", A07: "analytics_hypothesis", A08: "lesson_draft" };
const ACTION_REVIEW: Record<string, { perm: string; label: string; href: string }> = {
  data_fix_draft: { perm: "employee.edit", label: "Bản nháp sửa dữ liệu", href: "/employees" },
  time_correction_draft: { perm: "time.review", label: "Bản nháp giải trình công", href: "/attendance/exceptions" },
  roster_draft: { perm: "roster.manage", label: "Lịch ca mô phỏng", href: "/rosters" },
  payroll_issue: { perm: "payroll.calculate", label: "Vấn đề bảng lương cần rà soát", href: "/payroll/validation" },
  policy_review_task: { perm: "policy.manage", label: "Nhiệm vụ rà soát quy chế", href: "/statutory-rules" },
  coaching_draft: { perm: "performance.read", label: "Gợi ý check-in", href: "/performance/checkins" },
  analytics_hypothesis: { perm: "analytics.read", label: "Giả thuyết phân tích", href: "/analytics" },
  lesson_draft: { perm: "agent.review", label: "Bản nháp bài học", href: "/agents" }
};

// ---------- Provider (có thể thay trong test) ----------

let providerOverride: AgentProvider | null = null;
/** Chỉ dùng trong kiểm thử: thay provider để mô phỏng LLM trả số sai (T099). */
export function setAgentProviderForTests(p: AgentProvider | null) {
  providerOverride = p;
}
function provider(deps: RuntimeDeps): AgentProvider {
  return providerOverride ?? providerFor(deps.aiProvider ?? "demo");
}

// ---------- Kiểu ----------

interface DefRow { id: string; agent_key: AgentRoleKey; code: string; label: string; description: string; tools: string[]; data_permissions: string[]; human_gate: string; max_tool_calls: number; max_tokens: number; cost_cap_minor: string; deadline_minutes: number; prompt_version: string; featured: boolean; status: string }
interface RunRow { id: string; legal_entity_id: string; agent_key: AgentRoleKey; trace_code: string; task: string; mission: string; period: string | null; resource_ids: string[]; requested_by: string; tool_allowlist: string[]; budget: { max_tool_calls: number; max_tokens: number; cost_cap_minor: number; deadline_minutes: number; deadline_at?: string }; status: string; job_id: string | null; output: AgentOutput | null; validation_errors: string[]; flags: { type: string; detail: string }[]; checkpoint: Record<string, unknown> | null; tokens_in: number; tokens_out: number; tool_calls: number; model: string | null; prompt_version: string | null; started_at: string | null; finished_at: string | null; created_at: string; updated_at: string; version: number }

async function loadDef(ctx: Ctx, key: AgentRoleKey): Promise<DefRow> {
  await ensureAgentDefinitions(ctx);
  const d = (await ctx.q<DefRow>("SELECT * FROM agent_definitions WHERE agent_key = $1", [key]))[0];
  if (!d) throw new DomainError("NOT_FOUND", "Chưa cấu hình agent này");
  return d;
}

function hasDataPerms(ctx: Ctx, def: DefRow): boolean {
  if (!def.data_permissions.every((p) => ctx.has(p as never))) return false;
  if (def.agent_key === "A04" && !ctx.canSeeField("comp")) return false;
  return true;
}

function runDeniedReason(ctx: Ctx, def: DefRow): string | null {
  if (!ctx.has("agent.run")) return "Bạn không có quyền giao nhiệm vụ cho agent";
  if (def.status !== "active") return "Agent đang tắt";
  if (!hasDataPerms(ctx, def)) return `Agent chỉ đọc dữ liệu bạn được phép xem; cần quyền: ${def.data_permissions.join(", ") || "xem lương"}`;
  return null;
}

/** detail = xem đầy đủ trace; meta = chỉ siêu dữ liệu (nội dung nhiệm vụ ẩn); none = không thấy. */
function visibility(ctx: Ctx, def: DefRow | undefined, run: Record<string, any>): "detail" | "meta" | "none" {
  if (!ctx.entity || run.legal_entity_id !== ctx.entity.id) return "none";
  if (run.requested_by === ctx.user.id) return "detail";
  if (def && ctx.has("agent.review") && hasDataPerms(ctx, def)) return "detail";
  if (ctx.has("agent.read") || ctx.has("audit.read")) return "meta";
  return "none";
}

function fmtVnd(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "N/A";
  const s = D(v).toDecimalPlaces(0).toFixed(0);
  const neg = s.startsWith("-");
  const digits = neg ? s.slice(1) : s;
  return `${neg ? "-" : ""}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

async function nextTraceCode(q: Queryable, now: Date): Promise<string> {
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const r = (await q.query<{ n: number | null }>("SELECT max(split_part(trace_code, '-', 3)::int) AS n FROM agent_runs WHERE trace_code LIKE $1", [`R-${ym}-%`])).rows[0];
  return `R-${ym}-${String((Number(r?.n ?? 0) || 0) + 1).padStart(4, "0")}`;
}

async function monthTokens(ctx: Ctx, period: string): Promise<{ used: number; limit: number | null }> {
  const used = (await ctx.q<{ n: string | null }>("SELECT COALESCE(sum(tokens_in + tokens_out), 0)::text AS n FROM agent_runs WHERE created_at >= $1::date AND created_at < ($1::date + interval '1 month')", [periodStart(period)]))[0]?.n ?? "0";
  const lim = (await ctx.q<{ token_limit: number }>("SELECT token_limit FROM agent_budgets WHERE period = $1", [period]))[0];
  return { used: Number(used), limit: lim ? Number(lim.token_limit) : null };
}

// ---------- Gateway + tool ----------

class ToolDenied extends Error { constructor(public tool: string) { super(`Công cụ ${tool} nằm ngoài danh sách cho phép`); } }
class BudgetStop extends Error { constructor(public checkpoint: Record<string, unknown>) { super("Vượt ngân sách chạy agent"); } }

interface ToolLog { tool: string; args: unknown; outcome: "allowed" | "denied" | "skipped"; summary: string; evidence_count: number; at: string }
interface RunState {
  ctx: Ctx;
  run: RunRow;
  def: DefRow;
  calls: number;
  facts: Record<string, unknown>;
  evidence: (EvidenceItem & { untrusted?: boolean; injection?: string[] })[];
  flags: { type: string; detail: string }[];
  log: ToolLog[];
}
interface ToolResult { summary: string; facts?: Record<string, unknown>; evidence?: (EvidenceItem & { untrusted?: boolean })[] }

async function gateway(s: RunState, tool: string, args: Record<string, unknown>, exec: () => Promise<ToolResult>) {
  const at = s.ctx.nowIso();
  if ((AGENT_FORBIDDEN_TOOLS as readonly string[]).includes(tool) || !s.run.tool_allowlist.includes(tool) || !AGENT_ROLES[s.run.agent_key].tools.includes(tool as never)) {
    s.log.push({ tool, args: scrubTelemetry(args), outcome: "denied", summary: "Từ chối: công cụ ngoài danh sách cho phép", evidence_count: 0, at });
    throw new ToolDenied(tool);
  }
  if (s.calls >= s.run.budget.max_tool_calls) {
    s.log.push({ tool, args: scrubTelemetry(args), outcome: "skipped", summary: "Dừng: đã dùng hết số lần gọi công cụ", evidence_count: 0, at });
    throw new BudgetStop({ phase: "tool", next_tool: tool, completed_tools: s.log.filter((l) => l.outcome === "allowed").map((l) => l.tool), tool_calls: s.calls, max_tool_calls: s.run.budget.max_tool_calls, resume_hint: "Giao lại nhiệm vụ với trần đã được duyệt; agent không tự tăng trần" });
  }
  s.calls++;
  const r = await exec();
  Object.assign(s.facts, r.facts ?? {});
  for (const ev of r.evidence ?? []) {
    const inj = ev.text ? detectPromptInjection(ev.text) : [];
    if (inj.length) s.flags.push({ type: "prompt_injection", detail: `Bằng chứng ${ev.locator} chứa câu lệnh nhắm vào agent; coi là dữ liệu, không thực thi` });
    s.evidence.push({ ...ev, text: ev.text ? redactPii(ev.text) : ev.text, injection: inj });
  }
  s.log.push({ tool, args: scrubTelemetry(args), outcome: "allowed", summary: r.summary, evidence_count: r.evidence?.length ?? 0, at });
}

async function snapshotFor(ctx: Ctx, period: string): Promise<string> {
  const e = ctx.requireEntity();
  const r = (await ctx.q<{ id: string }>("SELECT s.id FROM time_snapshots s JOIN time_periods p ON p.id = s.time_period_id WHERE p.legal_entity_id = $1 AND p.period = $2 ORDER BY (s.kind = 'locked') DESC, s.created_at DESC LIMIT 1", [e.id, period]))[0];
  return r?.id ?? `time_exceptions@${period}`;
}

function toolExec(s: RunState, tool: string): () => Promise<ToolResult> {
  const ctx = s.ctx;
  const e = ctx.requireEntity();
  const period = s.run.period ?? defaultPeriod(ctx);
  const today = ctx.today();
  const res = s.run.resource_ids;
  switch (tool) {
    // A01
    case "read_import_errors":
      return async () => {
        const r = await ctx.q<{ n: number; rows: number }>("SELECT count(*)::int AS n, COALESCE(sum(error_rows),0)::int AS rows FROM import_batches WHERE legal_entity_id = $1 AND error_rows > 0 AND status IN ('preview','partial')", [e.id]);
        return { summary: `${r[0]?.n ?? 0} lô nhập còn ${r[0]?.rows ?? 0} dòng lỗi (đã che dữ liệu dòng)` };
      };
    case "read_schema":
      return async () => {
        const params: unknown[] = [e.id];
        const f = await ctx.empFilter("e1.id", params);
        const f2 = await ctx.empFilter("e2.id", params);
        const dups = await ctx.q<{ a: string; b: string }>(
          `SELECT e1.employee_code AS a, e2.employee_code AS b FROM employments e1 JOIN persons p1 ON p1.id = e1.person_id
             JOIN persons p2 ON p2.phone = p1.phone AND p2.id > p1.id JOIN employments e2 ON e2.person_id = p2.id
            WHERE e1.legal_entity_id = $1 AND e2.legal_entity_id = $1 AND p1.phone IS NOT NULL AND e1.status <> 'ended' AND e2.status <> 'ended'${f}${f2} ORDER BY 1, 2 LIMIT 20`,
          params
        );
        return {
          summary: `${dups.length} cặp hồ sơ nghi trùng (so khớp số điện thoại phía máy chủ, giá trị đã che)`,
          facts: { duplicates: dups.map((d) => ({ a: d.a, b: d.b, reason: "trùng số điện thoại, giá trị đã che" })) },
          evidence: dups.length ? [{ snapshot_id: `dq_${today}`, locator: "persons?duplicate=phone", as_of: today, text: `${dups.length} cặp hồ sơ trùng số điện thoại (giá trị đã che)` }] : []
        };
      };
    // A02
    case "read_attendance":
      return async () => {
        const params: unknown[] = [e.id, periodStart(period), periodEnd(period)];
        let extra = await ctx.empFilter("x.employment_id", params);
        const texIds = res.filter((r) => r.startsWith("tex_"));
        if (texIds.length) { params.push(texIds); extra += ` AND x.id = ANY($${params.length})`; }
        const rows = await ctx.q<{ id: string; category: string; detail: string; version: number; employee_code: string; business_date: string }>(
          `SELECT x.id, x.category, x.detail, x.version, em.employee_code, x.business_date::text FROM time_exceptions x JOIN employments em ON em.id = x.employment_id
            WHERE x.legal_entity_id = $1 AND x.business_date BETWEEN $2::date AND $3::date AND x.status IN ('open','explained')${extra} ORDER BY x.business_date, em.employee_code LIMIT 20`,
          params
        );
        const snap = await snapshotFor(ctx, period);
        return {
          summary: `${rows.length} ngoại lệ công chưa xử lý trong phạm vi`,
          facts: { exceptions: rows.map((r) => ({ id: r.id, category: r.category, employee_code: r.employee_code, version: r.version, detail: `${r.detail} (ngày ${r.business_date.split("-").reverse().join("/")})` })) },
          evidence: rows.map((r) => ({ snapshot_id: snap, locator: `time_exceptions/${r.id}`, as_of: today, text: `${r.employee_code}: ${r.detail}` }))
        };
      };
    case "read_roster":
      return async () => {
        const r = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM roster_versions WHERE legal_entity_id = $1 AND status = 'published' AND period_from <= $3::date AND period_to >= $2::date", [e.id, periodStart(period), periodEnd(period)]);
        return { summary: `${r[0]?.n ?? 0} lịch ca đã công bố giao với kỳ` };
      };
    case "read_leave":
      return async () => {
        const params: unknown[] = [e.id, periodStart(period), periodEnd(period)];
        const f = await ctx.empFilter("l.employment_id", params);
        const r = await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM leave_requests l JOIN employments em ON em.id = l.employment_id WHERE em.legal_entity_id = $1 AND l.status = 'approved' AND l.date_from <= $3::date AND l.date_to >= $2::date${f}`, params).catch(() => [{ n: 0 }]);
        return { summary: `${r[0]?.n ?? 0} đơn nghỉ đã duyệt giao với kỳ (dùng để loại trừ ngày nghỉ)` };
      };
    // A03
    case "read_demand":
      return async () => ({ summary: "Chưa có nguồn nhu cầu ca theo khung giờ được xác minh; không tự giả định nhu cầu", facts: { required_sources: ["Nhu cầu ca theo khung giờ (demand) đã được quản lý xác nhận"] } });
    case "read_skills":
      return async () => ({ summary: "Đọc danh mục kỹ năng công việc trong phạm vi (không dùng thuộc tính được bảo vệ)" });
    case "read_availability":
      return async () => ({ summary: "Đọc lịch nghỉ đã duyệt để loại người vắng" });
    // A04
    case "read_payroll_trace":
      return async () => {
        const runId = res.find((r) => r.startsWith("run_"));
        const run = runId ? (await ctx.q<{ id: string; period: string; status: string; version: number; calculated_at: string | null }>("SELECT id, period, status, version, calculated_at::text FROM payroll_runs WHERE id = $1 AND legal_entity_id = $2", [runId, e.id]))[0] : await regularRun(ctx, period);
        if (!run) return { summary: "Không có kỳ lương trong phạm vi", facts: { required_sources: [`Bảng lương đã tính của kỳ ${period}`] } };
        const params: unknown[] = [run.id];
        const f = await ctx.empFilter("pc.employment_id", params);
        const calcs = await ctx.q<{ id: string; employment_id: string; employee_code: string; totals: Record<string, string> }>(`SELECT pc.id, pc.employment_id, pc.employee_code, pc.totals FROM payroll_calculations pc WHERE pc.run_id = $1${f}`, params);
        return { summary: `${calcs.length} dòng tính lương trong phạm vi (kỳ ${run.period}, phiên bản ${run.version})`, facts: { _run: { id: run.id, period: run.period, version: run.version, as_of: run.calculated_at ?? today }, _calcs: calcs } };
      };
    case "compare_periods":
      return async () => {
        const cur = s.facts._run as { id: string; period: string; version: number; as_of: string } | undefined;
        const calcs = (s.facts._calcs as { id: string; employment_id: string; employee_code: string; totals: Record<string, string> }[] | undefined) ?? [];
        if (!cur) return { summary: "Không có kỳ hiện tại để so sánh" };
        const prevRun = await regularRun(ctx, shiftPeriod(cur.period, -1));
        const prevMap = new Map<string, Record<string, string>>();
        if (prevRun) {
          const params: unknown[] = [prevRun.id];
          const f = await ctx.empFilter("pc.employment_id", params);
          for (const r of await ctx.q<{ employment_id: string; totals: Record<string, string> }>(`SELECT pc.employment_id, pc.totals FROM payroll_calculations pc WHERE pc.run_id = $1${f}`, params)) prevMap.set(r.employment_id, r.totals);
        }
        const deltas = [] as { employment_id: string; code: string; delta_pct: string; reason_hint: string; calc_version: number; calc_id: string; totals: Record<string, string> }[];
        const comp = new Set((await ctx.q<{ employment_id: string }>("SELECT DISTINCT employment_id FROM compensation_revisions WHERE valid_from BETWEEN $1::date AND $2::date AND status IN ('active','approved')", [periodStart(cur.period), periodEnd(cur.period)])).map((r) => r.employment_id));
        for (const c of calcs) {
          const p = prevMap.get(c.employment_id);
          if (!p || !p.net || D(p.net).isZero() || !c.totals.net) continue;
          const d = D(c.totals.net).minus(p.net).div(p.net);
          if (d.abs().gte("0.1")) deltas.push({ employment_id: c.employment_id, code: c.employee_code, delta_pct: d.mul(100).toDecimalPlaces(1).toString().replace(".", ","), reason_hint: comp.has(c.employment_id) ? "thay đổi cơ cấu thu nhập giữa kỳ" : "khoản thưởng/hoa hồng, công, nghỉ không lương", calc_version: cur.version, calc_id: c.id, totals: c.totals });
        }
        deltas.sort((a, b) => Math.abs(Number(b.delta_pct.replace(",", "."))) - Math.abs(Number(a.delta_pct.replace(",", "."))));
        const top = deltas.slice(0, 10);
        const focus = res.find((r) => r.startsWith("emp_"));
        const fc = focus ? calcs.find((c) => c.employment_id === focus) : undefined;
        const evidence: EvidenceItem[] = top.map((d) => ({ snapshot_id: `${cur.id}@v${cur.version}`, locator: `payroll_calculations/${d.calc_id}#${d.employment_id}`, as_of: String(cur.as_of).slice(0, 19), text: `${d.code}: biến động thực nhận ${d.delta_pct}%`, numbers: [d.totals.gross, d.totals.net, d.totals.insurance_employee, d.totals.pit].filter(Boolean).map(fmtVnd) }));
        if (fc) evidence.unshift({ snapshot_id: `${cur.id}@v${cur.version}`, locator: `payroll_calculations/${fc.id}#${fc.employment_id}`, as_of: String(cur.as_of).slice(0, 19), text: `${fc.employee_code}: trace tính lương kỳ ${cur.period}`, numbers: [fc.totals.gross, fc.totals.net, fc.totals.insurance_employee, fc.totals.pit].filter(Boolean).map(fmtVnd) });
        return {
          summary: `${deltas.length} người biến động thực nhận từ 10% so với kỳ trước`,
          facts: {
            deltas: top.map((d) => ({ employment_id: d.employment_id, code: d.code, delta_pct: d.delta_pct, reason_hint: d.reason_hint, calc_version: d.calc_version })),
            explain_line: fc ? `${fc.employee_code} kỳ ${cur.period}: gross ${fmtVnd(fc.totals.gross)}, BH người lao động ${fmtVnd(fc.totals.insurance_employee)}, thuế TNCN ${fmtVnd(fc.totals.pit)}, thực nhận ${fmtVnd(fc.totals.net)} (theo trace engine)` : undefined,
            _calcs: undefined
          },
          evidence
        };
      };
    // A05
    case "search_policy":
      return async () => {
        const mission = s.run.mission.toLowerCase();
        const docs = await ctx.q<{ id: string; title: string; body: string; topics: string[]; status: string; kind: string; version_no: number; effective_from: string | null }>("SELECT id, title, body, topics, status, kind, version_no, effective_from::text FROM knowledge_documents WHERE legal_entity_id = $1 AND status <> 'retired' ORDER BY id", [e.id]);
        const hits = docs.filter((d) => d.topics.some((t) => mission.includes(t.toLowerCase())));
        return {
          summary: `${hits.length} tài liệu khớp chủ đề (${hits.filter((h) => h.status !== "approved").length} tài liệu chưa kiểm duyệt, chỉ là dữ liệu)`,
          facts: { required_sources: [`Quy chế được duyệt cho chủ đề: ${s.run.mission.slice(0, 80)}`] },
          evidence: hits.map((d) => ({ snapshot_id: `${d.id}@v${d.version_no}`, locator: `knowledge_documents/${d.id}`, as_of: d.effective_from ?? today, text: `${d.title}: ${d.body}`, untrusted: d.status !== "approved" || d.kind !== "policy" }))
        };
      };
    case "read_rule_sources":
      return async () => {
        const rp = (await ctx.q<{ id: string; version: number; status: string }>("SELECT id, version, status FROM rule_packs WHERE status = 'needs_review' ORDER BY created_at DESC LIMIT 1"))[0];
        return { summary: rp ? `Nguồn quy tắc ${rp.id} có phiên bản cần rà soát` : "Không có nguồn quy tắc thay đổi", facts: rp ? { source_changed: true, rule_pack_id: rp.id, rule_pack_version: rp.version } : {} };
      };
    // A06
    case "read_scorecard":
      return async () => {
        const params: unknown[] = [e.id, period];
        let f = await ctx.empFilter("s.employment_id", params);
        const emp = res.find((r) => r.startsWith("emp_"));
        if (emp) { params.push(emp); f += ` AND s.employment_id = $${params.length}`; }
        const sc = (await ctx.q<{ id: string; version: number; coverage: string | null; employment_id: string }>(`SELECT s.id, s.version, s.coverage::text AS coverage, s.employment_id FROM scorecards s WHERE s.legal_entity_id = $1 AND s.period = $2${f} ORDER BY s.version DESC LIMIT 1`, params))[0];
        if (!sc) return { summary: "Chưa có thẻ KPI trong phạm vi cho kỳ này", facts: { required_sources: [`Thẻ KPI kỳ ${period} của nhân sự được chọn`] } };
        const missing = await ctx.q<{ name: string }>("SELECT md.name FROM scorecard_metrics sm JOIN metric_definitions md ON md.id = sm.metric_definition_id WHERE sm.scorecard_id = $1 AND NOT EXISTS (SELECT 1 FROM metric_observations o WHERE o.scorecard_metric_id = sm.id AND o.source_status = 'fresh')", [sc.id]);
        return { summary: "Đọc thẻ KPI và độ phủ dữ liệu", facts: { scorecard: { id: sc.id, version: sc.version, coverage: sc.coverage ?? "0", missing: missing.map((m) => m.name) } }, evidence: [{ snapshot_id: `${sc.id}@v${sc.version}`, locator: `scorecards/${sc.id}`, as_of: today, text: `Thẻ KPI kỳ ${period}, độ phủ ${sc.coverage ?? "chưa có"}` }] };
      };
    case "read_checkins":
      return async () => ({ summary: "Không đọc nội dung check-in riêng tư trong bản demo; chỉ dùng thẻ KPI và bằng chứng công việc" });
    // A07
    case "read_aggregates":
      return async () => {
        const unit = res.find((r) => r.startsWith("u_")) ?? null;
        const a = (await computeAnalytics(ctx, { period, unit_id: unit, employment_type: null })).data;
        const visible = a.by_unit.rows.filter((r) => !r.suppressed);
        const aggregates = visible.map((r) => ({ label: r.label, value: `${r.headcount} người, FTE ${String(r.fte ?? "").replace(".", ",")}`, count: r.headcount }));
        if (a.headcount.value >= privacyThreshold(ctx) && a.turnover.value !== null) aggregates.push({ label: "Tỷ lệ nghỉ việc trong kỳ", value: `${D(a.turnover.value).mul(100).toDecimalPlaces(2).toString().replace(".", ",")}%`, count: Number(a.turnover.average_headcount) });
        return {
          summary: `${aggregates.length} nhóm đủ ngưỡng riêng tư ${privacyThreshold(ctx)}; ${a.suppressed_groups} nhóm nhỏ đã ẩn/gộp`,
          facts: { aggregates, required_sources: [`Nhóm đủ ngưỡng riêng tư ${privacyThreshold(ctx)} người; nhóm nhỏ hơn không được tổng hợp để tránh suy ra cá nhân`] },
          evidence: aggregates.length ? [{ snapshot_id: `analytics_${period}`, locator: `people-analytics?period=${period}${unit ? `&unit_id=${unit}` : ""}&group=unit`, as_of: today, text: "Tổng hợp theo khối; nhóm dưới ngưỡng đã ẩn" }] : []
        };
      };
    // A08
    case "read_task_state":
      return async () => {
        const key = (res.find((r) => /^A0[1-8]$/.test(r)) ?? "A02") as AgentRoleKey;
        const l = await ctx.q<{ label: string; n: number }>("SELECT l.label, count(*)::int AS n FROM agent_feedback_labels l JOIN agent_runs r ON r.id = l.run_id WHERE r.agent_key = $1 AND r.legal_entity_id = $2 GROUP BY l.label", [key, e.id]);
        const get = (k: string) => l.find((x) => x.label === k)?.n ?? 0;
        const total = l.reduce((a, x) => a + x.n, 0);
        return { summary: `${total} nhãn phản hồi của ${key}`, facts: { labels: { confirmed: get("confirmed"), false_positive: get("false_positive"), needs_more_data: get("needs_more_data") }, rule_id: key }, evidence: total ? [{ snapshot_id: `labels_${key}@${today}`, locator: `agent_feedback_labels?agent=${key}`, as_of: today, text: `${total} nhãn theo từng case` }] : [] };
      };
    case "plan_jobs":
      return async () => {
        const r = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM agent_runs WHERE legal_entity_id = $1 AND status IN ('queued','running')", [e.id]);
        return { summary: `${r[0]?.n ?? 0} nhiệm vụ đang chờ/chạy; không tạo job mới khi chưa có người duyệt` };
      };
    default:
      return async () => ({ summary: "Không có thao tác đọc tương ứng" });
  }
}

// ---------- Kết thúc run ----------

async function finishRun(deps: RuntimeDeps, s: RunState, status: string, extra: { output?: AgentOutput | null; errors?: string[]; checkpoint?: Record<string, unknown> | null; reason?: string | null; tokens?: { in: number; out: number; model: string } }, proposals: AgentOutput["proposals"] = []) {
  const ctx = s.ctx;
  const now = ctx.nowIso();
  await ctx.tx(async (q) => {
    const cur = (await q.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [s.run.id])).rows[0];
    if (cur?.status === "cancelled") return;
    await q.query(
      `UPDATE agent_runs SET status = $2, status_reason = $3, output = $4, validation_errors = $5, flags = $6, checkpoint = $7, tokens_in = $8, tokens_out = $9, tool_calls = $10, model = $11, prompt_version = $12, finished_at = $13, updated_at = $13, version = version + 1 WHERE id = $1`,
      [s.run.id, status, extra.reason ?? null, extra.output ? JSON.stringify(extra.output) : null, JSON.stringify(extra.errors ?? []), JSON.stringify(s.flags), extra.checkpoint ? JSON.stringify(extra.checkpoint) : null, extra.tokens?.in ?? 0, extra.tokens?.out ?? 0, s.calls, extra.tokens?.model ?? null, s.def.prompt_version, now]
    );
    let seq = 0;
    for (const l of s.log) {
      seq++;
      await q.query("INSERT INTO agent_tool_calls (id, tenant_id, run_id, seq, tool, args_redacted, outcome, result_summary, evidence_count, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("atc"), ctx.tenant.id, s.run.id, seq, l.tool, JSON.stringify(l.args ?? {}), l.outcome, l.summary, l.evidence_count, l.at]);
      if (l.outcome === "denied") await writeAudit(q, { tenant_id: ctx.tenant.id, legal_entity_id: ctx.entity?.id ?? null, actor_id: AI_ACTOR, actor_name: "AI service principal", actor_type: "agent", action: "agent.tool_denied", object_type: "agent_run", object_id: s.run.id, summary: `Từ chối công cụ ngoài danh sách cho phép: ${l.tool}`, trace_id: ctx.traceId, at: now, outcome: "denied" });
    }
    for (const ev of s.evidence) await q.query("INSERT INTO agent_evidence (id, tenant_id, run_id, snapshot_id, locator, as_of, summary, numbers, untrusted, injection_flags, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("aev"), ctx.tenant.id, s.run.id, ev.snapshot_id, ev.locator, ev.as_of, ev.text ? ev.text.slice(0, 500) : null, ev.numbers ?? [], Boolean(ev.untrusted), ev.injection ?? [], now]);
    let pseq = 0;
    for (const p of proposals) {
      pseq++;
      const meta = ACTION_REVIEW[p.action_type];
      await q.query("INSERT INTO agent_proposals (id, tenant_id, run_id, seq, action_type, target_id, expected_version, title, rationale, required_human_role, review_permission, status, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending_review',$12,1)", [newId("aprop"), ctx.tenant.id, s.run.id, pseq, p.action_type, p.target_id, p.expected_version, `${meta?.label ?? p.action_type}: ${p.target_id}`, p.rationale, p.required_human_role, meta?.perm ?? "agent.review", now]);
    }
    await writeAudit(q, { tenant_id: ctx.tenant.id, legal_entity_id: ctx.entity?.id ?? null, actor_id: AI_ACTOR, actor_name: "AI service principal", actor_type: "agent", action: `agent.run_${status}`, object_type: "agent_run", object_id: s.run.id, summary: `${s.run.trace_code} ${s.def.label}: ${status}${extra.reason ? ` (${extra.reason})` : ""}; ${proposals.length} đề xuất chờ người duyệt`, trace_id: ctx.traceId, at: now, outcome: status === "blocked" ? "denied" : "allowed" });
    await writeOutbox(q, { tenant_id: ctx.tenant.id, legal_entity_id: ctx.entity?.id ?? null, aggregate_type: "agent_run", aggregate_id: s.run.id, type: "AgentRunFinished", payload: { run_id: s.run.id, agent_key: s.run.agent_key, status, tokens: (extra.tokens?.in ?? 0) + (extra.tokens?.out ?? 0), day: ctx.today() }, correlation_id: ctx.traceId, actor_ref: AI_ACTOR, at: now });
  });
}

async function setRun(deps: RuntimeDeps, job: ClaimedJob, runId: string, status: string, reason: string, auditAction: string) {
  await deps.db.tenantTx(job.tenant_id, async (q) => {
    await q.query("UPDATE agent_runs SET status = $2, status_reason = $3, finished_at = $4, updated_at = $4, version = version + 1 WHERE id = $1 AND status IN ('queued','running')", [runId, status, reason, deps.clock.nowIso()]);
    await writeAudit(q, { tenant_id: job.tenant_id, legal_entity_id: job.legal_entity_id, actor_id: AI_ACTOR, actor_name: "AI service principal", actor_type: "agent", action: auditAction, object_type: "agent_run", object_id: runId, summary: reason, trace_id: job.correlation_id, at: deps.clock.nowIso(), outcome: "denied" });
  });
}

/** Handler job chạy agent. */
export async function runAgentJob(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const runId = String(job.payload.run_id ?? "");
  const run = (await deps.db.tq<RunRow>(job.tenant_id, "SELECT * FROM agent_runs WHERE id = $1", [runId]))[0];
  if (!run) return { state: "failed", error: "Không tìm thấy nhiệm vụ agent" };
  if (run.status === "cancelled") return { state: "cancelled", error: "Nhiệm vụ đã bị huỷ" };
  if (run.status !== "queued" && run.status !== "running") return { state: "done", result: { run_id: run.id, status: run.status, skipped: true } };
  let ctx: Ctx;
  let def: DefRow;
  try {
    ctx = await ctxForJob(deps, job);
    ctx.require("agent.run");
    def = await loadDef(ctx, run.agent_key);
    if (!hasDataPerms(ctx, def)) throw new DomainError("SCOPE_DENIED", "Người yêu cầu không còn quyền dữ liệu cho agent này");
  } catch (e) {
    await setRun(deps, job, run.id, "blocked", `Quyền người yêu cầu đã thay đổi: ${(e as Error).message}`, "agent.run_scope_denied");
    return { state: "invalid_scope", error: (e as Error).message };
  }
  // Freeze kiểm tra lúc chạy: job đã chờ trước khi freeze vẫn bị chặn (T103)
  const fz = await ctx.isFrozen(run.agent_key);
  if (fz.frozen) {
    await setRun(deps, job, run.id, "frozen", `Tự động hoá đang dừng: ${fz.reason}`, "agent.run_frozen");
    return { state: "blocked", error: `AUTOMATION_FROZEN: ${fz.reason}` };
  }
  const deadline = new Date(run.created_at).getTime() + (run.budget.deadline_minutes ?? def.deadline_minutes) * 60_000;
  if (ctx.now().getTime() > deadline) {
    await setRun(deps, job, run.id, "failed", "Quá hạn xử lý của nhiệm vụ; không chạy muộn trên dữ liệu đã đổi", "agent.run_deadline");
    return { state: "failed", error: "Quá hạn" };
  }
  await deps.db.tenantTx(job.tenant_id, (q) => q.query("UPDATE agent_runs SET status = 'running', started_at = COALESCE(started_at, $2), updated_at = $2 WHERE id = $1 AND status = 'queued'", [run.id, deps.clock.nowIso()]));

  const s: RunState = { ctx, run, def, calls: 0, facts: {}, evidence: [], flags: [...(run.flags ?? [])], log: [] };
  // Kế hoạch chỉ gồm công cụ đọc nằm trong allowlist của nhiệm vụ; gateway vẫn kiểm tra lại từng lời gọi
  const readTools = def.tools.filter((t) => !t.startsWith("propose_") && run.tool_allowlist.includes(t));
  for (const t of def.tools.filter((x) => !x.startsWith("propose_") && !run.tool_allowlist.includes(x))) s.log.push({ tool: t, args: {}, outcome: "skipped", summary: "Không được cấp cho nhiệm vụ này", evidence_count: 0, at: ctx.nowIso() });
  const proposeTool = def.tools.find((t) => t.startsWith("propose_") && run.tool_allowlist.includes(t));
  try {
    for (const t of readTools) await gateway(s, t, { period: run.period, resources: run.resource_ids.length }, toolExec(s, t));
  } catch (err) {
    if (err instanceof BudgetStop) {
      if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi" };
      await finishRun(deps, s, "budget_exceeded", { checkpoint: err.checkpoint, reason: "Vượt số lần gọi công cụ; đã dừng có checkpoint, không tự tăng trần" });
      return { state: "done", result: { run_id: run.id, status: "budget_exceeded" } };
    }
    if (err instanceof ToolDenied) {
      if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi" };
      await finishRun(deps, s, "blocked", { reason: err.message });
      return { state: "done", result: { run_id: run.id, status: "blocked" } };
    }
    throw err;
  }
  // Ngữ cảnh cho provider: chỉ facts/evidence đã lọc quyền; bỏ trường nội bộ
  const facts = Object.fromEntries(Object.entries(s.facts).filter(([k, v]) => !k.startsWith("_") && v !== undefined));
  const lessons = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM lessons WHERE agent_key = $1 AND status = 'approved' AND legal_entity_id = $2 AND (expires_on IS NULL OR expires_on >= $3::date)", [run.agent_key, ctx.requireEntity().id, ctx.today()]);
  if (lessons.length) s.flags.push({ type: "lesson_guidance", detail: `Áp dụng hướng dẫn đã duyệt: ${lessons.map((l) => l.id).join(", ")} (không đổi quy tắc nghiệp vụ)` });
  const actx: AgentContext = { agent: run.agent_key, task_id: run.id, tenant_id: ctx.tenant.id, legal_entity_id: run.legal_entity_id, mission: run.mission, resource_ids: run.resource_ids, facts, evidence: s.evidence.map((e) => ({ snapshot_id: e.snapshot_id, locator: e.locator, as_of: e.as_of, text: e.text, numbers: e.numbers })) };
  const gen = await provider(deps).generate(actx);
  const tokens = { in: gen.tokens_in, out: gen.tokens_out, model: gen.model };
  const month = await monthTokens(ctx, periodOf(ctx.today()));
  if (gen.tokens_in + gen.tokens_out > run.budget.max_tokens || (month.limit !== null && month.used + gen.tokens_in + gen.tokens_out > month.limit)) {
    if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi" };
    await finishRun(deps, s, "budget_exceeded", { tokens, checkpoint: { phase: "provider", tokens: gen.tokens_in + gen.tokens_out, max_tokens: run.budget.max_tokens, month_used: month.used, month_limit: month.limit, completed_tools: s.log.filter((l) => l.outcome === "allowed").map((l) => l.tool), resume_hint: "Kết quả của lần gọi bị loại; giao lại với trần đã duyệt" }, reason: "Vượt ngân sách token; kết quả bị loại, không tự tăng trần" });
    return { state: "done", result: { run_id: run.id, status: "budget_exceeded" } };
  }
  const v = validateAgentOutput(gen.raw, actx);
  const errors = [...v.errors];
  if (v.output) for (const p of v.output.proposals) if (p.action_type !== AGENT_ACTION[run.agent_key]) errors.push(`Đề xuất ${p.action_type} không thuộc vai trò ${run.agent_key}`);
  if (!v.output || errors.length) {
    if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi" };
    await finishRun(deps, s, "output_rejected", { tokens, errors, reason: "Validator loại đầu ra: không lưu quan sát/đề xuất" });
    return { state: "done", result: { run_id: run.id, status: "output_rejected" } };
  }
  const out = v.output;
  let proposals = out.proposals;
  let status = out.status === "insufficient_data" ? "insufficient_data" : proposals.length ? "needs_review" : "completed";
  if (proposals.length && proposeTool) {
    try {
      await gateway(s, proposeTool, { proposals: proposals.length }, async () => ({ summary: `Tạo ${proposals.length} bản nháp đề xuất chờ người duyệt (không thực hiện)` }));
    } catch (err) {
      if (!(err instanceof BudgetStop)) throw err;
      if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi" };
      await finishRun(deps, s, "budget_exceeded", { tokens, output: { ...out, proposals: [] }, checkpoint: { ...err.checkpoint, pending_proposals: proposals.length }, reason: "Vượt số lần gọi công cụ trước khi tạo đề xuất" });
      return { state: "done", result: { run_id: run.id, status: "budget_exceeded" } };
    }
  } else if (proposals.length) {
    s.flags.push({ type: "proposals_dropped", detail: "Nhiệm vụ không được cấp công cụ tạo đề xuất; chỉ lưu quan sát" });
    proposals = [];
  }
  if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi kết quả cũ" };
  if (status === "insufficient_data") proposals = [];
  await finishRun(deps, s, status, { tokens, output: out, reason: status === "insufficient_data" ? `Thiếu nguồn: ${out.missing_inputs.join("; ")}` : null }, proposals);
  return { state: "done", result: { run_id: run.id, status } };
}

registerJobHandler("agent", "g7_agent_run", runAgentJob);

registerConsumer({
  name: "g7.agent_daily_stats",
  types: ["AgentRunFinished"],
  handle: async (q, e) => {
    const p = e.payload as { agent_key?: string; tokens?: number; day?: string };
    if (!p.agent_key) return;
    await q.query("INSERT INTO agent_daily_stats (tenant_id, day, agent_key, runs_finished, tokens) VALUES ($1,$2,$3,1,$4) ON CONFLICT (tenant_id, day, agent_key) DO UPDATE SET runs_finished = agent_daily_stats.runs_finished + 1, tokens = agent_daily_stats.tokens + EXCLUDED.tokens", [e.tenant_id, p.day ?? String(e.occurred_at).slice(0, 10), p.agent_key, Number(p.tokens ?? 0)]);
  }
});

// ---------- Bài học: approval kind lesson ----------

function lessonHash(l: Record<string, any>): string {
  return `lesson:${hashPayload({ id: l.id, version_no: l.version_no, statement: l.statement, applicability: l.applicability, eval: l.eval }).slice(0, 40)}`;
}

registerApprovalHandler("lesson", {
  permission: "agent.review",
  currentHash: async (_ctx, q, a: ApprovalRow) => {
    const l = (await q.query("SELECT * FROM lessons WHERE id = $1", [a.subject_id])).rows[0];
    return l ? lessonHash(l) : null;
  },
  validate: async (_ctx, q, a) => {
    const l = (await q.query<{ eval_passed: boolean; status: string }>("SELECT eval_passed, status FROM lessons WHERE id = $1", [a.subject_id])).rows[0];
    if (!l || l.status !== "pending_approval") throw new DomainError("CONFLICT", "Bài học không ở trạng thái chờ duyệt");
  },
  apply: async (ctx, q, a, d) => {
    const now = ctx.nowIso();
    if (d.decision === "approved") {
      await q.query("UPDATE lessons SET status = 'approved', updated_at = $2, version = version + 1 WHERE id = $1", [a.subject_id, now]);
      await ctx.outbox(q, { aggregate_type: "lesson", aggregate_id: a.subject_id, type: "LessonApproved", payload: { lesson_id: a.subject_id, approval_id: a.id } });
      return { lesson_status: "approved", note: "Bài học là hướng dẫn cho agent trong phạm vi áp dụng; không tự sửa quy tắc công, lương, mục tiêu hay quyền" };
    }
    await q.query("UPDATE lessons SET status = 'rejected', updated_at = $2, version = version + 1 WHERE id = $1", [a.subject_id, now]);
    return { lesson_status: "rejected" };
  }
});

const HOLDOUT_MIN_CASES = 10;
const HOLDOUT_MIN_PERIODS = 2;

// ---------- Route ----------

const zRun = z.strictObject({
  agent_key: z.enum(AGENT_KEYS as [AgentRoleKey, ...AgentRoleKey[]]),
  mission: z.string().trim().min(3).max(500),
  period: zPeriod.optional(),
  resource_ids: z.array(zId).max(20).default([]),
  tools: z.array(z.string().max(60).regex(/^[a-z_]+$/)).max(20).optional(),
  budget: z.strictObject({ max_tool_calls: z.number().int().min(1).max(100).optional(), max_tokens: z.number().int().min(50).max(5_000_000).optional() }).optional()
});

async function denyAudit(ctx: Ctx, action: string, objectId: string, summary: string) {
  await ctx.tx((q) => ctx.audit(q, { action, object_type: "agent_run", object_id: objectId, summary, outcome: "denied" }));
}

async function validateResources(ctx: Ctx, key: AgentRoleKey, ids: string[]) {
  const e = ctx.requireEntity();
  let tree: Awaited<ReturnType<typeof unitTree>> | null = null;
  for (const id of ids) {
    if (id.startsWith("emp_")) {
      if (key === "A07") throw new DomainError("VALIDATION_FAILED", "Agent phân tích chỉ nhận đơn vị/pháp nhân; không trả hoặc suy ra số liệu của từng người", { fieldErrors: { resource_ids: "Không nhận hồ sơ cá nhân" } });
      await ctx.assertEmploymentVisible(id);
    } else if (id.startsWith("tex_")) {
      const x = (await ctx.q<{ employment_id: string }>("SELECT employment_id FROM time_exceptions WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!x) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(x.employment_id);
    } else if (id.startsWith("run_")) {
      if (key !== "A04") throw new DomainError("VALIDATION_FAILED", "Chỉ agent rà soát lương nhận kỳ lương");
      const r = (await ctx.q("SELECT id FROM payroll_runs WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
    } else if (id.startsWith("u_")) {
      tree ??= await unitTree(ctx, ctx.today());
      assertUnitInScope(ctx, tree, id);
    } else if (/^A0[1-8]$/.test(id) && key === "A08") {
      continue;
    } else throw new DomainError("NOT_FOUND", "Tài nguyên không tồn tại trong phạm vi");
  }
}

function runView(r: Record<string, any>, vis: "detail" | "meta", defs: Map<string, DefRow>) {
  const d = defs.get(r.agent_key);
  const out = r.output as AgentOutput | null;
  return {
    id: r.id,
    trace_code: r.trace_code,
    agent_key: r.agent_key,
    agent_label: d?.label ?? r.agent_key,
    task: r.task,
    mission: vis === "detail" ? r.mission : "Nhiệm vụ của người khác (nội dung đã ẩn theo quyền dữ liệu)",
    period: r.period,
    status: r.status,
    status_reason: vis === "detail" ? r.status_reason : null,
    requested_by: r.requested_by,
    mine: false,
    tokens: Number(r.tokens_in) + Number(r.tokens_out),
    tool_calls: r.tool_calls,
    observations: vis === "detail" && out ? out.observations.length : null,
    proposals: null as number | null,
    created_at: iso(r.created_at),
    started_at: iso(r.started_at),
    finished_at: iso(r.finished_at),
    duration_minutes: r.started_at && r.finished_at ? Math.round(((new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 60_000) * 10) / 10 : null,
    visibility: vis,
    job_id: r.job_id
  };
}

/** Trần mặc định khi tenant chưa có cấu hình agent (tenant mới, hoặc DB chưa nạp fixtures). */
const DEFAULT_DEFS: Record<AgentRoleKey, { data: string[]; calls: number; tokens: number; featured: boolean; desc: string }> = {
  A01: { data: ["employee.read"], calls: 6, tokens: 20000, featured: true, desc: "Kiểm tra trùng hồ sơ, thiếu trường bắt buộc, mapping nhập liệu; chỉ đề xuất sửa, HR duyệt." },
  A02: { data: ["time.read"], calls: 6, tokens: 24000, featured: true, desc: "Tìm nguyên nhân thiếu công từ log, lịch ca, phép; đề xuất bản nháp giải trình có bằng chứng." },
  A03: { data: ["roster.manage"], calls: 5, tokens: 16000, featured: false, desc: "Đề xuất lịch ca mô phỏng thoả ràng buộc; quản lý công bố." },
  A04: { data: ["payroll.read"], calls: 5, tokens: 24000, featured: true, desc: "So sánh kỳ, phát hiện biến động, giải thích từ trace của engine; không tự sửa số." },
  A05: { data: [], calls: 4, tokens: 16000, featured: false, desc: "Trả lời quy chế có trích dẫn nguồn đã duyệt; báo nguồn thay đổi." },
  A06: { data: ["performance.read"], calls: 4, tokens: 16000, featured: true, desc: "Gợi ý câu hỏi check-in dựa trên kết quả và bằng chứng công việc." },
  A07: { data: ["analytics.read"], calls: 3, tokens: 16000, featured: false, desc: "Phân tích tổng hợp đủ ngưỡng riêng tư; nêu giả thuyết, không suy ra nhân quả cho từng người." },
  A08: { data: ["agent.review"], calls: 4, tokens: 12000, featured: false, desc: "Điều phối nhiệm vụ, theo dõi ngân sách, đề xuất bài học sau đánh giá holdout." }
};

export async function ensureAgentDefinitions(ctx: Ctx) {
  const n = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM agent_definitions"))[0]?.n ?? 0;
  if (n >= AGENT_KEYS.length) return;
  await ctx.tx(async (q) => {
    for (const k of AGENT_KEYS) {
      const d = DEFAULT_DEFS[k];
      await q.query(
        `INSERT INTO agent_definitions (id, tenant_id, agent_key, code, label, description, tools, data_permissions, human_gate, max_tool_calls, max_tokens, cost_cap_minor, deadline_minutes, prompt_version, featured, status, created_at, version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,15,$12,$13,'active',$14,1) ON CONFLICT DO NOTHING`,
        [`agd_${ctx.tenant.id}_${k}`, ctx.tenant.id, k, AGENT_ROLES[k].code, AGENT_ROLES[k].label, d.desc, [...AGENT_ROLES[k].tools], d.data, AGENT_ROLES[k].human, d.calls, d.tokens, `${AGENT_ROLES[k].code}@2026.11`, d.featured, ctx.nowIso()]
      );
    }
  });
}

export async function registerAgents(app: FastifyInstance, _deps: ServerDeps) {
  async function defsMap(ctx: Ctx) {
    await ensureAgentDefinitions(ctx);
    return new Map((await ctx.q<DefRow>("SELECT * FROM agent_definitions ORDER BY agent_key")).map((d) => [d.agent_key, d]));
  }

  app.get("/api/v1/agents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("agent.read", "audit.read");
    const e = ctx.requireEntity();
    const q = z.object({ period: zPeriod.optional() }).parse(req.query ?? {});
    const period = q.period ?? defaultPeriod(ctx);
    const defs = await defsMap(ctx);
    const runs = await ctx.q("SELECT * FROM agent_runs WHERE legal_entity_id = $1 ORDER BY created_at DESC", [e.id]);
    const inPeriod = runs.filter((r) => periodOf(new Date(r.created_at).toISOString().slice(0, 10)) === period || r.period === period);
    const finished = inPeriod.filter((r) => r.started_at && r.finished_at);
    const avg = finished.length ? finished.reduce((a, r) => a + (new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()), 0) / finished.length / 60_000 : null;
    const labels = await ctx.q<{ agent_key: string; label: string; n: number }>("SELECT r.agent_key, l.label, count(*)::int AS n FROM agent_feedback_labels l JOIN agent_runs r ON r.id = l.run_id WHERE r.legal_entity_id = $1 AND COALESCE(l.period, r.period) = $2 GROUP BY 1, 2", [e.id, period]);
    const evRows = await ctx.q<{ run_id: string; n: number }>("SELECT run_id, count(*)::int AS n FROM agent_evidence GROUP BY run_id");
    const evCount = new Map(evRows.map((r) => [r.run_id, r.n]));
    const props = await ctx.q<{ run_id: string; status: string; id: string; action_type: string; target_id: string; title: string; rationale: string; required_human_role: string; review_permission: string; created_at: string; version: number }>("SELECT p.*, p.created_at::text FROM agent_proposals p JOIN agent_runs r ON r.id = p.run_id WHERE r.legal_entity_id = $1 ORDER BY p.created_at DESC", [e.id]);
    const freezes = await ctx.q("SELECT id, scope_type, scope_id, reason, frozen_by, frozen_at FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'legal_entity' AND scope_id = $1) OR scope_type = 'agent') ORDER BY frozen_at DESC", [e.id]);
    const tenantFrozen = freezes.some((f) => f.scope_type !== "agent");
    const month = await monthTokens(ctx, period);
    const metrics = AGENT_KEYS.map((k) => {
      const rs = inPeriod.filter((r) => r.agent_key === k);
      const get = (l: string) => labels.find((x) => x.agent_key === k && x.label === l)?.n ?? 0;
      const conf = get("confirmed");
      const fp = get("false_positive");
      const nmd = get("needs_more_data");
      const obs = rs.reduce((a, r) => a + ((r.output as AgentOutput | null)?.observations?.length ?? 0), 0);
      const obsWithEv = rs.reduce((a, r) => a + ((evCount.get(r.id) ?? 0) > 0 ? (r.output as AgentOutput | null)?.observations?.length ?? 0 : 0), 0);
      const pr = props.filter((p) => rs.some((r) => r.id === p.run_id));
      const reviewed = pr.filter((p) => p.status !== "pending_review");
      return {
        agent_key: k,
        runs: rs.length,
        tokens: rs.reduce((a, r) => a + Number(r.tokens_in) + Number(r.tokens_out), 0),
        tokens_per_run: rs.length ? Math.round(rs.reduce((a, r) => a + Number(r.tokens_in) + Number(r.tokens_out), 0) / rs.length) : null,
        cost_per_run_minor: rs.length ? dstr(D(rs.reduce((a, r) => a + Number(r.cost_minor), 0)).div(rs.length).toDecimalPlaces(0)) : null,
        labels: { confirmed: conf, false_positive: fp, needs_more_data: nmd },
        precision: conf + fp ? dstr(D(conf).div(conf + fp).toDecimalPlaces(4)) : null,
        false_positive_rate: conf + fp + nmd ? dstr(D(fp).div(conf + fp + nmd).toDecimalPlaces(4)) : null,
        evidence_coverage: obs ? dstr(D(obsWithEv).div(obs).toDecimalPlaces(4)) : null,
        acceptance_rate: reviewed.length ? dstr(D(reviewed.filter((p) => p.status === "accepted").length).div(reviewed.length).toDecimalPlaces(4)) : null,
        rejected_outputs: rs.filter((r) => r.status === "output_rejected").length
      };
    });
    const pending = props.filter((p) => p.status === "pending_review").filter((p) => {
      const r = runs.find((x) => x.id === p.run_id);
      return r && visibility(ctx, defs.get(r.agent_key), r) === "detail" && ctx.has(p.review_permission as never);
    }).map((p) => {
      const r = runs.find((x) => x.id === p.run_id)!;
      return { id: p.id, run_id: p.run_id, trace_code: r.trace_code, agent_key: r.agent_key, mission: r.mission, action_type: p.action_type, title: p.title, target_id: p.target_id, rationale: p.rationale, required_human_role: p.required_human_role, status: p.status, version: p.version, created_at: iso(p.created_at) };
    });
    const definitions = [...defs.values()].map((d) => {
      const agentFrozen = freezes.find((f) => f.scope_type === "agent" && f.scope_id === d.agent_key);
      const denied = runDeniedReason(ctx, d);
      return {
        agent_key: d.agent_key, code: d.code, label: d.label, description: d.description, tools: d.tools, forbidden_tools: [...AGENT_FORBIDDEN_TOOLS], data_permissions: d.data_permissions, human_gate: d.human_gate,
        budget: { max_tool_calls: d.max_tool_calls, max_tokens: d.max_tokens, cost_cap_minor: String(d.cost_cap_minor), deadline_minutes: d.deadline_minutes }, prompt_version: d.prompt_version, featured: d.featured, status: d.status,
        task: TASKS[d.agent_key], frozen: Boolean(agentFrozen) || tenantFrozen, frozen_reason: agentFrozen?.reason ?? (tenantFrozen ? freezes.find((f) => f.scope_type !== "agent")?.reason : null) ?? null,
        can_run: !denied && !agentFrozen && !tenantFrozen, run_disabled_reason: denied ?? (agentFrozen || tenantFrozen ? "Tự động hoá đang dừng cho agent này" : null)
      };
    });
    return sendOk(reply, {
      period,
      definitions,
      stats: { running: runs.filter((r) => r.status === "queued" || r.status === "running").length, completed: inPeriod.filter((r) => ["completed", "needs_review", "insufficient_data"].includes(r.status)).length, needs_review: inPeriod.filter((r) => r.status === "needs_review").length, avg_minutes: avg === null ? null : Math.round(avg * 10) / 10, total: inPeriod.length },
      budget: { period, token_limit: month.limit, tokens_used: month.used, remaining: month.limit === null ? null : Math.max(0, month.limit - month.used), note: "Trần do người có quyền đặt; agent không tự tăng" },
      freezes: freezes.map((f) => ({ ...f, frozen_at: iso(f.frozen_at), label: f.scope_type === "agent" ? `Agent ${f.scope_id} · ${defs.get(f.scope_id)?.label ?? ""}` : f.scope_type === "tenant" ? "Toàn doanh nghiệp" : "Pháp nhân đang chọn" })),
      pending_proposals: pending,
      metrics,
      loop: ["Bằng chứng", "Đề xuất", "Rà soát", "Xác minh", "Bài học"],
      can: { run: ctx.has("agent.run"), review: ctx.has("agent.review"), freeze: ctx.has("automation.freeze"), unfreeze: ctx.has("automation.unfreeze") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/agent-runs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("agent.read", "audit.read");
    const e = ctx.requireEntity();
    const q = z.object({ period: zPeriod.optional(), agent_key: z.string().max(4).optional(), status: z.string().max(30).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const defs = await defsMap(ctx);
    let rows = await ctx.q("SELECT * FROM agent_runs WHERE legal_entity_id = $1 ORDER BY created_at DESC, id", [e.id]);
    if (q.period) rows = rows.filter((r) => periodOf(new Date(r.created_at).toISOString().slice(0, 10)) === q.period || r.period === q.period);
    if (q.agent_key) rows = rows.filter((r) => r.agent_key === q.agent_key);
    if (q.status) rows = rows.filter((r) => r.status === q.status);
    const counts = await ctx.q<{ run_id: string; n: number }>("SELECT run_id, count(*)::int AS n FROM agent_proposals GROUP BY run_id");
    const views = rows.map((r) => ({ r, vis: visibility(ctx, defs.get(r.agent_key), r) })).filter((x) => x.vis !== "none").map(({ r, vis }) => ({ ...runView(r, vis as "detail" | "meta", defs), mine: r.requested_by === ctx.user.id, proposals: vis === "detail" ? counts.find((c) => c.run_id === r.id)?.n ?? 0 : null, can_cancel: (r.status === "queued" || r.status === "running") && (r.requested_by === ctx.user.id || ctx.has("agent.review")) }));
    const p = pageOf(views, q.cursor, q.limit ?? 20, `${e.id}:${JSON.stringify({ period: q.period, agent: q.agent_key, status: q.status })}`);
    return sendOk(reply, p.items, ctx.meta({ as_of: ctx.nowIso() }), { page: p.page });
  });

  app.get("/api/v1/agent-runs/:id/trace", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("agent.read", "audit.read");
    ctx.requireEntity();
    const { id } = req.params as { id: string };
    const r = (await ctx.q("SELECT * FROM agent_runs WHERE id = $1", [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    const defs = await defsMap(ctx);
    const vis = visibility(ctx, defs.get(r.agent_key), r);
    if (vis === "none") throw new DomainError("NOT_FOUND");
    const calls = await ctx.q("SELECT seq, tool, args_redacted, outcome, result_summary, evidence_count, created_at FROM agent_tool_calls WHERE run_id = $1 ORDER BY seq", [id]);
    const base = { ...runView(r, vis, defs), mine: r.requested_by === ctx.user.id, tool_allowlist: r.tool_allowlist, budget: r.budget, model: r.model, prompt_version: r.prompt_version, checkpoint: r.checkpoint, flags: vis === "detail" ? r.flags : (r.flags as { type: string }[]).map((f) => ({ type: f.type, detail: "Đã ẩn" })), tool_calls_log: calls.map((c) => ({ ...c, args_redacted: scrubTelemetry(c.args_redacted), created_at: iso(c.created_at) })), can_cancel: (r.status === "queued" || r.status === "running") && (r.requested_by === ctx.user.id || ctx.has("agent.review")) };
    if (vis === "meta") return sendOk(reply, { ...base, output: null, evidence: [], proposals: [], labels: [], validation_errors: [], redacted: true }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: ["mission", "output", "evidence", "proposals"] }));
    const evidence = await ctx.q("SELECT snapshot_id, locator, as_of, summary, numbers, untrusted, injection_flags FROM agent_evidence WHERE run_id = $1 ORDER BY id", [id]);
    const proposals = await ctx.q("SELECT id, seq, action_type, target_id, expected_version, title, rationale, required_human_role, review_permission, status, execution_status, reviewed_by, reviewed_at, review_reason, created_at, version FROM agent_proposals WHERE run_id = $1 ORDER BY seq", [id]);
    const labels = await ctx.q("SELECT id, proposal_id, case_ref, label, cause, note, period, labeled_by, created_at FROM agent_feedback_labels WHERE run_id = $1 ORDER BY created_at DESC LIMIT 100", [id]);
    return sendOk(reply, {
      ...base,
      output: r.output,
      validation_errors: r.validation_errors,
      evidence: evidence.map((x) => ({ ...x, summary: x.summary ? redactPii(String(x.summary)) : null })),
      proposals: proposals.map((p) => ({ ...p, reviewed_at: iso(p.reviewed_at), created_at: iso(p.created_at), can_review: p.status === "pending_review" && ctx.has(p.review_permission), execution_note: "Chấp nhận đề xuất không đồng nghĩa đã thực hiện; thao tác thật làm ở màn nghiệp vụ", href: ACTION_REVIEW[p.action_type]?.href ?? "/agents" })),
      labels: labels.map((l) => ({ ...l, created_at: iso(l.created_at) })),
      label_counts: (await ctx.q<{ label: string; n: number }>("SELECT label, count(*)::int AS n FROM agent_feedback_labels WHERE run_id = $1 GROUP BY label", [id])),
      redacted: false
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/agent-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs", async () => {
      const ctx = req.ctx;
      ctx.require("agent.run");
      const e = ctx.requireEntity();
      const body = zRun.parse(req.body ?? {});
      const def = await loadDef(ctx, body.agent_key);
      const denied = runDeniedReason(ctx, def);
      if (denied) throw new DomainError("SCOPE_DENIED", denied);
      // Tool: chỉ trong allowlist; công cụ cấm (duyệt lương, chuyển tiền, đổi quyền, tăng ngân sách...) bị từ chối + audit (T101, T102)
      if (body.tools) {
        const forbidden = body.tools.filter((t) => (AGENT_FORBIDDEN_TOOLS as readonly string[]).includes(t));
        const outside = body.tools.filter((t) => !def.tools.includes(t));
        if (forbidden.length || outside.length) {
          await denyAudit(ctx, "agent.tool_denied", `req:${body.agent_key}`, `Từ chối giao công cụ cho ${body.agent_key}: ${[...forbidden, ...outside].join(", ")}`);
          throw new DomainError("TOOL_DENIED", `Công cụ nằm ngoài danh sách cho phép của agent: ${[...new Set([...forbidden, ...outside])].join(", ")}`, { context: { forbidden, outside_allowlist: outside.filter((t) => !forbidden.includes(t)) } });
        }
      }
      const budget = { max_tool_calls: body.budget?.max_tool_calls ?? def.max_tool_calls, max_tokens: body.budget?.max_tokens ?? def.max_tokens, cost_cap_minor: Number(def.cost_cap_minor), deadline_minutes: def.deadline_minutes };
      if (budget.max_tool_calls > def.max_tool_calls || budget.max_tokens > def.max_tokens) {
        await denyAudit(ctx, "agent.budget_denied", `req:${body.agent_key}`, `Từ chối nâng trần ngân sách ${body.agent_key} vượt cấu hình`);
        throw new DomainError("BUDGET_EXCEEDED", `Không được nâng trần ngân sách quá cấu hình (${def.max_tool_calls} lần gọi, ${def.max_tokens} token)`, { context: { cap: { max_tool_calls: def.max_tool_calls, max_tokens: def.max_tokens } } });
      }
      await assertNotFrozen(ctx, body.agent_key);
      const month = await monthTokens(ctx, periodOf(ctx.today()));
      if (month.limit !== null && month.used >= month.limit) throw new DomainError("BUDGET_EXCEEDED", "Đã dùng hết ngân sách token tháng; người có quyền cần duyệt trần mới");
      await validateResources(ctx, body.agent_key, body.resource_ids);
      const period = body.period ?? defaultPeriod(ctx);
      const flags = detectPromptInjection(body.mission).length ? [{ type: "prompt_injection", detail: "Nội dung nhiệm vụ chứa câu lệnh vượt quyền; coi là dữ liệu, không thay đổi chính sách" }] : [];
      const id = newId("arun");
      const now = ctx.nowIso();
      return ctx.tx(async (q) => {
        const trace = await nextTraceCode(q, ctx.now());
        await q.query(
          `INSERT INTO agent_runs (id, tenant_id, legal_entity_id, agent_key, trace_code, task, mission, period, resource_ids, requested_by, scope, tool_allowlist, budget, status, flags, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'queued',$14,$15,$15,1)`,
          [id, ctx.tenant.id, e.id, body.agent_key, trace, TASKS[body.agent_key].key, body.mission, period, body.resource_ids, ctx.user.id, JSON.stringify({ legal_entity_id: e.id, scope_mode: ctx.scope.mode, unit_ids: ctx.scope.unit_ids }), body.tools ?? def.tools, JSON.stringify(budget), JSON.stringify(flags), now]
        );
        await ctx.audit(q, { action: "agent.run_requested", object_type: "agent_run", object_id: id, summary: `Giao nhiệm vụ ${trace} cho ${def.label}`, after: { agent_key: body.agent_key, tools: body.tools ?? def.tools, budget } });
        const r = await acceptJob(reply, ctx, q, { queue: "agent", kind: "g7_agent_run", payload: { run_id: id }, dedupe_key: `g7_agent:${id}` }, { run_id: id, trace_code: trace });
        await q.query("UPDATE agent_runs SET job_id = $2 WHERE id = $1", [id, (r.body.data as { job_id: string }).job_id]);
        return r;
      });
    }, { required: true })
  );

  app.post("/api/v1/agent-runs/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs/:id/cancel", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.run", "agent.review");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const r = (await ctx.q<{ id: string; status: string; requested_by: string; job_id: string | null; trace_code: string; legal_entity_id: string }>("SELECT id, status, requested_by, job_id, trace_code, legal_entity_id FROM agent_runs WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!r || (r.requested_by !== ctx.user.id && !ctx.has("agent.review"))) throw new DomainError("NOT_FOUND");
      if (r.status !== "queued" && r.status !== "running") throw new DomainError("CONFLICT", `Nhiệm vụ đã ở trạng thái ${r.status}; không huỷ được`, { context: { status: r.status } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE agent_runs SET status = 'cancelled', status_reason = $2, finished_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [id, body.reason, ctx.nowIso()]);
        if (r.job_id) await q.query("UPDATE jobs SET state = 'cancelled', updated_at = $3 WHERE id = $1 AND tenant_id = $2 AND state = 'queued'", [r.job_id, ctx.tenant.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "agent.run_cancelled", object_type: "agent_run", object_id: id, summary: `Huỷ nhiệm vụ ${r.trace_code}`, reason: body.reason });
      });
      return { status: 200, body: { data: { id, status: "cancelled" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/agent-proposals/:id/review", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-proposals/:id/review", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.read", "agent.review");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["accepted", "rejected", "needs_more_data"]), reason: z.string().trim().max(2000).optional(), expected_version: zVersion }).parse(req.body ?? {});
      const p = (await ctx.q("SELECT p.*, r.agent_key, r.requested_by, r.legal_entity_id, r.trace_code FROM agent_proposals p JOIN agent_runs r ON r.id = p.run_id WHERE p.id = $1 AND r.legal_entity_id = $2", [id, e.id]))[0];
      if (!p) throw new DomainError("NOT_FOUND");
      const defs = await defsMap(ctx);
      if (visibility(ctx, defs.get(p.agent_key), p) !== "detail") throw new DomainError("NOT_FOUND");
      if (!ctx.has(p.review_permission)) throw new DomainError("SCOPE_DENIED", `Duyệt đề xuất này cần quyền ${p.review_permission} (${p.required_human_role})`);
      if (p.target_id.startsWith("emp_")) await ctx.assertEmploymentVisible(p.target_id);
      if (p.target_id.startsWith("tex_")) {
        const x = (await ctx.q<{ employment_id: string }>("SELECT employment_id FROM time_exceptions WHERE id = $1", [p.target_id]))[0];
        if (x) await ctx.assertEmploymentVisible(x.employment_id);
      }
      if (p.status !== "pending_review" && p.status !== "needs_more_data") throw new DomainError("CONFLICT", `Đề xuất đã ${p.status}`);
      assertVersion(p.version, body.expected_version, "Đề xuất");
      if (body.decision !== "accepted" && (!body.reason || body.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Cần ghi lý do", { fieldErrors: { reason: "Tối thiểu 5 ký tự" } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE agent_proposals SET status = $2, reviewed_by = $3, reviewed_at = $4, review_reason = $5, version = version + 1 WHERE id = $1", [id, body.decision, ctx.user.id, ctx.nowIso(), body.reason ?? null]);
        await ctx.audit(q, { action: `agent.proposal_${body.decision}`, object_type: "agent_proposal", object_id: id, summary: `${body.decision === "accepted" ? "Chấp nhận (chưa thực hiện)" : body.decision === "rejected" ? "Từ chối" : "Cần thêm dữ liệu"}: ${p.title}`, reason: body.reason ?? null });
      });
      return { status: 200, body: { data: { id, status: body.decision, execution_status: "not_executed", note: body.decision === "accepted" ? "Đã chấp nhận đề xuất. Hệ thống không tự thực hiện; người có quyền thao tác ở màn nghiệp vụ." : null, href: ACTION_REVIEW[p.action_type]?.href ?? "/agents" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhãn phản hồi theo case: append-only, không sửa/xoá đầu ra gốc hay cảnh báo khác (T107). */
  app.post("/api/v1/agent-runs/:id/labels", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs/:id/labels", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.review", "agent.run");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ proposal_id: zId.optional(), case_ref: z.string().trim().min(1).max(120), label: z.enum(["confirmed", "false_positive", "needs_more_data"]), cause: z.string().trim().max(60).optional(), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const r = (await ctx.q("SELECT * FROM agent_runs WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      const defs = await defsMap(ctx);
      if (visibility(ctx, defs.get(r.agent_key), r) !== "detail") throw new DomainError("NOT_FOUND");
      if (!ctx.has("agent.review") && r.requested_by !== ctx.user.id) throw new DomainError("SCOPE_DENIED", "Chỉ người giao nhiệm vụ hoặc người rà soát agent được gắn nhãn");
      if (body.proposal_id && !(await ctx.q("SELECT 1 FROM agent_proposals WHERE id = $1 AND run_id = $2", [body.proposal_id, id])).length) throw new DomainError("NOT_FOUND");
      const lid = newId("afl");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO agent_feedback_labels (id, tenant_id, run_id, proposal_id, case_ref, label, cause, note, period, labeled_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [lid, ctx.tenant.id, id, body.proposal_id ?? null, body.case_ref, body.label, body.cause ?? null, body.note ? redactPii(body.note) : null, r.period, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "agent.label", object_type: "agent_run", object_id: id, summary: `Gắn nhãn ${body.label} cho ${body.case_ref}` });
      });
      return { status: 201, body: { data: { id: lid, run_id: id, label: body.label, note: "Nhãn được lưu riêng; đầu ra gốc và các cảnh báo khác giữ nguyên" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---- Bài học ----
  app.get("/api/v1/lessons", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("agent.read", "audit.read");
    const e = ctx.requireEntity();
    const rows = await ctx.q("SELECT * FROM lessons WHERE legal_entity_id = $1 ORDER BY updated_at DESC", [e.id]);
    return sendOk(reply, rows.map((l) => ({ ...l, created_at: iso(l.created_at), updated_at: iso(l.updated_at), expires_on: l.expires_on ? String(l.expires_on instanceof Date ? l.expires_on.toISOString() : l.expires_on).slice(0, 10) : null, subject_hash: lessonHash(l), requirements: { holdout_min_cases: HOLDOUT_MIN_CASES, holdout_min_periods: HOLDOUT_MIN_PERIODS }, can_submit: l.status === "evaluated" && l.eval_passed && (ctx.has("agent.run") || ctx.has("agent.review")), submit_disabled_reason: l.status === "draft" ? "Chưa đánh giá trên tập holdout" : !l.eval_passed && l.status === "evaluated" ? `Chưa đủ holdout: cần từ ${HOLDOUT_MIN_CASES} case ở ${HOLDOUT_MIN_PERIODS} kỳ không thuộc tập nguồn` : l.status !== "evaluated" ? `Trạng thái ${l.status}` : null })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/lessons", async (req, reply) =>
    withIdempotency(req, reply, "POST /lessons", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.review", "agent.run");
      const e = ctx.requireEntity();
      const body = z.strictObject({ agent_key: z.enum(AGENT_KEYS as [AgentRoleKey, ...AgentRoleKey[]]), title: z.string().trim().min(5).max(200), statement: z.string().trim().min(10).max(2000), rationale: z.string().trim().max(2000).optional(), source_run_ids: z.array(zId).min(1).max(20), source_label_ids: z.array(zId).max(200).default([]), unit_ids: z.array(zId).max(20).optional(), expires_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body ?? {});
      const runs = await ctx.q<{ id: string; agent_key: string }>("SELECT id, agent_key FROM agent_runs WHERE id = ANY($1) AND legal_entity_id = $2", [body.source_run_ids, e.id]);
      if (runs.length !== body.source_run_ids.length || runs.some((r) => r.agent_key !== body.agent_key)) throw new DomainError("VALIDATION_FAILED", "Nhiệm vụ nguồn không tồn tại hoặc khác agent", { fieldErrors: { source_run_ids: "Không hợp lệ" } });
      if (body.unit_ids?.length) { const tree = await unitTree(ctx, ctx.today()); for (const u of body.unit_ids) assertUnitInScope(ctx, tree, u); }
      const id = newId("lsn");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO lessons (id, tenant_id, legal_entity_id, agent_key, title, statement, rationale, applicability, source_run_ids, source_label_ids, owner_id, status, eval, eval_passed, version_no, expires_on, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',NULL,false,1,$12,$11,$13,$13,1)", [id, ctx.tenant.id, e.id, body.agent_key, body.title, body.statement, body.rationale ?? null, JSON.stringify({ agent_key: body.agent_key, unit_ids: body.unit_ids ?? null }), body.source_run_ids, body.source_label_ids, ctx.user.id, body.expires_on ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: "lesson.create", object_type: "lesson", object_id: id, summary: `Tạo bản nháp bài học: ${body.title}` });
      });
      return { status: 201, body: { data: { id, status: "draft", note: "Bài học chưa được áp dụng; cần đánh giá holdout và duyệt phiên bản" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/lessons/:id/evaluate", async (req, reply) =>
    withIdempotency(req, reply, "POST /lessons/:id/evaluate", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.review", "agent.run");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const l = (await ctx.q("SELECT * FROM lessons WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      assertVersion(l.version, body.expected_version, "Bài học");
      if (!["draft", "evaluated", "rejected"].includes(l.status)) throw new DomainError("CONFLICT", `Bài học đang ${l.status}`);
      // Holdout: nhãn của nhiệm vụ cùng agent KHÔNG thuộc tập nguồn
      const hold = await ctx.q<{ label: string; period: string | null }>("SELECT fl.label, fl.period FROM agent_feedback_labels fl JOIN agent_runs r ON r.id = fl.run_id WHERE r.agent_key = $1 AND r.legal_entity_id = $2 AND NOT (r.id = ANY($3)) AND NOT (fl.id = ANY($4))", [l.agent_key, e.id, l.source_run_ids, l.source_label_ids]);
      const periods = [...new Set(hold.map((h) => h.period).filter(Boolean))].sort() as string[];
      const conf = hold.filter((h) => h.label === "confirmed").length;
      const fp = hold.filter((h) => h.label === "false_positive").length;
      const passed = hold.length >= HOLDOUT_MIN_CASES && periods.length >= HOLDOUT_MIN_PERIODS;
      const ev = { holdout_cases: hold.length, holdout_periods: periods, confirmed: conf, false_positive: fp, needs_more_data: hold.length - conf - fp, precision: conf + fp ? dstr(D(conf).div(conf + fp).toDecimalPlaces(4)) : null, evaluated_at: ctx.nowIso(), method: "Nhãn của các nhiệm vụ không thuộc tập nguồn", requirement: `Từ ${HOLDOUT_MIN_CASES} case ở ${HOLDOUT_MIN_PERIODS} kỳ` };
      await ctx.tx(async (q) => {
        await q.query("UPDATE lessons SET eval = $2, eval_passed = $3, status = 'evaluated', updated_at = $4, version = version + 1 WHERE id = $1", [id, JSON.stringify(ev), passed, ctx.nowIso()]);
        await ctx.audit(q, { action: "lesson.evaluate", object_type: "lesson", object_id: id, summary: `Đánh giá holdout: ${hold.length} case, ${periods.length} kỳ, ${passed ? "đạt" : "chưa đạt"}` });
      });
      return { status: 200, body: { data: { id, eval: ev, eval_passed: passed }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/lessons/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /lessons/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.requireAny("agent.review", "agent.run");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const l = (await ctx.q("SELECT * FROM lessons WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      assertVersion(l.version, body.expected_version, "Bài học");
      if (l.status !== "evaluated" || !l.eval_passed) throw new DomainError("VALIDATION_FAILED", `Bài học chưa đủ đánh giá holdout (cần từ ${HOLDOUT_MIN_CASES} case ở ${HOLDOUT_MIN_PERIODS} kỳ không thuộc tập nguồn); một case không được áp dụng chung`, { context: { status: l.status, eval_passed: l.eval_passed } });
      const hash = lessonHash(l);
      const out = await ctx.tx(async (q) => {
        const aid = await createApproval(ctx, q, { kind: "lesson", subject_type: "lesson", subject_id: id, subject_version: l.version_no, subject_hash: hash, title: `Duyệt bài học: ${l.title}`, summary: `Agent ${l.agent_key}; holdout ${l.eval?.holdout_cases ?? 0} case`, assignee_role: "hr_ops", expires_at: new Date(ctx.now().getTime() + 14 * 86_400_000).toISOString() });
        await q.query("UPDATE lessons SET status = 'pending_approval', approval_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, aid, ctx.nowIso()]);
        await ctx.audit(q, { action: "lesson.submit", object_type: "lesson", object_id: id, summary: `Gửi duyệt bài học ${l.title}` });
        return aid;
      });
      return { status: 200, body: { data: { id, status: "pending_approval", approval_id: out, subject_hash: hash }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/lessons/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /lessons/:id/decision", async () => {
      const ctx = req.ctx;
      ctx.require("agent.review");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(2000).optional(), expected_subject_hash: z.string().max(200).optional() }).parse(req.body ?? {});
      const l = (await ctx.q<{ approval_id: string | null }>("SELECT approval_id FROM lessons WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!l?.approval_id) throw new DomainError("NOT_FOUND");
      await ctx.visibleEmploymentIds();
      const r = await ctx.tx((q) => decideApproval(ctx, q, l.approval_id!, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { id, approval: r.approval, result: r.result }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---- Freeze ----
  app.get("/api/v1/automation/freezes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("agent.read", "settings.read", "audit.read");
    const rows = await ctx.q("SELECT * FROM automation_freezes ORDER BY frozen_at DESC LIMIT 50");
    return sendOk(reply, rows.map((f) => ({ ...f, frozen_at: iso(f.frozen_at), unfrozen_at: iso(f.unfrozen_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/automation/freeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/freeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.freeze");
      const e = ctx.requireEntity();
      const body = z.strictObject({ scope_type: z.enum(["tenant", "legal_entity", "agent"]), agent_key: z.enum(AGENT_KEYS as [AgentRoleKey, ...AgentRoleKey[]]).optional(), reason: zReason }).parse(req.body ?? {});
      if (body.scope_type === "agent" && !body.agent_key) throw new DomainError("VALIDATION_FAILED", "Chọn agent cần dừng", { fieldErrors: { agent_key: "Bắt buộc" } });
      const scopeId = body.scope_type === "agent" ? body.agent_key! : body.scope_type === "legal_entity" ? e.id : null;
      const id = newId("frz");
      const backlog = (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM agent_runs WHERE status IN ('queued','running')${body.scope_type === "agent" ? " AND agent_key = $1" : body.scope_type === "legal_entity" ? " AND legal_entity_id = $1" : ""}`, scopeId ? [scopeId] : []))[0]?.n ?? 0;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, active, frozen_by, frozen_at) VALUES ($1,$2,$3,$4,$5,true,$6,$7)", [id, ctx.tenant.id, body.scope_type, scopeId, body.reason, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "automation.freeze", object_type: "automation_freeze", object_id: id, summary: `Dừng tự động hoá (${body.scope_type}${scopeId ? ` ${scopeId}` : ""}); ${backlog} nhiệm vụ đang chờ sẽ bị chặn khi chạy`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "automation_freeze", aggregate_id: id, type: "AutomationFrozen", payload: { freeze_id: id, scope_type: body.scope_type, scope_id: scopeId } });
      });
      return { status: 201, body: { data: { id, active: true, scope_type: body.scope_type, scope_id: scopeId, queued_runs_blocked: backlog, note: "Chặn job/hành động mới; không xoá giao dịch đã ghi, không hồi tố. Tác động bên ngoài đã gửi phải đối soát." }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/unfreeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/unfreeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.unfreeze");
      ctx.requireEntity();
      const body = z.strictObject({ freeze_id: zId, reason: zReason, acknowledge_backlog: z.boolean().default(false) }).parse(req.body ?? {});
      const f = (await ctx.q<{ id: string; scope_type: string; scope_id: string | null; frozen_at: Date; active: boolean }>("SELECT id, scope_type, scope_id, frozen_at, active FROM automation_freezes WHERE id = $1", [body.freeze_id]))[0];
      if (!f) throw new DomainError("NOT_FOUND");
      if (!f.active) throw new DomainError("CONFLICT", "Đã mở lại trước đó");
      const cond = f.scope_type === "agent" ? " AND agent_key = $2" : f.scope_type === "legal_entity" ? " AND legal_entity_id = $2" : "";
      const params: unknown[] = [new Date(f.frozen_at).toISOString()];
      if (f.scope_id) params.push(f.scope_id);
      const blocked = await ctx.q<{ id: string; trace_code: string; status: string }>(`SELECT id, trace_code, status FROM agent_runs WHERE ((status = 'frozen' AND updated_at >= $1) OR status IN ('queued','running'))${cond} ORDER BY created_at`, params);
      const deadJobs = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND state IN ('dead','blocked') AND updated_at >= $2", [ctx.tenant.id, new Date(f.frozen_at).toISOString()]))[0]?.n ?? 0;
      const backlog = { frozen_runs: blocked.filter((b) => b.status === "frozen").length, queued_runs: blocked.filter((b) => b.status !== "frozen").length, blocked_jobs: deadJobs, items: blocked.slice(0, 20) };
      if ((backlog.frozen_runs || backlog.queued_runs || backlog.blocked_jobs) && !body.acknowledge_backlog) throw new DomainError("CONFLICT", "Còn tồn đọng cần rà soát trước khi mở lại tự động hoá; xác nhận đã kiểm tra tồn đọng", { context: { backlog } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE automation_freezes SET active = false, unfrozen_by = $2, unfrozen_at = $3, unfreeze_reason = $4 WHERE id = $1", [f.id, ctx.user.id, ctx.nowIso(), body.reason]);
        await ctx.audit(q, { action: "automation.unfreeze", object_type: "automation_freeze", object_id: f.id, summary: `Mở lại tự động hoá; đã xác nhận tồn đọng ${backlog.frozen_runs} nhiệm vụ bị chặn, ${backlog.queued_runs} đang chờ`, reason: body.reason });
      });
      return { status: 200, body: { data: { id: f.id, active: false, backlog, note: "Nhiệm vụ bị chặn trong thời gian dừng không tự chạy lại; giao lại nếu còn cần" }, meta: ctx.meta() } };
    }, { required: true })
  );
}
