import { it, expect } from 'vitest';
import { TextDoc, CoEditHub, type TextOp, type CoEditMsg } from '../../src/core/coedit';

const shuffle = <T,>(a: T[], seed: number) => { const r = [...a]; let x = seed; for (let i = r.length - 1; i > 0; i--) { x = (x * 1103515245 + 12345) & 0x7fffffff; const j = x % (i + 1); [r[i], r[j]] = [r[j], r[i]]; } return r; };

it('F11: hai người gõ cùng lúc vào cùng một khối — hội tụ, không mất ký tự (tiếng Việt)', () => {
  const base = 'Gửi email chào mừng';
  const A = new TextDoc('A', base), B = new TextDoc('B', base);
  const opsA = [...A.insert(4, ' ngay'), ...A.edit(A.text() + ' học viên')];
  const opsB = [...B.edit('Gửi thư chào mừng'), ...B.insert(0, '✔ ')];
  opsB.forEach((o) => A.apply(o)); opsA.forEach((o) => B.apply(o));
  expect(A.text()).toBe(B.text());
  for (const piece of [' ngay', ' học viên', '✔ ', 'thư']) expect(A.text()).toContain(piece);
  expect(A.text()).not.toContain('email');
});

it('F11: thứ tự nhận tin bất kỳ (kể cả đến trước neo) vẫn cho cùng kết quả', () => {
  const docs = ['A', 'B', 'C'].map((s) => new TextDoc(s, 'abc'));
  const all: TextOp[] = [];
  all.push(...docs[0].insert(1, 'XY'), ...docs[0].remove(0, 1));
  all.push(...docs[1].insert(3, 'Z'), ...docs[1].insert(1, 'Q'));
  all.push(...docs[2].edit('ab'), ...docs[2].insert(0, 'W'));
  for (const [i, d] of docs.entries()) for (const op of shuffle(all, i * 7 + 3)) d.apply(op);
  // Áp lại lần nữa (trùng lặp) không đổi gì
  for (const op of all) docs[0].apply(op);
  expect(new Set(docs.map((d) => d.text())).size).toBe(1);
  // Người vào sau dựng lại từ trạng thái
  const late = new TextDoc('D', 'abc');
  for (const op of docs[1].snapshot()) late.apply(op);
  expect(late.text()).toBe(docs[0].text());
});

it('F11: giữ vị trí con trỏ khi người khác chèn trước đó', () => {
  const A = new TextDoc('A', 'Xin chào'), B = new TextDoc('B', 'Xin chào');
  const caretId = B.visibleId(7); // B đặt con trỏ cuối chữ "chào"
  A.insert(0, 'Chị ').forEach((o) => B.apply(o));
  expect(B.offsetAfter(caretId)).toBe(12);
});

it('F11: hub — người vào sau bắt kịp, hai phiên mở độc lập hợp nhất, chọn một người ghi', () => {
  const bus: CoEditHub[] = [];
  const net = (from: CoEditHub) => (m: CoEditMsg) => bus.filter((h) => h !== from).forEach((h) => h.receive(structuredClone(m)));
  let t = 1000;
  const mk = (site: string) => { const h: CoEditHub = new CoEditHub(site, (m) => net(h)(m)); h.now = () => t++; bus.push(h); return h; };
  const A = mk('s-a'), B = mk('s-b'), C = mk('s-c');
  A.join('blk', 'Quy trình');
  A.local('blk', 'Quy trình nhận');
  B.join('blk', 'Quy trình'); // vào sau, nhận trạng thái của A
  expect(B.text('blk')).toBe('Quy trình nhận');
  B.local('blk', 'Quy trình nhận học viên');
  A.local('blk', 'Bước: Quy trình nhận học viên');
  expect(A.text('blk')).toBe(B.text('blk'));
  expect(A.isWriter('blk')).toBe(true);
  expect(B.isWriter('blk')).toBe(false);
  // C mất kết nối khi vào (không nhận được trạng thái), tự sửa, rồi kết nối lại
  const saved = bus.splice(0, 2);
  C.join('blk', 'Quy trình');
  C.local('blk', 'Quy trình (bản C)');
  bus.unshift(...saved);
  C.local('blk', 'Quy trình (bản C)!'); // tin của C tới A/B: khác epoch → hợp nhất
  const texts = [A, B, C].map((h) => h.text('blk'));
  expect(new Set(texts).size).toBe(1);
  expect(texts[0]).toContain('học viên');
  expect(texts[0]).toContain('(bản C)');
});
