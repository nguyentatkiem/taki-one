import React from 'react';
import { createRoot } from 'react-dom/client';
import './ui/design-ui.css';
import './ui/app.css';
import { App } from './ui/App';
import { RuntimeProvider, bootRuntime } from './ui/runtime';
import { MemoryBlobStore } from './core/assets';
import { processOcrQueue } from './core/assets';
import { tesseractEngine } from './ui/ocr';

const root = createRoot(document.getElementById('root')!);
root.render(<div className="centerstate" style={{ minHeight: '100vh' }}><div className="logo" /><p>Đang mở dữ liệu trên máy…</p></div>);
import { PreUnlock } from './ui/views/Lock';

const lockCfg = (() => { try { return JSON.parse(localStorage.getItem('taki:lock') ?? 'null'); } catch { return null; } })();
// Dữ liệu trên máy được mã hóa: hỏi PIN (và mã 2 lớp nếu bật) trước khi đọc bất kỳ dữ liệu nào
const keyReady: Promise<CryptoKey | undefined> = lockCfg?.vault ? new Promise((resolve) => root.render(<PreUnlock cfg={lockCfg} onOpen={(k) => { (window as any).__takiUnlocked = true; resolve(k); }} />)) : Promise.resolve(undefined);

keyReady.then((key) => { if (key) root.render(<div className="centerstate" style={{ minHeight: '100vh' }}><div className="logo" /><p>Đang giải mã dữ liệu…</p></div>); return bootRuntime(key); }).then((rt) => {
  root.render(<React.StrictMode><RuntimeProvider initial={rt}><App /></RuntimeProvider></React.StrictMode>);
  (window as any).__taki = rt; // hỗ trợ chẩn đoán và kiểm thử e2e
  // Hàng đợi OCR chạy nền khi máy rảnh
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    if (!rt.store.list('asset', (a) => a.ocrStatus === 'queued').length) return;
    busy = true;
    try { await processOcrQueue(rt.app, rt.blobs, tesseractEngine, 1); } finally { busy = false; }
  }, 5000);
  void MemoryBlobStore;
}).catch((e) => root.render(<div className="hint error" style={{ margin: 40 }}>Không mở được dữ liệu: {String(e?.message ?? e)}</div>));
