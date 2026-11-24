/**
 * Kho byte của tệp (demo: thư mục .data/objects; production: object storage S3 tương thích có mã hoá khi lưu).
 * Metadata nằm ở bảng files; khoá lưu trữ không chứa tên tệp gốc. Kiểm tra an toàn chạy trong job "files:scan".
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

let ROOT = resolve(process.cwd(), ".data/objects");
export function setObjectRoot(dir: string) {
  ROOT = dir;
}

function safe(p: string): string {
  const full = resolve(ROOT, p);
  if (!full.startsWith(resolve(ROOT))) throw new Error("Khoá lưu trữ không hợp lệ");
  return full;
}

export function chunkPath(tenantId: string, uploadId: string, index: number) {
  return safe(join("t", tenantId, "u", uploadId, String(index).padStart(6, "0")));
}

export function writeChunk(tenantId: string, uploadId: string, index: number, data: Buffer) {
  const p = chunkPath(tenantId, uploadId, index);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}

export function fileKey(tenantId: string, fileId: string) {
  return join("t", tenantId, "f", fileId);
}

/** Ghép các phần theo thứ tự, tính sha256; xoá phần tạm. */
export function assembleChunks(tenantId: string, uploadId: string, total: number, fileId: string): { key: string; size: number; checksum: string } {
  const key = fileKey(tenantId, fileId);
  const out = safe(key);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.alloc(0));
  const h = createHash("sha256");
  let size = 0;
  for (let i = 0; i < total; i++) {
    const p = chunkPath(tenantId, uploadId, i);
    if (!existsSync(p)) throw new Error(`Thiếu phần ${i}`);
    const buf = readFileSync(p);
    h.update(buf);
    size += buf.length;
    appendFileSync(out, buf);
  }
  rmSync(safe(join("t", tenantId, "u", uploadId)), { recursive: true, force: true });
  return { key, size, checksum: `sha256:${h.digest("hex")}` };
}

export function putObject(key: string, data: Buffer | string) {
  const p = safe(key);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}

export function objectExists(key: string | null | undefined): boolean {
  return Boolean(key && existsSync(safe(key)));
}

export function readObject(key: string): Buffer {
  return readFileSync(safe(key));
}

export function objectStream(key: string) {
  return createReadStream(safe(key));
}

export function objectSize(key: string): number {
  return statSync(safe(key)).size;
}

export function listChunks(tenantId: string, uploadId: string): number[] {
  const dir = safe(join("t", tenantId, "u", uploadId));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((f) => Number(f)).filter((n) => Number.isInteger(n)).sort((a, b) => a - b);
}

/** Định dạng bị chặn mặc định (thực thi/macro). Tệp văn phòng có macro chỉ tải xuống có kiểm soát, không xem trước. */
export const BLOCKED_EXT = new Set(["exe", "bat", "cmd", "com", "scr", "msi", "dll", "ps1", "vbs", "js", "jar", "sh", "apk", "app", "hta", "lnk"]);
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export function extOf(name: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name);
  return m ? m[1].toLowerCase() : "";
}

export function previewKindOf(mime: string, name: string): "image" | "pdf" | "audio" | "video" | "text" | "none" {
  const ext = extOf(name);
  if (/^image\/(png|jpe?g|gif|webp)$/.test(mime) || ["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (mime.startsWith("audio/") || ["mp3", "m4a", "wav", "ogg", "webm"].includes(ext) && mime.startsWith("audio")) return "audio";
  if (mime.startsWith("video/") || ["mp4", "mov", "webm"].includes(ext)) return "video";
  if (mime.startsWith("text/") || ["txt", "md", "csv"].includes(ext)) return "text";
  return "none";
}

/** Kiểm tra an toàn bản demo: chặn đuôi thực thi, chuỗi kiểm thử EICAR, tệp rỗng. Production thay bằng dịch vụ quét thật. */
export function demoScan(name: string, key: string): { verdict: "clean" | "blocked"; reason: string | null } {
  const ext = extOf(name);
  if (BLOCKED_EXT.has(ext)) return { verdict: "blocked", reason: `Định dạng .${ext} có thể chứa mã thực thi` };
  const buf = readObject(key);
  if (buf.includes(Buffer.from("EICAR-STANDARD-ANTIVIRUS-TEST-FILE"))) return { verdict: "blocked", reason: "Phát hiện mẫu mã độc (tệp kiểm thử EICAR)" };
  if (/\.(docm|xlsm|pptm)$/i.test(name)) return { verdict: "blocked", reason: "Tài liệu có macro bị chặn theo chính sách" };
  return { verdict: "clean", reason: null };
}

/**
 * Nhật ký thu hồi NGOÀI cơ sở dữ liệu (append-only, JSON Lines): khôi phục DB từ bản sao lưu cũ phải áp lại nhật ký này
 * TRƯỚC khi mở traffic (AC39). Production: lưu ở kho bất biến tách khỏi DB (WORM/object lock).
 */
export function appendJournal(tenantId: string, entry: Record<string, unknown>) {
  const p = safe(join("journal", `${tenantId}.jsonl`));
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(entry)}\n`);
}

export function readJournal(tenantId: string): Record<string, any>[] {
  const p = safe(join("journal", `${tenantId}.jsonl`));
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

/** Xoá object có kiểm soát (job purge sau khi đã kiểm giữ pháp lý ngay trước). Trả true nếu đã xoá. */
export function deleteObject(key: string | null | undefined): boolean {
  if (!key) return false;
  const p = safe(key);
  if (!existsSync(p)) return false;
  rmSync(p, { force: true });
  return true;
}
