import { it, expect } from 'vitest';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { createAsset, MemoryBlobStore, replaceAssetFile, assetVersions, restoreAssetVersion, readAssetBytes, readAssetVersionBytes } from '../../src/core/assets';
import { insertCapturedAssets } from '../../src/core/pages';
import { MemoryBlobServer, syncBlobs } from '../../src/core/blobsync';
import { SyncServer, LocalTransport, applySyncBatch } from '../../src/core/sync';
import { pdfTextToBlocks, importPdf, pdfjsExtractor } from '../../src/core/pdfimport';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
// @ts-ignore — tiện ích kiểm thử dạng .mjs
import { textPdf } from '../fixtures/textpdf.mjs';

const png = (seed: number, n = 2000) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47]); for (let i = 4; i < n; i++) b[i] = (i * seed) % 251; return b; };

it('F05: thay tệp giữ phiên bản cũ, khôi phục tạo phiên bản mới, đồng bộ cả phiên bản sang máy khác', async () => {
  const s = new Store(new MemoryPersistence()); const app = seedDemo(s); const blobs = new MemoryBlobStore();
  const a = await createAsset(app, blobs, { bytes: png(3), mime: 'image/png', name: 'so-do.png', ownerItemId: DEMO.page });
  insertCapturedAssets(app, { workspaceId: DEMO.ws, pageId: DEMO.page }, [a.id]);
  s.patch<'asset'>(a.id, { annotations: [{ t: 'rect', x: 1, y: 1, w: 5, h: 5, color: 'red' }] });
  await replaceAssetFile(app, blobs, a.id, { bytes: png(7), mime: 'image/png', name: 'so-do-v2.png', note: 'cập nhật' });
  let cur = s.get(a.id, 'asset')!;
  expect(cur.version).toBe(2);
  expect(cur.name).toBe('so-do-v2.png');
  expect(cur.annotations).toEqual([]); // chú thích gắn với ảnh cũ ở lại phiên bản cũ
  expect(assetVersions(app, a.id).map((v) => v.n)).toEqual([1]);
  const now = await readAssetBytes(app, blobs, a.id);
  expect(now.state === 'ok' && now.bytes[10]).toBe(png(7)[10]);
  const old = await readAssetVersionBytes(app, blobs, a.id, 1);
  expect(old.state === 'ok' && old.bytes[10]).toBe(png(3)[10]);
  // Khôi phục v1 → thành v3, lịch sử còn v1, v2
  await restoreAssetVersion(app, blobs, a.id, 1);
  cur = s.get(a.id, 'asset')!;
  expect(cur.version).toBe(3);
  expect(cur.annotations.length).toBe(1);
  expect(assetVersions(app, a.id).map((v) => v.n)).toEqual([2, 1]);
  expect(((await readAssetBytes(app, blobs, a.id)) as any).bytes[10]).toBe(png(3)[10]);
  // Khách (không có quyền sửa) không thay được tệp
  app.userId = DEMO.guest;
  await expect(replaceAssetFile(app, blobs, a.id, { bytes: png(9), mime: 'image/png' })).rejects.toThrow();
  app.userId = DEMO.owner;
  // Đồng bộ: máy B nhận được cả bản hiện tại và các phiên bản cũ
  const bs = new MemoryBlobServer(); const server = new SyncServer();
  await syncBlobs(s, blobs, bs, DEMO.ws);
  await applySyncBatch(s, new LocalTransport(server), DEMO.ws);
  expect(s.get(a.id, 'asset')!.versions!.every((v) => v.uploaded)).toBe(true);
  const sB = new Store(new MemoryPersistence()); sB.deviceId = 'B'; const blobsB = new MemoryBlobStore();
  await applySyncBatch(sB, new LocalTransport(server), DEMO.ws);
  const r = await syncBlobs(sB, blobsB, bs, DEMO.ws);
  expect(r.downloaded).toBeGreaterThanOrEqual(3);
  expect((await blobsB.get(a.id + '-v1'))!.bytes[10]).toBe(png(3)[10]);
});

it('F14: gom chữ PDF thành tiêu đề, đoạn, gạch đầu dòng (tiếng Việt)', () => {
  const blocks = pdfTextToBlocks([{ items: [
    { str: 'Quy trình nhận học viên', x: 50, y: 760, h: 22 },
    { str: 'Bước chuẩn bị', x: 50, y: 720, h: 15 },
    { str: 'Học viên mới cần được chào đón trong', x: 50, y: 700, h: 11 },
    { str: 'vòng 24 giờ sau khi đăng ký.', x: 50, y: 687, h: 11 },
    { str: '• Gửi email chào mừng', x: 50, y: 660, h: 11 },
    { str: '• Thêm vào nhóm lớp', x: 50, y: 646, h: 11 },
    { str: '1. Kiểm tra thanh toán', x: 50, y: 620, h: 11 },
    { str: 'Đoạn sau cách xa.', x: 50, y: 580, h: 11 },
  ] }]);
  expect(blocks).toEqual([
    { type: 'heading1', text: 'Quy trình nhận học viên' },
    { type: 'heading2', text: 'Bước chuẩn bị' },
    { type: 'paragraph', text: 'Học viên mới cần được chào đón trong vòng 24 giờ sau khi đăng ký.' },
    { type: 'bullet', text: 'Gửi email chào mừng' },
    { type: 'bullet', text: 'Thêm vào nhóm lớp' },
    { type: 'numbered', text: 'Kiểm tra thanh toán' },
    { type: 'paragraph', text: 'Đoạn sau cách xa.' },
  ]);
});

it('F14: nhập PDF thật (pdf.js) thành trang có khối và tệp gốc đính kèm', async () => {
  const s = new Store(new MemoryPersistence()); const app = seedDemo(s); const blobs = new MemoryBlobStore();
  const pdf = textPdf([
    [{ size: 24, y: 780, text: 'Onboarding SOP' }, { size: 11, y: 740, text: 'New students are welcomed within' }, { size: 11, y: 727, text: 'one day of registration.' }, { size: 11, y: 700, text: '- Send welcome email' }],
    [{ size: 16, y: 780, text: 'Checklist' }, { size: 11, y: 750, text: '1. Verify payment' }],
  ]);
  const { item, log } = await importPdf(app, blobs, null, 'sop.pdf', pdf, pdfjsExtractor(pdfjs));
  const blocks = s.list('block', (b) => b.pageId === item.id).sort((a, b) => a.order - b.order);
  expect(item.title).toBe('Onboarding SOP');
  expect(blocks.map((b) => [b.type, b.text])).toEqual([
    ['pdf', ''],
    ['heading1', 'Onboarding SOP'],
    ['paragraph', 'New students are welcomed within one day of registration.'],
    ['bullet', 'Send welcome email'],
    ['heading2', 'Checklist'],
    ['numbered', 'Verify payment'],
  ]);
  expect(s.get(blocks[0].props.assetId!, 'asset')!.mime).toBe('application/pdf');
  expect(log[0]).toBe('2 trang → 5 khối');
  await expect(importPdf(app, blobs, null, 'hong.pdf', new TextEncoder().encode('%PDF-1.4 hỏng'), pdfjsExtractor(pdfjs))).rejects.toThrow(/Không đọc được PDF/);
});
