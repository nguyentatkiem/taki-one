import React, { useState } from 'react';
import { useRt, useCmd, go, itemHref } from '../runtime';
import { Topbar, Icon } from '../App';
import { createAsset } from '../../core/assets';
import { jpegsToPdf } from '../../core/pdf';
import { insertBlock, quickCapture } from '../../core/pages';

type ScanPage = { id: string; url: string; bmp: ImageBitmap; rotate: number; enhance: boolean; crop?: { x: number; y: number; w: number; h: number } };

async function render(p: ScanPage): Promise<HTMLCanvasElement> {
  const src = p.crop ?? { x: 0, y: 0, w: p.bmp.width, h: p.bmp.height };
  const rot = p.rotate % 180 !== 0;
  const c = document.createElement('canvas'); c.width = rot ? src.h : src.w; c.height = rot ? src.w : src.h;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2); ctx.rotate((p.rotate * Math.PI) / 180);
  if (p.enhance) ctx.filter = 'grayscale(1) contrast(1.6) brightness(1.08)';
  ctx.drawImage(p.bmp, src.x, src.y, src.w, src.h, -src.w / 2, -src.h / 2, src.w, src.h);
  return c;
}

/** M03/M04 — Quét tài liệu: chụp nhiều trang, xoay, cắt lề, tăng tương phản, sắp thứ tự, tạo PDF. */
export function ScanView() {
  const { rt, toast } = useRt();
  const run = useCmd();
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [name, setName] = useState('Scan ' + new Date().toLocaleDateString('vi-VN').replace(/\//g, '-'));
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const add = async (files: File[]) => {
    const next: ScanPage[] = [];
    for (const f of files) { try { const bmp = await createImageBitmap(f); next.push({ id: Math.random().toString(36).slice(2), url: URL.createObjectURL(f), bmp, rotate: 0, enhance: true, crop: { x: bmp.width * 0.03, y: bmp.height * 0.03, w: bmp.width * 0.94, h: bmp.height * 0.94 } }); } catch { toast({ text: 'Không đọc được ảnh ' + f.name, kind: 'error' }); } }
    setPages((p) => [...p, ...next]);
  };
  const upd = (id: string, p: Partial<ScanPage>) => setPages((x) => x.map((y) => (y.id === id ? { ...y, ...p } : y)));
  const move = (i: number, d: number) => setPages((x) => { const n = [...x]; const [y] = n.splice(i, 1); n.splice(i + d, 0, y); return n; });
  const camera = async () => {
    try { const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); s.getTracks().forEach((t) => t.stop()); (document.getElementById('scan-cam') as HTMLInputElement).click(); }
    catch { setDenied(true); }
  };
  const makePdf = async (dest: 'inbox' | 'page') => {
    setBusy(true);
    try {
      const jpgs = [];
      for (const p of pages) { const c = await render(p); const b: Blob = await new Promise((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.85)); jpgs.push({ jpeg: new Uint8Array(await b.arrayBuffer()), width: c.width, height: c.height }); }
      const pdf = jpegsToPdf(jpgs, name);
      const a = await createAsset(rt.app, rt.blobs, { bytes: pdf, mime: 'application/pdf', name: name + '.pdf' });
      if (dest === 'inbox') { run(() => quickCapture(rt.app, { type: 'file', text: name + '.pdf (' + pages.length + ' trang)', assetIds: [a.id], tags: ['scan'] }), 'Đã lưu PDF vào Inbox'); go('#/inbox'); }
      else { const t = window.__takiCaptureTarget?.pageId; if (!t) { toast({ text: 'Chưa có trang đích — đã lưu vào Inbox', kind: 'warn' }); run(() => quickCapture(rt.app, { type: 'file', text: name + '.pdf', assetIds: [a.id] })); go('#/inbox'); } else { run(() => { rt.store.patch(a.id, { ownerItemId: t } as any); insertBlock(rt.app, t, { type: 'pdf', props: { assetId: a.id } }); }, 'Đã chèn PDF vào trang'); go(itemHref(t)); } }
    } catch (e: any) { toast({ text: e.message, kind: 'error' }); }
    setBusy(false);
  };
  return (
    <>
      <Topbar crumbs={[{ label: 'Quét tài liệu' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll narrow">
        <div className="heading"><div><h1>Quét tài liệu</h1><p>Chụp nhiều trang, chỉnh lề, xoay, tăng tương phản rồi tạo PDF.</p></div></div>
        {denied && <div className="hint warn stack"><strong>Camera bị từ chối.</strong><span>Mở Cài đặt trình duyệt → Quyền trang web → Camera → Cho phép. Hoặc chọn ảnh có sẵn từ thư viện.</span></div>}
        <div className="row wrap">
          <button className="btn primary" onClick={camera}><Icon c="◉" />Mở camera</button>
          <label className="btn">Chọn ảnh từ thư viện<input type="file" accept="image/*" multiple hidden onChange={(e) => add([...(e.target.files ?? [])])} /></label>
          <input id="scan-cam" type="file" accept="image/*" capture="environment" hidden onChange={(e) => add([...(e.target.files ?? [])])} />
          <button className="btn ghost" onClick={() => history.back()}>Hủy, quay lại</button>
        </div>
        <div className="grid g3" style={{ marginTop: 16 }}>
          {pages.map((p, i) => (
            <div key={p.id} className="card stack">
              <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 8, background: '#111' }}>
                <img src={p.url} alt={`Trang ${i + 1}`} style={{ width: '100%', transform: `rotate(${p.rotate}deg)`, filter: p.enhance ? 'grayscale(1) contrast(1.6) brightness(1.08)' : undefined }} />
              </div>
              <div className="row spread"><strong>Trang {i + 1}</strong>
                <div className="row"><button className="btn ghost square" aria-label="Lên" disabled={i === 0} onClick={() => move(i, -1)}>←</button><button className="btn ghost square" aria-label="Xuống" disabled={i === pages.length - 1} onClick={() => move(i, 1)}>→</button><button className="btn ghost square" aria-label="Xoay" onClick={() => upd(p.id, { rotate: (p.rotate + 90) % 360 })}>⟳</button><button className="btn ghost square" aria-label="Xóa trang" onClick={() => setPages(pages.filter((x) => x.id !== p.id))}>✕</button></div></div>
              <label className="row"><input type="checkbox" checked={p.enhance} onChange={(e) => upd(p.id, { enhance: e.target.checked })} />Tăng tương phản tài liệu</label>
              <label className="row">Cắt lề <input type="range" min={0} max={20} value={Math.round(((p.crop?.x ?? 0) / p.bmp.width) * 100)} onChange={(e) => { const k = +e.target.value / 100; upd(p.id, { crop: { x: p.bmp.width * k, y: p.bmp.height * k, w: p.bmp.width * (1 - 2 * k), h: p.bmp.height * (1 - 2 * k) } }); }} /></label>
            </div>
          ))}
        </div>
        {pages.length > 0 && <div className="card stack" style={{ marginTop: 16 }}>
          <label><span className="label">Tên tệp PDF</span><input className="field" style={{ width: '100%' }} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="row"><button className="btn primary" disabled={busy} onClick={() => makePdf('inbox')}>Tạo PDF {pages.length} trang → Inbox</button><button className="btn" disabled={busy} onClick={() => makePdf('page')}>Chèn vào trang đang mở</button></div>
          <small className="muted">Phát hiện mép tự động: chưa có (dùng thanh Cắt lề). Ảnh xử lý ngay trên máy.</small>
        </div>}
      </div></main>
    </>
  );
}
