import { it, expect } from 'vitest';
import os from 'node:os';
import { Store } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { SearchIndex } from '../../src/core/search';
import { insertBlock } from '../../src/core/pages';
import { addObject, connectorGeometry, boardObjects } from '../../src/core/board';
import { createItem } from '../../src/core/workspace';

const WORDS = 'học viên email chào mừng quy trình kiểm tra lớp học tài liệu báo cáo khóa học thanh toán hỗ trợ đào tạo nội dung'.split(' ');
const p95 = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length * 0.95)];

it('Hiệu năng: tìm local trên 10.000 khối (mục tiêu p95 < 500 ms)', () => {
  const store = new Store(); const app = seedDemo(store);
  const pages = Array.from({ length: 50 }, (_, i) => createItem(app, { itemType: 'page', title: 'Trang đo ' + i, parentId: DEMO.project }));
  store.tx('bulk', () => { for (let i = 0; i < 10000; i++) insertBlock(app, pages[i % 50].id, { text: Array.from({ length: 12 }, (_, k) => WORDS[(i * 7 + k * 3) % WORDS.length]).join(' ') + ' mã' + i }); });
  const idx = new SearchIndex(app);
  const t0 = performance.now(); idx.search('chao mung'); const build = performance.now() - t0;
  const qs = ['chao mung', 'bao cao', 'ma9999', 'tài liệu', 'quy trinh kiem tra', 'hoc vien'];
  const times: number[] = [];
  for (let r = 0; r < 5; r++) for (const q of qs) { const a = performance.now(); idx.search(q); times.push(performance.now() - a); }
  const res = { blocks: 10000, firstQueryWithIndexBuildMs: Math.round(build), p95Ms: Math.round(p95(times) * 10) / 10, cpu: os.cpus()[0]?.model, cores: os.cpus().length };
  console.log('[đo] tìm kiếm', JSON.stringify(res));
  expect(res.p95Ms).toBeLessThan(500);
});

it('Hiệu năng: board 500 vật thể + 300 connector — tính hình học mỗi khung hình', () => {
  const store = new Store(); const app = seedDemo(store);
  const b = createItem(app, { itemType: 'board', title: 'Board đo', parentId: DEMO.project });
  const ids: string[] = [];
  store.tx('bulk', () => { for (let i = 0; i < 500; i++) ids.push(addObject(app, b.id, { type: 'sticky', x: (i % 25) * 200, y: Math.floor(i / 25) * 160, text: 'Sticky ' + i }).id); });
  store.tx('bulk2', () => { for (let i = 0; i < 300; i++) store.create('connector', DEMO.ws, { boardId: b.id, from: { objectId: ids[i], anchor: 'center' }, to: { objectId: ids[i + 1], anchor: 'center' }, label: '', arrow: 'end' }); });
  const times: number[] = [];
  for (let f = 0; f < 30; f++) { const a = performance.now(); const objs = boardObjects(app, b.id); for (const c of store.list('connector', (c) => c.boardId === b.id)) connectorGeometry(app, c); times.push(performance.now() - a); void objs; }
  const res = { objects: 500, connectors: 300, p95FrameMs: Math.round(p95(times) * 10) / 10 };
  console.log('[đo] board', JSON.stringify(res));
  expect(res.p95FrameMs).toBeLessThan(16);
});
