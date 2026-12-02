// Nhập nội dung PDF thành khối: gom mảnh chữ (do bộ đọc PDF cung cấp) thành dòng → đoạn,
// nhận tiêu đề theo cỡ chữ, gạch đầu dòng/đánh số theo tiền tố. PDF gốc giữ lại làm tệp đính kèm.
import type { NoteApp } from './app';
import type { BlockType, ID } from './types';
import { createItem } from './workspace';
import { insertBlock } from './pages';
import { createAsset, type BlobStore } from './assets';

export interface PdfTextItem { str: string; x: number; y: number; h: number; w?: number }
export interface PdfPageText { items: PdfTextItem[]; height?: number }
/** Bộ đọc PDF (UI dùng pdf.js; test dùng bản legacy cho Node). */
export type PdfExtractor = (bytes: Uint8Array) => Promise<PdfPageText[]>;

interface Line { text: string; y: number; h: number; x: number }

function linesOf(page: PdfPageText): Line[] {
  const items = page.items.filter((i) => i.str.trim() !== '' || i.str === ' ');
  // PDF: y tăng lên trên → sắp từ trên xuống, rồi trái sang phải
  const sorted = [...items].sort((a, b) => (Math.abs(b.y - a.y) > Math.min(a.h, b.h) * 0.5 ? b.y - a.y : a.x - b.x));
  const lines: { items: PdfTextItem[]; y: number }[] = [];
  for (const it of sorted) {
    const l = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(1, it.h * 0.5));
    if (l) l.items.push(it); else lines.push({ items: [it], y: it.y });
  }
  return lines.map((l) => {
    const its = l.items.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd: number | undefined;
    for (const i of its) {
      const gap = prevEnd === undefined ? 0 : i.x - prevEnd;
      if (text && gap > i.h * 0.15 && !text.endsWith(' ') && !i.str.startsWith(' ')) text += ' ';
      text += i.str;
      prevEnd = i.w !== undefined ? i.x + i.w : undefined;
    }
    return { text: text.replace(/\s+/g, ' ').trim(), y: l.y, h: Math.max(...its.map((i) => i.h)), x: Math.min(...its.map((i) => i.x)) };
  }).filter((l) => l.text);
}

const BULLET = /^([•●▪◦‣\-–*])\s+/;
const NUMBERED = /^(\d{1,3})[.)]\s+/;

/** Chuyển văn bản các trang PDF thành danh sách khối. */
export function pdfTextToBlocks(pages: PdfPageText[]): { type: BlockType; text: string }[] {
  const all = pages.map(linesOf);
  const heights = all.flat().map((l) => Math.round(l.h * 10) / 10).sort((a, b) => a - b);
  const body = heights.length ? heights[Math.floor(heights.length / 2)] : 10; // cỡ chữ thân bài = trung vị
  const out: { type: BlockType; text: string }[] = [];
  let para: Line | null = null;
  const flush = () => { if (para) out.push({ type: 'paragraph', text: para.text }); para = null; };
  all.forEach((lines, pi) => {
    if (pi > 0) flush();
    let prev: Line | null = null;
    for (const l of lines) {
      const ratio = l.h / body;
      if (ratio >= 1.15 && l.text.length <= 120) {
        flush();
        out.push({ type: ratio >= 1.7 ? 'heading1' : ratio >= 1.35 ? 'heading2' : 'heading3', text: l.text });
      } else if (BULLET.test(l.text)) { flush(); out.push({ type: 'bullet', text: l.text.replace(BULLET, '') }); }
      else if (NUMBERED.test(l.text)) { flush(); out.push({ type: 'numbered', text: l.text.replace(NUMBERED, '') }); }
      else {
        const gap = prev ? prev.y - l.y : 0;
        const cont = para && prev && gap > 0 && gap < l.h * 1.9;
        if (cont) {
          const p = para as Line;
          p.text = p.text.endsWith('-') ? p.text.slice(0, -1) + l.text : p.text + ' ' + l.text;
        } else {
          // dòng tiếp nối của một gạch đầu dòng
          const last = out[out.length - 1];
          if (!para && prev && last && (last.type === 'bullet' || last.type === 'numbered') && gap > 0 && gap < l.h * 1.9 && l.x > prev.x) { last.text += ' ' + l.text; prev = l; continue; }
          flush(); para = { ...l };
        }
      }
      prev = l;
    }
  });
  flush();
  return out;
}

export async function importPdf(app: NoteApp, blobs: BlobStore, parentId: ID | null, name: string, bytes: Uint8Array, extract: PdfExtractor) {
  let pages: PdfPageText[];
  try { pages = await extract(bytes); } catch (e: any) { throw new Error('Không đọc được PDF (có thể có mật khẩu hoặc hỏng): ' + (e?.message ?? e)); }
  const blocks = pdfTextToBlocks(pages);
  const item = createItem(app, { itemType: 'page', title: (blocks.find((b) => b.type === 'heading1')?.text ?? name.replace(/\.pdf$/i, '')).slice(0, 200), parentId });
  const asset = await createAsset(app, blobs, { bytes, mime: 'application/pdf', name, ownerItemId: item.id });
  const log = [`${pages.length} trang → ${blocks.length} khối`];
  if (!blocks.length) log.push('PDF không có lớp chữ (bản quét): dùng Quét tài liệu + OCR để lấy chữ');
  app.store.tx('importPdf', () => {
    for (const b of app.store.list('block', (b) => b.pageId === item.id)) app.store.destroy(b.id);
    let after: ID | null = null;
    const first = insertBlock(app, item.id, { type: 'pdf', props: { assetId: asset.id, caption: 'Tệp gốc: ' + name } });
    after = first.id;
    for (const b of blocks) after = insertBlock(app, item.id, { afterId: after, type: b.type, text: b.text }).id;
  });
  return { item, log };
}

/** Bộ đọc dùng pdf.js (truyền module vào để chạy được cả trình duyệt lẫn Node). */
export function pdfjsExtractor(pdfjs: any): PdfExtractor {
  return async (bytes) => {
    const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
    const doc = await task.promise;
    const pages: PdfPageText[] = [];
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        pages.push({
          height: page.view?.[3],
          items: tc.items.filter((it: any) => typeof it.str === 'string').map((it: any) => ({ str: it.str, x: it.transform[4], y: it.transform[5], h: Math.abs(it.height || it.transform[3]) || 10, w: it.width })),
        });
      }
    } finally { await task.destroy(); }
    return pages;
  };
}
