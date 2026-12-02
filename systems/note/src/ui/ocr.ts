import type { OcrEngine } from '../core/assets';
import type { OcrWord } from '../core/types';

/**
 * OCR Việt + Anh bằng tesseract.js chạy trong trình duyệt (WebAssembly).
 * Worker, lõi WASM và dữ liệu ngôn ngữ (vie, eng) được đóng gói trong public/ocr (scripts/copy-ocr-assets.mjs) nên chạy offline.
 * Lỗi → trạng thái Lỗi, có nút Thử lại và cho nhập nội dung thủ công.
 */
let worker: any;
export const tesseractEngine: OcrEngine = {
  name: 'tesseract.js (vie+eng)',
  async recognize(bytes, mime) {
    const T = await import('tesseract.js');
    if (!worker) {
      const base = new URL('ocr/', document.baseURI).href;
      worker = await T.createWorker(['vie', 'eng'], 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base + 'lang', gzip: true, workerBlobURL: false });
    }
    const { data } = await worker.recognize(new Blob([bytes], { type: mime }));
    const words: OcrWord[] = (data.words ?? []).map((w: any) => ({ text: w.text, x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0 }));
    return words;
  },
};
