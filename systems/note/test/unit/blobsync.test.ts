import { it, expect, afterAll } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { createAsset, MemoryBlobStore } from '../../src/core/assets';
import { insertCapturedAssets } from '../../src/core/pages';
import { MemoryBlobServer, HttpBlobTransport, syncBlobs, retryUpload } from '../../src/core/blobsync';
import { SyncServer, LocalTransport, applySyncBatch } from '../../src/core/sync';
import { createApp } from '../../server/app';

const big = (n: number) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47]); for (let i = 4; i < n; i++) b[i] = (i * 31) % 251; return b; };

it('F12/F05: tải lên theo đoạn, đứt giữa chừng rồi tiếp tục, thiết bị khác tải về đúng checksum', async () => {
  const sA = new Store(new MemoryPersistence()); const app = seedDemo(sA); const blobsA = new MemoryBlobStore();
  const a = await createAsset(app, blobsA, { bytes: big(700_000), mime: 'image/png', name: 'lon.png' });
  insertCapturedAssets(app, { workspaceId: DEMO.ws, pageId: DEMO.page }, [a.id]);
  const bs = new MemoryBlobServer();
  // Đoạn thứ 2 gặp lỗi mạng
  let calls = 0; const orig = bs.putChunk.bind(bs);
  bs.putChunk = async (...args: Parameters<typeof orig>) => { if (++calls === 2) throw new Error('mất kết nối'); return orig(...args); };
  const r1 = await syncBlobs(sA, blobsA, bs, DEMO.ws, { chunkSize: 256 * 1024 });
  expect(r1.failed).toBe(1);
  expect(sA.get(a.id, 'asset')!.uploadState).toBe('failed');
  expect((await bs.status(a.id)).uploaded).toBe(256 * 1024); // đoạn đầu được giữ
  const r2 = await syncBlobs(sA, blobsA, bs, DEMO.ws, { chunkSize: 256 * 1024 });
  expect(r2.uploaded).toBe(1);
  expect(calls).toBe(4); // 1 thành công + 1 lỗi + 2 đoạn còn lại (không gửi lại đoạn đầu)
  expect(sA.get(a.id, 'asset')!.uploadState).toBe('uploaded');
  // Thiết bị B: đồng bộ nội dung rồi tải tệp về
  const server = new SyncServer();
  await applySyncBatch(sA, new LocalTransport(server), DEMO.ws);
  const sB = new Store(new MemoryPersistence()); sB.deviceId = 'B'; const blobsB = new MemoryBlobStore();
  await applySyncBatch(sB, new LocalTransport(server), DEMO.ws);
  const r3 = await syncBlobs(sB, blobsB, bs, DEMO.ws);
  expect(r3.downloaded).toBe(1);
  expect((await blobsB.get(a.id))!.bytes.length).toBe(700_000);
  // Tệp hỏng trên máy chủ bị phát hiện
  bs.done.set(a.id, big(10));
  const sC = new Store(new MemoryPersistence()); sC.deviceId = 'C';
  await applySyncBatch(sC, new LocalTransport(server), DEMO.ws);
  expect((await syncBlobs(sC, new MemoryBlobStore(), bs, DEMO.ws)).corrupt).toBe(1);
});

it('F12: quá số lần thử thì dừng, thử lại thủ công được', async () => {
  const s = new Store(); const app = seedDemo(s); const blobs = new MemoryBlobStore();
  const a = await createAsset(app, blobs, { bytes: big(1000), mime: 'image/png', name: 'x.png' });
  const bs = new MemoryBlobServer(); bs.failNext = 100;
  for (let i = 0; i < 7; i++) await syncBlobs(s, blobs, bs, DEMO.ws, { maxAttempts: 3 });
  expect(s.meta['blobAttempts:' + a.id]).toBe(3);
  bs.failNext = 0;
  expect((await syncBlobs(s, blobs, bs, DEMO.ws, { maxAttempts: 3 })).uploaded).toBe(0);
  retryUpload(s, a.id);
  expect((await syncBlobs(s, blobs, bs, DEMO.ws, { maxAttempts: 3 })).uploaded).toBe(1);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taki-blob-'));
const srv = createApp({ dataDir: dir, tokens: { t: ['sync', 'read'] }, webhooks: [] });
await new Promise<void>((r) => srv.server.listen(0, '127.0.0.1', () => r()));
afterAll(() => new Promise<void>((r) => srv.server.close(() => r())));

it('F12: tải lên theo đoạn qua HTTP, offset sai trả 409, checksum sai bị từ chối', async () => {
  const base = `http://127.0.0.1:${(srv.server.address() as any).port}`;
  const bt = new HttpBlobTransport(base, 't');
  const s = new Store(); const app = seedDemo(s); const blobs = new MemoryBlobStore();
  const a = await createAsset(app, blobs, { bytes: big(300_000), mime: 'image/png', name: 'h.png' });
  // gửi trước một đoạn rồi "mất mạng"
  await bt.putChunk(a.id, 0, 300_000, a.checksum, big(300_000).subarray(0, 100_000));
  expect(await bt.status(a.id)).toEqual({ complete: false, uploaded: 100_000 });
  expect((await bt.putChunk(a.id, 5, 300_000, a.checksum, new Uint8Array(5))).conflictAt).toBe(100_000);
  expect((await syncBlobs(s, blobs, bt, DEMO.ws, { chunkSize: 64 * 1024 })).uploaded).toBe(1);
  expect((await bt.get(a.id))!.length).toBe(300_000);
  await expect(bt.putChunk('ast_sai', 0, 3, 'deadbeef', new Uint8Array([1, 2, 3]))).rejects.toThrow('422');
});
