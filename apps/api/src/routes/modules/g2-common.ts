/**
 * Tiện ích dùng chung của nhóm G2: đọc ca đã công bố, xác định ngày nghiệp vụ của log, tính vùng địa lý ở server,
 * ghi log gốc append-only có dedupe theo source_key, nhãn loại phê duyệt, che dữ liệu liên hệ.
 */
import type { Queryable, Row } from "@taki/db";
import type { Permission } from "@taki/contracts";
import { DomainError } from "@taki/contracts";
import { addDays, localParts, materializeShift, newId, type MaterializedShift, type ShiftTemplate } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { dateStr, iso } from "../../http";

export type Read = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
export const readOf = (q: Queryable): Read => async (sql, params) => (await q.query(sql, params)).rows as any[];
export const ctxRead = (ctx: Ctx): Read => (sql, params) => ctx.q(sql, params) as any;

export const TZ_DEFAULT = "Asia/Ho_Chi_Minh";

// ---------- ca đã công bố ----------

export interface PublishedShift {
  assignment_id: string;
  employment_id: string;
  business_date: string;
  roster_version_id: string;
  version_no: number;
  location_id: string | null;
  shift_template_id: string;
  code: string;
  name: string;
  color: string | null;
  expected_minutes: number;
  template: ShiftTemplate;
}

/** Ca theo lịch đã công bố (bản published có version_no cao nhất chứa ngày; bản nháp không có hiệu lực, T038). Khoá: `${employment}|${date}`. */
export async function publishedShifts(read: Read, entityId: string, employmentIds: string[] | null, from: string, toIncl: string): Promise<Map<string, PublishedShift>> {
  const params: unknown[] = [entityId, from, toIncl];
  let extra = "";
  if (employmentIds) {
    params.push(employmentIds);
    extra = ` AND sa.employment_id = ANY($${params.length})`;
  }
  const rows = await read<any>(
    `SELECT sa.id, sa.employment_id, sa.business_date::text AS business_date, sa.shift_template_id, sa.location_id, rv.id AS roster_version_id, rv.version_no,
            st.code, st.name, st.color, st.blocks, st.breaks, st.window_before_min, st.window_after_min, st.max_interval_min, st.grace_min, st.expected_minutes
       FROM shift_assignments sa
       JOIN roster_versions rv ON rv.id = sa.roster_version_id AND rv.status = 'published' AND rv.legal_entity_id = $1
       JOIN shift_templates st ON st.id = sa.shift_template_id
      WHERE sa.business_date >= $2 AND sa.business_date <= $3 AND sa.status <> 'cancelled'${extra}
      ORDER BY rv.version_no`,
    params
  );
  const out = new Map<string, PublishedShift>();
  for (const r of rows) {
    out.set(`${r.employment_id}|${r.business_date}`, {
      assignment_id: r.id,
      employment_id: r.employment_id,
      business_date: r.business_date,
      roster_version_id: r.roster_version_id,
      version_no: Number(r.version_no),
      location_id: r.location_id,
      shift_template_id: r.shift_template_id,
      code: r.code,
      name: r.name,
      color: r.color,
      expected_minutes: Number(r.expected_minutes),
      template: { code: r.code, blocks: r.blocks, breaks: r.breaks ?? [], window_before_min: Number(r.window_before_min), window_after_min: Number(r.window_after_min), max_interval_min: Number(r.max_interval_min), grace_min: Number(r.grace_min ?? 5) }
    });
  }
  return out;
}

export function materialize(s: PublishedShift, tz = TZ_DEFAULT): MaterializedShift {
  return materializeShift(s.business_date, s.template, tz);
}

export function hhmm(ms: number, tz = TZ_DEFAULT): string {
  const p = localParts(ms, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function shiftBrief(s: PublishedShift | undefined | null, tz = TZ_DEFAULT) {
  if (!s) return null;
  const m = materialize(s, tz);
  return { code: s.code, name: s.name, color: s.color, start: new Date(m.blocks[0].start).toISOString(), end: new Date(m.blocks[m.blocks.length - 1].end).toISOString(), start_local: hhmm(m.blocks[0].start, tz), end_local: hhmm(m.blocks[m.blocks.length - 1].end, tz), expected_minutes: m.expected_minutes, roster_version_id: s.roster_version_id, location_id: s.location_id };
}

/** Ngày nghiệp vụ của một log: ca qua đêm thuộc ngày bắt đầu ca (business_date = ngày bắt đầu). */
export async function businessDateFor(read: Read, entityId: string, employmentId: string | null, occurredAt: string, tz = TZ_DEFAULT): Promise<string> {
  const local = localParts(occurredAt, tz).date;
  if (!employmentId) return local;
  const prev = addDays(local, -1);
  const shifts = await publishedShifts(read, entityId, [employmentId], prev, local);
  const ms = Date.parse(occurredAt);
  for (const d of [local, prev]) {
    const s = shifts.get(`${employmentId}|${d}`);
    if (!s) continue;
    const m = materialize(s, tz);
    if (ms >= m.window.start && ms < m.window.end) return d;
  }
  return local;
}

// ---------- vùng địa lý (server tự tính, T036) ----------

export const CLOCK_POLICY = {
  version: "clock-policy@1",
  accuracy_threshold_m: 50,
  max_offline_hours: 72,
  max_future_minutes: 5
} as const;

export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export type GeofenceResult = "inside" | "outside" | "uncertain" | "not_collected";

/**
 * Kết luận vùng từ toạ độ + sai số + bán kính. Không có vị trí → not_collected; sai số vượt ngưỡng hoặc nằm ở biên → uncertain.
 * "outside"/"uncertain" chỉ là cần xác minh, không phải kết luận gian lận (T010).
 */
export function evaluateGeofence(site: { lat: number | null; lng: number | null; radius_m: number | null }, loc: { latitude: number; longitude: number; accuracy_m: number } | null, thresholdM: number = CLOCK_POLICY.accuracy_threshold_m): { result: GeofenceResult; distance_m: number | null; reasons: string[] } {
  if (!loc) return { result: "not_collected", distance_m: null, reasons: ["Không có vị trí (từ chối quyền vị trí hoặc thiết bị không cung cấp)"] };
  if (site.lat === null || site.lng === null || !site.radius_m) return { result: "uncertain", distance_m: null, reasons: ["Địa điểm chưa cấu hình vùng chấm công"] };
  const d = Math.round(haversineM(site.lat, site.lng, loc.latitude, loc.longitude) * 10) / 10;
  const acc = loc.accuracy_m;
  if (acc > thresholdM) return { result: "uncertain", distance_m: d, reasons: [`Sai số GPS ${Math.round(acc)} m vượt ngưỡng ${thresholdM} m`] };
  if (d + acc <= site.radius_m) return { result: "inside", distance_m: d, reasons: [] };
  if (d - acc > site.radius_m) return { result: "outside", distance_m: d, reasons: [`Vị trí ước tính cách điểm làm việc ${Math.round(d)} m, ngoài bán kính ${site.radius_m} m`] };
  return { result: "uncertain", distance_m: d, reasons: [`Vị trí ở sát biên vùng ${site.radius_m} m (sai số ${Math.round(acc)} m)`] };
}

// ---------- ghi log gốc ----------

export interface NewAttendanceEvent {
  source: "device" | "mobile" | "qr" | "csv";
  source_key: string;
  connector_id: string | null;
  device_id: string | null;
  device_event_id: string | null;
  client_event_id: string | null;
  employment_id: string | null;
  device_user_code: string | null;
  occurred_at: string;
  direction: "in" | "out" | "unknown";
  timezone: string;
  accuracy_m: number | null;
  lat: number | null;
  lng: number | null;
  location_id: string | null;
  geofence_result: GeofenceResult;
  source_hash: string;
  status: "accepted" | "pending" | "rejected";
  reject_reason: string | null;
  batch_id: string | null;
}

export interface StoredEvent {
  id: string;
  created: boolean;
  employment_id: string | null;
  occurred_at: string;
  direction: string;
  status: string;
  source_hash: string;
}

/** Ghi log gốc; trùng source_key (gửi lại, phát lại có overlap) → trả event đã có, không ghi thêm (T025, T035). */
export async function insertAttendanceEvent(q: Queryable, tenantId: string, entityId: string, ev: NewAttendanceEvent, receivedAt: string): Promise<StoredEvent> {
  const id = newId("ae");
  const ins = await q.query<{ id: string }>(
    `INSERT INTO attendance_events (id, tenant_id, legal_entity_id, source, source_key, connector_id, device_id, device_event_id, client_event_id, employment_id, device_user_code,
       occurred_at, received_at, direction, timezone, accuracy_m, lat, lng, location_id, geofence_result, source_hash, status, reject_reason, batch_id, correction_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,NULL)
     ON CONFLICT (tenant_id, source_key) DO NOTHING RETURNING id`,
    [id, tenantId, entityId, ev.source === "qr" ? "qr" : ev.source, ev.source_key, ev.connector_id, ev.device_id, ev.device_event_id, ev.client_event_id, ev.employment_id, ev.device_user_code, ev.occurred_at, receivedAt, ev.direction, ev.timezone, ev.accuracy_m, ev.lat, ev.lng, ev.location_id, ev.geofence_result, ev.source_hash, ev.status, ev.reject_reason, ev.batch_id]
  );
  if (ins.rows.length) return { id, created: true, employment_id: ev.employment_id, occurred_at: ev.occurred_at, direction: ev.direction, status: ev.status, source_hash: ev.source_hash };
  const ex = (await q.query<any>("SELECT id, employment_id, occurred_at, direction, status, source_hash FROM attendance_events WHERE source_key = $1", [ev.source_key])).rows[0];
  if (!ex) throw new DomainError("CONFLICT", "Không ghi được log (khoá nguồn xung đột)");
  return { id: ex.id, created: false, employment_id: ex.employment_id, occurred_at: iso(ex.occurred_at)!, direction: ex.direction, status: ex.status, source_hash: ex.source_hash };
}

/** Sự kiện domain cho G3 tính lại công: chỉ mang id + ngày nghiệp vụ, không mang toạ độ hay dữ liệu nhạy cảm. */
export async function emitAttendanceAccepted(q: Queryable, e: { tenant_id: string; legal_entity_id: string; employment_id: string; business_date: string; event_id: string; correlation_id: string; actor_ref: string | null; at: string }) {
  await writeOutbox(q, { tenant_id: e.tenant_id, legal_entity_id: e.legal_entity_id, aggregate_type: "attendance_event", aggregate_id: e.event_id, type: "AttendanceEventAccepted", payload: { employment_id: e.employment_id, business_date: e.business_date, event_id: e.event_id }, correlation_id: e.correlation_id, actor_ref: e.actor_ref, at: e.at });
}

/** Ánh xạ mã chấm công trên thiết bị → employment theo hiệu lực ngày. */
export async function mapDeviceUsers(read: Read, deviceId: string, codes: string[], date: string): Promise<Map<string, string>> {
  if (!codes.length) return new Map();
  const rows = await read<{ device_user_code: string; employment_id: string }>(
    "SELECT device_user_code, employment_id FROM device_identity_maps WHERE device_id = $1 AND device_user_code = ANY($2) AND valid_from <= $3 AND (valid_to IS NULL OR valid_to >= $3)",
    [deviceId, codes, date]
  );
  return new Map(rows.map((r) => [r.device_user_code, r.employment_id]));
}

export function sourceHash(v: unknown): string {
  return `sha256:${hashPayload(v)}`;
}

// ---------- phê duyệt: nhãn và quyền theo loại ----------

export type KindGroup = "leave" | "time" | "pay" | "kpi" | "people" | "other";

export const KIND_META: Record<string, { label: string; group: KindGroup; permission: Permission }> = {
  leave: { label: "Nghỉ phép", group: "leave", permission: "leave.approve" },
  time_correction: { label: "Sửa công", group: "time", permission: "time.review" },
  overtime: { label: "Làm thêm giờ", group: "time", permission: "overtime.approve" },
  roster_publish: { label: "Công bố lịch ca", group: "time", permission: "roster.publish" },
  time_adjustment: { label: "Điều chỉnh công hồi tố", group: "time", permission: "time.close" },
  time_period_lock: { label: "Khoá kỳ công", group: "time", permission: "time.close" },
  clock_explanation: { label: "Giải trình chấm công", group: "time", permission: "time.review" },
  compensation: { label: "Thay đổi lương", group: "pay", permission: "comp.approve" },
  payroll_check: { label: "Kiểm tra bảng lương", group: "pay", permission: "payroll.check" },
  payroll_approve: { label: "Duyệt bảng lương", group: "pay", permission: "payroll.approve" },
  rule_pack: { label: "Bộ quy tắc thuế/BH", group: "pay", permission: "rulepack.review" },
  pay_policy: { label: "Chính sách lương", group: "pay", permission: "payroll.approve" },
  payroll_adjustment: { label: "Điều chỉnh lương", group: "pay", permission: "payroll.check" },
  variable_pay: { label: "Thưởng và hoa hồng", group: "pay", permission: "variable_pay.approve" },
  payment_retry: { label: "Chi lại khoản lỗi", group: "pay", permission: "treasury.reconcile" },
  beneficiary_change: { label: "Đổi tài khoản nhận lương", group: "pay", permission: "bank.read" },
  scorecard: { label: "Thẻ điểm KPI", group: "kpi", permission: "scorecard.manage" },
  calibration: { label: "Hiệu chỉnh đánh giá", group: "kpi", permission: "calibration.decide" },
  target_change: { label: "Đổi mục tiêu KPI", group: "kpi", permission: "scorecard.manage" },
  profile_change: { label: "Sửa hồ sơ", group: "people", permission: "employee.edit" },
  org_change: { label: "Thay đổi tổ chức", group: "people", permission: "org.approve" },
  contract: { label: "Hợp đồng", group: "people", permission: "contract.manage" },
  offboarding: { label: "Nghỉ việc", group: "people", permission: "offboarding.manage" },
  onboarding_confirm: { label: "Xác nhận tiếp nhận", group: "people", permission: "onboarding.manage" },
  lesson: { label: "Bài học AI", group: "other", permission: "agent.review" },
  privacy_request: { label: "Yêu cầu dữ liệu cá nhân", group: "other", permission: "privacy.manage" },
  access_grant: { label: "Cấp quyền truy cập", group: "other", permission: "access.manage" }
};

export const GROUP_LABEL: Record<KindGroup, string> = { leave: "Nghỉ phép", time: "Sửa công", pay: "Lương", kpi: "KPI", people: "Hồ sơ", other: "Khác" };

export function kindMeta(kind: string) {
  return KIND_META[kind] ?? { label: kind, group: "other" as KindGroup, permission: "approval.decide" as Permission };
}

// ---------- che dữ liệu liên hệ ----------

export function maskValue(field: string, v: string | null | undefined): string | null {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v);
  if (field === "phone") return s.length <= 4 ? "****" : `${"*".repeat(Math.max(4, s.length - 3))}${s.slice(-3)}`;
  if (field === "personal_email") {
    const [u, d] = s.split("@");
    return d ? `${u.slice(0, 1)}***@${d}` : "***";
  }
  if (field === "address") return s.length <= 8 ? "***" : `${s.slice(0, 6)}… (đã che)`;
  return s;
}

export function maskMiddle(v: string | null | undefined, keep = 3): string | null {
  if (!v) return null;
  const s = String(v);
  if (s.length <= keep * 2) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, keep)}***${s.slice(-keep)}`;
}

export function holderMasked(name: string): string {
  const w = name.trim().split(/\s+/);
  return w.map((x, i) => (i === w.length - 1 ? x : `${x[0]}.`)).join(" ");
}

/** Tên người dùng theo id (bảng users là bảng hệ thống, chỉ lấy tên). Không gọi trong ctx.tx. */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x) && !String(x).startsWith("emp:") && x !== "system"))];
  if (!list.length) return new Map();
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  return new Map(r.rows.map((x) => [x.id, x.name]));
}

export function actorLabel(id: string | null | undefined, names: Map<string, string>): string | null {
  if (!id) return null;
  if (id === "system") return "Hệ thống";
  if (id.startsWith("emp:")) return `Nhân viên (${id.slice(4).replace("emp_", "").toUpperCase()})`;
  return names.get(id) ?? id;
}

/** Hồ sơ của chính người dùng trong pháp nhân đang chọn (T004: không nhận employment_id từ client). */
export async function selfEmployment(ctx: Ctx): Promise<{ id: string; employee_code: string; person_id: string; full_name: string; status: string; location_id: string | null; hire_date: string; legal_entity_id: string }> {
  const e = ctx.requireEntity();
  const id = ctx.scope.employment_id;
  if (!id) throw new DomainError("SCOPE_DENIED", "Tài khoản này không gắn hồ sơ nhân viên nên không dùng được cổng tự phục vụ");
  const row = (await ctx.q<any>("SELECT em.id, em.employee_code, em.person_id, p.full_name, em.status, em.location_id, em.hire_date::text AS hire_date, em.legal_entity_id FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = $1", [id]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  if (row.legal_entity_id !== e.id) throw new DomainError("NOT_FOUND", "Hồ sơ của bạn thuộc pháp nhân khác; hãy chọn đúng pháp nhân ở thanh trên cùng");
  return row;
}

/** Loại bỏ trường định danh client gửi kèm (employee_id, employment_id): server luôn dùng hồ sơ của phiên (T004). */
export function stripIdentity(body: unknown): { body: Record<string, unknown>; ignored: string[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { body: (body ?? {}) as Record<string, unknown>, ignored: [] };
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  const ignored: string[] = [];
  for (const k of ["employee_id", "employment_id", "tenant_id", "legal_entity_id"]) {
    if (k in out) {
      ignored.push(k);
      delete out[k];
    }
  }
  return { body: out, ignored };
}

export function identityWarning(ignored: string[]): string[] {
  return ignored.length ? [`Đã bỏ qua ${ignored.join(", ")} do trình duyệt gửi; hệ thống chỉ dùng hồ sơ của phiên đăng nhập`] : [];
}

export function plusDays(isoTs: string, d: number): string {
  return new Date(Date.parse(isoTs) + d * 86_400_000).toISOString();
}

export { dateStr, iso };
