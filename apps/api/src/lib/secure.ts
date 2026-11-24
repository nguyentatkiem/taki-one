/**
 * Mã hoá số tài khoản nhận tiền (AES-256-GCM) và fingerprint cho audit (đặc tả mục 10).
 * UI chỉ thấy đuôi 4 số + tên người thụ hưởng; log/audit chỉ chứa fingerprint. Khoá lấy từ config.payoutProfileKey (kho bí mật ở live).
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

function key(secret: string): Buffer {
  return createHash("sha256").update(`payout-profile:${secret}`).digest();
}

export function encryptAccount(secret: string, accountNumber: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret), iv);
  const enc = Buffer.concat([c.update(accountNumber, "utf8"), c.final()]);
  return `enc:v1:${iv.toString("base64url")}:${c.getAuthTag().toString("base64url")}:${enc.toString("base64url")}`;
}

/** Chỉ dùng khi gửi lệnh chi sang App 05 (adapter); không bao giờ trả về giao diện. */
export function decryptAccount(secret: string, cipher: string): string | null {
  const parts = cipher.split(":");
  if (parts.length !== 5 || parts[0] !== "enc" || parts[1] !== "v1") return null;
  const d = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(parts[2], "base64url"));
  d.setAuthTag(Buffer.from(parts[3], "base64url"));
  return Buffer.concat([d.update(Buffer.from(parts[4], "base64url")), d.final()]).toString("utf8");
}

export function accountFingerprint(secret: string, accountNumber: string): string {
  return `fp:${createHmac("sha256", key(secret)).update(accountNumber.replace(/\s/g, "")).digest("hex").slice(0, 24)}`;
}
