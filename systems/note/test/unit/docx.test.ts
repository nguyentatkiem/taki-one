import { it, expect } from 'vitest';
import { Store } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { pageToDocx, parseDocx } from '../../src/core/docx';
import { unzip } from '../../src/core/zip';
import { insertBlock, insertCapturedAssets } from '../../src/core/pages';
import { createAsset, MemoryBlobStore } from '../../src/core/assets';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

it('F14: xuất DOCX (đậm/nghiêng, bảng, ảnh) rồi nhập lại giữ cấu trúc', async () => {
  const app = seedDemo(new Store()); const blobs = new MemoryBlobStore();
  insertBlock(app, DEMO.page, { text: 'Gửi **email** *trước* 9h' });
  insertBlock(app, DEMO.page, { type: 'table', props: { rows: [['Bước', 'Người'], ['Gửi email', 'Nam']] } });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const a = await createAsset(app, blobs, { bytes: png, mime: 'image/png', name: 'buoc.png', width: 400, height: 200 });
  insertCapturedAssets(app, { workspaceId: DEMO.ws, pageId: DEMO.page }, [a.id]);
  const docx = await pageToDocx(app, blobs, DEMO.page);
  const names = (await unzip(docx)).map((f) => f.name);
  expect(names).toEqual(expect.arrayContaining(['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/media/image1.png']));
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'd')), 'x.docx'); fs.writeFileSync(p, docx);
  try { expect(execFileSync('python3', ['-c', 'import zipfile,sys;import xml.dom.minidom as m;z=zipfile.ZipFile(sys.argv[1]);[m.parseString(z.read(n)) for n in z.namelist() if n.endswith(".xml") or n.endswith(".rels")];print("ok")', p]).toString().trim()).toBe('ok'); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
  const back = await parseDocx(docx);
  expect(back.title).toBe('SOP onboarding học viên');
  expect(back.blocks.find((b) => b.type === 'heading2')?.text).toBe('Mục đích');
  expect(back.blocks.some((b) => b.type === 'numbered' && b.text.startsWith('Gửi email chào mừng'))).toBe(true);
  expect(back.blocks.some((b) => b.text === 'Gửi **email** *trước* 9h')).toBe(true);
  expect(back.blocks.find((b) => b.type === 'table')?.props?.rows).toEqual([['Bước', 'Người'], ['Gửi email', 'Nam']]);
  expect(back.images).toHaveLength(1);
  expect(back.blocks.some((b) => b.type === 'todo')).toBe(true);
});

import { importDocx, importZipPackage, exportWorkspaceZip } from '../../src/core/io';
import { zip, text } from '../../src/core/zip';
import { children, blocksOf } from '../../src/core/workspace';

it('F14: nhập DOCX tạo trang; nhập gói Notion .zip giữ cây và ảnh; xuất workspace .zip', async () => {
  const app = seedDemo(new Store()); const blobs = new MemoryBlobStore();
  const docx = await pageToDocx(app, blobs, DEMO.page);
  const r = await importDocx(app, blobs, DEMO.project, 'sop.docx', docx);
  expect(r.item.title).toBe('SOP onboarding học viên');
  expect(blocksOf(app, r.item.id).some((b) => b.type === 'heading2' && b.text === 'Các bước')).toBe(true);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
  const notion = await zip([
    { name: 'Kho kiến thức 0123456789abcdef0123456789abcdef.md', data: text('# Kho kiến thức\nTrang gốc\n') },
    { name: 'Kho kiến thức 0123456789abcdef0123456789abcdef/Quy trình aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md', data: text('# Quy trình\n- Bước 1\n![sơ đồ](so%20do.png)\n') },
    { name: 'Kho kiến thức 0123456789abcdef0123456789abcdef/so do.png', data: png },
    { name: 'Kho kiến thức 0123456789abcdef0123456789abcdef/Bảng bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.csv', data: text('Tên,Trạng thái\nA,Xong\n') },
  ]);
  const res = await importZipPackage(app, blobs, DEMO.space, notion);
  expect(res.log.filter((l) => l.startsWith('✗'))).toEqual([]);
  const root = children(app, DEMO.space).find((i) => i.title === 'Kho kiến thức')!;
  const kids = children(app, root.id);
  expect(kids.map((k) => k.title).sort()).toEqual(['Bảng', 'Quy trình']);
  const qt = kids.find((k) => k.title === 'Quy trình')!;
  expect(blocksOf(app, qt.id).some((b) => b.type === 'image')).toBe(true);
  const wz = await exportWorkspaceZip(app, blobs);
  const names = (await (await import('../../src/core/zip')).unzip(wz)).map((f) => f.name);
  expect(names).toEqual(expect.arrayContaining(['Đào tạo/AI Business Systems/SOP onboarding học viên.md', 'README.txt']));
  expect(names.some((n) => n.startsWith('assets/'))).toBe(true);
});
