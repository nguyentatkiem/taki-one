/**
 * G3 · Tính công dùng chung (một người một ngày / cả kỳ) chỉ bằng engine @taki/domain.
 * Chạy với Queryable `q` (không cần Ctx) để dùng được trong transaction của route, approval handler,
 * consumer outbox (AttendanceEventAccepted) và job tính lại kỳ.
 *
 * Quy tắc:
 * - Log gốc bất biến; sửa công là event mới nguồn `correction`. Log gốc đầy đủ được ưu tiên hơn log sửa công ước tính:
 *   chỉ dùng event sửa công khi bản ghép từ log gốc còn ngoại lệ chặn.
 * - Ca lấy từ roster ĐÃ CÔNG BỐ (bản nháp không ảnh hưởng, T038); mẫu ca chọn revision có hiệu lực tại ngày nghiệp vụ.
 * - Phút: computeDay (không cộng chồng công/nghỉ/OT, T045); OT trả ≤ phút đã duyệt; công tác/làm từ xa đủ công theo lịch, không trừ phép (T048).
 * - Phiên bản thưa: tính lại chỉ ghi dòng mới cho ngày thay đổi, kỳ tăng timesheet_version (T032).
 * - Kỳ đã khoá: không sửa dòng/snapshot, tạo time_adjustments đề xuất (T033).
 */
import type { Queryable } from "@taki/db";
import {
  addDays, computeDay, dateList, dayOfWeek, detectShiftMismatch, intersect, localParts, localToUtc, materializeShift, minutesOf, newId,
  nightSpans, normalize, pairEvents, proposalHash,
  type ExceptionCandidate, type LeaveSpan, type MaterializedShift, type OtSpan, type PairedInterval, type PairResult, type RawEvent, type ShiftTemplate
} from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";

export const CALC_ENGINE = "people-time@1.0.0";

export interface CalcEnv {
  tenant_id: string;
  legal_entity_id: string;
  timezone: string;
  /** Ngày nghiệp vụ hôm nay: chỉ tính các ngày < today (ngày đang diễn ra chưa tính). */
  today: string;
  now: string;
  actor_id: string;
  actor_name?: string | null;
  trace_id: string;
}

export interface TemplateRow {
  id: string;
  legal_entity_id: string;
  code: string;
  name: string;
  revision: number;
  blocks: { start: string; end: string }[];
  breaks: { start: string; end: string; paid: boolean }[];
  window_before_min: number;
  window_after_min: number;
  max_interval_min: number;
  grace_min: number;
  cross_midnight: boolean;
  expected_minutes: number;
  required_skills: string[];
  color: string | null;
  status: string;
  valid_from: string;
  valid_to: string | null;
  version: number;
}

export interface PeriodRow {
  id: string;
  legal_entity_id: string;
  period: string;
  date_from: string;
  date_to: string;
  cutoff_at: string;
  status: string;
  timesheet_version: number;
  locked_at: string | null;
  lock_hash: string | null;
  snapshot_id: string | null;
  event_watermark: string | null;
  version: number;
}

export interface CalcEvent extends RawEvent {
  source: string;
  local_date: string;
  t: number;
  correction_id: string | null;
  device_id: string | null;
  received_at: string;
}

interface EmpInfo { id: string; code: string; hire_date: string; last_work_date: string | null; status: string; fte: number; unit_id: string | null }
interface AsgInfo { id: string; shift_template_id: string; roster_version_id: string; version_no: number }
interface LeaveInfo { id: string; start: number; end: number; paid: boolean; code: string; type_id: string; minutes: number }
interface OtInfo { id: string; start: number; end: number; approved: boolean; approved_minutes: number | null; status: string; requested_minutes: number; day_type: string }
interface TripInfo { id: string; kind: string; from: string; to: string }

export interface CalcInputs {
  emps: Map<string, EmpInfo>;
  asg: Map<string, AsgInfo>;
  templates: TemplateRow[];
  events: Map<string, CalcEvent[]>;
  leaves: Map<string, LeaveInfo[]>;
  ots: Map<string, OtInfo[]>;
  trips: Map<string, TripInfo[]>;
  holidays: Map<string, { name: string; paid: boolean }>;
}

export interface SnapshotDay { d: string; std: number; paid: number; unpaid: number; night: number; ot: { minutes: number; day_type: "weekday" | "weekend" | "holiday"; night: boolean }[] }

export interface DayResult {
  employment_id: string;
  business_date: string;
  shift_template_id: string | null;
  shift: MaterializedShift | null;
  template: TemplateRow | null;
  day_type: "weekday" | "weekend" | "holiday";
  status_code: string;
  scheduled_minutes: number;
  regular_minutes: number;
  paid_leave_minutes: number;
  unpaid_leave_minutes: number;
  holiday_minutes: number;
  night_minutes: number;
  ot_night_minutes: number;
  regular_night_minutes: number;
  ot_actual_minutes: number;
  ot_payable_minutes: number;
  unresolved_minutes: number;
  late_minutes: number;
  early_out_minutes: number;
  outside_schedule_minutes: number;
  trip_kind: string | null;
  leave_code: string | null;
  paid_holiday: boolean;
  segments: { local_date: string; minutes: number; night_minutes: number }[];
  /** Ngoại lệ chặn tính từ bộ event đã dùng. */
  exceptions: ExceptionCandidate[];
  intervals: PairedInterval[];
  used_event_ids: string[];
  superseded_correction_ids: string[];
  leave_ids: string[];
  ot_ids: string[];
  trip_id: string | null;
}

// ---------------------------------------------------------------- tiện ích

export const ymd = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
export const isoOf = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
export const isWeekday = (d: string) => ![0, 6].includes(dayOfWeek(d));
const j = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;

export function toTemplate(t: TemplateRow): ShiftTemplate {
  return { code: t.code, blocks: j(t.blocks), breaks: j(t.breaks), window_before_min: t.window_before_min, window_after_min: t.window_after_min, max_interval_min: t.max_interval_min, grace_min: t.grace_min };
}

export function normTemplate(r: Record<string, any>): TemplateRow {
  return { ...r, blocks: j(r.blocks), breaks: j(r.breaks), required_skills: r.required_skills ?? [], valid_from: ymd(r.valid_from), valid_to: r.valid_to ? ymd(r.valid_to) : null, revision: Number(r.revision), version: Number(r.version), expected_minutes: Number(r.expected_minutes) } as TemplateRow;
}

/** Mẫu ca có hiệu lực tại ngày: cùng mã, revision có valid_from ≤ d < valid_to (sửa mẫu ca chỉ có hiệu lực tương lai). */
export function resolveTemplate(templates: TemplateRow[], assignedId: string, d: string): TemplateRow | null {
  const base = templates.find((t) => t.id === assignedId);
  if (!base) return null;
  const same = templates.filter((t) => t.code === base.code && t.legal_entity_id === base.legal_entity_id && t.status !== "draft");
  const hit = same.filter((t) => t.valid_from <= d && (!t.valid_to || d < t.valid_to)).sort((a, b) => b.revision - a.revision)[0];
  return hit ?? base;
}

export async function loadTemplates(q: Queryable, entityId: string): Promise<TemplateRow[]> {
  const r = await q.query("SELECT * FROM shift_templates WHERE legal_entity_id = $1 ORDER BY code, revision", [entityId]);
  return r.rows.map(normTemplate);
}

export function normPeriod(r: Record<string, any>): PeriodRow {
  return { ...r, date_from: ymd(r.date_from), date_to: ymd(r.date_to), cutoff_at: isoOf(r.cutoff_at), locked_at: r.locked_at ? isoOf(r.locked_at) : null, event_watermark: r.event_watermark ? isoOf(r.event_watermark) : null, timesheet_version: Number(r.timesheet_version), version: Number(r.version) } as PeriodRow;
}

export async function periodFor(q: Queryable, entityId: string, d: string): Promise<PeriodRow | null> {
  const r = await q.query("SELECT * FROM time_periods WHERE legal_entity_id = $1 AND date_from <= $2 AND date_to >= $2 LIMIT 1", [entityId, d]);
  return r.rows[0] ? normPeriod(r.rows[0]) : null;
}

export async function loadPeriod(q: Queryable, entityId: string, id: string): Promise<PeriodRow | null> {
  const r = await q.query("SELECT * FROM time_periods WHERE legal_entity_id = $1 AND id = $2", [entityId, id]);
  return r.rows[0] ? normPeriod(r.rows[0]) : null;
}

/** Ca có hiệu lực theo roster đã công bố (không lấy bản nháp, không lấy bản bị thay thế). */
export const PUBLISHED_ASSIGNMENTS_SQL = `
  SELECT sa.id, sa.employment_id, sa.business_date, sa.shift_template_id, sa.roster_version_id, rv.unit_id, rv.version_no
    FROM shift_assignments sa JOIN roster_versions rv ON rv.id = sa.roster_version_id
   WHERE rv.legal_entity_id = $1 AND rv.status = 'published' AND sa.status = 'planned'`;

// ---------------------------------------------------------------- tải dữ liệu

/** Tải dữ liệu tính công cho danh sách người (null = mọi người của pháp nhân) trong [from, toExcl). */
export async function loadCalcInputs(q: Queryable, env: CalcEnv, empIds: string[] | null, from: string, toExcl: string): Promise<CalcInputs> {
  const e = env.legal_entity_id;
  const tz = env.timezone;
  const params = (extra: unknown[]) => (empIds ? [...extra, empIds] : extra);
  const empCond = (col: string, n: number) => (empIds ? ` AND ${col} = ANY($${n})` : "");
  const emps = await q.query(
    `SELECT em.id, em.employee_code, em.hire_date, em.last_work_date, em.status,
            (SELECT a.fte FROM assignments a WHERE a.employment_id = em.id ORDER BY a.valid_from DESC LIMIT 1) AS fte,
            (SELECT a.unit_id FROM assignments a WHERE a.employment_id = em.id AND a.valid_from <= $2 ORDER BY a.valid_from DESC LIMIT 1) AS unit_id
       FROM employments em WHERE em.legal_entity_id = $1${empCond("em.id", 3)}`,
    params([e, addDays(toExcl, -1)])
  );
  const empMap = new Map<string, EmpInfo>();
  for (const r of emps.rows) empMap.set(r.id, { id: r.id, code: r.employee_code, hire_date: ymd(r.hire_date), last_work_date: r.last_work_date ? ymd(r.last_work_date) : null, status: r.status, fte: r.fte === null || r.fte === undefined ? 1 : Number(r.fte), unit_id: r.unit_id ?? null });
  const ids = [...empMap.keys()];
  const from1 = addDays(from, -1);
  const asgRows = await q.query(`${PUBLISHED_ASSIGNMENTS_SQL} AND sa.business_date >= $2 AND sa.business_date < $3 AND sa.employment_id = ANY($4)`, [e, from1, toExcl, ids]);
  const asg = new Map<string, AsgInfo>();
  for (const r of asgRows.rows) {
    const k = `${r.employment_id}:${ymd(r.business_date)}`;
    const prev = asg.get(k);
    // nhiều bản công bố cùng ngày (dữ liệu chuyển đơn vị): lấy bản mới nhất
    if (!prev || Number(r.version_no) > prev.version_no) asg.set(k, { id: r.id, shift_template_id: r.shift_template_id, roster_version_id: r.roster_version_id, version_no: Number(r.version_no) });
  }
  const templates = await loadTemplates(q, e);
  const evFrom = new Date(localToUtc(from1, "00:00", tz)).toISOString();
  const evTo = new Date(localToUtc(addDays(toExcl, 1), "12:00", tz)).toISOString();
  const evRows = await q.query(
    `SELECT id, employment_id, occurred_at, received_at, direction, source, correction_id, device_id FROM attendance_events
      WHERE legal_entity_id = $1 AND status = 'accepted' AND employment_id = ANY($2) AND occurred_at >= $3 AND occurred_at < $4 ORDER BY occurred_at, id`,
    [e, ids, evFrom, evTo]
  );
  const events = new Map<string, CalcEvent[]>();
  for (const r of evRows.rows) {
    const at = isoOf(r.occurred_at);
    const ev: CalcEvent = { id: r.id, occurred_at: at, direction: r.direction, source: r.source, correction_id: r.correction_id ?? null, device_id: r.device_id ?? null, received_at: isoOf(r.received_at), t: Date.parse(at), local_date: localParts(at, tz).date };
    (events.get(r.employment_id) ?? events.set(r.employment_id, []).get(r.employment_id)!).push(ev);
  }
  const lvRows = await q.query(
    `SELECT lr.id, lr.employment_id, lr.start_at, lr.end_at, lr.minutes, lt.paid, lt.code, lt.id AS type_id FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.status = 'approved' AND lr.employment_id = ANY($1) AND lr.end_at > $2 AND lr.start_at < $3`,
    [ids, evFrom, evTo]
  );
  const leaves = new Map<string, LeaveInfo[]>();
  for (const r of lvRows.rows) (leaves.get(r.employment_id) ?? leaves.set(r.employment_id, []).get(r.employment_id)!).push({ id: r.id, start: Date.parse(isoOf(r.start_at)), end: Date.parse(isoOf(r.end_at)), paid: Boolean(r.paid), code: r.code, type_id: r.type_id, minutes: Number(r.minutes) });
  const otRows = await q.query(
    `SELECT id, employment_id, business_date, requested_start, requested_end, requested_minutes, approved_minutes, status, day_type FROM overtime_requests
      WHERE employment_id = ANY($1) AND business_date >= $2 AND business_date < $3 AND status NOT IN ('rejected','cancelled')`,
    [ids, from1, toExcl]
  );
  const ots = new Map<string, OtInfo[]>();
  for (const r of otRows.rows) {
    const k = `${r.employment_id}:${ymd(r.business_date)}`;
    const approved = ["approved", "reconciled", "escalated"].includes(r.status) && r.approved_minutes !== null;
    (ots.get(k) ?? ots.set(k, []).get(k)!).push({ id: r.id, start: Date.parse(isoOf(r.requested_start)), end: Date.parse(isoOf(r.requested_end)), approved, approved_minutes: r.approved_minutes === null ? null : Number(r.approved_minutes), status: r.status, requested_minutes: Number(r.requested_minutes), day_type: r.day_type });
  }
  const trRows = await q.query("SELECT id, employment_id, kind, date_from, date_to FROM business_trips WHERE status = 'approved' AND employment_id = ANY($1) AND date_to >= $2 AND date_from < $3", [ids, from1, toExcl]);
  const trips = new Map<string, TripInfo[]>();
  for (const r of trRows.rows) (trips.get(r.employment_id) ?? trips.set(r.employment_id, []).get(r.employment_id)!).push({ id: r.id, kind: r.kind, from: ymd(r.date_from), to: ymd(r.date_to) });
  const holRows = await q.query("SELECT h.date, h.name, h.paid FROM holidays h JOIN holiday_calendars c ON c.id = h.calendar_id WHERE c.legal_entity_id = $1 AND c.status = 'active' AND h.date >= $2 AND h.date < $3", [e, from1, toExcl]);
  const holidays = new Map<string, { name: string; paid: boolean }>();
  for (const r of holRows.rows) holidays.set(ymd(r.date), { name: r.name, paid: Boolean(r.paid) });
  return { emps: empMap, asg, templates, events, leaves, ots, trips, holidays };
}

// ---------------------------------------------------------------- tính một ngày (thuần)

/** Ghép tuần tự cho ngày không có ca (OT ngày nghỉ): in → out liên tiếp; lẻ → ngoại lệ, không tự đóng. */
function pairWithoutShift(events: CalcEvent[]): PairResult {
  const sorted = [...events].sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
  const intervals: PairedInterval[] = [];
  const exceptions: ExceptionCandidate[] = [];
  const known = sorted.every((e) => e.direction !== "unknown");
  const seq = known ? sorted : sorted.map((e, i) => ({ ...e, direction: (i % 2 === 0 ? "in" : "out") as RawEvent["direction"] }));
  let open: (typeof seq)[number] | null = null;
  for (const e of seq) {
    if (e.direction === "in") {
      if (open) exceptions.push({ category: "DOUBLE_IN", blocking: true, event_ids: [open.id, e.id], impact_minutes: 0, detail: "Hai lần vào liên tiếp ngoài lịch ca" });
      else open = e;
    } else if (!open) {
      exceptions.push({ category: "MISSING_IN", blocking: true, event_ids: [e.id], impact_minutes: 0, detail: "Có giờ ra nhưng thiếu giờ vào" });
    } else {
      if (e.t > open.t) intervals.push({ start: open.t, end: e.t, in_event_id: open.id, out_event_id: e.id, confidence: known ? "high" : "low" });
      open = null;
    }
  }
  if (open) exceptions.push({ category: "MISSING_OUT", blocking: true, event_ids: [open.id], impact_minutes: 0, detail: "Thiếu giờ ra; không tự đặt giờ ra" });
  return { intervals, exceptions, considered_event_ids: sorted.map((e) => e.id) };
}

const NIGHT = { start: "22:00", end: "06:00" };

function stdOf(emp: EmpInfo, d: string): number {
  return isWeekday(d) ? Math.round(480 * emp.fte) : 0;
}

/** Tính một người một ngày từ dữ liệu đã tải. null = không có dòng công (ngoài thời gian làm việc, ngày nghỉ không OT). */
export function computeEmploymentDay(inp: CalcInputs, empId: string, d: string, tz: string): DayResult | null {
  const emp = inp.emps.get(empId);
  if (!emp || emp.status === "prehire") return null;
  if (d < emp.hire_date || (emp.last_work_date && d > emp.last_work_date)) return null;
  const a = inp.asg.get(`${empId}:${d}`);
  const tpl = a ? resolveTemplate(inp.templates, a.shift_template_id, d) : null;
  const shift = tpl ? materializeShift(d, toTemplate(tpl), tz) : null;
  const ots = inp.ots.get(`${empId}:${d}`) ?? [];
  const hol = inp.holidays.get(d) ?? null;
  const paidHoliday = Boolean(hol?.paid && !shift && isWeekday(d));
  if (!shift && !ots.length && !paidHoliday) return null;
  const trip = (inp.trips.get(empId) ?? []).find((t) => t.from <= d && d <= t.to) ?? null;
  const all = inp.events.get(empId) ?? [];
  const dayStart = localToUtc(d, "00:00", tz);
  const dayEnd = localToUtc(addDays(d, 1), "00:00", tz);
  const inScope = shift ? all.filter((e) => e.t >= shift.window.start && e.t <= shift.window.end) : all.filter((e) => e.t >= dayStart && e.t < dayEnd);
  const raw = inScope.filter((e) => e.source !== "correction");
  const corr = inScope.filter((e) => e.source === "correction");
  const pair = (evs: CalcEvent[]) => (shift ? pairEvents(evs, shift, { max_interval_min: tpl!.max_interval_min }) : pairWithoutShift(evs));
  let pr = pair(raw);
  let used: CalcEvent[] = raw;
  let superseded: string[] = [];
  if (corr.length) {
    if (!pr.exceptions.some((x) => x.blocking)) superseded = corr.map((x) => x.id);
    else {
      used = [...raw, ...corr];
      pr = pair(used);
    }
  }
  let pairExc = [...pr.exceptions];
  if (shift && pairExc.some((x) => x.category === "NO_LOG")) {
    // Sai ca: có log trong ngày địa phương nhưng ngoài cửa sổ ca (bỏ log thuộc ca hôm trước)
    const prevA = inp.asg.get(`${empId}:${addDays(d, -1)}`);
    const prevTpl = prevA ? resolveTemplate(inp.templates, prevA.shift_template_id, addDays(d, -1)) : null;
    const prevWin = prevTpl ? materializeShift(addDays(d, -1), toTemplate(prevTpl), tz).window : null;
    const local = all.filter((e) => e.local_date === d && !(prevWin && e.t >= prevWin.start && e.t <= prevWin.end) && (e.source !== "correction" || used.includes(e)));
    const mm = detectShiftMismatch(local, shift);
    if (mm) pairExc = [mm];
  }
  const leaveSpans: LeaveSpan[] = [];
  const leaveIds: string[] = [];
  for (const l of inp.leaves.get(empId) ?? []) {
    if (l.end <= (shift ? shift.window.start : dayStart) || l.start >= (shift ? shift.window.end : dayEnd)) continue;
    leaveSpans.push({ start: l.start, end: l.end, paid: l.paid, leave_type: l.code, request_id: l.id });
    leaveIds.push(l.id);
  }
  const otSpans: OtSpan[] = ots.map((o) => ({ start: o.start, end: o.end, approved: o.approved, request_id: o.id }));
  const dt = computeDay({ shift: trip ? null : shift, business_date: d, timezone: tz, intervals: pr.intervals, pair_exceptions: trip ? [] : pairExc, leave: leaveSpans, overtime: otSpans, grace_min: tpl?.grace_min ?? 0 });
  if (trip && shift) {
    dt.scheduled_minutes = shift.expected_minutes;
    dt.regular_minutes = shift.expected_minutes;
    dt.unresolved_minutes = 0;
  }
  const approvedCap = ots.filter((o) => o.approved).reduce((s, o) => s + (o.approved_minutes ?? 0), 0);
  const otPayable = Math.min(dt.ot_payable_minutes, approvedCap);
  const workedScheduled = shift && !trip ? intersect(normalize(pr.intervals), shift.paid_schedule) : [];
  const regNight = workedScheduled.length ? minutesOf(intersect(workedScheduled, nightSpans(workedScheduled[0].start, workedScheduled[workedScheduled.length - 1].end, tz, NIGHT))) : 0;
  const otNight = Math.max(0, dt.night_minutes - regNight);
  const holidayMin = paidHoliday ? stdOf(emp, d) : 0;
  const exceptions = dt.exceptions.filter((x) => x.blocking);
  const leaveCode = leaveIds.length ? (inp.leaves.get(empId) ?? []).find((l) => l.id === leaveIds[0])!.code : null;
  const out: DayResult = {
    employment_id: empId,
    business_date: d,
    shift_template_id: tpl?.id ?? null,
    shift,
    template: tpl,
    day_type: hol ? "holiday" : isWeekday(d) ? "weekday" : "weekend",
    status_code: "",
    scheduled_minutes: dt.scheduled_minutes,
    regular_minutes: dt.regular_minutes,
    paid_leave_minutes: dt.paid_leave_minutes,
    unpaid_leave_minutes: dt.unpaid_leave_minutes,
    holiday_minutes: holidayMin,
    night_minutes: dt.night_minutes,
    ot_night_minutes: otNight,
    regular_night_minutes: regNight,
    ot_actual_minutes: dt.ot_actual_minutes,
    ot_payable_minutes: otPayable,
    unresolved_minutes: dt.unresolved_minutes,
    late_minutes: dt.late_minutes,
    early_out_minutes: dt.early_out_minutes,
    outside_schedule_minutes: dt.outside_schedule_minutes,
    trip_kind: trip ? trip.kind : null,
    leave_code: leaveCode,
    paid_holiday: paidHoliday,
    segments: dt.segments,
    exceptions,
    intervals: pr.intervals,
    used_event_ids: used.map((e) => e.id),
    superseded_correction_ids: superseded,
    leave_ids: leaveIds,
    ot_ids: ots.map((o) => o.id),
    trip_id: trip?.id ?? null
  };
  out.status_code = deriveStatus(out, exceptions.length);
  return out;
}

/** Mã trạng thái ô công: CT/TX công tác, P/X-P/KL/Ô/R nghỉ, ? còn ngoại lệ mở, L lễ, OT ngày nghỉ, X đủ công, X- thiếu. */
export function deriveStatus(r: Pick<DayResult, "trip_kind" | "leave_code" | "paid_leave_minutes" | "unpaid_leave_minutes" | "scheduled_minutes" | "regular_minutes" | "paid_holiday" | "shift">, openCount: number): string {
  if (r.trip_kind) return r.trip_kind === "remote" ? "TX" : "CT";
  const lv = r.paid_leave_minutes + r.unpaid_leave_minutes;
  if (r.leave_code && lv > 0) {
    const full = lv >= r.scheduled_minutes;
    if (r.leave_code === "AL") return full ? "P" : "X/P";
    if (r.leave_code === "UL") return "KL";
    if (r.leave_code === "SICK") return "Ô";
    return full ? "R" : "X/R";
  }
  if (openCount) return "?";
  if (r.paid_holiday) return "L";
  if (!r.shift) return "OT";
  return r.regular_minutes >= r.scheduled_minutes ? "X" : "X-";
}

// ---------------------------------------------------------------- so sánh và ghi

export interface TimesheetRow {
  id: string;
  time_period_id: string;
  timesheet_version: number;
  employment_id: string;
  business_date: string;
  shift_template_id: string | null;
  day_type: string;
  status_code: string;
  scheduled_minutes: number;
  regular_minutes: number;
  paid_leave_minutes: number;
  unpaid_leave_minutes: number;
  holiday_minutes: number;
  night_minutes: number;
  ot_night_minutes: number | null;
  ot_actual_minutes: number;
  ot_payable_minutes: number;
  unresolved_minutes: number;
  late_minutes: number;
  early_out_minutes: number;
  trip_kind: string | null;
  segments: unknown;
  exception_count: number;
  calc_reason: string | null;
  calculated_at: string;
}

export function normTimesheet(r: Record<string, any>): TimesheetRow {
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    id: r.id, time_period_id: r.time_period_id, timesheet_version: n("timesheet_version"), employment_id: r.employment_id, business_date: ymd(r.business_date), shift_template_id: r.shift_template_id ?? null,
    day_type: r.day_type, status_code: r.status_code, scheduled_minutes: n("scheduled_minutes"), regular_minutes: n("regular_minutes"), paid_leave_minutes: n("paid_leave_minutes"), unpaid_leave_minutes: n("unpaid_leave_minutes"),
    holiday_minutes: n("holiday_minutes"), night_minutes: n("night_minutes"), ot_night_minutes: r.ot_night_minutes === null || r.ot_night_minutes === undefined ? null : Number(r.ot_night_minutes), ot_actual_minutes: n("ot_actual_minutes"), ot_payable_minutes: n("ot_payable_minutes"),
    unresolved_minutes: n("unresolved_minutes"), late_minutes: n("late_minutes"), early_out_minutes: n("early_out_minutes"), trip_kind: r.trip_kind ?? null, segments: j(r.segments ?? "[]"), exception_count: n("exception_count"),
    calc_reason: r.calc_reason ?? null, calculated_at: r.calculated_at ? isoOf(r.calculated_at) : ""
  };
}

const CMP_KEYS = ["shift_template_id", "day_type", "status_code", "scheduled_minutes", "regular_minutes", "paid_leave_minutes", "unpaid_leave_minutes", "holiday_minutes", "night_minutes", "ot_actual_minutes", "ot_payable_minutes", "unresolved_minutes", "late_minutes", "early_out_minutes", "trip_kind", "exception_count"] as const;

/** Dòng "trống" khi ngày không còn lịch (ví dụ đổi lịch): giữ dấu vết thay vì xoá. */
function emptyResultRow(empId: string, d: string): Omit<TimesheetRow, "id" | "time_period_id" | "timesheet_version" | "calc_reason" | "calculated_at"> {
  return { employment_id: empId, business_date: d, shift_template_id: null, day_type: isWeekday(d) ? "weekday" : "weekend", status_code: "N", scheduled_minutes: 0, regular_minutes: 0, paid_leave_minutes: 0, unpaid_leave_minutes: 0, holiday_minutes: 0, night_minutes: 0, ot_night_minutes: 0, ot_actual_minutes: 0, ot_payable_minutes: 0, unresolved_minutes: 0, late_minutes: 0, early_out_minutes: 0, trip_kind: null, segments: [], exception_count: 0 };
}

function resultToRow(r: DayResult, exceptionCount: number) {
  return { employment_id: r.employment_id, business_date: r.business_date, shift_template_id: r.shift_template_id, day_type: r.day_type, status_code: deriveStatus(r, exceptionCount), scheduled_minutes: r.scheduled_minutes, regular_minutes: r.regular_minutes, paid_leave_minutes: r.paid_leave_minutes, unpaid_leave_minutes: r.unpaid_leave_minutes, holiday_minutes: r.holiday_minutes, night_minutes: r.night_minutes, ot_night_minutes: r.ot_night_minutes, ot_actual_minutes: r.ot_actual_minutes, ot_payable_minutes: r.ot_payable_minutes, unresolved_minutes: r.unresolved_minutes, late_minutes: r.late_minutes, early_out_minutes: r.early_out_minutes, trip_kind: r.trip_kind, segments: r.segments, exception_count: exceptionCount };
}

export function rowDiffers(a: Record<string, any> | null | undefined, b: Record<string, any>): boolean {
  if (!a) return true;
  for (const k of CMP_KEYS) if ((a[k] ?? null) !== (b[k] ?? null)) return true;
  if ((a.ot_night_minutes ?? 0) !== (b.ot_night_minutes ?? 0)) return true;
  return false;
}

export interface ExceptionRow { id: string; employment_id: string; business_date: string; category: string; status: string; blocking: boolean; version: number; impact_minutes: number }

export interface PersistOptions {
  reason: string;
  /** Sửa công đang được áp dụng: ngoại lệ liên quan đóng với lý do "đã duyệt sửa công". */
  correction?: { id: string; exception_id: string | null } | null;
  /** Luôn tạo phiên bản mới (tính lại cả kỳ) dù không có thay đổi. */
  bumpAlways?: boolean;
}

export interface PersistResult { version: number; bumped: boolean; changed: { employment_id: string; business_date: string }[]; unchanged: number; exceptions_opened: number; exceptions_closed: number; invalidated_corrections: string[] }

/**
 * Ghi kết quả tính cho một kỳ CHƯA khoá: chỉ ngày thay đổi có dòng mới (phiên bản thưa), quản lý ngoại lệ
 * (mở mới nếu chưa có cùng loại; tự đóng khi dữ liệu mới hết lỗi, kèm vô hiệu đề nghị sửa công đang chờ).
 */
export async function persistDays(q: Queryable, env: CalcEnv, period: PeriodRow, keys: { employment_id: string; business_date: string }[], results: Map<string, DayResult | null>, opts: PersistOptions): Promise<PersistResult> {
  if (period.status === "locked") throw new Error("persistDays: kỳ đã khoá");
  const empIds = [...new Set(keys.map((k) => k.employment_id))];
  const dates = keys.map((k) => k.business_date).sort();
  const minD = dates[0];
  const maxD = dates[dates.length - 1];
  const curRows = empIds.length ? (await q.query("SELECT * FROM timesheet_days_current WHERE time_period_id = $1 AND employment_id = ANY($2) AND business_date >= $3 AND business_date <= $4", [period.id, empIds, minD, maxD])).rows.map(normTimesheet) : [];
  const cur = new Map(curRows.map((r) => [`${r.employment_id}:${r.business_date}`, r]));
  const excRows = empIds.length ? (await q.query<ExceptionRow>("SELECT id, employment_id, business_date, category, status, blocking, version, impact_minutes FROM time_exceptions WHERE legal_entity_id = $1 AND employment_id = ANY($2) AND business_date >= $3 AND business_date <= $4", [env.legal_entity_id, empIds, minD, maxD])).rows : [];
  const excBy = new Map<string, ExceptionRow[]>();
  for (const x of excRows) {
    const k = `${x.employment_id}:${ymd(x.business_date)}`;
    (excBy.get(k) ?? excBy.set(k, []).get(k)!).push(x);
  }
  const newRows: Record<string, any>[] = [];
  let opened = 0;
  let closed = 0;
  const invalidated: string[] = [];
  const codeOf = new Map<string, string>();
  if (empIds.length) for (const r of (await q.query("SELECT id, employee_code FROM employments WHERE id = ANY($1)", [empIds])).rows) codeOf.set(r.id, r.employee_code);

  for (const k of keys) {
    const key = `${k.employment_id}:${k.business_date}`;
    const res = results.get(key) ?? null;
    const existing = excBy.get(key) ?? [];
    // ---- ngoại lệ ----
    let openCount = 0;
    if (res) {
      for (const c of res.exceptions) {
        const same = existing.find((x) => x.category === c.category);
        if (!same) {
          const id = `tex_${(codeOf.get(k.employment_id) ?? "x").toLowerCase()}_${k.business_date.replace(/-/g, "")}_${newId().slice(-6)}`;
          await q.query(
            `INSERT INTO time_exceptions (id, tenant_id, legal_entity_id, employment_id, business_date, category, blocking, status, impact_minutes, event_ids, detail, owner_role, created_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,true,'open',$7,$8,$9,'manager',$10,1)`,
            [id, env.tenant_id, env.legal_entity_id, k.employment_id, k.business_date, c.category, c.impact_minutes, c.event_ids, c.detail, env.now]
          );
          existing.push({ id, employment_id: k.employment_id, business_date: k.business_date, category: c.category, status: "open", blocking: true, version: 1, impact_minutes: c.impact_minutes });
          opened++;
          openCount++;
        } else if (["open", "explained"].includes(same.status)) openCount++;
      }
    }
    const stillOpen = existing.filter((x) => ["open", "explained"].includes(x.status) && x.blocking);
    for (const x of stillOpen) {
      if (res && res.exceptions.some((c) => c.category === x.category)) continue;
      const viaCorrection = opts.correction && (opts.correction.exception_id === x.id || !opts.correction.exception_id);
      const resolution = viaCorrection ? `Đã duyệt sửa công ${opts.correction!.id}; log gốc giữ nguyên` : `Tự đóng sau khi tính lại (${opts.reason}): dữ liệu mới không còn lỗi`;
      await q.query("UPDATE time_exceptions SET status = 'resolved', resolution = $2, resolution_kind = $3, resolved_at = $4, resolved_by = $5, version = version + 1 WHERE id = $1", [x.id, resolution, viaCorrection ? "correction" : "auto_recalc", env.now, env.actor_id]);
      x.status = "resolved";
      closed++;
      if (!viaCorrection) {
        // Đề nghị sửa công đang chờ cho ngoại lệ đã tự đóng: approval mất hiệu lực (dữ liệu gốc đã đủ)
        const pend = (await q.query<{ id: string }>("SELECT id FROM time_corrections WHERE exception_id = $1 AND status IN ('proposed','reviewed')", [x.id])).rows;
        for (const p of pend) {
          const r = await q.query<{ id: string }>("UPDATE approval_requests SET state = 'invalidated', summary = COALESCE(summary,'') || $3, updated_at = $2, version = version + 1 WHERE subject_type = 'time_correction' AND subject_id = $1 AND state = 'pending' RETURNING id", [p.id, env.now, " [Mất hiệu lực: log gốc đã về đủ, ngoại lệ tự đóng]"]);
          if (r.rows.length) await writeOutbox(q, { tenant_id: env.tenant_id, legal_entity_id: env.legal_entity_id, aggregate_type: "time_correction", aggregate_id: p.id, type: "ApprovalInvalidated", payload: { approval_ids: r.rows.map((y) => y.id), reason: "SOURCE_EVENT_ARRIVED" }, correlation_id: env.trace_id, actor_ref: env.actor_id, at: env.now });
          invalidated.push(p.id);
        }
      }
    }
    const effectiveOpen = existing.filter((x) => ["open", "explained"].includes(x.status) && x.blocking).length;
    openCount = effectiveOpen;
    // ---- dòng bảng công ----
    const c = cur.get(key);
    const next = res ? resultToRow(res, openCount) : c ? emptyResultRow(k.employment_id, k.business_date) : null;
    if (!next) continue;
    if (!rowDiffers(c, next)) continue;
    newRows.push(next);
  }

  let version = period.timesheet_version;
  let bumped = false;
  if (newRows.length || opts.bumpAlways) {
    const u = await q.query<{ timesheet_version: number }>("UPDATE time_periods SET timesheet_version = timesheet_version + 1, version = version + 1 WHERE id = $1 AND status <> 'locked' RETURNING timesheet_version", [period.id]);
    if (!u.rows.length) throw new Error("Kỳ đã khoá trong lúc tính lại");
    version = Number(u.rows[0].timesheet_version);
    bumped = true;
    for (const r of newRows) {
      await q.query(
        `INSERT INTO timesheet_days (id, tenant_id, time_period_id, timesheet_version, employment_id, business_date, shift_template_id, day_type, status_code, scheduled_minutes, regular_minutes, paid_leave_minutes, unpaid_leave_minutes, holiday_minutes, night_minutes, ot_night_minutes, ot_actual_minutes, ot_payable_minutes, unresolved_minutes, late_minutes, early_out_minutes, trip_kind, segments, exception_count, calc_reason, calculated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
        [newId("tsd"), env.tenant_id, period.id, version, r.employment_id, r.business_date, r.shift_template_id, r.day_type, r.status_code, r.scheduled_minutes, r.regular_minutes, r.paid_leave_minutes, r.unpaid_leave_minutes, r.holiday_minutes, r.night_minutes, r.ot_night_minutes, r.ot_actual_minutes, r.ot_payable_minutes, r.unresolved_minutes, r.late_minutes, r.early_out_minutes, r.trip_kind, JSON.stringify(r.segments ?? []), r.exception_count, opts.reason.slice(0, 200), env.now]
      );
    }
    await writeOutbox(q, { tenant_id: env.tenant_id, legal_entity_id: env.legal_entity_id, aggregate_type: "time_period", aggregate_id: period.id, aggregate_version: version, type: "TimesheetRecalculated", payload: { time_period_id: period.id, timesheet_version: version, changed_days: newRows.length, employment_ids: [...new Set(newRows.map((r) => r.employment_id))].slice(0, 500) }, correlation_id: env.trace_id, actor_ref: env.actor_id, at: env.now });
  }
  return { version, bumped, changed: newRows.map((r) => ({ employment_id: r.employment_id, business_date: r.business_date })), unchanged: keys.length - newRows.length, exceptions_opened: opened, exceptions_closed: closed, invalidated_corrections: invalidated };
}

// ---------------------------------------------------------------- điều chỉnh hồi tố (kỳ đã khoá)

const DELTA_KEYS = ["regular_minutes", "paid_leave_minutes", "unpaid_leave_minutes", "holiday_minutes", "night_minutes", "ot_payable_minutes", "unresolved_minutes"] as const;

export function computeDelta(before: Record<string, any> | null, after: Record<string, any> | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of DELTA_KEYS) {
    const dv = Number(after?.[k] ?? 0) - Number(before?.[k] ?? 0);
    if (dv) out[k] = dv;
  }
  return out;
}

/** Kỳ xử lý điều chỉnh: kỳ chứa hôm nay nếu chưa khoá, ngược lại tháng kế tiếp. */
export async function targetPeriodFor(q: Queryable, env: CalcEnv): Promise<string> {
  const p = await periodFor(q, env.legal_entity_id, env.today);
  if (p && p.status !== "locked") return p.period;
  const m = env.today.slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}

export async function insertApprovalRow(q: Queryable, env: CalcEnv, a: { kind: string; subject_type: string; subject_id: string; subject_hash: string; title: string; summary?: string | null; requested_by: string; requested_for_employment_id?: string | null; assignee_role?: string | null; assignee_id?: string | null; due_at?: string | null }): Promise<string> {
  const id = newId("apr");
  await q.query(
    `INSERT INTO approval_requests (id, tenant_id, legal_entity_id, kind, subject_type, subject_id, subject_version, subject_hash, title, summary, scope, requested_by, requested_for_employment_id, assignee_role, assignee_id, stage, state, due_at, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,$13,$14,'approve','pending',$15,$16,$16,1)`,
    [id, env.tenant_id, env.legal_entity_id, a.kind, a.subject_type, a.subject_id, a.subject_hash, a.title, a.summary ?? null, JSON.stringify({ legal_entity_id: env.legal_entity_id }), a.requested_by, a.requested_for_employment_id ?? null, a.assignee_role ?? null, a.assignee_id ?? null, a.due_at ?? null, env.now]
  );
  return id;
}

export function adjustmentHash(id: string, delta: Record<string, unknown>, target: string): string {
  return proposalHash({ id, delta, target_period: target });
}

/**
 * Phát sinh sau khoá: so ngày tính lại với dòng bảng công lúc khoá → time_adjustments đề xuất + approval.
 * Không sửa snapshot hay dòng của kỳ đã khoá. Cùng nguồn (source_ref) không tạo hai lần.
 */
export async function proposeLateAdjustment(q: Queryable, env: CalcEnv, period: PeriodRow, empId: string, d: string, res: DayResult | null, sourceRef: string, reasonCode: string, reasonText: string): Promise<{ id: string; delta: Record<string, number> } | null> {
  const dup = (await q.query<{ id: string }>("SELECT id FROM time_adjustments WHERE source_ref = $1 AND employment_id = $2 AND business_date = $3 AND status <> 'rejected'", [sourceRef, empId, d])).rows[0];
  if (dup) return null;
  const cur = (await q.query("SELECT * FROM timesheet_days_current WHERE time_period_id = $1 AND employment_id = $2 AND business_date = $3", [period.id, empId, d])).rows[0];
  const before = cur ? normTimesheet(cur) : null;
  const after = res ? resultToRow(res, res.exceptions.length) : null;
  const delta = computeDelta(before, after);
  if (!Object.keys(delta).length) return null;
  const target = await targetPeriodFor(q, env);
  const id = newId("tadj");
  const deltaDoc = { ...delta, reason_code: reasonCode, source_ref: sourceRef };
  await q.query(
    `INSERT INTO time_adjustments (id, tenant_id, source_period_id, target_period, employment_id, business_date, delta, reason, source_ref, status, created_by, created_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'proposed',$10,$11,1)`,
    [id, env.tenant_id, period.id, target, empId, d, JSON.stringify(deltaDoc), reasonText, sourceRef, env.actor_id, env.now]
  );
  const code = (await q.query<{ employee_code: string }>("SELECT employee_code FROM employments WHERE id = $1", [empId])).rows[0]?.employee_code ?? empId;
  await insertApprovalRow(q, env, { kind: "time_adjustment", subject_type: "time_adjustment", subject_id: id, subject_hash: adjustmentHash(id, deltaDoc, target), title: `Điều chỉnh hồi tố ${code} ngày ${d.split("-").reverse().join("/")} (vào kỳ ${target})`, summary: reasonText, requested_by: env.actor_id, requested_for_employment_id: empId, assignee_role: "hr_ops" });
  await writeOutbox(q, { tenant_id: env.tenant_id, legal_entity_id: env.legal_entity_id, aggregate_type: "time_adjustment", aggregate_id: id, type: "TimeAdjustmentProposed", payload: { time_adjustment_id: id, source_period_id: period.id, target_period: target, employment_id: empId, business_date: d }, correlation_id: env.trace_id, actor_ref: env.actor_id, at: env.now });
  await writeAudit(q, { tenant_id: env.tenant_id, legal_entity_id: env.legal_entity_id, actor_id: env.actor_id, actor_name: env.actor_name ?? null, actor_type: env.actor_id === "system" ? "system" : "user", action: "time_adjustment.proposed", object_type: "time_adjustment", object_id: id, summary: `Đề xuất điều chỉnh hồi tố ${code} ngày ${d} vào kỳ ${target}`, reason: reasonText, after: deltaDoc, trace_id: env.trace_id, at: env.now });
  return { id, delta };
}

// ---------------------------------------------------------------- điều phối

/**
 * Tính lại một tập (người, ngày): kỳ chưa khoá → phiên bản mới cho ngày thay đổi; kỳ đã khoá → điều chỉnh đề xuất.
 * Chỉ tính các ngày < hôm nay.
 */
export async function recalcDays(q: Queryable, env: CalcEnv, keys: { employment_id: string; business_date: string }[], opts: PersistOptions & { sourceRef?: string; lateReasonCode?: string }): Promise<{ periods: { period_id: string; locked: boolean; result?: PersistResult; adjustments?: string[] }[] }> {
  const valid = keys.filter((k) => k.business_date < env.today);
  const byPeriod = new Map<string, { period: PeriodRow; keys: typeof valid }>();
  for (const k of valid) {
    const p = await periodFor(q, env.legal_entity_id, k.business_date);
    if (!p) continue;
    (byPeriod.get(p.id) ?? byPeriod.set(p.id, { period: p, keys: [] }).get(p.id)!).keys.push(k);
  }
  const out: { period_id: string; locked: boolean; result?: PersistResult; adjustments?: string[] }[] = [];
  for (const { period, keys: ks } of byPeriod.values()) {
    const dates = ks.map((k) => k.business_date).sort();
    const inp = await loadCalcInputs(q, env, [...new Set(ks.map((k) => k.employment_id))], dates[0], addDays(dates[dates.length - 1], 1));
    const results = new Map<string, DayResult | null>();
    for (const k of ks) results.set(`${k.employment_id}:${k.business_date}`, computeEmploymentDay(inp, k.employment_id, k.business_date, env.timezone));
    if (period.status === "locked") {
      const adj: string[] = [];
      for (const k of ks) {
        const r = await proposeLateAdjustment(q, env, period, k.employment_id, k.business_date, results.get(`${k.employment_id}:${k.business_date}`) ?? null, opts.sourceRef ?? opts.reason, opts.lateReasonCode ?? "LATE_CHANGE_AFTER_LOCK", `Phát sinh sau khi khoá kỳ ${period.period} (${opts.reason}). Kỳ gốc giữ nguyên; đề xuất điều chỉnh vào kỳ xử lý.`);
        if (r) adj.push(r.id);
      }
      out.push({ period_id: period.id, locked: true, adjustments: adj });
    } else {
      out.push({ period_id: period.id, locked: false, result: await persistDays(q, env, period, ks, results, opts) });
    }
  }
  return { periods: out };
}

/** Tính lại cả kỳ (job): mọi người trong population (có thể giới hạn danh sách), tạo phiên bản mới. */
export async function recalcPeriod(q: Queryable, env: CalcEnv, period: PeriodRow, empIds: string[] | null, reason: string): Promise<PersistResult> {
  const toExcl = addDays(period.date_to, 1);
  const end = toExcl < env.today ? toExcl : env.today;
  const inp = await loadCalcInputs(q, env, empIds, period.date_from, toExcl);
  const keys: { employment_id: string; business_date: string }[] = [];
  const results = new Map<string, DayResult | null>();
  const curKeys = new Set((await q.query("SELECT employment_id, business_date FROM timesheet_days_current WHERE time_period_id = $1" + (empIds ? " AND employment_id = ANY($2)" : ""), empIds ? [period.id, empIds] : [period.id])).rows.map((r) => `${r.employment_id}:${ymd(r.business_date)}`));
  for (const empId of inp.emps.keys()) {
    for (const d of dateList(period.date_from, end)) {
      const r = computeEmploymentDay(inp, empId, d, env.timezone);
      const k = `${empId}:${d}`;
      if (!r && !curKeys.has(k)) continue;
      keys.push({ employment_id: empId, business_date: d });
      results.set(k, r);
    }
  }
  if (!keys.length) {
    const u = await q.query<{ timesheet_version: number }>("UPDATE time_periods SET timesheet_version = timesheet_version + 1, version = version + 1 WHERE id = $1 AND status <> 'locked' RETURNING timesheet_version", [period.id]);
    return { version: Number(u.rows[0]?.timesheet_version ?? period.timesheet_version), bumped: true, changed: [], unchanged: 0, exceptions_opened: 0, exceptions_closed: 0, invalidated_corrections: [] };
  }
  return persistDays(q, env, period, keys, results, { reason, bumpAlways: true });
}

// ---------------------------------------------------------------- snapshot

export interface SnapshotRowOut {
  employment_id: string;
  standard_minutes: number;
  scheduled_minutes: number;
  regular_minutes: number;
  paid_leave_minutes: number;
  unpaid_leave_minutes: number;
  holiday_minutes: number;
  night_minutes: number;
  ot_payable: (SnapshotDay["ot"][number] & { date: string })[];
  unresolved_minutes: number;
  days: SnapshotDay[];
  row_hash: string;
}

/** Population của kỳ: hồ sơ có thời gian làm việc giao với kỳ (không tính chờ nhận việc). */
export async function periodPopulation(q: Queryable, entityId: string, period: PeriodRow): Promise<{ id: string; employee_code: string; hire_date: string; last_work_date: string | null; fte: number }[]> {
  const r = await q.query(
    `SELECT em.id, em.employee_code, em.hire_date, em.last_work_date,
            (SELECT a.fte FROM assignments a WHERE a.employment_id = em.id ORDER BY a.valid_from DESC LIMIT 1) AS fte
       FROM employments em
      WHERE em.legal_entity_id = $1 AND em.status <> 'prehire' AND em.hire_date <= $3 AND (em.last_work_date IS NULL OR em.last_work_date >= $2)
      ORDER BY em.employee_code`,
    [entityId, period.date_from, period.date_to]
  );
  return r.rows.map((x) => ({ id: x.id, employee_code: x.employee_code, hire_date: ymd(x.hire_date), last_work_date: x.last_work_date ? ymd(x.last_work_date) : null, fte: x.fte === null ? 1 : Number(x.fte) }));
}

/**
 * Dựng dòng snapshot theo đúng cấu trúc payroll đọc (fixture time.ts):
 * days = [{d, std, paid, unpaid, night, ot[]}] gồm std của MỌI ngày làm việc trong kỳ (kể cả trước ngày vào làm/sau ngày nghỉ, paid = 0),
 * ngày cuối tuần chỉ có khi có dòng công (OT). paid = công thường + nghỉ hưởng lương + lễ; unpaid = nghỉ không lương + phút chưa giải trình;
 * night = phút đêm trong giờ làm theo lịch; ot = phút OT được trả (tách phần đêm).
 */
export function buildSnapshotRow(emp: { id: string; hire_date: string; last_work_date: string | null; fte: number }, period: PeriodRow, rows: TimesheetRow[]): SnapshotRowOut {
  const byDate = new Map(rows.map((r) => [r.business_date, r]));
  const days: SnapshotDay[] = [];
  for (const d of dateList(period.date_from, addDays(period.date_to, 1))) {
    const r = byDate.get(d);
    const weekday = isWeekday(d);
    const std = weekday ? Math.round(480 * emp.fte) : 0;
    if (!r) {
      if (weekday) days.push({ d, std, paid: 0, unpaid: 0, night: 0, ot: [] });
      continue;
    }
    const otNight = r.ot_night_minutes ?? 0;
    const ot: SnapshotDay["ot"] = [];
    const dayType = (r.day_type as SnapshotDay["ot"][number]["day_type"]) ?? (weekday ? "weekday" : "weekend");
    if (r.ot_payable_minutes > 0) {
      const nightPart = Math.min(otNight, r.ot_payable_minutes);
      if (r.ot_payable_minutes - nightPart > 0) ot.push({ minutes: r.ot_payable_minutes - nightPart, day_type: dayType, night: false });
      if (nightPart > 0) ot.push({ minutes: nightPart, day_type: dayType, night: true });
    }
    days.push({ d, std, paid: r.regular_minutes + r.paid_leave_minutes + r.holiday_minutes, unpaid: r.unpaid_leave_minutes + r.unresolved_minutes, night: Math.max(0, r.night_minutes - otNight), ot });
  }
  const sum = (k: keyof TimesheetRow) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const model = { employment_id: emp.id, days };
  return {
    employment_id: emp.id,
    standard_minutes: days.reduce((s, d) => s + d.std, 0),
    scheduled_minutes: sum("scheduled_minutes"),
    regular_minutes: sum("regular_minutes"),
    paid_leave_minutes: sum("paid_leave_minutes"),
    unpaid_leave_minutes: sum("unpaid_leave_minutes"),
    holiday_minutes: sum("holiday_minutes"),
    night_minutes: sum("night_minutes"),
    ot_payable: days.flatMap((d) => d.ot.map((o) => ({ ...o, date: d.d }))),
    unresolved_minutes: sum("unresolved_minutes"),
    days,
    row_hash: `row:${hashPayload(model).slice(0, 24)}`
  };
}

export function lockHashOf(rows: { row_hash: string }[]): string {
  return `lock:${hashPayload(rows.map((r) => r.row_hash)).slice(0, 32)}`;
}
