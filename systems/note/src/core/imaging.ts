// Xử lý ảnh thuần (không phụ thuộc trình duyệt): phát hiện mép tài liệu, nắn phối cảnh, ghép ảnh chụp cuộn.
// Ảnh vào/ra là RGBA (Uint8ClampedArray hoặc Uint8Array), chạy được trong Worker, Node và trình duyệt.
export interface Rgba { data: Uint8ClampedArray | Uint8Array; width: number; height: number }
export interface Pt { x: number; y: number }
export type Quad = [Pt, Pt, Pt, Pt]; // TL, TR, BR, BL

export function toGray(img: Rgba): Float32Array {
  const g = new Float32Array(img.width * img.height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * img.data[j] + 0.587 * img.data[j + 1] + 0.114 * img.data[j + 2];
  return g;
}

/** Thu nhỏ (trung bình khối) để phân tích nhanh. */
function downscale(img: Rgba, maxSide: number): { g: Float32Array; w: number; h: number; k: number } {
  const full = toGray(img);
  const k = Math.max(1, Math.ceil(Math.max(img.width, img.height) / maxSide));
  const w = Math.floor(img.width / k), h = Math.floor(img.height / k);
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) s += full[(y * k + dy) * img.width + x * k + dx];
    g[y * w + x] = s / (k * k);
  }
  return { g, w, h, k };
}

function otsu(g: Float32Array): number {
  const hist = new Float64Array(256);
  for (const v of g) hist[Math.max(0, Math.min(255, Math.round(v)))]++;
  const total = g.length; let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/**
 * Phát hiện tứ giác tài liệu: tách nền/giấy bằng ngưỡng Otsu, lấy vùng liên thông lớn nhất của
 * phía sáng hơn (giấy), rồi lấy 4 góc cực trị. Trả null khi không chắc chắn (vùng quá nhỏ/chiếm cả ảnh).
 */
export function detectDocumentQuad(img: Rgba): { quad: Quad; confidence: number } | null {
  const { g, w, h, k } = downscale(img, 360);
  const thr = otsu(g);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) mask[i] = g[i] > thr ? 1 : 0;
  // Vùng liên thông lớn nhất (4-lân cận), quét bằng ngăn xếp
  const label = new Int32Array(w * h).fill(-1);
  let bestId = -1, bestSize = 0; let id = 0;
  const stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || label[s] >= 0) continue;
    let size = 0; stack.push(s); label[s] = id;
    while (stack.length) {
      const p = stack.pop()!; size++;
      const x = p % w, y = (p - x) / w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of nb) if (q >= 0 && mask[q] && label[q] < 0) { label[q] = id; stack.push(q); }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
    id++;
  }
  const area = bestSize / (w * h);
  if (bestId < 0 || area < 0.12 || area > 0.97) return null;
  let tl = { x: 0, y: 0, v: Infinity }, br = { x: 0, y: 0, v: -Infinity }, tr = { x: 0, y: 0, v: -Infinity }, bl = { x: 0, y: 0, v: -Infinity };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (label[y * w + x] !== bestId) continue;
    const s = x + y, d = x - y;
    if (s < tl.v) tl = { x, y, v: s };
    if (s > br.v) br = { x, y, v: s };
    if (d > tr.v) tr = { x, y, v: d };
    if (-d > bl.v) bl = { x, y, v: -d };
  }
  const sc = (p: { x: number; y: number }, ox: number, oy: number): Pt => ({ x: Math.min(img.width, (p.x + ox) * k), y: Math.min(img.height, (p.y + oy) * k) });
  const quad: Quad = [sc(tl, 0, 0), sc(tr, 1, 0), sc(br, 1, 1), sc(bl, 0, 1)];
  // Độ tin cậy: tỉ lệ diện tích vùng / diện tích tứ giác (gần 1 = tứ giác khớp giấy)
  const qa = polyArea(quad) / (k * k);
  const confidence = Math.max(0, Math.min(1, bestSize / Math.max(1, qa)));
  return confidence < 0.75 ? null : { quad, confidence };
}

export function polyArea(q: Pt[]) { let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p.x * n.y - n.x * p.y; } return Math.abs(a) / 2; }

/** Ma trận đồng nhất 3×3 ánh xạ 4 điểm src → dst (giải hệ 8 ẩn). */
export function homography(src: Pt[], dst: Pt[]): number[] {
  const A: number[][] = []; const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // Khử Gauss có chọn trụ
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    if (Math.abs(A[c][c]) < 1e-12) throw new Error('Bốn góc thẳng hàng');
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}
export const applyH = (H: number[], p: Pt): Pt => { const d = H[6] * p.x + H[7] * p.y + H[8]; return { x: (H[0] * p.x + H[1] * p.y + H[2]) / d, y: (H[3] * p.x + H[4] * p.y + H[5]) / d }; };

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** Kích thước đầu ra theo cạnh dài nhất của tứ giác. */
export function quadSize(q: Quad) { return { width: Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2]))), height: Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2]))) }; }

/** Nắn phối cảnh: lấy tứ giác trong ảnh thành hình chữ nhật thẳng (nội suy song tuyến). */
export function warpPerspective(img: Rgba, quad: Quad, out = quadSize(quad)): Rgba {
  const W = Math.max(1, out.width), H = Math.max(1, out.height);
  const M = homography([{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], quad);
  const data = new Uint8ClampedArray(W * H * 4);
  const sw = img.width, sh = img.height, s = img.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = applyH(M, { x: x + 0.5, y: y + 0.5 });
    const fx = Math.max(0, Math.min(sw - 1.001, p.x - 0.5)), fy = Math.max(0, Math.min(sh - 1.001, p.y - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
    const o = (y * W + x) * 4;
    for (let c = 0; c < 4; c++) data[o + c] = (s[i00 + c] * (1 - ax) + s[i10 + c] * ax) * (1 - ay) + (s[i01 + c] * (1 - ax) + s[i11 + c] * ax) * ay;
  }
  return { data, width: W, height: H };
}

// ---------- Chụp cuộn ----------
function rowSig(img: Rgba): Float32Array {
  // Chữ ký mỗi dòng: độ sáng trung bình theo 16 dải dọc (chịu được nhiễu nén nhẹ)
  const bands = 16, sig = new Float32Array(img.height * bands), bw = img.width / bands;
  for (let y = 0; y < img.height; y++) for (let b = 0; b < bands; b++) {
    let s = 0, n = 0;
    for (let x = Math.floor(b * bw); x < Math.floor((b + 1) * bw); x++) { const i = (y * img.width + x) * 4; s += img.data[i] + img.data[i + 1] + img.data[i + 2]; n++; }
    sig[y * bands + b] = n ? s / n / 3 : 0;
  }
  return sig;
}
const rowsEqual = (a: Float32Array, ra: number, b: Float32Array, rb: number) => { for (let k = 0; k < 16; k++) if (Math.abs(a[ra * 16 + k] - b[rb * 16 + k]) > 2) return false; return true; };

/** Số dòng cố định ở đầu/cuối giống hệt nhau giữa hai khung (thanh tiêu đề/chân dính). */
function stickyBands(a: Float32Array, b: Float32Array, h: number) {
  let top = 0; while (top < h / 3 && rowsEqual(a, top, b, top)) top++;
  let bottom = 0; while (bottom < h / 3 && rowsEqual(a, h - 1 - bottom, b, h - 1 - bottom)) bottom++;
  return { top, bottom };
}

/**
 * Tìm độ dịch cuộn dy giữa hai khung liên tiếp: phần dưới khung trước trùng phần trên khung sau.
 * Trả 0 khi không cuộn, -1 khi không tìm được chỗ trùng tin cậy.
 */
export function scrollOffset(prev: Rgba, next: Rgba): { dy: number; top: number; bottom: number; score: number } {
  if (prev.width !== next.width || prev.height !== next.height) return { dy: -1, top: 0, bottom: 0, score: Infinity };
  const h = prev.height, a = rowSig(prev), b = rowSig(next);
  const { top, bottom } = stickyBands(a, b, h);
  const body = h - top - bottom;
  if (body <= 0) return { dy: 0, top, bottom, score: 0 };
  let same = true; for (let y = top; y < h - bottom && same; y++) same = rowsEqual(a, y, b, y);
  if (same) return { dy: 0, top, bottom, score: 0 };
  let best = { dy: -1, score: Infinity };
  const minOverlap = Math.max(8, Math.floor(body * 0.15));
  for (let dy = 1; dy <= body - minOverlap; dy++) {
    let sad = 0, n = 0, varied = 0;
    for (let y = top; y < h - bottom - dy; y += 1) {
      for (let k = 0; k < 16; k++) { const d = Math.abs(a[(y + dy) * 16 + k] - b[y * 16 + k]); sad += d; n++; }
      if (y > top && !rowsEqual(b, y, b, y - 1)) varied++;
    }
    if (varied < 3) continue; // vùng trùng phẳng (nền trơn) không đủ tin cậy
    const score = sad / n;
    if (score < best.score) best = { dy, score };
  }
  return best.score <= 3 ? { ...best, top, bottom } : { dy: -1, top, bottom, score: best.score };
}

/** Ghép các khung chụp khi cuộn thành một ảnh dài (giữ thanh dính một lần ở đầu/cuối). */
export function stitchScroll(frames: Rgba[]): { image: Rgba; used: number; skipped: number } {
  if (!frames.length) throw new Error('Chưa có khung hình');
  const W = frames[0].width, H = frames[0].height;
  const parts: { img: Rgba; from: number; to: number }[] = [];
  let skipped = 0, bottom = 0;
  parts.push({ img: frames[0], from: 0, to: H });
  let last = frames[0];
  for (const f of frames.slice(1)) {
    const r = scrollOffset(last, f);
    if (r.dy <= 0) { skipped++; continue; } // không cuộn hoặc không khớp → bỏ khung
    bottom = r.bottom;
    // Phần mới của khung sau: các dòng [H - bottom - dy, H - bottom)
    parts.push({ img: f, from: H - bottom - r.dy, to: H - bottom });
    last = f;
  }
  if (parts.length > 1) { parts[0].to = H - bottom; parts.push({ img: last, from: H - bottom, to: H }); }
  // Các khung giữa: bỏ thanh dính đầu
  const total = parts.reduce((s, p) => s + (p.to - p.from), 0);
  const data = new Uint8ClampedArray(W * total * 4);
  let y = 0;
  for (const p of parts) {
    const rows = p.to - p.from;
    data.set(p.img.data.subarray(p.from * W * 4, p.to * W * 4), y * W * 4);
    y += rows;
  }
  return { image: { data, width: W, height: total }, used: parts.length - (parts.length > 1 ? 1 : 0), skipped };
}
