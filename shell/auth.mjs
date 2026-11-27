/**
 * Xác thực của vỏ TAKI ONE: mã 2 lớp TOTP (chuẩn RFC 6238, dùng được với Google Authenticator, 1Password…)
 * và kho phiên lưu ra file (chỉ lưu băm của mã phiên) để khởi động lại vỏ không làm mọi người bị đăng xuất.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { readJsonFile, writeJsonFile } from "./store.mjs";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0, val = 0; const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export function totpSecret() { return base32(randomBytes(20)); }
export function totpCode(secret, t = Date.now(), step = 30) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(t / 1000 / step)));
  const h = createHmac("sha1", unbase32(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}
/** Chấp nhận lệch ±1 bước (30 giây) cho đồng hồ điện thoại. */
export function verifyTotp(secret, code, t = Date.now()) {
  const c = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c) || !secret) return false;
  return [-1, 0, 1].some((d) => { const a = Buffer.from(totpCode(secret, t + d * 30_000)), b = Buffer.from(c); return timingSafeEqual(a, b); });
}
export const otpauthUrl = (secret, email) => `otpauth://totp/${encodeURIComponent(`TAKI ONE:${email}`)}?secret=${secret}&issuer=${encodeURIComponent("TAKI ONE")}&period=30&digits=6`;

/** Kho phiên: Map trong bộ nhớ, ghi ra .data/sessions.json theo khoá băm SHA-256 của mã phiên. */
export function createSessionStore(dataDir) {
  const FILE = join(dataDir, "sessions.json");
  const key = (sid) => createHash("sha256").update(sid).digest("hex");
  const map = new Map(Object.entries(readJsonFile(FILE, {})).filter(([, v]) => v.expiresAt > Date.now()));
  let timer = null;
  const persist = () => { clearTimeout(timer); timer = setTimeout(() => writeJsonFile(FILE, Object.fromEntries([...map].filter(([, v]) => v.expiresAt > Date.now()))), 200); };
  return {
    get: (sid) => map.get(key(sid)),
    set: (sid, v) => { map.set(key(sid), v); persist(); },
    delete: (sid) => { map.delete(key(sid)); persist(); },
    /** Đăng xuất mọi phiên của một người (khi khoá tài khoản hoặc đổi mật khẩu). */
    dropUser: (email) => { for (const [k, v] of map) if (v.email === email) map.delete(k); persist(); },
    flush: () => { clearTimeout(timer); writeJsonFile(FILE, Object.fromEntries(map)); }
  };
}
