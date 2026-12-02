import { it, expect, afterAll } from 'vitest';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import http from 'node:http';
import { Store } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { buildPublicHtml } from '../../src/core/publish';
import { MemoryBlobStore } from '../../src/core/assets';
import { insertBlock } from '../../src/core/pages';
import { createReference } from '../../src/core/tasks';
import { createApp } from '../../server/app';

const app0 = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pub-')), tokens: { t: ['sync'] }, webhooks: [] });
await new Promise<void>((r) => app0.server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(app0.server.address() as any).port}`;
afterAll(() => new Promise<void>((r) => { (app0.server as any).closeAllConnections?.(); app0.server.close(() => r()); }));

it('F11: trang công khai chỉ chứa nội dung được chọn, không rò nguồn riêng tư; thu hồi trả 410; CSP chặn script', async () => {
  const app = seedDemo(new Store()); const blobs = new MemoryBlobStore();
  insertBlock(app, DEMO.page, { text: '<script>alert(1)</script> **an toàn**' });
  createReference(app, 'task', DEMO.privateTask, { pageId: DEMO.page });
  const member = app.as(DEMO.member);
  await expect(buildPublicHtml(member, blobs, DEMO.page, { images: true, refs: true })).rejects.toThrow();
  const { html, preview } = await buildPublicHtml(app, blobs, DEMO.page, { images: true, refs: true });
  expect(html).not.toContain('Duyệt bảng lương bí mật');
  expect(html).toContain('Kiểm tra email chào mừng');
  expect(html).not.toContain('<script>');
  expect(html).toContain('<strong>an toàn</strong>');
  expect(preview.refsHidden).toBe(1);
  const noRefs = await buildPublicHtml(app, blobs, DEMO.page, { images: false, refs: false });
  expect(noRefs.html).not.toContain('Kiểm tra email chào mừng');
  await expect(buildPublicHtml(app, blobs, DEMO.privatePage, { images: true, refs: true })).rejects.toThrow('riêng tư');
  const r = await (await fetch(base + '/api/publish', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ itemId: DEMO.page, workspaceId: DEMO.ws, html }) })).json();
  const pg = await fetch(base + r.path);
  expect(pg.status).toBe(200);
  expect(pg.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(await pg.text()).toContain('SOP onboarding học viên');
  expect((await fetch(base + '/api/publish', { method: 'POST', body: '{}' })).status).toBe(401);
  await fetch(base + '/api/publish/' + r.slug, { method: 'DELETE', headers: { authorization: 'Bearer t' } });
  expect((await fetch(base + r.path)).status).toBe(410);
});

it('F11: hiện diện qua SSE giữa hai thiết bị, chỉ chuyển tiếp trường hiện diện', async () => {
  const got: any[] = [];
  await new Promise<void>((resolve) => {
    const req = http.get(`${base}/api/presence/stream?workspaceId=${DEMO.ws}&token=t`, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { for (const line of chunk.split('\n')) if (line.startsWith('data: ')) { got.push(JSON.parse(line.slice(6))); req.destroy(); resolve(); } });
      fetch(base + '/api/presence', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ sessionId: 's1', userId: 'u', name: 'Nam', workspaceId: DEMO.ws, itemId: DEMO.board, cursor: { x: 1, y: 2 }, secret: 'nội dung' }) });
    });
  });
  expect(got[0]).toMatchObject({ sessionId: 's1', itemId: DEMO.board, cursor: { x: 1, y: 2 } });
  expect(got[0].secret).toBeUndefined();
  expect((await fetch(`${base}/api/presence/stream?workspaceId=x&token=sai`)).status).toBe(401);
});

it('F11: tin cùng sửa được chuyển tiếp qua SSE (không lưu), tin sai định dạng bị từ chối', async () => {
  const { TextDoc } = await import('../../src/core/coedit');
  const A = new TextDoc('A', 'abc');
  const ops = A.insert(3, 'đ');
  const got: any[] = [];
  await new Promise<void>((resolve) => {
    const req = http.get(`${base}/api/presence/stream?workspaceId=${DEMO.ws}&token=t`, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { for (const line of chunk.split('\n')) if (line.startsWith('data: ')) { const m = JSON.parse(line.slice(6)); if (m.coedit) { got.push(m); req.destroy(); resolve(); } } });
      setTimeout(() => fetch(base + '/api/presence', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ sessionId: 's2', userId: 'u', workspaceId: DEMO.ws, coedit: { blockId: DEMO.anchorBlock, epoch: 'e1', from: 's2', kind: 'ops', ops, at: 1 } }) }), 50);
    });
  });
  const B = new TextDoc('B', 'abc');
  for (const op of got[0].coedit.ops) B.apply(op);
  expect(B.text()).toBe('abcđ');
  expect((await fetch(base + '/api/presence', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ sessionId: 's2', workspaceId: DEMO.ws, coedit: { blockId: 1, kind: 'x' } }) })).status).toBe(400);
});
