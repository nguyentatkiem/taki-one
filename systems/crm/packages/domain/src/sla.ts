/**
 * SLA theo lịch làm việc của đội (đặc tả mục 6, AC07): bộ đếm chỉ chạy trong khung làm việc theo múi giờ của đội
 * (mặc định Asia/Ho_Chi_Minh); lead đến ngoài giờ bắt đầu tính ở khung làm việc kế tiếp. Thời gian tạm ngừng đã cấu hình
 * (nghỉ trưa, ngày nghỉ) không tính vào SLA.
 */
import { addDays, dayOfWeek } from "./temporal";
import { hhmmToMinutes, localParts, localToUtc } from "./tz";

export interface WorkCalendar {
  timezone: string;
  /** Thứ làm việc: 0 = Chủ nhật, 1 = Thứ Hai … 6 = Thứ Bảy. */
  days: number[];
  start: string;
  end: string;
  breaks?: { start: string; end: string }[];
  holidays?: string[];
}

export const DEFAULT_CALENDAR: WorkCalendar = { timezone: "Asia/Ho_Chi_Minh", days: [1, 2, 3, 4, 5, 6], start: "08:30", end: "17:30", breaks: [{ start: "12:00", end: "13:30" }], holidays: [] };

/** Các khung làm việc [startMs, endMs) của một ngày (giờ địa phương), đã trừ giờ nghỉ. */
export function workWindows(date: string, cal: WorkCalendar): [number, number][] {
  if (!cal.days.includes(dayOfWeek(date)) || (cal.holidays ?? []).includes(date)) return [];
  const s = hhmmToMinutes(cal.start);
  const e = hhmmToMinutes(cal.end);
  const breaks = [...(cal.breaks ?? [])].map((b) => [hhmmToMinutes(b.start), hhmmToMinutes(b.end)] as [number, number]).sort((a, b) => a[0] - b[0]);
  const pieces: [number, number][] = [];
  let cur = s;
  for (const [bs, be] of breaks) {
    if (be <= cur || bs >= e) continue;
    if (bs > cur) pieces.push([cur, Math.min(bs, e)]);
    cur = Math.max(cur, be);
  }
  if (cur < e) pieces.push([cur, e]);
  const mm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return pieces.map(([a, b]) => [localToUtc(date, mm(a), cal.timezone), localToUtc(date, mm(b), cal.timezone)]);
}

/** Cộng `minutes` phút làm việc vào thời điểm bắt đầu. */
export function addBusinessMinutes(startIso: string, minutes: number, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  let remaining = minutes * 60_000;
  let t = Date.parse(startIso);
  let date = localParts(t, cal.timezone).date;
  for (let guard = 0; guard < 400; guard++) {
    for (const [ws, we] of workWindows(date, cal)) {
      if (we <= t) continue;
      const from = Math.max(ws, t);
      const avail = we - from;
      if (remaining <= avail) return new Date(from + remaining).toISOString();
      remaining -= avail;
      t = we;
    }
    date = addDays(date, 1);
    t = Math.max(t, localToUtc(date, "00:00", cal.timezone));
  }
  throw new Error("Không tìm được khung làm việc trong 400 ngày (lịch làm việc cấu hình sai)");
}

/** Số phút làm việc giữa hai thời điểm (bỏ ngoài giờ, giờ nghỉ, ngày nghỉ). Dùng cho báo cáo SLA và trung vị phản hồi. */
export function businessMinutesBetween(aIso: string, bIso: string, cal: WorkCalendar = DEFAULT_CALENDAR): number {
  const a = Date.parse(aIso);
  const b = Date.parse(bIso);
  if (b <= a) return 0;
  let total = 0;
  let date = localParts(a, cal.timezone).date;
  const last = localParts(b, cal.timezone).date;
  for (let guard = 0; guard < 800 && date <= last; guard++) {
    for (const [ws, we] of workWindows(date, cal)) {
      const s = Math.max(ws, a);
      const e = Math.min(we, b);
      if (e > s) total += e - s;
    }
    date = addDays(date, 1);
  }
  return Math.round(total / 60_000);
}

/** Thời điểm bắt đầu tính SLA: nếu đến ngoài giờ thì là đầu khung làm việc kế tiếp. */
export function slaClockStart(atIso: string, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  return addBusinessMinutes(atIso, 0, cal);
}

export type SlaState = "met" | "breached" | "pending" | "at_risk" | "not_applicable";

/** Trạng thái SLA: hoàn thành trước hạn = met; quá hạn chưa xong hoặc xong sau hạn = breached; còn ≤ 20% thời gian = at_risk. */
export function slaState(dueIso: string | null, doneIso: string | null, nowIso: string, startIso?: string | null): SlaState {
  if (!dueIso) return "not_applicable";
  const due = Date.parse(dueIso);
  if (doneIso) return Date.parse(doneIso) <= due ? "met" : "breached";
  const now = Date.parse(nowIso);
  if (now > due) return "breached";
  if (startIso) {
    const span = due - Date.parse(startIso);
    if (span > 0 && due - now <= span * 0.2) return "at_risk";
  }
  return "pending";
}
