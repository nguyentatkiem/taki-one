import sharp from 'sharp';

/**
 * Vẽ thẻ chữ và phụ đề tiếng Việt bằng SVG + sharp (librsvg + pango), không cần drawtext của ffmpeg.
 * Arial Black thiếu glyph tiếng Việt nên được đổi sang Arial.
 */
export type CardStyle = {
  width?: number;
  height?: number;
  palette?: string[];
  font?: string;
  size_px?: number;
  accent_color?: string;
  safe_zone_pct?: number;
  position?: 'top' | 'center' | 'bottom';
  subtitles?: boolean;
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function fontFamily(font?: string | null): string {
  let f = (font ?? 'Inter').trim();
  if (/arial black/i.test(f)) f = 'Arial';
  return `'${f.replace(/'/g, '')}', 'Arial', 'Helvetica Neue', sans-serif`;
}

/** Ngắt dòng theo số ký tự ước lượng từ độ rộng và cỡ chữ (Arial đậm ≈ 0,55 em/ký tự). */
export function wrapText(text: string, maxWidth: number, fontSize: number, maxLines = 6): string[] {
  const maxChars = Math.max(8, Math.floor(maxWidth / (fontSize * 0.56)));
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/[.,;:!?]?$/, '…');
    return kept;
  }
  return lines;
}

function isColor(c: unknown): c is string {
  return typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c);
}

/** Chia phụ đề dài thành nhiều trang, mỗi trang tối đa maxLines dòng (không cắt chữ). */
export function paginateSubtitle(text: string, style: CardStyle = {}, maxLines = 3): string[] {
  const W = style.width ?? 1080;
  const safeX = Math.round((W * (style.safe_zone_pct ?? 10)) / 100);
  const size = Math.round(Math.min(64, Math.max(40, style.size_px ?? 56)));
  const all = wrapText(text, W - safeX * 2 - 60, size, 1000);
  const pages: string[] = [];
  for (let i = 0; i < all.length; i += maxLines) pages.push(all.slice(i, i + maxLines).join(' '));
  return pages.length ? pages : [''];
}

/** Thẻ chữ cho một cảnh: nền theo bảng màu, tiêu đề lớn, nhãn nhỏ. */
export async function renderCardPng(opts: { headline: string; label?: string | null; tag?: string | null; style?: CardStyle; note?: string | null }): Promise<Buffer> {
  const st = opts.style ?? {};
  const W = st.width ?? 1080;
  const H = st.height ?? 1920;
  const pal = (st.palette ?? []).filter(isColor);
  const bg1 = pal[0] ?? '#2563EB';
  const bg2 = pal[2] ?? pal[1] ?? '#0F172A';
  const accent = isColor(st.accent_color) ? st.accent_color : '#F59E0B';
  const safe = Math.round((W * (st.safe_zone_pct ?? 10)) / 100);
  const size = Math.round(Math.min(110, Math.max(56, (st.size_px ?? 64) * 1.35)));
  const lines = wrapText(opts.headline || ' ', W - safe * 2, size, 6);
  const lh = Math.round(size * 1.22);
  const blockH = lines.length * lh;
  const top = Math.round(H * 0.42 - blockH / 2);
  const ff = fontFamily(st.font);
  const text = lines
    .map((l, i) => `<text x="${W / 2}" y="${top + i * lh + size}" text-anchor="middle" font-family="${ff}" font-weight="700" font-size="${size}" fill="#FFFFFF">${esc(l)}</text>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <rect x="${safe}" y="${top - 70}" width="140" height="12" rx="6" fill="${accent}"/>
  ${opts.label ? `<text x="${safe}" y="${safe + 60}" font-family="${ff}" font-weight="700" font-size="40" fill="#FFFFFF" fill-opacity="0.9">${esc(opts.label)}</text>` : ''}
  ${opts.tag ? `<text x="${W - safe}" y="${safe + 60}" text-anchor="end" font-family="${ff}" font-weight="600" font-size="34" fill="#FFFFFF" fill-opacity="0.75">${esc(opts.tag)}</text>` : ''}
  ${text}
  ${opts.note ? `<text x="${W / 2}" y="${H - safe - 20}" text-anchor="middle" font-family="${ff}" font-size="30" fill="#FFFFFF" fill-opacity="0.7">${esc(opts.note)}</text>` : ''}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Vẽ phụ đề vào ảnh trong vùng an toàn. Trả ảnh mới và cờ phụ đề có nằm trọn trong vùng an toàn không.
 */
export async function overlaySubtitle(base: Buffer | string, text: string, style: CardStyle = {}): Promise<{ buffer: Buffer; bounds_ok: boolean; box: { x: number; y: number; w: number; h: number } }> {
  const W = style.width ?? 1080;
  const H = style.height ?? 1920;
  const img = sharp(base).resize(W, H, { fit: 'cover' });
  if (!text.trim() || style.subtitles === false) return { buffer: await img.png().toBuffer(), bounds_ok: true, box: { x: 0, y: 0, w: 0, h: 0 } };
  const safeX = Math.round((W * (style.safe_zone_pct ?? 10)) / 100);
  const safeY = Math.round((H * (style.safe_zone_pct ?? 10)) / 100);
  const size = Math.round(Math.min(64, Math.max(40, style.size_px ?? 56)));
  const lines = wrapText(text, W - safeX * 2 - 60, size, 3);
  const lh = Math.round(size * 1.3);
  const padY = 26;
  const boxH = lines.length * lh + padY * 2;
  const boxW = W - safeX * 2;
  const pos = style.position ?? 'bottom';
  const y = pos === 'top' ? safeY : pos === 'center' ? Math.round(H / 2 - boxH / 2) : H - safeY - boxH;
  const ff = fontFamily(style.font);
  const accent = isColor(style.accent_color) ? style.accent_color : '#F59E0B';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <rect x="${safeX}" y="${y}" width="${boxW}" height="${boxH}" rx="24" fill="#000000" fill-opacity="0.55"/>
  <rect x="${safeX}" y="${y}" width="10" height="${boxH}" rx="5" fill="${accent}"/>
  ${lines.map((l, i) => `<text x="${W / 2}" y="${y + padY + i * lh + size}" text-anchor="middle" font-family="${ff}" font-weight="700" font-size="${size}" fill="#FFFFFF">${esc(l)}</text>`).join('')}
</svg>`;
  const buffer = await img.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).png().toBuffer();
  const boundsOk = y >= safeY - 1 && y + boxH <= H - safeY + 1 && safeX >= 0 && safeX + boxW <= W;
  return { buffer, bounds_ok: boundsOk, box: { x: safeX, y, w: boxW, h: boxH } };
}

export async function toJpegThumb(src: Buffer | string, width = 540, height = 960): Promise<Buffer> {
  return sharp(src).resize(width, height, { fit: 'cover' }).jpeg({ quality: 82 }).toBuffer();
}
