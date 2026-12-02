import type { Persistence } from '../core/store';
import type { BlobStore } from '../core/assets';
import type { Entity, ID, Op } from '../core/types';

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

/** Lưu thực thể + hàng đợi đồng bộ trong CÙNG một giao dịch IndexedDB. */
export class IdbPersistence implements Persistence {
  private db = open();
  async load() {
    const d = await this.db;
    const t = d.transaction(['entities', 'ops', 'meta'], 'readonly');
    const [entities, ops, metaArr] = await Promise.all([all<Entity>(t.objectStore('entities')), all<Op>(t.objectStore('ops')), all<Record<string, unknown>>(t.objectStore('meta'))]);
    if (!entities.length) return null;
    return { entities, ops, meta: metaArr[0] ?? {} };
  }
  async commit(entities: Entity[], ops: Op[], meta?: Record<string, unknown>) {
    const d = await this.db;
    const t = d.transaction(['entities', 'ops', 'meta'], 'readwrite');
    const es = t.objectStore('entities'); const os = t.objectStore('ops');
    for (const e of entities) es.put(e, e.id);
    for (const o of ops) { if (o.status === 'synced') os.delete(o.opId); else os.put(o, o.opId); }
    if (meta) t.objectStore('meta').put(meta, 'meta');
    await done(t);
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
  private cache = new Map<ID, string>();
  private sums = new Map<ID, string>();
  async put(id: ID, bytes: Uint8Array, mime: string) {
    const d = await this.db; const t = d.transaction('blobs', 'readwrite');
    t.objectStore('blobs').put({ bytes, mime }, id); await done(t);
  }
  async get(id: ID) {
    const d = await this.db;
    return new Promise<{ bytes: Uint8Array; mime: string } | undefined>((res, rej) => { const r = d.transaction('blobs').objectStore('blobs').get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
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
