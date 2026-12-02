import React, { useRef, useState } from 'react';
import { detectDocumentQuad, warpPerspective, quadSize, type Quad } from '../../core/imaging';
import { useRt, useCmd, go, itemHref } from '../runtime';
import { Topbar, Icon } from '../App';
import { createAsset } from '../../core/assets';
import { jpegsToPdf } from '../../core/pdf';
import { insertBlock, quickCapture } from '../../core/pages';

type ScanPage = { id: string; url: string; bmp: ImageBitmap; rotate: number; enhance: boolean; crop?: { x: number; y: number; w: number; h: number }; quad?: Quad; detected?: boolean };

function pixels(bmp: ImageBitmap, maxSide = Infinity) {
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d', { willReadFrequently: true })!; ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  return { img: { data: d.data, width: c.width, height: c.height }, k };
}
/** Phát hiện mép giấy trên bản thu nhỏ, quy về tọa độ ảnh gốc. */
function detect(bmp: ImageBitmap): Quad | undefined {
  const { img, k } = pixels(bmp, 900);
  const r = detectDocumentQuad(img);
  return r ? (r.quad.map((p) => ({ x: p.x / k, y: p.y / k })) as Quad) : undefined;
}

async function render(p: ScanPage): Promise<HTMLCanvasElement> {
  if (p.quad) {
    // Nắn phối cảnh theo 4 góc, giới hạn cạnh dài 2400px
    const sz = quadSize(p.quad); const k = Math.min(1, 2400 / Math.max(sz.width, sz.height));
    const { img } = pixels(p.bmp);
    const flat = warpPerspective(img, p.quad, { width: Math.round(sz.width * k), height: Math.round(sz.height * k) });
    const fc = document.createElement('canvas'); fc.width = flat.width; fc.height = flat.height;
    fc.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(flat.data), flat.width, flat.height), 0, 0);
    return render({ ...p, quad: undefined, crop: undefined, bmp: await createImageBitmap(fc) });
  }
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
    for (const f of files) { try { const bmp = await createImageBitmap(f); const quad = detect(bmp); next.push({ id: Math.random().toString(36).slice(2), url: URL.createObjectURL(f), bmp, rotate: 0, enhance: true, quad, detected: !!quad, crop: quad ? undefined : { x: bmp.width * 0.03, y: bmp.height * 0.03, w: bmp.width * 0.94, h: bmp.height * 0.94 } }); } catch { toast({ text: 'Không đọc được ảnh ' + f.name, kind: 'error' }); } }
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
                <div style={{ position: 'relative', transform: `rotate(${p.rotate}deg)` }}>
                  <img src={p.url} alt={`Trang ${i + 1}`} style={{ width: '100%', display: 'block', filter: p.enhance ? 'grayscale(1) contrast(1.6) brightness(1.08)' : undefined }} />
                  {p.quad && <QuadEditor w={p.bmp.width} h={p.bmp.height} quad={p.quad} onChange={(q) => upd(p.id, { quad: q })} />}
                </div>
              </div>
              <div className="row wrap" data-testid="scan-edge">
                {p.quad ? <small className={p.detected ? 'ok' : ''}>{p.detected ? '✓ Đã phát hiện mép giấy — kéo 4 góc để chỉnh' : 'Kéo 4 góc để chỉnh'}</small> : <small className="muted">Không chắc mép giấy — dùng Cắt lề hoặc đặt góc thủ công</small>}
                {p.quad ? <button className="btn ghost" onClick={() => upd(p.id, { quad: undefined, crop: { x: 0, y: 0, w: p.bmp.width, h: p.bmp.height } })}>Bỏ nắn mép</button>
                  : <button className="btn ghost" onClick={() => { const w = p.bmp.width, h = p.bmp.height; upd(p.id, { quad: [{ x: w * 0.08, y: h * 0.08 }, { x: w * 0.92, y: h * 0.08 }, { x: w * 0.92, y: h * 0.92 }, { x: w * 0.08, y: h * 0.92 }], detected: false }); }}>Đặt 4 góc</button>}
              </div>
              <div className="row spread"><strong>Trang {i + 1}</strong>
                <div className="row"><button className="btn ghost square" aria-label="Lên" disabled={i === 0} onClick={() => move(i, -1)}>←</button><button className="btn ghost square" aria-label="Xuống" disabled={i === pages.length - 1} onClick={() => move(i, 1)}>→</button><button className="btn ghost square" aria-label="Xoay" onClick={() => upd(p.id, { rotate: (p.rotate + 90) % 360 })}>⟳</button><button className="btn ghost square" aria-label="Xóa trang" onClick={() => setPages(pages.filter((x) => x.id !== p.id))}>✕</button></div></div>
              <label className="row"><input type="checkbox" checked={p.enhance} onChange={(e) => upd(p.id, { enhance: e.target.checked })} />Tăng tương phản tài liệu</label>
              {!p.quad && <label className="row">Cắt lề <input type="range" min={0} max={20} value={Math.round(((p.crop?.x ?? 0) / p.bmp.width) * 100)} onChange={(e) => { const k = +e.target.value / 100; upd(p.id, { crop: { x: p.bmp.width * k, y: p.bmp.height * k, w: p.bmp.width * (1 - 2 * k), h: p.bmp.height * (1 - 2 * k) } }); }} /></label>}
            </div>
          ))}
        </div>
        {pages.length > 0 && <div className="card stack" style={{ marginTop: 16 }}>
          <label><span className="label">Tên tệp PDF</span><input className="field" style={{ width: '100%' }} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="row"><button className="btn primary" disabled={busy} onClick={() => makePdf('inbox')}>Tạo PDF {pages.length} trang → Inbox</button><button className="btn" disabled={busy} onClick={() => makePdf('page')}>Chèn vào trang đang mở</button></div>
          <small className="muted">Mép giấy được phát hiện tự động và nắn phẳng phối cảnh. Ảnh xử lý ngay trên máy, không gửi đi.</small>
        </div>}
      </div></main>
    </>
  );
}

/** Bốn góc kéo được trên ảnh (tọa độ ảnh gốc). */
function QuadEditor({ w, h, quad, onChange }: { w: number; h: number; quad: Quad; onChange(q: Quad): void }) {
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const toImg = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: Math.max(0, Math.min(w, ((e.clientX - r.left) / r.width) * w)), y: Math.max(0, Math.min(h, ((e.clientY - r.top) / r.height) * h)) }; };
  const rad = Math.max(w, h) / 45;
  return (
    <svg ref={ref} className="scanquad" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
      onPointerMove={(e) => { if (drag.current === null) return; const q = [...quad] as Quad; q[drag.current] = toImg(e); onChange(q); }}
      onPointerUp={() => { drag.current = null; }} onPointerLeave={() => { drag.current = null; }}>
      <polygon points={quad.map((p) => `${p.x},${p.y}`).join(' ')} fill="rgba(33,85,217,.12)" stroke="#2155d9" strokeWidth={rad / 3} />
      {quad.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={rad} aria-label={['Góc trên trái', 'Góc trên phải', 'Góc dưới phải', 'Góc dưới trái'][i]}
        onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); drag.current = i; }} />)}
    </svg>
  );
}
