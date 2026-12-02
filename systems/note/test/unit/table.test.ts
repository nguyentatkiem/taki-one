import { it, expect } from 'vitest';
import { mergeCells, splitCell, cellRole, normalizeRect, insertRow, deleteRow, insertCol, deleteCol, tableHtml } from '../../src/core/table';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { insertBlock } from '../../src/core/pages';
import { pageToDocx, parseDocx } from '../../src/core/docx';
import { pageToHtml } from '../../src/core/io';

const grid = () => [['Bước', 'Người', 'Hạn'], ['1', 'Nam', 'T2'], ['2', 'Phương', 'T3'], ['3', '', 'T4']];

it('F02: gộp ô giữ hết chữ, tách ô trả lại lưới, vùng chọn cắt ngang vùng gộp được mở rộng', () => {
  let t = mergeCells(grid(), [], { r0: 1, c0: 1, r1: 2, c1: 1 });
  expect(t.merges).toEqual([{ r: 1, c: 1, rs: 2, cs: 1 }]);
  expect(t.rows[1][1]).toBe('Nam Phương');
  expect(cellRole(t.merges, 2, 1)).toMatchObject({ kind: 'hidden' });
  expect(cellRole(t.merges, 1, 1)).toEqual({ kind: 'anchor', rs: 2, cs: 1 });
  expect(normalizeRect(t.merges, { r0: 2, c0: 0, r1: 2, c1: 1 })).toEqual({ r0: 1, c0: 0, r1: 2, c1: 1 });
  const t2 = mergeCells(t.rows, t.merges, { r0: 2, c0: 0, r1: 2, c1: 1 }); // mở rộng thành 2×2, thay vùng cũ
  expect(t2.merges).toEqual([{ r: 1, c: 0, rs: 2, cs: 2 }]);
  expect(t2.rows[1][0]).toBe('1 Nam Phương 2');
  expect(splitCell(t2.merges, 2, 1)).toEqual([]);
});

it('F02: thêm/xóa hàng cột dời và co giãn vùng gộp đúng, xóa hàng gốc không mất chữ', () => {
  const t = mergeCells(grid(), [], { r0: 1, c0: 1, r1: 3, c1: 2 }); // 3×2
  expect(insertRow(t.rows, t.merges, 2).merges).toEqual([{ r: 1, c: 1, rs: 4, cs: 2 }]);
  expect(insertRow(t.rows, t.merges, 1).merges).toEqual([{ r: 2, c: 1, rs: 3, cs: 2 }]);
  expect(insertCol(t.rows, t.merges, 2).merges).toEqual([{ r: 1, c: 1, rs: 3, cs: 3 }]);
  const d = deleteRow(t.rows, t.merges, 1);
  expect(d.merges).toEqual([{ r: 1, c: 1, rs: 2, cs: 2 }]);
  expect(d.rows[1][1]).toContain('Nam');
  expect(deleteCol(t.rows, t.merges, 0).merges).toEqual([{ r: 1, c: 0, rs: 3, cs: 2 }]);
  const one = mergeCells(grid(), [], { r0: 1, c0: 0, r1: 1, c1: 1 });
  expect(deleteCol(one.rows, one.merges, 1).merges).toEqual([]); // vùng còn 1 ô thì bỏ
});

it('F02/F14: bảng gộp ô xuất HTML (rowspan/colspan) và DOCX (gridSpan/vMerge), nhập lại DOCX giữ vùng gộp', async () => {
  const s = new Store(new MemoryPersistence()); const app = seedDemo(s);
  const t = mergeCells(grid(), [], { r0: 1, c0: 1, r1: 2, c1: 2 });
  insertBlock(app, DEMO.page, { type: 'table', props: { rows: t.rows, merges: t.merges } });
  expect(tableHtml(t.rows, t.merges, (x) => x)).toContain('<td rowspan="2" colspan="2">Nam T2 Phương T3</td>');
  expect(pageToHtml(app, DEMO.page)).toContain('rowspan="2" colspan="2"');
  const back = await parseDocx(await pageToDocx(app, null, DEMO.page));
  const tb = back.blocks.find((b) => b.type === 'table' && (b.props as any)?.merges)!;
  expect((tb.props as any).merges).toEqual([{ r: 1, c: 1, rs: 2, cs: 2 }]);
  expect((tb.props as any).rows[1][1]).toBe('Nam T2 Phương T3');
  expect((tb.props as any).rows[3]).toEqual(['3', '', 'T4']);
});
