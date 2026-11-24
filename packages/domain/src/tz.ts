/**
 * Múi giờ IANA (docs/01_product.md mục 7): lưu UTC, tính giờ địa phương bằng Intl.
 * Không tự đổi timestamp raw; chỉ quy đổi khi tính toán.
 */
const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(timeZone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    fmtCache.set(timeZone, f);
  }
  return f;
}

/** Thành phần giờ địa phương của một thời điểm UTC. */
export function localParts(at: Date | string | number, timeZone: string): { date: string; minutes: number; hour: number; minute: number; second: number } {
  const d = at instanceof Date ? at : new Date(at);
  const parts = fmt(timeZone).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hour = Number(g("hour")) % 24;
  const minute = Number(g("minute"));
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour, minute, second: Number(g("second")), minutes: hour * 60 + minute };
}

/** Độ lệch (phút) của timezone so với UTC tại một thời điểm. */
export function offsetMinutes(at: Date | number, timeZone: string): number {
  const t = typeof at === "number" ? at : at.getTime();
  const p = localParts(t, timeZone);
  const asUtc = Date.parse(`${p.date}T${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}:${String(p.second).padStart(2, "0")}Z`);
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60_000);
}

/** Giờ địa phương (ngày + HH:MM) → thời điểm UTC (ms). Xử lý DST bằng hai vòng hiệu chỉnh. */
export function localToUtc(date: string, hhmm: string, timeZone: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const naive = Date.parse(`${date}T00:00:00Z`) + (h * 60 + m) * 60_000;
  let guess = naive - offsetMinutes(naive, timeZone) * 60_000;
  guess = naive - offsetMinutes(guess, timeZone) * 60_000;
  return guess;
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function minutesToHhmm(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
