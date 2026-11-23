/**
 * S08 Nghỉ việc và bàn giao: ngày làm cuối, bàn giao theo người nhận, thu hồi quyền có trạng thái nhà cung cấp
 * (không coi đã thu hồi vì đã gửi), tài sản, công nợ, kỳ lương cuối, lưu trữ hồ sơ.
 * - Khoản tranh chấp tách khỏi khoản xác định phải trả; không giữ toàn bộ lương vì thiếu tài sản (T023).
 * - Xem trước quyết toán (/final-pay-previews) bằng assemblePayrollInput + calculatePayroll ở chế độ demo,
 *   chỉ khi có quyền comp, luôn gắn nhãn "xem trước"; số chính thức đến từ kỳ lương có snapshot khoá và được duyệt.
 * - Đề xuất kỳ cuối là approval kind offboarding cho người duyệt cuối.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, addDays, assemblePayrollInput, assertTransition, calculatePayroll, dateList, dayOfWeek, dstr, dsum, monthRange, newId, proposalHash, selectRulePack, type PolicyRow, type RulePackRow, type SnapshotDay, type StatutoryRow } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { createApproval, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { assertNotLocked, decideVia, employmentNames, readerOf, userNames, usersForEmployments, vnDate, zDate, zDecision, zId, zMoney, zReason, type Src } from "./g1-shared";

interface CaseRow {
  id: string;
  legal_entity_id: string;
  employment_id: string;
  reason_kind: string;
  reason_note: string | null;
  notice_date: string;
  last_work_date: string;
  exit_date: string;
  status: string;
  final_run_id: string | null;
  final_pay_hash: string | null;
  approval_id: string | null;
  retention_rule_id: string;
  retention_plan: { key: string; label: string; detail: string; action: string; until: string | null }[];
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
}
interface TaskRow { id: string; case_id: string; kind: string; title: string; scope_note: string | null; owner_role: string; owner_user_id: string | null; receiver_employment_id: string | null; status: string; provider_state: string; provider_checked_at: string | null; due_date: string; completed_at: string | null; completed_by: string | null; note: string | null; version: number }
interface ItemRow { id: string; case_id: string; kind: string; label: string; amount: string; direction: string; determination: string; status: string; source_ref: string | null; note: string | null; created_by: string; created_at: string; version: number }

const CASE_COLS = "id, legal_entity_id, employment_id, reason_kind, reason_note, notice_date::text AS notice_date, last_work_date::text AS last_work_date, exit_date::text AS exit_date, status, final_run_id, final_pay_hash, approval_id, retention_rule_id, retention_plan, created_by, created_at, updated_at, version";
const TASK_COLS = "id, case_id, kind, title, scope_note, owner_role, owner_user_id, receiver_employment_id, status, provider_state, provider_checked_at, due_date::text AS due_date, completed_at, completed_by, note, version";
const ITEM_COLS = "id, case_id, kind, label, amount::text AS amount, direction, determination, status, source_ref, note, created_by, created_at, version";
const DONE = new Set(["done", "not_applicable"]);
const REASON_LABEL: Record<string, string> = { resignation: "Nghỉ theo nguyện vọng", mutual: "Thoả thuận chấm dứt", contract_end: "Hết hạn hợp đồng", termination: "Đơn phương chấm dứt", other: "Khác" };
const STEP_ORDER = ["handover", "access", "asset", "final_pay"] as const;

async function loadCase(src: Src, id: string): Promise<CaseRow | null> {
  return (await readerOf(src)<CaseRow>(`SELECT ${CASE_COLS} FROM offboarding_cases WHERE id = $1`, [id]))[0] ?? null;
}
async function loadTasks(src: Src, ids: string[]): Promise<TaskRow[]> {
  return ids.length ? readerOf(src)<TaskRow>(`SELECT ${TASK_COLS} FROM offboarding_tasks WHERE case_id = ANY($1) ORDER BY due_date, kind`, [ids]) : [];
}
async function loadItems(src: Src, ids: string[]): Promise<ItemRow[]> {
  return ids.length ? readerOf(src)<ItemRow>(`SELECT ${ITEM_COLS} FROM offboarding_settlement_items WHERE case_id = ANY($1) ORDER BY created_at`, [ids]) : [];
}

function finalHash(c: { id: string; version: number }, items: ItemRow[]): string {
  return proposalHash({ case_id: c.id, version: Number(c.version), items: items.filter((i) => i.status === "open").map((i) => ({ id: i.id, amount: i.amount, direction: i.direction, determination: i.determination })) });
}

/** Lỗi chặn đề xuất kỳ cuối: bàn giao chưa xong. Tranh chấp tài sản KHÔNG chặn (tách riêng, T023). */
function finalBlockers(tasks: TaskRow[]): string[] {
  const out: string[] = [];
  for (const t of tasks.filter((x) => x.kind === "handover" && !DONE.has(x.status))) out.push(`Chưa xong: ${t.title}`);
  return out;
}

async function assertCaseVisible(ctx: Ctx, c: CaseRow | null): Promise<CaseRow> {
  const e = ctx.requireEntity();
  if (!c || c.legal_entity_id !== e.id) throw new DomainError("NOT_FOUND");
  await ctx.assertEmploymentVisible(c.employment_id);
  return c;
}

/** Số tiền khoản quyết toán: giá trị tài sản hiển thị cho người quản lý nghỉ việc; khoản lương/quyền lợi chỉ khi có quyền comp. */
function itemView(ctx: Ctx, i: ItemRow, names: Map<string, string>) {
  const canSee = ctx.canSeeField("comp") || (i.kind === "asset" && ctx.has("offboarding.manage"));
  return { id: i.id, kind: i.kind, label: i.label, amount: canSee ? money(i.amount) : null, amount_redacted: !canSee, direction: i.direction, determination: i.determination, status: i.status, source_ref: i.source_ref, note: i.note, created_by_name: names.get(i.created_by) ?? null, created_at: iso(i.created_at), version: Number(i.version) };
}

async function caseViews(ctx: Ctx, cases: CaseRow[], detail: boolean) {
  const today = ctx.today();
  const tasks = await loadTasks(ctx, cases.map((c) => c.id));
  const items = await loadItems(ctx, cases.map((c) => c.id));
  const emps = await ctx.q<{ id: string; employee_code: string; full_name: string; status: string; work_status: string; unit_name: string | null; position_title: string | null }>(
    `SELECT em.id, em.employee_code, p.full_name, em.status, em.work_status, ur.name AS unit_name, pos.title AS position_title FROM employments em JOIN persons p ON p.id = em.person_id
       LEFT JOIN LATERAL (SELECT * FROM assignments x WHERE x.employment_id = em.id ORDER BY x.valid_from DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id ORDER BY r.valid_from DESC LIMIT 1) ur ON true
       LEFT JOIN positions pos ON pos.id = a.position_id WHERE em.id = ANY($1)`, [cases.map((c) => c.employment_id)]);
  const names = await userNames(ctx, [...cases.map((c) => c.created_by), ...tasks.flatMap((t) => [t.owner_user_id, t.completed_by]), ...items.map((i) => i.created_by)]);
  const receivers = await employmentNames(ctx, tasks.map((t) => t.receiver_employment_id));
  const aprs = await ctx.q<{ id: string; state: string; subject_hash: string; requested_by: string }>("SELECT id, state, subject_hash, requested_by FROM approval_requests WHERE id = ANY($1)", [cases.map((c) => c.approval_id).filter(Boolean)]);
  return cases.map((c) => {
    const ts = tasks.filter((t) => t.case_id === c.id);
    const its = items.filter((i) => i.case_id === c.id);
    const emp = emps.find((x) => x.id === c.employment_id);
    const apr = aprs.find((a) => a.id === c.approval_id);
    const step = (k: string) => {
      const t = ts.find((x) => x.kind === k);
      return { key: k, label: k === "handover" ? "Bàn giao công việc" : k === "access" ? "Thu hồi quyền" : k === "asset" ? "Thu hồi tài sản" : "Chốt kỳ thanh toán", status: t ? (DONE.has(t.status) ? "done" : t.status) : "not_applicable", at: t?.completed_at ? iso(t.completed_at) : t?.due_date ?? null };
    };
    const base = {
      id: c.id, employment_id: c.employment_id,
      employee: emp ? { employee_code: emp.employee_code, full_name: emp.full_name, status: emp.status, work_status: emp.work_status, unit_name: emp.unit_name, position_title: emp.position_title } : null,
      reason_kind: c.reason_kind, reason_label: REASON_LABEL[c.reason_kind] ?? c.reason_kind, reason_note: c.reason_note,
      notice_date: c.notice_date, last_work_date: c.last_work_date, exit_date: c.exit_date, days_to_last: Math.round((Date.parse(`${c.last_work_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000),
      status: c.status, progress: { done: ts.filter((t) => DONE.has(t.status)).length, total: ts.length },
      disputed_count: its.filter((i) => i.determination === "disputed" && i.status === "open").length,
      steps: [{ key: "request", label: "Tiếp nhận yêu cầu", status: "done", at: c.notice_date }, ...STEP_ORDER.map(step)],
      approval: apr ? { id: apr.id, state: apr.state, subject_hash: apr.subject_hash, requested_by: apr.requested_by, requested_by_name: names.get(apr.requested_by) ?? null } : null,
      version: Number(c.version), updated_at: iso(c.updated_at)
    };
    if (!detail) return base;
    const blockers = c.status === "in_progress" ? finalBlockers(ts) : [];
    return {
      ...base,
      tasks: ts.map((t) => ({ ...t, owner_name: t.owner_user_id ? names.get(t.owner_user_id) ?? null : null, completed_by_name: t.completed_by ? names.get(t.completed_by) ?? null : null, receiver: t.receiver_employment_id ? { employment_id: t.receiver_employment_id, ...receivers.get(t.receiver_employment_id) } : null, completed_at: iso(t.completed_at), provider_checked_at: iso(t.provider_checked_at), overdue: !DONE.has(t.status) && t.due_date < today, version: Number(t.version), can_edit: ctx.has("offboarding.manage") || t.owner_user_id === ctx.user.id })),
      settlement_items: its.map((i) => itemView(ctx, i, names)),
      retention: { rule_id: c.retention_rule_id, plan: c.retention_plan },
      final_run_id: c.final_run_id,
      final_pay_hash: c.final_pay_hash,
      blockers,
      hold_policy: "Không giữ toàn bộ lương vì thiếu tài sản; khoản tranh chấp tách riêng và xử lý theo quy trình riêng"
    };
  });
}

registerApprovalHandler("offboarding", {
  permission: "payroll.approve",
  async currentHash(_ctx, q, a) {
    const c = await loadCase(q, a.subject_id);
    if (!c || c.status !== "in_progress" || Number(c.version) !== Number(a.subject_version)) return `stale:${c?.status ?? "missing"}:${c?.version ?? 0}`;
    return a.subject_hash;
  },
  async validate(_ctx, q, a, d) {
    if (d.decision !== "approved") return;
    const b = finalBlockers(await loadTasks(q, [a.subject_id]));
    if (b.length) throw new DomainError("BLOCKERS_OPEN", b.join("; "));
  },
  async apply(ctx, q, a, d) {
    const c = await loadCase(q, a.subject_id);
    if (!c) throw new DomainError("NOT_FOUND");
    if (d.decision === "rejected") {
      await q.query("UPDATE offboarding_cases SET approval_id = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [c.id, ctx.nowIso()]);
      return { status: c.status };
    }
    assertTransition("offboarding_case", c.status, "final_pay_pending");
    await q.query("UPDATE offboarding_cases SET status = 'final_pay_pending', final_pay_hash = $2, updated_at = $3, version = version + 1 WHERE id = $1", [c.id, a.subject_hash, ctx.nowIso()]);
    await ctx.outbox(q, { aggregate_type: "offboarding_case", aggregate_id: c.id, type: "OffboardingFinalPayApproved", payload: { case_id: c.id, employment_id: c.employment_id, last_work_date: c.last_work_date, final_pay_hash: a.subject_hash } });
    return { status: "final_pay_pending" };
  }
});

/**
 * Xem trước quyết toán bằng engine lương xác định (chế độ demo). Công: snapshot của kỳ nếu có; nếu chưa có thì
 * lấy bảng công đã tính tới hôm nay và giả định đủ công theo lịch tới ngày làm cuối (ghi rõ là giả định).
 */
async function finalPayPreview(ctx: Ctx, c: CaseRow) {
  const e = ctx.requireEntity();
  const period = c.last_work_date.slice(0, 7);
  const { from, to } = monthRange(period);
  const today = ctx.today();
  const emp = (await ctx.q<{ id: string; employee_code: string; hire_date: string; pay_group_id: string | null }>("SELECT id, employee_code, hire_date::text AS hire_date, pay_group_id FROM employments WHERE id = $1", [c.employment_id]))[0];
  const pg = (await ctx.q<{ payment_day: number; policy_id: string }>("SELECT payment_day, policy_id FROM pay_groups WHERE id = $1", [emp.pay_group_id]))[0];
  const policy = (await ctx.q<PolicyRow & { status: string }>("SELECT id, revision, strategy, divisor_days::text AS divisor_days, minutes_per_day, rounding, ot_base, status FROM pay_policies WHERE legal_entity_id = $1 AND status = 'active' AND (id = $2 OR $2 IS NULL) ORDER BY revision DESC LIMIT 1", [e.id, pg?.policy_id ?? null]))[0];
  if (!policy) throw new DomainError("SOURCE_INCOMPLETE", "Chưa có chính sách lương đang áp dụng cho pháp nhân");
  const packs = await ctx.q<RulePackRow>("SELECT id, revision, status, verified, jurisdiction, effective_from::text AS effective_from, effective_to::text AS effective_to, basis, data FROM rule_packs WHERE jurisdiction = 'VN'");
  const payDay = String(Math.min(Number(pg?.payment_day ?? 5), 28)).padStart(2, "0");
  const paymentDate = `${to.slice(0, 7)}-${payDay}`;
  const rp = selectRulePack(packs, { to, payment_date: paymentDate });
  if (!rp) throw new DomainError("RULE_PACK_UNVERIFIED", "Không có bộ quy tắc thuế/BH phù hợp kỳ hưởng");
  const comp = await ctx.q<{ id: string; pay_basis: "monthly" | "hourly"; base_amount: string; allowances: never; valid_from: string; valid_to: string | null; status: string }>("SELECT id, pay_basis, base_amount::text AS base_amount, allowances, valid_from::text AS valid_from, valid_to::text AS valid_to, status FROM compensation_revisions WHERE employment_id = $1", [c.employment_id]);
  const stat = (await ctx.q<StatutoryRow & { id: string }>("SELECT id, resident, dependants, insurance_mode, insurance_base_override::text AS insurance_base_override, confirmed_ins_employee::text AS confirmed_ins_employee, confirmed_ins_employer::text AS confirmed_ins_employer, insurance_na_reason, pit_mode, pit_flat_rate::text AS pit_flat_rate, pit_none_reason FROM statutory_profiles WHERE employment_id = $1 AND status = 'active' ORDER BY valid_from DESC LIMIT 1", [c.employment_id]))[0];
  if (!stat) throw new DomainError("SOURCE_INCOMPLETE", "Thiếu hồ sơ thuế/BH của nhân sự");
  // nguồn công
  const tp = (await ctx.q<{ id: string; status: string; snapshot_id: string | null }>("SELECT id, status, snapshot_id FROM time_periods WHERE legal_entity_id = $1 AND period = $2", [e.id, period]))[0];
  let snap = tp ? (await ctx.q<{ id: string; kind: string }>("SELECT id, kind FROM time_snapshots WHERE time_period_id = $1 ORDER BY (kind = 'locked') DESC, created_at DESC LIMIT 1", [tp.id]))[0] : undefined;
  let row = snap ? (await ctx.q<{ days: SnapshotDay[] }>("SELECT days FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = $2", [snap.id, c.employment_id]))[0] : undefined;
  let days: SnapshotDay[];
  let timeSource: string;
  const assumptions: string[] = [];
  if (row) {
    days = row.days;
    timeSource = snap!.kind === "locked" ? `Snapshot công đã khoá ${snap!.id}` : `Snapshot công xem trước ${snap!.id} (chưa khoá)`;
  } else {
    snap = undefined;
    const fteRow = (await ctx.q<{ fte: string }>("SELECT fte::text AS fte FROM assignments WHERE employment_id = $1 AND valid_from <= $2 ORDER BY valid_from DESC LIMIT 1", [c.employment_id, c.last_work_date]))[0];
    const fte = Number(fteRow?.fte ?? "1");
    const tsd = tp ? await ctx.q<{ business_date: string; regular_minutes: number; paid_leave_minutes: number; unpaid_leave_minutes: number; unresolved_minutes: number; night_minutes: number }>("SELECT business_date::text AS business_date, regular_minutes, paid_leave_minutes, unpaid_leave_minutes, unresolved_minutes, night_minutes FROM timesheet_days_current WHERE time_period_id = $1 AND employment_id = $2", [tp.id, c.employment_id]) : [];
    const hol = new Set((await ctx.q<{ date: string }>("SELECT h.date::text AS date FROM holidays h JOIN holiday_calendars hc ON hc.id = h.calendar_id WHERE hc.legal_entity_id = $1 AND h.date >= $2 AND h.date < $3 AND h.paid", [e.id, from, to])).map((h) => h.date));
    days = [];
    let assumed = 0;
    for (const d of dateList(from, to)) {
      const weekday = ![0, 6].includes(dayOfWeek(d));
      if (!weekday) continue;
      const std = Math.round(480 * fte);
      const employed = d >= emp.hire_date && d <= c.last_work_date;
      const t = tsd.find((x) => x.business_date === d);
      if (!employed) days.push({ d, std, paid: 0, unpaid: 0, night: 0, ot: [] });
      else if (t) days.push({ d, std, paid: t.regular_minutes + t.paid_leave_minutes, unpaid: t.unpaid_leave_minutes + t.unresolved_minutes, night: 0, ot: [] });
      else if (d >= today || hol.has(d)) { assumed++; days.push({ d, std, paid: std, unpaid: 0, night: 0, ot: [] }); }
      else days.push({ d, std, paid: 0, unpaid: std, night: 0, ot: [] });
    }
    timeSource = `Bảng công kỳ ${period} chưa có snapshot: dùng bảng công đã tính tới ${vnDate(today)}`;
    if (assumed) assumptions.push(`Giả định đủ công theo lịch cho ${assumed} ngày từ ${vnDate(today)} tới ngày làm cuối ${vnDate(c.last_work_date)}`);
  }
  const earnings = await ctx.q<{ id: string; code: string; label: string; category: "bonus" | "commission" | "reimbursement" | "deduction" | "advance_recovery" | "adjustment"; amount: string; taxable: boolean; insurable: boolean; state: string; source_ref: string }>("SELECT id, code, label, category, amount::text AS amount, taxable, insurable, state, source_ref FROM earning_events WHERE employment_id = $1 AND period = $2 AND state IN ('approved','earned')", [c.employment_id, period]);
  const input = assemblePayrollInput({
    employment: { id: c.employment_id, employee_code: emp.employee_code }, period: { from, to, payment_date: paymentDate }, calc_mode: "demo",
    policy, rule_pack: rp, comp, statutory: stat, snapshot: { id: snap?.id ?? null, locked: snap?.kind === "locked", days }, earnings, calc_scope: "full"
  });
  const res = calculatePayroll(input);
  const items = (await loadItems(ctx, [c.id])).filter((i) => i.status === "open");
  const engineRefs = new Set(earnings.map((x) => x.source_ref));
  const det = items.filter((i) => i.determination === "determined" && !(i.source_ref && engineRefs.has(i.source_ref)));
  const disputed = items.filter((i) => i.determination === "disputed");
  const plus = dsum(det.filter((i) => i.direction === "payable").map((i) => i.amount));
  const minus = dsum(det.filter((i) => i.direction === "deduction").map((i) => i.amount));
  const raw = D(res.totals.net).plus(plus).minus(minus);
  const blockers = res.issues.filter((i) => i.severity === "blocker").map((i) => i.message);
  if (raw.lt(0)) blockers.push("Khoản khấu trừ xác định lớn hơn khoản phải trả: không tạo khoản chi âm; cần thoả thuận thu hồi riêng");
  const names = await userNames(ctx, items.map((i) => i.created_by));
  return {
    preview: true,
    label: "Xem trước, không phải quyết toán chính thức. Số chính thức lấy từ kỳ lương có bảng công khoá và được duyệt.",
    case_id: c.id, employment_id: c.employment_id, employee_code: emp.employee_code,
    period, earning_from: from, earning_to: addDays(to, -1), payment_date: paymentDate, last_work_date: c.last_work_date,
    time_source: timeSource, assumptions,
    rule_pack: { id: rp.id, revision: Number(rp.revision), verified: rp.verified, demo_only: !rp.verified },
    engine_version: res.engine_version, output_hash: res.output_hash,
    totals: { gross: res.totals.gross, insurance_employee: res.totals.insurance_employee, pit: res.totals.pit, deductions: res.totals.deductions, reimbursements: res.totals.reimbursements, net: res.totals.net, paid_minutes: res.totals.paid_minutes, standard_minutes: res.totals.standard_minutes },
    lines: res.lines.filter((l) => l.category !== "info").map((l) => ({ code: l.code, label: l.label, category: l.category, amount: l.amount, formula: l.formula, segment: l.segment ?? null })),
    issues: res.issues,
    determined_items: det.map((i) => itemView(ctx, i, names)),
    disputed_items: disputed.map((i) => itemView(ctx, i, names)),
    settlement: {
      engine_net: res.totals.net,
      determined_payable: dstr(plus),
      determined_deduction: dstr(minus),
      payable_determined: raw.lt(0) ? null : dstr(raw),
      payable_reason_null: raw.lt(0) ? "Khấu trừ vượt khoản phải trả" : null,
      disputed_total: dstr(dsum(disputed.map((i) => i.amount))),
      disputed_withheld_from_payable: false,
      hold_all: false
    },
    blockers,
    hold_policy: "Chỉ khoản tranh chấp được tách và xử lý theo quy trình riêng; phần đã xác định vẫn chi theo kỳ, không giữ toàn bộ lương vì thiếu tài sản"
  };
}

const zTaskPatch = z.strictObject({
  expected_version: z.number().int().min(1),
  status: z.enum(["todo", "in_progress", "done", "disputed", "not_applicable"]).optional(),
  provider_state: z.enum(["not_sent", "sent", "confirmed", "failed"]).optional(),
  receiver_employment_id: zId.nullable().optional(),
  note: z.string().trim().max(500).optional().nullable()
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/offboarding-cases", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("offboarding.manage", "employee.read");
    const e = ctx.requireEntity();
    const { status } = z.object({ status: z.enum(["open", "closed", "all"]).default("all") }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    const filter = await ctx.empFilter("employment_id", params);
    const where = status === "open" ? "AND status IN ('draft','in_progress','final_pay_pending')" : status === "closed" ? "AND status IN ('closed','cancelled')" : "";
    const rows = await ctx.q<CaseRow>(`SELECT ${CASE_COLS} FROM offboarding_cases WHERE legal_entity_id = $1 ${where} ${filter} ORDER BY (status IN ('closed','cancelled')), last_work_date`, params);
    return sendOk(reply, await caseViews(ctx, rows, false), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: ctx.scope.mode === "entity" ? "complete" : "partial" }));
  });

  app.get("/api/v1/offboarding-cases/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("offboarding.manage", "employee.read");
    const { id } = req.params as { id: string };
    const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
    const [v] = await caseViews(ctx, [c], true);
    const redacted = ctx.canSeeField("comp") ? [] : ["settlement_items.amount"];
    return sendOk(reply, v, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", redacted_fields: redacted }));
  });

  /** Mở hồ sơ nghỉ việc: employment active → exiting, ngày làm cuối, checklist bàn giao mặc định. */
  app.post("/api/v1/offboarding-cases", async (req, reply) =>
    withIdempotency(req, reply, "POST /offboarding-cases", async () => {
      const ctx = req.ctx;
      ctx.require("offboarding.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: zId, reason_kind: z.enum(["resignation", "mutual", "contract_end", "termination", "other"]), reason_note: z.string().trim().max(500).optional().nullable(), notice_date: zDate, last_work_date: zDate }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      if (b.last_work_date < b.notice_date) throw new DomainError("VALIDATION_FAILED", "Ngày làm cuối phải từ ngày nộp đơn", { fieldErrors: { last_work_date: "Sau ngày nộp đơn" } });
      if (b.last_work_date < ctx.today()) throw new DomainError("VALIDATION_FAILED", "Không mở hồ sơ nghỉ việc hồi tố; ngày làm cuối từ hôm nay", { fieldErrors: { last_work_date: `Từ ${vnDate(ctx.today())}` } });
      await assertNotLocked(ctx, e.id, b.last_work_date, "last_work_date");
      const emp = (await ctx.q<{ status: string; version: number; employee_code: string; hire_date: string }>("SELECT status, version, employee_code, hire_date::text AS hire_date FROM employments WHERE id = $1", [b.employment_id]))[0];
      if (emp.status !== "active") throw new DomainError("CONFLICT", `Chỉ mở hồ sơ nghỉ việc cho nhân sự đang làm (hiện: ${emp.status})`);
      const open = await ctx.q("SELECT id FROM offboarding_cases WHERE employment_id = $1 AND status IN ('draft','in_progress','final_pay_pending')", [b.employment_id]);
      if (open.length) throw new DomainError("CONFLICT", "Đã có hồ sơ nghỉ việc đang mở", { context: { case_id: open[0].id } });
      const mgr = (await ctx.q<{ manager_employment_id: string | null }>("SELECT manager_employment_id FROM assignments WHERE employment_id = $1 AND valid_from <= $2 ORDER BY valid_from DESC LIMIT 1", [b.employment_id, ctx.today()]))[0];
      const mgrUser = (await usersForEmployments(ctx, [mgr?.manager_employment_id])).get(mgr?.manager_employment_id ?? "") ?? null;
      const it = (await ctx.q<{ user_id: string }>("SELECT user_id FROM memberships WHERE 'it_admin' = ANY(roles) AND status = 'active' ORDER BY user_id LIMIT 1"))[0]?.user_id ?? null;
      const exit = addDays(b.last_work_date, 1);
      const id = newId("ofc");
      await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        assertTransition("employment", emp.status, "exiting");
        const g = await q.query("UPDATE employments SET status = 'exiting', work_status = 'notice', last_work_date = $2, exit_date = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $5 RETURNING id", [b.employment_id, b.last_work_date, exit, now, emp.version]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ nhân sự vừa thay đổi");
        await q.query("UPDATE assignments SET valid_to = $2, version = version + 1 WHERE employment_id = $1 AND valid_from < $2 AND (valid_to IS NULL OR valid_to > $2)", [b.employment_id, exit]);
        const retention = [
          { key: "legal_records", label: "Giữ lại hồ sơ pháp lý", detail: "Hợp đồng, quyết định nghỉ việc, chứng từ lương lưu theo quy định (có thời hạn lưu trữ).", action: "retain", until: `${Number(exit.slice(0, 4)) + 10}${exit.slice(4)}` },
          { key: "personal_data", label: "Xoá dữ liệu cá nhân không cần thiết", detail: "Dữ liệu không còn mục đích quản trị: xoá sau khi chốt hồ sơ, cần người rà soát xác nhận.", action: "delete_after_close", until: null }
        ];
        await q.query("INSERT INTO offboarding_cases (id, tenant_id, legal_entity_id, employment_id, reason_kind, reason_note, notice_date, last_work_date, exit_date, status, retention_rule_id, retention_plan, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'in_progress','ret_hr_standard',$10,$11,$12,$12,1)", [id, ctx.tenant.id, e.id, b.employment_id, b.reason_kind, b.reason_note ?? null, b.notice_date, b.last_work_date, exit, JSON.stringify(retention), ctx.user.id, now]);
        const tasks: [string, string, string, string, string | null, string][] = [
          ["handover", "Bàn giao công việc", "Tài liệu, đầu việc, khách hàng, quyền phụ trách", "manager", mgrUser, b.last_work_date],
          ["asset", "Thu hồi tài sản", "Laptop, thẻ ra vào, thiết bị được cấp", "it_admin", it, b.last_work_date],
          ["access", "Thu hồi tài khoản và quyền", "Email, TAKI PEOPLE OS, Drive, VPN", "it_admin", it, b.last_work_date],
          ["final_pay", "Chốt lương và khoản cuối kỳ", "Lương đến ngày làm cuối, phụ cấp, hoàn ứng; khoản tranh chấp xử lý riêng", "hr_ops", ctx.user.id, exit],
          ["document", "Quyết định nghỉ việc và hồ sơ BHXH", "Quyết định chấm dứt, xác nhận thời gian đóng BH", "hr_ops", ctx.user.id, exit]
        ];
        for (const [kind, title, scope, role, owner, due] of tasks) await q.query("INSERT INTO offboarding_tasks (id, tenant_id, case_id, kind, title, scope_note, owner_role, owner_user_id, status, provider_state, due_date, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'todo',$9,$10,1)", [`oft_${id.slice(4)}_${kind}`, ctx.tenant.id, id, kind, title, scope, role, owner, kind === "access" ? "not_sent" : "not_applicable", due]);
        await ctx.audit(q, { action: "offboarding.opened", object_type: "offboarding_case", object_id: id, summary: `Mở hồ sơ nghỉ việc ${emp.employee_code}, ngày làm cuối ${vnDate(b.last_work_date)}`, reason: b.reason_note ?? REASON_LABEL[b.reason_kind] });
        await ctx.outbox(q, { aggregate_type: "offboarding_case", aggregate_id: id, type: "OffboardingStarted", payload: { case_id: id, employment_id: b.employment_id, last_work_date: b.last_work_date } });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 201, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Cập nhật việc bàn giao: thu hồi quyền chỉ "xong" khi nhà cung cấp xác nhận; tranh chấp chỉ cho tài sản. */
  app.patch("/api/v1/offboarding-tasks/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /offboarding-tasks/:id", async () => {
      const ctx = req.ctx;
      ctx.requireAny("offboarding.manage", "employee.read", "self.portal");
      const { id } = req.params as { id: string };
      const b = zTaskPatch.parse(req.body ?? {});
      const t = (await ctx.q<TaskRow>(`SELECT ${TASK_COLS} FROM offboarding_tasks WHERE id = $1`, [id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      const c = await assertCaseVisible(ctx, await loadCase(ctx, t.case_id));
      if (!ctx.has("offboarding.manage") && t.owner_user_id !== ctx.user.id) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách việc hoặc HR được cập nhật");
      if (!["in_progress", "final_pay_pending"].includes(c.status)) throw new DomainError("CONFLICT", `Hồ sơ đang ở trạng thái ${c.status}`);
      if (Number(t.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Việc đã được cập nhật bởi người khác", { currentVersion: Number(t.version) });
      const status = b.status ?? t.status;
      const provider = b.provider_state ?? t.provider_state;
      if (b.provider_state && t.kind !== "access") throw new DomainError("VALIDATION_FAILED", "Trạng thái nhà cung cấp chỉ áp dụng cho thu hồi quyền", { fieldErrors: { provider_state: "Không áp dụng" } });
      if (status === "disputed" && t.kind !== "asset") throw new DomainError("VALIDATION_FAILED", "Chỉ tài sản có trạng thái tranh chấp", { fieldErrors: { status: "Không áp dụng" } });
      if (t.kind === "access" && status === "done" && provider !== "confirmed") throw new DomainError("VALIDATION_FAILED", "Chưa có xác nhận từ nhà cung cấp; không coi là đã thu hồi chỉ vì đã gửi yêu cầu", { fieldErrors: { provider_state: "Cần xác nhận" } });
      if (b.receiver_employment_id) { const r = await ctx.q("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2 AND status <> 'ended'", [b.receiver_employment_id, c.legal_entity_id]); if (!r.length || b.receiver_employment_id === c.employment_id) throw new DomainError("VALIDATION_FAILED", "Người nhận bàn giao không hợp lệ", { fieldErrors: { receiver_employment_id: "Không hợp lệ" } }); }
      await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        const r = await q.query("UPDATE offboarding_tasks SET status = $3, provider_state = $4, provider_checked_at = $5, receiver_employment_id = $6, note = $7, completed_at = $8, completed_by = $9, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, b.expected_version, status, provider, b.provider_state ? now : t.provider_checked_at, b.receiver_employment_id === undefined ? t.receiver_employment_id : b.receiver_employment_id, b.note === undefined ? t.note : b.note, status === "done" ? (t.status === "done" ? t.completed_at : now) : null, status === "done" ? (t.status === "done" ? t.completed_by : ctx.user.id) : null]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Việc đã được cập nhật bởi người khác");
        await q.query("UPDATE offboarding_cases SET updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
        await ctx.audit(q, { action: "offboarding.task_updated", object_type: "offboarding_task", object_id: id, summary: `Cập nhật "${t.title}": ${t.status} → ${status}${b.provider_state ? `, nhà cung cấp: ${provider}` : ""}`, reason: b.note ?? null });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, c.id))!], true);
      return { status: 200, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thêm khoản quyết toán: khoản xác định hoặc tranh chấp (tranh chấp không bị khấu trừ khi chưa có kết luận). */
  app.post("/api/v1/offboarding-cases/:id/settlement-items", async (req, reply) =>
    withIdempotency(req, reply, "POST /offboarding-cases/:id/settlement-items", async () => {
      const ctx = req.ctx;
      ctx.requireAny("offboarding.manage", "comp.propose");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ kind: z.enum(["salary", "allowance", "leave_payout", "reimbursement", "asset", "advance_recovery", "other"]), label: z.string().trim().min(3).max(200), amount: zMoney, direction: z.enum(["payable", "deduction"]), determination: z.enum(["determined", "disputed"]), source_ref: z.string().trim().max(120).optional().nullable(), note: z.string().trim().max(500).optional().nullable(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      if (b.kind === "asset" ? !ctx.has("offboarding.manage") : !(ctx.has("comp.propose") && ctx.canSeeField("comp"))) throw new DomainError("SCOPE_DENIED", b.kind === "asset" ? "Khoản tài sản do người quản lý nghỉ việc ghi nhận" : "Khoản lương/quyền lợi cần quyền C&B");
      if (b.determination === "disputed" && !b.note) throw new DomainError("VALIDATION_FAILED", "Khoản tranh chấp cần ghi chú nội dung tranh chấp", { fieldErrors: { note: "Bắt buộc" } });
      const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
      if (c.status !== "in_progress") throw new DomainError("CONFLICT", "Chỉ thêm khoản khi hồ sơ đang xử lý (chưa đề xuất kỳ cuối)");
      if (Number(c.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi", { currentVersion: Number(c.version) });
      const itemId = newId("osi");
      await ctx.tx(async (q) => {
        const g = await q.query("UPDATE offboarding_cases SET updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, b.expected_version, ctx.nowIso()]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi");
        await q.query("INSERT INTO offboarding_settlement_items (id, tenant_id, case_id, kind, label, amount, direction, determination, status, source_ref, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10,$11,$12,1)", [itemId, ctx.tenant.id, id, b.kind, b.label, b.amount, b.direction, b.determination, b.source_ref ?? null, b.note ?? null, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "offboarding.item_added", object_type: "offboarding_case", object_id: id, summary: `Thêm khoản ${b.determination === "disputed" ? "tranh chấp" : "xác định"}: ${b.label}`, reason: b.note ?? null });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 201, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Kết luận khoản tranh chấp: thành khoản xác định hoặc rút bỏ. */
  app.post("/api/v1/offboarding-settlement-items/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /offboarding-settlement-items/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.requireAny("offboarding.manage", "comp.propose");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ outcome: z.enum(["determined", "withdrawn"]), note: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const it = (await ctx.q<ItemRow>(`SELECT ${ITEM_COLS} FROM offboarding_settlement_items WHERE id = $1`, [id]))[0];
      if (!it) throw new DomainError("NOT_FOUND");
      const c = await assertCaseVisible(ctx, await loadCase(ctx, it.case_id));
      if (it.kind === "asset" ? !ctx.has("offboarding.manage") : !ctx.has("comp.propose")) throw new DomainError("SCOPE_DENIED");
      if (it.determination !== "disputed" || it.status !== "open") throw new DomainError("CONFLICT", "Chỉ kết luận khoản đang tranh chấp");
      if (Number(it.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Khoản đã thay đổi", { currentVersion: Number(it.version) });
      await ctx.tx(async (q) => {
        if (b.outcome === "determined") await q.query("UPDATE offboarding_settlement_items SET determination = 'determined', note = $2, version = version + 1 WHERE id = $1", [id, b.note]);
        else await q.query("UPDATE offboarding_settlement_items SET status = 'withdrawn', note = $2, version = version + 1 WHERE id = $1", [id, b.note]);
        await q.query("UPDATE offboarding_cases SET updated_at = $2, version = version + 1 WHERE id = $1", [c.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "offboarding.dispute_resolved", object_type: "offboarding_case", object_id: c.id, summary: `Kết luận tranh chấp "${it.label}": ${b.outcome === "determined" ? "thành khoản xác định" : "rút bỏ"}`, reason: b.note });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, c.id))!], true);
      return { status: 200, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Xem trước quyết toán (không ghi): chỉ khi có quyền xem lương; luôn gắn nhãn xem trước. */
  app.post("/api/v1/final-pay-previews", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("comp.read");
    if (!ctx.canSeeField("comp")) throw new DomainError("SCOPE_DENIED", "Trường lương bị chặn theo chính sách trường của bạn");
    const b = z.strictObject({ case_id: zId }).parse(req.body ?? {});
    const c = await assertCaseVisible(ctx, await loadCase(ctx, b.case_id));
    const p = await finalPayPreview(ctx, c);
    return sendOk(reply, p, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: p.assumptions.length ? "partial" : "complete", definition_version: p.engine_version, warnings: [p.label, ...p.assumptions, ...(p.rule_pack.verified ? [] : [`Bộ quy tắc ${p.rule_pack.id} chưa được xác minh: kết quả chỉ để minh hoạ`])] }));
  });

  /** Đề xuất kỳ cuối: gửi người duyệt cuối; bàn giao chưa xong là lỗi chặn; tranh chấp tài sản không chặn. */
  app.post("/api/v1/offboarding-cases/:id/submit-final", async (req, reply) =>
    withIdempotency(req, reply, "POST /offboarding-cases/:id/submit-final", async () => {
      const ctx = req.ctx;
      ctx.require("offboarding.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
      if (c.status !== "in_progress") throw new DomainError("CONFLICT", `Hồ sơ đang ở trạng thái ${c.status}`);
      if (Number(c.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi", { currentVersion: Number(c.version) });
      const tasks = await loadTasks(ctx, [id]);
      const bl = finalBlockers(tasks);
      if (bl.length) throw new DomainError("BLOCKERS_OPEN", bl.join("; "), { context: { blockers: bl } });
      const pending = await ctx.q("SELECT id FROM approval_requests WHERE kind = 'offboarding' AND subject_id = $1 AND state = 'pending'", [id]);
      if (pending.length) throw new DomainError("CONFLICT", "Đề xuất kỳ cuối đang chờ duyệt");
      const items = await loadItems(ctx, [id]);
      const emp = (await ctx.q<{ employee_code: string }>("SELECT employee_code FROM employments WHERE id = $1", [c.employment_id]))[0];
      const disputed = items.filter((i) => i.determination === "disputed" && i.status === "open").length;
      await ctx.tx(async (q) => {
        const g = await q.query<{ version: number }>("UPDATE offboarding_cases SET updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, b.expected_version, ctx.nowIso()]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi");
        const v = Number(g.rows[0].version);
        const aprId = await createApproval(ctx, q, { kind: "offboarding", subject_type: "offboarding_case", subject_id: id, subject_version: v, subject_hash: finalHash({ id, version: v }, items), title: `Quyết toán nghỉ việc ${emp.employee_code} (ngày làm cuối ${vnDate(c.last_work_date)})`, summary: disputed ? `${disputed} khoản tranh chấp tách riêng, không khấu trừ khi chưa kết luận` : "Không có khoản tranh chấp", requested_for_employment_id: c.employment_id, assignee_role: "final_approver", due_at: new Date(Date.parse(`${c.exit_date}T10:00:00Z`)).toISOString() });
        await q.query("UPDATE offboarding_cases SET approval_id = $2 WHERE id = $1", [id, aprId]);
        await ctx.audit(q, { action: "offboarding.final_submitted", object_type: "offboarding_case", object_id: id, summary: `Đề xuất kỳ cuối cho ${emp.employee_code}` });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 200, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/offboarding-cases/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /offboarding-cases/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("payroll.approve");
      const { id } = req.params as { id: string };
      const b = zDecision.parse(req.body ?? {});
      const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
      const r = await decideVia(ctx, c.approval_id, b);
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 200, body: { data: { case: v, approval: { id: r.approval.id, state: r.approval.state } }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đóng hồ sơ sau ngày nghỉ: employment exiting → ended; cần đã chốt kỳ cuối. */
  app.post("/api/v1/offboarding-cases/:id/close", async (req, reply) =>
    withIdempotency(req, reply, "POST /offboarding-cases/:id/close", async () => {
      const ctx = req.ctx;
      ctx.require("offboarding.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
      if (Number(c.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi", { currentVersion: Number(c.version) });
      assertTransition("offboarding_case", c.status, "closed");
      if (c.exit_date > ctx.today()) throw new DomainError("CONFLICT", `Chưa tới ngày nghỉ (${vnDate(c.exit_date)})`);
      const open = (await loadTasks(ctx, [id])).filter((t) => !DONE.has(t.status) && t.status !== "disputed");
      if (open.length) throw new DomainError("BLOCKERS_OPEN", `Còn việc chưa xong: ${open.map((t) => t.title).join(", ")}`);
      const emp = (await ctx.q<{ status: string }>("SELECT status FROM employments WHERE id = $1", [c.employment_id]))[0];
      await ctx.tx(async (q) => {
        await q.query("UPDATE offboarding_cases SET status = 'closed', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        if (emp.status === "exiting") {
          assertTransition("employment", "exiting", "ended");
          await q.query("UPDATE employments SET status = 'ended', updated_at = $2, version = version + 1 WHERE id = $1", [c.employment_id, ctx.nowIso()]);
        }
        await ctx.audit(q, { action: "offboarding.closed", object_type: "offboarding_case", object_id: id, summary: "Đóng hồ sơ nghỉ việc; áp dụng kế hoạch lưu trữ hồ sơ" });
        await ctx.outbox(q, { aggregate_type: "offboarding_case", aggregate_id: id, type: "OffboardingClosed", payload: { case_id: id, employment_id: c.employment_id } });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 200, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );
}
