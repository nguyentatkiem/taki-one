import { it, expect } from 'vitest';
import { detectDocumentQuad, warpPerspective, stitchScroll, scrollOffset, homography, applyH, type Rgba, type Quad } from '../../src/core/imaging';

const img = (w: number, h: number, f: (x: number, y: number) => number): Rgba => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x, y); const i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255; }
  return { data, width: w, height: h };
};
const inside = (q: Quad, x: number, y: number) => { let c = false; for (let i = 0, j = 3; i < 4; j = i++) { const a = q[i], b = q[j]; if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
const rnd = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) % 23;

it('F04: phát hiện mép giấy nghiêng trên nền tối, nắn phối cảnh thành chữ nhật', () => {
  const q: Quad = [{ x: 120, y: 60 }, { x: 640, y: 110 }, { x: 600, y: 520 }, { x: 90, y: 470 }];
  // Giấy trắng có "dòng chữ" xám, nền bàn tối có nhiễu
  const H = homography([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], q);
  const Hinv = homography(q, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]);
  void H;
  const photo = img(760, 600, (x, y) => {
    if (!inside(q, x, y)) return 40 + rnd(x, y);
    const p = applyH(Hinv, { x, y });
    return p.y > 0.2 && p.y < 0.8 && Math.floor(p.y * 20) % 2 === 0 && p.x > 0.1 && p.x < 0.9 ? 90 : 235;
  });
  const r = detectDocumentQuad(photo)!;
  expect(r).not.toBeNull();
  r.quad.forEach((p, i) => { expect(Math.abs(p.x - q[i].x)).toBeLessThan(8); expect(Math.abs(p.y - q[i].y)).toBeLessThan(8); });
  const flat = warpPerspective(photo, r.quad, { width: 400, height: 300 });
  expect([flat.width, flat.height]).toEqual([400, 300]);
  const at = (x: number, y: number) => flat.data[(y * 400 + x) * 4];
  expect(at(10, 10)).toBeGreaterThan(200); // góc giấy trắng, không còn nền tối
  expect(at(390, 290)).toBeGreaterThan(200);
  // Dòng chữ nằm ngang sau khi nắn: dọc một hàng chữ, độ sáng đồng đều
  const row = Math.round(0.3 * 300 + 3);
  const vals = [60, 120, 200, 280, 340].map((x) => at(x, row));
  expect(Math.max(...vals) - Math.min(...vals)).toBeLessThan(40);
});

it('F04: không đoán bừa khi ảnh không có tờ giấy rõ ràng', () => {
  expect(detectDocumentQuad(img(300, 200, (x, y) => 128 + rnd(x, y)))).toBeNull();
  expect(detectDocumentQuad(img(300, 200, () => 240))).toBeNull();
});

it('F04: chụp cuộn — ghép khung, giữ thanh tiêu đề dính một lần, bỏ khung không cuộn', () => {
  const W = 200, VIEW = 300, HEAD = 40, DOC = 1340;
  const docRow = (y: number) => (y % 37 < 4 ? 30 : (y * 13) % 200 + 40); // "trang" có nội dung thay đổi theo dòng
  const doc = (x: number, y: number) => (x < 20 ? 255 : Math.max(0, Math.min(255, docRow(y) + (x % 50 === 0 ? 10 : 0))));
  const frame = (scroll: number) => img(W, VIEW, (x, y) => (y < HEAD ? 200 + (x % 7) : doc(x, scroll + y - HEAD)));
  const scrolls = [0, 180, 180, 360, 540, 720, 900, DOC - (VIEW - HEAD)];
  const frames = scrolls.map(frame);
  expect(scrollOffset(frames[0], frames[1]).dy).toBe(180);
  expect(scrollOffset(frames[1], frames[2]).dy).toBe(0);
  const { image, skipped } = stitchScroll(frames);
  expect(skipped).toBe(1);
  const expected = img(W, HEAD + DOC, (x, y) => (y < HEAD ? 200 + (x % 7) : doc(x, y - HEAD)));
  expect(image.height).toBe(expected.height);
  let diff = 0; for (let i = 0; i < image.data.length; i++) diff = Math.max(diff, Math.abs(image.data[i] - expected.data[i]));
  expect(diff).toBe(0);
});
