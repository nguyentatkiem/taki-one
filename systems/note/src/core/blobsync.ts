// Đồng bộ tệp tách khỏi đồng bộ nội dung: tải lên theo đoạn (tiếp tục được), kiểm checksum, retry có giới hạn.
import type { Store } from './store';
import type { BlobStore } from './assets';
import type { ID } from './types';
import { sha256 } from './util';

export interface BlobTransport {
  status(id: ID): Promise<{ complete: boolean; uploaded: number }>;
  putChunk(id: ID, offset: number, total: number, checksum: string, bytes: Uint8Array): Promise<{ complete?: boolean; uploaded?: number; conflictAt?: number }>;
  get(id: ID): Promise<Uint8Array | undefined>;
}

/** Bộ nhận tệp trong bộ nhớ (máy chủ demo trong tab, kiểm thử). Cùng hợp đồng với /api/blobs trên server. */
export class MemoryBlobServer implements BlobTransport {
  parts = new Map<ID, Uint8Array>();
  done = new Map<ID, Uint8Array>();
  failNext = 0; // giả lập đứt mạng
  async status(id: ID) { return this.done.has(id) ? { complete: true, uploaded: this.done.get(id)!.length } : { complete: false, uploaded: this.parts.get(id)?.length ?? 0 }; }
  async putChunk(id: ID, offset: number, total: number, checksum: string, bytes: Uint8Array) {
    if (this.failNext > 0) { this.failNext--; throw new Error('mất kết nối'); }
    if (this.done.has(id)) return { complete: true };
    const have = this.parts.get(id) ?? new Uint8Array(0);
    if (offset !== have.length) return { conflictAt: have.length };
    const next = new Uint8Array(have.length + bytes.length); next.set(have); next.set(bytes, have.length);
    if (next.length >= total) {
      this.parts.delete(id);
      if ((await sha256(next)) !== checksum) throw new Error('checksum không khớp');
      this.done.set(id, next);
      return { complete: true };
    }
    this.parts.set(id, next);
    return { uploaded: next.length };
  }
  async get(id: ID) { return this.done.get(id); }
}

export class HttpBlobTransport implements BlobTransport {
  constructor(public baseUrl: string, public token?: string) {}
  private h(extra: Record<string, string> = {}) { return { ...(this.token ? { authorization: 'Bearer ' + this.token } : {}), ...extra }; }
  async status(id: ID) { const r = await fetch(`${this.baseUrl}/api/blobs/${id}/status`, { headers: this.h() }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
  async putChunk(id: ID, offset: number, total: number, checksum: string, bytes: Uint8Array) {
    const r = await fetch(`${this.baseUrl}/api/blobs/${id}?offset=${offset}`, { method: 'PUT', headers: this.h({ 'x-total': String(total), 'x-checksum': checksum, 'content-type': 'application/octet-stream' }), body: bytes as any });
    if (r.status === 409) return { conflictAt: (await r.json()).uploaded };
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async get(id: ID) { const r = await fetch(`${this.baseUrl}/api/blobs/${id}`, { headers: this.h() }); if (r.status === 404) return undefined; if (!r.ok) throw new Error('HTTP ' + r.status); return new Uint8Array(await r.arrayBuffer()); }
}

export interface BlobSyncResult { uploaded: number; downloaded: number; failed: number; corrupt: number }

export async function syncBlobs(store: Store, blobs: BlobStore, bt: BlobTransport, workspaceId: ID, opts: { chunkSize?: number; maxAttempts?: number } = {}): Promise<BlobSyncResult> {
  const chunk = opts.chunkSize ?? 256 * 1024;
  const maxAttempts = opts.maxAttempts ?? 5;
  const res: BlobSyncResult = { uploaded: 0, downloaded: 0, failed: 0, corrupt: 0 };
  const assets = store.list('asset', (a) => a.workspaceId === workspaceId);
  const upload = async (key: string, bytes: Uint8Array, checksum: string) => {
    let { complete, uploaded } = await bt.status(key);
    while (!complete && uploaded < bytes.length) {
      const part = bytes.subarray(uploaded, Math.min(uploaded + chunk, bytes.length));
      const r = await bt.putChunk(key, uploaded, bytes.length, checksum, part);
      if (r.conflictAt !== undefined) { uploaded = r.conflictAt; continue; }
      if (r.complete) complete = true; else uploaded = r.uploaded ?? uploaded + part.length;
      store.meta['upload:' + key] = uploaded; // tiến độ giữ qua khởi động lại
    }
    delete store.meta['upload:' + key];
  };
  for (const a of assets) {
    const local = await blobs.get(a.id);
    const attemptsKey = 'blobAttempts:' + a.id;
    if (local && a.uploadState !== 'uploaded') {
      const attempts = Number(store.meta[attemptsKey] ?? 0);
      if (a.uploadState === 'failed' && attempts >= maxAttempts) { res.failed++; continue; }
      try {
        if (a.uploadState === 'local' || a.uploadState === 'failed') store.patch<'asset'>(a.id, { uploadState: 'pending' });
        await upload(a.id, local.bytes, a.checksum);
        store.patch<'asset'>(a.id, { uploadState: 'uploaded' });
        delete store.meta[attemptsKey];
        res.uploaded++;
      } catch {
        store.meta[attemptsKey] = attempts + 1;
        store.patch<'asset'>(a.id, { uploadState: 'failed' });
        res.failed++;
      }
    } else if (!local && a.uploadState === 'uploaded') {
      try {
        const bytes = await bt.get(a.id);
        if (!bytes) continue;
        if ((await sha256(bytes)) !== a.checksum) { res.corrupt++; continue; }
        await blobs.put(a.id, bytes, a.mime);
        res.downloaded++;
      } catch { res.failed++; }
    }
    // Phiên bản cũ của tệp: blob ở khóa riêng, đồng bộ như tệp thường
    for (const v of a.versions ?? []) {
      const vb = await blobs.get(v.blobKey);
      try {
        if (vb && !v.uploaded) {
          await upload(v.blobKey, vb.bytes, v.checksum);
          const cur = store.get(a.id, 'asset');
          if (cur) store.patch<'asset'>(a.id, { versions: (cur.versions ?? []).map((x) => x.n === v.n ? { ...x, uploaded: true } : x) });
          res.uploaded++;
        } else if (!vb && v.uploaded) {
          const bytes = await bt.get(v.blobKey);
          if (!bytes) continue;
          if ((await sha256(bytes)) !== v.checksum) { res.corrupt++; continue; }
          await blobs.put(v.blobKey, bytes, v.mime);
          res.downloaded++;
        }
      } catch { res.failed++; }
    }
  }
  store.flush();
  return res;
}

/** Thử lại thủ công: xóa bộ đếm lỗi để lượt đồng bộ sau tải lại. */
export function retryUpload(store: Store, assetId: ID) {
  delete store.meta['blobAttempts:' + assetId];
  store.patch<'asset'>(assetId, { uploadState: 'pending' });
}
