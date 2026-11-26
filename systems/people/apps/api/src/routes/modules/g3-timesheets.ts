/**
 * G3 · S19 Bảng công tháng và truy vết.
 * GET /timesheets · GET /timesheets/cell · POST /timesheet-calculations (202 + job) · POST /timesheets/:id/submit
 * - Lưới người × ngày lấy bảng công hiện hành (timesheet_days_current, phiên bản thưa); nhân viên chỉ xem của mình.
 * - Ô công mở truy vết: log gốc, lịch ca (revision), đơn nghỉ, OT, công tác, sửa công, điều chỉnh, công thức phút.
 * - Tính lại tạo phiên bản mới (job), chỉ khi kỳ chưa khoá. Nhân viên xác nhận/phản hồi theo phiên bản.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { addDays, assertTransition, canTransition, dateList, localParts, localToUtc, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { registerJobHandler, stillOwns, writeAudit } from "@taki/runtime";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob } from "../../lib/scope";
import type { Ctx } from "../../context";
import { EMP_COLS, EMP_JOIN_ON_EM, STATUS_CODE_LABELS, assertCanSee, envOf, scopeFilter } from "./g3-common";
import { periodByKey } from "./g3-exceptions";
import { CALC_ENGINE, computeEmploymentDay, isWeekday, loadCalcInputs, loadPeriod, normTimesheet, recalcPeriod, ymd, type CalcEnv } from "./g3-time-calc";

const CalcZ = z.strictObject({ period_id: z.string().max(80), employment_ids: z.array(z.string().max(80)).max(500).optional(), reason: z.string().trim().max(300).optional() });
const SubmitZ = z.strictObject({ action: z.enum(["confirm", "dispute"]), comment: z.string().trim().max(1000).optional(), expected_version: z.number().int() });
const q2 = (ctx: Ctx): Queryable => ({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) });

export const LEGEND = [
  { code: "X", label: "Có công đủ", tone: "success" }, { code: "X-", label: "Thiếu giờ", tone: "warning" }, { code: "?", label: "Còn ngoại lệ / chờ duyệt", tone: "warning" },
  { code: "P", label: "Nghỉ phép", tone: "info" }, { code: "X/P", label: "Làm + nghỉ phép", tone: "info" }, { code: "KL", label: "Nghỉ không lương", tone: "neutral" },
  { code: "Ô", label: "Nghỉ có lý do riêng", tone: "neutral" }, { code: "CT", label: "Công tác", tone: "info" }, { code: "TX", label: "Làm từ xa", tone: "info" },
  { code: "OT", label: "Làm thêm ngày nghỉ", tone: "ai" }, { code: "L", label: "Nghỉ lễ có lương", tone: "info" }
];

export function timesheetId(periodId: string, empId: string) {
  return `tsh_${periodId}__${empId}`;
}
function parseTimesheetId(id: string): { period_id: string; employment_id: string } | null {
  const m = /^tsh_(.+)__(.+)$/.exec(id);
  return m ? { period_id: m[1], employment_id: m[2] } : null;
}

// ---------------------------------------------------------------- job tính lại kỳ

registerJobHandler("time", "timesheet_calculate", async (deps, job) => {
  const p = job.payload as { period_id: string; legal_entity_id: string; employment_ids: string[] | null; requested_by: string; reason?: string };
  // Kiểm tra lại quyền + phạm vi ngay trước side effect (membership có thể đã bị thu hồi)
  const mem = await deps.db.tenantTx(job.tenant_id, (q) => q.query<{ roles: string[]; status: string; legal_entity_ids: string[] | null; valid_to: string | null }>("SELECT roles, status, legal_entity_ids, valid_to::text FROM memberships WHERE user_id = $1", [p.requested_by]));
  const m = mem.rows[0];
  const perms = m ? permissionsForRoles(m.roles) : new Set();
  if (!m || m.status !== "active" || !(perms.has("time.review") || perms.has("time.close")) || (m.legal_entity_ids && !m.legal_entity_ids.includes(p.legal_entity_id))) return { state: "invalid_scope", error: "Người yêu cầu không còn quyền tính lại bảng công" };
  const le = await deps.db.tenantTx(job.tenant_id, (q) => q.query<{ timezone: string }>("SELECT timezone FROM legal_entities WHERE id = $1", [p.legal_entity_id]));
  const tz = le.rows[0]?.timezone || "Asia/Ho_Chi_Minh";
  const now = deps.clock.nowIso();
  const env: CalcEnv = { tenant_id: job.tenant_id, legal_entity_id: p.legal_entity_id, timezone: tz, today: localParts(now, tz).date, now, actor_id: p.requested_by, trace_id: job.correlation_id };
  if (!(await stillOwns(deps, job))) return { state: "cancelled", error: "Job đã mất quyền xử lý (lease)" };
  const result = await deps.db.tenantTx(job.tenant_id, async (q) => {
    const period = await loadPeriod(q, p.legal_entity_id, p.period_id);
    if (!period) return { blocked: "Không tìm thấy kỳ công" };
    if (period.status === "locked") return { blocked: "Kỳ công đã khoá; dùng điều chỉnh hồi tố" };
    const r = await recalcPeriod(q, env, period, p.employment_ids, p.reason ? `tính lại kỳ: ${p.reason}` : "tính lại kỳ");
    let to = period.status;
    if (period.status !== "calculated" && canTransition("timesheet", period.status, "calculated")) {
      assertTransition("timesheet", period.status, "calculated");
      to = "calculated";
      await q.query("UPDATE time_periods SET status = 'calculated', version = version + 1 WHERE id = $1", [period.id]);
    }
    await q.query("INSERT INTO time_period_log (id, tenant_id, time_period_id, action, from_status, to_status, timesheet_version, reason, result, actor_id, created_at) VALUES ($1,$2,$3,'recalculate',$4,$5,$6,$7,$8,$9,$10)", [newId("tpl"), job.tenant_id, period.id, period.status, to, r.version, p.reason ?? null, JSON.stringify({ changed: r.changed.length, unchanged: r.unchanged, exceptions_opened: r.exceptions_opened, exceptions_closed: r.exceptions_closed }), p.requested_by, now]);
    await writeAudit(q, { tenant_id: job.tenant_id, legal_entity_id: p.legal_entity_id, actor_id: p.requested_by, action: "timesheet.recalculated", object_type: "time_period", object_id: period.id, summary: `Tính lại bảng công ${period.period}: phiên bản ${r.version}, ${r.changed.length} ngày thay đổi`, reason: p.reason ?? null, trace_id: job.correlation_id, at: now });
    return { time_period_id: period.id, timesheet_version: r.version, changed_days: r.changed.length, unchanged_days: r.unchanged, exceptions_opened: r.exceptions_opened, exceptions_closed: r.exceptions_closed, status: to };
  });
  if ("blocked" in result) return { state: "blocked", error: String(result.blocked) };
  return { state: "done", result };
});

// ---------------------------------------------------------------- route

export async function registerTimesheetRoutes(app: FastifyInstance) {
  app.get("/api/v1/timesheets", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const qs = z.object({ period: z.string().max(40).optional(), unit_id: z.string().max(80).optional(), q: z.string().trim().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), employment_id: z.string().max(80).optional(), only: z.enum(["all", "exceptions", "unconfirmed"]).default("all") }).parse(req.query ?? {});
    const period = await periodByKey(ctx, qs.period);
    if (!period) throw new DomainError("NOT_FOUND", "Chưa có kỳ công");
    const full = (await ctx.q("SELECT * FROM time_periods WHERE id = $1", [period.id]))[0];
    const params: unknown[] = [e.id, period.date_from, period.date_to];
    const sf = await scopeFilter(ctx, "em.id", params, ["time.read"]);
    const people = await ctx.q(
      `SELECT em.id AS employment_id, ${EMP_COLS} FROM employments em ${EMP_JOIN_ON_EM}
        WHERE em.legal_entity_id = $1 AND em.status <> 'prehire' AND em.hire_date <= $3 AND (em.last_work_date IS NULL OR em.last_work_date >= $2)${sf.sql}
        ORDER BY em.employee_code`,
      params
    );
    const tsAll = await ctx.q("SELECT employment_id, sum(scheduled_minutes)::int AS sch, sum(regular_minutes)::int AS reg, sum(paid_leave_minutes)::int AS pl, sum(unpaid_leave_minutes)::int AS ul, sum(ot_payable_minutes)::int AS ot, sum(unresolved_minutes)::int AS unr, sum(exception_count)::int AS exc FROM timesheet_days_current WHERE time_period_id = $1 GROUP BY employment_id", [period.id]);
    const agg = new Map(tsAll.map((r) => [r.employment_id, r]));
    const conf = await ctx.q("SELECT DISTINCT ON (employment_id) employment_id, action, timesheet_version, comment, created_at FROM timesheet_confirmations WHERE time_period_id = $1 ORDER BY employment_id, created_at DESC", [period.id]);
    const confBy = new Map(conf.map((c) => [c.employment_id, c]));
    let filtered = people.filter((p) => (!qs.unit_id || p.unit_id === qs.unit_id) && (!qs.q || `${p.employee_code} ${p.full_name} ${p.unit_name ?? ""}`.toLowerCase().includes(qs.q.toLowerCase())));
    if (qs.only === "exceptions") filtered = filtered.filter((p) => Number(agg.get(p.employment_id)?.exc ?? 0) > 0);
    if (qs.only === "unconfirmed") filtered = filtered.filter((p) => confBy.get(p.employment_id)?.timesheet_version !== Number(full.timesheet_version));
    const { items, page } = pageOf(filtered, qs.cursor, qs.limit ?? 50, `${e.id}:${period.id}:${JSON.stringify({ u: qs.unit_id ?? null, q: qs.q ?? null, o: qs.only })}`);
    const ids = items.map((p) => p.employment_id);
    const cells = ids.length ? await ctx.q("SELECT * FROM timesheet_days_current WHERE time_period_id = $1 AND employment_id = ANY($2)", [period.id, ids]) : [];
    const byEmp = new Map<string, Record<string, unknown>>();
    for (const c of cells.map(normTimesheet)) {
      const m = byEmp.get(c.employment_id) ?? {};
      m[c.business_date] = { c: c.status_code, s: c.scheduled_minutes, r: c.regular_minutes, pl: c.paid_leave_minutes, ul: c.unpaid_leave_minutes, ot: c.ot_payable_minutes, u: c.unresolved_minutes, x: c.exception_count, v: c.timesheet_version };
      byEmp.set(c.employment_id, m);
    }
    const tot = (id: string) => {
      const a = agg.get(id);
      return { scheduled: Number(a?.sch ?? 0), actual: Number(a?.reg ?? 0), paid_leave: Number(a?.pl ?? 0), unpaid_leave: Number(a?.ul ?? 0), ot: Number(a?.ot ?? 0), unresolved: Number(a?.unr ?? 0), exceptions: Number(a?.exc ?? 0) };
    };
    const rows = items.map((p) => ({ id: timesheetId(period.id, p.employment_id), employment_id: p.employment_id, employee_code: p.employee_code, full_name: p.full_name, unit_id: p.unit_id, unit_name: p.unit_name, totals: tot(p.employment_id), days: byEmp.get(p.employment_id) ?? {}, confirmation: confBy.get(p.employment_id) ? { action: confBy.get(p.employment_id)!.action, timesheet_version: Number(confBy.get(p.employment_id)!.timesheet_version), at: iso(confBy.get(p.employment_id)!.created_at), current: Number(confBy.get(p.employment_id)!.timesheet_version) === Number(full.timesheet_version) } : null }));
    const selId = qs.employment_id && filtered.some((p) => p.employment_id === qs.employment_id) ? qs.employment_id : rows[0]?.employment_id ?? null;
    const sel = selId ? filtered.find((p) => p.employment_id === selId)! : null;
    const unresolvedPeople = filtered.filter((p) => Number(agg.get(p.employment_id)?.exc ?? 0) > 0).length;
    const locked = full.status === "locked";
    return sendOk(reply, {
      period: { id: period.id, period: period.period, date_from: period.date_from, date_to: period.date_to, status: full.status, timesheet_version: Number(full.timesheet_version), locked, snapshot_id: full.snapshot_id, lock_hash: full.lock_hash },
      dates: dateList(period.date_from, addDays(period.date_to, 1)).map((d) => ({ date: d, weekday: isWeekday(d) })),
      legend: LEGEND,
      rows,
      selected: sel ? { employment_id: sel.employment_id, employee_code: sel.employee_code, full_name: sel.full_name, unit_name: sel.unit_name, totals: tot(sel.employment_id), timesheet_id: timesheetId(period.id, sel.employment_id) } : null,
      unresolved: { people: unresolvedPeople, exceptions: filtered.reduce((s, p) => s + Number(agg.get(p.employment_id)?.exc ?? 0), 0) },
      confirmations: { confirmed: conf.filter((c) => c.action === "confirmed" && Number(c.timesheet_version) === Number(full.timesheet_version)).length, disputed: conf.filter((c) => c.action === "disputed").length, population: filtered.length },
      self_only: sf.selfOnly,
      can: {
        recalculate: (ctx.has("time.review") || ctx.has("time.close")) && !locked && !sf.selfOnly,
        recalculate_reason: locked ? "Kỳ đã khoá; dùng điều chỉnh hồi tố" : !(ctx.has("time.review") || ctx.has("time.close")) ? "Cần quyền rà soát hoặc chốt công" : null,
        confirm: Boolean(ctx.scope.employment_id && ctx.has("self.portal") && !locked && filtered.some((p) => p.employment_id === ctx.scope.employment_id)),
        confirm_reason: locked ? "Kỳ đã khoá" : !ctx.scope.employment_id ? "Tài khoản không gắn hồ sơ nhân sự" : null
      }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: locked ? "complete" : "partial", definition_version: `${CALC_ENGINE} · bảng công v${full.timesheet_version}` }), { page });
  });

  app.get("/api/v1/timesheets/cell", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const env = envOf(ctx);
    const qs = z.object({ employment_id: z.string().max(80), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query ?? {});
    const { self } = await assertCanSee(ctx, qs.employment_id, ["time.read"]);
    const d = qs.date;
    const emp = (await ctx.q(`SELECT em.id, ${EMP_COLS} FROM employments em ${EMP_JOIN_ON_EM} WHERE em.id = $1 AND em.legal_entity_id = $2`, [qs.employment_id, e.id]))[0];
    const period = (await ctx.q("SELECT id, period, status, timesheet_version FROM time_periods WHERE legal_entity_id = $1 AND date_from <= $2 AND date_to >= $2", [e.id, d]))[0] ?? null;
    const history = (await ctx.q("SELECT * FROM timesheet_days WHERE employment_id = $1 AND business_date = $2 ORDER BY timesheet_version DESC", [qs.employment_id, d])).map(normTimesheet);
    const cur = history[0] ?? null;
    const inp = await loadCalcInputs(q2(ctx), env, [qs.employment_id], d, addDays(d, 1));
    const r = d < env.today ? computeEmploymentDay(inp, qs.employment_id, d, env.timezone) : null;
    const lp = (ms: number) => { const p = localParts(ms, env.timezone); return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
    const evs = (inp.events.get(qs.employment_id) ?? []).filter((ev) => ev.local_date === d || (r?.shift && ev.t >= r.shift.window.start && ev.t <= r.shift.window.end));
    const leaves = await ctx.q("SELECT lr.id, lr.start_at, lr.end_at, lr.minutes, lr.status, lt.name, lt.code, lt.privacy_level, lt.paid FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employment_id = $1 AND lr.status IN ('approved','submitted') AND lr.start_at < $3 AND lr.end_at > $2", [qs.employment_id, new Date(localToUtc(d, "00:00", env.timezone)).toISOString(), new Date(localToUtc(addDays(d, 1), "06:00", env.timezone)).toISOString()]);
    const ots = await ctx.q("SELECT * FROM overtime_requests WHERE employment_id = $1 AND business_date = $2", [qs.employment_id, d]);
    const trips = await ctx.q("SELECT id, kind, date_from, date_to, destination, purpose, status FROM business_trips WHERE employment_id = $1 AND date_from <= $2 AND date_to >= $2", [qs.employment_id, d]);
    const corrs = await ctx.q("SELECT id, status, proposed_start, proposed_end, reason, approved_by, approved_at, applied_event_ids FROM time_corrections WHERE employment_id = $1 AND business_date = $2 ORDER BY created_at", [qs.employment_id, d]);
    const adjs = await ctx.q("SELECT id, source_period_id, target_period, delta, reason, status, created_at FROM time_adjustments WHERE employment_id = $1 AND business_date = $2 ORDER BY created_at", [qs.employment_id, d]);
    const exc = await ctx.q("SELECT id, category, status, impact_minutes, detail, resolution FROM time_exceptions WHERE employment_id = $1 AND business_date = $2 ORDER BY created_at", [qs.employment_id, d]);
    const profile = (await ctx.q("SELECT id, name, version, verified FROM time_rule_profiles WHERE legal_entity_id = $1 ORDER BY valid_from DESC LIMIT 1", [e.id]))[0] ?? null;
    const redacted = new Set<string>();
    const tpl = r?.template ?? null;
    return sendOk(reply, {
      employee: emp ? { employment_id: emp.id, employee_code: emp.employee_code, full_name: emp.full_name, unit_name: emp.unit_name } : null,
      date: d,
      period: period ? { id: period.id, period: period.period, status: period.status, timesheet_version: Number(period.timesheet_version) } : null,
      cell: cur ? { ...cur, label: STATUS_CODE_LABELS[cur.status_code] ?? cur.status_code } : null,
      history: history.map((h) => ({ timesheet_version: h.timesheet_version, status_code: h.status_code, regular_minutes: h.regular_minutes, paid_leave_minutes: h.paid_leave_minutes, unresolved_minutes: h.unresolved_minutes, ot_payable_minutes: h.ot_payable_minutes, calc_reason: h.calc_reason ?? "Dữ liệu gốc của kỳ", calculated_at: h.calculated_at })),
      shift: tpl && r?.shift ? { template_id: tpl.id, code: tpl.code, name: tpl.name, revision: tpl.revision, start: lp(r.shift.blocks[0].start), end: lp(r.shift.blocks[r.shift.blocks.length - 1].end), expected_minutes: r.shift.expected_minutes, cross_midnight: r.shift.cross_midnight, breaks: tpl.breaks } : null,
      events: evs.map((ev) => ({ id: ev.id, local_time: lp(ev.t), local_date: ev.local_date, direction: ev.direction, source: ev.source, device_id: ev.device_id, received_at: ev.received_at, used: r ? r.used_event_ids.includes(ev.id) : false, superseded: r ? r.superseded_correction_ids.includes(ev.id) : false })),
      intervals: (r?.intervals ?? []).map((i) => ({ start: lp(i.start), end: lp(i.end), minutes: Math.floor((i.end - i.start) / 60_000), confidence: i.confidence })),
      leaves: leaves.map((l) => {
        const sensitive = l.privacy_level === "sensitive" && !self && !ctx.canSeeField("pii");
        if (sensitive) redacted.add("leave_type");
        return { id: l.id, label: sensitive ? "Vắng mặt (lý do riêng)" : l.name, code: sensitive ? null : l.code, paid: l.paid, minutes: Number(l.minutes), status: l.status, start: lp(Date.parse(iso(l.start_at)!)), end: lp(Date.parse(iso(l.end_at)!)) };
      }),
      overtime: ots.map((o) => ({ id: o.id, requested_minutes: Number(o.requested_minutes), approved_minutes: o.approved_minutes === null ? null : Number(o.approved_minutes), actual_minutes: o.actual_minutes === null ? null : Number(o.actual_minutes), payable_minutes: o.payable_minutes === null ? null : Number(o.payable_minutes), status: o.status, start: lp(Date.parse(iso(o.requested_start)!)), end: lp(Date.parse(iso(o.requested_end)!)) })),
      trips: trips.map((t) => ({ id: t.id, kind: t.kind, date_from: ymd(t.date_from), date_to: ymd(t.date_to), destination: t.destination, status: t.status })),
      corrections: corrs.map((c) => ({ id: c.id, status: c.status, proposed_start: c.proposed_start ? lp(Date.parse(iso(c.proposed_start)!)) : null, proposed_end: c.proposed_end ? lp(Date.parse(iso(c.proposed_end)!)) : null, reason: c.reason, approved_by: c.approved_by, approved_at: iso(c.approved_at), applied_event_ids: c.applied_event_ids ?? [] })),
      adjustments: adjs.map((a) => ({ id: a.id, source_period_id: a.source_period_id, target_period: a.target_period, delta: a.delta, reason: a.reason, status: a.status, created_at: iso(a.created_at) })),
      exceptions: exc.map((x) => ({ id: x.id, category: x.category, status: x.status, impact_minutes: Number(x.impact_minutes), detail: x.detail, resolution: x.resolution })),
      formula: r ? {
        scheduled: { value: r.scheduled_minutes, text: "Lịch làm có trả lương = khối ca − nghỉ giữa ca không trả" },
        regular: { value: r.regular_minutes, text: "Công thường = giao(khoảng làm đã ghép, lịch có trả lương)" },
        paid_leave: { value: r.paid_leave_minutes, text: "Nghỉ hưởng lương = giao(đơn nghỉ có lương, lịch) − phút đã làm" },
        unpaid_leave: { value: r.unpaid_leave_minutes, text: "Nghỉ không lương = giao(đơn nghỉ không lương, lịch) − phút đã làm" },
        unresolved: { value: r.unresolved_minutes, text: "Chưa giải trình = lịch − (công thường + nghỉ hưởng lương + nghỉ không lương)" },
        ot_payable: { value: r.ot_payable_minutes, text: "OT được trả = min(giao(phút ngoài lịch, khoảng OT đã duyệt), phút duyệt)" },
        night: { value: r.regular_night_minutes, text: "Phút đêm trong giờ làm theo lịch (22:00-06:00)" },
        check: r.regular_minutes + r.paid_leave_minutes + r.unpaid_leave_minutes + r.unresolved_minutes === r.scheduled_minutes || Boolean(r.trip_kind) || !r.shift
      } : null,
      rule_version: { engine: CALC_ENGINE, shift_revision: tpl ? `${tpl.code} v${tpl.revision} (hiệu lực từ ${tpl.valid_from})` : null, profile: profile ? `${profile.name} v${profile.version}${profile.verified ? "" : " (minh hoạ, chưa xác minh)"}` : null, calendar: "hcal_2026@1" },
      recompute_matches: r && cur ? cur.regular_minutes === r.regular_minutes && cur.unresolved_minutes === r.unresolved_minutes && cur.paid_leave_minutes === r.paid_leave_minutes : null
    }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: [...redacted] }));
  });

  app.post("/api/v1/timesheet-calculations", async (req, reply) =>
    withIdempotency(req, reply, "POST /timesheet-calculations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("time.review", "time.close");
      const e = ctx.requireEntity();
      const b = CalcZ.parse(req.body ?? {});
      const period = await loadPeriod(q2(ctx), e.id, b.period_id);
      if (!period) throw new DomainError("NOT_FOUND");
      if (period.status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ công đã khoá; mở lại kỳ hoặc dùng điều chỉnh hồi tố");
      const vis = await ctx.visibleEmploymentIds();
      let ids: string[] | null = b.employment_ids ?? null;
      if (vis) ids = (ids ?? vis).filter((x) => vis.includes(x));
      if (ids && !ids.length) throw new DomainError("SCOPE_DENIED", "Không có nhân sự trong phạm vi để tính lại");
      return ctx.tx((q) => acceptJob(reply, ctx, q, { queue: "time", kind: "timesheet_calculate", payload: { period_id: period.id, legal_entity_id: e.id, employment_ids: ids, reason: b.reason ?? null }, dedupe_key: `tscalc:${ctx.tenant.id}:${period.id}:v${period.timesheet_version}:${hashPayload(ids ?? "all").slice(0, 16)}` }, { time_period_id: period.id, from_timesheet_version: period.timesheet_version }));
    }, { required: true })
  );

  app.post("/api/v1/timesheets/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /timesheets/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const ref = parseTimesheetId(id);
      if (!ref || ref.employment_id !== ctx.scope.employment_id) throw new DomainError("NOT_FOUND");
      const b = SubmitZ.parse(req.body ?? {});
      const period = await loadPeriod(q2(ctx), e.id, ref.period_id);
      if (!period) throw new DomainError("NOT_FOUND");
      if (period.status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ công đã khoá");
      if (period.timesheet_version !== b.expected_version) throw new DomainError("VERSION_CONFLICT", `Bảng công đã có phiên bản ${period.timesheet_version}; xem lại trước khi xác nhận`, { currentVersion: period.timesheet_version });
      if (b.action === "dispute" && (!b.comment || b.comment.length < 10)) throw new DomainError("VALIDATION_FAILED", "Phản hồi cần nội dung (tối thiểu 10 ký tự)", { fieldErrors: { comment: "Bắt buộc" } });
      const out = await ctx.tx(async (q) => {
        const r = await q.query("INSERT INTO timesheet_confirmations (id, tenant_id, time_period_id, employment_id, timesheet_version, action, comment, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, time_period_id, employment_id, timesheet_version) DO NOTHING RETURNING id", [newId("tsc"), ctx.tenant.id, period.id, ref.employment_id, period.timesheet_version, b.action === "confirm" ? "confirmed" : "disputed", b.comment ?? null, ctx.user.id, ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("CONFLICT", "Bạn đã gửi xác nhận cho phiên bản bảng công này");
        await ctx.audit(q, { action: `timesheet.${b.action}`, object_type: "time_period", object_id: period.id, summary: `${b.action === "confirm" ? "Xác nhận" : "Phản hồi"} bảng công ${period.period} phiên bản ${period.timesheet_version}`, reason: b.comment ?? null });
        return { id, action: b.action === "confirm" ? "confirmed" : "disputed", timesheet_version: period.timesheet_version };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
