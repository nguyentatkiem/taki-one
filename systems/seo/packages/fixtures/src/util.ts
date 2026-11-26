/** Tiện ích dựng fixtures tất định (cùng seed → cùng dữ liệu). */
import { createHash } from "node:crypto";

export const DEMO_ANCHOR = "2026-11-29T02:30:00Z"; // 09:30 ngày 29/11/2026 giờ Việt Nam

export type Row = Record<string, unknown>;

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Danh sách ngày YYYY-MM-DD từ start (bao gồm), n ngày. */
export function days(start: string, n: number): string[] {
  const out: string[] = [];
  const t = Date.parse(`${start}T00:00:00Z`);
  for (let i = 0; i < n; i++) out.push(new Date(t + i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

/** Chia tổng nguyên thành n phần nguyên không âm, tổng đúng bằng total. */
export function distribute(total: number, n: number, r: () => number, jitter = 0.25, weights?: number[]): number[] {
  const w = Array.from({ length: n }, (_, i) => (weights?.[i] ?? 1) * (1 - jitter + r() * 2 * jitter));
  const s = w.reduce((a, b) => a + b, 0);
  const raw = w.map((x) => (x / s) * total);
  const out = raw.map((x) => Math.floor(x));
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest > 0; k = (k + 1) % n, rest--) out[order[k][1]]++;
  return out;
}

export function at(iso: string, addMinutes = 0): string {
  return new Date(Date.parse(iso) + addMinutes * 60_000).toISOString();
}

/** Mốc tương đối so với DEMO_ANCHOR (phút âm = quá khứ). */
export function ago(minutes: number): string {
  return at(DEMO_ANCHOR, -minutes);
}

export function hoursAgo(h: number): string {
  return ago(h * 60);
}

export function daysAgo(d: number): string {
  return ago(d * 1440);
}

export function sha(v: unknown): string {
  return `sha256:${createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex")}`;
}

export function pad(n: number, w = 3): string {
  return String(n).padStart(w, "0");
}

/** Nhãn thời gian ngày của tuần (Thứ Hai = 1) theo UTC, đủ dùng cho demo. */
export function weekday(d: string): number {
  return new Date(`${d}T00:00:00Z`).getUTCDay();
}
