/**
 * G4 · S23 Kỳ tính lương và bảng lương tổng + gửi kiểm tra / quyết định kiểm tra (S25).
 * - Mỗi dòng payroll_runs là MỘT phiên bản; tính lại kỳ đã tính → tạo dòng mới (version + 1), dòng cũ bị thay thế,
 *   approval cũ mất hiệu lực (T066). Kỳ đã khoá không tính lại (PERIOD_LOCKED, dùng điều chỉnh, T069).
 * - Input manifest dựng ở server; client không gửi số tiền. Tính cả kỳ chạy job 202 (payroll:calculate_run).
 * - Chế độ live: snapshot chưa khoá → từ chối (T062); rule pack chưa xác minh → RULE_PACK_UNVERIFIED (T055). Demo chạy được có nhãn.
 * - Checker duyệt payroll_check → kỳ 'checked' + tạo approval payroll_approve cho người duyệt cuối (G5).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { D, RulePackUnverifiedError, assertTransition, dstr, newId, segregationViolation, selectRulePack, totalsHash } from "@taki/domain";
import { registerJobHandler, stillOwns, writeAudit, writeOutbox } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, assertVersion, employeeDirectory } from "../../lib/scope";
import { createApproval, decideApproval, invalidateApprovals, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { OFF_CYCLE_OVERRIDE, RULE_PACK_SELECTABLE, RUN_COLS, componentTotals, computeRun, deductionsOf, loadRun, loadSnapshot, monthBounds, normRun, persistComputed, prevPeriod, specOf, toPackRow, type RunRow } from "./g4-calc";
import { STATUS_LABEL_RUN, canSeeAmounts, notFound, recheckActor, requirePayrollView, userNames, zDate, zId, zPeriod } from "./g4-shared";

// ---------------------------------------------------------------- helpers

export async function readRun(ctx: Ctx, id: string): Promise<RunRow> {
  const e = ctx.requireEntity();
  const run = await ctx.tx((q) => loadRun(q, id));
  if (!run || run.legal_entity_id !== e.id) notFound();
  return run;
}

async function latestVersionOf(ctx: Ctx, run: RunRow): Promise<{ id: string; version: number } | null> {
  const r = await ctx.q<{ id: string; version: number }>("SELECT id, version FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = $3 AND superseded_by IS NULL ORDER BY version DESC LIMIT 1", [run.pay_group_id, run.period, run.run_type]);
  return r[0] ? { id: r[0].id, version: Number(r[0].version) } : null;
}

async function assertCurrent(ctx: Ctx, run: RunRow) {
  if (!run.superseded_by) return;
  const latest = await latestVersionOf(ctx, run);
  throw new DomainError("VERSION_CONFLICT", `Kỳ lương đã có phiên bản mới (v${latest?.version ?? "?"}); mở phiên bản mới để tiếp tục`, { currentVersion: latest?.version, context: { current_run_id: latest?.id ?? run.superseded_by } });
}

function periodText(p: string) {
  const [y, m] = p.split("-");
  return `${m}/${y}`;
}

function totalsView(t: Record<string, any> | null) {
  if (!t) return null;
  return {
    population: t.population ?? null,
    gross: t.gross ?? null,
    deductions: deductionsOf(t),
    net: t.net ?? null,
    payable: t.payable ?? null,
    insurance_employee: t.insurance_employee ?? null,
    insurance_employer: t.insurance_employer ?? null,
    pit: t.pit ?? null,
    other_deductions: t.deductions ?? null,
    reimbursements: t.reimbursements ?? null,
    employer_cost: t.employer_cost ?? null
  };
}

export async function runSummaries(ctx: Ctx, runs: RunRow[]) {
  const ids = runs.map((r) => r.id);
  if (!ids.length) return [];
  const issues = await ctx.q<{ run_id: string; severity: string; n: number }>("SELECT run_id, severity, count(*)::int AS n FROM payroll_issues WHERE status = 'open' AND run_id = ANY($1) GROUP BY run_id, severity", [ids]);
  const approvals = await ctx.q("SELECT id, kind, state, stage, subject_id, subject_hash, expires_at, created_at FROM approval_requests WHERE subject_type = 'payroll_run' AND subject_id = ANY($1) ORDER BY created_at", [ids]);
  const snapIds = [...new Set(runs.map((r) => r.time_snapshot_id).filter(Boolean))] as string[];
  const snaps = snapIds.length ? await ctx.q<{ id: string; kind: string; lock_hash: string }>("SELECT id, kind, lock_hash FROM time_snapshots WHERE id = ANY($1)", [snapIds]) : [];
  const packIds = [...new Set(runs.flatMap((r) => r.rule_pack_ids))];
  const packs = packIds.length ? await ctx.q<{ id: string; revision: number; verified: boolean; status: string }>("SELECT id, revision, verified, status FROM rule_packs WHERE id = ANY($1)", [packIds]) : [];
  const jobIds = runs.map((r) => r.calc_job_id).filter(Boolean) as string[];
  const jobs = jobIds.length ? (await ctx.db.system.query<{ id: string; state: string }>("SELECT id, state FROM jobs WHERE id = ANY($1)", [jobIds])).rows : [];
  const names = await userNames(ctx, runs.flatMap((r) => [r.maker_id, r.checker_id, r.approver_id]));
  return runs.map((r) => {
    const snap = snaps.find((s) => s.id === r.time_snapshot_id);
    const pk = packs.filter((p) => r.rule_pack_ids.includes(p.id));
    const job = jobs.find((j) => j.id === r.calc_job_id);
    return {
      id: r.id,
      title: r.title,
      period: r.period,
      run_type: r.run_type,
      version: r.version,
      status: r.status,
      status_label: STATUS_LABEL_RUN[r.status] ?? r.status,
      pay_group_id: r.pay_group_id,
      earning_from: r.earning_from,
      earning_to: r.earning_to,
      payment_date: r.payment_date,
      snapshot: r.time_snapshot_id ? { id: r.time_snapshot_id, kind: snap?.kind ?? null, locked: r.time_snapshot_locked } : null,
      calc_scope: r.input_manifest?.calc_scope ?? "full",
      policy_id: r.policy_id,
      rule_packs: pk.map((p) => ({ id: p.id, revision: Number(p.revision), verified: p.verified, status: p.status })),
      demo_unverified: pk.some((p) => !p.verified),
      population_count: r.population.length,
      totals: totalsView(r.totals),
      input_hash: r.input_hash,
      run_hash: r.run_hash,
      beneficiary_hash: r.beneficiary_hash,
      totals_hash: r.totals ? totalsHash(r.totals as never) : null,
      engine_version: r.engine_version,
      calc_mode: r.calc_mode,
      superseded_by: r.superseded_by,
      supersedes_id: r.supersedes_id,
      maker: { id: r.maker_id, name: names.get(r.maker_id) ?? r.maker_id },
      checker: r.checker_id ? { id: r.checker_id, name: names.get(r.checker_id) ?? r.checker_id } : null,
      approver: r.approver_id ? { id: r.approver_id, name: names.get(r.approver_id) ?? r.approver_id } : null,
      calculated_at: r.calculated_at,
      checked_at: r.checked_at,
      approved_at: r.approved_at,
      locked_at: r.locked_at,
      created_at: r.created_at,
      updated_at: r.updated_at,
      open_issues: { blocker: issues.find((i) => i.run_id === r.id && i.severity === "blocker")?.n ?? 0, warning: issues.find((i) => i.run_id === r.id && i.severity === "warning")?.n ?? 0 },
      approvals: approvals.filter((a) => a.subject_id === r.id).map((a) => ({ id: a.id, kind: a.kind, state: a.state, stage: a.stage, subject_hash: a.subject_hash, expires_at: iso(a.expires_at), created_at: iso(a.created_at) })),
      calc_job: r.calc_job_id ? { id: r.calc_job_id, state: job?.state ?? null } : null,
      failure_reason: r.failure_reason,
      payment_note: "Bảng lương đã duyệt/khoá chưa có nghĩa là đã chi trả; trạng thái chi trả theo dõi riêng"
    };
  });
}

/** Population theo nhóm lương: đang làm trong kỳ (vào trước cuối kỳ, ngày làm cuối từ đầu kỳ), không gồm người sắp vào. */
async function resolvePopulation(ctx: Ctx, p: { entityId: string; payGroupId: string; from: string; last: string; runType: "regular" | "off_cycle"; period: string; schemeIds: string[] }): Promise<string[]> {
  if (p.runType === "off_cycle") {
    const r = await ctx.q<{ employment_id: string }>(
      `SELECT DISTINCT ev.employment_id FROM earning_events ev JOIN employments em ON em.id = ev.employment_id
        WHERE em.legal_entity_id = $1 AND em.pay_group_id = $2 AND ev.period = $3 AND ev.scheme_id = ANY($4) AND ev.state = 'approved' ORDER BY ev.employment_id`,
      [p.entityId, p.payGroupId, p.period, p.schemeIds]
    );
    return r.map((x) => x.employment_id);
  }
  const r = await ctx.q<{ id: string }>(
    `SELECT id FROM employments WHERE legal_entity_id = $1 AND pay_group_id = $2 AND status <> 'prehire' AND hire_date <= $3 AND (last_work_date IS NULL OR last_work_date >= $4) ORDER BY employee_code`,
    [p.entityId, p.payGroupId, p.last, p.from]
  );
  return r.map((x) => x.id);
}

/** Thay thế phiên bản cũ (huỷ qua máy trạng thái) và vô hiệu approval đang chờ/đã duyệt của nó. */
async function supersedeRun(ctx: Ctx, q: Queryable, old: RunRow, newRunId: string, reason: string) {
  let from = old.status;
  if (from === "checked" || from === "approved") {
    assertTransition("payroll_run", from, "calculated");
    from = "calculated";
  }
  assertTransition("payroll_run", from, "cancelled");
  const r = await q.query("UPDATE payroll_runs SET status = 'cancelled', superseded_by = $2, updated_at = $4 WHERE id = $1 AND status = $3 AND superseded_by IS NULL RETURNING id", [old.id, newRunId, old.status, ctx.nowIso()]);
  if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Kỳ lương vừa được người khác thay đổi; tải lại để xem phiên bản mới", { currentVersion: old.version });
  await invalidateApprovals(ctx, q, "payroll_run", old.id, reason);
  await ctx.audit(q, { action: "payroll_run.superseded", object_type: "payroll_run", object_id: old.id, summary: `Phiên bản v${old.version} bị thay thế bởi ${newRunId}`, reason });
}

interface NewRunSpec {
  pay_group_id: string;
  period: string;
  run_type: "regular" | "off_cycle";
  payment_date: string;
  snapshot: { id: string; kind: string; lock_hash: string; time_period_id: string } | null;
  policy: { id: string; revision: number };
  packIds: string[];
  packVersions: string[];
  schemeIds: string[];
  calc_mode: "demo" | "live";
  title: string | null;
  population: string[];
  status: "draft" | "calculating";
  supersedes: RunRow | null;
}

async function insertRun(ctx: Ctx, q: Queryable, s: NewRunSpec): Promise<{ id: string; version: number }> {
  const e = ctx.requireEntity();
  const max = (await q.query<{ v: number | null }>("SELECT max(version)::int AS v FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = $3", [s.pay_group_id, s.period, s.run_type])).rows[0]?.v ?? 0;
  const version = Number(max) + 1;
  const id = newId("run");
  const b = monthBounds(s.period);
  const title = s.title ?? (s.run_type === "regular" ? `Lương tháng ${periodText(s.period)}${version > 1 ? ` (phiên bản ${version})` : ""}` : `Kỳ ngoài chu kỳ ${periodText(s.period)} (phiên bản ${version})`);
  const manifest = {
    snapshot: s.snapshot ? { id: s.snapshot.id, kind: s.snapshot.kind, lock_hash: s.snapshot.lock_hash, time_period_id: s.snapshot.time_period_id } : null,
    policy: `${s.policy.id}@${s.policy.revision}`,
    rule_packs: s.packVersions,
    calc_scope: s.run_type === "off_cycle" ? "variable_only" : "full",
    variable_scheme_ids: s.schemeIds,
    statutory_override: s.run_type === "off_cycle" ? OFF_CYCLE_OVERRIDE : null,
    population_rule: s.run_type === "off_cycle" ? "Người có khoản biến đổi đã duyệt của quy chế trong kỳ" : "Nhóm lương; vào trước cuối kỳ; ngày làm cuối từ đầu kỳ; không gồm người sắp vào",
    calc_mode: s.calc_mode,
    built_by: "server"
  };
  const now = ctx.nowIso();
  await q.query(
    `INSERT INTO payroll_runs (id, tenant_id, legal_entity_id, pay_group_id, period, run_type, version, title, status, earning_from, earning_to, payment_date, time_snapshot_id, time_snapshot_locked, policy_id, rule_pack_ids, population, input_manifest, calc_mode, maker_id, supersedes_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$22)`,
    [id, ctx.tenant.id, e.id, s.pay_group_id, s.period, s.run_type, version, title, s.status, b.from, b.last, s.payment_date, s.snapshot?.id ?? null, s.snapshot?.kind === "locked", s.policy.id, s.packIds, JSON.stringify(s.population), JSON.stringify(manifest), s.calc_mode, ctx.user.id, s.supersedes?.id ?? null, now]
  );
  return { id, version };
}

/** Preflight chế độ live (T062, T055): snapshot phải khoá, rule pack phải xác minh và active. */
async function preflight(ctx: Ctx, run: Pick<RunRow, "calc_mode" | "run_type" | "time_snapshot_id" | "rule_pack_ids" | "input_manifest">) {
  if (run.calc_mode !== "live") return;
  if (run.run_type === "regular") {
    const snap = run.time_snapshot_id ? await ctx.tx((q) => loadSnapshot(q, run.time_snapshot_id!)) : null;
    if (!snap || snap.kind !== "locked") throw new DomainError("SOURCE_INCOMPLETE", "Chế độ chạy thật chỉ đọc bảng công đã khoá; snapshot hiện tại là bản xem trước", { context: { snapshot_id: run.time_snapshot_id, kind: snap?.kind ?? null } });
  }
  const packs = await ctx.q<{ id: string; verified: boolean; status: string }>("SELECT id, verified, status FROM rule_packs WHERE id = ANY($1)", [run.rule_pack_ids]);
  const bad = packs.filter((p) => !p.verified || p.status !== "active");
  if (bad.length) throw new DomainError("RULE_PACK_UNVERIFIED", `Bộ quy tắc ${bad.map((p) => p.id).join(", ")} chưa được chuyên viên xác minh/kích hoạt; chặn tính lương chạy thật`, { context: { rule_pack_ids: bad.map((p) => p.id) } });
}

async function enqueueCalc(ctx: Ctx, q: Queryable, reply: unknown, run: { id: string; version: number }) {
  const res = await acceptJob(reply as never, ctx, q, { queue: "payroll", kind: "calculate_run", payload: { run_id: run.id, version: run.version, legal_entity_id: ctx.entity?.id ?? null }, dedupe_key: `payroll_calc:${run.id}:${run.version}` }, { run_id: run.id, version: run.version });
  const jobId = (res.body as { data: { job_id: string } }).data.job_id;
  await q.query("UPDATE payroll_runs SET calc_job_id = $2 WHERE id = $1", [run.id, jobId]);
  return res;
}

// ---------------------------------------------------------------- job handler

registerJobHandler("payroll", "calculate_run", async (deps, job) => {
  const { run_id, version } = job.payload as { run_id: string; version: number };
  const actor = (job.payload.requested_by as string | undefined) ?? job.created_by;
  const tenantId = job.tenant_id;
  const now = () => deps.clock.nowIso();
  type Pre = { stop: string } | { run: RunRow; fail: string; outcome: "invalid_scope" | "blocked" | "failed" } | { run: RunRow; computed: Awaited<ReturnType<typeof computeRun>> };
  const pre: Pre = await deps.db.tenantTx(tenantId, async (q) => {
    const run = await loadRun(q, run_id);
    if (!run) return { stop: "Kỳ lương không còn tồn tại" };
    if (run.status !== "calculating" || run.version !== Number(version) || run.superseded_by) return { stop: "Kỳ lương đã đổi trạng thái hoặc phiên bản; bỏ qua kết quả cũ" };
    const deny = await recheckActor(q, deps.clock, actor, run.legal_entity_id, "payroll.calculate");
    if (deny) return { run, fail: deny, outcome: "invalid_scope" as const };
    const frozen = (await q.query<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'legal_entity' AND scope_id = $1)) LIMIT 1", [run.legal_entity_id])).rows[0];
    if (frozen) return { run, fail: `Tự động hoá đang dừng: ${frozen.reason}`, outcome: "blocked" as const };
    try {
      return { run, computed: await computeRun(q, specOf(run)) };
    } catch (e) {
      const msg = e instanceof RulePackUnverifiedError ? `Bộ quy tắc ${e.rulePackId} chưa xác minh: chặn tính lương chạy thật` : (e as Error).message;
      return { run, fail: msg, outcome: "failed" as const };
    }
  }, { userId: actor ?? undefined });
  if ("stop" in pre) return { state: "cancelled", error: pre.stop };
  if ("fail" in pre) {
    await deps.db.tenantTx(tenantId, async (q) => {
      assertTransition("payroll_run", "calculating", "failed");
      await q.query("UPDATE payroll_runs SET status = 'failed', failure_reason = $3, updated_at = $4 WHERE id = $1 AND version = $2 AND status = 'calculating'", [pre.run.id, pre.run.version, pre.fail, now()]);
      await writeAudit(q, { tenant_id: tenantId, legal_entity_id: pre.run.legal_entity_id, actor_id: actor ?? "system", actor_type: "system", action: "payroll_run.calculate_failed", object_type: "payroll_run", object_id: pre.run.id, summary: `Tính kỳ v${pre.run.version} không thành công`, reason: pre.fail, trace_id: job.correlation_id, at: now(), outcome: pre.outcome === "failed" ? "allowed" : "denied" });
    });
    return { state: pre.outcome, error: pre.fail };
  }
  // Fence: worker cũ hết lease không được ghi kết quả (T110)
  if (!(await stillOwns(deps, job))) return { state: "cancelled", error: "Job không còn thuộc worker này; không ghi kết quả" };
  const { run, computed } = pre;
  const ok = await deps.db.tenantTx(tenantId, async (q) => {
    assertTransition("payroll_run", "calculating", "calculated");
    const done = await persistComputed(q, tenantId, run, computed, actor ?? "system", now());
    if (!done) return false;
    await writeAudit(q, { tenant_id: tenantId, legal_entity_id: run.legal_entity_id, actor_id: actor ?? "system", actor_type: "system", action: "payroll_run.calculated", object_type: "payroll_run", object_id: run.id, summary: `Đã tính ${computed.calcs.length} người, phiên bản v${run.version} (engine xác định)`, after: { run_hash: computed.run_hash, population: computed.calcs.length }, trace_id: job.correlation_id, at: now() });
    await writeOutbox(q, { tenant_id: tenantId, legal_entity_id: run.legal_entity_id, aggregate_type: "payroll_run", aggregate_id: run.id, aggregate_version: run.version, type: "PayrollCalculated", payload: { run_id: run.id, version: run.version, run_hash: computed.run_hash, population: computed.calcs.length }, correlation_id: job.correlation_id, actor_ref: actor ?? null, at: now() });
    return true;
  }, { userId: actor ?? undefined });
  if (!ok) return { state: "cancelled", error: "Kỳ lương đã đổi trạng thái trước khi ghi kết quả" };
  // Kết quả job không chứa số tiền (người có quyền vận hành cũng đọc được job)
  return { state: "done", result: { run_id: run.id, version: run.version, run_hash: computed.run_hash, population: computed.calcs.length, blockers: computed.totals.blockers, warnings: computed.totals.warnings } };
});

// ---------------------------------------------------------------- approval: payroll_check

/** Vấn đề còn mở chặn bước kiểm tra: blocker, cảnh báo không được bỏ qua (trừ nhãn rule pack minh hoạ), cảnh báo chưa được chấp nhận có lý do. */
export async function openBlockingIssues(q: Queryable, runId: string): Promise<{ code: string; severity: string; n: number }[]> {
  return (await q.query<{ code: string; severity: string; n: number }>("SELECT code, severity, count(*)::int AS n FROM payroll_issues WHERE run_id = $1 AND status = 'open' AND severity IN ('blocker','warning') AND code <> 'RULE_PACK_UNVERIFIED' GROUP BY code, severity ORDER BY severity, code", [runId])).rows;
}

registerApprovalHandler("payroll_check", {
  permission: "payroll.check",
  currentHash: async (_ctx, q, a) => {
    const run = await loadRun(q, a.subject_id);
    if (!run || run.superseded_by || run.status === "cancelled") return `superseded:${a.subject_id}`;
    return run.run_hash;
  },
  validate: async (ctx, q, a, d) => {
    const run = await loadRun(q, a.subject_id);
    if (!run) throw new DomainError("NOT_FOUND");
    const seg = segregationViolation({ maker: run.maker_id }, "check", ctx.user.id);
    if (seg) throw new DomainError("SEGREGATION_VIOLATION", seg);
    if (d.decision !== "approved") return;
    ctx.requireStepUp();
    if (run.status !== "calculated") throw new DomainError("CONFLICT", `Kỳ lương đang ở trạng thái ${STATUS_LABEL_RUN[run.status] ?? run.status}, không thể kiểm tra`);
    if (a.beneficiary_hash && run.beneficiary_hash !== a.beneficiary_hash) throw new DomainError("APPROVAL_STALE", "Tài khoản nhận đã thay đổi sau khi gửi kiểm tra");
    if (a.totals_hash && run.totals && totalsHash(run.totals as never) !== a.totals_hash) throw new DomainError("APPROVAL_STALE", "Tổng tiền đã thay đổi sau khi gửi kiểm tra");
    const open = await openBlockingIssues(q, run.id);
    const unlocked = run.run_type === "regular" && run.input_manifest?.calc_scope !== "variable_only" && !run.time_snapshot_locked;
    if (open.length || unlocked) {
      const parts = open.map((o) => `${o.code} (${o.n})`);
      if (unlocked && !parts.some((p) => p.startsWith("TIMESHEET"))) parts.push("TIMESHEET_PREVIEW (bảng công chưa khoá)");
      throw new DomainError("BLOCKERS_OPEN", `Còn vấn đề chưa xử lý: ${parts.join(", ")}. Lỗi chặn không bỏ qua được; cảnh báo cần sửa hoặc chấp nhận có lý do`, { context: { open, timesheet_unlocked: unlocked } });
    }
  },
  apply: async (ctx, q, a, d) => {
    const run = (await loadRun(q, a.subject_id))!;
    if (d.decision !== "approved") {
      await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: run.id, aggregate_version: run.version, type: "PayrollCheckRejected", payload: { run_id: run.id, version: run.version, approval_id: a.id } });
      return { run_id: run.id, status: run.status, decision: "rejected" };
    }
    assertTransition("payroll_run", "calculated", "checked");
    const now = ctx.nowIso();
    const u = await q.query("UPDATE payroll_runs SET status = 'checked', checker_id = $3, checked_at = $4, updated_at = $4 WHERE id = $1 AND status = 'calculated' AND run_hash = $2 AND superseded_by IS NULL RETURNING id", [run.id, a.subject_hash, ctx.user.id, now]);
    if (!u.rows.length) throw new DomainError("APPROVAL_STALE", "Phiên bản bảng lương đã thay đổi trong lúc kiểm tra");
    const approveId = await createApproval(ctx, q, {
      kind: "payroll_approve",
      subject_type: "payroll_run",
      subject_id: run.id,
      subject_version: run.version,
      subject_hash: run.run_hash!,
      beneficiary_hash: run.beneficiary_hash,
      totals_hash: run.totals ? totalsHash(run.totals as never) : null,
      title: `Duyệt bảng lương ${periodText(run.period)} (v${run.version})`,
      summary: `Đã kiểm tra bởi ${ctx.user.name}; ${run.population.length} người; engine ${run.engine_version ?? ""}`,
      assignee_role: "final_approver",
      stage: "approve",
      due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString(),
      expires_at: new Date(ctx.now().getTime() + 7 * 86_400_000).toISOString()
    });
    await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: run.id, aggregate_version: run.version, type: "PayrollChecked", payload: { run_id: run.id, version: run.version, run_hash: run.run_hash, approval_id: approveId } });
    return { run_id: run.id, status: "checked", payroll_approve_approval_id: approveId };
  }
});

// ---------------------------------------------------------------- routes

const zRunCreate = z.strictObject({
  pay_group_id: zId,
  earning_period: zPeriod,
  payment_date: zDate,
  snapshot_id: zId.nullable().optional(),
  policy_revision_id: zId,
  rule_pack_revision_ids: z.array(zId).min(1).max(3),
  variable_pay_snapshot_id: zId.nullable().optional(),
  variable_scheme_ids: z.array(zId).max(10).optional(),
  run_type: z.enum(["regular", "off_cycle"]),
  calc_mode: z.enum(["demo", "live"]).optional(),
  title: z.string().trim().min(3).max(200).optional(),
  calculate: z.boolean().optional()
});

const zCalc = z.strictObject({ expected_version: z.number().int().min(1), expected_input_hash: z.string().max(200).nullable().optional() });
const zSubmit = z.strictObject({ expected_version: z.number().int().min(1), expected_run_hash: z.string().min(4).max(200), note: z.string().trim().max(1000).optional() });
const zCheck = z.strictObject({ decision: z.enum(["approved", "rejected"]), expected_run_hash: z.string().min(4).max(200), reason: z.string().trim().max(2000).optional() });

export async function registerRuns(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/payroll-runs", async (req, reply) => {
    const ctx = req.ctx;
    requirePayrollView(ctx);
    const e = ctx.requireEntity();
    const f = z.object({ period: zPeriod.optional(), status: z.string().max(30).optional(), run_type: z.enum(["regular", "off_cycle", "adjustment", "final_pay"]).optional(), include_superseded: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    let where = "legal_entity_id = $1";
    if (f.period) { params.push(f.period); where += ` AND period = $${params.length}`; }
    if (f.status) { params.push(f.status); where += ` AND status = $${params.length}`; }
    if (f.run_type) { params.push(f.run_type); where += ` AND run_type = $${params.length}`; }
    if (f.include_superseded !== "1") where += " AND superseded_by IS NULL";
    const runs = (await ctx.q(`SELECT ${RUN_COLS} FROM payroll_runs WHERE ${where} ORDER BY period DESC, run_type, version DESC`, params)).map(normRun);
    const data = await runSummaries(ctx, runs);
    const pgs = await ctx.q("SELECT id, code, name, payment_day, policy_id FROM pay_groups WHERE legal_entity_id = $1 ORDER BY code", [e.id]);
    return sendOk(reply, { runs: data, pay_groups: pgs }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "people-payroll-engine@1.0.0", warnings: data.some((r) => r.demo_unverified) ? ["Bộ quy tắc thuế/BH là dữ liệu minh hoạ chưa xác minh: số liệu chỉ để minh hoạ"] : [] }));
  });

  /** Lựa chọn cho wizard tạo kỳ: snapshot theo kỳ, chính sách hiệu lực, rule pack chọn theo basis. */
  app.get("/api/v1/payroll-runs/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.calculate");
    const e = ctx.requireEntity();
    const f = z.object({ period: zPeriod.optional() }).parse(req.query ?? {});
    const period = f.period ?? ctx.today().slice(0, 7);
    const b = monthBounds(period);
    const snaps = await ctx.q("SELECT s.id, s.kind, s.lock_hash, s.created_at, tp.period, tp.status AS period_status FROM time_snapshots s JOIN time_periods tp ON tp.id = s.time_period_id WHERE tp.legal_entity_id = $1 AND tp.period = $2 ORDER BY s.kind = 'locked' DESC, s.created_at DESC", [e.id, period]);
    const pols = await ctx.q("SELECT id, name, revision, strategy, status, valid_from, valid_to FROM pay_policies WHERE legal_entity_id = $1 ORDER BY revision DESC", [e.id]);
    const packs = (await ctx.q("SELECT id, name, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data FROM rule_packs ORDER BY revision DESC")).map((r) => ({ ...toPackRow(r), name: r.name }));
    const pg = await ctx.q<{ id: string; payment_day: number }>("SELECT id, code, name, payment_day FROM pay_groups WHERE legal_entity_id = $1 ORDER BY code", [e.id]);
    const payDay = String(pg[0]?.payment_day ?? 5).padStart(2, "0");
    const nextMonth = b.toExcl.slice(0, 7);
    const payment_date = `${nextMonth}-${payDay}`;
    const selected = selectRulePack(packs, { to: b.toExcl, payment_date }, { allowStatuses: RULE_PACK_SELECTABLE });
    const schemes = await ctx.q("SELECT id, code, name, kind, status FROM variable_pay_schemes WHERE legal_entity_id = $1 ORDER BY code", [e.id]);
    const existing = await ctx.q("SELECT id, run_type, version, status FROM payroll_runs WHERE legal_entity_id = $1 AND period = $2 AND superseded_by IS NULL ORDER BY run_type, version DESC", [e.id, period]);
    return sendOk(reply, {
      period,
      payment_date,
      pay_groups: pg,
      snapshots: snaps.map((s) => ({ id: s.id, kind: s.kind, period_status: s.period_status, created_at: iso(s.created_at) })),
      policies: pols.map((p) => ({ id: p.id, name: p.name, revision: p.revision, strategy: p.strategy, status: p.status, usable: p.status === "active" && String(p.valid_from).slice(0, 10) <= b.from })),
      rule_packs: packs.map((p) => ({ id: p.id, name: p.name, revision: p.revision, status: p.status, verified: p.verified, basis: p.basis, effective_from: p.effective_from, effective_to: p.effective_to, selected: selected?.id === p.id })),
      schemes,
      existing,
      app_mode: ctx.config.appMode
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/payroll-runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    requirePayrollView(ctx);
    const { id } = req.params as { id: string };
    const run = await readRun(ctx, id);
    const [summary] = await runSummaries(ctx, [run]);
    const showAmounts = canSeeAmounts(ctx);
    const redacted = new Set<string>();
    const params: unknown[] = [run.id];
    const filter = await ctx.empFilter("c.employment_id", params);
    const calcs = await ctx.q<{ id: string; employment_id: string; employee_code: string; totals: Record<string, any>; output_hash: string }>(`SELECT c.id, c.employment_id, c.employee_code, c.totals, c.output_hash FROM payroll_calculations c WHERE c.run_id = $1${filter} ORDER BY c.employee_code`, params);
    const issues = await ctx.q("SELECT id, calculation_id, employment_id, severity, code, message, status, waivable, resolution, resolved_by, resolved_at, assigned_to, expected, actual, created_at, version FROM payroll_issues WHERE run_id = $1 ORDER BY CASE severity WHEN 'blocker' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, code", [run.id]);
    const dir = await employeeDirectory(ctx, { ids: run.population, includeEnded: true, asOf: run.earning_to });
    const dirMap = new Map(dir.map((d) => [d.employment_id, d]));
    const employees = calcs.filter((c) => dirMap.has(c.employment_id)).map((c) => {
      const d = dirMap.get(c.employment_id)!;
      const own = issues.filter((i) => i.calculation_id === c.id && i.status === "open");
      const status = own.some((i) => i.severity === "blocker") ? "blocker" : own.some((i) => i.severity === "warning") ? "warning" : "ok";
      const amounts = { gross: c.totals.gross ?? null, deductions: deductionsOf(c.totals), net: c.totals.net ?? null, payable: c.totals.payable ?? null, employer_cost: c.totals.employer_cost ?? null };
      if (!showAmounts) for (const k of Object.keys(amounts)) { (amounts as Record<string, unknown>)[k] = null; redacted.add(k); }
      return { calculation_id: c.id, employment_id: c.employment_id, employee_code: c.employee_code, full_name: d.full_name, unit_id: d.unit_id, unit_name: d.unit_name, ...amounts, status, issue_codes: own.map((i) => i.code), output_hash: c.output_hash };
    });
    const visibleIssues = issues.filter((i) => !i.employment_id || dirMap.has(i.employment_id)).map((i) => ({ ...i, expected: showAmounts ? i.expected : null, actual: showAmounts ? i.actual : null, resolved_at: iso(i.resolved_at), created_at: iso(i.created_at), employee_code: i.employment_id ? dirMap.get(i.employment_id)?.employee_code ?? null : null, full_name: i.employment_id ? dirMap.get(i.employment_id)?.full_name ?? null : null }));
    const snapshot = run.time_snapshot_id ? await ctx.tx((q) => loadSnapshot(q, run.time_snapshot_id!)) : null;
    const pol = (await ctx.q("SELECT id, name, revision, strategy, divisor_days, minutes_per_day, rounding, status FROM pay_policies WHERE id = $1", [run.policy_id]))[0] ?? null;
    const packs = await ctx.q("SELECT id, name, revision, status, verified, basis, effective_from, effective_to, sources FROM rule_packs WHERE id = ANY($1)", [run.rule_pack_ids]);
    const earn = await ctx.q<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM earning_events WHERE employment_id = ANY($1) AND period = $2 GROUP BY state", [run.population, run.period]);
    const versions = await ctx.q("SELECT id, version, status, superseded_by, run_hash, calculated_at, created_at FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = $3 ORDER BY version DESC", [run.pay_group_id, run.period, run.run_type]);
    const units = [...new Map(employees.filter((x) => x.unit_id).map((x) => [x.unit_id, x.unit_name])).entries()].map(([id, name]) => ({ id, name }));
    return sendOk(reply, {
      run: summary,
      employees,
      issues: visibleIssues,
      units,
      inputs: {
        snapshot: snapshot ? { id: snapshot.id, kind: snapshot.kind, lock_hash: snapshot.lock_hash, period: snapshot.period } : null,
        policy: pol ? { id: pol.id, name: pol.name, revision: pol.revision, strategy: pol.strategy, divisor_days: money(pol.divisor_days), minutes_per_day: pol.minutes_per_day, rounding: pol.rounding, status: pol.status } : null,
        rule_packs: packs.map((p) => ({ id: p.id, name: p.name, revision: p.revision, status: p.status, verified: p.verified, basis: p.basis, effective_from: String(iso(p.effective_from)).slice(0, 10), sources: p.sources })),
        earnings_by_state: earn,
        manifest: run.input_manifest
      },
      versions: versions.map((v) => ({ id: v.id, version: Number(v.version), status: v.status, superseded_by: v.superseded_by, run_hash: v.run_hash, calculated_at: iso(v.calculated_at), created_at: iso(v.created_at) }))
    }, ctx.meta({ as_of: run.calculated_at ?? run.updated_at, freshness: run.status === "calculating" ? "delayed" : "fresh", completeness: run.time_snapshot_locked || run.input_manifest?.calc_scope === "variable_only" ? "complete" : "partial", definition_version: run.engine_version, redacted_fields: [...redacted], warnings: [summary.demo_unverified ? "Bộ quy tắc minh hoạ chưa xác minh: kết quả chỉ để minh hoạ" : null, !run.time_snapshot_locked && run.input_manifest?.calc_scope !== "variable_only" ? "Tính trên bảng công chưa khoá (xem trước); cần khoá bảng công và tạo phiên bản mới trước khi duyệt" : null].filter(Boolean) as string[] }));
  });

  app.post("/api/v1/payroll-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-runs", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.calculate");
      const e = ctx.requireEntity();
      const body = zRunCreate.parse(req.body ?? {});
      const mode = body.calc_mode ?? ctx.config.appMode;
      if (ctx.config.appMode === "live" && mode === "demo") throw new DomainError("VALIDATION_FAILED", "Không thể hạ xuống chế độ minh hoạ ở môi trường chạy thật", { fieldErrors: { calc_mode: "Không hợp lệ" } });
      const pg = (await ctx.q("SELECT id FROM pay_groups WHERE id = $1 AND legal_entity_id = $2", [body.pay_group_id, e.id]))[0];
      if (!pg) throw new DomainError("VALIDATION_FAILED", "Nhóm lương không thuộc pháp nhân đang chọn", { fieldErrors: { pay_group_id: "Không tìm thấy" } });
      const b = monthBounds(body.earning_period);
      if (body.payment_date < b.from) throw new DomainError("VALIDATION_FAILED", "Ngày trả không được trước kỳ hưởng", { fieldErrors: { payment_date: "Trước kỳ hưởng" } });
      // snapshot công
      let snapshot: NewRunSpec["snapshot"] = null;
      if (body.run_type === "regular") {
        if (!body.snapshot_id) throw new DomainError("VALIDATION_FAILED", "Kỳ lương chính cần snapshot bảng công", { fieldErrors: { snapshot_id: "Bắt buộc" } });
        const s = (await ctx.q("SELECT s.id, s.kind, s.lock_hash, s.time_period_id, tp.period, tp.legal_entity_id FROM time_snapshots s JOIN time_periods tp ON tp.id = s.time_period_id WHERE s.id = $1", [body.snapshot_id]))[0];
        if (!s || s.legal_entity_id !== e.id || s.period !== body.earning_period) throw new DomainError("VALIDATION_FAILED", "Snapshot không thuộc pháp nhân/kỳ đã chọn", { fieldErrors: { snapshot_id: "Không khớp kỳ" } });
        if (s.kind !== "locked" && mode === "live") throw new DomainError("SOURCE_INCOMPLETE", "Chế độ chạy thật chỉ đọc bảng công đã khoá; snapshot này là bản xem trước", { context: { snapshot_id: s.id, kind: s.kind } });
        snapshot = { id: s.id, kind: s.kind, lock_hash: s.lock_hash, time_period_id: s.time_period_id };
      } else if (body.snapshot_id) throw new DomainError("VALIDATION_FAILED", "Kỳ ngoài chu kỳ chỉ chi khoản biến đổi, không dùng snapshot công", { fieldErrors: { snapshot_id: "Bỏ trống" } });
      // chính sách
      const pol = (await ctx.q("SELECT id, revision, status, valid_from, valid_to FROM pay_policies WHERE id = $1 AND legal_entity_id = $2", [body.policy_revision_id, e.id]))[0];
      if (!pol) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy chính sách lương", { fieldErrors: { policy_revision_id: "Không tìm thấy" } });
      const pFrom = String(iso(pol.valid_from)).slice(0, 10);
      const pTo = pol.valid_to ? String(iso(pol.valid_to)).slice(0, 10) : null;
      if (pol.status !== "active") throw new DomainError("CONFLICT", "Chính sách chưa được duyệt kích hoạt (bản nháp chỉ dùng để so sánh trong chạy thử)", { fieldErrors: { policy_revision_id: "Chưa kích hoạt" } });
      if (pFrom > b.from || (pTo && pTo <= b.from)) throw new DomainError("VALIDATION_FAILED", "Chính sách không có hiệu lực cho kỳ này", { fieldErrors: { policy_revision_id: "Ngoài hiệu lực" } });
      // rule pack (chọn theo basis; T056)
      const packs = (await ctx.q("SELECT id, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data FROM rule_packs WHERE id = ANY($1)", [body.rule_pack_revision_ids])).map(toPackRow);
      if (packs.length !== new Set(body.rule_pack_revision_ids).size) throw new DomainError("VALIDATION_FAILED", "Có bộ quy tắc không tồn tại", { fieldErrors: { rule_pack_revision_ids: "Không tìm thấy" } });
      const notReady = packs.filter((p) => p.status === "draft" || p.status === "needs_review");
      if (notReady.length) throw new DomainError("RULE_PACK_UNVERIFIED", `Bộ quy tắc ${notReady.map((p) => p.id).join(", ")} còn nháp/cần xem xét (thiếu nguồn hoặc đối tượng): chặn tính lương`, { context: { rule_pack_ids: notReady.map((p) => p.id) } });
      const chosen = selectRulePack(packs, { to: b.toExcl, payment_date: body.payment_date }, { allowStatuses: RULE_PACK_SELECTABLE });
      if (!chosen) throw new DomainError("VALIDATION_FAILED", "Bộ quy tắc không có hiệu lực tại ngày trả/kỳ hưởng theo basis của bộ", { fieldErrors: { rule_pack_revision_ids: "Ngoài hiệu lực" } });
      if (mode === "live" && (!chosen.verified || chosen.status !== "active")) throw new DomainError("RULE_PACK_UNVERIFIED", `Bộ quy tắc ${chosen.id} chưa được chuyên viên xác minh/kích hoạt; chặn tính lương chạy thật (demo chỉ chạy với nhãn minh hoạ)`, { context: { rule_pack_id: chosen.id } });
      // khoản biến đổi cho kỳ ngoài chu kỳ
      const schemeIds = body.variable_scheme_ids ?? [];
      if (body.run_type === "off_cycle") {
        if (!schemeIds.length) throw new DomainError("VALIDATION_FAILED", "Kỳ ngoài chu kỳ cần chọn quy chế khoản biến đổi", { fieldErrors: { variable_scheme_ids: "Bắt buộc" } });
        const ok = await ctx.q("SELECT id FROM variable_pay_schemes WHERE id = ANY($1) AND legal_entity_id = $2", [schemeIds, e.id]);
        if (ok.length !== new Set(schemeIds).size) throw new DomainError("VALIDATION_FAILED", "Quy chế không thuộc pháp nhân", { fieldErrors: { variable_scheme_ids: "Không tìm thấy" } });
      }
      // phiên bản hiện có
      const existing = (await ctx.q<{ id: string }>("SELECT id FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = $3 AND superseded_by IS NULL AND status <> 'cancelled' ORDER BY version DESC", [body.pay_group_id, body.earning_period, body.run_type]));
      let current: RunRow | null = null;
      if (body.run_type === "regular" && existing[0]) {
        current = await ctx.tx((q) => loadRun(q, existing[0].id));
        if (current?.status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ lương chính của tháng này đã khoá: không tạo phiên bản mới; dùng điều chỉnh (delta) tham chiếu kỳ gốc", { context: { run_id: current.id } });
        if (current?.status === "calculating") throw new DomainError("CONFLICT", "Phiên bản hiện tại đang được tính; đợi job hoàn tất");
      }
      const population = await resolvePopulation(ctx, { entityId: e.id, payGroupId: body.pay_group_id, from: b.from, last: b.last, runType: body.run_type, period: body.earning_period, schemeIds });
      if (!population.length) throw new DomainError("SOURCE_INCOMPLETE", "Không có người nào thuộc kỳ này theo nhóm lương/quy chế đã chọn");
      const polRow = { id: pol.id as string, revision: Number(pol.revision) };
      return ctx.tx(async (q) => {
        const created = await insertRun(ctx, q, { pay_group_id: body.pay_group_id, period: body.earning_period, run_type: body.run_type, payment_date: body.payment_date, snapshot, policy: polRow, packIds: [chosen.id], packVersions: [`${chosen.id}@${chosen.revision}`], schemeIds, calc_mode: mode, title: body.title ?? null, population, status: body.calculate ? "calculating" : "draft", supersedes: current });
        if (current) await supersedeRun(ctx, q, current, created.id, `Tạo phiên bản v${created.version} của kỳ ${body.earning_period}`);
        await ctx.audit(q, { action: "payroll_run.created", object_type: "payroll_run", object_id: created.id, summary: `Tạo kỳ lương ${body.earning_period} v${created.version} (${population.length} người, snapshot ${snapshot?.kind ?? "không dùng"})`, after: { snapshot_id: snapshot?.id ?? null, policy: `${polRow.id}@${polRow.revision}`, rule_pack: `${chosen.id}@${chosen.revision}`, calc_mode: mode } });
        await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: created.id, aggregate_version: created.version, type: "PayrollRunCreated", payload: { run_id: created.id, version: created.version, period: body.earning_period, supersedes: current?.id ?? null } });
        if (body.calculate) return enqueueCalc(ctx, q, reply, created);
        return { status: 201, body: { data: { id: created.id, version: created.version, status: "draft", population: population.length, supersedes: current?.id ?? null, demo_unverified: !chosen.verified }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/payroll-runs/:id/calculate", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-runs/:id/calculate", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.calculate");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = zCalc.parse(req.body ?? {});
      const run = await readRun(ctx, id);
      await assertCurrent(ctx, run);
      assertVersion(run.version, body.expected_version, "Kỳ lương");
      if (body.expected_input_hash && run.input_hash && body.expected_input_hash !== run.input_hash) throw new DomainError("VERSION_CONFLICT", "Đầu vào kỳ lương đã thay đổi so với bản bạn đang xem", { currentVersion: run.version });
      if (run.status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ lương đã khoá: không tính lại hay sửa trực tiếp; tạo yêu cầu điều chỉnh (delta) tham chiếu kỳ gốc");
      if (run.status === "calculating") throw new DomainError("CONFLICT", "Kỳ lương đang được tính; đợi job hoàn tất");
      if (run.status === "cancelled") throw new DomainError("CONFLICT", "Kỳ lương đã huỷ");
      await preflight(ctx, run);
      if (run.status === "draft" || run.status === "failed") {
        assertTransition("payroll_run", run.status, "calculating");
        return ctx.tx(async (q) => {
          const u = await q.query("UPDATE payroll_runs SET status = 'calculating', failure_reason = NULL, updated_at = $3 WHERE id = $1 AND status = $2 AND superseded_by IS NULL RETURNING id", [run.id, run.status, ctx.nowIso()]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Kỳ lương vừa thay đổi; tải lại", { currentVersion: run.version });
          await ctx.audit(q, { action: "payroll_run.calculate_requested", object_type: "payroll_run", object_id: run.id, summary: `Yêu cầu tính kỳ v${run.version}` });
          return enqueueCalc(ctx, q, reply, run);
        });
      }
      // Tính lại kỳ đã tính/đã kiểm tra/đã duyệt: tạo phiên bản mới, approval cũ mất hiệu lực (T066)
      const b = monthBounds(run.period);
      const population = await resolvePopulation(ctx, { entityId: e.id, payGroupId: run.pay_group_id, from: b.from, last: b.last, runType: run.run_type === "off_cycle" ? "off_cycle" : "regular", period: run.period, schemeIds: run.input_manifest?.variable_scheme_ids ?? [] });
      const snapshot = run.time_snapshot_id ? await ctx.tx((q) => loadSnapshot(q, run.time_snapshot_id!)) : null;
      const [polId, polRev] = String(run.input_manifest?.policy ?? `${run.policy_id}@1`).split("@");
      return ctx.tx(async (q) => {
        const created = await insertRun(ctx, q, { pay_group_id: run.pay_group_id, period: run.period, run_type: run.run_type === "off_cycle" ? "off_cycle" : "regular", payment_date: run.payment_date, snapshot: snapshot ? { id: snapshot.id, kind: snapshot.kind, lock_hash: snapshot.lock_hash, time_period_id: snapshot.time_period_id } : null, policy: { id: polId, revision: Number(polRev) }, packIds: run.rule_pack_ids, packVersions: run.input_manifest?.rule_packs ?? run.rule_pack_ids, schemeIds: run.input_manifest?.variable_scheme_ids ?? [], calc_mode: run.calc_mode, title: null, population, status: "calculating", supersedes: run });
        await supersedeRun(ctx, q, run, created.id, `Tính lại tạo phiên bản v${created.version}`);
        await ctx.audit(q, { action: "payroll_run.recalculate_requested", object_type: "payroll_run", object_id: created.id, summary: `Tính lại kỳ ${run.period}: v${run.version} → v${created.version}` });
        return enqueueCalc(ctx, q, reply, created);
      });
    }, { required: true })
  );

  app.post("/api/v1/payroll-runs/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-runs/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.calculate");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = zSubmit.parse(req.body ?? {});
      const run = await readRun(ctx, id);
      await assertCurrent(ctx, run);
      assertVersion(run.version, body.expected_version, "Kỳ lương");
      if (run.status !== "calculated") throw new DomainError("CONFLICT", `Chỉ gửi kiểm tra kỳ ở trạng thái Đã tính (hiện: ${STATUS_LABEL_RUN[run.status] ?? run.status})`);
      if (body.expected_run_hash !== run.run_hash) throw new DomainError("APPROVAL_STALE", "Bảng lương đã thay đổi so với phiên bản bạn xem; tải lại trước khi gửi");
      const pending = await ctx.q("SELECT id FROM approval_requests WHERE kind = 'payroll_check' AND subject_id = $1 AND state = 'pending'", [run.id]);
      if (pending.length) throw new DomainError("CONFLICT", "Kỳ này đã được gửi kiểm tra và đang chờ người kiểm tra", { context: { approval_id: pending[0].id } });
      const open = await ctx.tx((q) => openBlockingIssues(q, run.id));
      return ctx.tx(async (q) => {
        const approvalId = await createApproval(ctx, q, {
          kind: "payroll_check",
          subject_type: "payroll_run",
          subject_id: run.id,
          subject_version: run.version,
          subject_hash: run.run_hash!,
          beneficiary_hash: run.beneficiary_hash,
          totals_hash: run.totals ? totalsHash(run.totals as never) : null,
          title: `Kiểm tra bảng lương ${periodText(run.period)} (v${run.version})`,
          summary: body.note ?? (open.length ? `Còn ${open.reduce((a, o) => a + o.n, 0)} vấn đề cần xử lý` : "Không còn vấn đề mở"),
          assignee_role: "checker",
          stage: "check",
          due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString()
        });
        await ctx.audit(q, { action: "payroll_run.submitted", object_type: "payroll_run", object_id: run.id, summary: `Gửi kiểm tra kỳ ${run.period} v${run.version}`, reason: body.note ?? null });
        await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: run.id, aggregate_version: run.version, type: "PayrollSubmittedForCheck", payload: { run_id: run.id, version: run.version, run_hash: run.run_hash, approval_id: approvalId } });
        return { status: 201, body: { data: { approval_id: approvalId, run_id: run.id, version: run.version, open_issues: open }, meta: ctx.meta({ warnings: open.length ? ["Còn vấn đề mở: người kiểm tra sẽ không duyệt được tới khi xử lý xong"] : [] }) } };
      });
    }, { required: true })
  );

  /** Người kiểm tra quyết định (cùng logic với Hộp phê duyệt S10: decideApproval + handler payroll_check). */
  app.post("/api/v1/payroll-runs/:id/check", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-runs/:id/check", async () => {
      const ctx = req.ctx;
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = zCheck.parse(req.body ?? {});
      const run = await readRun(ctx, id);
      const apr = (await ctx.q<ApprovalRow & { state: string }>("SELECT id, state, requested_by, subject_hash FROM approval_requests WHERE kind = 'payroll_check' AND subject_id = $1 ORDER BY created_at DESC LIMIT 1", [run.id]))[0];
      // Tách biệt nhiệm vụ kiểm tra trước quyền: người lập/gửi không tự kiểm tra (T063)
      if (run.maker_id === ctx.user.id || apr?.requested_by === ctx.user.id) {
        await ctx.tx((q) => ctx.audit(q, { action: "approval.denied", object_type: "payroll_run", object_id: run.id, summary: "Người lập tự kiểm tra bảng lương của mình", outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", "Người lập không được tự kiểm tra bảng lương của mình");
      }
      ctx.require("payroll.check");
      if (run.superseded_by) {
        const latest = await latestVersionOf(ctx, run);
        throw new DomainError("APPROVAL_STALE", `Phiên bản v${run.version} đã bị thay thế bởi v${latest?.version ?? "?"}; cần gửi kiểm tra phiên bản mới`, { currentVersion: latest?.version, context: { current_run_id: latest?.id ?? null } });
      }
      if (!apr || apr.state !== "pending") {
        if (apr?.state === "invalidated" || apr?.state === "expired") throw new DomainError("APPROVAL_STALE", "Yêu cầu kiểm tra đã mất hiệu lực; cần gửi lại phiên bản hiện tại");
        throw new DomainError("CONFLICT", apr ? `Yêu cầu kiểm tra đã ở trạng thái ${apr.state}` : "Kỳ lương chưa được gửi kiểm tra");
      }
      if (body.expected_run_hash !== run.run_hash || body.expected_run_hash !== apr.subject_hash) throw new DomainError("APPROVAL_STALE", "Phiên bản bạn xem khác phiên bản đang chờ kiểm tra");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_run_hash }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** So sánh lần chạy: theo thành phần (tổng hợp) + theo người (cần quyền xem lương). */
  app.get("/api/v1/payroll-runs/:id/compare", async (req, reply) => {
    const ctx = req.ctx;
    requirePayrollView(ctx);
    const { id } = req.params as { id: string };
    const { with: withId } = z.object({ with: zId.optional() }).parse(req.query ?? {});
    const run = await readRun(ctx, id);
    let baseId = withId ?? run.supersedes_id ?? null;
    if (!baseId) {
      const prev = (await ctx.q<{ id: string }>("SELECT id FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = 'regular' AND status = 'locked' ORDER BY version DESC LIMIT 1", [run.pay_group_id, prevPeriod(run.period)]))[0];
      baseId = prev?.id ?? null;
    }
    if (!baseId) return sendOk(reply, { base: null, target: { id: run.id, title: run.title, version: run.version }, components: [], totals: [], employees: [] }, ctx.meta({ missing_reasons: { base: "Chưa có lần chạy hoặc kỳ trước để so sánh" } }));
    const base = await readRun(ctx, baseId);
    const [bc, tc] = await ctx.tx(async (q) => [await componentTotals(q, base.id), await componentTotals(q, run.id)]);
    const codes = [...new Set([...bc.keys(), ...tc.keys()])].sort();
    const components = codes.map((code) => {
      const a = bc.get(code);
      const t = tc.get(code);
      return { code, label: t?.label ?? a?.label ?? code, category: t?.category ?? a?.category ?? "", base_amount: a?.amount ?? null, target_amount: t?.amount ?? null, delta: dstr(D(t?.amount ?? "0").minus(a?.amount ?? "0")), base_count: a?.count ?? 0, target_count: t?.count ?? 0 };
    });
    const tk = ["gross", "net", "insurance_employee", "pit", "employer_cost", "payable"] as const;
    const totals = tk.map((k) => ({ key: k, base: (base.totals as Record<string, any> | null)?.[k] ?? null, target: (run.totals as Record<string, any> | null)?.[k] ?? null, delta: base.totals && run.totals ? dstr(D((run.totals as Record<string, any>)[k] ?? "0").minus((base.totals as Record<string, any>)[k] ?? "0")) : null }));
    let employees: unknown[] = [];
    const redacted: string[] = [];
    if (canSeeAmounts(ctx)) {
      const params: unknown[] = [base.id, run.id];
      const filter = await ctx.empFilter("c.employment_id", params);
      const rows = await ctx.q<{ run_id: string; employment_id: string; employee_code: string; net: string; gross: string }>(`SELECT c.run_id, c.employment_id, c.employee_code, c.totals->>'net' AS net, c.totals->>'gross' AS gross FROM payroll_calculations c WHERE c.run_id IN ($1, $2)${filter}`, params);
      const by = new Map<string, { code: string; base?: string; target?: string; bg?: string; tg?: string }>();
      for (const r of rows) {
        const x = by.get(r.employment_id) ?? { code: r.employee_code };
        if (r.run_id === base.id) { x.base = r.net; x.bg = r.gross; } else { x.target = r.net; x.tg = r.gross; }
        by.set(r.employment_id, x);
      }
      employees = [...by.entries()].map(([eid, x]) => ({ employment_id: eid, employee_code: x.code, base_net: x.base ?? null, target_net: x.target ?? null, base_gross: x.bg ?? null, target_gross: x.tg ?? null, delta_net: dstr(D(x.target ?? "0").minus(x.base ?? "0")) })).filter((x) => x.delta_net !== "0").sort((a, b) => D(b.delta_net).abs().cmp(D(a.delta_net).abs())).slice(0, 30);
    } else redacted.push("employees");
    return sendOk(reply, { base: { id: base.id, title: base.title, version: base.version, period: base.period }, target: { id: run.id, title: run.title, version: run.version, period: run.period }, components, totals, employees }, ctx.meta({ as_of: run.calculated_at, redacted_fields: redacted }));
  });
}

export { periodText };
