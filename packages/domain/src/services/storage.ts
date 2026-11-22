import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Gốc repo: đường dẫn tương đối của STORAGE_DIR luôn tính từ đây, không phụ thuộc thư mục chạy tiến trình. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * Lưu trữ media cục bộ (thay được bằng object storage). File lớn không nằm trong SQL.
 * Media phục vụ qua URL có thời hạn, ký HMAC; không lộ đường dẫn hệ thống.
 */
export type StorageConfig = { dir: string; secret: string; publicBase?: string };

let cfg: StorageConfig | null = null;

export function configureStorage(c: StorageConfig) {
  cfg = { ...c, dir: isAbsolute(c.dir) ? c.dir : resolve(REPO_ROOT, c.dir) };
  mkdirSync(cfg.dir, { recursive: true });
}

function conf(): StorageConfig {
  if (!cfg) {
    configureStorage({ dir: process.env.STORAGE_DIR || './storage', secret: process.env.APP_SECRET || 'dev-only-secret' });
  }
  return cfg!;
}

export function storagePath(key: string): string {
  if (key.includes('..') || key.startsWith('/')) throw new Error('storage key không hợp lệ');
  return join(conf().dir, key);
}

export async function putObject(key: string, data: Buffer | string): Promise<{ key: string; checksum: string; size: number }> {
  const p = storagePath(key);
  mkdirSync(dirname(p), { recursive: true });
  const buf = typeof data === 'string' ? Buffer.from(data) : data;
  await writeFile(p, buf);
  return { key, checksum: createHash('sha256').update(buf).digest('hex'), size: buf.length };
}

export async function putFile(key: string, srcPath: string): Promise<{ key: string; checksum: string; size: number }> {
  const p = storagePath(key);
  mkdirSync(dirname(p), { recursive: true });
  await copyFile(srcPath, p);
  return { key, checksum: await checksumFile(p), size: statSync(p).size };
}

export async function getObject(key: string): Promise<Buffer> {
  return readFile(storagePath(key));
}

export function objectExists(key: string): boolean {
  try {
    return existsSync(storagePath(key));
  } catch {
    return false;
  }
}

export function objectStream(key: string, range?: { start: number; end: number }) {
  return createReadStream(storagePath(key), range);
}

export function objectSize(key: string): number {
  return statSync(storagePath(key)).size;
}

export async function checksumFile(path: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}

/** URL có thời hạn (mặc định 15 phút) gắn workspace để kiểm tra quyền khi tải. */
export function signedUrl(key: string, workspaceId: string, ttlSeconds = 900): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = sign(`${workspaceId}:${key}:${exp}`);
  return `/api/v1/media?key=${encodeURIComponent(key)}&ws=${workspaceId}&exp=${exp}&sig=${sig}`;
}

export function verifySignature(key: string, workspaceId: string, exp: number, sig: string): boolean {
  if (!exp || exp < Date.now() / 1000) return false;
  const expected = Buffer.from(sign(`${workspaceId}:${key}:${exp}`));
  const got = Buffer.from(sig || '');
  return expected.length === got.length && timingSafeEqual(expected, got);
}

function sign(s: string) {
  return createHmac('sha256', conf().secret).update(s).digest('hex').slice(0, 40);
}
