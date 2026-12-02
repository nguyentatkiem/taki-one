// Bảng nâng cao trong trang (F02): gộp/tách ô, thêm/xóa hàng cột giữ đúng vùng gộp.
// Vùng gộp lưu riêng (props.merges) — ô bị che vẫn giữ dữ liệu, tách ra là thấy lại.
export interface Merge { r: number; c: number; rs: number; cs: number }
export interface Rect { r0: number; c0: number; r1: number; c1: number }

const covers = (m: Merge, r: number, c: number) => r >= m.r && r < m.r + m.rs && c >= m.c && c < m.c + m.cs;
const overlap = (m: Merge, x: Rect) => m.r <= x.r1 && m.r + m.rs - 1 >= x.r0 && m.c <= x.c1 && m.c + m.cs - 1 >= x.c0;

/** Vai trò của ô: gốc của vùng gộp (kèm rowSpan/colSpan), bị che, hoặc ô thường. */
export function cellRole(merges: Merge[] = [], r: number, c: number): { kind: 'anchor'; rs: number; cs: number } | { kind: 'hidden'; by: Merge } | { kind: 'normal' } {
  for (const m of merges) {
    if (m.r === r && m.c === c) return { kind: 'anchor', rs: m.rs, cs: m.cs };
    if (covers(m, r, c)) return { kind: 'hidden', by: m };
  }
  return { kind: 'normal' };
}

/** Mở rộng vùng chọn để không cắt ngang vùng gộp có sẵn. */
export function normalizeRect(merges: Merge[], x: Rect): Rect {
  let r = { r0: Math.min(x.r0, x.r1), c0: Math.min(x.c0, x.c1), r1: Math.max(x.r0, x.r1), c1: Math.max(x.c0, x.c1) };
  for (let changed = true; changed;) {
    changed = false;
    for (const m of merges) if (overlap(m, r)) {
      const n = { r0: Math.min(r.r0, m.r), c0: Math.min(r.c0, m.c), r1: Math.max(r.r1, m.r + m.rs - 1), c1: Math.max(r.c1, m.c + m.cs - 1) };
      if (n.r0 !== r.r0 || n.c0 !== r.c0 || n.r1 !== r.r1 || n.c1 !== r.c1) { r = n; changed = true; }
    }
  }
  return r;
}

/** Gộp vùng chọn: nội dung các ô không rỗng nối vào ô gốc (không mất chữ), vùng cũ bên trong được thay. */
export function mergeCells(rows: string[][], merges: Merge[] = [], sel: Rect): { rows: string[][]; merges: Merge[] } {
  const x = normalizeRect(merges, sel);
  if (x.r0 === x.r1 && x.c0 === x.c1) return { rows, merges };
  if (x.r0 < 0 || x.c0 < 0 || x.r1 >= rows.length || x.c1 >= Math.max(...rows.map((r) => r.length))) throw new Error('Vùng chọn ngoài bảng');
  const n = rows.map((r) => [...r]);
  const parts: string[] = [];
  for (let r = x.r0; r <= x.r1; r++) for (let c = x.c0; c <= x.c1; c++) { const v = (n[r][c] ?? '').trim(); if (v) parts.push(v); if (!(r === x.r0 && c === x.c0)) n[r][c] = ''; }
  n[x.r0][x.c0] = parts.join(' ');
  return { rows: n, merges: [...merges.filter((m) => !overlap(m, x)), { r: x.r0, c: x.c0, rs: x.r1 - x.r0 + 1, cs: x.c1 - x.c0 + 1 }] };
}
export function splitCell(merges: Merge[] = [], r: number, c: number) { return merges.filter((m) => !covers(m, r, c)); }

/** Chèn hàng tại vị trí `at`: vùng gộp phía dưới dời xuống, vùng cắt ngang thì giãn ra. */
export function insertRow(rows: string[][], merges: Merge[] = [], at: number) {
  const width = Math.max(...rows.map((r) => r.length));
  const n = [...rows.slice(0, at), Array(width).fill(''), ...rows.slice(at)];
  return { rows: n, merges: merges.map((m) => (m.r >= at ? { ...m, r: m.r + 1 } : m.r + m.rs > at ? { ...m, rs: m.rs + 1 } : m)) };
}
export function deleteRow(rows: string[][], merges: Merge[] = [], at: number) {
  if (rows.length <= 1) return { rows, merges };
  const src = rows.map((r) => [...r]);
  // Xóa đúng hàng chứa ô gốc của vùng gộp: chuyển nội dung ô gốc xuống hàng kế tiếp trong vùng
  for (const m of merges) if (m.r === at && m.rs > 1 && src[at + 1]) src[at + 1][m.c] = [src[at][m.c], src[at + 1][m.c]].filter((x) => x?.trim()).join(' ');
  const n = src.filter((_, i) => i !== at);
  const ms = merges.flatMap((m) => {
    if (m.r > at) return [{ ...m, r: m.r - 1 }];
    if (m.r + m.rs <= at) return [m];
    const rs = m.rs - 1;
    return rs > 0 && rs * m.cs > 1 ? [{ ...m, rs }] : [];
  });
  return { rows: n, merges: ms };
}
export function insertCol(rows: string[][], merges: Merge[] = [], at: number) {
  return { rows: rows.map((r) => [...r.slice(0, at), '', ...r.slice(at)]), merges: merges.map((m) => (m.c >= at ? { ...m, c: m.c + 1 } : m.c + m.cs > at ? { ...m, cs: m.cs + 1 } : m)) };
}
export function deleteCol(rows: string[][], merges: Merge[] = [], at: number) {
  if (Math.max(...rows.map((r) => r.length)) <= 1) return { rows, merges };
  return {
    rows: rows.map((r) => r.filter((_, i) => i !== at)),
    merges: merges.flatMap((m) => { if (m.c > at) return [{ ...m, c: m.c - 1 }]; if (m.c + m.cs <= at) return [m]; const cs = m.cs - 1; return cs > 0 && cs * m.rs > 1 ? [{ ...m, cs }] : []; }),
  };
}

/** HTML bảng có rowspan/colspan (dùng cho xuất HTML/trang công khai). */
export function tableHtml(rows: string[][], merges: Merge[] = [], cell: (s: string) => string) {
  return '<table>' + rows.map((row, r) => '<tr>' + row.map((v, c) => {
    const role = cellRole(merges, r, c);
    if (role.kind === 'hidden') return '';
    const tag = r === 0 ? 'th' : 'td';
    const span = role.kind === 'anchor' ? `${role.rs > 1 ? ` rowspan="${role.rs}"` : ''}${role.cs > 1 ? ` colspan="${role.cs}"` : ''}` : '';
    return `<${tag}${span}>${cell(v)}</${tag}>`;
  }).join('') + '</tr>').join('') + '</table>';
}
