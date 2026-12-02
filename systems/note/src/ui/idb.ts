import type { Persistence } from '../core/store';
import type { BlobStore } from '../core/assets';
import type { Entity, ID, Op } from '../core/types';
import { seal, unseal, sealBytes, openBytes, isSealed } from '../core/vault';

const DB = 'taki-one-note';
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['entities', 'ops', 'meta', 'blobs']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const done = (t: IDBTransaction) => new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
const all = <T,>(s: IDBObjectStore) => new Promise<T[]>((res, rej) => { const r = s.getAll(); r.onsuccess = () => res(r.result as T[]); r.onerror = () => rej(r.error); });

const dec = async <T,>(key: CryptoKey | undefined, v: any): Promise<T> => {
  if (!isSealed(v)) return v as T;
  if (!key) throw new Error('Dữ liệu trên máy đang được mã hóa — cần mở khóa bằng PIN');
  return unseal<T>(key, v);
};
const enc = (key: CryptoKey | undefined, v: unknown) => (key ? seal(key, v) : Promise.resolve(v));

/**
 * Lưu thực thể + hàng đợi đồng bộ trong CÙNG một giao dịch IndexedDB.
 * Khi có khóa (F13 mã hóa trên máy): mỗi bản ghi được mã hóa AES-GCM trước khi mở giao dịch.
 */
export class IdbPersistence implements Persistence {
  private db = open();
  constructor(public key?: CryptoKey) {}
  async load() {
    const d = await this.db;
    const t = d.transaction(['entities', 'ops', 'meta'], 'readonly');
    const [rawE, rawO, metaArr] = await Promise.all([all<any>(t.objectStore('entities')), all<any>(t.objectStore('ops')), all<any>(t.objectStore('meta'))]);
    if (!rawE.length) return null;
    const entities = await Promise.all(rawE.map((e) => dec<Entity>(this.key, e)));
    const ops = await Promise.all(rawO.map((o) => dec<Op>(this.key, o)));
    return { entities, ops, meta: metaArr[0] ? await dec<Record<string, unknown>>(this.key, metaArr[0]) : {} };
  }
  async commit(entities: Entity[], ops: Op[], meta?: Record<string, unknown>) {
    // Mã hóa trước (bất đồng bộ), rồi mới mở giao dịch để giao dịch không tự đóng giữa chừng
    const es = await Promise.all(entities.map(async (e) => [e.id, await enc(this.key, e)] as const));
    const os = await Promise.all(ops.map(async (o) => [o, o.status === 'synced' ? null : await enc(this.key, o)] as const));
    const m = meta ? await enc(this.key, meta) : undefined;
    const d = await this.db;
    const t = d.transaction(['entities', 'ops', 'meta'], 'readwrite');
    for (const [id, v] of es) t.objectStore('entities').put(v, id);
    for (const [o, v] of os) { if (v === null) t.objectStore('ops').delete(o.opId); else t.objectStore('ops').put(v, o.opId); }
    if (m) t.objectStore('meta').put(m, 'meta');
    await done(t);
  }
  /** Đổi khóa mã hóa (bật/tắt/đổi): đọc toàn bộ bằng khóa cũ, ghi lại bằng khóa mới trong một giao dịch. */
  async rekey(newKey: CryptoKey | undefined) {
    const data = await this.load();
    this.key = newKey;
    if (!data) return;
    await this.commit(data.entities, data.ops.map((o) => ({ ...o })), data.meta);
  }
  async clear() {
    const d = await this.db;
    const t = d.transaction(['entities', 'ops', 'meta', 'blobs'], 'readwrite');
    for (const s of ['entities', 'ops', 'meta', 'blobs']) t.objectStore(s).clear();
    await done(t);
  }
}

export class IdbBlobStore implements BlobStore {
  private db = open();
  constructor(public key?: CryptoKey) {}
  private cache = new Map<ID, string>();
  private sums = new Map<ID, string>();
  async put(id: ID, bytes: Uint8Array, mime: string) {
    const v = this.key ? { mime, sealed: await sealBytes(this.key, bytes) } : { bytes, mime };
    const d = await this.db; const t = d.transaction('blobs', 'readwrite');
    t.objectStore('blobs').put(v, id); await done(t);
  }
  private async raw(id: ID) {
    const d = await this.db;
    return new Promise<any>((res, rej) => { const r = d.transaction('blobs').objectStore('blobs').get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async get(id: ID) {
    const v = await this.raw(id);
    if (!v) return undefined;
    if (v.sealed) { if (!this.key) throw new Error('Tệp đang được mã hóa — cần mở khóa'); return { bytes: await openBytes(this.key, v.sealed), mime: v.mime as string }; }
    return v as { bytes: Uint8Array; mime: string };
  }
  /** Mã hóa lại toàn bộ tệp bằng khóa mới (hoặc giải mã khi tắt). */
  async rekey(newKey: CryptoKey | undefined) {
    const ids = await this.keys();
    const items: [ID, { bytes: Uint8Array; mime: string }][] = [];
    for (const id of ids) { const b = await this.get(id); if (b) items.push([id, b]); }
    this.key = newKey;
    for (const [id, b] of items) await this.put(id, b.bytes, b.mime);
  }
  async delete(id: ID) { const d = await this.db; const t = d.transaction('blobs', 'readwrite'); t.objectStore('blobs').delete(id); await done(t); this.cache.delete(id); }
  async keys() { const d = await this.db; return new Promise<ID[]>((res) => { const r = d.transaction('blobs').objectStore('blobs').getAllKeys(); r.onsuccess = () => res(r.result as ID[]); }); }
  /** Bỏ URL đệm khi nội dung tệp đổi (thay tệp, khôi phục phiên bản). */
  forget(id: ID) { const u = this.cache.get(id); if (u) URL.revokeObjectURL(u); this.cache.delete(id); }
  /** URL hiển thị (đã kiểm quyền ở tầng gọi). */
  async url(id: ID, version?: string) {
    if (this.cache.has(id) && (version === undefined || this.sums.get(id) === version)) return this.cache.get(id)!;
    if (this.cache.has(id)) this.forget(id);
    if (version !== undefined) this.sums.set(id, version);
    const b = await this.get(id);
    if (!b) return undefined;
    const u = URL.createObjectURL(new Blob([b.bytes], { type: b.mime }));
    this.cache.set(id, u);
    return u;
  }
}
