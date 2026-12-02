import { NoteApp, ValidationError, PermissionError } from './app';
import type { AnnotationShape, Asset, ID, OcrWord } from './types';
import { sha256, uid } from './util';
import { canRead } from './permissions';

export interface BlobStore {
  put(id: ID, bytes: Uint8Array, mime: string): Promise<void>;
  get(id: ID): Promise<{ bytes: Uint8Array; mime: string } | undefined>;
  delete(id: ID): Promise<void>;
  keys(): Promise<ID[]>;
}

export class MemoryBlobStore implements BlobStore {
  m = new Map<ID, { bytes: Uint8Array; mime: string }>();
  async put(id: ID, bytes: Uint8Array, mime: string) { this.m.set(id, { bytes, mime }); }
  async get(id: ID) { return this.m.get(id); }
  async delete(id: ID) { this.m.delete(id); }
  async keys() { return [...this.m.keys()]; }
}

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
const ALLOWED = /^(image\/(png|jpeg|gif|webp|svg\+xml)|application\/pdf|audio\/.*|video\/.*|text\/.*|application\/(json|zip|vnd\.openxmlformats.*|msword|vnd\.ms-excel|octet-stream))$/;

/** Kiểm định dạng theo nội dung (magic bytes), không tin phần mở rộng. */
export function sniffMime(bytes: Uint8Array, claimed: string): string {
  const b = bytes;
  const startsWith = (...sig: number[]) => sig.every((x, i) => b[i] === x);
  if (startsWith(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (startsWith(0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (startsWith(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  if (startsWith(0x50, 0x4b, 0x03, 0x04)) return claimed.includes('openxml') ? claimed : 'application/zip';
  if (claimed.startsWith('image/') && claimed !== 'image/svg+xml') return 'application/octet-stream'; // khai báo ảnh nhưng nội dung không phải ảnh
  return claimed || 'application/octet-stream';
}

export async function createAsset(app: NoteApp, blobs: BlobStore, opts: { bytes: Uint8Array; mime: string; name: string; ownerItemId?: ID | null; width?: number; height?: number; capture?: Asset['capture']; caption?: string }) {
  app.requireMember();
  if (opts.bytes.length > MAX_FILE_BYTES) throw new ValidationError(`Tệp vượt giới hạn ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  const mime = sniffMime(opts.bytes, opts.mime);
  if (!ALLOWED.test(mime)) throw new ValidationError('Định dạng tệp không được hỗ trợ: ' + mime);
  if (opts.ownerItemId) app.require(opts.ownerItemId, 'edit', 'tải tệp lên');
  const id = uid('ast');
  const checksum = await sha256(opts.bytes);
  try { await blobs.put(id, opts.bytes, mime); }
  catch (e: any) { throw new ValidationError('Lưu tệp thất bại: ' + (e?.message ?? e) + '. Hãy thử lại.'); }
  return app.store.create('asset', app.workspaceId, {
    id, name: opts.name, mime, size: opts.bytes.length, checksum, width: opts.width, height: opts.height, ownerItemId: opts.ownerItemId ?? null,
    uploadState: 'local', ocrStatus: mime.startsWith('image/') ? 'queued' : 'none', ocrWords: [], annotations: [], altText: '', caption: opts.caption ?? '', capture: opts.capture,
  });
}

/** Đọc blob có kiểm quyền (URL tệp đi theo quyền của item sở hữu). */
export async function readAssetBytes(app: NoteApp, blobs: BlobStore, assetId: ID) {
  const a = app.store.get(assetId, 'asset');
  if (!a) throw new ValidationError('Tệp không còn');
  if (a.ownerItemId ? !canRead(app.store, app.userId, a.ownerItemId) : a.createdBy !== app.userId && !app.store.list('inbox', (i) => i.ownerId === app.userId && i.assetIds.includes(assetId)).length) throw new PermissionError('Không có quyền xem tệp');
  const b = await blobs.get(assetId);
  if (!b) return { state: 'missing' as const, asset: a };
  const sum = await sha256(b.bytes);
  if (sum !== a.checksum) return { state: 'corrupt' as const, asset: a };
  return { state: 'ok' as const, asset: a, bytes: b.bytes, mime: b.mime };
}

export function assetUsages(app: NoteApp, assetId: ID) {
  const out: { itemId: ID; title: string; where: string }[] = [];
  for (const b of app.store.list('block', (b) => b.props.assetId === assetId)) { const p = app.store.get(b.pageId, 'item'); if (p && canRead(app.store, app.userId, p.id)) out.push({ itemId: p.id, title: p.title, where: 'Trang' }); }
  for (const o of app.store.list('boardObject', (o) => o.assetId === assetId)) { const p = app.store.get(o.boardId, 'item'); if (p && canRead(app.store, app.userId, p.id)) out.push({ itemId: p.id, title: p.title, where: 'Freeform' }); }
  for (const n of app.store.list('mapNode', (n) => n.assetId === assetId)) { const p = app.store.get(n.mapId, 'item'); if (p && canRead(app.store, app.userId, p.id)) out.push({ itemId: p.id, title: p.title, where: 'Mind Map' }); }
  return out;
}

// ---------- Chú thích (ảnh gốc bất biến) ----------
export function setAnnotations(app: NoteApp, assetId: ID, annotations: AnnotationShape[], extra: Partial<Pick<Asset, 'crop' | 'rotate' | 'altText' | 'caption'>> = {}) {
  const a = app.store.get(assetId, 'asset');
  if (!a) throw new ValidationError('Ảnh không còn');
  if (a.ownerItemId) app.require(a.ownerItemId, 'edit', 'chú thích ảnh'); else if (a.createdBy !== app.userId) throw new PermissionError();
  return app.store.patch<'asset'>(assetId, { annotations, ...extra });
}

// ---------- OCR ----------
export interface OcrEngine { name: string; recognize(bytes: Uint8Array, mime: string, langs: string[]): Promise<OcrWord[]> }

export async function processOcrQueue(app: NoteApp, blobs: BlobStore, engine: OcrEngine, limit = 5) {
  const queue = app.store.list('asset', (a) => a.workspaceId === app.workspaceId && (a.ocrStatus === 'queued'));
  let done = 0;
  for (const a of queue.slice(0, limit)) {
    app.store.patch<'asset'>(a.id, { ocrStatus: 'processing' });
    try {
      const b = await blobs.get(a.id);
      if (!b) throw new Error('Thiếu dữ liệu ảnh');
      const words = await engine.recognize(b.bytes, b.mime, ['vie', 'eng']);
      app.store.patch<'asset'>(a.id, { ocrStatus: 'done', ocrWords: words });
      done++;
    } catch (e: any) {
      app.store.patch<'asset'>(a.id, { ocrStatus: 'failed' });
    }
  }
  return done;
}

export function retryOcr(app: NoteApp, assetId: ID) { app.store.patch<'asset'>(assetId, { ocrStatus: 'queued' }); }
export function editOcrText(app: NoteApp, assetId: ID, text: string) { setAnnotationsGuard(app, assetId); app.store.patch<'asset'>(assetId, { ocrTextEdited: text }); }
function setAnnotationsGuard(app: NoteApp, assetId: ID) { const a = app.store.get(assetId, 'asset'); if (a?.ownerItemId) app.require(a.ownerItemId, 'edit', 'sửa OCR'); }
export function ocrText(a: Asset) { return a.ocrTextEdited ?? a.ocrWords.map((w) => w.text).join(' '); }

// ---------- Che thông tin & xuất ----------
type Rect = { x: number; y: number; w: number; h: number };
const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Áp che đặc lên buffer RGBA (dùng cho xuất raster đã gộp lớp). */
export function applyRedactionToPixels(px: Uint8ClampedArray | Uint8Array, width: number, height: number, rects: Rect[]) {
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(width, Math.ceil(r.x + r.w)), y1 = Math.min(height, Math.ceil(r.y + r.h));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * width + x) * 4; px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255; }
  }
  return px;
}

/**
 * Tạo bản thể hiện đã che để chia sẻ: chỉ chứa raster đã gộp (do renderer cung cấp),
 * bỏ chữ OCR vùng che, không mang ảnh gốc/thumbnail/metadata chụp.
 */
export async function createRedactedExport(app: NoteApp, blobs: BlobStore, assetId: ID, flattenedPng: Uint8Array, width: number, height: number) {
  const a = app.store.get(assetId, 'asset');
  if (!a) throw new ValidationError('Ảnh không còn');
  if (a.ownerItemId) app.require(a.ownerItemId, 'view', 'xuất ảnh');
  const redacts = a.annotations.filter((s) => s.t === 'redact' || s.t === 'blur') as unknown as Rect[];
  const keptWords = a.ocrWords.filter((w) => !redacts.some((r) => intersects(w, r)));
  const id = uid('ast');
  await blobs.put(id, flattenedPng, 'image/png');
  return app.store.create('asset', app.workspaceId, {
    id, name: a.name.replace(/\.[^.]+$/, '') + '-da-che.png', mime: 'image/png', size: flattenedPng.length, checksum: await sha256(flattenedPng), width, height,
    ownerItemId: a.ownerItemId, uploadState: 'local', ocrStatus: keptWords.length ? 'done' : 'none', ocrWords: keptWords, annotations: [], altText: a.altText, caption: a.caption,
    derivedFrom: undefined, redacted: true,
  });
}

/** Kiểm gói xuất đã che: không chứa văn bản bị che, ảnh gốc hay metadata nhạy cảm. */
export function auditRedactedPackage(pkg: { files: { name: string; bytes: Uint8Array }[]; manifest: any }, secrets: string[], originalChecksum: string) {
  const problems: string[] = [];
  const dec = new TextDecoder('utf-8', { fatal: false });
  for (const f of pkg.files) {
    const text = dec.decode(f.bytes);
    for (const s of secrets) if (s && text.includes(s)) problems.push(`${f.name} chứa chuỗi bị che`);
    if (/exif|xmp|tEXt|iTXt/i.test(text.slice(0, 4096)) && f.name.endsWith('.png')) problems.push(`${f.name} còn metadata`);
  }
  const m = JSON.stringify(pkg.manifest);
  for (const s of secrets) if (m.includes(s)) problems.push('manifest chứa chuỗi bị che');
  if (m.includes(originalChecksum)) problems.push('manifest tham chiếu ảnh gốc');
  return problems;
}
