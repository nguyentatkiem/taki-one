// Xác thực 2 lớp bằng mã một lần theo thời gian (TOTP, RFC 6238) — tương thích Google Authenticator, Authy, 1Password…
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(b: Uint8Array) {
  let bits = 0, v = 0, out = '';
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(v << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string) {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  const out: number[] = []; let bits = 0, v = 0;
  for (const c of clean) { const i = B32.indexOf(c); if (i < 0) throw new Error('Khóa bí mật không hợp lệ'); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
export function newTotpSecret() { return base32Encode(crypto.getRandomValues(new Uint8Array(20))); }

export async function hotp(secret: Uint8Array, counter: number, digits = 6, hash: 'SHA-1' | 'SHA-256' = 'SHA-1') {
  const msg = new Uint8Array(8); let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash }, false, ['sign']);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
export const totp = (secretB32: string, now = Date.now(), step = 30, digits = 6) => hotp(base32Decode(secretB32), Math.floor(now / 1000 / step), digits);

/** Kiểm mã, chấp nhận lệch ±1 bước (đồng hồ điện thoại lệch). Trả bước đã khớp để chống dùng lại. */
export async function verifyTotp(secretB32: string, code: string, now = Date.now(), lastStep = -1): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) { const s = step + d; if (s <= lastStep) continue; if ((await hotp(base32Decode(secretB32), s)) === code) return s; }
  return null;
}
export const otpauthUri = (secretB32: string, account: string, issuer = 'TAKI ONE NOTE') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
