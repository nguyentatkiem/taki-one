import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** JSON ổn định: sắp xếp khoá để cùng nội dung luôn cùng hash. bigint thành chuỗi. */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hashPayload(value: unknown): string {
  return sha256(stableStringify(value));
}

export function hmac(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** Che secret trong chuỗi log: token, mật khẩu, khoá API. */
export function redact(text: string): string {
  return text
    .replace(/(access_token|refresh_token|token|secret|password|api_key|authorization)(["'\s:=]+)([^"'\s,&}]+)/gi, "$1$2[REDACTED]")
    .replace(/\b(EAA[A-Za-z0-9]{10,}|ya29\.[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{10,})\b/g, "[REDACTED]");
}
