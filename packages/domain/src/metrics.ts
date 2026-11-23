/**
 * Từ điển chỉ số (đặc tả mục 13): mẫu số 0 → null (hiển thị "Chưa có dữ liệu", không NaN/0 giả); thiếu chi phí → null.
 * Kỳ báo cáo theo timezone chọn (AC23): biên kỳ tính bằng giờ địa phương rồi đổi sang UTC.
 */
import { D, dstr, type DecimalInput } from "./decimal";
import { localToUtc } from "./tz";
import { addDays, dayOfWeek, monthRange } from "./temporal";

export function ratio(num: number | null | undefined, den: number | null | undefined): number | null {
  if (num === null || num === undefined || den === null || den === undefined || den === 0) return null;
  return num / den;
}

export function moneyRatio(num: DecimalInput | null | undefined, den: DecimalInput | null | undefined): string | null {
  if (num === null || num === undefined || den === null || den === undefined) return null;
  const d = D(den);
  if (d.isZero()) return null;
  return dstr(D(num).div(d).toDecimalPlaces(0));
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export type PeriodKind = "day" | "week" | "month" | "quarter";

/** Kỳ báo cáo: month "2026-11", quarter "2026-Q4", week "2026-11-23" (Thứ Hai), day "2026-11-23" → [from, to) UTC theo timezone. */
export function periodBounds(kind: PeriodKind, key: string, timeZone: string): { from: string; to: string; fromDate: string; toDate: string } {
  let fromDate: string;
  let toDate: string;
  if (kind === "month") ({ from: fromDate, to: toDate } = monthRange(key));
  else if (kind === "quarter") {
    const [y, q] = key.split("-Q").map(Number);
    const m = (q - 1) * 3 + 1;
    fromDate = `${y}-${String(m).padStart(2, "0")}-01`;
    toDate = q === 4 ? `${y + 1}-01-01` : `${y}-${String(m + 3).padStart(2, "0")}-01`;
  } else if (kind === "week") {
    const dow = dayOfWeek(key);
    fromDate = addDays(key, dow === 0 ? -6 : 1 - dow);
    toDate = addDays(fromDate, 7);
  } else {
    fromDate = key;
    toDate = addDays(key, 1);
  }
  return { from: new Date(localToUtc(fromDate, "00:00", timeZone)).toISOString(), to: new Date(localToUtc(toDate, "00:00", timeZone)).toISOString(), fromDate, toDate };
}

/** Pipeline có trọng số = Σ amount × xác suất quy ước của giai đoạn (tại snapshot). */
export function weightedPipeline(rows: { amount: string | null; probability: string | null }[]): string {
  return dstr(rows.reduce((a, r) => a.plus(D(r.amount ?? "0").mul(D(r.probability ?? "0")).div(100)), D(0)).toDecimalPlaces(0));
}
