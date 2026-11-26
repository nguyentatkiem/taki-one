/**
 * Đồng hồ. Demo dùng mốc cố định + thời gian thực đã trôi kể từ lúc khởi động,
 * để bộ dữ liệu minh hoạ tái tạo được mà hạn duyệt, cooldown vẫn chạy đúng.
 */
export interface Clock {
  now(): Date;
  nowIso(): string;
}

export function systemClock(): Clock {
  return { now: () => new Date(), nowIso: () => new Date().toISOString() };
}

export function anchoredClock(anchorIso: string, startedAt = Date.now()): Clock {
  const anchor = new Date(anchorIso).getTime();
  const now = () => new Date(anchor + (Date.now() - startedAt));
  return { now, nowIso: () => now().toISOString() };
}

export function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso), nowIso: () => new Date(iso).toISOString() };
}

/** Giờ địa phương 0..23 theo timezone. */
export function localHour(d: Date, timeZone = "Asia/Ho_Chi_Minh"): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hour12: false }).format(d)) % 24;
}
