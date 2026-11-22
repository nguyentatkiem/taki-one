/** Tiện ích sinh dữ liệu xác định (tái tạo được, không gọi mạng). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bọc giá trị jsonb để bộ nạp biết serialize. */
export interface JsonValue { __json: unknown }
export const J = (v: unknown): JsonValue => ({ __json: v });

/** Chia một tổng số nguyên theo trọng số, tổng các phần luôn đúng bằng tổng (largest remainder). */
export function splitInt(total: bigint, weights: number[]): bigint[] {
  const s = weights.reduce((a, b) => a + b, 0);
  if (s <= 0 || weights.length === 0) return weights.map(() => 0n);
  const scale = 1_000_000n;
  const raw = weights.map((w) => (total * BigInt(Math.round((w / s) * 1_000_000))) / scale);
  let rem = total - raw.reduce((a, b) => a + b, 0n);
  const order = weights.map((w, i) => ({ i, frac: (w / s) * Number(total) - Number(raw[i]) })).sort((a, b) => b.frac - a.frac);
  let k = 0;
  while (rem !== 0n && order.length) {
    const idx = order[k % order.length].i;
    if (rem > 0n) { raw[idx] += 1n; rem -= 1n; } else if (raw[idx] > 0n) { raw[idx] -= 1n; rem += 1n; }
    k++;
  }
  return raw;
}

export function dateRange(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  while (d <= e) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Thời điểm UTC của một giờ địa phương Việt Nam (UTC+7) trong ngày. */
export function vnTime(date: string, hour: number, minute = 0): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCHours(hour - 7, minute, 0, 0);
  return d.toISOString();
}

export function addHours(iso: string, h: number): string {
  return new Date(new Date(iso).getTime() + h * 3_600_000).toISOString();
}

export function addDays(iso: string, d: number): string {
  return addHours(iso, d * 24);
}
