/// <reference types="vite/client" />
// pdf.js nạp khi cần (không làm nặng lần mở đầu). Worker đóng gói cục bộ, chạy offline.
import type { PdfExtractor } from '../core/pdfimport';
import { pdfjsExtractor } from '../core/pdfimport';

let ex: Promise<PdfExtractor> | null = null;
export function pdfExtractor(): Promise<PdfExtractor> {
  ex ??= (async () => {
    const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    return pdfjsExtractor(pdfjs);
  })();
  return ex;
}
