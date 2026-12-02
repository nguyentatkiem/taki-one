import { it, expect } from 'vitest';
import { Store } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { databaseToXls } from '../../src/core/io';
import { objectsInLasso, pageTiles, boardObjects } from '../../src/core/board';
import { jpegsToPdf } from '../../src/core/pdf';
import { runView, views, matchGroup, properties, records } from '../../src/core/database';

it('F08: xuất Excel giữ kiểu số/ngày và nhãn lựa chọn', () => {
  const app = seedDemo(new Store());
  const xml = databaseToXls(app, DEMO.db);
  expect(xml).toContain('<Worksheet ss:Name="Kho SOP TAKI">');
  expect(xml).toContain('<Data ss:Type="Number">75</Data>');
  expect(xml).toContain('ss:Type="DateTime"');
  expect(xml).toContain('>Đang làm<');
  expect((xml.match(/<Row>/g) ?? []).length).toBe(5);
});
it('F06: lasso chọn theo đa giác, bỏ qua frame', () => {
  const app = seedDemo(new Store());
  const objs = boardObjects(app, DEMO.board);
  const poly = [{ x: -10, y: -10 }, { x: 200, y: -10 }, { x: 200, y: 160 }, { x: -10, y: 160 }];
  const ids = objectsInLasso(objs, poly);
  const titles = ids.map((id) => objs.find((o) => o.id === id)!.text);
  expect(titles).toEqual(['Tiêu đề chưa nêu lợi ích chính']);
  expect(pageTiles({ x: 0, y: 0, w: 3500, h: 1200 })).toHaveLength(6);
});
it('F06/F07: PDF nhiều trang hợp lệ', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = new TextDecoder('latin1').decode(jpegsToPdf([{ jpeg, width: 100, height: 50 }, { jpeg, width: 80, height: 80 }], 'Board'));
  expect(pdf.startsWith('%PDF-1.4')).toBe(true);
  expect(pdf).toContain('/Count 2');
  const xref = Number(pdf.match(/startxref\n(\d+)/)![1]);
  expect(pdf.slice(xref, xref + 4)).toBe('xref');
});
it('F08: nhóm lọc lồng nhau (A AND (B OR C))', () => {
  const app = seedDemo(new Store());
  const ps = properties(app, DEMO.db);
  const st = ps.find((p) => p.type === 'status')!, team = ps.find((p) => p.name === 'Bộ phận')!, steps = ps.find((p) => p.name === 'Số bước')!;
  const g = { mode: 'and' as const, conds: [{ propId: team.id, op: 'eq' as const, value: 'cs' }, { mode: 'or' as const, conds: [{ propId: st.id, op: 'eq' as const, value: 'waiting' }, { propId: steps.id, op: 'gt' as const, value: 5 }] }] };
  const hit = records(app, DEMO.db).filter((r) => matchGroup(app, r, g, ps)).map((r) => r.title);
  expect(hit).toEqual(['SOP chăm sóc sau khóa học']);
  void runView; void views;
});
