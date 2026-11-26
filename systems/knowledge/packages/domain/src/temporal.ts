/**
 * Hiệu lực thời gian (docs/02_data_api.md mục 1): khoảng [from, to), to = null là chưa kết thúc.
 * Ngày dạng YYYY-MM-DD (ngày nghiệp vụ). Không ghi đè cột "hiện tại": luôn chọn bản ghi có hiệu lực tại ngày.
 */
export interface DateRange {
  from: string;
  to: string | null;
}

export const OPEN_END = "9999-12-31";

export function isIsoDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetween(from: string, toExclusive: string): number {
  return Math.round((Date.parse(`${toExclusive}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Danh sách ngày trong [from, toExclusive). */
export function dateList(from: string, toExclusive: string): string[] {
  const out: string[] = [];
  for (let d = from; d < toExclusive; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Thứ trong tuần theo lịch (0 = Chủ nhật). Ngày nghiệp vụ không phụ thuộc timezone máy chủ. */
export function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function rangeValid(r: DateRange): boolean {
  return isIsoDate(r.from) && (r.to === null || (isIsoDate(r.to) && r.to > r.from));
}

export function overlaps(a: DateRange, b: DateRange): boolean {
  const aEnd = a.to ?? OPEN_END;
  const bEnd = b.to ?? OPEN_END;
  return a.from < bEnd && b.from < aEnd;
}

export function contains(r: DateRange, date: string): boolean {
  return r.from <= date && (r.to === null || date < r.to);
}

/** Các cặp khoảng chồng nhau (T018). Trả về rỗng khi hợp lệ. */
export function findOverlaps<T extends DateRange & { id: string }>(items: T[]): { a: string; b: string; from: string; to: string | null }[] {
  const out: { a: string; b: string; from: string; to: string | null }[] = [];
  const sorted = [...items].sort((x, y) => x.from.localeCompare(y.from) || x.id.localeCompare(y.id));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (overlaps(sorted[i], sorted[j])) {
        const from = sorted[i].from > sorted[j].from ? sorted[i].from : sorted[j].from;
        const ends = [sorted[i].to ?? OPEN_END, sorted[j].to ?? OPEN_END].sort();
        out.push({ a: sorted[i].id, b: sorted[j].id, from, to: ends[0] === OPEN_END ? null : ends[0] });
      }
    }
  }
  return out;
}

/** Bản ghi có hiệu lực tại ngày (nếu nhiều bản chồng nhau là lỗi dữ liệu → ném lỗi, không chọn tuỳ tiện). */
export function activeOn<T extends DateRange & { id: string }>(items: T[], date: string): T | null {
  const hits = items.filter((r) => contains(r, date));
  if (hits.length > 1) throw new Error(`Nhiều bản hiệu lực chồng nhau tại ${date}: ${hits.map((h) => h.id).join(", ")}`);
  return hits[0] ?? null;
}

export interface Segment<T> {
  from: string;
  /** Exclusive. */
  to: string;
  item: T;
}

/**
 * Chia kỳ [periodFrom, periodToExclusive) thành các đoạn theo bản ghi hiệu lực (P04: thay lương giữa kỳ).
 * Ngày không có bản ghi nào hiệu lực không thuộc đoạn nào (ví dụ trước ngày vào làm).
 */
export function segmentPeriod<T extends DateRange & { id: string }>(periodFrom: string, periodToExclusive: string, items: T[]): Segment<T>[] {
  const overlapsFound = findOverlaps(items.filter((r) => overlaps(r, { from: periodFrom, to: periodToExclusive })));
  if (overlapsFound.length) throw new Error(`Bản ghi hiệu lực chồng nhau: ${overlapsFound.map((o) => `${o.a}/${o.b}`).join(", ")}`);
  const segs: Segment<T>[] = [];
  for (const it of [...items].sort((a, b) => a.from.localeCompare(b.from))) {
    const from = it.from > periodFrom ? it.from : periodFrom;
    const end = it.to ?? OPEN_END;
    const to = end < periodToExclusive ? end : periodToExclusive;
    if (from < to) segs.push({ from, to, item: it });
  }
  return segs;
}

/** Kỳ tháng YYYY-MM → [ngày đầu, ngày đầu tháng sau). */
export function monthRange(period: string): { from: string; to: string } {
  if (!/^\d{4}-\d{2}$/.test(period)) throw new Error(`Kỳ không hợp lệ: ${period}`);
  const [y, m] = period.split("-").map(Number);
  const from = `${period}-01`;
  const to = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { from, to };
}
