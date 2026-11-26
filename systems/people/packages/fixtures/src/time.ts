/**
 * Dữ liệu công minh hoạ tháng 10-11/2026 (+ sáng 02/12) sinh bằng chính bộ ghép log của @taki/domain:
 * log gốc → ghép interval → ngoại lệ → bảng công ngày → snapshot kỳ.
 * Kịch bản tháng 11: 8 ngoại lệ chặn khoá kỳ (3 thiếu giờ ra, 2 không có log, 2 sai ca, 1 trùng chấm công),
 * 5 đề nghị sửa công chờ duyệt; tháng 10 đã khoá; 1 log của tháng 10 về muộn sau khoá → điều chỉnh đề xuất.
 */
import {
  computeDay, dateList, dayOfWeek, detectShiftMismatch, localToUtc, materializeShift, pairEvents, proposalHash,
  type ExceptionCandidate, type LeaveSpan, type OtSpan, type RawEvent, type ShiftTemplate
} from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { BETA, LE, LE_BETA, T, type Emp } from "./world";
import { TZ, int, rng, vn, type Row } from "./util";

export const TEMPLATES: Record<Emp["shift"], ShiftTemplate & { name: string; color: string; skills: string[] }> = {
  HC: { code: "HC", name: "Hành chính 08:30-17:30", blocks: [{ start: "08:30", end: "17:30" }], breaks: [{ start: "12:00", end: "13:00", paid: false }], window_before_min: 120, window_after_min: 300, max_interval_min: 960, grace_min: 5, color: "#0176D3", skills: [] },
  SANG: { code: "SANG", name: "Ca sáng 06:00-14:30", blocks: [{ start: "06:00", end: "14:30" }], breaks: [{ start: "10:00", end: "10:30", paid: false }], window_before_min: 90, window_after_min: 240, max_interval_min: 960, grace_min: 5, color: "#00B8D9", skills: ["cskh"] },
  CHIEU: { code: "CHIEU", name: "Ca chiều 13:30-22:00", blocks: [{ start: "13:30", end: "22:00" }], breaks: [{ start: "17:30", end: "18:00", paid: false }], window_before_min: 90, window_after_min: 180, max_interval_min: 960, grace_min: 5, color: "#7B61FF", skills: ["cskh"] },
  DEM: { code: "DEM", name: "Ca đêm 22:00-06:00", blocks: [{ start: "22:00", end: "06:00" }], breaks: [{ start: "02:00", end: "02:30", paid: true }], window_before_min: 120, window_after_min: 180, max_interval_min: 960, grace_min: 5, color: "#032D60", skills: ["van_hanh_he_thong"] },
  GAY: { code: "GAY", name: "Ca gãy giảng dạy 08:00-12:00 và 17:00-21:00", blocks: [{ start: "08:00", end: "12:00" }, { start: "17:00", end: "21:00" }], breaks: [], window_before_min: 60, window_after_min: 120, max_interval_min: 720, grace_min: 5, color: "#A15C00", skills: ["giang_day"] },
  HALF: { code: "HALF", name: "Bán thời gian 08:30-12:30", blocks: [{ start: "08:30", end: "12:30" }], breaks: [], window_before_min: 60, window_after_min: 180, max_interval_min: 600, grace_min: 5, color: "#18794E", skills: [] }
};

export const PERIODS = {
  oct: { id: "tp_2026_10", period: "2026-10", from: "2026-10-01", to: "2026-11-01" },
  nov: { id: "tp_2026_11", period: "2026-11", from: "2026-11-01", to: "2026-12-01" },
  dec: { id: "tp_2026_12", period: "2026-12", from: "2026-12-01", to: "2027-01-01" }
};

export interface SnapshotRowModel {
  employment_id: string;
  days: { d: string; std: number; paid: number; unpaid: number; night: number; ot: { minutes: number; day_type: "weekday" | "weekend" | "holiday"; night: boolean }[] }[];
}

export interface TimeModel {
  tables: Record<string, Row[]>;
  snapshots: { oct: { id: string; rows: Map<string, SnapshotRowModel> }; nov: { id: string; rows: Map<string, SnapshotRowModel> } };
}

const isWeekday = (d: string) => ![0, 6].includes(dayOfWeek(d));
const ANCHOR_MS = Date.parse("2026-12-02T02:30:00Z");
const HCM_OFFLINE_MS = Date.parse("2026-12-01T22:58:00Z");

/** Đơn nghỉ đã duyệt (cả ngày hoặc nửa ngày) theo kịch bản. */
interface LeavePlan { emp: string; date: string; type: "AL" | "UL" | "SICK"; part: "full" | "am" | "pm"; id: string }

export function buildTime(emps: Emp[]): TimeModel {
  const r = rng(1103);
  const tables: Record<string, Row[]> = {};
  const add = (t: string, rows: Row[]) => (tables[t] ??= []).push(...rows);
  const created = vn("2026-01-05");
  const taki = emps.filter((e) => e.entity === LE);

  // ---------- danh mục ----------
  add("holiday_calendars", [{ id: "hcal_2026", tenant_id: T, legal_entity_id: LE, year: 2026, version: 1, source: "Lịch nghỉ lễ minh hoạ 2026; cần đối chiếu văn bản công bố chính thức trước khi dùng", verified: false, status: "active" }]);
  add("holidays", [
    ["2026-01-01", "Tết Dương lịch"], ["2026-02-16", "Tết Nguyên đán"], ["2026-02-17", "Tết Nguyên đán"], ["2026-02-18", "Tết Nguyên đán"], ["2026-02-19", "Tết Nguyên đán"], ["2026-02-20", "Tết Nguyên đán"],
    ["2026-04-27", "Giỗ Tổ Hùng Vương (nghỉ bù minh hoạ)"], ["2026-04-30", "Ngày Giải phóng miền Nam"], ["2026-05-01", "Quốc tế Lao động"], ["2026-09-01", "Quốc khánh"], ["2026-09-02", "Quốc khánh"]
  ].map(([date, name], i) => ({ id: `hol_2026_${i + 1}`, tenant_id: T, calendar_id: "hcal_2026", date, name, paid: true })));
  add("shift_templates", Object.values(TEMPLATES).map((t) => {
    const m = materializeShift("2026-11-02", t, TZ);
    return { id: `st_${t.code.toLowerCase()}_1`, tenant_id: T, legal_entity_id: LE, code: t.code, name: t.name, revision: 1, blocks: t.blocks, breaks: t.breaks, window_before_min: t.window_before_min, window_after_min: t.window_after_min, max_interval_min: t.max_interval_min, grace_min: t.grace_min ?? 5, cross_midnight: m.cross_midnight, expected_minutes: m.expected_minutes, required_skills: t.skills, color: t.color, status: "active", valid_from: "2024-01-01", valid_to: null, created_at: created, version: 1 };
  }));
  add("devices", [
    { id: "dev_hn_01", tenant_id: T, legal_entity_id: LE, location_id: "loc_hn", connector_id: "con_dev_hn", name: "Máy vân tay sảnh Hà Nội", kind: "fingerprint", timezone: TZ, direction_mode: "explicit", clock_drift_sec: 0, heartbeat_interval_min: 15, last_heartbeat_at: vn("2026-12-02", "09:25"), last_event_at: vn("2026-12-02", "09:12"), event_watermark: vn("2026-12-02", "09:12"), status: "online", biometric_enabled: false, created_at: created },
    { id: "dev_hn_02", tenant_id: T, legal_entity_id: LE, location_id: "loc_hn", connector_id: "con_dev_hn", name: "Máy khuôn mặt tầng 4 (sinh trắc học đang tắt, dùng thẻ)", kind: "face", timezone: TZ, direction_mode: "explicit", clock_drift_sec: 180, heartbeat_interval_min: 15, last_heartbeat_at: vn("2026-12-02", "09:20"), last_event_at: vn("2026-12-01", "17:40"), event_watermark: vn("2026-12-01", "17:40"), status: "degraded", biometric_enabled: false, created_at: created },
    { id: "dev_hcm_01", tenant_id: T, legal_entity_id: LE, location_id: "loc_hcm", connector_id: "con_dev_hcm", name: "Máy thẻ TP.HCM (không có hướng vào/ra)", kind: "card", timezone: TZ, direction_mode: "unknown", clock_drift_sec: 0, heartbeat_interval_min: 15, last_heartbeat_at: vn("2026-12-02", "05:58"), last_event_at: vn("2026-12-01", "17:52"), event_watermark: vn("2026-12-01", "17:52"), status: "offline", biometric_enabled: false, created_at: created },
    { id: "dev_mobile", tenant_id: T, legal_entity_id: LE, location_id: null, connector_id: "con_mobile", name: "Ứng dụng di động (vị trí chỉ lấy khi bấm chấm công)", kind: "mobile", timezone: TZ, direction_mode: "explicit", clock_drift_sec: 0, heartbeat_interval_min: 60, last_heartbeat_at: vn("2026-12-02", "09:29"), last_event_at: vn("2026-12-02", "08:31"), event_watermark: vn("2026-12-02", "08:31"), status: "online", biometric_enabled: false, created_at: created }
  ]);
  add("clock_correction_models", [{ id: "ccm_hn02_1", tenant_id: T, device_id: "dev_hn_02", drift_seconds: 180, valid_from: vn("2026-11-25", "00:00"), valid_to: null, evidence: "So sánh 40 log với máy dev_hn_01 cùng sảnh: lệch nhanh 180 giây ổn định", status: "proposed", approved_by: null, version: 1, created_at: vn("2026-11-28", "10:00") }]);
  add("leave_types", [
    { id: "lt_al", tenant_id: T, legal_entity_id: LE, code: "AL", name: "Nghỉ phép năm", paid: true, deducts_balance: true, accrual_minutes_per_month: 480, carryover_cap_minutes: 2400, expiry_month_day: "03-31", requires_document: false, privacy_level: "normal", reserve_on_submit: true, revision: 1, status: "active" },
    { id: "lt_ul", tenant_id: T, legal_entity_id: LE, code: "UL", name: "Nghỉ không lương", paid: false, deducts_balance: false, accrual_minutes_per_month: 0, carryover_cap_minutes: null, expiry_month_day: null, requires_document: false, privacy_level: "normal", reserve_on_submit: false, revision: 1, status: "active" },
    { id: "lt_sick", tenant_id: T, legal_entity_id: LE, code: "SICK", name: "Nghỉ ốm (BHXH chi trả theo hồ sơ)", paid: false, deducts_balance: false, accrual_minutes_per_month: 0, carryover_cap_minutes: null, expiry_month_day: null, requires_document: true, privacy_level: "sensitive", reserve_on_submit: false, revision: 1, status: "active" },
    { id: "lt_wed", tenant_id: T, legal_entity_id: LE, code: "WED", name: "Nghỉ việc riêng có hưởng lương (kết hôn, tang)", paid: true, deducts_balance: false, accrual_minutes_per_month: 0, carryover_cap_minutes: null, expiry_month_day: null, requires_document: true, privacy_level: "normal", reserve_on_submit: false, revision: 1, status: "active" }
  ]);

  // ---------- roster ----------
  const rosterUnits = ["u_mkt", "u_sales_hn", "u_sales_hcm", "u_sales", "u_edu", "u_ops"];
  const rosterRows: Row[] = [];
  const assignRows: Row[] = [];
  const months = [{ key: "2026-10", from: "2026-10-01", to: "2026-11-01" }, { key: "2026-11", from: "2026-11-01", to: "2026-12-01" }, { key: "2026-12", from: "2026-12-01", to: "2027-01-01" }];
  for (const u of rosterUnits) {
    for (const m of months) {
      const id = `rv_${u}_${m.key.replace("-", "")}_1`;
      rosterRows.push({ id, tenant_id: T, legal_entity_id: LE, unit_id: u, period_from: m.from, period_to: m.to, version_no: 1, status: "published", published_hash: `roster:${hashPayload([u, m.key, 1]).slice(0, 24)}`, published_by: u === "u_ops" ? "usr_lan" : "usr_lan", published_at: vn(m.key === "2026-10" ? "2026-09-25" : m.key === "2026-11" ? "2026-10-26" : "2026-11-25", "16:00"), note: null, created_by: "usr_lan", created_at: vn(m.key === "2026-10" ? "2026-09-24" : m.key === "2026-11" ? "2026-10-25" : "2026-11-24", "10:00"), version: 1 });
    }
  }
  // Bản nháp chưa công bố cho Vận hành tuần 07-13/12 (T038: mobile/payroll vẫn đọc bản đang hiệu lực)
  rosterRows.push({ id: "rv_u_ops_202612_2", tenant_id: T, legal_entity_id: LE, unit_id: "u_ops", period_from: "2026-12-01", period_to: "2027-01-01", version_no: 2, status: "draft", published_hash: null, published_by: null, published_at: null, note: "Đổi ca chăm sóc khách hàng tuần 07-13/12 (chưa công bố)", created_by: "usr_lan", created_at: vn("2026-12-01", "15:00"), version: 1 });
  add("roster_versions", rosterRows);

  const scheduleEnd = "2026-12-14";
  const shiftOf = (e: Emp, date: string): Emp["shift"] => {
    // Sai ca (2 người): lịch ca sáng nhưng ngày 23/11 thực tế làm ca chiều
    return e.shift;
  };
  for (const e of taki) {
    const start = e.hire_date > "2026-10-01" ? e.hire_date : "2026-10-01";
    const end = e.last_work_date ? (e.last_work_date < scheduleEnd ? e.last_work_date : scheduleEnd) : scheduleEnd;
    for (const d of dateList(start, end === scheduleEnd ? end : nextDay(end))) {
      if (!isWeekday(d)) continue;
      const month = d.slice(0, 7).replace("-", "");
      const rv = `rv_${e.unit_id}_${month}_1`;
      assignRows.push({ id: `sa_${e.code}_${d}`, tenant_id: T, roster_version_id: rv, employment_id: e.employment_id, business_date: d, shift_template_id: `st_${shiftOf(e, d).toLowerCase()}_1`, location_id: e.location_id, status: "planned", created_at: created });
    }
  }
  add("shift_assignments", assignRows);

  // ---------- kịch bản nghỉ, công tác, OT ----------
  const leaves: LeavePlan[] = [
    { emp: "NV001", date: "2026-10-15", type: "AL", part: "full", id: "lr_nv001_1015" },
    { emp: "NV012", date: "2026-11-06", type: "AL", part: "pm", id: "lr_nv012_1106" },
    { emp: "NV030", date: "2026-11-18", type: "UL", part: "full", id: "lr_nv030_1118" },
    { emp: "NV080", date: "2026-11-09", type: "SICK", part: "full", id: "lr_nv080_1109" },
    { emp: "NV080", date: "2026-11-10", type: "SICK", part: "full", id: "lr_nv080_1110" }
  ];
  // phép năm ngẫu nhiên tất định (~2%/ngày), trừ các nhân vật có kịch bản riêng
  const scripted = new Set(["NV001", "NV005", "NV010", "NV012", "NV015", "NV020", "NV040", "NV045", "NV050", "NV058", "NV066", "NV070", "NV072", "NV098", "NV100", "NV101", "NV107", "NV110", "NV111", "NV122"]);
  for (const e of taki) {
    if (scripted.has(e.code) || e.status === "prehire") continue;
    for (const d of [...dateList("2026-10-01", "2026-12-01")]) {
      if (!isWeekday(d) || d < e.hire_date || (e.last_work_date && d > e.last_work_date)) continue;
      if (r() < 0.018) leaves.push({ emp: e.code, date: d, type: "AL", part: "full", id: `lr_${e.code.toLowerCase()}_${d.slice(5).replace("-", "")}` });
    }
  }
  const leaveByKey = new Map(leaves.map((l) => [`${l.emp}:${l.date}`, l]));
  const trips = [{ id: "bt_nv005_1110", emp: "NV005", from: "2026-11-10", to: "2026-11-12", destination: "Hải Phòng", purpose: "Gặp khách hàng doanh nghiệp tại Hải Phòng" }];
  const tripDay = (code: string, d: string) => trips.some((t) => t.emp === code && d >= t.from && d <= t.to);

  interface OtPlan { id: string; emp: string; date: string; start: string; end: string; approved: boolean; actualEnd: string | null; status: string; day_type: "weekday" | "weekend"; consent: string }
  const ots: OtPlan[] = [
    { id: "ot_nv100_1112", emp: "NV100", date: "2026-11-12", start: "17:30", end: "19:30", approved: true, actualEnd: "19:30", status: "reconciled", day_type: "weekday", consent: "given" },
    { id: "ot_nv101_1118", emp: "NV101", date: "2026-11-18", start: "17:30", end: "19:30", approved: true, actualEnd: "19:00", status: "reconciled", day_type: "weekday", consent: "given" },
    { id: "ot_nv107_1121", emp: "NV107", date: "2026-11-21", start: "08:00", end: "12:00", approved: true, actualEnd: "12:00", status: "reconciled", day_type: "weekend", consent: "given" }
  ];
  // NV098 (kế toán) quyết toán cuối tháng: 10 buổi tối × 4 giờ + thứ Bảy 8 giờ = 48 giờ > trần 40 giờ của profile → escalate (T047)
  const nv098Days = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"];
  nv098Days.forEach((d) => ots.push({ id: `ot_nv098_${d.slice(5).replace("-", "")}`, emp: "NV098", date: d, start: "17:30", end: "21:30", approved: true, actualEnd: "21:30", status: "reconciled", day_type: "weekday", consent: "given" }));
  ots.push({ id: "ot_nv098_1128", emp: "NV098", date: "2026-11-28", start: "08:00", end: "17:00", approved: true, actualEnd: "17:00", status: "escalated", day_type: "weekend", consent: "given" });
  const otByKey = new Map<string, OtPlan[]>();
  for (const o of ots) (otByKey.get(`${o.emp}:${o.date}`) ?? otByKey.set(`${o.emp}:${o.date}`, []).get(`${o.emp}:${o.date}`)!).push(o);

  // ---------- ngoại lệ có kịch bản ----------
  type Anom = "MISSING_OUT" | "NO_LOG" | "MISMATCH" | "DOUBLE_IN";
  const anomalies: Record<string, Anom> = {
    "NV010:2026-11-24": "MISSING_OUT", "NV058:2026-11-25": "MISSING_OUT", "NV070:2026-11-26": "MISSING_OUT",
    "NV015:2026-11-27": "NO_LOG", "NV072:2026-11-20": "NO_LOG",
    "NV110:2026-11-23": "MISMATCH", "NV111:2026-11-23": "MISMATCH",
    "NV040:2026-11-19": "DOUBLE_IN",
    // đã xử lý trước đó
    "NV050:2026-10-30": "MISSING_OUT", "NV012:2026-10-08": "NO_LOG", "NV020:2026-11-05": "NO_LOG", "NV066:2026-11-11": "MISSING_OUT"
  };
  const resolvedCorrections: Record<string, { end?: string; start?: string; reason: string }> = {
    "NV050:2026-10-30": { end: "17:00", reason: "Quên chấm giờ ra; nhân viên ước tính 17:00, quản lý xác nhận" },
    "NV012:2026-10-08": { start: "08:30", end: "17:30", reason: "Làm việc tại văn phòng khách hàng cả ngày, có biên bản làm việc" },
    "NV020:2026-11-05": { start: "08:30", end: "17:30", reason: "Máy thẻ HCM mất điện buổi sáng, có xác nhận bảo vệ toà nhà" },
    "NV066:2026-11-11": { end: "21:00", reason: "Quên chấm cuối ca tối; lịch lớp học xác nhận kết thúc 21:00" }
  };
  const pendingCorrections: Record<string, { start?: string; end?: string; reason: string }> = {
    "NV010:2026-11-24": { end: "17:35", reason: "Quên chấm giờ ra, có email gửi báo cáo lúc 17:32" },
    "NV058:2026-11-25": { end: "17:40", reason: "Máy vân tay báo lỗi khi về, đã báo IT" },
    "NV070:2026-11-26": { end: "17:30", reason: "Quên chấm giờ ra sau buổi khai giảng" },
    "NV015:2026-11-27": { start: "08:30", end: "17:30", reason: "Đi gặp khách hàng cả ngày, ứng dụng di động không có mạng" },
    "NV072:2026-11-20": { start: "08:30", end: "17:30", reason: "Hỗ trợ sự kiện ngoài văn phòng (có danh sách điểm danh sự kiện)" }
  };

  // ---------- log gốc + tính công ----------
  const events: Row[] = [];
  const intervalsRows: Row[] = [];
  const excRows: Row[] = [];
  const corrRows: Row[] = [];
  const dayRows: Row[] = [];
  const snapOct = new Map<string, SnapshotRowModel>();
  const snapNov = new Map<string, SnapshotRowModel>();
  let evN = 0;

  const mkEvent = (e: Emp, at: number, dir: "in" | "out", d: string, opts: { source?: "device" | "mobile" | "correction"; correction_id?: string; received_delay_min?: number; device?: string } = {}): RawEvent & Row => {
    evN++;
    const source = opts.source ?? (e.device === "mobile" ? "mobile" : "device");
    const device = opts.device ?? (source === "mobile" ? "dev_mobile" : source === "correction" ? null : e.device);
    const unknownDir = device === "dev_hcm_01";
    const id = `ae_${e.code.toLowerCase()}_${d.replace(/-/g, "")}_${evN}`;
    const devEventId = source === "device" ? `${device}-${evN}` : null;
    const clientId = source === "mobile" ? `m-${e.code}-${evN}` : null;
    const source_key = source === "device" ? `${device === "dev_hcm_01" ? "con_dev_hcm" : "con_dev_hn"}:${devEventId}` : source === "mobile" ? `mobile:${e.employment_id}:${clientId}` : `correction:${opts.correction_id}:${evN}`;
    const occurred = new Date(at).toISOString();
    const acc = source === "mobile" ? int(r, 6, 40) : null;
    const row = {
      id, tenant_id: T, legal_entity_id: LE, source, source_key, connector_id: source === "device" ? (device === "dev_hcm_01" ? "con_dev_hcm" : "con_dev_hn") : source === "mobile" ? "con_mobile" : null,
      device_id: device, device_event_id: devEventId, client_event_id: clientId, employment_id: e.employment_id, device_user_code: source === "device" ? e.code : null,
      occurred_at: occurred, received_at: new Date(at + (opts.received_delay_min ?? int(r, 1, 14)) * 60_000).toISOString(),
      direction: unknownDir ? "unknown" : dir, timezone: TZ, accuracy_m: acc, lat: source === "mobile" ? (20.98 + (r() - 0.5) * 0.001).toFixed(6) : null, lng: source === "mobile" ? (105.79 + (r() - 0.5) * 0.001).toFixed(6) : null,
      location_id: e.location_id, geofence_result: source === "mobile" ? (acc! > 30 ? "uncertain" : "inside") : "not_collected", source_hash: `src:${evN}`, status: "accepted", reject_reason: null, batch_id: source === "device" ? `sync_${d}` : null, correction_id: opts.correction_id ?? null
    };
    return { ...row, occurred_at: occurred, direction: row.direction as RawEvent["direction"] } as RawEvent & Row;
  };

  const tpl = (e: Emp) => TEMPLATES[e.shift];
  const computeRange = (e: Emp, from: string, toExcl: string, snap: Map<string, SnapshotRowModel> | null, periodId: string | null) => {
    const days: SnapshotRowModel["days"] = [];
    for (const d of dateList(from, toExcl)) {
      const weekday = isWeekday(d);
      const employed = d >= e.hire_date && (!e.last_work_date || d <= e.last_work_date);
      const std = weekday ? Math.round(480 * Number(e.fte)) : 0;
      const key = `${e.code}:${d}`;
      const otPlans = otByKey.get(key) ?? [];
      if (!employed || e.status === "prehire") {
        if (weekday) days.push({ d, std, paid: 0, unpaid: 0, night: 0, ot: [] });
        continue;
      }
      if (!weekday && !otPlans.length) continue;
      const shift = weekday ? materializeShift(d, tpl(e), TZ) : null;
      const leave = leaveByKey.get(key);
      const trip = tripDay(e.code, d);
      const anom = anomalies[key];
      const dayEvents: (RawEvent & Row)[] = [];
      const isFuture = d > "2026-12-02";
      if (isFuture) continue;
      const today = d === "2026-12-02";
      // ----- sinh log thực tế -----
      if (shift && !trip && !(leave && leave.part === "full")) {
        const blocks = shift.blocks;
        const inJ = (base: number) => base - int(r, 2, 18) * 60_000 - int(r, 0, 59) * 1000;
        const outJ = (base: number) => base + int(r, 1, 20) * 60_000 + int(r, 0, 59) * 1000;
        if (anom === "NO_LOG") {
          // không có log
        } else if (anom === "MISMATCH") {
          // lịch ca chiều nhưng thực tế làm buổi sáng (đổi ca miệng, chưa đăng ký): log nằm ngoài cửa sổ ca chiều
          dayEvents.push(mkEvent(e, localToUtc(d, "05:55", TZ), "in", d), mkEvent(e, localToUtc(d, "11:58", TZ), "out", d));
        } else {
          for (let bi = 0; bi < blocks.length; bi++) {
            const b = blocks[bi];
            let inAt = inJ(b.start);
            let outAt = outJ(b.end);
            if (leave && leave.part === "pm" && bi === 0) outAt = localToUtc(d, "12:02", TZ);
            if (leave && leave.part === "am" && bi === 0) inAt = localToUtc(d, "12:58", TZ);
            const ot = otPlans.find((o) => o.day_type === "weekday");
            if (ot && bi === blocks.length - 1 && ot.actualEnd) outAt = localToUtc(d, ot.actualEnd, TZ);
            dayEvents.push(mkEvent(e, inAt, "in", d));
            if (anom === "DOUBLE_IN") dayEvents.push(mkEvent(e, inAt + 2 * 60_000, "in", d));
            if (anom === "MISSING_OUT" && bi === blocks.length - 1) continue;
            if (today && b.end > Date.parse("2026-12-02T02:30:00Z")) continue; // ca đang diễn ra
            dayEvents.push(mkEvent(e, outAt, "out", d));
          }
        }
      }
      // OT ngày nghỉ hằng tuần
      for (const o of otPlans.filter((x) => x.day_type === "weekend")) {
        dayEvents.push(mkEvent(e, localToUtc(d, o.start, TZ) - 4 * 60_000, "in", d), mkEvent(e, localToUtc(d, o.actualEnd ?? o.end, TZ) + 2 * 60_000, "out", d));
      }
      // ----- sửa công đã áp dụng (tạo log mới nguồn correction, giữ log gốc) -----
      const resolved = resolvedCorrections[key];
      const corrEvents: (RawEvent & Row)[] = [];
      if (resolved) {
        const cid = `tc_${e.code.toLowerCase()}_${d.replace(/-/g, "")}`;
        if (resolved.start) corrEvents.push(mkEvent(e, localToUtc(d, resolved.start, TZ), "in", d, { source: "correction", correction_id: cid, received_delay_min: 0 }));
        if (resolved.end) corrEvents.push(mkEvent(e, localToUtc(d, resolved.end, TZ), "out", d, { source: "correction", correction_id: cid, received_delay_min: 0 }));
      }
      // không có log trong tương lai; máy HCM mất kết nối từ 05:58 sáng 02/12 (T034: thiếu nguồn, không phải vắng)
      const visible = dayEvents.filter((x) => Date.parse(x.occurred_at) <= ANCHOR_MS && !(x.device_id === "dev_hcm_01" && Date.parse(x.occurred_at) > HCM_OFFLINE_MS));
      events.push(...visible, ...corrEvents);
      if (today) continue; // không tính công ngày đang diễn ra
      // ----- tính công: ngoại lệ từ log gốc, tổng phút từ log gốc + log sửa công đã duyệt -----
      const toRaw = (x: RawEvent & Row) => ({ id: x.id, occurred_at: x.occurred_at, direction: x.direction as RawEvent["direction"] });
      const rawOnly = visible.map(toRaw);
      const all = [...visible, ...corrEvents].map(toRaw);
      const leaveSpans: LeaveSpan[] = [];
      if (leave && shift) {
        const lt = leave.type;
        const paid = lt === "AL";
        const span = leave.part === "full" ? { start: shift.blocks[0].start, end: shift.blocks[shift.blocks.length - 1].end } : leave.part === "pm" ? { start: localToUtc(d, "13:00", TZ), end: shift.blocks[shift.blocks.length - 1].end } : { start: shift.blocks[0].start, end: localToUtc(d, "12:00", TZ) };
        leaveSpans.push({ ...span, paid, leave_type: lt, request_id: leave.id });
      }
      const otSpans: OtSpan[] = otPlans.map((o) => ({ start: localToUtc(d, o.start, TZ), end: localToUtc(d, o.end, TZ), approved: o.approved, request_id: o.id }));
      let pair = shift ? pairEvents(all, shift, { max_interval_min: tpl(e).max_interval_min }) : { intervals: [], exceptions: [] as ExceptionCandidate[], considered_event_ids: [] };
      if (!shift && all.length) {
        // ngày nghỉ hằng tuần có OT: ghép trực tiếp theo cặp
        const sorted = [...all].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
        pair = { intervals: [{ start: Date.parse(sorted[0].occurred_at), end: Date.parse(sorted[1].occurred_at), in_event_id: sorted[0].id, out_event_id: sorted[1].id, confidence: "high" }], exceptions: [], considered_event_ids: sorted.map((s) => s.id) };
      }
      const pairExc = [...pair.exceptions];
      if (shift && anom === "MISMATCH") {
        const mm = detectShiftMismatch(all, shift);
        if (mm) pairExc.splice(0, pairExc.length, mm);
      }
      // Ngoại lệ ghi nhận từ log gốc (kể cả khi đã sửa công sau đó)
      const rawPair = shift && corrEvents.length ? pairEvents(rawOnly, shift, { max_interval_min: tpl(e).max_interval_min }) : null;
      const rawDay = rawPair ? computeDay({ shift, business_date: d, timezone: TZ, intervals: rawPair.intervals, pair_exceptions: rawPair.exceptions, leave: leaveSpans, overtime: otSpans }) : null;
      // Ngày công tác: không cần log, tính đủ công theo lịch
      const dt = computeDay({ shift: trip ? null : shift, business_date: d, timezone: TZ, intervals: pair.intervals, pair_exceptions: trip ? [] : pairExc, leave: leaveSpans, overtime: otSpans, grace_min: tpl(e).grace_min });
      if (trip && shift) {
        dt.scheduled_minutes = shift.expected_minutes;
        dt.regular_minutes = shift.expected_minutes;
        dt.unresolved_minutes = 0;
      }
      for (const iv of pair.intervals) intervalsRows.push({ id: `wi_${iv.in_event_id}`, tenant_id: T, employment_id: e.employment_id, business_date: d, start_at: new Date(iv.start).toISOString(), end_at: new Date(iv.end).toISOString(), in_event_id: iv.in_event_id, out_event_id: iv.out_event_id, confidence: iv.confidence, calc_version: 1, created_at: vn(d < "2026-11-01" ? "2026-11-02" : "2026-12-01", "06:00") });
      // ngoại lệ
      const exList = (rawDay ?? dt).exceptions.filter((x) => x.blocking);
      const excIds: string[] = [];
      exList.forEach((x, i) => {
        const id = `tex_${e.code.toLowerCase()}_${d.replace(/-/g, "")}_${i + 1}`;
        excIds.push(id);
        const isResolved = Boolean(resolved);
        const pending = pendingCorrections[key];
        excRows.push({ id, tenant_id: T, legal_entity_id: LE, employment_id: e.employment_id, business_date: d, category: x.category, blocking: true, status: isResolved ? "resolved" : pending ? "explained" : "open", impact_minutes: x.impact_minutes, event_ids: x.event_ids, detail: x.detail, owner_role: "manager", assigned_to: null, resolution: isResolved ? "Đã duyệt sửa công có bằng chứng" : null, created_at: vn(nextDay(d), "06:00"), resolved_at: isResolved ? vn(nextDay(nextDay(d)), "10:00") : null, version: pending ? 2 : 1 });
      });
      // đề nghị sửa công
      const mkCorr = (c: { start?: string; end?: string; reason: string }, status: string) => {
        const cid = `tc_${e.code.toLowerCase()}_${d.replace(/-/g, "")}`;
        const prop = { employment_id: e.employment_id, business_date: d, start: c.start ? new Date(localToUtc(d, c.start, TZ)).toISOString() : null, end: c.end ? new Date(localToUtc(d, c.end, TZ)).toISOString() : null, reason: c.reason };
        corrRows.push({ id: cid, tenant_id: T, exception_id: excIds[0] ?? null, employment_id: e.employment_id, business_date: d, proposed_start: prop.start, proposed_end: prop.end, reason: c.reason, evidence_file_ids: [], proposal_hash: proposalHash(prop), status, impact_minutes: exList[0]?.impact_minutes ?? 0, created_by: e.email ? `usr_${e.email.split("@")[0]}` : `emp:${e.employment_id}`, reviewed_by: status === "applied" ? "usr_lan" : null, approved_by: status === "applied" ? (e.unit_id === "u_sales_hn" ? "usr_nam" : "usr_lan") : null, approved_at: status === "applied" ? vn(nextDay(d), "10:00") : null, rejected_reason: null, applied_event_ids: status === "applied" ? corrEvents.map((x) => x.id) : [], created_at: vn(nextDay(d), "09:00"), version: 1 });
      };
      if (resolved) mkCorr(resolved, "applied");
      const pend = pendingCorrections[key];
      if (pend) mkCorr(pend, "proposed");

      const paidMin = dt.regular_minutes + dt.paid_leave_minutes;
      const openExc = resolved ? 0 : exList.length;
      const status_code = trip ? "CT" : leave ? (leave.type === "AL" ? (leave.part === "full" ? "P" : "X/P") : leave.type === "UL" ? "KL" : "Ô") : openExc ? "?" : !shift ? "OT" : dt.regular_minutes >= dt.scheduled_minutes ? "X" : "X-";
      if (periodId) {
        dayRows.push({ id: `tsd_${e.code.toLowerCase()}_${d.replace(/-/g, "")}`, tenant_id: T, time_period_id: periodId, timesheet_version: 1, employment_id: e.employment_id, business_date: d, shift_template_id: shift ? `st_${e.shift.toLowerCase()}_1` : null, day_type: weekday ? "weekday" : "weekend", status_code, scheduled_minutes: dt.scheduled_minutes, regular_minutes: dt.regular_minutes, paid_leave_minutes: dt.paid_leave_minutes, unpaid_leave_minutes: dt.unpaid_leave_minutes, holiday_minutes: 0, night_minutes: dt.night_minutes, ot_actual_minutes: dt.ot_actual_minutes, ot_payable_minutes: dt.ot_payable_minutes, unresolved_minutes: dt.unresolved_minutes, late_minutes: dt.late_minutes, early_out_minutes: dt.early_out_minutes, trip_kind: trip ? "business_trip" : null, segments: dt.segments, exception_count: openExc, calculated_at: vn(d < "2026-11-01" ? "2026-11-02" : "2026-12-01", "06:00") });
      }
      const nightRegular = e.shift === "DEM" ? dt.night_minutes : 0;
      days.push({ d, std, paid: paidMin, unpaid: dt.unpaid_leave_minutes + dt.unresolved_minutes, night: nightRegular, ot: dt.ot_payable_minutes ? [{ minutes: dt.ot_payable_minutes, day_type: weekday ? "weekday" : "weekend", night: false }] : [] });
    }
    if (snap) snap.set(e.employment_id, { employment_id: e.employment_id, days });
  };

  for (const e of taki) {
    if (e.status === "prehire") continue;
    computeRange(e, PERIODS.oct.from, PERIODS.oct.to, snapOct, PERIODS.oct.id);
    computeRange(e, PERIODS.nov.from, PERIODS.nov.to, snapNov, PERIODS.nov.id);
    computeRange(e, "2026-12-01", "2026-12-03", null, PERIODS.dec.id);
  }
  // Log tháng 10 về muộn sau khi khoá kỳ (T033): bản gốc giờ ra 17:41 của NV050 ngày 30/10, nhận 20/11
  const nv050 = taki.find((e) => e.code === "NV050")!;
  const late = mkEvent(nv050, localToUtc("2026-10-30", "17:41", TZ), "out", "2026-10-30");
  late.received_at = vn("2026-11-20", "10:12");
  late.batch_id = "replay_hn_20261120";
  events.push(late);

  add("attendance_events", events);
  add("work_intervals", intervalsRows.filter((w) => String(w.business_date) >= "2026-11-01"));
  add("time_exceptions", excRows);
  add("time_corrections", corrRows);
  add("timesheet_days", dayRows);
  add("time_adjustments", [{ id: "tadj_nv050_1030", tenant_id: T, source_period_id: PERIODS.oct.id, target_period: "2026-12", employment_id: nv050.employment_id, business_date: "2026-10-30", delta: { regular_minutes: 30, unresolved_minutes: -30, reason_code: "LATE_EVENT_AFTER_LOCK", event_id: late.id }, reason: "Log giờ ra gốc 17:41 ngày 30/10 về sau khi khoá kỳ 10 (máy phát lại từ checkpoint). Kỳ gốc giữ nguyên; đề xuất điều chỉnh +30 phút vào kỳ 12/2026.", source_ref: late.id, status: "proposed", created_by: "system", approved_by: null, created_at: vn("2026-11-20", "10:15"), version: 1 }]);

  // ---------- đơn nghỉ + sổ phép ----------
  const lrRows: Row[] = [];
  const ledger: Row[] = [];
  const empByCode = new Map(taki.map((e) => [e.code, e]));
  const ltId = { AL: "lt_al", UL: "lt_ul", SICK: "lt_sick" } as const;
  for (const l of leaves) {
    const e = empByCode.get(l.emp)!;
    const shift = materializeShift(l.date, tpl(e), TZ);
    const span = l.part === "full" ? { start: shift.blocks[0].start, end: shift.blocks[shift.blocks.length - 1].end } : l.part === "pm" ? { start: localToUtc(l.date, "13:00", TZ), end: shift.blocks[shift.blocks.length - 1].end } : { start: shift.blocks[0].start, end: localToUtc(l.date, "12:00", TZ) };
    const minutes = Math.floor(shift.paid_schedule.reduce((a, s) => a + Math.max(0, Math.min(s.end, span.end) - Math.max(s.start, span.start)), 0) / 60_000);
    lrRows.push({ id: l.id, tenant_id: T, employment_id: e.employment_id, leave_type_id: ltId[l.type], start_at: new Date(span.start).toISOString(), end_at: new Date(span.end).toISOString(), minutes, status: "approved", reason_private: l.type === "SICK" ? "Hồ sơ y tế lưu riêng (hạn chế quyền xem)" : null, revision: 1, approver_id: e.unit_id === "u_sales_hn" ? "usr_nam" : e.unit_id === "u_mkt" ? "usr_my" : "usr_lan", decided_at: vn(prevDay(l.date), "15:00"), decision_reason: null, created_by: e.email ? `usr_${e.email.split("@")[0]}` : `emp:${e.employment_id}`, created_at: vn(prevDay(prevDay(l.date)), "09:00"), version: 2 });
    if (l.type === "AL") {
      ledger.push({ id: `ll_${l.id}_res`, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", kind: "reserve", minutes, source_type: "leave_request", source_id: l.id, operation: "reserve", revision: 1, effective_date: l.date, note: null, recorded_at: vn(prevDay(prevDay(l.date)), "09:00") });
      ledger.push({ id: `ll_${l.id}_rel`, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", kind: "release", minutes, source_type: "leave_request", source_id: l.id, operation: "release_on_approve", revision: 1, effective_date: l.date, note: null, recorded_at: vn(prevDay(l.date), "15:00") });
      ledger.push({ id: `ll_${l.id}_take`, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", kind: "taken", minutes, source_type: "leave_request", source_id: l.id, operation: "take", revision: 1, effective_date: l.date, note: null, recorded_at: vn(prevDay(l.date), "15:00") });
    }
  }
  // Đơn chờ duyệt (giữ chỗ): NV001 21-22/12 (2 ngày), NV005 chiều 10/12, NV044 14-15/12
  const pendingLeaves = [
    { id: "lr_nv001_1221", emp: "NV001", from: "2026-12-21", to: "2026-12-22", part: "full" as const, approver: "usr_nam", reason: "Việc gia đình" },
    { id: "lr_nv005_1210", emp: "NV005", from: "2026-12-10", to: "2026-12-10", part: "pm" as const, approver: "usr_nam", reason: null },
    { id: "lr_nv044_1214", emp: "NV044", from: "2026-12-14", to: "2026-12-15", part: "full" as const, approver: "usr_my", reason: "Về quê" }
  ];
  for (const p of pendingLeaves) {
    const e = empByCode.get(p.emp)!;
    let minutes = 0;
    let start = 0;
    let end = 0;
    for (const d of dateList(p.from, nextDay(p.to))) {
      if (!isWeekday(d)) continue;
      const s = materializeShift(d, tpl(e), TZ);
      const span = p.part === "full" ? { start: s.blocks[0].start, end: s.blocks[s.blocks.length - 1].end } : { start: localToUtc(d, "13:00", TZ), end: s.blocks[s.blocks.length - 1].end };
      start = start || span.start;
      end = span.end;
      minutes += Math.floor(s.paid_schedule.reduce((a, x) => a + Math.max(0, Math.min(x.end, span.end) - Math.max(x.start, span.start)), 0) / 60_000);
    }
    lrRows.push({ id: p.id, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), minutes, status: "submitted", reason_private: p.reason, revision: 1, approver_id: null, decided_at: null, decision_reason: null, created_by: e.email ? `usr_${e.email.split("@")[0]}` : `emp:${e.employment_id}`, created_at: vn("2026-12-01", "08:45"), version: 1 });
    ledger.push({ id: `ll_${p.id}_res`, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", kind: "reserve", minutes, source_type: "leave_request", source_id: p.id, operation: "reserve", revision: 1, effective_date: p.from, note: null, recorded_at: vn("2026-12-01", "08:45") });
  }
  // Số dư đầu kỳ và tích luỹ 2026: tích luỹ ghi ngày 1 tháng kế tiếp sau khi chốt công (01/02 → 01/11 = 10 lần)
  for (const e of taki) {
    if (e.status === "prehire" || e.type === "intern") continue;
    const opening = e.code === "NV001" ? 4 : int(r, 0, 5);
    const perMonth = Math.round(480 * Number(e.fte));
    if (e.hire_date < "2026-01-01") ledger.push({ id: `ll_open_${e.code}`, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", kind: "opening", minutes: opening * perMonth, source_type: "import", source_id: `imp_leave_2026:${e.code}`, operation: "opening", revision: 1, effective_date: "2026-01-01", note: "Số dư chuyển sang từ 2025 (đã đối chiếu bảng Excel cũ)", recorded_at: vn("2026-01-05", "09:00") });
    for (let m = 2; m <= 11; m++) {
      const eff = `2026-${String(m).padStart(2, "0")}-01`;
      const monthStart = `2026-${String(m - 1).padStart(2, "0")}-01`;
      if (e.hire_date >= eff) continue;
      if (e.hire_date > monthStart) continue;
      ledger.push({ id: `ll_acc_${e.code}_${m - 1}`, tenant_id: T, employment_id: e.employment_id, leave_type_id: "lt_al", kind: "accrual", minutes: perMonth, source_type: "accrual", source_id: `acc_2026_${String(m - 1).padStart(2, "0")}:${e.code}`, operation: "accrue", revision: 1, effective_date: eff, note: null, recorded_at: vn(eff, "06:00") });
    }
  }
  // NV001: đã nghỉ 5 ngày trước tháng 10 (cộng 15/10 = 6 ngày) → 4 + 10 − 6 − 2 = 6 ngày khả dụng
  ["2026-03-16", "2026-05-04", "2026-05-05", "2026-08-24", "2026-08-25"].forEach((d, i) => {
    ledger.push({ id: `ll_nv001_hist_${i}`, tenant_id: T, employment_id: "emp_nv001", leave_type_id: "lt_al", kind: "taken", minutes: 480, source_type: "leave_request", source_id: `lr_nv001_hist_${i}`, operation: "take", revision: 1, effective_date: d, note: "Đơn đã duyệt (lịch sử)", recorded_at: vn(d, "08:00") });
  });
  add("leave_requests", lrRows);
  add("leave_ledger", ledger);
  add("business_trips", trips.map((t) => ({ id: t.id, tenant_id: T, employment_id: empByCode.get(t.emp)!.employment_id, kind: "business_trip", date_from: t.from, date_to: t.to, destination: t.destination, purpose: t.purpose, status: "approved", approved_by: "usr_nam", created_by: "usr_nam", created_at: vn("2026-11-05", "10:00"), version: 1 })));
  const otRows: Row[] = ots.map((o) => {
    const e = empByCode.get(o.emp)!;
    const req = Math.round((localToUtc(o.date, o.end, TZ) - localToUtc(o.date, o.start, TZ)) / 60_000);
    const actual = o.actualEnd ? Math.round((localToUtc(o.date, o.actualEnd, TZ) - localToUtc(o.date, o.start, TZ)) / 60_000) : null;
    return { id: o.id, tenant_id: T, employment_id: e.employment_id, business_date: o.date, requested_start: new Date(localToUtc(o.date, o.start, TZ)).toISOString(), requested_end: new Date(localToUtc(o.date, o.end, TZ)).toISOString(), requested_minutes: req, consent: o.consent, approved_minutes: o.approved ? req : null, actual_minutes: actual, payable_minutes: actual, day_type: o.day_type, night: false, status: o.status, reason: o.emp === "NV098" ? "Quyết toán cuối tháng" : o.emp === "NV107" ? "Hỗ trợ khách hàng sự kiện cuối tuần" : "Nâng cấp hệ thống ngoài giờ", approver_id: "usr_lan", decided_at: vn(prevDay(o.date), "16:00"), created_by: "usr_lan", created_at: vn(prevDay(o.date), "10:00"), version: 2 };
  });
  otRows.push({ id: "ot_nv110_1205", tenant_id: T, employment_id: "emp_nv110", business_date: "2026-12-05", requested_start: vn("2026-12-05", "08:00"), requested_end: vn("2026-12-05", "12:00"), requested_minutes: 240, consent: "given", approved_minutes: null, actual_minutes: null, payable_minutes: null, day_type: "weekend", night: false, status: "submitted", reason: "Trực tổng đài chương trình khuyến mãi cuối tuần", approver_id: null, decided_at: null, created_by: "usr_lan", created_at: vn("2026-12-01", "14:00"), version: 1 });
  add("overtime_requests", otRows);

  // ---------- kỳ công + snapshot ----------
  const snapRows = (snap: Map<string, SnapshotRowModel>, snapshotId: string, periodId: string) => [...snap.values()].map((s) => {
    const tot = (k: "std" | "paid" | "unpaid" | "night") => s.days.reduce((a, d) => a + d[k], 0);
    const regularDays = dayRows.filter((x) => x.employment_id === s.employment_id && x.time_period_id === periodId);
    const sumCol = (c: string) => regularDays.reduce((a, x) => a + Number(x[c] ?? 0), 0);
    const ot = s.days.flatMap((d) => d.ot.map((o) => ({ ...o, date: d.d })));
    return { id: `tsr_${snapshotId}_${s.employment_id}`, tenant_id: T, snapshot_id: snapshotId, employment_id: s.employment_id, standard_minutes: tot("std"), scheduled_minutes: sumCol("scheduled_minutes"), regular_minutes: sumCol("regular_minutes"), paid_leave_minutes: sumCol("paid_leave_minutes"), unpaid_leave_minutes: sumCol("unpaid_leave_minutes"), holiday_minutes: 0, night_minutes: sumCol("night_minutes"), ot_payable: ot, unresolved_minutes: sumCol("unresolved_minutes"), days: s.days, row_hash: `row:${hashPayload(s).slice(0, 24)}` };
  });
  const octRows = snapRows(snapOct, "tss_2026_10_locked", PERIODS.oct.id);
  const novRows = snapRows(snapNov, "tss_2026_11_preview", PERIODS.nov.id);
  const totals = (rows: Row[]) => ({ population: rows.length, standard_minutes: rows.reduce((a, x) => a + Number(x.standard_minutes), 0), regular_minutes: rows.reduce((a, x) => a + Number(x.regular_minutes), 0), paid_leave_minutes: rows.reduce((a, x) => a + Number(x.paid_leave_minutes), 0), unresolved_minutes: rows.reduce((a, x) => a + Number(x.unresolved_minutes), 0) });
  const octHash = `lock:${hashPayload(octRows.map((x) => x.row_hash)).slice(0, 32)}`;
  const novHash = `preview:${hashPayload(novRows.map((x) => x.row_hash)).slice(0, 32)}`;
  add("time_periods", [
    { id: PERIODS.oct.id, tenant_id: T, legal_entity_id: LE, period: "2026-10", date_from: "2026-10-01", date_to: "2026-10-31", cutoff_at: vn("2026-11-01", "23:59"), status: "locked", timesheet_version: 1, locked_at: vn("2026-11-03", "10:00"), locked_by: "usr_lan", lock_hash: octHash, snapshot_id: "tss_2026_10_locked", event_watermark: vn("2026-11-01", "23:59"), version: 4 },
    { id: PERIODS.nov.id, tenant_id: T, legal_entity_id: LE, period: "2026-11", date_from: "2026-11-01", date_to: "2026-11-30", cutoff_at: vn("2026-12-01", "23:59"), status: "reviewed", timesheet_version: 1, locked_at: null, locked_by: null, lock_hash: null, snapshot_id: null, event_watermark: vn("2026-12-01", "06:00"), version: 3 },
    { id: PERIODS.dec.id, tenant_id: T, legal_entity_id: LE, period: "2026-12", date_from: "2026-12-01", date_to: "2026-12-31", cutoff_at: vn("2027-01-01", "23:59"), status: "collecting", timesheet_version: 1, locked_at: null, locked_by: null, lock_hash: null, snapshot_id: null, event_watermark: vn("2026-12-02", "09:12"), version: 1 },
    { id: "tp_lab_2026_11", tenant_id: T, legal_entity_id: "le_lab", period: "2026-11", date_from: "2026-11-01", date_to: "2026-11-30", cutoff_at: vn("2026-12-01", "23:59"), status: "collecting", timesheet_version: 1, locked_at: null, locked_by: null, lock_hash: null, snapshot_id: null, event_watermark: null, version: 1 }
  ]);
  add("time_snapshots", [
    { id: "tss_2026_10_locked", tenant_id: T, time_period_id: PERIODS.oct.id, timesheet_version: 1, kind: "locked", lock_hash: octHash, manifest: { roster_versions: rosterRows.filter((x) => String(x.id).includes("202610")).map((x) => x.id), event_watermark: vn("2026-11-01", "23:59"), leave_ledger_as_of: "2026-10-31", corrections: corrRows.filter((c) => String(c.business_date) < "2026-11-01").map((c) => c.id), calc_engine: "people-time@1.0.0", calendar: "hcal_2026@1" }, totals: totals(octRows), created_by: "usr_lan", created_at: vn("2026-11-03", "10:00") },
    { id: "tss_2026_11_preview", tenant_id: T, time_period_id: PERIODS.nov.id, timesheet_version: 1, kind: "preview", lock_hash: novHash, manifest: { roster_versions: rosterRows.filter((x) => String(x.id).includes("202611")).map((x) => x.id), event_watermark: vn("2026-12-01", "06:00"), leave_ledger_as_of: "2026-11-30", corrections: corrRows.filter((c) => String(c.business_date) >= "2026-11-01").map((c) => c.id), calc_engine: "people-time@1.0.0", calendar: "hcal_2026@1", open_blockers: excRows.filter((x) => x.status !== "resolved" && String(x.business_date) >= "2026-11-01").length }, totals: totals(novRows), created_by: "usr_trang", created_at: vn("2026-12-01", "15:30") }
  ]);
  add("time_snapshot_rows", [...octRows, ...novRows]);

  // ---------- tenant Beta: kỳ 10 đã khoá, đủ công ----------
  const betaEmps = emps.filter((e) => e.entity === LE_BETA);
  const betaDays = dateList("2026-10-01", "2026-11-01").filter(isWeekday).map((d) => ({ d, std: 480, paid: 480, unpaid: 0, night: 0, ot: [] }));
  add("time_periods", [{ id: "tp_beta_2026_10", tenant_id: BETA, legal_entity_id: LE_BETA, period: "2026-10", date_from: "2026-10-01", date_to: "2026-10-31", cutoff_at: vn("2026-11-01", "23:59"), status: "locked", timesheet_version: 1, locked_at: vn("2026-11-02", "10:00"), locked_by: "usr_thanh", lock_hash: "lock:beta", snapshot_id: "tss_beta_2026_10", event_watermark: vn("2026-11-01", "23:59"), version: 2 }]);
  add("time_snapshots", [{ id: "tss_beta_2026_10", tenant_id: BETA, time_period_id: "tp_beta_2026_10", timesheet_version: 1, kind: "locked", lock_hash: "lock:beta", manifest: {}, totals: { population: 3 }, created_by: "usr_thanh", created_at: vn("2026-11-02", "10:00") }]);
  add("time_snapshot_rows", betaEmps.map((e) => ({ id: `tsr_beta_${e.code}`, tenant_id: BETA, snapshot_id: "tss_beta_2026_10", employment_id: e.employment_id, standard_minutes: 10560, scheduled_minutes: 10560, regular_minutes: 10560, paid_leave_minutes: 0, unpaid_leave_minutes: 0, holiday_minutes: 0, night_minutes: 0, ot_payable: [], unresolved_minutes: 0, days: betaDays, row_hash: `row:beta:${e.code}` })));

  return { tables, snapshots: { oct: { id: "tss_2026_10_locked", rows: snapOct }, nov: { id: "tss_2026_11_preview", rows: snapNov } } };
}

export function nextDay(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
export function prevDay(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
