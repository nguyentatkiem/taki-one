// Chép worker, lõi WASM và dữ liệu ngôn ngữ Việt/Anh của tesseract vào public/ocr để OCR chạy offline.
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'public/ocr');
fs.mkdirSync(path.join(out, 'lang'), { recursive: true });
const nm = (p) => path.join(root, 'node_modules', p);
const copy = (src, dst) => { if (!fs.existsSync(src)) { console.warn('Thiếu', src); return; } fs.copyFileSync(src, dst); };
copy(nm('tesseract.js/dist/worker.min.js'), path.join(out, 'worker.min.js'));
for (const f of fs.readdirSync(nm('tesseract.js-core'))) if (/^tesseract-core.*\.(js|wasm)$/.test(f)) copy(nm('tesseract.js-core/' + f), path.join(out, f));
copy(nm('@tesseract.js-data/vie/4.0.0_best_int/vie.traineddata.gz'), path.join(out, 'lang/vie.traineddata.gz'));
copy(nm('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'), path.join(out, 'lang/eng.traineddata.gz'));
console.log('Đã chép tài nguyên OCR vào public/ocr');
