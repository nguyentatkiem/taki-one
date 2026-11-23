/**
 * G3 · S17 Nghỉ phép và số dư.
 * GET /leave-balances · GET /leave-requests · POST /leave-requests/preview · POST /leave-requests
 * POST /leave-requests/:id/decide · POST /leave-requests/:id/cancel
 * - Số dư = ledger (balanceOf): opening + accrual + carryover + adjustment − taken − reserved − expired (NV001 = 6 ngày, T044).
 * - Thời lượng = giao khoảng xin nghỉ với lịch làm có trả lương theo roster đã công bố (T040 240/480; ngày không ca = 0, T041).
 * - Ledger có khoá nguồn duy nhất: duyệt hai lần/hai người chỉ ghi một lần (T042); huỷ release đúng lượng, replay không cộng hai lần (T043).
 * - Hết phép không tự chuyển nghỉ không lương (cần người dùng chọn loại khác). Kỳ đã khoá → không sửa trực tiếp (PERIOD_LOCKED).
 * - Lịch đội không lộ loại/lý do nghỉ nhạy cảm (ốm) cho người không có quyền.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { addDays, approveEntries, assertTransition, balanceOf, cancelEntries, checkSufficient, dateList, leaveDurationMinutes, localToUtc, materializeShift, newId, proposalHash, requestPosition, reserveEntries, toDays, type LedgerEntry } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { Ctx } from "../../context";
import { EMP_COLS, EMP_JOIN, EMP_JOIN_ON_EM, assertCanSee, dmy, envOf, monthBounds, pendingApproval, routeApprover, scopeFilter } from "./g3-common";
import { canDecideHint } from "./g3-exceptions";
import { isoOf, loadTemplates, periodFor, recalcDays, resolveTemplate, toTemplate, ymd, PUBLISHED_ASSIGNMENTS_SQL, type CalcEnv } from "./g3-time-calc";

const PERMS = ["leave.approve", "time.read"] as const;
const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Giờ dạng HH:MM");
const PreviewZ = z.strictObject({ leave_type_id: z.string().max(80), employment_id: z.string().max(80).optional(), date_from: dateZ, date_to: dateZ, start_time: hhmm.optional(), end_time: hhmm.optional() });
const CreateZ = PreviewZ.extend({ reason_private: z.string().trim().max(500).optional(), expected_minutes: z.number().int().min(0) });
const DecideZ = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().max(200).optional() });
const CancelZ = z.strictObject({ reason: z.string().trim().min(5).max(500), expected_version: z.number().int() });

const q2 = (ctx: Ctx): Queryable => ({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) });

export function leaveHash(r: { id: string; start_at: string; end_at: string; minutes: number; revision: number }): string {
  return proposalHash({ id: r.id, start: r.start_at, end: r.end_at, minutes: r.minutes, revision: r.revision });
}

function ledgerEntries(rows: Record<string, any>[]): (LedgerEntry & { id: string; leave_type_id: string; note: string | null; recorded_at: string })[] {
  return rows.map((r) => ({ id: r.id, leave_type_id: r.leave_type_id, kind: r.kind, minutes: Number(r.minutes), source_type: r.source_type, source_id: r.source_id, operation: r.operation, revision: Number(r.revision), effective_date: ymd(r.effective_date), note: r.note ?? null, recorded_at: isoOf(r.recorded_at) }));
}

async function insertLedger(q: Queryable, tenantId: string, empId: string, leaveTypeId: string, entries: LedgerEntry[], now: string, note: string | null): Promise<number> {
  let n = 0;
  for (const en of entries) {
    const r = await q.query(
      `INSERT INTO leave_ledger (id, tenant_id, employment_id, leave_type_id, kind, minutes, source_type, source_id, operation, revision, effective_date, note, recorded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (tenant_id, source_type, source_id, operation, revision) DO NOTHING RETURNING id`,
      [newId("ll"), tenantId, empId, leaveTypeId, en.kind, en.minutes, en.source_type, en.source_id, en.operation, en.revision, en.effective_date, note, now]
    );
    n += r.rows.length;
  }
  return n;
}

/** Tính thời lượng nghỉ theo ca đã công bố của chính người đó (đã trừ nghỉ giữa ca không trả, ngày không ca = 0). */
async function computeLeave(q: Queryable, env: CalcEnv, empId: string, b: z.infer<typeof PreviewZ>) {
  if (b.date_to < b.date_from) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc trước ngày bắt đầu", { fieldErrors: { date_to: "Sau ngày bắt đầu" } });
  if (dateList(b.date_from, addDays(b.date_to, 1)).length > 62) throw new DomainError("VALIDATION_FAILED", "Một đơn tối đa 62 ngày", { fieldErrors: { date_to: "Quá dài" } });
  const tz = env.timezone;
  const start = localToUtc(b.date_from, b.start_time ?? "00:00", tz);
  const end = b.end_time ? localToUtc(b.date_to, b.end_time, tz) : localToUtc(addDays(b.date_to, 1), "00:00", tz);
  if (end <= start) throw new DomainError("VALIDATION_FAILED", "Giờ kết thúc phải sau giờ bắt đầu", { fieldErrors: { end_time: "Sau giờ bắt đầu" } });
  const templates = await loadTemplates(q, env.legal_entity_id);
  const asg = (await q.query(`${PUBLISHED_ASSIGNMENTS_SQL} AND sa.employment_id = $2 AND sa.business_date >= $3 AND sa.business_date <= $4 ORDER BY sa.business_date`, [env.legal_entity_id, empId, addDays(b.date_from, -1), b.date_to])).rows;
  const hol = new Map((await q.query("SELECT h.date, h.name FROM holidays h JOIN holiday_calendars c ON c.id = h.calendar_id WHERE c.legal_entity_id = $1 AND h.date >= $2 AND h.date <= $3", [env.legal_entity_id, b.date_from, b.date_to])).rows.map((r) => [ymd(r.date), r.name as string]));
  const days: { date: string; shift_code: string | null; scheduled: number; minutes: number; note: string | null }[] = [];
  let total = 0;
  for (const d of dateList(addDays(b.date_from, -1), addDays(b.date_to, 1))) {
    const a = asg.find((x) => ymd(x.business_date) === d);
    const tpl = a ? resolveTemplate(templates, a.shift_template_id, d) : null;
    const shift = tpl ? materializeShift(d, toTemplate(tpl), tz) : null;
    const m = shift ? leaveDurationMinutes({ start, end }, [shift]) : 0;
    if (d < b.date_from && !m) continue;
    total += m;
    days.push({ date: d, shift_code: tpl?.code ?? null, scheduled: shift?.expected_minutes ?? 0, minutes: m, note: !shift ? (hol.get(d) ? `Ngày lễ: ${hol.get(d)} (không trừ)` : "Không có ca làm (không trừ)") : m === 0 ? "Ngoài giờ làm theo lịch" : m < shift.expected_minutes ? "Một phần ca" : null });
  }
  return { start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), minutes: total, days };
}

async function balanceFor(q: Queryable, empId: string) {
  const types = (await q.query("SELECT * FROM leave_types WHERE status = 'active' ORDER BY code")).rows;
  const entries = ledgerEntries((await q.query("SELECT * FROM leave_ledger WHERE employment_id = $1 ORDER BY effective_date, recorded_at, id", [empId])).rows);
  return { types, entries };
}

// ---------------------------------------------------------------- approval handler

async function applyLeaveDecision(ctx: Ctx, q: Queryable, a: ApprovalRow, d: { decision: "approved" | "rejected"; reason?: string | null }) {
  const r = (await q.query("SELECT lr.*, lt.deducts_balance, lt.code AS type_code FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = $1", [a.subject_id])).rows[0];
  if (!r) throw new DomainError("NOT_FOUND");
  const env = envOf(ctx);
  const entries = ledgerEntries((await q.query("SELECT * FROM leave_ledger WHERE source_id = $1", [r.id])).rows);
  const pos = requestPosition(entries, r.id);
  const startDate = ymd(r.start_at);
  if (d.decision === "approved") {
    assertTransition("leave_request", r.status, "approved");
    let posted = 0;
    if (r.deducts_balance) posted = await insertLedger(q, ctx.tenant.id, r.employment_id, r.leave_type_id, approveEntries(r.id, Number(r.revision), Number(r.minutes), startDate, pos.reserved > 0), env.now, null);
    await q.query("UPDATE leave_requests SET status = 'approved', approver_id = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, env.now, d.reason ?? null]);
    const days = dateList(startDate, addDays(ymd(isoOf(r.end_at)), 1)).filter((x) => x < env.today);
    if (days.length) await recalcDays(q, env, days.map((x) => ({ employment_id: r.employment_id, business_date: x })), { reason: `duyệt nghỉ ${r.id}` });
    await ctx.outbox(q, { aggregate_type: "leave_request", aggregate_id: r.id, type: "LeaveLedgerPosted", payload: { leave_request_id: r.id, employment_id: r.employment_id, operation: "approve", entries: posted } });
    return { leave_request_id: r.id, status: "approved", ledger_entries_posted: posted };
  }
  assertTransition("leave_request", r.status, "rejected");
  const posted = await insertLedger(q, ctx.tenant.id, r.employment_id, r.leave_type_id, cancelEntries(r.id, Number(r.revision), pos, startDate), env.now, "Giải phóng giữ chỗ khi từ chối");
  await q.query("UPDATE leave_requests SET status = 'rejected', approver_id = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, env.now, d.reason ?? null]);
  await ctx.outbox(q, { aggregate_type: "leave_request", aggregate_id: r.id, type: "LeaveLedgerPosted", payload: { leave_request_id: r.id, employment_id: r.employment_id, operation: "reject", entries: posted } });
  return { leave_request_id: r.id, status: "rejected", ledger_entries_posted: posted };
}

registerApprovalHandler("leave", {
  permission: "leave.approve",
  currentHash: async (_ctx, q, a) => {
    const r = (await q.query("SELECT id, start_at, end_at, minutes, revision FROM leave_requests WHERE id = $1", [a.subject_id])).rows[0];
    return r ? leaveHash({ id: r.id, start_at: isoOf(r.start_at), end_at: isoOf(r.end_at), minutes: Number(r.minutes), revision: Number(r.revision) }) : null;
  },
  validate: async (_ctx, q, a) => {
    const r = (await q.query("SELECT status FROM leave_requests WHERE id = $1", [a.subject_id])).rows[0];
    if (!r) throw new DomainError("NOT_FOUND");
    if (r.status !== "submitted") throw new DomainError("CONFLICT", `Đơn nghỉ đang ở trạng thái ${r.status}`);
  },
  apply: applyLeaveDecision
});

// ---------------------------------------------------------------- route

export async function registerLeaveRoutes(app: FastifyInstance) {
  app.get("/api/v1/leave-balances", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const qs = z.object({ employment_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const empId = qs.employment_id ?? ctx.scope.employment_id;
    if (!empId) return sendOk(reply, { employee: null, balances: [], ledger: [], requests: [], leave_types: [], message: "Tài khoản không gắn hồ sơ nhân sự; chọn một nhân viên trong phạm vi để xem sổ phép" }, ctx.meta());
    await assertCanSee(ctx, empId, [...PERMS]);
    const emp = (await ctx.q(`SELECT em.id, ${EMP_COLS}, ua.fte FROM employments em ${EMP_JOIN_ON_EM} WHERE em.id = $1 AND em.legal_entity_id = $2`, [empId, e.id]))[0];
    const { types, entries } = await balanceFor(q2(ctx), empId);
    const perDay = Math.round(480 * Number(emp?.fte ?? 1));
    const balances = types.filter((t) => t.deducts_balance).map((t) => {
      const es = entries.filter((x) => x.leave_type_id === t.id);
      const b = balanceOf(es);
      const days = (m: number) => toDays(m, perDay);
      return { leave_type_id: t.id, code: t.code, name: t.name, minutes: b, days: { opening: days(b.opening), accrual: days(b.accrual), carryover: days(b.carryover), adjustment: days(b.adjustment), taken: days(b.taken), reserved: days(b.reserved), expired: days(b.expired), available: days(b.available) }, formula: `${days(b.opening)} + ${days(b.accrual)}${b.carryover ? ` + ${days(b.carryover)}` : ""}${b.adjustment ? ` ${b.adjustment >= 0 ? "+" : "−"} ${days(Math.abs(b.adjustment))}` : ""} − ${days(b.taken)} − ${days(b.reserved)}${b.expired ? ` − ${days(b.expired)}` : ""} = ${days(b.available)}` };
    });
    const sign: Record<string, number> = { opening: 1, accrual: 1, carryover: 1, adjustment: 1, taken: -1, reserve: -1, release: 1, expire: -1 };
    let run = 0;
    const ledger = entries.map((x) => {
      const signed = (sign[x.kind] ?? 1) * x.minutes;
      run += signed;
      return { ...x, signed_minutes: signed, running_available_minutes: run, running_available_days: toDays(run, perDay) };
    });
    const reqs = await ctx.q("SELECT lr.*, lt.name AS type_name, lt.code AS type_code FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employment_id = $1 ORDER BY lr.start_at DESC LIMIT 50", [empId]);
    const self = empId === ctx.scope.employment_id;
    const redacted = new Set<string>();
    return sendOk(reply, {
      employee: emp ? { employment_id: empId, employee_code: emp.employee_code, full_name: emp.full_name, unit_name: emp.unit_name, minutes_per_day: perDay } : null,
      balances,
      ledger: ledger.reverse(),
      requests: reqs.map((r) => {
        const showReason = self || ctx.canSeeField("pii");
        if (!showReason && r.reason_private) redacted.add("reason_private");
        return { id: r.id, leave_type_id: r.leave_type_id, type_name: r.type_name, type_code: r.type_code, start_at: iso(r.start_at), end_at: iso(r.end_at), minutes: Number(r.minutes), days: toDays(Number(r.minutes), perDay), status: r.status, reason_private: showReason ? r.reason_private : null, decision_reason: r.decision_reason, created_at: iso(r.created_at), version: Number(r.version), can_cancel: ["submitted", "approved"].includes(r.status) && (self || ctx.has("leave.approve")) };
      }),
      leave_types: types.map((t) => ({ id: t.id, code: t.code, name: t.name, paid: t.paid, deducts_balance: t.deducts_balance, requires_document: t.requires_document, privacy_level: t.privacy_level }))
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "leave-ledger@1", redacted_fields: [...redacted] }));
  });

  app.get("/api/v1/leave-requests", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const qs = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), status: z.enum(["all", "submitted", "approved", "rejected", "cancelled"]).default("all"), unit_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const month = qs.month ?? ctx.today().slice(0, 7);
    const { from, toExcl } = monthBounds(month);
    const env = envOf(ctx);
    const params: unknown[] = [e.id, new Date(localToUtc(from, "00:00", env.timezone)).toISOString(), new Date(localToUtc(toExcl, "00:00", env.timezone)).toISOString()];
    const sf = await scopeFilter(ctx, "lr.employment_id", params, [...PERMS]);
    let unitSql = "";
    if (qs.unit_id) {
      params.push(qs.unit_id);
      unitSql = ` AND ua.unit_id = $${params.length}`;
    }
    const rows = await ctx.q(
      `SELECT lr.*, lt.name AS type_name, lt.code AS type_code, lt.privacy_level, lt.paid, ${EMP_COLS} FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id ${EMP_JOIN("lr.employment_id")}
        WHERE em.legal_entity_id = $1 AND lr.start_at < $3 AND lr.end_at > $2${sf.sql}${unitSql} ORDER BY lr.start_at, em.employee_code`,
      params
    );
    const p2: unknown[] = [e.id];
    const sf2 = await scopeFilter(ctx, "lr.employment_id", p2, [...PERMS]);
    const pendingRows = await ctx.q(
      `SELECT lr.*, lt.name AS type_name, lt.code AS type_code, lt.privacy_level, ${EMP_COLS} FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id ${EMP_JOIN("lr.employment_id")}
        WHERE em.legal_entity_id = $1 AND lr.status = 'submitted'${sf2.sql} ORDER BY lr.created_at`,
      p2
    );
    const redacted = new Set<string>();
    const shape = async (r: Record<string, any>) => {
      const self = r.employment_id === ctx.scope.employment_id;
      const apr = r.status === "submitted" ? await pendingApproval(q2(ctx), "leave_request", r.id) : null;
      const approver = apr?.assignee_id === ctx.user.id;
      const sensitive = r.privacy_level === "sensitive" && !self && !ctx.canSeeField("pii");
      const showReason = self || ctx.canSeeField("pii") || approver;
      if (sensitive) redacted.add("leave_type");
      if (!showReason && r.reason_private) redacted.add("reason_private");
      const hint = apr ? await canDecideHint(ctx, apr, r.employment_id, "leave.approve") : { ok: false, reason: null };
      return {
        id: r.id, employment_id: r.employment_id, employee_code: r.employee_code, full_name: r.full_name, unit_name: r.unit_name,
        leave_type_id: sensitive ? null : r.leave_type_id, type_name: sensitive ? null : r.type_name, type_code: sensitive ? null : r.type_code, label: sensitive ? "Vắng mặt (lý do riêng)" : r.type_name,
        start_at: iso(r.start_at), end_at: iso(r.end_at), minutes: Number(r.minutes), status: r.status, reason_private: showReason ? r.reason_private : null,
        created_at: iso(r.created_at), version: Number(r.version), approval: apr ? { id: apr.id, subject_hash: apr.subject_hash, state: apr.state, assignee_role: apr.assignee_role, can_decide: hint.ok, can_decide_reason: hint.reason } : null
      };
    };
    const items = [];
    for (const r of rows) if (qs.status === "all" ? ["submitted", "approved"].includes(r.status) : r.status === qs.status) items.push(await shape(r));
    const pending = [];
    for (const r of pendingRows) pending.push(await shape(r));
    const holidays = await ctx.q("SELECT h.date, h.name, h.paid FROM holidays h JOIN holiday_calendars c ON c.id = h.calendar_id WHERE c.legal_entity_id = $1 AND h.date >= $2 AND h.date < $3", [e.id, from, toExcl]);
    return sendOk(reply, { month, items, pending, holidays: holidays.map((h) => ({ date: ymd(h.date), name: h.name, paid: h.paid })), self_only: sf.selfOnly }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: [...redacted] }));
  });

  app.post("/api/v1/leave-requests/preview", async (req, reply) =>
    withIdempotency(req, reply, "POST /leave-requests/preview", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = PreviewZ.parse(req.body ?? {});
      const empId = b.employment_id ?? ctx.scope.employment_id;
      if (!empId) throw new DomainError("SCOPE_DENIED", "Tài khoản không gắn hồ sơ nhân sự");
      await assertCanSee(ctx, empId, ["leave.approve"]);
      const lt = (await ctx.q("SELECT * FROM leave_types WHERE id = $1 AND legal_entity_id = $2 AND status = 'active'", [b.leave_type_id, e.id]))[0];
      if (!lt) throw new DomainError("VALIDATION_FAILED", "Loại nghỉ không hợp lệ", { fieldErrors: { leave_type_id: "Không hợp lệ" } });
      const calc = await computeLeave(q2(ctx), env, empId, b);
      const overlaps = await ctx.q("SELECT id, start_at, end_at, status FROM leave_requests WHERE employment_id = $1 AND status IN ('submitted','approved') AND start_at < $3 AND end_at > $2", [empId, calc.start_at, calc.end_at]);
      const { entries } = await balanceFor(q2(ctx), empId);
      const bal = balanceOf(entries.filter((x) => x.leave_type_id === lt.id));
      const suff = lt.deducts_balance ? checkSufficient(bal, calc.minutes) : { ok: true, shortfall: 0 };
      const locked = [];
      for (const d of calc.days.filter((x) => x.minutes > 0)) {
        const p = await periodFor(q2(ctx), e.id, d.date);
        if (p?.status === "locked") locked.push(d.date);
      }
      return { status: 200, body: { data: { ...calc, leave_type: { id: lt.id, code: lt.code, name: lt.name, paid: lt.paid, deducts_balance: lt.deducts_balance, requires_document: lt.requires_document }, balance: lt.deducts_balance ? { available_minutes: bal.available, reserved_minutes: bal.reserved, after_minutes: bal.available - calc.minutes } : null, sufficient: suff.ok, shortfall_minutes: suff.shortfall, overlaps: overlaps.map((o) => ({ id: o.id, start_at: iso(o.start_at), end_at: iso(o.end_at), status: o.status })), locked_dates: locked, can_submit: calc.minutes > 0 && suff.ok && !overlaps.length && !locked.length, blockers: [...(calc.minutes <= 0 ? ["Khoảng xin nghỉ không có thời gian làm việc theo lịch (không trừ phép)"] : []), ...(!suff.ok ? [`Không đủ số dư (thiếu ${suff.shortfall} phút); hệ thống không tự chuyển sang nghỉ không lương, hãy chọn loại nghỉ khác hoặc rút ngắn`] : []), ...(overlaps.length ? ["Trùng với đơn nghỉ đã gửi/đã duyệt"] : []), ...(locked.length ? ["Có ngày thuộc kỳ công đã khoá; dùng điều chỉnh"] : [])] }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: false })
  );

  app.post("/api/v1/leave-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /leave-requests", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = CreateZ.parse(req.body ?? {});
      const empId = b.employment_id ?? ctx.scope.employment_id;
      if (!empId) throw new DomainError("SCOPE_DENIED", "Tài khoản không gắn hồ sơ nhân sự");
      const self = empId === ctx.scope.employment_id;
      if (!self) ctx.require("leave.approve");
      else ctx.requireAny("self.portal", "leave.approve");
      await ctx.assertEmploymentVisible(empId);
      const lt = (await ctx.q("SELECT * FROM leave_types WHERE id = $1 AND legal_entity_id = $2 AND status = 'active'", [b.leave_type_id, e.id]))[0];
      if (!lt) throw new DomainError("VALIDATION_FAILED", "Loại nghỉ không hợp lệ", { fieldErrors: { leave_type_id: "Không hợp lệ" } });
      const calc = await computeLeave(q2(ctx), env, empId, b);
      if (calc.minutes <= 0) throw new DomainError("VALIDATION_FAILED", "Khoảng xin nghỉ không có thời gian làm việc theo lịch nên không trừ phép (ngày nghỉ, ngày lễ hoặc ngoài giờ ca)", { fieldErrors: { date_from: "Không có ca làm" }, context: { minutes: 0 } });
      if (calc.minutes !== b.expected_minutes) throw new DomainError("VERSION_CONFLICT", `Thời lượng tính lại theo lịch là ${calc.minutes} phút (bạn xem ${b.expected_minutes} phút); hãy xem lại trước khi gửi`, { context: { minutes: calc.minutes } });
      const overlaps = await ctx.q("SELECT id FROM leave_requests WHERE employment_id = $1 AND status IN ('submitted','approved') AND start_at < $3 AND end_at > $2", [empId, calc.start_at, calc.end_at]);
      if (overlaps.length) throw new DomainError("TEMPORAL_OVERLAP", "Trùng với đơn nghỉ đã gửi hoặc đã duyệt", { context: { leave_request_ids: overlaps.map((o) => o.id) } });
      for (const d of calc.days.filter((x) => x.minutes > 0)) {
        const p = await periodFor(q2(ctx), e.id, d.date);
        if (p?.status === "locked") throw new DomainError("PERIOD_LOCKED", `Ngày ${dmy(d.date)} thuộc kỳ công đã khoá; dùng điều chỉnh hồi tố`);
      }
      const { entries } = await balanceFor(q2(ctx), empId);
      const bal = balanceOf(entries.filter((x) => x.leave_type_id === lt.id));
      if (lt.deducts_balance) {
        const s = checkSufficient(bal, calc.minutes);
        if (!s.ok) {
          const ul = (await ctx.q("SELECT id, name FROM leave_types WHERE legal_entity_id = $1 AND code = 'UL' AND status = 'active'", [e.id]))[0];
          throw new DomainError("VALIDATION_FAILED", `Không đủ số dư ${lt.name} (thiếu ${s.shortfall} phút). Hệ thống không tự chuyển sang nghỉ không lương; hãy chọn loại nghỉ khác hoặc rút ngắn thời gian.`, { fieldErrors: { leave_type_id: "Không đủ số dư" }, context: { shortfall_minutes: s.shortfall, available_minutes: bal.available, options: ul ? [{ leave_type_id: ul.id, label: ul.name }] : [] } });
        }
      }
      const emp = (await ctx.q("SELECT employee_code FROM employments WHERE id = $1", [empId]))[0];
      await ctx.visibleEmploymentIds();
      const id = newId("lr");
      const hash = leaveHash({ id, start_at: calc.start_at, end_at: calc.end_at, minutes: calc.minutes, revision: 1 });
      const out = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO leave_requests (id, tenant_id, employment_id, leave_type_id, start_at, end_at, minutes, status, reason_private, revision, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'submitted',$8,1,$9,$10,1)`,
          [id, ctx.tenant.id, empId, lt.id, calc.start_at, calc.end_at, calc.minutes, b.reason_private ?? null, ctx.user.id, env.now]
        );
        let reserved = 0;
        if (lt.deducts_balance && lt.reserve_on_submit) reserved = await insertLedger(q, ctx.tenant.id, empId, lt.id, reserveEntries(id, 1, calc.minutes, b.date_from), env.now, null);
        const route = await routeApprover(q, empId, b.date_from, ctx.user.id);
        const aprId = await createApproval(ctx, q, { kind: "leave", subject_type: "leave_request", subject_id: id, subject_hash: hash, title: `${lt.name} ${emp?.employee_code ?? ""} (${toDays(calc.minutes)} ngày, ${dmy(b.date_from)}${b.date_to !== b.date_from ? ` - ${dmy(b.date_to)}` : ""})`, summary: null, requested_for_employment_id: empId, assignee_role: route.assignee_role, assignee_id: route.assignee_id, due_at: new Date(Date.parse(env.now) + 2 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "leave_request.submitted", object_type: "leave_request", object_id: id, summary: `Gửi đơn ${lt.name} ${calc.minutes} phút từ ${dmy(b.date_from)}` });
        await ctx.outbox(q, { aggregate_type: "leave_request", aggregate_id: id, type: "LeaveLedgerPosted", payload: { leave_request_id: id, employment_id: empId, operation: "reserve", entries: reserved } });
        return { id, status: "submitted", minutes: calc.minutes, days: calc.days, approval_id: aprId, subject_hash: hash, assignee_role: route.assignee_role, assignee_id: route.assignee_id, reserved_minutes: reserved ? calc.minutes : 0 };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/leave-requests/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /leave-requests/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("leave.approve");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = DecideZ.parse(req.body ?? {});
      const r = (await ctx.q("SELECT lr.* FROM leave_requests lr JOIN employments em ON em.id = lr.employment_id WHERE lr.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(r.employment_id);
      if (r.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự duyệt đơn nghỉ của chính mình");
      const apr = await pendingApproval(q2(ctx), "leave_request", id);
      if (!apr || apr.state !== "pending") throw new DomainError("CONFLICT", "Đơn nghỉ không còn chờ duyệt", { context: { state: apr?.state ?? r.status } });
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: b.decision, reason: b.reason ?? null, expected_subject_hash: b.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/leave-requests/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /leave-requests/:id/cancel", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = CancelZ.parse(req.body ?? {});
      const r = (await ctx.q("SELECT lr.*, lt.deducts_balance FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id JOIN employments em ON em.id = lr.employment_id WHERE lr.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      const self = r.employment_id === ctx.scope.employment_id;
      if (!self) ctx.require("leave.approve");
      await ctx.assertEmploymentVisible(r.employment_id);
      assertVersion(Number(r.version), b.expected_version, "Đơn nghỉ");
      assertTransition("leave_request", r.status, "cancelled");
      const startDate = ymd(isoOf(r.start_at));
      const endDate = ymd(isoOf(r.end_at));
      if (r.status === "approved") {
        for (const d of dateList(startDate, addDays(endDate, 1))) {
          const p = await periodFor(q2(ctx), e.id, d);
          if (p?.status === "locked") throw new DomainError("PERIOD_LOCKED", `Ngày ${dmy(d)} thuộc kỳ công đã khoá; không sửa trực tiếp sổ phép lịch sử, dùng điều chỉnh`);
        }
      }
      const out = await ctx.tx(async (q) => {
        const u = await q.query("UPDATE leave_requests SET status = 'cancelled', cancelled_reason = $2, decided_at = COALESCE(decided_at, $3), version = version + 1 WHERE id = $1 AND version = $4 RETURNING version", [id, b.reason, env.now, b.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đơn nghỉ vừa thay đổi", { currentVersion: Number(r.version) });
        const entries = ledgerEntries((await q.query("SELECT * FROM leave_ledger WHERE source_id = $1", [id])).rows);
        const pos = requestPosition(entries, id);
        const posted = r.deducts_balance ? await insertLedger(q, ctx.tenant.id, r.employment_id, r.leave_type_id, cancelEntries(id, Number(r.revision), pos, startDate), env.now, `Huỷ đơn: ${b.reason}`) : 0;
        await q.query("UPDATE approval_requests SET state = 'cancelled', updated_at = $2, version = version + 1 WHERE subject_type = 'leave_request' AND subject_id = $1 AND state = 'pending'", [id, env.now]);
        if (r.status === "approved") {
          const days = dateList(startDate, addDays(endDate, 1)).filter((x) => x < env.today);
          if (days.length) await recalcDays(q, env, days.map((x) => ({ employment_id: r.employment_id, business_date: x })), { reason: `huỷ nghỉ ${id}` });
        }
        await ctx.audit(q, { action: "leave_request.cancelled", object_type: "leave_request", object_id: id, summary: `Huỷ đơn nghỉ (giải phóng ${pos.reserved} phút giữ chỗ, hoàn ${pos.taken} phút đã dùng)`, reason: b.reason });
        await ctx.outbox(q, { aggregate_type: "leave_request", aggregate_id: id, type: "LeaveLedgerPosted", payload: { leave_request_id: id, employment_id: r.employment_id, operation: "cancel", entries: posted } });
        return { id, status: "cancelled", released_minutes: pos.reserved, reversed_minutes: pos.taken, ledger_entries_posted: posted, version: Number(u.rows[0].version) };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
