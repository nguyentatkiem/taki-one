/** Tiện ích dựng fixtures tất định (cùng seed → cùng dữ liệu). Toàn bộ là dữ liệu giả định, không phải nhân sự thật. */
import { createHash } from "node:crypto";
import { stableStringify } from "@taki/domain/hash";

/** 10:00 thứ Ba 24/11/2026 giờ Việt Nam. Bộ DEMO-A as_of 24/11/2026 (demo_fixture.json). */
export const DEMO_ANCHOR = "2026-11-24T03:00:00.000Z";
export const DEMO_TODAY = "2026-11-24";
export const TZ = "Asia/Ho_Chi_Minh";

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

export function pick<T>(r: () => number, arr: readonly T[]): T {
  return arr[Math.floor(r() * arr.length) % arr.length];
}

export function int(r: () => number, lo: number, hi: number): number {
  return lo + Math.floor(r() * (hi - lo + 1));
}

export function at(iso: string, addMinutes = 0): string {
  return new Date(Date.parse(iso) + addMinutes * 60_000).toISOString();
}

/** Mốc tương đối so với DEMO_ANCHOR (phút âm = quá khứ). */
export function ago(minutes: number): string {
  return at(DEMO_ANCHOR, -minutes);
}

export function daysAgo(d: number): string {
  return ago(d * 1440);
}

/** Giờ địa phương VN → ISO UTC. */
export function vn(date: string, hhmm = "09:00"): string {
  return new Date(`${date}T${hhmm}:00+07:00`).toISOString();
}

/** Cùng cách tính với contentHash của máy chủ (khoá sắp xếp ổn định) để hash mẫu kiểm lại được. */
export function sha(v: unknown): string {
  return `sha256:${createHash("sha256").update(typeof v === "string" ? v : stableStringify(v)).digest("hex")}`;
}

export function shortHash(v: unknown, n = 12): string {
  return createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex").slice(0, n);
}

export function pad(n: number, w = 3): string {
  return String(n).padStart(w, "0");
}

/** Chuỗi tìm kiếm đã bỏ dấu (khớp fold() của @taki/domain). */
export { searchText, fold } from "@taki/domain";
