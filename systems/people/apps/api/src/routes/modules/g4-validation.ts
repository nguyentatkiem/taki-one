/**
 * G4 · S25 Đối soát và kiểm tra bảng lương:
 * - Kiểm tra: đủ người, trùng người, thiếu thành phần, chồng hợp đồng, rule chưa xác minh, bất thường, chênh kỳ trước,
 *   net âm, dữ liệu ngân hàng, đầu vào đổi sau khi tính. Blocker không waive được; cảnh báo cho phép accept_with_reason (T071).
 * - Chạy lại kiểm tra: phát hiện đầu vào đổi sau khi tính → approval cũ mất hiệu lực, cần tính lại phiên bản mới (T066).
 * - Chạy song song với hệ thống cũ (T120): nhập CSV theo người/thành phần, danh sách chênh lệch, sổ ngoại lệ, ký xác nhận, xuất chống formula injection.
 * - Gross-up minh hoạ bằng solveGrossUp: không hội tụ trả lỗi kèm trace (T059).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { D, GrossUpError, assertTransition, calculatePayroll, dstr, dsum, newId, selectRulePack, solveGrossUp, toCsv, toPolicy, toRulePack, type Decimal, type PayrollCalcInput } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, employeeDirectory } from "../../lib/scope";
import { invalidateApprovals } from "../../lib/approvals";
import { RULE_PACK_SELECTABLE, detectIssues, gatherInputs, insertMany, prevPeriod, specOf, syncIssues, toPackRow, toPolicyRow, type CalcView, type RunRow } from "./g4-calc";
import { openBlockingIssues, readRun, runSummaries } from "./g4-runs";
import { canSeeAmounts, notFound, userNames, zDate, zId, zMoneyPos } from "./g4-shared";

const CHECKS: { code: string; label: string; issue_codes: string[]; severity: "blocker" | "warning" }[] = [
  { code: "completeness", label: "Đủ người và đủ nguồn công", issue_codes: ["SOURCE_INCOMPLETE", "CALENDAR_MISSING", "STATUTORY_MISSING"], severity: "blocker" },
  { code: "duplicate", label: "Không trùng người trong kỳ", issue_codes: ["DUPLICATE_PERSON"], severity: "warning" },
  { code: "component_missing", label: "Đủ thành phần thu nhập hiệu lực", issue_codes: ["COMPONENT_MISSING", "POLICY_INVALID"], severity: "blocker" },
  { code: "contract_overlap", label: "Không chồng khoảng hiệu lực cơ cấu thu nhập", issue_codes: ["TEMPORAL_OVERLAP"], severity: "blocker" },
  { code: "rule_unverified", label: "Bộ quy tắc thuế/BH đã xác minh", issue_codes: ["RULE_PACK_UNVERIFIED"], severity: "warning" },
  { code: "timesheet", label: "Bảng công đã khoá", issue_codes: ["TIMESHEET_PREVIEW", "TIMESHEET_NOT_LOCKED", "SNAPSHOT_LOCKED_AVAILABLE"], severity: "warning" },
  { code: "min_max", label: "Không có giá trị bất thường (min/max)", issue_codes: ["MIN_MAX_UNUSUAL"], severity: "warning" },
  { code: "variance", label: "Chênh lệch so với kỳ trước trong ngưỡng 30%", issue_codes: ["VARIANCE_HIGH"], severity: "warning" },
  { code: "net_negative", label: "Không có thực lĩnh âm", issue_codes: ["NET_NEGATIVE"], severity: "blocker" },
  { code: "bank", label: "Đủ dữ liệu tài khoản nhận đã xác minh", issue_codes: ["BANK_MISSING"], severity: "blocker" },
  { code: "variable", label: "Khoản biến đổi chưa duyệt không vào bảng lương", issue_codes: ["VARIABLE_NOT_APPROVED"], severity: "warning" },
  { code: "input_drift", label: "Đầu vào không đổi sau khi tính", issue_codes: ["INPUT_CHANGED"], severity: "warning" }
];

async function pickRun(ctx: Ctx, f: { run_id?: string; period?: string }): Promise<RunRow | null> {
  const e = ctx.requireEntity();
  if (f.run_id) return readRun(ctx, f.run_id);
  const params: unknown[] = [e.id];
  let where = "legal_entity_id = $1 AND superseded_by IS NULL AND status <> 'cancelled'";
  if (f.period) { params.push(f.period); where += ` AND period = $${params.length}`; }
  const r = (await ctx.q<{ id: string }>(`SELECT id FROM payroll_runs WHERE ${where} ORDER BY (status = 'locked'), period DESC, run_type = 'regular' DESC, version DESC LIMIT 1`, params))[0];
  return r ? readRun(ctx, r.id) : null;
}

async function validationView(ctx: Ctx, run: RunRow) {
  const [summary] = await runSummaries(ctx, [run]);
  const show = canSeeAmounts(ctx);
  const issues = await ctx.q("SELECT id, calculation_id, employment_id, severity, code, message, status, waivable, resolution, resolved_by, resolved_at, assigned_to, expected, actual, evidence, created_at, version FROM payroll_issues WHERE run_id = $1 ORDER BY CASE severity WHEN 'blocker' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, code, employment_id", [run.id]);
  const dir = await employeeDirectory(ctx, { ids: run.population, includeEnded: true, asOf: run.earning_to });
  const dm = new Map(dir.map((d) => [d.employment_id, d]));
  const visible = issues.filter((i) => !i.employment_id || dm.has(i.employment_id));
  const names = await userNames(ctx, visible.flatMap((i) => [i.resolved_by, i.assigned_to]));
  const calcs = await ctx.q<{ employment_id: string; totals: Record<string, any> }>("SELECT employment_id, totals FROM payroll_calculations WHERE run_id = $1", [run.id]);
  const open = visible.filter((i) => i.status === "open");
  const blockedPeople = new Set(open.filter((i) => i.severity === "blocker" && i.employment_id).map((i) => i.employment_id));
  const warnedPeople = new Set(open.filter((i) => i.severity === "warning" && i.employment_id).map((i) => i.employment_id));
  const total = calcs.length;
  const passed = calcs.filter((c) => !blockedPeople.has(c.employment_id) && !warnedPeople.has(c.employment_id)).length;
  const checks = CHECKS.map((c) => {
    const rel = visible.filter((i) => c.issue_codes.includes(i.code));
    const openRel = rel.filter((i) => i.status === "open");
    const accepted = rel.filter((i) => i.status === "accepted_with_reason").length;
    const sev = openRel.some((i) => i.severity === "blocker") ? "blocker" : openRel.length ? "warning" : null;
    return { code: c.code, label: c.label, status: openRel.length ? (sev === "blocker" ? "fail" : "warn") : "pass", open: openRel.length, accepted, total: rel.length, severity: sev ?? c.severity };
  });
  // Đối soát tổng: Σ(gross + hoàn ứng − BH NLĐ − thuế − khấu trừ khác) = Σ thực lĩnh; tổng kỳ = tổng từng người
  const sum = (k: string) => dstr(dsum(calcs.map((c) => c.totals?.[k] ?? "0")));
  const s = { gross: sum("gross"), reimbursements: sum("reimbursements"), insurance_employee: sum("insurance_employee"), pit: sum("pit"), deductions: sum("deductions"), net: sum("net") };
  const computedNet = dstr(D(s.gross).plus(s.reimbursements).minus(s.insurance_employee).minus(s.pit).minus(s.deductions));
  const t = (run.totals ?? {}) as Record<string, any>;
  const totalsMatch = ["gross", "net", "pit", "insurance_employee"].every((k) => (t[k] ?? null) === (s as Record<string, string>)[k]);
  checks.push({ code: "balance", label: "Kiểm tra tổng: Gross + hoàn ứng − khấu trừ = Thực lĩnh; tổng kỳ = tổng từng người", status: computedNet === s.net && totalsMatch ? "pass" : "fail", open: computedNet === s.net && totalsMatch ? 0 : 1, accepted: 0, total: 1, severity: "blocker" });
  const prev = run.run_type === "regular" ? (await ctx.q<{ id: string; totals: Record<string, any>; period: string }>("SELECT id, totals, period FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = 'regular' AND status = 'locked' ORDER BY version DESC LIMIT 1", [run.pay_group_id, prevPeriod(run.period)]))[0] ?? null : null;
  const approvals = await ctx.q("SELECT id, kind, state, stage, subject_hash, requested_by, created_at FROM approval_requests WHERE subject_type = 'payroll_run' AND subject_id = $1 ORDER BY created_at DESC", [run.id]);
  const check = approvals.find((a) => a.kind === "payroll_check") ?? null;
  const blocking = await ctx.tx((q) => openBlockingIssues(q, run.id));
  const unlocked = run.run_type === "regular" && run.input_manifest?.calc_scope !== "variable_only" && !run.time_snapshot_locked;
  const blockedReasons = [...blocking.map((b) => `${b.code} (${b.n})`), ...(unlocked && !blocking.some((b) => b.code.startsWith("TIMESHEET")) ? ["Bảng công chưa khoá"] : [])];
  const last = (await ctx.q("SELECT id, ran_at, ran_by, blockers, warnings, run_version FROM payroll_validation_runs WHERE run_id = $1 ORDER BY ran_at DESC LIMIT 1", [run.id]))[0] ?? null;
  const lastNames = await userNames(ctx, [last?.ran_by]);
  const runs = await ctx.q("SELECT id, title, period, version, status, run_type FROM payroll_runs WHERE legal_entity_id = $1 AND superseded_by IS NULL ORDER BY period DESC, run_type, version DESC", [run.legal_entity_id]);
  const assignees = await ctx.q<{ user_id: string; roles: string[] }>("SELECT user_id, roles FROM memberships WHERE status = 'active' AND (roles && ARRAY['cb_maker','checker']::text[])");
  const assigneeNames = await userNames(ctx, assignees.map((a) => a.user_id));
  const groups = new Map<string, { code: string; severity: string; open: number; total: number; message: string }>();
  for (const i of visible) {
    const g = groups.get(i.code) ?? { code: i.code, severity: i.severity, open: 0, total: 0, message: i.message };
    g.total++;
    if (i.status === "open") g.open++;
    groups.set(i.code, g);
  }
  return {
    run: summary,
    runs,
    population: { total, passed, blocked: blockedPeople.size, warned: [...warnedPeople].filter((x) => !blockedPeople.has(x)).length, pass_rate: total ? passed / total : null },
    checks,
    reconciliation: {
      prior: prev ? { run_id: prev.id, period: prev.period, gross: prev.totals?.gross ?? null, net: prev.totals?.net ?? null } : null,
      current: { gross: t.gross ?? null, net: t.net ?? null },
      delta_gross: prev && t.gross ? dstr(D(t.gross).minus(prev.totals?.gross ?? "0")) : null,
      balance: { ...s, computed_net: computedNet, matches: computedNet === s.net, totals_match: totalsMatch }
    },
    issue_groups: [...groups.values()].sort((a, b) => (a.severity === b.severity ? b.open - a.open : a.severity === "blocker" ? -1 : 1)),
    issues: visible.map((i) => ({ id: i.id, calculation_id: i.calculation_id, employment_id: i.employment_id, employee_code: i.employment_id ? dm.get(i.employment_id)?.employee_code ?? null : null, full_name: i.employment_id ? dm.get(i.employment_id)?.full_name ?? null : null, severity: i.severity, code: i.code, message: i.message, status: i.status, waivable: i.waivable, resolution: i.resolution, resolved_by: i.resolved_by ? names.get(i.resolved_by) ?? i.resolved_by : null, resolved_at: iso(i.resolved_at), assigned_to: i.assigned_to ? { id: i.assigned_to, name: names.get(i.assigned_to) ?? i.assigned_to } : null, expected: show ? i.expected : null, actual: show ? i.actual : null, evidence: i.evidence, created_at: iso(i.created_at), version: i.version })),
    approval: {
      check: check ? { id: check.id, state: check.state, subject_hash: check.subject_hash, requested_by: check.requested_by } : null,
      approve: approvals.find((a) => a.kind === "payroll_approve") ? { id: approvals.find((a) => a.kind === "payroll_approve")!.id, state: approvals.find((a) => a.kind === "payroll_approve")!.state } : null,
      blocked_reasons: blockedReasons
    },
    steps: [
      { key: "prepare", label: "Chuẩn bị dữ liệu", state: run.status === "draft" ? "current" : "done", detail: run.time_snapshot_locked ? "Bảng công đã khoá" : run.input_manifest?.calc_scope === "variable_only" ? "Kỳ chỉ chi khoản biến đổi" : "Bảng công xem trước (chưa khoá)" },
      { key: "run_checks", label: "Chạy kiểm tra", state: ["draft", "calculating"].includes(run.status) ? "pending" : "done", detail: last ? `Lần gần nhất ${iso(last.ran_at)}` : `Kiểm tra khi tính ${run.calculated_at ?? ""}`.trim() },
      { key: "resolve", label: "Rà soát và xử lý ngoại lệ", state: ["checked", "approved", "locked"].includes(run.status) ? "done" : blockedReasons.length ? "current" : run.status === "calculated" ? "done" : "pending", detail: blockedReasons.length ? `Còn ${blockedReasons.length} nhóm vấn đề` : "Không còn vấn đề chặn" },
      { key: "approve", label: "Phê duyệt bảng lương", state: ["approved", "locked"].includes(run.status) ? "done" : run.status === "checked" ? "current" : "pending", detail: run.status === "checked" ? "Chờ người duyệt cuối" : blockedReasons.length ? "Chờ hoàn tất các vấn đề bị chặn" : check?.state === "pending" ? "Chờ người kiểm tra" : "Chưa gửi kiểm tra" }
    ],
    last_validation: last ? { id: last.id, ran_at: iso(last.ran_at), ran_by: lastNames.get(last.ran_by) ?? last.ran_by, blockers: last.blockers, warnings: last.warnings, run_version: last.run_version } : null,
    assignees: assignees.map((a) => ({ id: a.user_id, name: assigneeNames.get(a.user_id) ?? a.user_id, roles: a.roles }))
  };
}

/** Đầu vào hiện tại khác manifest đã tính (cơ cấu thu nhập, hồ sơ thuế/BH, khoản biến đổi, tài khoản nhận). */
async function detectDrift(q: Queryable, run: RunRow): Promise<Map<string, string[]>> {
  const spec = specOf(run);
  const g = await gatherInputs(q, spec, run.population);
  const calcs = (await q.query<{ employment_id: string; input_manifest: Record<string, any> }>("SELECT employment_id, input_manifest FROM payroll_calculations WHERE run_id = $1", [run.id])).rows;
  const out = new Map<string, string[]>();
  const from = run.earning_from;
  const toExcl = new Date(Date.parse(`${run.earning_to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  for (const c of calcs) {
    const m = c.input_manifest ?? {};
    const msgs: string[] = [];
    if (spec.calc_scope === "full") {
      const comps = (g.comp.get(c.employment_id) ?? []).filter((x) => ["approved", "active", "superseded"].includes(x.status) && String(x.valid_from) < toExcl && (!x.valid_to || String(x.valid_to) > from)).map((x) => x.id).sort();
      const was = [...((m.comp_ids ?? []) as string[])].sort();
      if (comps.join(",") !== was.join(",")) msgs.push("cơ cấu thu nhập");
      const st = g.statutory.get(c.employment_id)?.id ?? null;
      if ((m.statutory ?? null) !== st) msgs.push("hồ sơ thuế/BH");
    }
    const evNow = (g.earnings.get(c.employment_id) ?? []).map((e) => `${e.id}:${e.state === "approved" ? "approved" : "pending"}`).sort();
    const states = (m.earning_states ?? {}) as Record<string, string>;
    const evWas = ((m.earning_ids ?? []) as string[]).map((id) => `${id}:${(states[id] ?? "approved") === "approved" ? "approved" : "pending"}`).sort();
    if (evNow.join(",") !== evWas.join(",")) msgs.push("khoản biến đổi (thưởng/hoa hồng/khấu trừ) đã duyệt");
    if (m.beneficiary_version_id !== undefined && (g.beneficiaries.get(c.employment_id)?.id ?? null) !== m.beneficiary_version_id) msgs.push("tài khoản nhận");
    if (msgs.length) out.set(c.employment_id, msgs);
  }
  return out;
}

async function runValidation(ctx: Ctx, q: Queryable, run: RunRow): Promise<{ inserted: number; resolved: number; reopened: number; drift: number; invalidated: number; blockers: number; warnings: number }> {
  const drift = await detectDrift(q, run);
  const rows = (await q.query("SELECT c.id, c.employment_id, c.employee_code, c.totals, c.issues, c.input_manifest, em.person_id FROM payroll_calculations c JOIN employments em ON em.id = c.employment_id WHERE c.run_id = $1", [run.id])).rows;
  const bens = new Set((await q.query<{ employment_id: string }>("SELECT DISTINCT employment_id FROM beneficiary_versions WHERE employment_id = ANY($1) AND status = 'active' AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2)", [run.population, run.payment_date])).rows.map((r) => r.employment_id));
  const views: CalcView[] = rows.map((r) => ({ calc_id: r.id, employment_id: r.employment_id, employee_code: r.employee_code, person_id: r.person_id, totals: r.totals, issues: r.issues ?? [], manifest: r.input_manifest ?? {}, has_beneficiary: bens.has(r.employment_id) }));
  const desired = await detectIssues(q, run, views, { drift });
  const now = ctx.nowIso();
  const res = await syncIssues(q, ctx.tenant.id, run.id, desired, ctx.user.id, now);
  let invalidated = 0;
  if (drift.size) {
    // Đầu vào trọng yếu đổi sau khi tính: approval cũ (kiểm tra/duyệt) mất hiệu lực; kỳ quay về 'Đã tính' để tính lại phiên bản mới (T066)
    invalidated = await invalidateApprovals(ctx, q, "payroll_run", run.id, `Đầu vào thay đổi sau khi tính (${drift.size} người)`);
    if (run.status === "checked" || run.status === "approved") {
      assertTransition("payroll_run", run.status, "calculated");
      await q.query("UPDATE payroll_runs SET status = 'calculated', updated_at = $2 WHERE id = $1", [run.id, now]);
    }
  }
  const blockers = desired.filter((d) => d.severity === "blocker").length;
  const warnings = desired.filter((d) => d.severity === "warning").length;
  await q.query("INSERT INTO payroll_validation_runs (id, tenant_id, run_id, run_version, run_hash, checks, blockers, warnings, ran_by, ran_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("pvr"), ctx.tenant.id, run.id, run.version, run.run_hash, JSON.stringify({ ...res, drift: drift.size, codes: [...new Set(desired.map((d) => d.code))] }), blockers, warnings, ctx.user.id, now]);
  await ctx.audit(q, { action: "payroll_run.validated", object_type: "payroll_run", object_id: run.id, summary: `Chạy lại kiểm tra v${run.version}: ${blockers} lỗi chặn, ${warnings} cảnh báo, ${drift.size} người đổi đầu vào` });
  return { ...res, drift: drift.size, invalidated, blockers, warnings };
}

// ---------------------------------------------------------------- CSV song song

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') inQ = false; else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const TOTAL_COMPONENTS: Record<string, string> = { GROSS: "gross", NET: "net", PIT: "pit", INS_EMPLOYEE: "insurance_employee", INS_EMPLOYER: "insurance_employer", EMPLOYER_COST: "employer_cost", REIMBURSEMENTS: "reimbursements" };

const zParallel = z.strictObject({ legacy_system: z.string().trim().min(2).max(120), file_name: z.string().trim().min(3).max(200), csv: z.string().min(10).max(1_000_000), tolerance: zMoneyPos.optional() });

// ---------------------------------------------------------------- gross-up

const zGrossUp = z.strictObject({
  target_net: zMoneyPos,
  dependants: z.number().int().min(0).max(10).optional(),
  insurance: z.enum(["rule_pack", "none"]).optional(),
  rule_pack_id: zId.optional(),
  payment_date: zDate.optional(),
  upper_bound: zMoneyPos.optional(),
  tolerance: zMoneyPos.optional(),
  max_iterations: z.number().int().min(1).max(200).optional()
});

export async function registerValidation(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/payroll-validations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.read");
    const f = z.object({ run_id: zId.optional(), period: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query ?? {});
    const run = await pickRun(ctx, f);
    if (!run) return sendOk(reply, { run: null, runs: [] }, ctx.meta({ missing_reasons: { run: "Chưa có kỳ lương nào trong pháp nhân/kỳ đã chọn" } }));
    const view = await validationView(ctx, run);
    return sendOk(reply, view, ctx.meta({ as_of: view.last_validation?.ran_at ?? run.calculated_at, freshness: "fresh", completeness: run.time_snapshot_locked || run.input_manifest?.calc_scope === "variable_only" ? "complete" : "partial", redacted_fields: canSeeAmounts(ctx) ? [] : ["expected", "actual"], warnings: view.run.demo_unverified ? ["Bộ quy tắc minh hoạ chưa xác minh: chỉ là nhãn, không phải lỗi chặn ở chế độ minh hoạ"] : [] }));
  });

  app.post("/api/v1/payroll-validations", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-validations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("payroll.calculate", "payroll.check");
      const body = z.strictObject({ run_id: zId, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const run = await readRun(ctx, body.run_id);
      if (run.superseded_by) throw new DomainError("VERSION_CONFLICT", "Kỳ đã có phiên bản mới; chạy kiểm tra trên phiên bản mới", { currentVersion: run.version + 1 });
      assertVersion(run.version, body.expected_version, "Kỳ lương");
      if (!["calculated", "checked", "approved"].includes(run.status)) throw new DomainError(run.status === "locked" ? "PERIOD_LOCKED" : "CONFLICT", run.status === "locked" ? "Kỳ đã khoá: kết quả kiểm tra giữ nguyên để audit" : "Kỳ chưa tính xong");
      await ctx.visibleEmploymentIds();
      const res = await ctx.tx((q) => runValidation(ctx, q, run));
      const fresh = await readRun(ctx, run.id);
      const view = await validationView(ctx, fresh);
      return { status: 200, body: { data: { result: res, view }, meta: ctx.meta({ as_of: ctx.nowIso(), warnings: res.invalidated ? [`${res.invalidated} phê duyệt mất hiệu lực vì đầu vào thay đổi; cần tính lại phiên bản mới`] : [] }) } };
    }, { required: true })
  );

  app.post("/api/v1/payroll-issues/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-issues/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.check");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ resolution: z.enum(["accept_with_reason"]), reason: z.string().trim().min(10, "Lý do tối thiểu 10 ký tự").max(2000), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const issue = (await ctx.q("SELECT i.*, r.legal_entity_id, r.status AS run_status, r.superseded_by FROM payroll_issues i JOIN payroll_runs r ON r.id = i.run_id WHERE i.id = $1", [id]))[0];
      if (!issue || issue.legal_entity_id !== e.id) notFound();
      if (issue.employment_id) await ctx.assertEmploymentVisible(issue.employment_id);
      if (issue.run_status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ đã khoá; không thay đổi kết quả kiểm tra");
      if (issue.superseded_by || issue.run_status === "cancelled") throw new DomainError("CONFLICT", "Kỳ đã bị thay thế; xử lý trên phiên bản mới");
      assertVersion(issue.version, body.expected_version, "Vấn đề");
      if (issue.status !== "open") throw new DomainError("CONFLICT", `Vấn đề đã ở trạng thái ${issue.status}`);
      if (issue.severity === "blocker" || !issue.waivable) {
        await ctx.tx((q) => ctx.audit(q, { action: "payroll_issue.waive_denied", object_type: "payroll_issue", object_id: id, summary: `Từ chối bỏ qua ${issue.code} (${issue.severity === "blocker" ? "lỗi chặn" : "cảnh báo không được bỏ qua"})`, reason: body.reason, outcome: "denied" }));
        throw new DomainError("BLOCKERS_OPEN", issue.severity === "blocker" ? "Lỗi chặn không bỏ qua được bằng ghi chú; xử lý đầu vào rồi tính lại" : "Cảnh báo này không được chấp nhận bằng lý do theo chính sách; cần sửa đầu vào và tính lại", { context: { code: issue.code, severity: issue.severity } });
      }
      return ctx.tx(async (q) => {
        const u = await q.query("UPDATE payroll_issues SET status = 'accepted_with_reason', resolution = $2, resolved_by = $3, resolved_at = $4, version = version + 1 WHERE id = $1 AND version = $5 AND status = 'open' RETURNING version", [id, body.reason, ctx.user.id, ctx.nowIso(), issue.version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Vấn đề vừa được người khác xử lý", { currentVersion: issue.version + 1 });
        await ctx.audit(q, { action: "payroll_issue.accepted_with_reason", object_type: "payroll_issue", object_id: id, summary: `Chấp nhận có lý do: ${issue.code}${issue.employment_id ? ` (${issue.employment_id})` : ""}; không sửa số tự động`, reason: body.reason });
        return { status: 200, body: { data: { id, status: "accepted_with_reason", version: u.rows[0].version }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/payroll-issues/:id/assign", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-issues/:id/assign", async () => {
      const ctx = req.ctx;
      ctx.requireAny("payroll.calculate", "payroll.check");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ assignee_id: zId, expected_version: z.number().int().min(1), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const issue = (await ctx.q("SELECT i.id, i.version, i.status, i.employment_id, r.legal_entity_id FROM payroll_issues i JOIN payroll_runs r ON r.id = i.run_id WHERE i.id = $1", [id]))[0];
      if (!issue || issue.legal_entity_id !== e.id) notFound();
      if (issue.employment_id) await ctx.assertEmploymentVisible(issue.employment_id);
      assertVersion(issue.version, body.expected_version, "Vấn đề");
      const mem = (await ctx.q<{ roles: string[] }>("SELECT roles FROM memberships WHERE user_id = $1 AND status = 'active'", [body.assignee_id]))[0];
      if (!mem || !mem.roles.some((r) => r === "cb_maker" || r === "checker")) throw new DomainError("VALIDATION_FAILED", "Người được giao phải có vai trò C&B hoặc kiểm tra bảng lương", { fieldErrors: { assignee_id: "Không hợp lệ" } });
      return ctx.tx(async (q) => {
        const u = await q.query("UPDATE payroll_issues SET assigned_to = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING version", [id, body.assignee_id, issue.version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Vấn đề vừa thay đổi", { currentVersion: issue.version + 1 });
        await ctx.audit(q, { action: "payroll_issue.assigned", object_type: "payroll_issue", object_id: id, summary: `Giao xử lý cho ${body.assignee_id}`, reason: body.note ?? null });
        return { status: 200, body: { data: { id, assigned_to: body.assignee_id, version: u.rows[0].version }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  // ---------- chạy song song với hệ thống cũ (T120) ----------

  app.get("/api/v1/payroll-runs/:id/parallel-imports", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.read");
    const { id } = req.params as { id: string };
    const run = await readRun(ctx, id);
    const rows = await ctx.q("SELECT id, legacy_system, file_name, status, total_rows, error_rows, matched, mismatched, missing_in_new, missing_in_legacy, signed_off_by, signed_off_at, created_by, created_at, version FROM parallel_run_imports WHERE run_id = $1 ORDER BY created_at DESC", [run.id]);
    const names = await userNames(ctx, rows.flatMap((r) => [r.created_by, r.signed_off_by]));
    return sendOk(reply, rows.map((r) => ({ ...r, created_by_name: names.get(r.created_by) ?? r.created_by, signed_off_by_name: r.signed_off_by ? names.get(r.signed_off_by) ?? r.signed_off_by : null, created_at: iso(r.created_at), signed_off_at: iso(r.signed_off_at) })), ctx.meta());
  });

  app.post("/api/v1/payroll-runs/:id/parallel-imports", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-runs/:id/parallel-imports", async () => {
      const ctx = req.ctx;
      ctx.requireAny("payroll.calculate", "payroll.check");
      const e = ctx.requireEntity();
      if (!canSeeAmounts(ctx)) throw new DomainError("SCOPE_DENIED", "Cần quyền xem lương để đối chiếu từng người");
      const { id } = req.params as { id: string };
      const body = zParallel.parse(req.body ?? {});
      const run = await readRun(ctx, id);
      if (!["calculated", "checked", "approved", "locked"].includes(run.status)) throw new DomainError("CONFLICT", "Kỳ chưa có kết quả tính để đối chiếu");
      const rows = parseCsv(body.csv);
      const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
      const ci = { code: header.indexOf("employee_code"), comp: header.indexOf("component"), amount: header.indexOf("amount"), note: header.indexOf("note") };
      if (ci.code < 0 || ci.comp < 0 || ci.amount < 0) throw new DomainError("VALIDATION_FAILED", "Tệp cần cột employee_code, component, amount", { fieldErrors: { csv: "Thiếu cột bắt buộc" } });
      if (rows.length > 5000) throw new DomainError("VALIDATION_FAILED", "Tối đa 5.000 dòng mỗi lần nhập", { fieldErrors: { csv: "Quá nhiều dòng" } });
      const errors: { row: number; message: string }[] = [];
      const legacy = new Map<string, string>();
      const components = new Set<string>();
      rows.forEach((r, i) => {
        const code = (r[ci.code] ?? "").trim().toUpperCase();
        const comp = (r[ci.comp] ?? "").trim().toUpperCase();
        const amt = (r[ci.amount] ?? "").trim();
        if (!/^[A-Z0-9_-]{2,40}$/.test(code)) return errors.push({ row: i + 2, message: "Mã nhân sự không hợp lệ" });
        if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(comp)) return errors.push({ row: i + 2, message: "Mã thành phần không hợp lệ" });
        if (!/^-?\d{1,15}(\.\d{1,2})?$/.test(amt)) return errors.push({ row: i + 2, message: "Số tiền phải là số không có dấu phân cách hàng nghìn (ví dụ 17979500)" });
        const k = `${code}|${comp}`;
        if (legacy.has(k)) return errors.push({ row: i + 2, message: "Trùng nhân sự + thành phần" });
        legacy.set(k, amt);
        components.add(comp);
      });
      const params: unknown[] = [run.id];
      const filter = await ctx.empFilter("c.employment_id", params);
      const calcs = await ctx.q<{ id: string; employment_id: string; employee_code: string; totals: Record<string, any> }>(`SELECT c.id, c.employment_id, c.employee_code, c.totals FROM payroll_calculations c WHERE c.run_id = $1${filter}`, params);
      const lineSums = await ctx.q<{ calculation_id: string; code: string; amount: string }>("SELECT l.calculation_id, l.code, sum(l.amount)::text AS amount FROM payroll_calc_lines l JOIN payroll_calculations c ON c.id = l.calculation_id WHERE c.run_id = $1 GROUP BY l.calculation_id, l.code", [run.id]);
      const lm = new Map(lineSums.map((l) => [`${l.calculation_id}|${l.code}`, money(l.amount)]));
      const byCode = new Map(calcs.map((c) => [c.employee_code.toUpperCase(), c]));
      const newAmount = (c: (typeof calcs)[number], comp: string): string | null => {
        if (TOTAL_COMPONENTS[comp]) return c.totals?.[TOTAL_COMPONENTS[comp]] ?? null;
        return lm.get(`${c.id}|${comp}`) ?? null;
      };
      const tol = D(body.tolerance ?? "0");
      const importId = newId("pri");
      const lines: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      for (const [k, amt] of legacy) {
        const [code, comp] = k.split("|");
        const c = byCode.get(code);
        seen.add(k);
        if (!c) { lines.push({ id: newId("prl"), tenant_id: ctx.tenant.id, import_id: importId, employment_id: null, employee_code: code, component: comp, legacy_amount: amt, new_amount: null, delta: null, status: "missing_new" }); continue; }
        const na = newAmount(c, comp);
        if (na === null) { lines.push({ id: newId("prl"), tenant_id: ctx.tenant.id, import_id: importId, employment_id: c.employment_id, employee_code: code, component: comp, legacy_amount: amt, new_amount: null, delta: null, status: "missing_new" }); continue; }
        const delta = D(na).minus(amt);
        lines.push({ id: newId("prl"), tenant_id: ctx.tenant.id, import_id: importId, employment_id: c.employment_id, employee_code: code, component: comp, legacy_amount: amt, new_amount: na, delta: dstr(delta), status: delta.abs().lte(tol) ? "match" : "mismatch" });
      }
      for (const c of calcs) for (const comp of components) {
        const k = `${c.employee_code.toUpperCase()}|${comp}`;
        if (seen.has(k)) continue;
        const na = newAmount(c, comp);
        if (na === null) continue;
        lines.push({ id: newId("prl"), tenant_id: ctx.tenant.id, import_id: importId, employment_id: c.employment_id, employee_code: c.employee_code, component: comp, legacy_amount: null, new_amount: na, delta: null, status: "missing_legacy" });
      }
      const count = (s: string) => lines.filter((l) => l.status === s).length;
      return ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO parallel_run_imports (id, tenant_id, legal_entity_id, run_id, legacy_system, file_name, file_hash, tolerance, status, total_rows, error_rows, errors, matched, mismatched, missing_in_new, missing_in_legacy, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'compared',$9,$10,$11,$12,$13,$14,$15,$16,$17,1)`,
          [importId, ctx.tenant.id, e.id, run.id, body.legacy_system, body.file_name, `sha256:${hashPayload(body.csv)}`, dstr(tol), rows.length, errors.length, JSON.stringify(errors.slice(0, 200)), count("match"), count("mismatch"), count("missing_new"), count("missing_legacy"), ctx.user.id, ctx.nowIso()]
        );
        await insertMany(q, "parallel_run_lines", lines);
        await ctx.audit(q, { action: "parallel_run.imported", object_type: "parallel_run_import", object_id: importId, summary: `Nhập số liệu ${body.legacy_system} để chạy song song kỳ ${run.period} v${run.version}: ${count("match")} khớp, ${count("mismatch")} chênh` });
        return { status: 201, body: { data: { id: importId, status: "compared", total_rows: rows.length, error_rows: errors.length, errors: errors.slice(0, 50), matched: count("match"), mismatched: count("mismatch"), missing_in_new: count("missing_new"), missing_in_legacy: count("missing_legacy") }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  const loadImport = async (ctx: Ctx, id: string) => {
    const e = ctx.requireEntity();
    const imp = (await ctx.q("SELECT * FROM parallel_run_imports WHERE id = $1", [id]))[0];
    if (!imp || imp.legal_entity_id !== e.id) notFound();
    return imp;
  };

  app.get("/api/v1/parallel-imports/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.read");
    const { id } = req.params as { id: string };
    const imp = await loadImport(ctx, id);
    const params: unknown[] = [id];
    const filter = await ctx.empFilter("employment_id", params);
    const lines = await ctx.q(`SELECT id, employment_id, employee_code, component, legacy_amount, new_amount, delta, status, exception_note, noted_by FROM parallel_run_lines WHERE import_id = $1 ${filter ? ` AND (employment_id IS NULL OR (TRUE${filter}))` : ""} ORDER BY CASE status WHEN 'mismatch' THEN 0 WHEN 'missing_new' THEN 1 WHEN 'missing_legacy' THEN 2 ELSE 3 END, employee_code, component`, params);
    const show = canSeeAmounts(ctx);
    return sendOk(reply, { import: { ...imp, tolerance: money(imp.tolerance), created_at: iso(imp.created_at), signed_off_at: iso(imp.signed_off_at) }, lines: lines.map((l) => ({ ...l, legacy_amount: show ? money(l.legacy_amount) : null, new_amount: show ? money(l.new_amount) : null, delta: show ? money(l.delta) : null })) }, ctx.meta({ redacted_fields: show ? [] : ["legacy_amount", "new_amount", "delta"] }));
  });

  app.post("/api/v1/parallel-imports/:id/lines/:lineId/note", async (req, reply) =>
    withIdempotency(req, reply, "POST /parallel-imports/:id/lines/:lineId/note", async () => {
      const ctx = req.ctx;
      ctx.requireAny("payroll.calculate", "payroll.check");
      const { id, lineId } = req.params as { id: string; lineId: string };
      const body = z.strictObject({ note: z.string().trim().min(5).max(1000) }).parse(req.body ?? {});
      const imp = await loadImport(ctx, id);
      if (imp.status === "signed_off") throw new DomainError("CONFLICT", "Đã ký xác nhận; không sửa sổ ngoại lệ");
      return ctx.tx(async (q) => {
        const u = await q.query("UPDATE parallel_run_lines SET exception_note = $3, noted_by = $4 WHERE id = $1 AND import_id = $2 RETURNING id", [lineId, id, body.note, ctx.user.id]);
        if (!u.rows.length) notFound();
        await ctx.audit(q, { action: "parallel_run.exception_noted", object_type: "parallel_run_line", object_id: lineId, summary: "Ghi sổ ngoại lệ chạy song song", reason: body.note });
        return { status: 200, body: { data: { id: lineId, exception_note: body.note }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/parallel-imports/:id/sign-off", async (req, reply) =>
    withIdempotency(req, reply, "POST /parallel-imports/:id/sign-off", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.check");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().min(10).max(2000) }).parse(req.body ?? {});
      const imp = await loadImport(ctx, id);
      assertVersion(imp.version, body.expected_version, "Lần đối chiếu");
      if (imp.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người nhập số liệu không tự ký xác nhận đối chiếu");
      if (imp.status === "signed_off") throw new DomainError("CONFLICT", "Đã ký xác nhận");
      const open = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM parallel_run_lines WHERE import_id = $1 AND status IN ('mismatch','missing_new') AND (exception_note IS NULL OR exception_note = '')", [id]);
      if (Number(open[0]?.n ?? 0) > 0) throw new DomainError("BLOCKERS_OPEN", `Còn ${open[0].n} dòng chênh lệch chưa ghi sổ ngoại lệ`, { context: { unexplained: open[0].n } });
      return ctx.tx(async (q) => {
        await q.query("UPDATE parallel_run_imports SET status = 'signed_off', signed_off_by = $2, signed_off_at = $3, sign_off_note = $4, version = version + 1 WHERE id = $1", [id, ctx.user.id, ctx.nowIso(), body.note]);
        await ctx.audit(q, { action: "parallel_run.signed_off", object_type: "parallel_run_import", object_id: id, summary: `Ký xác nhận đối chiếu chạy song song (${imp.mismatched} chênh lệch có giải trình)`, reason: body.note });
        return { status: 200, body: { data: { id, status: "signed_off" }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  /** Xuất danh sách chênh lệch: chỉ người xem lương + xác thực lại; ô bắt đầu = + - @ được vô hiệu (T112). */
  app.get("/api/v1/parallel-imports/:id/export.csv", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.read");
    if (!canSeeAmounts(ctx)) throw new DomainError("SCOPE_DENIED");
    ctx.requireStepUp();
    const { id } = req.params as { id: string };
    const imp = await loadImport(ctx, id);
    const params: unknown[] = [id];
    const filter = await ctx.empFilter("employment_id", params);
    const lines = await ctx.q(`SELECT employee_code, component, legacy_amount, new_amount, delta, status, exception_note FROM parallel_run_lines WHERE import_id = $1 ${filter ? ` AND (employment_id IS NULL OR (TRUE${filter}))` : ""} ORDER BY employee_code, component`, params);
    const csv = toCsv(lines.map((l) => ({ ...l, legacy_amount: money(l.legacy_amount), new_amount: money(l.new_amount), delta: money(l.delta) })), ["employee_code", "component", "legacy_amount", "new_amount", "delta", "status", "exception_note"], ["Mã NV", "Thành phần", "Hệ thống cũ", "Hệ thống mới", "Chênh lệch", "Trạng thái", "Giải trình"]);
    await ctx.tx((q) => ctx.audit(q, { action: "parallel_run.exported", object_type: "parallel_run_import", object_id: imp.id, summary: `Xuất danh sách đối chiếu (${lines.length} dòng)` }));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="doi-chieu-song-song-${imp.id}.csv"`).send(`﻿${csv}`);
  });

  // ---------- gross-up minh hoạ (T059) ----------

  app.post("/api/v1/payroll/gross-up", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll/gross-up", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.calculate");
      const e = ctx.requireEntity();
      const body = zGrossUp.parse(req.body ?? {});
      const paymentDate = body.payment_date ?? ctx.today();
      const packs = (await ctx.q("SELECT id, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data FROM rule_packs" + (body.rule_pack_id ? " WHERE id = $1" : ""), body.rule_pack_id ? [body.rule_pack_id] : [])).map(toPackRow);
      const pack = selectRulePack(packs, { to: paymentDate, payment_date: paymentDate }, { allowStatuses: RULE_PACK_SELECTABLE }) ?? (body.rule_pack_id ? packs[0] : null);
      if (!pack) throw new DomainError("VALIDATION_FAILED", "Không có bộ quy tắc hiệu lực tại ngày trả", { fieldErrors: { rule_pack_id: "Không tìm thấy" } });
      const pol = (await ctx.q("SELECT id, revision, strategy, divisor_days, minutes_per_day, rounding, ot_base FROM pay_policies WHERE legal_entity_id = $1 AND status = 'active' ORDER BY revision DESC LIMIT 1", [e.id]))[0];
      if (!pol) throw new DomainError("SOURCE_INCOMPLETE", "Pháp nhân chưa có chính sách lương đang hiệu lực");
      const policy = toPolicyRow(pol);
      const day = paymentDate;
      const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const netOf = (gross: Decimal): Decimal => {
        const input: PayrollCalcInput = {
          employment_id: "gross_up_illustration",
          employee_code: "MINH_HOA",
          period: { from: day, to: next, payment_date: paymentDate },
          calc_mode: "demo",
          policy: { ...toPolicy(policy), strategy: "monthly_calendar", divisor_days: null },
          rule_pack: toRulePack(pack),
          comp_segments: [{ id: "gross", from: day, to: null, pay_basis: "monthly", base: dstr(gross), allowances: [] }],
          standard_days: [{ date: day, standard_minutes: 480 }],
          time_days: [{ date: day, standard_minutes: 480, paid_minutes: 480, unpaid_minutes: 0, night_regular_minutes: 0, ot: [] }],
          variable_items: [],
          statutory: { resident: true, dependants: body.dependants ?? 0, insurance: body.insurance === "none" ? { mode: "not_applicable", reason: "Minh hoạ không BH" } : { mode: "rule_pack" }, pit: { mode: "progressive" } },
          time_source: { snapshot_id: null, locked: true },
          calc_scope: "full"
        };
        return D(calculatePayroll(input).totals.net);
      };
      const params = { target_net: body.target_net, dependants: body.dependants ?? 0, insurance: body.insurance ?? "rule_pack", rule_pack: `${pack.id}@${pack.revision}`, upper_bound: body.upper_bound ?? null, tolerance: body.tolerance ?? "1", max_iterations: body.max_iterations ?? 80 };
      const reqId = newId("gup");
      try {
        const r = solveGrossUp(body.target_net, netOf, { hi: body.upper_bound, tolerance: body.tolerance ?? "1", maxIterations: body.max_iterations ?? 80 });
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO gross_up_requests (id, tenant_id, legal_entity_id, target_net, params, converged, result, created_by, created_at) VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8)", [reqId, ctx.tenant.id, e.id, body.target_net, JSON.stringify(params), JSON.stringify({ gross: r.gross, net: r.net, iterations: r.iterations }), ctx.user.id, ctx.nowIso()]);
          await ctx.audit(q, { action: "payroll.gross_up", object_type: "gross_up_request", object_id: reqId, summary: `Gross-up minh hoạ hội tụ sau ${r.iterations} vòng` });
        });
        return { status: 200, body: { data: { id: reqId, converged: true, gross: r.gross, net: r.net, iterations: r.iterations, trace: r.trace, rule_pack: { id: pack.id, revision: pack.revision, verified: pack.verified }, illustrative: true, note: "Giải bằng tìm kiếm nhị phân có giới hạn vòng trên engine xác định; không chia một thuế suất cố định" }, meta: ctx.meta({ warnings: pack.verified ? [] : ["Bộ quy tắc minh hoạ chưa xác minh"] }) } };
      } catch (err) {
        if (!(err instanceof GrossUpError)) throw err;
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO gross_up_requests (id, tenant_id, legal_entity_id, target_net, params, converged, result, created_by, created_at) VALUES ($1,$2,$3,$4,$5,false,$6,$7,$8)", [reqId, ctx.tenant.id, e.id, body.target_net, JSON.stringify(params), JSON.stringify({ error: err.message, trace: err.trace }), ctx.user.id, ctx.nowIso()]);
          await ctx.audit(q, { action: "payroll.gross_up_failed", object_type: "gross_up_request", object_id: reqId, summary: `Gross-up không hội tụ: ${err.message}` });
        });
        throw new DomainError("VALIDATION_FAILED", `Gross-up không hội tụ: ${err.message}. Không trả kết quả gần đúng.`, { context: { converged: false, request_id: reqId, iterations: err.trace.length, trace: err.trace } });
      }
    }, { required: true })
  );
}
