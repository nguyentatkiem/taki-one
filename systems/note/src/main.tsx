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
bootRuntime().then((rt) => {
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
