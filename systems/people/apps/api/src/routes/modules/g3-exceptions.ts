/**
 * G3 · S16 Ngoại lệ và giải trình công.
 * GET /attendance-exceptions · GET /attendance-exceptions/:id · POST /attendance-exceptions/:id/resolve
 * GET /time-corrections · POST /time-corrections · POST /time-corrections/:id/approve
 * - Duyệt theo proposal_hash (approval kind time_correction) → event mới nguồn `correction` (append-only, log gốc giữ nguyên),
 *   tính lại ngày, đóng ngoại lệ. Từ chối bắt buộc lý do. Kỳ đã khoá → điều chỉnh hồi tố, không sửa snapshot.
 * - Không có quy tắc phạt tiền theo phút muộn.
 * - Consumer AttendanceEventAccepted (G2 phát): kỳ chưa khoá → tính lại ngày (T032); kỳ đã khoá → time_adjustments đề xuất (T033).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { addDays, assertTransition, localParts, localToUtc, materializeShift, newId, proposalHash } from "@taki/domain";
import { registerConsumer } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { Ctx } from "../../context";
import { CATEGORY_GROUP, CATEGORY_LABELS, EMP_COLS, EMP_JOIN, assertCanSee, dmy, envOf, pendingApproval, routeApprover, scopeFilter } from "./g3-common";
import { computeEmploymentDay, isoOf, loadCalcInputs, normTimesheet, periodFor, recalcDays, toTemplate, resolveTemplate, ymd, type CalcEnv, type CalcEvent } from "./g3-time-calc";

const READ_PERMS = ["time.read", "time.review"] as const;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Giờ dạng HH:MM");

const CorrectionZ = z.strictObject({
  exception_id: z.string().max(80).optional(),
  employment_id: z.string().max(80).optional(),
  business_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  expected_version: z.number().int().optional(),
  proposed_start: hhmm.nullable().optional(),
  proposed_end: hhmm.nullable().optional(),
  start_day: z.number().int().min(0).max(1).default(0),
  end_day: z.number().int().min(0).max(1).default(0),
  reason: z.string().trim().min(10, "Lý do tối thiểu 10 ký tự").max(1000),
  evidence_ids: z.array(z.string().max(80)).max(10).default([]),
  evidence_note: z.string().trim().max(500).optional()
});
const DecideZ = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().max(200).optional() });
const ResolveZ = z.strictObject({ action: z.enum(["confirm", "dismiss"]), reason: z.string().trim().min(10, "Lý do tối thiểu 10 ký tự").max(1000), expected_version: z.number().int() });

const q2 = (ctx: Ctx): Queryable => ({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) });

/** Hash đề xuất sửa công (cùng công thức fixture): người, ngày, giờ đề xuất, lý do. */
export function correctionHash(c: { employment_id: string; business_date: string; proposed_start: string | null; proposed_end: string | null; reason: string }): string {
  return proposalHash({ employment_id: c.employment_id, business_date: c.business_date, start: c.proposed_start, end: c.proposed_end, reason: c.reason });
}

function normCorrection(r: Record<string, any>): Record<string, any> & { id: string; status: string; employment_id: string; exception_id: string | null; proposal_hash: string; business_date: string; proposed_start: string | null; proposed_end: string | null; version: number } {
  return { ...r, id: r.id, status: r.status, employment_id: r.employment_id, exception_id: r.exception_id ?? null, proposal_hash: r.proposal_hash, business_date: ymd(r.business_date), proposed_start: r.proposed_start ? isoOf(r.proposed_start) : null, proposed_end: r.proposed_end ? isoOf(r.proposed_end) : null, approved_at: r.approved_at ? isoOf(r.approved_at) : null, created_at: isoOf(r.created_at), version: Number(r.version), impact_minutes: Number(r.impact_minutes ?? 0) };
}

/** Quyền quyết định ước tính cho UI (máy chủ vẫn kiểm tra lại trong decideApproval). */
async function canDecideHint(ctx: Ctx, a: { assignee_id: string | null; assignee_role: string | null; requested_by: string; state: string } | null, employmentId: string, perm: "time.review" | "leave.approve" | "overtime.approve" | "time.close"): Promise<{ ok: boolean; reason: string | null }> {
  if (!a || a.state !== "pending") return { ok: false, reason: "Không có yêu cầu đang chờ duyệt" };
  if (!ctx.has(perm)) return { ok: false, reason: "Bạn không có quyền duyệt loại yêu cầu này" };
  if (employmentId === ctx.scope.employment_id) return { ok: false, reason: "Không tự duyệt yêu cầu của chính mình" };
  if (a.requested_by === ctx.user.id) return { ok: false, reason: "Người gửi yêu cầu không được tự duyệt" };
  if (a.assignee_id === ctx.user.id) return { ok: true, reason: null };
  if (a.assignee_role && ctx.roles.includes(a.assignee_role)) {
    const vis = await ctx.visibleEmploymentIds();
    if (vis && !vis.includes(employmentId)) return { ok: false, reason: "Nhân viên ngoài phạm vi được giao" };
    return { ok: true, reason: null };
  }
  return { ok: false, reason: a.assignee_id ? "Yêu cầu được giao cho người duyệt khác" : "Yêu cầu được giao cho vai trò khác" };
}
export { canDecideHint };

async function defaultPeriod(ctx: Ctx): Promise<{ id: string; period: string; date_from: string; date_to: string; status: string } | null> {
  const e = ctx.requireEntity();
  const rows = await ctx.q("SELECT id, period, date_from, date_to, status FROM time_periods WHERE legal_entity_id = $1 ORDER BY (status <> 'locked' AND date_from <= $2) DESC, date_from ASC", [e.id, ctx.today()]);
  const open = rows.find((r) => r.status !== "locked" && ymd(r.date_to) < ctx.today()) ?? rows.find((r) => r.status !== "locked") ?? rows[rows.length - 1];
  return open ? { id: open.id, period: open.period, date_from: ymd(open.date_from), date_to: ymd(open.date_to), status: open.status } : null;
}

export async function periodByKey(ctx: Ctx, key: string | undefined) {
  const e = ctx.requireEntity();
  if (!key) return defaultPeriod(ctx);
  const r = (await ctx.q("SELECT id, period, date_from, date_to, status FROM time_periods WHERE legal_entity_id = $1 AND (period = $2 OR id = $2)", [e.id, key]))[0];
  if (!r) throw new DomainError("NOT_FOUND", "Không có kỳ công này");
  return { id: r.id as string, period: r.period as string, date_from: ymd(r.date_from), date_to: ymd(r.date_to), status: r.status as string };
}

// ---------------------------------------------------------------- approval handler

async function applyCorrection(ctx: Ctx, q: Queryable, a: ApprovalRow, d: { decision: "approved" | "rejected"; reason?: string | null }) {
  const c = (await q.query("SELECT * FROM time_corrections WHERE id = $1", [a.subject_id])).rows[0];
  if (!c) throw new DomainError("NOT_FOUND");
  const corr = normCorrection(c);
  const env = envOf(ctx);
  if (d.decision === "rejected") {
    assertTransition("time_correction", corr.status, "rejected");
    await q.query("UPDATE time_corrections SET status = 'rejected', rejected_reason = $2, reviewed_by = $3, version = version + 1 WHERE id = $1", [corr.id, d.reason, ctx.user.id]);
    if (corr.exception_id) await q.query("UPDATE time_exceptions SET status = 'open', version = version + 1 WHERE id = $1 AND status = 'explained'", [corr.exception_id]);
    await ctx.outbox(q, { aggregate_type: "time_correction", aggregate_id: corr.id, type: "TimeCorrectionRejected", payload: { correction_id: corr.id, employment_id: corr.employment_id, business_date: corr.business_date } });
    return { correction_id: corr.id, status: "rejected" };
  }
  if (corr.status === "proposed") assertTransition("time_correction", "proposed", "reviewed");
  assertTransition("time_correction", "reviewed", "approved");
  assertTransition("time_correction", "approved", "applied");
  const evIds: string[] = [];
  const mk = async (at: string | null, dir: "in" | "out") => {
    if (!at) return;
    const id = newId("ae");
    evIds.push(id);
    await q.query(
      `INSERT INTO attendance_events (id, tenant_id, legal_entity_id, source, source_key, employment_id, occurred_at, received_at, direction, timezone, geofence_result, source_hash, status, correction_id)
       VALUES ($1,$2,$3,'correction',$4,$5,$6,$7,$8,$9,'not_collected',$10,'accepted',$11) ON CONFLICT (tenant_id, source_key) DO NOTHING`,
      [id, ctx.tenant.id, env.legal_entity_id, `correction:${corr.id}:${dir}`, corr.employment_id, at, env.now, dir, env.timezone, `corr:${corr.proposal_hash}`, corr.id]
    );
  };
  await mk(corr.proposed_start, "in");
  await mk(corr.proposed_end, "out");
  await q.query("UPDATE time_corrections SET status = 'applied', reviewed_by = $2, approved_by = $2, approved_at = $3, applied_event_ids = $4, version = version + 1 WHERE id = $1", [corr.id, ctx.user.id, env.now, evIds]);
  const rc = await recalcDays(q, env, [{ employment_id: corr.employment_id, business_date: corr.business_date }], { reason: `sửa công ${corr.id}`, correction: { id: corr.id, exception_id: corr.exception_id }, sourceRef: corr.id, lateReasonCode: "CORRECTION_AFTER_LOCK" });
  if (rc.periods.some((p) => p.locked) && corr.exception_id) {
    await q.query("UPDATE time_exceptions SET status = 'resolved', resolution = $2, resolution_kind = 'correction_retro', resolved_at = $3, resolved_by = $4, version = version + 1 WHERE id = $1 AND status IN ('open','explained')", [corr.exception_id, `Đã duyệt sửa công ${corr.id}; kỳ đã khoá nên tạo điều chỉnh hồi tố`, env.now, ctx.user.id]);
  }
  await ctx.outbox(q, { aggregate_type: "time_correction", aggregate_id: corr.id, type: "TimeCorrectionApplied", payload: { correction_id: corr.id, employment_id: corr.employment_id, business_date: corr.business_date, event_ids: evIds, proposal_hash: corr.proposal_hash } });
  return { correction_id: corr.id, status: "applied", event_ids: evIds, recalculation: rc.periods };
}

registerApprovalHandler("time_correction", {
  permission: "time.review",
  currentHash: async (_ctx, q, a) => {
    const c = (await q.query("SELECT * FROM time_corrections WHERE id = $1", [a.subject_id])).rows[0];
    return c ? correctionHash(normCorrection(c) as never) : null;
  },
  validate: async (_ctx, q, a, d) => {
    const c = (await q.query("SELECT status, exception_id FROM time_corrections WHERE id = $1", [a.subject_id])).rows[0];
    if (!c) throw new DomainError("NOT_FOUND");
    if (!["proposed", "reviewed"].includes(c.status)) throw new DomainError("CONFLICT", `Đề nghị sửa công đang ở trạng thái ${c.status}`);
    if (d.decision === "approved" && c.exception_id) {
      const x = (await q.query("SELECT status FROM time_exceptions WHERE id = $1", [c.exception_id])).rows[0];
      if (x && !["open", "explained"].includes(x.status)) throw new DomainError("APPROVAL_STALE", "Ngoại lệ đã được xử lý bằng dữ liệu khác; đề nghị sửa công không còn phù hợp");
    }
  },
  apply: applyCorrection
});

// ---------------------------------------------------------------- consumer log về muộn

registerConsumer({
  name: "g3.attendance_recalc",
  types: ["AttendanceEventAccepted"],
  handle: async (q, e, now) => {
    const p = (e.payload ?? {}) as { employment_id?: string; business_date?: string; event_id?: string };
    if (!p.employment_id) return;
    const em = (await q.query<{ legal_entity_id: string }>("SELECT legal_entity_id FROM employments WHERE id = $1", [p.employment_id])).rows[0];
    if (!em) return;
    const le = (await q.query<{ timezone: string }>("SELECT timezone FROM legal_entities WHERE id = $1", [em.legal_entity_id])).rows[0];
    const tz = le?.timezone || "Asia/Ho_Chi_Minh";
    const ev = p.event_id ? (await q.query<{ occurred_at: string }>("SELECT occurred_at FROM attendance_events WHERE id = $1", [p.event_id])).rows[0] : null;
    const lp = ev ? localParts(isoOf(ev.occurred_at), tz) : null;
    const bd = p.business_date ?? lp?.date;
    if (!bd) return;
    const env: CalcEnv = { tenant_id: e.tenant_id, legal_entity_id: em.legal_entity_id, timezone: tz, today: localParts(now, tz).date, now, actor_id: "system", actor_name: "Hệ thống tính công", trace_id: e.correlation_id };
    const dates = [bd];
    // Log buổi sáng có thể thuộc ca qua đêm bắt đầu hôm trước
    if (lp && lp.date === bd && lp.hour < 12) dates.push(addDays(bd, -1));
    await recalcDays(q, env, dates.map((d) => ({ employment_id: p.employment_id!, business_date: d })), { reason: `log về muộn ${p.event_id ?? ""}`.trim(), sourceRef: p.event_id ?? e.id, lateReasonCode: "LATE_EVENT_AFTER_LOCK" });
  }
});

// ---------------------------------------------------------------- route

export async function registerExceptionRoutes(app: FastifyInstance) {
  app.get("/api/v1/attendance-exceptions", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const qs = z.object({ period: z.string().max(40).optional(), status: z.enum(["unresolved", "all", "resolved", "dismissed", "open", "explained"]).default("unresolved"), category: z.string().max(40).optional(), group: z.enum(["missing", "wrong_shift", "duplicate", "other"]).optional(), q: z.string().trim().max(100).optional() }).parse(req.query ?? {});
    const period = await periodByKey(ctx, qs.period);
    if (!period) return sendOk(reply, { period: null, items: [], counts: {} }, ctx.meta());
    const params: unknown[] = [e.id, period.date_from, period.date_to];
    const sf = await scopeFilter(ctx, "x.employment_id", params, [...READ_PERMS]);
    const rows = await ctx.q(
      `SELECT x.*, ${EMP_COLS} FROM time_exceptions x ${EMP_JOIN("x.employment_id")}
        WHERE x.legal_entity_id = $1 AND x.business_date >= $2 AND x.business_date <= $3 AND x.blocking${sf.sql}
        ORDER BY x.business_date, em.employee_code`,
      params
    );
    const ids = rows.map((r) => r.id);
    const corrs = ids.length ? await ctx.q("SELECT * FROM time_corrections WHERE exception_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
    const corrIds = corrs.map((c) => c.id);
    const aprs = corrIds.length ? await ctx.q("SELECT id, subject_id, subject_hash, state, assignee_role, assignee_id, requested_by FROM approval_requests WHERE subject_type = 'time_correction' AND subject_id = ANY($1) ORDER BY created_at DESC", [corrIds]) : [];
    const late = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM time_adjustments ta JOIN employments em ON em.id = ta.employment_id WHERE em.legal_entity_id = $1 AND ta.source_period_id = $2 AND ta.status = 'proposed'", [e.id, period.id]);
    const unresolved = rows.filter((r) => ["open", "explained"].includes(r.status));
    const counts = { total: unresolved.length, missing: 0, wrong_shift: 0, duplicate: 0, other: 0, late_data: Number(late[0]?.n ?? 0), pending_corrections: 0 };
    for (const r of unresolved) counts[CATEGORY_GROUP[r.category] ?? "other"]++;
    const items = [];
    for (const r of rows) {
      const st = r.status as string;
      if (qs.status === "unresolved" && !["open", "explained"].includes(st)) continue;
      if (!["unresolved", "all"].includes(qs.status) && st !== qs.status) continue;
      if (qs.category && r.category !== qs.category) continue;
      if (qs.group && (CATEGORY_GROUP[r.category] ?? "other") !== qs.group) continue;
      if (qs.q && !`${r.employee_code} ${r.full_name} ${r.unit_name ?? ""}`.toLowerCase().includes(qs.q.toLowerCase())) continue;
      const c = corrs.find((x) => x.exception_id === r.id);
      const apr = c ? aprs.find((a) => a.subject_id === c.id) ?? null : null;
      if (c && ["proposed", "reviewed"].includes(c.status)) counts.pending_corrections++;
      const hint = await canDecideHint(ctx, apr as never, r.employment_id, "time.review");
      items.push({
        id: r.id, employment_id: r.employment_id, employee_code: r.employee_code, full_name: r.full_name, unit_id: r.unit_id, unit_name: r.unit_name,
        business_date: ymd(r.business_date), category: r.category, category_label: CATEGORY_LABELS[r.category] ?? r.category, group: CATEGORY_GROUP[r.category] ?? "other",
        status: st, impact_minutes: Number(r.impact_minutes), detail: r.detail, blocking: r.blocking, version: Number(r.version), resolution: r.resolution, resolved_at: iso(r.resolved_at),
        correction: c ? { id: c.id, status: c.status, proposed_start: iso(c.proposed_start), proposed_end: iso(c.proposed_end), reason: c.reason, proposal_hash: c.proposal_hash, approval_id: apr?.id ?? null, approval_state: apr?.state ?? null, can_decide: hint.ok, can_decide_reason: hint.reason } : null
      });
    }
    return sendOk(reply, { period, counts, items, self_only: sf.selfOnly }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/attendance-exceptions/:id", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const env = envOf(ctx);
    const { id } = req.params as { id: string };
    const x = (await ctx.q(`SELECT x.*, ${EMP_COLS} FROM time_exceptions x ${EMP_JOIN("x.employment_id")} WHERE x.id = $1 AND x.legal_entity_id = $2`, [id, e.id]))[0];
    if (!x) throw new DomainError("NOT_FOUND");
    const { self } = await assertCanSee(ctx, x.employment_id, [...READ_PERMS]);
    const d = ymd(x.business_date);
    const period = await periodFor(q2(ctx), e.id, d);
    const inp = await loadCalcInputs(q2(ctx), env, [x.employment_id], d, addDays(d, 1));
    const a = inp.asg.get(`${x.employment_id}:${d}`);
    const tpl = a ? resolveTemplate(inp.templates, a.shift_template_id, d) : null;
    const shift = tpl ? materializeShift(d, toTemplate(tpl), env.timezone) : null;
    const loc = (ms: number) => { const p = localParts(ms, env.timezone); return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
    const evs = (inp.events.get(x.employment_id) ?? []).filter((ev) => ev.local_date === d || (shift && ev.t >= shift.window.start && ev.t <= shift.window.end));
    const corrs = (await ctx.q("SELECT * FROM time_corrections WHERE employment_id = $1 AND business_date = $2 ORDER BY created_at DESC", [x.employment_id, d])).map(normCorrection);
    const pending = corrs.find((c) => ["proposed", "reviewed"].includes(c.status)) ?? null;
    const apr = pending ? await pendingApproval(q2(ctx), "time_correction", pending.id) : null;
    const cur = (await ctx.q("SELECT * FROM timesheet_days_current WHERE employment_id = $1 AND business_date = $2 ORDER BY timesheet_version DESC LIMIT 1", [x.employment_id, d]))[0];
    const before = cur ? normTimesheet(cur) : null;
    // Xem trước "sau khi duyệt": thêm event sửa công giả định vào đúng engine
    let after: Record<string, number> | null = null;
    if (pending) {
      const extra: CalcEvent[] = [];
      for (const [at, dir] of [[pending.proposed_start, "in"], [pending.proposed_end, "out"]] as const) {
        if (!at) continue;
        extra.push({ id: `preview_${dir}`, occurred_at: at, direction: dir, source: "correction", correction_id: pending.id, device_id: null, received_at: env.now, t: Date.parse(at), local_date: localParts(at, env.timezone).date });
      }
      inp.events.set(x.employment_id, [...(inp.events.get(x.employment_id) ?? []), ...extra]);
      const r = computeEmploymentDay(inp, x.employment_id, d, env.timezone);
      after = r ? { scheduled_minutes: r.scheduled_minutes, regular_minutes: r.regular_minutes, paid_leave_minutes: r.paid_leave_minutes, unpaid_leave_minutes: r.unpaid_leave_minutes, unresolved_minutes: r.unresolved_minutes, exception_count: r.exceptions.length } : null;
    }
    const leaves = await ctx.q("SELECT lr.id, lr.start_at, lr.end_at, lr.minutes, lr.status, lt.name, lt.code, lt.privacy_level FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employment_id = $1 AND lr.status IN ('approved','submitted') AND lr.start_at < $3 AND lr.end_at > $2", [x.employment_id, new Date(localToUtc(d, "00:00", env.timezone)).toISOString(), new Date(localToUtc(addDays(d, 1), "06:00", env.timezone)).toISOString()]);
    const redacted = new Set<string>();
    const hint = await canDecideHint(ctx, apr, x.employment_id, "time.review");
    const locked = period?.status === "locked";
    return sendOk(reply, {
      exception: { id: x.id, employment_id: x.employment_id, employee_code: x.employee_code, full_name: x.full_name, unit_name: x.unit_name, business_date: d, category: x.category, category_label: CATEGORY_LABELS[x.category] ?? x.category, status: x.status, impact_minutes: Number(x.impact_minutes), detail: x.detail, version: Number(x.version), resolution: x.resolution, resolution_kind: x.resolution_kind ?? null, event_ids: x.event_ids },
      period: period ? { id: period.id, period: period.period, status: period.status, locked } : null,
      shift: shift && tpl ? { template_id: tpl.id, code: tpl.code, name: tpl.name, revision: tpl.revision, start: loc(shift.blocks[0].start), end: loc(shift.blocks[shift.blocks.length - 1].end), window: { start: loc(shift.window.start), end: loc(shift.window.end) }, expected_minutes: shift.expected_minutes, cross_midnight: shift.cross_midnight, roster_version_id: a?.roster_version_id ?? null } : null,
      events: evs.map((ev) => ({ id: ev.id, occurred_at: ev.occurred_at, local_time: loc(ev.t), local_date: ev.local_date, direction: ev.direction, source: ev.source, device_id: ev.device_id, received_at: ev.received_at, correction_id: ev.correction_id, in_window: Boolean(shift && ev.t >= shift.window.start && ev.t <= shift.window.end), referenced: (x.event_ids ?? []).includes(ev.id) })),
      leaves: leaves.map((l) => {
        const sensitive = l.privacy_level === "sensitive" && !self && !ctx.canSeeField("pii");
        if (sensitive) redacted.add("leave_type");
        return { id: l.id, start_at: iso(l.start_at), end_at: iso(l.end_at), minutes: Number(l.minutes), status: l.status, leave_type: sensitive ? null : l.name, label: sensitive ? "Vắng mặt có lý do riêng" : l.name };
      }),
      corrections: corrs.map((c) => ({ id: c.id, status: c.status, proposed_start: c.proposed_start, proposed_end: c.proposed_end, proposed_start_local: c.proposed_start ? loc(Date.parse(c.proposed_start)) : null, proposed_end_local: c.proposed_end ? loc(Date.parse(c.proposed_end)) : null, reason: c.reason, evidence_file_ids: c.evidence_file_ids ?? [], proposal_hash: c.proposal_hash, created_by: c.created_by, created_at: c.created_at, approved_by: c.approved_by, approved_at: c.approved_at, rejected_reason: c.rejected_reason, applied_event_ids: c.applied_event_ids ?? [], version: c.version })),
      approval: apr ? { id: apr.id, state: apr.state, subject_hash: apr.subject_hash, assignee_role: apr.assignee_role, assignee_id: apr.assignee_id, can_decide: hint.ok, can_decide_reason: hint.reason } : null,
      before: before ? { scheduled_minutes: before.scheduled_minutes, regular_minutes: before.regular_minutes, paid_leave_minutes: before.paid_leave_minutes, unpaid_leave_minutes: before.unpaid_leave_minutes, unresolved_minutes: before.unresolved_minutes, exception_count: before.exception_count, status_code: before.status_code, timesheet_version: before.timesheet_version } : null,
      after,
      delta_minutes: after && before ? after.regular_minutes - before.regular_minutes : null,
      policy_note: "Duyệt giữ nguyên log gốc và tạo bản ghi điều chỉnh; hệ thống không phạt tiền theo phút đi muộn.",
      actions: {
        can_propose: !pending && ["open", "explained"].includes(x.status) && (ctx.has("time.review") || (self && ctx.has("self.portal"))),
        propose_reason: pending ? "Đã có đề nghị sửa công đang chờ duyệt" : !["open", "explained"].includes(x.status) ? "Ngoại lệ đã được xử lý" : null,
        can_resolve: ctx.has("time.review") && !pending && ["open", "explained"].includes(x.status) && !locked && !self,
        resolve_reason: !ctx.has("time.review") ? "Cần quyền rà soát công" : pending ? "Còn đề nghị sửa công chờ duyệt" : locked ? "Kỳ đã khoá: dùng điều chỉnh hồi tố" : self ? "Không tự xử lý ngoại lệ của chính mình" : !["open", "explained"].includes(x.status) ? "Ngoại lệ đã được xử lý" : null,
        can_dismiss: ctx.has("time.close"),
        retro: locked
      }
    }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: [...redacted] }));
  });

  app.post("/api/v1/attendance-exceptions/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /attendance-exceptions/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("time.review");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = ResolveZ.parse(req.body ?? {});
      if (b.action === "dismiss") ctx.require("time.close");
      const x = (await ctx.q("SELECT * FROM time_exceptions WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!x) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(x.employment_id);
      if (x.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự xử lý ngoại lệ công của chính mình");
      assertVersion(Number(x.version), b.expected_version, "Ngoại lệ");
      if (!["open", "explained"].includes(x.status)) throw new DomainError("CONFLICT", "Ngoại lệ đã được xử lý");
      const pend = await ctx.q("SELECT id FROM time_corrections WHERE exception_id = $1 AND status IN ('proposed','reviewed')", [id]);
      if (pend.length) throw new DomainError("CONFLICT", "Còn đề nghị sửa công chờ duyệt; hãy duyệt hoặc từ chối trước", { context: { correction_id: pend[0].id } });
      const d = ymd(x.business_date);
      const period = await periodFor(q2(ctx), e.id, d);
      if (period?.status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ công đã khoá; dùng điều chỉnh hồi tố");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx(async (q) => {
        const status = b.action === "confirm" ? "resolved" : "dismissed";
        const u = await q.query("UPDATE time_exceptions SET status = $2, resolution = $3, resolution_kind = $4, resolved_by = $5, resolved_at = $6, version = version + 1 WHERE id = $1 AND version = $7 RETURNING version", [id, status, b.reason, b.action, ctx.user.id, env.now, b.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Ngoại lệ vừa thay đổi", { currentVersion: Number(x.version) });
        const rc = await recalcDays(q, env, [{ employment_id: x.employment_id, business_date: d }], { reason: `xử lý ngoại lệ ${id}` });
        await ctx.audit(q, { action: `time_exception.${b.action}`, object_type: "time_exception", object_id: id, summary: `${b.action === "confirm" ? "Xác nhận" : "Bỏ qua"} ngoại lệ ${CATEGORY_LABELS[x.category] ?? x.category} ngày ${dmy(d)}`, reason: b.reason, before: { status: x.status }, after: { status } });
        await ctx.outbox(q, { aggregate_type: "time_exception", aggregate_id: id, type: "TimeExceptionResolved", payload: { exception_id: id, employment_id: x.employment_id, business_date: d, action: b.action } });
        return { id, status, version: Number(u.rows[0].version), recalculation: rc.periods };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/time-corrections", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const qs = z.object({ status: z.enum(["pending", "all", "applied", "rejected"]).default("pending") }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    const sf = await scopeFilter(ctx, "c.employment_id", params, [...READ_PERMS]);
    const rows = await ctx.q(`SELECT c.*, ${EMP_COLS} FROM time_corrections c ${EMP_JOIN("c.employment_id")} WHERE em.legal_entity_id = $1${sf.sql} ORDER BY c.created_at DESC LIMIT 300`, params);
    const items = rows.map(normCorrection).filter((c) => qs.status === "all" || (qs.status === "pending" ? ["proposed", "reviewed"].includes(c.status) : c.status === qs.status));
    return sendOk(reply, items.map((c: any) => ({ id: c.id, employment_id: c.employment_id, employee_code: c.employee_code, full_name: c.full_name, unit_name: c.unit_name, business_date: c.business_date, exception_id: c.exception_id, status: c.status, proposed_start: c.proposed_start, proposed_end: c.proposed_end, reason: c.reason, proposal_hash: c.proposal_hash, created_at: c.created_at, approved_by: c.approved_by, rejected_reason: c.rejected_reason, version: c.version })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/time-corrections", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-corrections", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = CorrectionZ.parse(req.body ?? {});
      let empId: string;
      let date: string;
      let exc: Record<string, any> | null = null;
      if (b.exception_id) {
        exc = (await ctx.q("SELECT * FROM time_exceptions WHERE id = $1 AND legal_entity_id = $2", [b.exception_id, e.id]))[0] ?? null;
        if (!exc) throw new DomainError("NOT_FOUND");
        empId = exc.employment_id;
        date = ymd(exc.business_date);
        assertVersion(Number(exc.version), b.expected_version, "Ngoại lệ");
        if (!["open", "explained"].includes(exc.status)) throw new DomainError("CONFLICT", "Ngoại lệ đã được xử lý");
      } else {
        if (!b.business_date) throw new DomainError("VALIDATION_FAILED", "Cần ngày công hoặc ngoại lệ", { fieldErrors: { business_date: "Bắt buộc" } });
        date = b.business_date;
        empId = b.employment_id && ctx.has("time.review") ? b.employment_id : ctx.scope.employment_id ?? "";
        if (!empId) throw new DomainError("SCOPE_DENIED", "Tài khoản không gắn hồ sơ nhân sự");
      }
      const self = empId === ctx.scope.employment_id;
      if (!(ctx.has("time.review") || (self && ctx.has("self.portal")))) throw new DomainError("SCOPE_DENIED");
      await ctx.assertEmploymentVisible(empId);
      if (date >= env.today) throw new DomainError("VALIDATION_FAILED", "Chỉ đề nghị sửa công cho ngày đã qua", { fieldErrors: { business_date: "Ngày đã qua" } });
      if (!b.proposed_start && !b.proposed_end) throw new DomainError("VALIDATION_FAILED", "Cần giờ vào hoặc giờ ra đề xuất", { fieldErrors: { proposed_end: "Bắt buộc một trong hai" } });
      const start = b.proposed_start ? new Date(localToUtc(addDays(date, b.start_day ?? 0), b.proposed_start, env.timezone)).toISOString() : null;
      const end = b.proposed_end ? new Date(localToUtc(addDays(date, b.end_day ?? 0), b.proposed_end, env.timezone)).toISOString() : null;
      if (start && end && Date.parse(end) <= Date.parse(start)) throw new DomainError("VALIDATION_FAILED", "Giờ ra phải sau giờ vào", { fieldErrors: { proposed_end: "Sau giờ vào" } });
      if (start && end && Date.parse(end) - Date.parse(start) > 16 * 3_600_000) throw new DomainError("VALIDATION_FAILED", "Khoảng làm đề xuất dài bất thường (trên 16 giờ)", { fieldErrors: { proposed_end: "Tối đa 16 giờ" } });
      const dup = await ctx.q("SELECT id FROM time_corrections WHERE employment_id = $1 AND business_date = $2 AND status IN ('proposed','reviewed')", [empId, date]);
      if (dup.length) throw new DomainError("CONFLICT", "Đã có đề nghị sửa công đang chờ duyệt cho ngày này", { context: { correction_id: dup[0].id } });
      if (b.evidence_ids?.length) {
        const f = await ctx.q("SELECT id FROM files WHERE id = ANY($1)", [b.evidence_ids]);
        if (f.length !== b.evidence_ids.length) throw new DomainError("VALIDATION_FAILED", "Tệp bằng chứng không tồn tại trong phạm vi", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      }
      const period = await periodFor(q2(ctx), e.id, date);
      if (!exc) {
        // Sửa công dùng cho ngày thiếu/lỗi log; ngày có log gốc đầy đủ và hợp lệ thì log gốc được ưu tiên
        const inp = await loadCalcInputs(q2(ctx), env, [empId], date, addDays(date, 1));
        const day = computeEmploymentDay(inp, empId, date, env.timezone);
        if (day && !day.exceptions.length && !day.unresolved_minutes) throw new DomainError("VALIDATION_FAILED", "Log gốc của ngày này đầy đủ và hợp lệ; sửa công chỉ áp dụng cho ngày thiếu hoặc lỗi log", { fieldErrors: { business_date: "Không có ngoại lệ" } });
      }
      const reason = b.evidence_note ? `${b.reason}\nBằng chứng: ${b.evidence_note}` : b.reason;
      const emp = (await ctx.q("SELECT employee_code FROM employments WHERE id = $1", [empId]))[0];
      await ctx.visibleEmploymentIds();
      const id = newId("tc");
      const hash = correctionHash({ employment_id: empId, business_date: date, proposed_start: start, proposed_end: end, reason });
      const out = await ctx.tx(async (q) => {
        const route = await routeApprover(q, empId, date, ctx.user.id);
        await q.query(
          `INSERT INTO time_corrections (id, tenant_id, exception_id, employment_id, business_date, proposed_start, proposed_end, reason, evidence_file_ids, proposal_hash, status, impact_minutes, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'proposed',$11,$12,$13,1)`,
          [id, ctx.tenant.id, exc?.id ?? null, empId, date, start, end, reason, b.evidence_ids ?? [], hash, Number(exc?.impact_minutes ?? 0), ctx.user.id, env.now]
        );
        if (exc) await q.query("UPDATE time_exceptions SET status = 'explained', version = version + 1 WHERE id = $1", [exc.id]);
        const aprId = await createApproval(ctx, q, { kind: "time_correction", subject_type: "time_correction", subject_id: id, subject_hash: hash, title: `Sửa công ${emp?.employee_code ?? ""} ngày ${dmy(date)}`, summary: reason.slice(0, 300), requested_for_employment_id: empId, assignee_role: route.assignee_role, assignee_id: route.assignee_id, due_at: new Date(Date.parse(env.now) + 2 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "time_correction.proposed", object_type: "time_correction", object_id: id, summary: `Đề nghị sửa công ${emp?.employee_code ?? ""} ngày ${dmy(date)}`, reason, after: { proposed_start: start, proposed_end: end } });
        await ctx.outbox(q, { aggregate_type: "time_correction", aggregate_id: id, type: "TimeCorrectionProposed", payload: { correction_id: id, employment_id: empId, business_date: date, proposal_hash: hash } });
        return { id, status: "proposed", proposal_hash: hash, approval_id: aprId, assignee_role: route.assignee_role, assignee_id: route.assignee_id, retro: period?.status === "locked", exception_status: exc ? "explained" : null };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/time-corrections/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-corrections/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("time.review");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = DecideZ.parse(req.body ?? {});
      const c = (await ctx.q("SELECT c.* FROM time_corrections c JOIN employments em ON em.id = c.employment_id WHERE c.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(c.employment_id);
      if (c.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự duyệt sửa công của chính mình");
      const apr = await pendingApproval(q2(ctx), "time_correction", id);
      if (!apr || apr.state !== "pending") throw new DomainError("CONFLICT", apr?.state === "invalidated" ? "Yêu cầu duyệt đã mất hiệu lực (dữ liệu gốc đã thay đổi)" : "Không còn yêu cầu chờ duyệt cho đề nghị này", { context: { state: apr?.state ?? null } });
      await ctx.visibleEmploymentIds();
      const r = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: b.decision, reason: b.reason ?? null, expected_subject_hash: b.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { approval: { id: r.approval.id, state: r.approval.state }, result: r.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
