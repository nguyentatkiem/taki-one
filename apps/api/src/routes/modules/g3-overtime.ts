/**
 * G3 · S18 Làm thêm giờ và công tác.
 * GET /overtime-requests · POST /overtime-requests · POST /overtime-requests/:id/consent · POST /overtime-requests/:id/decide
 * POST /overtime-reconciliations · POST /business-trips · POST /business-trips/:id/decide
 * - Đề nghị, đồng ý, duyệt, thực tế, được trả là các giá trị riêng (T046: 120/120/90). Duyệt không tự thành phút được trả.
 * - Thực tế đo từ log (phần ngoài lịch giao khoảng OT); trả = min(thực tế trong khoảng duyệt, phút duyệt).
 * - Vượt giới hạn hồ sơ quy tắc → escalate cho HR, KHÔNG xoá/cắt giờ thực tế (T047).
 * - Công tác/làm từ xa là trạng thái công việc, không trừ phép (T048).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { addDays, dateList, intersect, localToUtc, materializeShift, minutesOf, newId, nightSpans, normalize, proposalHash, subtract } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { Ctx } from "../../context";
import { EMP_COLS, EMP_JOIN, assertCanSee, dmy, envOf, monthBounds, pendingApproval, routeApprover, scopeFilter } from "./g3-common";
import { canDecideHint, periodByKey } from "./g3-exceptions";
import { computeEmploymentDay, isWeekday, isoOf, loadCalcInputs, periodFor, recalcDays, resolveTemplate, toTemplate, ymd, type CalcEnv } from "./g3-time-calc";

const PERMS = ["overtime.approve", "time.read"] as const;
const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Giờ dạng HH:MM");
const CreateZ = z.strictObject({ employment_id: z.string().max(80).optional(), business_date: dateZ, start: hhmm, end: hhmm, end_day: z.number().int().min(0).max(1).default(0), reason: z.string().trim().min(5).max(500), consent: z.enum(["given", "pending", "not_required"]).default("pending") });
const ConsentZ = z.strictObject({ consent: z.enum(["given", "declined"]), expected_version: z.number().int() });
const DecideZ = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().max(200).optional() });
const ReconZ = z.strictObject({ overtime_request_id: z.string().max(80).optional(), period: z.string().regex(/^\d{4}-\d{2}$/).optional(), employment_id: z.string().max(80).optional() });
const TripZ = z.strictObject({ employment_id: z.string().max(80).optional(), kind: z.enum(["business_trip", "remote"]), date_from: dateZ, date_to: dateZ, destination: z.string().trim().max(200).optional(), purpose: z.string().trim().min(5).max(500) });
const TripDecideZ = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(500).optional(), expected_version: z.number().int() });

const q2 = (ctx: Ctx): Queryable => ({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) });
export const otHash = (id: string, minutes: number) => proposalHash({ id, minutes });

async function ruleProfile(q: Queryable, entityId: string) {
  return (await q.query("SELECT * FROM time_rule_profiles WHERE legal_entity_id = $1 ORDER BY valid_from DESC LIMIT 1", [entityId])).rows[0] ?? null;
}

/** Thực tế/được trả/đêm của một đề nghị OT từ khoảng làm đã ghép (không lấy theo giờ đăng ký). */
async function measureOt(q: Queryable, env: CalcEnv, ot: Record<string, any>) {
  const d = ymd(ot.business_date);
  const inp = await loadCalcInputs(q, env, [ot.employment_id], d, addDays(d, 1));
  const r = computeEmploymentDay(inp, ot.employment_id, d, env.timezone);
  const span = { start: Date.parse(isoOf(ot.requested_start)), end: Date.parse(isoOf(ot.requested_end)) };
  const worked = normalize(r?.intervals ?? []);
  const outside = r?.shift ? subtract(worked, r.shift.blocks) : worked;
  const actualSpans = intersect(outside, [span]);
  const actual = minutesOf(actualSpans);
  const approved = ot.approved_minutes === null || ot.approved_minutes === undefined ? null : Number(ot.approved_minutes);
  const payable = approved === null ? 0 : Math.min(actual, approved);
  const night = actualSpans.length ? minutesOf(intersect(actualSpans, nightSpans(actualSpans[0].start, actualSpans[actualSpans.length - 1].end, env.timezone, { start: "22:00", end: "06:00" }))) : 0;
  return { actual, payable, night: Math.min(night, payable), intervals: actualSpans.map((s) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString() })) };
}

// ---------------------------------------------------------------- approval handler

async function applyOt(ctx: Ctx, q: Queryable, a: ApprovalRow, d: { decision: "approved" | "rejected"; reason?: string | null }) {
  const o = (await q.query("SELECT * FROM overtime_requests WHERE id = $1", [a.subject_id])).rows[0];
  if (!o) throw new DomainError("NOT_FOUND");
  const env = envOf(ctx);
  if (d.decision === "rejected") {
    await q.query("UPDATE overtime_requests SET status = 'rejected', approver_id = $2, decided_at = $3, version = version + 1 WHERE id = $1", [o.id, ctx.user.id, env.now]);
    return { overtime_request_id: o.id, status: "rejected" };
  }
  await q.query("UPDATE overtime_requests SET status = 'approved', approved_minutes = requested_minutes, approver_id = $2, decided_at = $3, version = version + 1 WHERE id = $1", [o.id, ctx.user.id, env.now]);
  const date = ymd(o.business_date);
  if (date < env.today) await recalcDays(q, env, [{ employment_id: o.employment_id, business_date: date }], { reason: `duyệt OT ${o.id}` });
  await ctx.outbox(q, { aggregate_type: "overtime_request", aggregate_id: o.id, type: "OvertimeApproved", payload: { overtime_request_id: o.id, employment_id: o.employment_id, business_date: date } });
  return { overtime_request_id: o.id, status: "approved", approved_minutes: Number(o.requested_minutes), note: "Phút được duyệt chưa phải phút được trả; cần đối soát với log thực tế." };
}

registerApprovalHandler("overtime", {
  permission: "overtime.approve",
  currentHash: async (_ctx, q, a) => {
    const o = (await q.query("SELECT id, requested_minutes FROM overtime_requests WHERE id = $1", [a.subject_id])).rows[0];
    return o ? otHash(o.id, Number(o.requested_minutes)) : null;
  },
  validate: async (_ctx, q, a, d) => {
    const o = (await q.query("SELECT status, consent FROM overtime_requests WHERE id = $1", [a.subject_id])).rows[0];
    if (!o) throw new DomainError("NOT_FOUND");
    if (!["submitted", "escalated"].includes(o.status)) throw new DomainError("CONFLICT", `Đề nghị OT đang ở trạng thái ${o.status}`);
    if (d.decision === "approved" && !["given", "not_required"].includes(o.consent)) throw new DomainError("VALIDATION_FAILED", "Người lao động chưa đồng ý làm thêm; không thể duyệt", { fieldErrors: { consent: "Chưa đồng ý" } });
  },
  apply: applyOt
});

// ---------------------------------------------------------------- route

export async function registerOvertimeRoutes(app: FastifyInstance) {
  app.get("/api/v1/overtime-requests", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const qs = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), status: z.string().max(20).optional(), unit_id: z.string().max(80).optional(), q: z.string().trim().max(100).optional() }).parse(req.query ?? {});
    const month = qs.month ?? (await periodByKey(ctx, undefined))?.period ?? ctx.today().slice(0, 7);
    const { from, toExcl } = monthBounds(month);
    const params: unknown[] = [e.id, from, toExcl];
    const sf = await scopeFilter(ctx, "o.employment_id", params, [...PERMS]);
    const rows = await ctx.q(`SELECT o.*, ${EMP_COLS} FROM overtime_requests o ${EMP_JOIN("o.employment_id")} WHERE em.legal_entity_id = $1 AND o.business_date >= $2 AND o.business_date < $3${sf.sql} ORDER BY o.business_date DESC, em.employee_code`, params);
    const profile = await ruleProfile(q2(ctx), e.id);
    const limit = profile?.ot_monthly_limit_minutes ?? null;
    const recon = rows.length ? await ctx.q("SELECT DISTINCT ON (overtime_request_id) * FROM overtime_reconciliations WHERE overtime_request_id = ANY($1) ORDER BY overtime_request_id, created_at DESC", [rows.map((r) => r.id)]) : [];
    const byEmp = new Map<string, { employment_id: string; employee_code: string; full_name: string; requested: number; approved: number; actual: number; payable: number }>();
    const items: Record<string, any>[] = [];
    for (const r of rows) {
      if (qs.status && r.status !== qs.status) continue;
      if (qs.unit_id && r.unit_id !== qs.unit_id) continue;
      if (qs.q && !`${r.employee_code} ${r.full_name} ${r.reason}`.toLowerCase().includes(qs.q.toLowerCase())) continue;
      const agg = byEmp.get(r.employment_id) ?? { employment_id: r.employment_id, employee_code: r.employee_code, full_name: r.full_name, requested: 0, approved: 0, actual: 0, payable: 0 };
      if (!["rejected", "cancelled"].includes(r.status)) {
        agg.requested += Number(r.requested_minutes);
        agg.approved += Number(r.approved_minutes ?? 0);
        agg.actual += Number(r.actual_minutes ?? 0);
        agg.payable += Number(r.payable_minutes ?? 0);
      }
      byEmp.set(r.employment_id, agg);
      const apr = ["submitted", "escalated"].includes(r.status) ? await pendingApproval(q2(ctx), "overtime_request", r.id) : null;
      const hint = apr && apr.state === "pending" ? await canDecideHint(ctx, apr, r.employment_id, "overtime.approve") : { ok: false, reason: null };
      const rc = recon.find((x) => x.overtime_request_id === r.id);
      items.push({
        id: r.id, employment_id: r.employment_id, employee_code: r.employee_code, full_name: r.full_name, unit_name: r.unit_name, business_date: ymd(r.business_date),
        requested_start: iso(r.requested_start), requested_end: iso(r.requested_end), requested_minutes: Number(r.requested_minutes), consent: r.consent,
        approved_minutes: r.approved_minutes === null ? null : Number(r.approved_minutes), actual_minutes: r.actual_minutes === null ? null : Number(r.actual_minutes), payable_minutes: r.payable_minutes === null ? null : Number(r.payable_minutes),
        night_minutes: r.night_minutes === null || r.night_minutes === undefined ? null : Number(r.night_minutes), day_type: r.day_type, night: r.night, status: r.status, reason: r.reason, escalation_reason: r.escalation_reason ?? null,
        created_at: iso(r.created_at), decided_at: iso(r.decided_at), reconciled_at: iso(r.reconciled_at), version: Number(r.version),
        reconciliation: rc ? { id: rc.id, actual_minutes: Number(rc.actual_minutes), payable_minutes: Number(rc.payable_minutes), night_minutes: Number(rc.night_minutes), intervals: rc.interval_refs, limit_exceeded: rc.limit_exceeded, outcome: rc.outcome, created_at: iso(rc.created_at) } : null,
        approval: apr ? { id: apr.id, state: apr.state, subject_hash: apr.subject_hash, assignee_role: apr.assignee_role, can_decide: hint.ok, can_decide_reason: hint.reason } : null
      });
    }
    const tp: unknown[] = [e.id, from, addDays(toExcl, -1)];
    const tsf = await scopeFilter(ctx, "t.employment_id", tp, [...PERMS]);
    const trips = await ctx.q(`SELECT t.*, ${EMP_COLS} FROM business_trips t ${EMP_JOIN("t.employment_id")} WHERE em.legal_entity_id = $1 AND t.date_to >= $2 AND t.date_from <= $3${tsf.sql} ORDER BY t.date_from DESC`, tp);
    const tripItems = [];
    for (const t of trips) {
      const ledger = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM leave_ledger WHERE employment_id = $1 AND kind = 'taken' AND effective_date >= $2 AND effective_date <= $3", [t.employment_id, ymd(t.date_from), ymd(t.date_to)]);
      tripItems.push({ id: t.id, employment_id: t.employment_id, employee_code: t.employee_code, full_name: t.full_name, unit_name: t.unit_name, kind: t.kind, date_from: ymd(t.date_from), date_to: ymd(t.date_to), destination: t.destination, purpose: t.purpose, status: t.status, approved_by: t.approved_by, version: Number(t.version), leave_deducted_entries: Number(ledger[0]?.n ?? 0), can_decide: t.status === "submitted" && (ctx.has("leave.approve") || ctx.has("overtime.approve")) && t.employment_id !== ctx.scope.employment_id && t.created_by !== ctx.user.id });
    }
    const totals = [...byEmp.values()].map((x) => ({ ...x, limit_minutes: limit, exceeded: limit !== null && Math.max(x.actual, x.approved) > limit, remaining_minutes: limit === null ? null : Math.max(0, limit - Math.max(x.actual, x.approved)) }));
    const sum = (k: "requested_minutes" | "approved_minutes" | "actual_minutes" | "payable_minutes") => items.filter((x) => !["rejected", "cancelled"].includes(x.status)).reduce((s, x) => s + Number(x[k] ?? 0), 0);
    return sendOk(reply, {
      month, items, trips: tripItems, per_employee: totals,
      summary: { requested_minutes: sum("requested_minutes"), approved_minutes: sum("approved_minutes"), actual_minutes: sum("actual_minutes"), payable_minutes: sum("payable_minutes"), escalated: items.filter((x) => x.status === "escalated").length, pending: items.filter((x) => x.status === "submitted").length },
      policy: profile ? { id: profile.id, name: profile.name, monthly_limit_minutes: profile.ot_monthly_limit_minutes, yearly_limit_minutes: profile.ot_yearly_limit_minutes, verified: profile.verified, note: profile.note, pay_note: "Cách trả (tiền, nghỉ bù hoặc kết hợp) và hệ số theo loại ngày/đêm lấy từ bộ quy tắc lương đã kiểm tra; không nhân chung một hệ số." } : null,
      self_only: sf.selfOnly
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/overtime-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /overtime-requests", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = CreateZ.parse(req.body ?? {});
      const empId = b.employment_id ?? ctx.scope.employment_id;
      if (!empId) throw new DomainError("SCOPE_DENIED", "Tài khoản không gắn hồ sơ nhân sự");
      const self = empId === ctx.scope.employment_id;
      if (!self) ctx.require("overtime.approve");
      await ctx.assertEmploymentVisible(empId);
      const start = localToUtc(b.business_date, b.start, env.timezone);
      const end = localToUtc(addDays(b.business_date, b.end_day ?? 0), b.end, env.timezone);
      const minutes = Math.round((end - start) / 60_000);
      if (minutes <= 0 || minutes > 12 * 60) throw new DomainError("VALIDATION_FAILED", "Khoảng làm thêm phải dương và không quá 12 giờ", { fieldErrors: { end: "Không hợp lệ" } });
      const period = await periodFor(q2(ctx), e.id, b.business_date);
      if (period?.status === "locked") throw new DomainError("PERIOD_LOCKED", "Ngày thuộc kỳ công đã khoá; dùng điều chỉnh hồi tố");
      const inp = await loadCalcInputs(q2(ctx), env, [empId], b.business_date, addDays(b.business_date, 1));
      const a = inp.asg.get(`${empId}:${b.business_date}`);
      const tpl = a ? resolveTemplate(inp.templates, a.shift_template_id, b.business_date) : null;
      if (tpl) {
        const sh = materializeShift(b.business_date, toTemplate(tpl), env.timezone);
        if (minutesOf(intersect([{ start, end }], sh.blocks)) > 0) throw new DomainError("VALIDATION_FAILED", "Khoảng làm thêm trùng giờ làm theo lịch ca", { fieldErrors: { start: "Ngoài giờ ca" } });
      }
      const dayType = inp.holidays.has(b.business_date) ? "holiday" : isWeekday(b.business_date) ? "weekday" : "weekend";
      const night = minutesOf(intersect([{ start, end }], nightSpans(start, end, env.timezone, { start: "22:00", end: "06:00" }))) > 0;
      const profile = await ruleProfile(q2(ctx), e.id);
      const { from, toExcl } = monthBounds(b.business_date.slice(0, 7));
      const used = await ctx.q<{ n: number }>("SELECT COALESCE(sum(GREATEST(COALESCE(actual_minutes,0), COALESCE(approved_minutes, requested_minutes))),0)::int AS n FROM overtime_requests WHERE employment_id = $1 AND business_date >= $2 AND business_date < $3 AND status NOT IN ('rejected','cancelled')", [empId, from, toExcl]);
      const projected = Number(used[0]?.n ?? 0) + minutes;
      const overLimit = profile?.ot_monthly_limit_minutes != null && projected > Number(profile.ot_monthly_limit_minutes);
      const emp = (await ctx.q("SELECT employee_code FROM employments WHERE id = $1", [empId]))[0];
      await ctx.visibleEmploymentIds();
      const id = newId("ot");
      const out = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO overtime_requests (id, tenant_id, employment_id, business_date, requested_start, requested_end, requested_minutes, consent, day_type, night, status, reason, escalation_reason, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'submitted',$11,$12,$13,$14,1)`,
          [id, ctx.tenant.id, empId, b.business_date, new Date(start).toISOString(), new Date(end).toISOString(), minutes, self ? "given" : b.consent, dayType, night, b.reason, overLimit ? `Dự kiến ${projected} phút trong tháng, vượt giới hạn ${profile.ot_monthly_limit_minutes} phút của hồ sơ quy tắc` : null, ctx.user.id, env.now]
        );
        const route = overLimit ? { assignee_role: "hr_ops", assignee_id: null } : await routeApprover(q, empId, b.business_date, ctx.user.id);
        const aprId = await createApproval(ctx, q, { kind: "overtime", subject_type: "overtime_request", subject_id: id, subject_hash: otHash(id, minutes), title: `Làm thêm giờ ${dmy(b.business_date)} (${emp?.employee_code ?? ""}, ${minutes} phút)${overLimit ? " · vượt giới hạn" : ""}`, summary: b.reason, requested_for_employment_id: empId, assignee_role: route.assignee_role, assignee_id: route.assignee_id });
        await ctx.audit(q, { action: "overtime_request.submitted", object_type: "overtime_request", object_id: id, summary: `Đề nghị OT ${minutes} phút ngày ${dmy(b.business_date)}`, reason: b.reason });
        return { id, status: "submitted", requested_minutes: minutes, consent: self ? "given" : b.consent, approval_id: aprId, escalated_to_hr: overLimit, projected_month_minutes: projected, limit_minutes: profile?.ot_monthly_limit_minutes ?? null };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/overtime-requests/:id/consent", async (req, reply) =>
    withIdempotency(req, reply, "POST /overtime-requests/:id/consent", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = ConsentZ.parse(req.body ?? {});
      const o = (await ctx.q("SELECT o.* FROM overtime_requests o JOIN employments em ON em.id = o.employment_id WHERE o.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!o || o.employment_id !== ctx.scope.employment_id) throw new DomainError("NOT_FOUND");
      assertVersion(Number(o.version), b.expected_version, "Đề nghị OT");
      if (!["submitted", "escalated"].includes(o.status)) throw new DomainError("CONFLICT", "Đề nghị OT không còn chờ đồng ý");
      const out = await ctx.tx(async (q) => {
        await q.query("UPDATE overtime_requests SET consent = $2, status = CASE WHEN $2 = 'declined' THEN 'cancelled' ELSE status END, version = version + 1 WHERE id = $1", [id, b.consent]);
        if (b.consent === "declined") await q.query("UPDATE approval_requests SET state = 'cancelled', updated_at = $2, version = version + 1 WHERE subject_type = 'overtime_request' AND subject_id = $1 AND state = 'pending'", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: `overtime_request.consent_${b.consent}`, object_type: "overtime_request", object_id: id, summary: b.consent === "given" ? "Người lao động đồng ý làm thêm" : "Người lao động không đồng ý làm thêm (đề nghị huỷ)" });
        return { id, consent: b.consent };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/overtime-requests/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /overtime-requests/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("overtime.approve");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = DecideZ.parse(req.body ?? {});
      const o = (await ctx.q("SELECT o.* FROM overtime_requests o JOIN employments em ON em.id = o.employment_id WHERE o.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(o.employment_id);
      if (o.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự duyệt làm thêm giờ của chính mình");
      const apr = await pendingApproval(q2(ctx), "overtime_request", id);
      if (!apr || apr.state !== "pending") throw new DomainError("CONFLICT", "Đề nghị OT không còn chờ duyệt");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: b.decision, reason: b.reason ?? null, expected_subject_hash: b.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/overtime-reconciliations", async (req, reply) =>
    withIdempotency(req, reply, "POST /overtime-reconciliations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("overtime.approve", "time.review");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = ReconZ.parse(req.body ?? {});
      if (!b.overtime_request_id && !b.period) throw new DomainError("VALIDATION_FAILED", "Cần đề nghị OT hoặc kỳ", { fieldErrors: { overtime_request_id: "Bắt buộc một trong hai" } });
      const params: unknown[] = [e.id];
      let where = "em.legal_entity_id = $1 AND o.status IN ('approved','reconciled','escalated') AND o.business_date < $2";
      params.push(env.today);
      if (b.overtime_request_id) { params.push(b.overtime_request_id); where += ` AND o.id = $${params.length}`; }
      if (b.period) { const m = monthBounds(b.period); params.push(m.from, m.toExcl); where += ` AND o.business_date >= $${params.length - 1} AND o.business_date < $${params.length}`; }
      if (b.employment_id) { params.push(b.employment_id); where += ` AND o.employment_id = $${params.length}`; }
      where += await ctx.empFilter("o.employment_id", params);
      const targets = await ctx.q(`SELECT o.* FROM overtime_requests o JOIN employments em ON em.id = o.employment_id WHERE ${where} ORDER BY o.employment_id, o.business_date, o.requested_start`, params);
      if (b.overtime_request_id && !targets.length) {
        const any = (await ctx.q("SELECT o.status, o.employment_id FROM overtime_requests o JOIN employments em ON em.id = o.employment_id WHERE o.id = $1 AND em.legal_entity_id = $2", [b.overtime_request_id, e.id]))[0];
        if (!any) throw new DomainError("NOT_FOUND");
        await ctx.assertEmploymentVisible(any.employment_id);
        throw new DomainError("CONFLICT", "Chỉ đối soát đề nghị đã duyệt và đã qua ngày làm", { context: { status: any.status } });
      }
      const profile = await ruleProfile(q2(ctx), e.id);
      const limit = profile?.ot_monthly_limit_minutes === null || profile?.ot_monthly_limit_minutes === undefined ? null : Number(profile.ot_monthly_limit_minutes);
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx(async (q) => {
        const results = [];
        const monthActual = new Map<string, number>();
        for (const o of targets) {
          const date = ymd(o.business_date);
          const p = await periodFor(q, e.id, date);
          if (p?.status === "locked") { results.push({ id: o.id, skipped: true, reason: "Kỳ công đã khoá; dùng điều chỉnh hồi tố" }); continue; }
          const key = `${o.employment_id}:${date.slice(0, 7)}`;
          if (!monthActual.has(key)) {
            const m = monthBounds(date.slice(0, 7));
            // phút thực tế đã ghi nhận của các đề nghị KHÁC trong tháng trước ngày này (đề nghị đang đối soát được tính lại)
            const prev = await q.query<{ n: number }>("SELECT COALESCE(sum(actual_minutes),0)::int AS n FROM overtime_requests WHERE employment_id = $1 AND business_date >= $2 AND business_date < $3 AND status IN ('approved','reconciled','escalated') AND NOT (id = ANY($4))", [o.employment_id, m.from, m.toExcl, targets.filter((t) => t.employment_id === o.employment_id).map((t) => t.id)]);
            monthActual.set(key, Number(prev.rows[0]?.n ?? 0));
          }
          const meas = await measureOt(q, env, o);
          const total = monthActual.get(key)! + meas.actual;
          monthActual.set(key, total);
          const exceeded = limit !== null && total > limit;
          const status = exceeded ? "escalated" : "reconciled";
          const escalation = exceeded ? `Tổng thực tế tháng ${total} phút vượt giới hạn ${limit} phút; giữ nguyên giờ đã làm, chuyển HR xử lý nghĩa vụ và quy trình` : null;
          const changed = Number(o.actual_minutes ?? -1) !== meas.actual || Number(o.payable_minutes ?? -1) !== meas.payable || o.status !== status;
          await q.query("UPDATE overtime_requests SET actual_minutes = $2, payable_minutes = $3, night_minutes = $4, status = $5, escalation_reason = COALESCE($6, escalation_reason), reconciled_at = $7, version = version + 1 WHERE id = $1", [o.id, meas.actual, meas.payable, meas.night, status, escalation, env.now]);
          const rid = newId("otr");
          await q.query(
            `INSERT INTO overtime_reconciliations (id, tenant_id, overtime_request_id, requested_minutes, approved_minutes, actual_minutes, payable_minutes, night_minutes, interval_refs, limit_minutes, month_total_minutes, limit_exceeded, outcome, created_by, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [rid, ctx.tenant.id, o.id, Number(o.requested_minutes), o.approved_minutes === null ? null : Number(o.approved_minutes), meas.actual, meas.payable, meas.night, JSON.stringify(meas.intervals), limit, total, exceeded, changed ? status : "no_change", ctx.user.id, env.now]
          );
          if (exceeded) await ctx.outbox(q, { aggregate_type: "overtime_request", aggregate_id: o.id, type: "OvertimeLimitExceeded", payload: { overtime_request_id: o.id, employment_id: o.employment_id, month: date.slice(0, 7) } });
          results.push({ id: o.id, employment_id: o.employment_id, business_date: date, requested_minutes: Number(o.requested_minutes), approved_minutes: o.approved_minutes === null ? null : Number(o.approved_minutes), actual_minutes: meas.actual, payable_minutes: meas.payable, night_minutes: meas.night, status, month_total_minutes: total, limit_minutes: limit, limit_exceeded: exceeded, escalation_reason: escalation });
        }
        const days = [...new Set(results.filter((r: any) => !r.skipped).map((r: any) => `${r.employment_id}|${r.business_date}`))].map((k) => ({ employment_id: k.split("|")[0], business_date: k.split("|")[1] }));
        if (days.length) await recalcDays(q, env, days, { reason: "đối soát OT" });
        await ctx.audit(q, { action: "overtime.reconciled", object_type: "overtime_request", object_id: b.overtime_request_id ?? `${b.period}:${b.employment_id ?? "all"}`, summary: `Đối soát ${results.length} đề nghị OT với log thực tế` });
        return { results };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/business-trips", async (req, reply) =>
    withIdempotency(req, reply, "POST /business-trips", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = TripZ.parse(req.body ?? {});
      const empId = b.employment_id ?? ctx.scope.employment_id;
      if (!empId) throw new DomainError("SCOPE_DENIED", "Tài khoản không gắn hồ sơ nhân sự");
      const self = empId === ctx.scope.employment_id;
      if (!self) ctx.requireAny("leave.approve", "overtime.approve");
      await ctx.assertEmploymentVisible(empId);
      if (b.date_to < b.date_from) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc trước ngày bắt đầu", { fieldErrors: { date_to: "Sau ngày bắt đầu" } });
      for (const d of dateList(b.date_from, addDays(b.date_to, 1))) {
        const p = await periodFor(q2(ctx), e.id, d);
        if (p?.status === "locked") throw new DomainError("PERIOD_LOCKED", `Ngày ${dmy(d)} thuộc kỳ công đã khoá`);
      }
      const dup = await ctx.q("SELECT id FROM business_trips WHERE employment_id = $1 AND status IN ('submitted','approved') AND date_from <= $3 AND date_to >= $2", [empId, b.date_from, b.date_to]);
      if (dup.length) throw new DomainError("TEMPORAL_OVERLAP", "Trùng với công tác/làm từ xa đã có", { context: { ids: dup.map((x) => x.id) } });
      const id = newId("bt");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO business_trips (id, tenant_id, employment_id, kind, date_from, date_to, destination, purpose, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'submitted',$9,$10,1)", [id, ctx.tenant.id, empId, b.kind, b.date_from, b.date_to, b.destination ?? null, b.purpose, ctx.user.id, env.now]);
        await ctx.audit(q, { action: "business_trip.submitted", object_type: "business_trip", object_id: id, summary: `${b.kind === "remote" ? "Làm từ xa" : "Công tác"} ${dmy(b.date_from)} - ${dmy(b.date_to)}` });
      });
      return { status: 201, body: { data: { id, status: "submitted", leave_deducted: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/business-trips/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /business-trips/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.requireAny("leave.approve", "overtime.approve");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = TripDecideZ.parse(req.body ?? {});
      const t = (await ctx.q("SELECT t.* FROM business_trips t JOIN employments em ON em.id = t.employment_id WHERE t.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(t.employment_id);
      if (t.employment_id === ctx.scope.employment_id || t.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự duyệt công tác do mình đề nghị");
      assertVersion(Number(t.version), b.expected_version, "Công tác");
      if (t.status !== "submitted") throw new DomainError("CONFLICT", "Công tác không còn chờ duyệt");
      if (b.decision === "rejected" && (!b.reason || b.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Từ chối cần lý do", { fieldErrors: { reason: "Tối thiểu 5 ký tự" } });
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx(async (q) => {
        await q.query("UPDATE business_trips SET status = $2, approved_by = $3, version = version + 1 WHERE id = $1", [id, b.decision, ctx.user.id]);
        let rc = null;
        if (b.decision === "approved") {
          const days = dateList(ymd(t.date_from), addDays(ymd(t.date_to), 1)).filter((d) => d < env.today);
          if (days.length) rc = await recalcDays(q, env, days.map((d) => ({ employment_id: t.employment_id, business_date: d })), { reason: `duyệt ${t.kind === "remote" ? "làm từ xa" : "công tác"} ${id}` });
        }
        await ctx.audit(q, { action: `business_trip.${b.decision}`, object_type: "business_trip", object_id: id, summary: `${b.decision === "approved" ? "Duyệt" : "Từ chối"} ${t.kind === "remote" ? "làm từ xa" : "công tác"} (không trừ phép)`, reason: b.reason ?? null });
        return { id, status: b.decision, leave_deducted: false, recalculation: rc?.periods ?? [] };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
