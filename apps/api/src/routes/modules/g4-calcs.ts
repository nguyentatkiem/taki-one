/**
 * G4 · S24 Phiếu tính lương và giải thích công thức: dòng tính (nguồn, công thức, input, raw vs làm tròn, đoạn hiệu lực),
 * trace + replay (chạy lại engine với input manifest đã lưu, so output_hash, T060), so sánh kỳ trước,
 * yêu cầu điều chỉnh (chỉ delta, tham chiếu kỳ gốc đã khoá, không sửa run locked, T069/T070).
 * Quyền xem: C&B/kế toán có quyền xem lương trong phạm vi; nhân viên chỉ xem của mình khi phiếu đã công bố; người khác → 404.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, assertTransition, calculatePayroll, dstr, dsum, newId, proposalHash, type PayrollCalcInput } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { employeeDirectory } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler } from "../../lib/approvals";
import { deductionsOf, prevPeriod, replayCalculation, storedInputOf } from "./g4-calc";
import { canSeeAmounts, notFound, userNames, zDecimal, zId } from "./g4-shared";

interface CalcRow {
  id: string;
  run_id: string;
  employment_id: string;
  employee_code: string;
  input_hash: string;
  output_hash: string;
  engine_version: string;
  input_manifest: Record<string, any>;
  totals: Record<string, any>;
  issues: { severity: string; code: string; message: string }[];
  demo_unverified: boolean;
  created_at: string;
  legal_entity_id: string;
  period: string;
  title: string;
  run_status: string;
  run_version: number;
  run_type: string;
  payment_date: string;
  calc_mode: string;
  pay_group_id: string;
}

/** Ai được mở phép tính này: C&B/kế toán (xem lương + phạm vi) hoặc chính nhân viên khi phiếu đã công bố. Không thì 404 (không lộ tồn tại). */
async function loadCalcForViewer(ctx: Ctx, calcId: string): Promise<{ calc: CalcRow; mode: "payroll" | "self"; payslip: { id: string; status: string; published_at: string | null } | null }> {
  const e = ctx.requireEntity();
  const calc = (await ctx.q<CalcRow>(
    `SELECT c.id, c.run_id, c.employment_id, c.employee_code, c.input_hash, c.output_hash, c.engine_version, c.input_manifest, c.totals, c.issues, c.demo_unverified, c.created_at,
            r.legal_entity_id, r.period, r.title, r.status AS run_status, r.version AS run_version, r.run_type, r.payment_date, r.calc_mode, r.pay_group_id
       FROM payroll_calculations c JOIN payroll_runs r ON r.id = c.run_id WHERE c.id = $1`, [calcId]))[0];
  if (!calc || calc.legal_entity_id !== e.id) notFound();
  const slip = (await ctx.q<{ id: string; status: string; published_at: Date | null }>("SELECT id, status, published_at FROM payslips WHERE calculation_id = $1 AND status IN ('published','viewed') ORDER BY version DESC LIMIT 1", [calc.id]))[0] ?? null;
  const payslip = slip ? { id: slip.id, status: slip.status, published_at: iso(slip.published_at) } : null;
  if (ctx.has("payroll.read") && canSeeAmounts(ctx)) {
    await ctx.assertEmploymentVisible(calc.employment_id);
    return { calc, mode: "payroll", payslip };
  }
  if (ctx.has("self.portal") && ctx.scope.employment_id === calc.employment_id && payslip) return { calc, mode: "self", payslip };
  notFound();
}

const STEP_LABEL: Record<string, string> = { earning: "Thu nhập", reimbursement: "Hoàn ứng (không chịu thuế, không là lương)", insurance_employee: "Bảo hiểm người lao động", insurance_employer: "Doanh nghiệp đóng (chi phí, không trừ lương)", tax: "Thuế TNCN", deduction: "Khấu trừ khác", info: "Thông tin" };

async function describeCalc(ctx: Ctx, calc: CalcRow, mode: "payroll" | "self") {
  type LineRow = { seq: number; code: string; label: string; category: string; amount: string | null; raw: string; formula: string; inputs: Record<string, string>; taxable: boolean; insurable: boolean; source_refs: string[]; segment: { from: string; to: string } | null };
  const lines = (await ctx.q<LineRow>("SELECT seq, code, label, category, amount, raw, formula, inputs, taxable, insurable, source_refs, segment FROM payroll_calc_lines WHERE calculation_id = $1 ORDER BY seq", [calc.id])).map((l): LineRow & { raw_is_rounded: boolean } => ({ ...l, amount: money(l.amount), raw_is_rounded: money(l.amount) === money(l.raw) }));
  const m = calc.input_manifest ?? {};
  const compIds: string[] = m.comp_ids ?? [];
  const comps = compIds.length ? await ctx.q("SELECT id, base_amount, valid_from, valid_to, status, approved_by, approved_at, reason FROM compensation_revisions WHERE id = ANY($1) ORDER BY valid_from", [compIds]) : [];
  const [polId] = String(m.policy ?? "").split("@");
  const [packId] = String(m.rule_pack ?? "").split("@");
  const pol = polId ? (await ctx.q("SELECT id, name, revision, strategy, divisor_days, minutes_per_day, rounding, ot_base, status, approved_by FROM pay_policies WHERE id = $1", [polId]))[0] ?? null : null;
  const pack = packId ? (await ctx.q("SELECT id, name, revision, status, verified, basis, effective_from, effective_to, sources, reviewed_by FROM rule_packs WHERE id = $1", [packId]))[0] ?? null : null;
  const snap = m.snapshot_id ? (await ctx.q("SELECT id, kind, lock_hash, created_at, created_by FROM time_snapshots WHERE id = $1", [m.snapshot_id]))[0] ?? null : null;
  const st = m.statutory ? (await ctx.q("SELECT id, resident, dependants, insurance_mode, pit_mode, valid_from, evidence FROM statutory_profiles WHERE id = $1", [m.statutory]))[0] ?? null : null;
  const earnIds: string[] = m.earning_ids ?? [];
  const earns = earnIds.length ? await ctx.q("SELECT id, code, label, state, source_ref, approved_by, approved_at FROM earning_events WHERE id = ANY($1)", [earnIds]) : [];
  const names = await userNames(ctx, [...comps.map((c) => c.approved_by), pol?.approved_by, pack?.reviewed_by, snap?.created_by, ...earns.map((x) => x.approved_by)]);
  const pitLine = lines.find((l) => l.code === "PIT");
  const t = calc.totals;
  const pit = {
    taxable_gross: t.taxable_gross ?? null,
    insurance_employee: t.insurance_employee ?? null,
    personal_relief: t.personal_relief ?? null,
    dependants: st ? Number(st.dependants) : null,
    taxable_income: t.taxable_income ?? null,
    brackets: pitLine?.inputs?.brackets ? JSON.parse(pitLine.inputs.brackets) : [],
    pit: t.pit ?? null,
    method: pitLine?.label ?? null,
    demo_only: calc.demo_unverified
  };
  const steps = ["earning", "reimbursement", "insurance_employee", "tax", "deduction", "insurance_employer"].map((cat) => {
    const ls = lines.filter((l) => l.category === cat);
    return { category: cat, label: STEP_LABEL[cat], total: ls.length ? dstr(dsum(ls.map((l) => l.amount ?? "0"))) : "0", line_seqs: ls.map((l) => l.seq) };
  }).filter((s) => s.line_seqs.length);
  // Kỳ trước: kỳ chính đã khoá gần nhất của tháng trước cho cùng người
  const prev = (await ctx.q<{ id: string; run_id: string; totals: Record<string, any>; period: string; title: string }>("SELECT c.id, c.run_id, c.totals, r.period, r.title FROM payroll_calculations c JOIN payroll_runs r ON r.id = c.run_id WHERE c.employment_id = $1 AND r.pay_group_id = $2 AND r.period = $3 AND r.run_type = 'regular' AND r.status = 'locked' ORDER BY r.version DESC LIMIT 1", [calc.employment_id, calc.pay_group_id, prevPeriod(calc.period)]))[0] ?? null;
  let previous: unknown = null;
  if (prev) {
    const pl = await ctx.q<{ code: string; label: string; amount: string }>("SELECT code, min(label) AS label, sum(amount)::text AS amount FROM payroll_calc_lines WHERE calculation_id = $1 GROUP BY code", [prev.id]);
    const cur = new Map<string, { label: string; amount: string }>();
    for (const l of lines) {
      const x = cur.get(l.code) ?? { label: l.label, amount: "0" };
      x.amount = dstr(D(x.amount).plus(l.amount ?? "0"));
      cur.set(l.code, x);
    }
    const codes = [...new Set([...pl.map((x) => x.code), ...cur.keys()])].sort();
    previous = {
      calculation_id: prev.id,
      run_id: prev.run_id,
      period: prev.period,
      title: prev.title,
      totals: { gross: prev.totals.gross ?? null, deductions: deductionsOf(prev.totals), net: prev.totals.net ?? null },
      lines: codes.map((code) => {
        const p = pl.find((x) => x.code === code);
        const c = cur.get(code);
        const pa = p ? money(p.amount) : null;
        return { code, label: c?.label ?? p?.label ?? code, previous: pa, current: c?.amount ?? null, delta: dstr(D(c?.amount ?? "0").minus(pa ?? "0")) };
      })
    };
  }
  const issues = await ctx.q("SELECT id, severity, code, message, status, resolution FROM payroll_issues WHERE calculation_id = $1 ORDER BY severity, code", [calc.id]);
  const adjustments = await ctx.q("SELECT id, status, reason, delta_net, delta_lines, created_at, approval_id FROM payroll_adjustments WHERE source_calculation_id = $1 OR (original_run_id = $2 AND employment_id = $3) ORDER BY created_at DESC", [calc.id, calc.run_id, calc.employment_id]);
  const dir = (await employeeDirectory(ctx, { ids: [calc.employment_id], includeEnded: true }))[0] ?? null;
  return {
    calculation: { id: calc.id, run_id: calc.run_id, employment_id: calc.employment_id, employee_code: calc.employee_code, input_hash: calc.input_hash, output_hash: calc.output_hash, engine_version: calc.engine_version, demo_unverified: calc.demo_unverified, created_at: iso(calc.created_at) },
    run: { id: calc.run_id, title: calc.title, period: calc.period, version: Number(calc.run_version), status: calc.run_status, run_type: calc.run_type, payment_date: String(iso(calc.payment_date)).slice(0, 10), calc_mode: calc.calc_mode },
    employee: dir ? { employment_id: dir.employment_id, employee_code: dir.employee_code, full_name: dir.full_name, unit_name: dir.unit_name, position_title: dir.position_title } : { employment_id: calc.employment_id, employee_code: calc.employee_code, full_name: null, unit_name: null, position_title: null },
    totals: { ...t, deductions_total: deductionsOf(t) },
    lines,
    steps,
    pit,
    // Nhân viên chỉ thấy vấn đề của engine trên phiếu của mình; sổ xử lý nội bộ (giao việc, chấp nhận có lý do) chỉ cho C&B/kế toán
    issues: [...(calc.issues ?? []).map((i) => ({ ...i, source: "engine" })), ...(mode === "payroll" ? issues.map((i) => ({ ...i, source: "validation" })) : [])],
    sources: {
      snapshot: snap ? { id: snap.id, kind: snap.kind, lock_hash: snap.lock_hash, created_at: iso(snap.created_at), created_by: names.get(snap.created_by) ?? snap.created_by } : null,
      compensation: comps.map((c) => ({ id: c.id, base_amount: money(c.base_amount), valid_from: String(iso(c.valid_from)).slice(0, 10), valid_to: c.valid_to ? String(iso(c.valid_to)).slice(0, 10) : null, status: c.status, reason: c.reason, approved_by: names.get(c.approved_by) ?? c.approved_by, approved_at: iso(c.approved_at) })),
      policy: pol ? { id: pol.id, name: pol.name, revision: pol.revision, strategy: pol.strategy, divisor_days: money(pol.divisor_days), minutes_per_day: pol.minutes_per_day, rounding: pol.rounding, status: pol.status, approved_by: names.get(pol.approved_by) ?? pol.approved_by } : null,
      rule_pack: pack ? { id: pack.id, name: pack.name, revision: pack.revision, status: pack.status, verified: pack.verified, basis: pack.basis, effective_from: String(iso(pack.effective_from)).slice(0, 10), sources: pack.sources, reviewed_by: names.get(pack.reviewed_by) ?? pack.reviewed_by } : null,
      statutory: st ? { id: st.id, resident: st.resident, dependants: Number(st.dependants), insurance_mode: st.insurance_mode, pit_mode: st.pit_mode, valid_from: String(iso(st.valid_from)).slice(0, 10), evidence: st.evidence } : null,
      earnings: earns.map((x) => ({ id: x.id, code: x.code, label: x.label, state_now: x.state, state_at_calc: (m.earning_states ?? {})[x.id] ?? "approved", source_ref: x.source_ref, approved_by: names.get(x.approved_by) ?? x.approved_by, approved_at: iso(x.approved_at) }))
    },
    manifest: m,
    previous,
    payslip: null as unknown,
    adjustments: adjustments.filter((a) => mode === "payroll" || a.status === "approved" || a.status === "linked_run").map((a) => ({ id: a.id, status: a.status, reason: a.reason, delta_net: money(a.delta_net), delta_lines: a.delta_lines, created_at: iso(a.created_at), approval_id: a.approval_id })),
    viewer: mode,
    explanation_rule: "Mọi số tiền lấy từ dòng tính của engine xác định; AI/LLM chỉ được diễn giải trace, không tự tính hay sửa số"
  };
}

async function sendCalc(ctx: Ctx, reply: Parameters<typeof sendOk>[0], calcId: string) {
  const { calc, mode, payslip } = await loadCalcForViewer(ctx, calcId);
  const d = await describeCalc(ctx, calc, mode);
  d.payslip = payslip;
  return sendOk(reply, d, ctx.meta({ as_of: d.calculation.created_at, freshness: "fresh", completeness: calc.input_manifest?.snapshot_locked || calc.input_manifest?.calc_scope === "variable_only" ? "complete" : "partial", definition_version: calc.engine_version, warnings: [calc.demo_unverified ? "Bộ quy tắc thuế/BH minh hoạ chưa xác minh: số thuế/BH chỉ để minh hoạ" : null, calc.input_manifest?.snapshot_locked === false && calc.input_manifest?.calc_scope !== "variable_only" ? "Tính trên bảng công chưa khoá (xem trước)" : null].filter(Boolean) as string[] }));
}

// ---------------------------------------------------------------- điều chỉnh

const ADJ_CATEGORY = ["bonus", "commission", "adjustment", "deduction", "reimbursement"] as const;
const zAdj = z.strictObject({
  calculation_id: zId,
  reason: z.string().trim().min(10, "Lý do tối thiểu 10 ký tự").max(2000),
  lines: z.array(z.strictObject({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{1,30}$/, "Mã thành phần viết hoa, ví dụ BONUS_ADJ"),
    label: z.string().trim().min(2).max(120),
    category: z.enum(ADJ_CATEGORY),
    amount: zDecimal.refine((v) => !D(v).isZero(), "Khoản điều chỉnh phải khác 0"),
    taxable: z.boolean(),
    insurable: z.boolean().optional(),
    source_line_code: z.string().max(40).optional()
  })).min(1).max(10),
  source_ticket_id: zId.optional()
});

function deltaTotals(a: Record<string, any>, b: Record<string, any>) {
  const keys = ["gross", "taxable_gross", "insurance_employee", "taxable_income", "pit", "deductions", "reimbursements", "net", "employer_cost"];
  return Object.fromEntries(keys.map((k) => [k, dstr(D(b[k] ?? "0").minus(a[k] ?? "0"))]));
}

function byCode(lines: { code: string; amount: string }[]) {
  const m = new Map<string, string>();
  for (const l of lines) m.set(l.code, dstr(D(m.get(l.code) ?? "0").plus(l.amount)));
  return m;
}

async function adjustmentHash(q: Queryable, id: string): Promise<string | null> {
  const r = (await q.query("SELECT id, delta_lines, delta_net, source_calculation_id, original_run_id FROM payroll_adjustments WHERE id = $1", [id])).rows[0];
  return r ? proposalHash({ id: r.id, delta_lines: r.delta_lines, delta_net: money(r.delta_net), calc: r.source_calculation_id, run: r.original_run_id }) : null;
}

registerApprovalHandler("payroll_adjustment", {
  permission: "approval.decide",
  currentHash: (_ctx, q, a) => adjustmentHash(q, a.subject_id),
  validate: async (ctx, q, a, d) => {
    const adj = (await q.query("SELECT id, status, created_by FROM payroll_adjustments WHERE id = $1", [a.subject_id])).rows[0];
    if (!adj) throw new DomainError("NOT_FOUND");
    if (adj.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập điều chỉnh không được tự kiểm tra hoặc duyệt");
    if (a.stage === "check" && !ctx.has("payroll.check")) throw new DomainError("SCOPE_DENIED", "Bước kiểm tra cần quyền kiểm tra bảng lương");
    if (a.stage === "approve" && !ctx.has("payroll.approve")) throw new DomainError("SCOPE_DENIED", "Bước duyệt cần quyền duyệt bảng lương");
    if (d.decision === "approved" && a.stage === "approve") ctx.requireStepUp();
  },
  apply: async (ctx, q, a, d) => {
    const adj = (await q.query("SELECT id, status, original_run_id, employment_id FROM payroll_adjustments WHERE id = $1", [a.subject_id])).rows[0];
    const now = ctx.nowIso();
    if (d.decision === "rejected") {
      assertTransition("payroll_adjustment", adj.status, "rejected");
      await q.query("UPDATE payroll_adjustments SET status = 'rejected', version = version + 1 WHERE id = $1", [adj.id]);
      return { adjustment_id: adj.id, status: "rejected" };
    }
    if (a.stage === "check") {
      assertTransition("payroll_adjustment", adj.status, "checked");
      await q.query("UPDATE payroll_adjustments SET status = 'checked', checked_by = $2, version = version + 1 WHERE id = $1", [adj.id, ctx.user.id]);
      const next = await createApproval(ctx, q, { kind: "payroll_adjustment", subject_type: "payroll_adjustment", subject_id: adj.id, subject_hash: a.subject_hash, title: a.title.replace("Kiểm tra", "Duyệt"), summary: a.summary, requested_for_employment_id: adj.employment_id, assignee_role: "final_approver", stage: "approve", due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString(), expires_at: new Date(ctx.now().getTime() + 14 * 86_400_000).toISOString() });
      await q.query("UPDATE payroll_adjustments SET approval_id = $2 WHERE id = $1", [adj.id, next]);
      return { adjustment_id: adj.id, status: "checked", next_approval_id: next };
    }
    assertTransition("payroll_adjustment", adj.status, "approved");
    await q.query("UPDATE payroll_adjustments SET status = 'approved', approved_by = $2, version = version + 1 WHERE id = $1", [adj.id, ctx.user.id]);
    await ctx.outbox(q, { aggregate_type: "payroll_adjustment", aggregate_id: adj.id, type: "PayrollAdjustmentApproved", payload: { adjustment_id: adj.id, original_run_id: adj.original_run_id } });
    await ctx.audit(q, { action: "payroll_adjustment.approved", object_type: "payroll_adjustment", object_id: adj.id, summary: `Duyệt điều chỉnh lúc ${now}` });
    return { adjustment_id: adj.id, status: "approved" };
  }
});

export async function registerCalcs(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/payroll-calculations/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return sendCalc(req.ctx, reply, id);
  });

  /** Route của màn S24: kỳ + mã hồ sơ (employment) → phép tính. */
  app.get("/api/v1/payroll-runs/:run/employees/:employmentId", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const { run, employmentId } = req.params as { run: string; employmentId: string };
    const c = (await ctx.q<{ id: string }>("SELECT c.id FROM payroll_calculations c JOIN payroll_runs r ON r.id = c.run_id WHERE c.run_id = $1 AND c.employment_id = $2 AND r.legal_entity_id = $3", [run, employmentId, e.id]))[0];
    if (!c) notFound();
    return sendCalc(ctx, reply, c.id);
  });

  app.get("/api/v1/payroll-calculations/:id/trace", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { calc, mode } = await loadCalcForViewer(ctx, id);
    const d = await describeCalc(ctx, calc, mode);
    return sendOk(reply, { calculation_id: calc.id, engine_version: calc.engine_version, input_hash: calc.input_hash, output_hash: calc.output_hash, lines: d.lines, steps: d.steps, pit: d.pit, sources: d.sources, manifest: d.manifest, totals: d.totals }, ctx.meta({ as_of: d.calculation.created_at, definition_version: calc.engine_version }));
  });

  /** Replay: chạy lại engine với input manifest đã lưu, so sánh output_hash và từng dòng (T060). Không ghi kết quả mới. */
  app.post("/api/v1/payroll-calculations/:id/replay", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-calculations/:id/replay", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.read");
      const { id } = req.params as { id: string };
      const { calc, mode } = await loadCalcForViewer(ctx, id);
      if (mode !== "payroll") notFound();
      const result = await ctx.tx(async (q) => {
        const r = await replayCalculation(q, calc.id);
        await ctx.audit(q, { action: "payroll_calculation.replayed", object_type: "payroll_calculation", object_id: calc.id, summary: `Replay phép tính ${calc.employee_code}: ${r?.output_hash_match ? "khớp" : "KHÔNG khớp"} output hash` });
        return r;
      });
      if (!result) notFound();
      return { status: 200, body: { data: result, meta: ctx.meta({ definition_version: result.engine_version }) } };
    }, { required: true })
  );

  app.get("/api/v1/payroll-adjustment-requests", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.read");
    const e = ctx.requireEntity();
    const f = z.object({ calculation_id: zId.optional(), run_id: zId.optional(), status: z.string().max(20).optional() }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    let where = "a.legal_entity_id = $1";
    if (f.calculation_id) { params.push(f.calculation_id); where += ` AND a.source_calculation_id = $${params.length}`; }
    if (f.run_id) { params.push(f.run_id); where += ` AND a.original_run_id = $${params.length}`; }
    if (f.status) { params.push(f.status); where += ` AND a.status = $${params.length}`; }
    where += await ctx.empFilter("a.employment_id", params);
    const rows = await ctx.q(`SELECT a.*, em.employee_code FROM payroll_adjustments a JOIN employments em ON em.id = a.employment_id WHERE ${where} ORDER BY a.created_at DESC LIMIT 200`, params);
    const show = canSeeAmounts(ctx);
    return sendOk(reply, rows.map((a) => ({ id: a.id, employee_code: a.employee_code, employment_id: a.employment_id, original_run_id: a.original_run_id, target_run_id: a.target_run_id, source_calculation_id: a.source_calculation_id, reason: a.reason, status: a.status, delta_net: show ? money(a.delta_net) : null, delta_lines: show ? a.delta_lines : null, delta_totals: show ? a.delta_totals : null, approval_id: a.approval_id, created_by: a.created_by, created_at: iso(a.created_at), version: a.version })), ctx.meta({ redacted_fields: show ? [] : ["delta_net", "delta_lines", "delta_totals"] }));
  });

  /** Yêu cầu điều chỉnh: tính delta bằng engine (đầu vào gốc + khoản điều chỉnh) so với kết quả gốc; không sửa kỳ đã khoá. */
  app.post("/api/v1/payroll-adjustment-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-adjustment-requests", async () => {
      const ctx = req.ctx;
      ctx.requireAny("payroll.calculate", "ticket.handle");
      const e = ctx.requireEntity();
      const body = zAdj.parse(req.body ?? {});
      if (!canSeeAmounts(ctx)) throw new DomainError("SCOPE_DENIED", "Cần quyền xem lương để lập điều chỉnh");
      const calc = (await ctx.q("SELECT c.id, c.run_id, c.employment_id, c.employee_code, c.output_hash, c.totals, r.legal_entity_id, r.status AS run_status, r.period FROM payroll_calculations c JOIN payroll_runs r ON r.id = c.run_id WHERE c.id = $1", [body.calculation_id]))[0];
      if (!calc || calc.legal_entity_id !== e.id) notFound();
      await ctx.assertEmploymentVisible(calc.employment_id);
      if (calc.run_status !== "locked") throw new DomainError("CONFLICT", "Kỳ chưa khoá: sửa đầu vào và tính lại (phiên bản mới) thay vì lập điều chỉnh", { context: { run_status: calc.run_status } });
      const id = newId("padj");
      const computed = await ctx.tx(async (q) => {
        const original = await storedInputOf(q, calc.id);
        if (!original) throw new DomainError("SOURCE_INCOMPLETE", "Không dựng lại được đầu vào gốc của phép tính");
        const base = calculatePayroll(original);
        const adjusted: PayrollCalcInput = {
          ...original,
          variable_items: [...original.variable_items, ...body.lines.map((l, i) => ({ id: `${id}_${i + 1}`, code: l.code, label: l.label, category: l.category, amount: l.amount, taxable: l.category === "deduction" || l.category === "reimbursement" ? false : l.taxable, insurable: Boolean(l.insurable), approved: true, source_ref: `adjustment:${id}` }))]
        };
        const after = calculatePayroll(adjusted);
        return { base, after };
      });
      const before = byCode(computed.base.lines);
      const after = byCode(computed.after.lines);
      const codes = [...new Set([...before.keys(), ...after.keys()])].sort();
      const delta_lines = codes.map((code) => ({ code, label: computed.after.lines.find((l) => l.code === code)?.label ?? computed.base.lines.find((l) => l.code === code)?.label ?? code, before: before.get(code) ?? "0", after: after.get(code) ?? "0", delta: dstr(D(after.get(code) ?? "0").minus(before.get(code) ?? "0")) })).filter((x) => x.delta !== "0");
      const delta_totals = deltaTotals(computed.base.totals, computed.after.totals);
      const delta_net = delta_totals.net;
      const hash = proposalHash({ id, delta_lines, delta_net, calc: calc.id, run: calc.run_id });
      await ctx.visibleEmploymentIds();
      return ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO payroll_adjustments (id, tenant_id, original_run_id, target_run_id, employment_id, reason, delta_lines, delta_net, status, source_ticket_id, created_by, created_at, version, legal_entity_id, source_calculation_id, delta_totals)
           VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,'proposed',$8,$9,$10,1,$11,$12,$13)`,
          [id, ctx.tenant.id, calc.run_id, calc.employment_id, body.reason, JSON.stringify(delta_lines), delta_net, body.source_ticket_id ?? null, ctx.user.id, ctx.nowIso(), e.id, calc.id, JSON.stringify(delta_totals)]
        );
        const approvalId = await createApproval(ctx, q, { kind: "payroll_adjustment", subject_type: "payroll_adjustment", subject_id: id, subject_hash: hash, title: `Kiểm tra điều chỉnh lương ${calc.employee_code} kỳ ${calc.period}`, summary: body.reason.slice(0, 300), requested_for_employment_id: calc.employment_id, assignee_role: "checker", stage: "check", due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString(), expires_at: new Date(ctx.now().getTime() + 14 * 86_400_000).toISOString() });
        await q.query("UPDATE payroll_adjustments SET approval_id = $2 WHERE id = $1", [id, approvalId]);
        await ctx.audit(q, { action: "payroll_adjustment.proposed", object_type: "payroll_adjustment", object_id: id, summary: `Đề xuất điều chỉnh ${calc.employee_code} tham chiếu ${calc.run_id} (chỉ delta)`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "payroll_adjustment", aggregate_id: id, type: "PayrollAdjustmentProposed", payload: { adjustment_id: id, original_run_id: calc.run_id, subject_hash: hash } });
        return { status: 201, body: { data: { id, status: "proposed", original_run_id: calc.run_id, source_calculation_id: calc.id, delta_lines, delta_totals, delta_net, approval_id: approvalId, subject_hash: hash, note: "Kỳ gốc giữ nguyên; khoản chênh lệch sẽ đưa vào kỳ điều chỉnh sau khi duyệt" }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/payroll-adjustment-requests/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-adjustment-requests/:id/decision", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(2000).optional(), expected_subject_hash: z.string().min(4).max(200) }).parse(req.body ?? {});
      const adj = (await ctx.q("SELECT id, legal_entity_id FROM payroll_adjustments WHERE id = $1", [id]))[0];
      if (!adj || adj.legal_entity_id !== e.id) notFound();
      const apr = (await ctx.q<{ id: string }>("SELECT id FROM approval_requests WHERE kind = 'payroll_adjustment' AND subject_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [id]))[0];
      if (!apr) throw new DomainError("CONFLICT", "Không có bước duyệt đang chờ cho điều chỉnh này");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
