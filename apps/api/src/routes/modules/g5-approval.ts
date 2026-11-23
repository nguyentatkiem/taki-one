/**
 * S28 Phê duyệt và khoá bảng lương.
 * - Duyệt cuối gọi decideApproval (approval kind payroll_approve do G4 tạo khi kế toán kiểm tra xong):
 *   người lập/người kiểm tra không là người duyệt cuối (T063), một quyết định cho mỗi yêu cầu (T064),
 *   hash/người nhận/tổng đổi → APPROVAL_STALE (T066, T067), hết hạn → APPROVAL_STALE (T068); bắt buộc xác thực lại.
 * - Khoá: chỉ khi approved + approval còn hợp lệ (checkBoundApproval với run_hash, beneficiary hash hiện hành, tổng, hạn);
 *   tạo payment_obligations cho payable > 0; outbox PayrollLocked. Khoá KHÔNG phải đã chi.
 * - Kỳ đã khoá: mọi thao tác sửa/duyệt lại bị chặn PERIOD_LOCKED, gợi ý tạo điều chỉnh (T069).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, assertTransition, dstr, segregationViolation, vndString } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { decideApproval, invalidateApprovals, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import {
  type ApprovalWithDecision, type RunRow, beneficiaryChangeOf, beneficiaryStale, checkRunApproval, currentBeneficiaryHash, latestApproval, listRuns, loadApprovalsFor, loadBeneficiaries,
  loadRun, nameOf, runBlockers, runTotalsHash, userNames, viaCtx, viaTx
} from "./g5-lib";

const zApprove = z.strictObject({
  expected_run_hash: z.string().min(8).max(200),
  expected_beneficiary_hash: z.string().min(8).max(200),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(1000).optional()
});

const zLock = z.strictObject({
  expected_run_hash: z.string().min(8).max(200),
  reason: z.string().trim().max(1000).optional()
});

function lockedError(run: RunRow): DomainError {
  return new DomainError("PERIOD_LOCKED", `Bảng lương "${run.title}" đã khoá; không sửa hoặc duyệt lại trực tiếp. Tạo điều chỉnh (adjustment) tham chiếu kỳ gốc và xử lý ở kỳ sau.`, { context: { run_id: run.id, suggestion: "payroll_adjustment", original_run_id: run.id } });
}

/** Handler phê duyệt cuối (cũng được S10 Hộp phê duyệt gọi qua POST /approvals/:id/decisions). */
registerApprovalHandler("payroll_approve", {
  permission: "payroll.approve",
  async currentHash(_ctx, q, a) {
    const r = (await q.query<{ run_hash: string | null }>("SELECT run_hash FROM payroll_runs WHERE id = $1", [a.subject_id])).rows[0];
    return r?.run_hash ?? null;
  },
  async validate(ctx, q, a, d) {
    ctx.requireStepUp();
    const e = ctx.requireEntity();
    const run = await loadRun(viaTx(q), e.id, a.subject_id);
    if (!run) throw new DomainError("NOT_FOUND");
    if (run.status === "locked") throw lockedError(run);
    if (run.status !== "checked") throw new DomainError("CONFLICT", `Bảng lương đang ở trạng thái "${run.status}"; chỉ duyệt cuối khi đã qua bước kiểm tra`, { context: { status: run.status } });
    const seg = segregationViolation({ maker: run.maker_id, checker: run.checker_id }, "approve", ctx.user.id);
    if (seg) throw new DomainError("SEGREGATION_VIOLATION", seg);
    if (d.decision === "approved") {
      const blockers = await runBlockers(viaTx(q), run);
      if (blockers.length) throw new DomainError("BLOCKERS_OPEN", `Còn ${blockers.length} điều kiện chặn: ${blockers.map((b) => b.code).join(", ")}`, { context: { blockers } });
      const bens = await loadBeneficiaries(viaTx(q), run.population);
      if ((a.beneficiary_hash && run.beneficiary_hash && a.beneficiary_hash !== run.beneficiary_hash) || beneficiaryStale(bens, run, ctx.today())) throw new DomainError("APPROVAL_STALE", "Tài khoản nhận đã thay đổi sau khi tính/kiểm tra; cần tính lại và gửi duyệt lại", { context: { reason: "stale_beneficiary" } });
      if (a.totals_hash && runTotalsHash(run) !== a.totals_hash) throw new DomainError("APPROVAL_STALE", "Tổng tiền đã thay đổi sau khi gửi duyệt", { context: { reason: "stale_totals" } });
    }
  },
  async apply(ctx, q, a, d) {
    const run = (await q.query<{ status: string; run_hash: string }>("SELECT status, run_hash FROM payroll_runs WHERE id = $1", [a.subject_id])).rows[0];
    if (d.decision === "approved") {
      assertTransition("payroll_run", run.status, "approved");
      await q.query("UPDATE payroll_runs SET status = 'approved', approver_id = $2, approved_at = $3, updated_at = $3 WHERE id = $1", [a.subject_id, ctx.user.id, ctx.nowIso()]);
      await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: a.subject_id, type: "PayrollApproved", payload: { run_id: a.subject_id, run_hash: run.run_hash, approval_id: a.id } });
      return { run_status: "approved" };
    }
    assertTransition("payroll_run", run.status, "calculated");
    await q.query("UPDATE payroll_runs SET status = 'calculated', updated_at = $2 WHERE id = $1", [a.subject_id, ctx.nowIso()]);
    await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: a.subject_id, type: "PayrollApprovalRejected", payload: { run_id: a.subject_id, approval_id: a.id } });
    return { run_status: "calculated" };
  }
});

function withheldOf(t: Record<string, unknown> | null): string | null {
  if (!t) return null;
  return dstr(D(String(t.insurance_employee ?? "0")).plus(D(String(t.pit ?? "0"))).plus(D(String(t.deductions ?? "0"))));
}

function totalsView(t: Record<string, unknown> | null) {
  if (!t) return null;
  return { population: Number(t.population ?? 0), gross: money(t.gross), withheld: withheldOf(t), net: money(t.net), payable: money(t.payable), employer_cost: money(t.employer_cost), insurance_employee: money(t.insurance_employee), pit: money(t.pit), blockers: Number(t.blockers ?? 0), warnings: Number(t.warnings ?? 0) };
}

function approvalView(a: ApprovalWithDecision, run: RunRow, now: string, benStale: boolean, names: Map<string, string>) {
  const check = a.kind === "payroll_approve" && a.state === "approved" ? checkRunApproval(a, run, now, benStale) : null;
  return {
    id: a.id,
    kind: a.kind,
    stage: a.stage,
    title: a.title,
    summary: a.summary,
    state: a.state,
    subject_hash: a.subject_hash,
    beneficiary_hash: a.beneficiary_hash,
    matches_current_hash: a.subject_hash === run.run_hash,
    matches_current_beneficiary: a.beneficiary_hash ? a.beneficiary_hash === run.beneficiary_hash && !benStale : null,
    requested_by: nameOf(names, a.requested_by),
    assignee_role: a.assignee_role,
    decided_by: nameOf(names, a.decided_by),
    decision: a.decision,
    decided_at: a.decided_at,
    decision_reason: a.decision_reason,
    due_at: a.due_at,
    expires_at: a.expires_at,
    expired: Boolean(a.expires_at && a.expires_at <= now),
    still_valid: check ? check.valid : null,
    invalid_reason: check && !check.valid ? check.message : null,
    created_at: a.created_at
  };
}

export async function registerApprovalRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Màn S28: danh sách kỳ để chọn + chi tiết kỳ (tổng, hash, chuỗi duyệt, blocker, người nhận đổi, lịch sử phiên bản). */
  app.get("/api/v1/payroll-approval", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.read");
    const e = ctx.requireEntity();
    const { run_id } = z.object({ run_id: z.string().max(120).optional() }).parse(req.query ?? {});
    const Q = viaCtx(ctx);
    const runs = await listRuns(Q, e.id);
    const pick = run_id ? runs.find((r) => r.id === run_id) : runs.find((r) => r.status === "checked") ?? runs.find((r) => r.status === "approved") ?? runs.find((r) => r.status === "calculated") ?? runs[0];
    if (run_id && !pick) throw new DomainError("NOT_FOUND");
    const selector = runs.map((r) => ({ id: r.id, title: r.title, period: r.period, run_type: r.run_type, version: r.version, status: r.status }));
    if (!pick) return sendOk(reply, { runs: selector, run: null }, ctx.meta({ as_of: ctx.nowIso(), missing_reasons: { run: "Chưa có kỳ lương nào trong pháp nhân" } }));
    const run = pick;
    const now = ctx.nowIso();
    const today = ctx.today();
    const versions = runs.filter((r) => r.pay_group_id === run.pay_group_id && r.period === run.period && r.run_type === run.run_type).sort((a, b) => b.version - a.version);
    const approvals = await loadApprovalsFor(Q, "payroll_run", versions.map((v) => v.id));
    const mine = approvals.filter((a) => a.subject_id === run.id);
    const bens = await loadBeneficiaries(Q, run.population);
    const benNow = currentBeneficiaryHash(bens, run.population, today);
    const benStale = beneficiaryStale(bens, run, today);
    const names = await userNames(ctx, [run.maker_id, run.checker_id, run.approver_id, ...approvals.flatMap((a) => [a.requested_by, a.decided_by])]);
    const blockers = await runBlockers(Q, run);
    const check = latestApproval(mine, "payroll_check");
    const pendingFinal = latestApproval(mine, "payroll_approve", ["pending"]);
    const approvedFinal = latestApproval(mine, "payroll_approve", ["approved"]);
    const lastFinal = latestApproval(mine, "payroll_approve");

    // điều kiện chặn duyệt cuối
    const approveBlockers: { code: string; message: string }[] = blockers.map((b) => ({ code: b.code, message: b.message }));
    if (run.status === "locked") approveBlockers.push({ code: "PERIOD_LOCKED", message: "Kỳ đã khoá; thay đổi đi qua điều chỉnh" });
    else if (run.status === "approved") approveBlockers.push({ code: "ALREADY_APPROVED", message: "Phiên bản này đã được duyệt cuối; bước tiếp theo là khoá bảng" });
    else if (run.status !== "checked") approveBlockers.push({ code: "NOT_CHECKED", message: "Bảng lương chưa qua bước kế toán kiểm tra" });
    if (run.status === "checked" && !pendingFinal) approveBlockers.push({ code: lastFinal && ["invalidated", "expired"].includes(lastFinal.state) ? "APPROVAL_STALE" : "NO_APPROVAL_REQUEST", message: lastFinal && ["invalidated", "expired"].includes(lastFinal.state) ? "Yêu cầu duyệt trước đã mất hiệu lực; cần tạo yêu cầu mới" : "Chưa có yêu cầu duyệt cuối" });
    if (pendingFinal) {
      if (pendingFinal.subject_hash !== run.run_hash) approveBlockers.push({ code: "APPROVAL_STALE", message: "Yêu cầu duyệt gắn phiên bản cũ (hash khác)" });
      if (pendingFinal.expires_at && pendingFinal.expires_at <= now) approveBlockers.push({ code: "APPROVAL_STALE", message: "Yêu cầu duyệt đã hết hạn" });
    }
    if (benStale && run.status !== "locked") approveBlockers.push({ code: "BENEFICIARY_CHANGED", message: "Tài khoản nhận đã thay đổi sau khi tính; cần tính lại và duyệt lại" });

    const lockBlockers: { code: string; message: string }[] = [];
    if (run.status === "locked") lockBlockers.push({ code: "PERIOD_LOCKED", message: "Kỳ đã khoá" });
    else if (run.status !== "approved") lockBlockers.push({ code: "NOT_APPROVED", message: "Chỉ khoá khi đã có phê duyệt cuối hợp lệ" });
    else {
      const c = checkRunApproval(approvedFinal, run, now, benStale);
      if (!c.valid) lockBlockers.push({ code: "APPROVAL_STALE", message: c.message });
      for (const b of blockers) lockBlockers.push({ code: b.code, message: b.message });
    }

    const seg = segregationViolation({ maker: run.maker_id, checker: run.checker_id }, "approve", ctx.user.id);
    const canApprove = !ctx.has("payroll.approve") ? "Bạn không có quyền duyệt cuối bảng lương" : seg ? seg : pendingFinal?.requested_by === ctx.user.id ? "Người gửi yêu cầu không được tự duyệt" : approveBlockers.length ? "Còn điều kiện chặn; không thể duyệt" : null;
    const canLock = !ctx.has("payroll.lock") ? "Bạn không có quyền khoá bảng lương" : lockBlockers.length ? lockBlockers[0].message : null;

    // người nhận đổi sau khi tính
    const since = run.calculated_at;
    const changes = run.population.map((id) => beneficiaryChangeOf(bens, id, null, since, today)).filter(Boolean) as NonNullable<ReturnType<typeof beneficiaryChangeOf>>[];
    const emps = changes.length ? await ctx.q<{ id: string; employee_code: string; full_name: string }>("SELECT em.id, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1)", [changes.map((c) => c.employment_id)]) : [];

    // so với phiên bản đã duyệt gần nhất
    const prevApproved = versions.find((v) => v.version < run.version && (v.approved_at || v.status === "locked"));
    const tv = totalsView(run.totals);
    const pv = prevApproved ? totalsView(prevApproved.totals) : null;
    const diff = tv && pv ? (["gross", "withheld", "net"] as const).map((k) => ({ key: k, previous: pv[k], current: tv[k], delta: tv[k] !== null && pv[k] !== null ? dstr(D(tv[k]!).minus(D(pv[k]!))) : null })) : null;

    const issues = await ctx.q("SELECT i.id, i.code, i.message, i.severity, i.status, i.resolution, i.employment_id, em.employee_code FROM payroll_issues i LEFT JOIN employments em ON em.id = i.employment_id WHERE i.run_id = $1 ORDER BY CASE i.severity WHEN 'blocker' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, i.code LIMIT 12", [run.id]);
    const obligations = await ctx.q<{ n: string; total: string | null }>("SELECT count(*)::text AS n, sum(amount)::text AS total FROM payment_obligations WHERE run_id = $1", [run.id]);
    const slips = await ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM payslips WHERE run_id = $1 AND status <> 'superseded'", [run.id]);

    const stepState = (a: ApprovalWithDecision | null) => (!a ? "not_started" : a.state === "approved" ? "approved" : a.state);
    const steps = [
      { key: "maker", label: "C&B lập và tính", state: run.calculated_at ? "done" : "pending", actor: nameOf(names, run.maker_id), at: run.calculated_at },
      { key: "check", label: "Kế toán kiểm tra", state: run.checked_at && check?.state === "approved" && check.subject_hash === run.run_hash ? "approved" : check && check.subject_hash !== run.run_hash && check.state === "approved" ? "stale" : stepState(check), actor: nameOf(names, check?.decided_by ?? run.checker_id), at: check?.decided_at ?? run.checked_at, due_at: check?.due_at ?? null },
      { key: "approve", label: "Người duyệt cuối", state: approvedFinal && approvedFinal.subject_hash === run.run_hash ? "approved" : stepState(lastFinal), actor: nameOf(names, approvedFinal?.decided_by ?? run.approver_id), at: approvedFinal?.decided_at ?? run.approved_at, due_at: pendingFinal?.due_at ?? pendingFinal?.expires_at ?? null },
      { key: "lock", label: "Khoá bảng (snapshot)", state: run.status === "locked" ? "done" : "pending", actor: null, at: run.locked_at }
    ];

    const data = {
      runs: selector,
      run: {
        id: run.id, title: run.title, period: run.period, run_type: run.run_type, version: run.version, status: run.status,
        payment_date: run.payment_date, run_hash: run.run_hash, beneficiary_hash: run.beneficiary_hash, beneficiary_hash_current: benNow, beneficiary_stale: benStale, input_hash: run.input_hash,
        policy: run.policy_id, rule_packs: run.rule_pack_ids, time_snapshot_id: run.time_snapshot_id, time_snapshot_locked: run.time_snapshot_locked, calc_mode: run.calc_mode, engine_version: run.engine_version,
        totals: tv, totals_hash: runTotalsHash(run),
        maker: nameOf(names, run.maker_id), checker: nameOf(names, run.checker_id), approver: nameOf(names, run.approver_id),
        calculated_at: run.calculated_at, checked_at: run.checked_at, approved_at: run.approved_at, locked_at: run.locked_at, updated_at: run.updated_at
      },
      steps,
      approvals: mine.map((a) => approvalView(a, run, now, benStale, names)),
      pending_approval: pendingFinal ? { id: pendingFinal.id, subject_hash: pendingFinal.subject_hash, beneficiary_hash: pendingFinal.beneficiary_hash, expires_at: pendingFinal.expires_at, due_at: pendingFinal.due_at } : null,
      blockers,
      approve_blockers: approveBlockers,
      lock_blockers: lockBlockers,
      can: { approve: canApprove === null, approve_reason: canApprove, lock: canLock === null, lock_reason: canLock },
      beneficiary_changes: changes.map((c) => ({ ...c, employee_code: emps.find((x) => x.id === c.employment_id)?.employee_code ?? null, full_name: emps.find((x) => x.id === c.employment_id)?.full_name ?? null })),
      versions: versions.map((v) => ({ id: v.id, version: v.version, status: v.status, run_hash: v.run_hash, totals: totalsView(v.totals), calculated_at: v.calculated_at, approved_at: v.approved_at, locked_at: v.locked_at, approvals: approvals.filter((a) => a.subject_id === v.id).map((a) => ({ kind: a.kind, state: a.state, decided_by: nameOf(names, a.decided_by), decided_at: a.decided_at })) })),
      diff_vs_previous: diff ? { previous_version: prevApproved!.version, rows: diff } : null,
      issues: issues.map((i) => ({ id: i.id, code: i.code, message: i.message, severity: i.severity, status: i.status, resolution: i.resolution, employee_code: i.employee_code })),
      downstream: { obligations: Number(obligations[0]?.n ?? 0), obligations_total: money(obligations[0]?.total ?? null), payslips: Number(slips[0]?.n ?? 0), paid: false }
    };
    return sendOk(reply, data, ctx.meta({ as_of: run.updated_at, definition_version: `${run.policy_id} · ${run.rule_pack_ids.join(", ")}`, completeness: blockers.length ? "partial" : "complete", warnings: run.calc_mode === "demo" ? ["Kết quả tính ở chế độ minh hoạ; rule pack thuế/BH chưa được chuyên viên xác minh"] : [] }));
  });

  /** Duyệt cuối một phiên bản bảng lương (bắt buộc step-up; gọi decideApproval). */
  app.post("/api/v1/payroll-runs/:id/approve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.approve");
    const e = ctx.requireEntity();
    ctx.requireStepUp();
    return withIdempotency(req, reply, "POST /payroll-runs/:id/approve", async () => {
      const { id } = req.params as { id: string };
      const body = zApprove.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const run = await loadRun(Q, e.id, id);
      if (!run) throw new DomainError("NOT_FOUND");
      if (run.status === "locked") throw lockedError(run);
      if (body.expected_run_hash !== run.run_hash) throw new DomainError("APPROVAL_STALE", "Bảng lương đã có phiên bản mới (hash khác phiên bản bạn xem); mở lại để duyệt đúng phiên bản", { context: { reason: "stale_hash" } });
      const bens = await loadBeneficiaries(Q, run.population);
      if (body.expected_beneficiary_hash !== run.beneficiary_hash || beneficiaryStale(bens, run, ctx.today())) throw new DomainError("APPROVAL_STALE", "Tài khoản nhận đã thay đổi sau khi tính; cần tính lại và duyệt lại", { context: { reason: "stale_beneficiary" } });
      const all = await loadApprovalsFor(Q, "payroll_run", [run.id]);
      const pending = latestApproval(all, "payroll_approve", ["pending"]);
      if (!pending) {
        const last = latestApproval(all, "payroll_approve");
        if (last && ["invalidated", "expired"].includes(last.state)) throw new DomainError("APPROVAL_STALE", "Yêu cầu duyệt trước đã mất hiệu lực; cần kiểm tra và gửi duyệt lại");
        throw new DomainError("CONFLICT", "Chưa có yêu cầu duyệt cuối cho phiên bản này (bảng lương chưa qua bước kiểm tra)");
      }
      await ctx.visibleEmploymentIds();
      const res = await ctx.tx((q) => decideApproval(ctx, q, pending.id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_run_hash }));
      const after = await loadRun(Q, e.id, id);
      return { status: 200, body: { data: { run: { id, status: after?.status, approved_at: after?.approved_at, run_hash: after?.run_hash }, approval: { id: res.approval.id, state: res.approval.state }, decision: body.decision, paid: false }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true });
  });

  /** Khoá bảng lương đã duyệt: tạo nghĩa vụ chi trả (chưa chi). */
  app.post("/api/v1/payroll-runs/:id/lock", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.lock");
    const e = ctx.requireEntity();
    ctx.requireStepUp();
    return withIdempotency(req, reply, "POST /payroll-runs/:id/lock", async () => {
      const { id } = req.params as { id: string };
      const body = zLock.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const run = await loadRun(Q, e.id, id);
      if (!run) throw new DomainError("NOT_FOUND");
      if (run.status === "locked") throw lockedError(run);
      if (run.status !== "approved") throw new DomainError("CONFLICT", "Chỉ khoá bảng lương đã được duyệt cuối", { context: { status: run.status } });
      if (body.expected_run_hash !== run.run_hash) throw new DomainError("APPROVAL_STALE", "Bảng lương đã đổi sau khi bạn mở (hash khác)", { context: { reason: "stale_hash" } });
      const all = await loadApprovalsFor(Q, "payroll_run", [run.id]);
      const approved = latestApproval(all, "payroll_approve", ["approved"]);
      const bens = await loadBeneficiaries(Q, run.population);
      const check = checkRunApproval(approved, run, ctx.nowIso(), beneficiaryStale(bens, run, ctx.today()));
      if (!check.valid) {
        // Phát hiện stale: vô hiệu approval ngay và đưa bảng lương về "đã tính" để kiểm tra/duyệt lại (ghi nhận trước khi báo lỗi).
        if (approved && check.reason !== "missing") {
          await ctx.tx(async (q) => {
            if (check.reason === "expired") await q.query("UPDATE approval_requests SET state = 'expired', updated_at = $2, version = version + 1 WHERE id = $1 AND state = 'approved'", [approved.id, ctx.nowIso()]);
            else await invalidateApprovals(ctx, q, "payroll_run", run.id, check.message);
            assertTransition("payroll_run", run.status, "calculated");
            await q.query("UPDATE payroll_runs SET status = 'calculated', updated_at = $2 WHERE id = $1 AND status = 'approved'", [run.id, ctx.nowIso()]);
            await ctx.audit(q, { action: "payroll.lock_blocked", object_type: "payroll_run", object_id: run.id, summary: `Không khoá được: ${check.message}; approval mất hiệu lực, cần duyệt lại`, outcome: "denied" });
          });
        }
        throw new DomainError("APPROVAL_STALE", `${check.message}. Không khoá bằng phê duyệt không còn hiệu lực; cần kiểm tra và duyệt lại.`, { context: { reason: check.reason } });
      }
      const blockers = await runBlockers(Q, run);
      if (blockers.length) throw new DomainError("BLOCKERS_OPEN", `Còn ${blockers.length} điều kiện chặn`, { context: { blockers } });
      const calcs = await ctx.q<{ id: string; employment_id: string; employee_code: string; totals: Record<string, string | null>; input_manifest: Record<string, unknown> }>("SELECT id, employment_id, employee_code, totals, input_manifest FROM payroll_calculations WHERE run_id = $1 ORDER BY employee_code", [run.id]);
      const payable = calcs.filter((c) => c.totals?.payable && D(c.totals.payable).gt(0));
      for (const c of payable) {
        try {
          vndString(c.totals.payable!);
        } catch {
          throw new DomainError("VALIDATION_FAILED", `Khoản chi của ${c.employee_code} không phải số nguyên VND; kiểm tra quy tắc làm tròn`);
        }
      }
      const earningIds = calcs.flatMap((c) => ((c.input_manifest?.earning_ids as string[] | undefined) ?? []));
      const result = await ctx.tx(async (q: Queryable) => {
        assertTransition("payroll_run", "approved", "locked");
        const now = ctx.nowIso();
        const up = await q.query("UPDATE payroll_runs SET status = 'locked', locked_at = $3, updated_at = $3 WHERE id = $1 AND status = 'approved' AND run_hash = $2 RETURNING id", [run.id, run.run_hash, now]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Bảng lương vừa thay đổi bởi thao tác khác");
        let created = 0;
        let total = D(0);
        for (const c of payable) {
          const r = await q.query("INSERT INTO payment_obligations (id, tenant_id, run_id, calculation_id, employment_id, amount, currency, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,'VND','open',$7) ON CONFLICT DO NOTHING RETURNING id", [`ob_${run.id}_${c.employee_code.toLowerCase()}`, ctx.tenant.id, run.id, c.id, c.employment_id, vndString(c.totals.payable!), now]);
          if (r.rows.length) {
            created++;
            total = total.plus(D(c.totals.payable!));
          }
        }
        if (earningIds.length) await q.query("UPDATE earning_events SET payroll_run_id = $1, version = version + 1 WHERE id = ANY($2) AND state = 'approved' AND payroll_run_id IS NULL", [run.id, earningIds]);
        await ctx.audit(q, { action: "payroll.locked", object_type: "payroll_run", object_id: run.id, summary: `Khoá ${run.title} (v${run.version}); tạo ${created} nghĩa vụ chi trả, chưa chi`, reason: body.reason ?? null });
        await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: run.id, aggregate_version: run.version, type: "PayrollLocked", payload: { run_id: run.id, run_hash: run.run_hash, obligation_count: created } });
        return { created, total: dstr(total), locked_at: now };
      });
      return { status: 200, body: { data: { run: { id: run.id, status: "locked", locked_at: result.locked_at, run_hash: run.run_hash }, obligations: { count: result.created, total: result.total }, paid: false, notice: "Bảng lương đã khoá. Khoá không phải đã chi: tạo lô chi trả, xuất tệp và đối soát ở màn Chi trả." }, meta: ctx.meta({ as_of: result.locked_at }) } };
    }, { required: true });
  });
}

export type { ApprovalRow, Ctx };
