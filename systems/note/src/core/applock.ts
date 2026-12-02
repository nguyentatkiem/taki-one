// Khóa ứng dụng bằng PIN (theo thiết bị). PIN băm PBKDF2-SHA256 + muối ngẫu nhiên; không lưu PIN gốc.
import type { VaultConfig } from './vault';
export interface LockConfig { salt: string; hash: string; iterations: number; idleMinutes: number; /** Mã hóa dữ liệu trên máy bằng PIN. */ vault?: VaultConfig; /** Xác thực 2 lớp khi mở khóa (TOTP). */ totp?: { secret: string; lastStep?: number } }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((h) => parseInt(h, 16)));

export async function hashPin(pin: string, salt?: string, iterations = 150_000): Promise<LockConfig> {
  if (!/^\d{4,8}$/.test(pin)) throw new Error('PIN gồm 4–8 chữ số');
  const s = salt ?? hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(s), iterations }, key, 256);
  return { salt: s, hash: hex(bits), iterations, idleMinutes: 5 };
}

export async function verifyPin(pin: string, cfg: LockConfig): Promise<boolean> {
  if (!/^\d{4,8}$/.test(pin)) return false;
  const h = await hashPin(pin, cfg.salt, cfg.iterations);
  // So sánh hằng thời gian
  let d = 0; for (let i = 0; i < h.hash.length; i++) d |= h.hash.charCodeAt(i) ^ cfg.hash.charCodeAt(i);
  return d === 0 && h.hash.length === cfg.hash.length;
}

/** Chậm dần sau các lần sai: 0,0,0,5s,15s,30s,60s… */
export function lockoutMs(failures: number) { return failures < 3 ? 0 : [5, 15, 30, 60, 120, 300][Math.min(5, failures - 3)] * 1000; }
