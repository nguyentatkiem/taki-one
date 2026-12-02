// Mã hóa dữ liệu trên máy (F13): khóa dữ liệu ngẫu nhiên (DEK, AES-256-GCM) được bọc bằng khóa dẫn xuất từ PIN
// (PBKDF2-SHA256). Đổi PIN chỉ bọc lại DEK, không phải mã hóa lại toàn bộ dữ liệu. Không lưu PIN hay DEK dạng rõ.
export interface VaultConfig { salt: string; iterations: number; wrapped: string; v: 1 }
export interface Sealed { __enc: 1; iv: string; ct: string }

const b64 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function kek(pin: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function wrap(pin: string, dek: Uint8Array, iterations: number): Promise<VaultConfig> {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kek(pin, salt, iterations), dek));
  return { v: 1, salt: b64(salt), iterations, wrapped: b64(iv) + '.' + b64(ct) };
}
const importDek = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function createVault(pin: string, iterations = 210_000) {
  const dek = crypto.getRandomValues(new Uint8Array(32));
  return { config: await wrap(pin, dek, iterations), key: await importDek(dek), raw: dek };
}
/** Mở kho bằng PIN; sai PIN → null (AES-GCM xác thực thất bại). */
export async function openVault(pin: string, cfg: VaultConfig) {
  const [iv, ct] = cfg.wrapped.split('.').map(unb64);
  try {
    const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await kek(pin, unb64(cfg.salt), cfg.iterations), ct));
    return { key: await importDek(raw), raw };
  } catch { return null; }
}
export async function rewrapVault(raw: Uint8Array, newPin: string, iterations = 210_000) { return wrap(newPin, raw, iterations); }

export async function sealBytes(key: CryptoKey, data: Uint8Array): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { __enc: 1, iv: b64(iv), ct: b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data))) };
}
export async function openBytes(key: CryptoKey, s: Sealed) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) }, key, unb64(s.ct))); }
export const seal = (key: CryptoKey, v: unknown) => sealBytes(key, new TextEncoder().encode(JSON.stringify(v)));
export const unseal = async <T,>(key: CryptoKey, s: Sealed): Promise<T> => JSON.parse(new TextDecoder().decode(await openBytes(key, s)));
export const isSealed = (v: unknown): v is Sealed => !!v && typeof v === 'object' && (v as any).__enc === 1;
