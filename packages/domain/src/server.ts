/**
 * Tiện ích chỉ chạy ở máy chủ (node:crypto): hash nội dung hợp đồng/đơn, chữ ký webhook, fingerprint sao kê, hash token cổng khách.
 * Import bằng "@taki/domain/server". Web KHÔNG import file này.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { stableStringify } from "./hash";
import { fold } from "./text";

/** Hash nội dung chuẩn hoá (khoá sắp xếp) → "sha256:<hex>". Duyệt gắn đúng hash này (AC07, AC11). */
export function contentHash(value: unknown): string {
  return `sha256:${createHash("sha256").update(stableStringify(value)).digest("hex")}`;
}

/** Hash byte của tệp (bản ký) → "sha256:<hex>" (AC12). */
export function fileHash(bytes: Buffer | string): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * Chữ ký webhook mô phỏng theo kiểu phổ biến: HMAC-SHA256 trên "<timestamp>.<raw body>", header "t=<ts>,v1=<hex>".
 * Adapter thật phải theo tài liệu chính thức của nhà cung cấp đã chọn (đặc tả mục 15); đây không phải API của bên thứ ba.
 */
export function signWebhook(secret: string, rawBody: string, timestampSec: number): string {
  const sig = createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex");
  return `t=${timestampSec},v1=${sig}`;
}

export function verifyWebhook(secret: string, rawBody: string, header: string | undefined | null, nowSec: number, toleranceSec = 300): { ok: boolean; reason: string | null; timestamp: number | null } {
  if (!header) return { ok: false, reason: "missing_signature", timestamp: null };
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const ts = Number(parts.t);
  if (!Number.isFinite(ts)) return { ok: false, reason: "bad_timestamp", timestamp: null };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, reason: "timestamp_out_of_tolerance", timestamp: ts };
  const expected = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  const got = String(parts.v1 ?? "");
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "signature_mismatch", timestamp: ts };
  return { ok: true, reason: null, timestamp: ts };
}

/**
 * Fingerprint giao dịch sao kê khi nguồn thiếu ID (mục 9): có namespace (ngân hàng + tài khoản), ngày, số tiền, nội dung chuẩn hoá
 * và số thứ tự xuất hiện trong ngày để KHÔNG gộp mù hai giao dịch cùng số tiền/ngày. Va chạm đưa vào hàng kiểm tra.
 */
export function statementFingerprint(input: { namespace: string; account: string; date: string; amount: string; description: string; occurrence: number }): string {
  const norm = fold(input.description).replace(/\s+/g, " ").trim();
  return `fp:${createHash("sha256").update([input.namespace, input.account, input.date, input.amount, norm, String(input.occurrence)].join("|")).digest("hex").slice(0, 40)}`;
}

/** Token magic link cổng khách: trả token cho người nhận, chỉ lưu hash (mục 11). */
export function newPortalToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: tokenHash(token) };
}

export function tokenHash(token: string): string {
  return `sha256:${createHash("sha256").update(token).digest("hex")}`;
}

/** URL ký ngắn hạn cho tải tài liệu: chữ ký HMAC trên (object, người dùng, hạn). Quyền vẫn kiểm tra lại lúc tải. */
export function signUrl(secret: string, objectId: string, subject: string, expiresAtSec: number): string {
  return createHmac("sha256", secret).update(`${objectId}|${subject}|${expiresAtSec}`).digest("base64url");
}

export function verifySignedUrl(secret: string, objectId: string, subject: string, expiresAtSec: number, sig: string, nowSec: number): boolean {
  if (nowSec > expiresAtSec) return false;
  const expected = signUrl(secret, objectId, subject, expiresAtSec);
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}
