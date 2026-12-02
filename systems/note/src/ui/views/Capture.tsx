import { scrollOffset, stitchScroll, type Rgba } from '../../core/imaging';
import React, { useEffect, useRef, useState } from 'react';
import { useRt, useCmd, go, itemHref, useAssetUrl } from '../runtime';
import { Topbar, Icon } from '../App';
import { createAsset, setAnnotations, createRedactedExport, applyRedactionToPixels } from '../../core/assets';
import { insertCapturedAssets, type CaptureTarget } from '../../core/pages';
import type { AnnotationShape, ID } from '../../core/types';
import { AnnotationShapes } from './Page';
import { uid } from '../../core/util';

/** Phiên chụp: đích ghi lại TRƯỚC khi chụp + chuỗi ảnh theo thứ tự. */
export const session: { target?: CaptureTarget & { label?: string }; ids: ID[]; batch: string } = { ids: JSON.parse(sessionStorage.getItem('taki:cap') ?? '[]'), batch: uid('cap'), target: JSON.parse(sessionStorage.getItem('taki:capTarget') ?? 'null') ?? undefined };
const persist = () => { try { sessionStorage.setItem('taki:cap', JSON.stringify(session.ids)); sessionStorage.setItem('taki:capTarget', JSON.stringify(session.target ?? null)); } catch { /* */ } };

export function hotkeyOf(prefs: any): string { return prefs?.captureHotkey ?? 'Ctrl+Shift+4'; }
const matchHotkey = (e: KeyboardEvent, hk: string) => {
  const p = hk.toLowerCase().split('+');
  const key = p[p.length - 1];
  return (p.includes('ctrl') ? e.ctrlKey || e.metaKey : true) && (p.includes('shift') ? e.shiftKey : !e.shiftKey) && (p.includes('alt') ? e.altKey : !e.altKey) && (e.key.toLowerCase() === key || e.code.toLowerCase() === 'digit' + key);
};

export function useCaptureHotkey() {
  const { rt } = useRt();
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const hk = hotkeyOf(rt.store.meta['prefs:' + rt.userId]);
      if (matchHotkey(e, hk)) { e.preventDefault(); window.dispatchEvent(new CustomEvent('taki:capture')); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); window.dispatchEvent(new CustomEvent('taki:palette')); }
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [rt]);
}

declare global {
  interface Window {
    takiDesktop?: {
      info(): Promise<{ platform: string; dataDir: string; hotkey: string; version: string; session: string | null }>;
      captureScreens(): Promise<{ screens?: { id: string; name: string; scaleFactor: number; png: Uint8Array }[]; error?: string; guide?: string }>;
      captureWindows(): Promise<{ id: string; name: string; png: Uint8Array }[]>;
      setHotkey(hk: string): Promise<{ ok: boolean; conflict: boolean; accelerator: string }>;
      chooseDataDir(): Promise<{ ok: boolean; error?: string; restart?: boolean; dataDir?: string }>;
      relaunch(): Promise<void>;
      onNativeCapture(cb: (d: { trigger: string; screens?: any[]; error?: string; guide?: string }) => void): () => void;
      onHotkeyConflict(cb: (d: { accelerator: string }) => void): () => void;
    };
  }
}
const pngBitmap = (png: Uint8Array) => createImageBitmap(new Blob([png as any], { type: 'image/png' }));

type Phase = { k: 'idle' } | { k: 'menu' } | { k: 'pick'; options: { id: string; name: string; png: Uint8Array }[]; mode: 'region' | 'window' | 'screen' } | { k: 'select'; frame: ImageBitmap; url: string; scroll?: { stream: MediaStream; video: HTMLVideoElement } } | { k: 'scrolling'; frames: number; height: number; note?: string } | { k: 'denied'; reason: string } | { k: 'countdown'; n: number };

export function CaptureOverlay() {
  const { rt, toast } = useRt();
  const [ph, setPh] = useState<Phase>({ k: 'idle' });
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [delay, setDelay] = useState(0);
  useEffect(() => {
    const f = () => {
      // Ghi đích chèn trước khi chụp
      const t = window.__takiCaptureTarget;
      session.target = t ? { ...t, workspaceId: rt.workspaceId, label: t.pageId ? rt.store.get(t.pageId, 'item')?.title : t.boardId ? rt.store.get(t.boardId, 'item')?.title : undefined } : { workspaceId: rt.workspaceId };
      persist();
      setPh({ k: 'menu' });
    };
    window.addEventListener('taki:capture', f);
    return () => window.removeEventListener('taki:capture', f);
  }, [rt]);
  useEffect(() => {
    if (ph.k === 'idle') return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPh({ k: 'idle' }); setRect(null); } };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [ph.k]);

  const fromPng = async (png: Uint8Array, mode: 'region' | 'window' | 'screen') => {
    const frame = await pngBitmap(png);
    if (mode === 'region') { const c = document.createElement('canvas'); c.width = frame.width; c.height = frame.height; c.getContext('2d')!.drawImage(frame, 0, 0); setPh({ k: 'select', frame, url: c.toDataURL() }); }
    else await save(frame, { x: 0, y: 0, w: frame.width, h: frame.height }, mode);
  };
  /** Bản desktop: ảnh do hệ điều hành cấp (đủ độ phân giải theo DPI từng màn hình). */
  const grabNative = async (mode: 'region' | 'window' | 'screen') => {
    const d = window.takiDesktop!;
    if (delay) for (let n = delay; n > 0; n--) { setPh({ k: 'countdown', n }); await new Promise((r) => setTimeout(r, 1000)); }
    if (mode === 'window') { const ws = await d.captureWindows(); if (!ws.length) { setPh({ k: 'denied', reason: 'Không lấy được danh sách cửa sổ (Wayland cần xdg-desktop-portal).' }); return; } setPh({ k: 'pick', options: ws, mode }); return; }
    const r = await d.captureScreens();
    if (r.error || !r.screens?.length) { setPh({ k: 'denied', reason: r.guide ?? 'Hệ điều hành không cho chụp màn hình.' }); return; }
    if (r.screens.length > 1) { setPh({ k: 'pick', options: r.screens.map((s) => ({ id: s.id, name: `${s.name} (×${s.scaleFactor})`, png: s.png })), mode }); return; }
    await fromPng(r.screens[0].png, mode);
  };
  useEffect(() => {
    const d = window.takiDesktop; if (!d) return;
    const off1 = d.onNativeCapture(async (data) => {
      const t = window.__takiCaptureTarget;
      session.target = t ? { ...t, workspaceId: rt.workspaceId } : { workspaceId: rt.workspaceId }; persist();
      if (data.error || !data.screens?.length) { setPh({ k: 'denied', reason: data.guide ?? 'Hệ điều hành không cho chụp màn hình.' }); return; }
      if (data.screens.length > 1) setPh({ k: 'pick', options: data.screens.map((s: any) => ({ id: s.id, name: `${s.name} (×${s.scaleFactor})`, png: s.png })), mode: 'region' });
      else await fromPng(data.screens[0].png, 'region');
    });
    const off2 = d.onHotkeyConflict((c) => toast({ text: `Phím tắt ${c.accelerator} đang bị ứng dụng khác dùng. Đổi trong Cài đặt → Chụp.`, kind: 'warn' }));
    return () => { off1(); off2(); };
  }, [rt]);
  const grab = async (mode: 'region' | 'window' | 'screen') => {
    if (window.takiDesktop) return grabNative(mode);
    if (!navigator.mediaDevices?.getDisplayMedia) { setPh({ k: 'denied', reason: 'Trình duyệt hoặc hệ điều hành này không cho phép chụp màn hình từ web.' }); return; }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: mode === 'window' ? 'window' : 'monitor' } as any, audio: false, preferCurrentTab: false } as any);
    } catch (e: any) {
      setPh({ k: 'denied', reason: e?.name === 'NotAllowedError' ? 'Bạn hoặc hệ điều hành đã từ chối quyền chụp màn hình.' : 'Không mở được nguồn chụp: ' + (e?.message ?? e) });
      return;
    }
    if (delay) for (let n = delay; n > 0; n--) { setPh({ k: 'countdown', n }); await new Promise((r) => setTimeout(r, 1000)); }
    const track = stream.getVideoTracks()[0];
    const video = document.createElement('video');
    video.srcObject = stream; video.muted = true; await video.play();
    await new Promise((r) => setTimeout(r, 200));
    const frame = await createImageBitmap(video);
    track.stop();
    if (mode === 'region') {
      const c = document.createElement('canvas'); c.width = frame.width; c.height = frame.height; c.getContext('2d')!.drawImage(frame, 0, 0);
      setPh({ k: 'select', frame, url: c.toDataURL() });
    } else await save(frame, { x: 0, y: 0, w: frame.width, h: frame.height }, mode);
  };

  /** Chụp cuộn: mở nguồn chụp, chọn vùng nội dung cuộn, rồi lấy khung liên tục khi người dùng cuộn và ghép lại. */
  const scrollRun = useRef<{ stop: () => void } | null>(null);
  const grabScroll = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) { setPh({ k: 'denied', reason: 'Trình duyệt hoặc hệ điều hành này không cho phép chụp màn hình từ web.' }); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'window' } as any, audio: false } as any); }
    catch (e: any) { setPh({ k: 'denied', reason: e?.name === 'NotAllowedError' ? 'Bạn hoặc hệ điều hành đã từ chối quyền chụp màn hình.' : 'Không mở được nguồn chụp: ' + (e?.message ?? e) }); return; }
    const video = document.createElement('video'); video.srcObject = stream; video.muted = true; await video.play();
    await new Promise((r) => setTimeout(r, 200));
    const frame = await createImageBitmap(video);
    const c = document.createElement('canvas'); c.width = frame.width; c.height = frame.height; c.getContext('2d')!.drawImage(frame, 0, 0);
    setPh({ k: 'select', frame, url: c.toDataURL(), scroll: { stream, video } });
  };
  const startScrolling = (sc: { stream: MediaStream; video: HTMLVideoElement }, r: { x: number; y: number; w: number; h: number }) => {
    const W = Math.max(1, Math.round(r.w)), H = Math.max(1, Math.round(r.h));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    const frames: Rgba[] = [];
    let height = H, stopped = false;
    const MAX_H = 30000; // giới hạn canvas của trình duyệt
    const grabOne = () => {
      ctx.drawImage(sc.video, r.x, r.y, r.w, r.h, 0, 0, W, H);
      const d = ctx.getImageData(0, 0, W, H);
      const f: Rgba = { data: d.data, width: W, height: H };
      const last = frames[frames.length - 1];
      if (!last) { frames.push(f); return; }
      const o = scrollOffset(last, f);
      if (o.dy > 0) { frames.push(f); height += o.dy; setPh({ k: 'scrolling', frames: frames.length, height }); }
      else if (o.dy < 0) setPh({ k: 'scrolling', frames: frames.length, height, note: 'Cuộn quá nhanh — cuộn chậm lại một chút' });
      if (height > MAX_H) finish('Đã đạt chiều cao tối đa');
    };
    const timer = setInterval(grabOne, 250);
    grabOne();
    setPh({ k: 'scrolling', frames: 1, height });
    const finish = async (note?: string) => {
      if (stopped) return; stopped = true;
      clearInterval(timer); sc.stream.getTracks().forEach((t) => t.stop()); scrollRun.current = null;
      const { image, skipped } = stitchScroll(frames);
      const out = document.createElement('canvas'); out.width = image.width; out.height = image.height;
      out.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
      const bm = await createImageBitmap(out);
      if (note || skipped) toast({ text: [note, skipped ? `Bỏ ${skipped} khung không khớp` : ''].filter(Boolean).join(' · '), kind: 'warn' });
      await save(bm, { x: 0, y: 0, w: bm.width, h: bm.height }, 'scroll');
    };
    scrollRun.current = { stop: () => finish() };
    sc.stream.getVideoTracks()[0].addEventListener('ended', () => finish());
  };

  const save = async (frame: ImageBitmap, r: { x: number; y: number; w: number; h: number }, mode: string) => {
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(r.w)); c.height = Math.max(1, Math.round(r.h));
    c.getContext('2d')!.drawImage(frame, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
    const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try {
      const a = await createAsset(rt.app, rt.blobs, { bytes, mime: 'image/png', name: `chup-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`, width: c.width, height: c.height, capture: { mode, at: Date.now(), seq: session.ids.length, batchId: session.batch } });
      session.ids.push(a.id); persist();
      setPh({ k: 'idle' }); setRect(null);
      go('#/capture');
    } catch (e: any) { toast({ text: e.message, kind: 'error' }); }
  };

  if (ph.k === 'idle') return null;
  if (ph.k === 'menu') return (
    <div className="shade fixed" role="dialog" aria-modal="true" aria-label="Chụp màn hình">
      <div className="modal">
        <div className="modalhead row spread"><h2>Chụp</h2><button className="btn ghost square" aria-label="Hủy" onClick={() => setPh({ k: 'idle' })}>✕</button></div>
        <div className="modalbody stack">
          {session.target?.label && <div className="hint ok">Ảnh sẽ chèn vào “{session.target.label}”, ngay sau vị trí đang viết.</div>}
          <div className="grid g3">
            <button className="card tile" onClick={() => grab('region')}><span className="symbol"><Icon c="⊡" /></span><strong>Chọn vùng</strong><small>Kéo để chọn</small></button>
            <button className="card tile" onClick={() => grab('window')}><span className="symbol"><Icon c="▭" /></span><strong>Cửa sổ</strong><small>Chọn trong hộp thoại hệ thống</small></button>
            <button className="card tile" onClick={() => grab('screen')}><span className="symbol"><Icon c="▣" /></span><strong>Toàn màn hình</strong><small>Hỗ trợ nhiều màn hình</small></button>
            <button className="card tile" data-testid="scroll-capture" onClick={grabScroll}><span className="symbol"><Icon c="⇣" /></span><strong>Chụp cuộn</strong><small>Chọn vùng rồi cuộn trang</small></button>
          </div>
          <label className="row">Hẹn giờ <select className="field" value={delay} onChange={(e) => setDelay(+e.target.value)}><option value={0}>Không</option><option value={3}>3 giây</option><option value={5}>5 giây</option><option value={10}>10 giây</option></select></label>
          <PasteDrop onFiles={async (files) => { for (const f of files) { const bytes = new Uint8Array(await f.arrayBuffer()); const bm = await createImageBitmap(f).catch(() => undefined); const a = await createAsset(rt.app, rt.blobs, { bytes, mime: f.type, name: f.name || 'dan.png', width: bm?.width, height: bm?.height, capture: { mode: 'paste', at: Date.now(), seq: session.ids.length, batchId: session.batch } }).catch((e) => { toast({ text: e.message, kind: 'error' }); return undefined; }); if (a) session.ids.push(a.id); } persist(); setPh({ k: 'idle' }); go('#/capture'); }} />
          <small className="muted">{window.takiDesktop ? 'Bản desktop: phím tắt hoạt động cả khi ứng dụng ở nền.' : 'Bản web: phím tắt chỉ hoạt động khi tab đang mở.'} Phím tắt: {hotkeyOf(rt.store.meta['prefs:' + rt.userId])} · Esc để hủy.</small>
        </div>
      </div>
    </div>
  );
  if (ph.k === 'pick') return (
    <div className="shade fixed" role="dialog" aria-modal="true" aria-label="Chọn màn hình hoặc cửa sổ">
      <div className="modal wide">
        <div className="modalhead row spread"><h2>{ph.mode === 'window' ? 'Chọn cửa sổ' : 'Chọn màn hình'}</h2><button className="btn ghost square" aria-label="Hủy" onClick={() => setPh({ k: 'idle' })}>✕</button></div>
        <div className="modalbody grid g3" style={{ maxHeight: '70vh', overflow: 'auto' }}>
          {ph.options.map((o) => <button key={o.id} className="card tile" onClick={() => fromPng(o.png, ph.mode)}><img alt="" src={URL.createObjectURL(new Blob([o.png as any], { type: 'image/png' }))} style={{ width: '100%', maxHeight: 140, objectFit: 'contain' }} /><small className="ellipsis">{o.name}</small></button>)}
        </div>
      </div>
    </div>
  );
  if (ph.k === 'scrolling') return (
    <div className="scrollcap" role="status" aria-live="polite">
      <strong>Đang chụp cuộn</strong><span>{ph.frames} khung · cao {ph.height}px</span>{ph.note && <small>{ph.note}</small>}
      <small>Cuộn trang trong cửa sổ đã chọn, rồi bấm Xong.</small>
      <div className="row"><button className="btn" onClick={() => { scrollRun.current?.stop(); }}>Xong</button></div>
    </div>
  );
  if (ph.k === 'countdown') return <div className="shade fixed"><div className="countdown" aria-live="assertive">{ph.n}</div></div>;
  if (ph.k === 'denied') return (
    <div className="shade fixed" role="dialog" aria-modal="true">
      <div className="modal">
        <div className="modalhead"><h2>Không chụp được màn hình</h2></div>
        <div className="modalbody stack">
          <div className="hint error">{ph.reason}</div>
          <p><strong>macOS:</strong> Cài đặt hệ thống → Quyền riêng tư & Bảo mật → Ghi màn hình → bật cho trình duyệt/ứng dụng, rồi mở lại.<br /><strong>Windows:</strong> Cài đặt → Quyền riêng tư → cho phép ứng dụng ghi màn hình.<br /><strong>Linux Wayland:</strong> cần xdg-desktop-portal; X11 chụp trực tiếp.<br /><strong>Xung đột phím tắt:</strong> ⌘⇧4 trùng ảnh chụp của macOS — đổi phím trong Cài đặt → Chụp.</p>
          <PasteDrop onFiles={async (files) => { for (const f of files) { const bytes = new Uint8Array(await f.arrayBuffer()); const a = await createAsset(rt.app, rt.blobs, { bytes, mime: f.type, name: f.name || 'dan.png', capture: { mode: 'paste', at: Date.now(), seq: session.ids.length, batchId: session.batch } }).catch(() => undefined); if (a) session.ids.push(a.id); } persist(); setPh({ k: 'idle' }); go('#/capture'); }} />
        </div>
        <div className="modalfoot"><button className="btn" onClick={() => setPh({ k: 'idle' })}>Hủy, quay lại</button><button className="btn primary" onClick={() => setPh({ k: 'menu' })}>Thử lại</button></div>
      </div>
    </div>
  );
  // Chọn vùng trên khung hình đã chụp; tọa độ quy đổi theo DPI/tỉ lệ ảnh thật.
  const img = ph.frame;
  return (
    <div className="capture fixed" role="dialog" aria-label="Chọn vùng chụp. Kéo chuột để chọn, Enter để lưu, Esc để hủy" tabIndex={-1}
      onMouseDown={(e) => { start.current = { x: e.clientX, y: e.clientY }; setRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 }); }}
      onMouseMove={(e) => { if (!start.current) return; const s = start.current; setRect({ x: Math.min(s.x, e.clientX), y: Math.min(s.y, e.clientY), w: Math.abs(e.clientX - s.x), h: Math.abs(e.clientY - s.y) }); }}
      onMouseUp={() => { start.current = null; }}>
      <img src={ph.url} alt="" className="captureframe" draggable={false} />
      {rect && rect.w > 4 && (
        <div className="selection live-sel" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <span className="size">{Math.round(rect.w * img.width / innerWidth)} × {Math.round(rect.h * img.height / innerHeight)}</span>
        </div>
      )}
      <div className="capturebar" onMouseDown={(e) => e.stopPropagation()}>
        <button className="btn" onClick={() => { ph.scroll?.stream.getTracks().forEach((t) => t.stop()); setPh({ k: 'idle' }); setRect(null); }}>Hủy</button>
        {ph.scroll ? <>
          <button className="btn" onClick={() => { startScrolling(ph.scroll!, { x: 0, y: 0, w: img.width, h: img.height }); setRect(null); }}>Cả khung</button>
          <button className="btn primary" data-testid="scroll-start" disabled={!rect || rect.w < 5} onClick={() => { const sx = img.width / innerWidth, sy = img.height / innerHeight; startScrolling(ph.scroll!, { x: rect!.x * sx, y: rect!.y * sy, w: rect!.w * sx, h: rect!.h * sy }); setRect(null); }}>Bắt đầu chụp cuộn vùng này</button>
        </> : <>
          <button className="btn" onClick={() => save(img, { x: 0, y: 0, w: img.width, h: img.height }, 'screen')}>Toàn khung</button>
          <button className="btn primary" disabled={!rect || rect.w < 5} onClick={() => { const sx = img.width / innerWidth, sy = img.height / innerHeight; save(img, { x: rect!.x * sx, y: rect!.y * sy, w: rect!.w * sx, h: rect!.h * sy }, 'region'); }}>Lưu vùng</button>
        </>}
      </div>
    </div>
  );
}

function PasteDrop({ onFiles }: { onFiles(f: File[]): void }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} tabIndex={0} className="dropzone" onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) onFiles(f); }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFiles([...e.dataTransfer.files]); }}>
      <strong>Phương án khác:</strong> bấm vào đây rồi dán ảnh (Ctrl/⌘+V), kéo thả tệp, hoặc <label className="blue" style={{ cursor: 'pointer' }}>chọn tệp<input type="file" accept="image/*" multiple hidden onChange={(e) => onFiles([...(e.target.files ?? [])])} /></label>
    </div>
  );
}

/** D19/D21 — Xem trước chuỗi ảnh, đổi thứ tự, chọn vị trí chèn. */
export function CapturePreview() {
  const { rt, toast } = useRt();
  const run = useCmd();
  const [ids, setIds] = useState<ID[]>(session.ids.filter((id) => rt.store.get(id, 'asset')));
  const [sel, setSel] = useState<ID | undefined>(ids[0]);
  const [annot, setAnnot] = useState<ID | null>(null);
  const [fallback, setFallback] = useState<{ inboxId: string; message: string } | null>(null);
  const [pick, setPick] = useState(false);
  const t = session.target;
  const targetPage = t?.pageId ? rt.store.get(t.pageId, 'item') : undefined;
  const anchor = t?.afterBlockId ? rt.store.get(t.afterBlockId, 'block') : undefined;
  const sync = (n: ID[]) => { setIds(n); session.ids = n; persist(); };
  const move = (i: number, d: number) => { const n = [...ids]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); n.forEach((id, k) => rt.store.patch(id, { capture: { ...(rt.store.get(id, 'asset')!.capture as any), seq: k } } as any)); sync(n); };
  const insert = () => {
    const r = run(() => insertCapturedAssets(rt.app, t ?? { workspaceId: rt.workspaceId }, ids));
    if (!r) return;
    sync([]); session.batch = uid('cap');
    if (r.placed === 'inbox') { setFallback({ inboxId: r.inboxId!, message: r.message }); return; }
    toast({ text: r.message, kind: r.placed === 'target' ? 'ok' : 'warn' });
    go(itemHref(r.blockIds[0] && t?.pageId ? r.blockIds[0] : (t?.pageId ?? t?.boardId ?? '')));
  };
  if (fallback) return (
    <>
      <Topbar crumbs={[{ label: 'Chuỗi ảnh' }]} />
      <main className="main tinted" id="main-content"><div className="body narrow">
        <div className="heading"><div><h1>Ảnh đã được giữ an toàn</h1><p>{fallback.message}</p></div></div>
        <div className="hint warn">Đích chèn không còn khả dụng (trang đã đóng, bị xóa hoặc quyền đã bị thu hồi). Ảnh nằm trong Inbox của bạn.</div>
        <div className="row" style={{ marginTop: 14 }}><a className="btn primary" href="#/inbox">Mở Inbox và đổi đích</a><a className="btn" href="#/home">Về trang chủ</a></div>
      </div></main>
    </>
  );
  const current = sel ? rt.store.get(sel, 'asset') : undefined;
  return (
    <>
      <Topbar crumbs={[{ label: t?.label ?? 'Inbox' }, { label: 'Chuỗi ảnh' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll">
        <div className="heading">
          <div><h1>Xem trước chuỗi ảnh</h1><p>{ids.length} ảnh · dùng nút ←/→ hoặc kéo để thay đổi thứ tự.</p></div>
          <div className="row">
            <button className="btn" onClick={() => window.dispatchEvent(new CustomEvent('taki:capture'))}><Icon c="⊡" />Chụp thêm</button>
            <button className="btn" disabled={!sel} onClick={() => { if (!sel) return; const n = ids.filter((x) => x !== sel); sync(n); setSel(n[0]); window.dispatchEvent(new CustomEvent('taki:capture')); }}><Icon c="⟳" />Chụp lại</button>
            <button className="btn primary" disabled={!ids.length} onClick={insert}>→ Chèn {ids.length} ảnh</button>
          </div>
        </div>
        <div className="hint ok row">
          <Icon c="▧" />
          <span className="fill">{targetPage ? <>Chèn vào {targetPage.title}{anchor ? <>, ngay sau khối “{anchor.text.slice(0, 60) || 'đang soạn'}”.</> : ', cuối trang.'}</> : t?.boardId ? 'Chèn vào board đang mở.' : 'Chưa có đích — ảnh sẽ vào Inbox.'}</span>
          <button className="btn" onClick={() => setPick(!pick)}>Đổi vị trí chèn</button>
        </div>
        {pick && <TargetPicker onPick={(tg) => { session.target = tg; persist(); setPick(false); }} />}
        {!ids.length && <div className="card centerstate"><p>Chưa có ảnh trong chuỗi.</p><button className="btn primary" onClick={() => window.dispatchEvent(new CustomEvent('taki:capture'))}>Chụp</button></div>}
        {current && (
          <>
            <h2 className="section">Ảnh đang chọn</h2>
            <div className="cols">
              <div className="card"><Thumb id={current.id} big /></div>
              <div className="card stack">
                <input className="titleinput h2" aria-label="Chú thích" defaultValue={current.caption} key={current.id + 'c'} placeholder="Chú thích ảnh" onBlur={(e) => run(() => rt.store.patch(current.id, { caption: e.target.value } as any))} />
                <small>{current.name} · {current.width} × {current.height} px</small>
                <input className="field" aria-label="Văn bản thay thế" defaultValue={current.altText} key={current.id + 'a'} placeholder="Alt text (mô tả cho trình đọc màn hình)" onBlur={(e) => run(() => rt.store.patch(current.id, { altText: e.target.value } as any))} />
                <button className="btn" onClick={() => setAnnot(current.id)}>✎ Sửa chú thích</button>
              </div>
            </div>
          </>
        )}
        {ids.length > 0 && <h2 className="section">Thứ tự chèn</h2>}
        <div className="grid g3">
          {ids.map((id, i) => (
            <div key={id} className={'card ' + (sel === id ? 'chosen' : '')} draggable onDragStart={(e) => e.dataTransfer.setData('text/cap', String(i))} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const from = +e.dataTransfer.getData('text/cap'); move(from, i - from); }}>
              <button className="btn-reset" style={{ width: '100%' }} onClick={() => setSel(id)} aria-label={`Chọn ảnh ${i + 1}`}><Thumb id={id} /></button>
              <div className="row spread"><small>{String(i + 1).padStart(2, '0')} · {rt.store.get(id, 'asset')?.caption || 'Chưa có chú thích'}</small>
                <div className="row"><button className="btn ghost square" aria-label="Lên trước" disabled={i === 0} onClick={() => move(i, -1)}>←</button><button className="btn ghost square" aria-label="Ra sau" disabled={i === ids.length - 1} onClick={() => move(i, 1)}>→</button><button className="btn ghost square" aria-label="Bỏ ảnh" onClick={() => sync(ids.filter((x) => x !== id))}>✕</button></div></div>
            </div>
          ))}
        </div>
      </div></main>
      {annot && <AnnotateModal assetId={annot} onClose={() => setAnnot(null)} />}
    </>
  );
}

function TargetPicker({ onPick }: { onPick(t: CaptureTarget & { label?: string }): void }) {
  const { rt } = useRt();
  const [q, setQ] = useState('');
  const items = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['page', 'board', 'record'].includes(i.itemType) && i.title.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  return (
    <div className="card stack" style={{ marginTop: 10 }}>
      <input className="field" autoFocus placeholder="Tìm trang, board hoặc bản ghi" value={q} onChange={(e) => setQ(e.target.value)} />
      {items.map((i) => <button key={i.id} className="listrow btn-reset" onClick={() => onPick(i.itemType === 'board' ? { workspaceId: rt.workspaceId, boardId: i.id, label: i.title } : { workspaceId: rt.workspaceId, pageId: i.id, label: i.title })}>{i.title}</button>)}
      <button className="listrow btn-reset" onClick={() => onPick({ workspaceId: rt.workspaceId, label: 'Inbox' })}>Inbox</button>
    </div>
  );
}

export function Thumb({ id, big }: { id: ID; big?: boolean }) {
  const { rt } = useRt();
  const a = rt.store.get(id, 'asset');
  const url = useAssetUrl(id);
  if (!a) return null;
  return url ? <svg viewBox={`0 0 ${a.width ?? 800} ${a.height ?? 500}`} className={big ? 'annot big' : 'annot thumb'} role="img" aria-label={a.altText || a.name}><image href={url} width={a.width ?? 800} height={a.height ?? 500} /><AnnotationShapes shapes={a.annotations} /></svg> : <div className="skeleton" style={{ height: 120 }} />;
}

type Tool = 'arrow' | 'rect' | 'highlight' | 'blur' | 'redact' | 'step' | 'text' | 'pen' | 'crop';
const TOOLS: [Tool, string, string][] = [['arrow', '↗', 'Mũi tên'], ['rect', '▭', 'Khung'], ['step', '①', 'Số bước'], ['highlight', '▬', 'Tô sáng'], ['pen', '✎', 'Nét vẽ'], ['text', 'T', 'Văn bản'], ['blur', '▒', 'Làm mờ'], ['redact', '■', 'Che đặc'], ['crop', '⌗', 'Cắt']];

/** D20 — Trình chú thích: ảnh gốc bất biến, lớp chú thích riêng; D24 — xuất bản đã che. */
export function AnnotateModal({ assetId, onClose }: { assetId: ID; onClose(): void }) {
  const { rt, toast } = useRt();
  const run = useCmd();
  const a = rt.store.get(assetId, 'asset')!;
  const url = useAssetUrl(assetId);
  const [shapes, setShapes] = useState<AnnotationShape[]>(a.annotations);
  const [undoS, setUndoS] = useState<AnnotationShape[][]>([]);
  const [redoS, setRedoS] = useState<AnnotationShape[][]>([]);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState('#dd3c58');
  const [drag, setDrag] = useState<AnnotationShape | null>(null);
  const [crop, setCrop] = useState(a.crop);
  const [rotate, setRotate] = useState<number>(a.rotate ?? 0);
  const svg = useRef<SVGSVGElement>(null);
  const W = a.width ?? 800, H = a.height ?? 500;
  const pt = (e: React.PointerEvent) => { const r = svg.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }; };
  const commit = (n: AnnotationShape[]) => { setUndoS([...undoS, shapes]); setRedoS([]); setShapes(n); };
  const down = (e: React.PointerEvent) => {
    const p = pt(e);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (tool === 'step') { commit([...shapes, { t: 'step', x: p.x, y: p.y, n: shapes.filter((s) => s.t === 'step').length + 1 }]); return; }
    if (tool === 'text') { const txt = prompt('Văn bản'); if (txt) commit([...shapes, { t: 'text', x: p.x, y: p.y, text: txt, color }]); return; }
    if (tool === 'arrow') setDrag({ t: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, color });
    else if (tool === 'pen') setDrag({ t: 'pen', points: [p], color });
    else setDrag({ t: tool as any, x: p.x, y: p.y, w: 0, h: 0, color } as any);
  };
  const moveP = (e: React.PointerEvent) => {
    if (!drag) return; const p = pt(e);
    if (drag.t === 'arrow') setDrag({ ...drag, x2: p.x, y2: p.y });
    else if (drag.t === 'pen') setDrag({ ...drag, points: [...drag.points, p] });
    else { const s: any = drag; setDrag({ ...s, w: p.x - s.x, h: p.y - s.y }); }
  };
  const up = () => {
    if (!drag) return;
    let d: any = drag;
    if ('w' in d) d = { ...d, x: Math.min(d.x, d.x + d.w), y: Math.min(d.y, d.y + d.h), w: Math.abs(d.w), h: Math.abs(d.h) };
    if ((tool as string) === 'crop') setCrop({ x: d.x, y: d.y, w: d.w, h: d.h });
    else commit([...shapes, d]);
    setDrag(null);
  };
  const save = () => { run(() => setAnnotations(rt.app, assetId, shapes, { crop, rotate: rotate as any }), 'Đã lưu lớp chú thích (ảnh gốc giữ nguyên)'); onClose(); };
  /** Gộp lớp + che đặc thành raster mới; không mang metadata, không mang ảnh gốc. */
  const exportRedacted = async () => {
    if (!url) return;
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0, W, H);
    const svgEl = new XMLSerializer().serializeToString(svg.current!.querySelector('.layer')!.cloneNode(true));
    const ov = new Image(); ov.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${svgEl}</svg>`);
    await ov.decode().catch(() => {});
    ctx.drawImage(ov, 0, 0);
    const rects = shapes.filter((s) => s.t === 'redact' || s.t === 'blur') as any[];
    const id = ctx.getImageData(0, 0, W, H); applyRedactionToPixels(id.data, W, H, rects); ctx.putImageData(id, 0, 0);
    let out = c;
    if (crop) { out = document.createElement('canvas'); out.width = crop.w; out.height = crop.h; out.getContext('2d')!.drawImage(c, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h); }
    const blob: Blob = await new Promise((r) => out.toBlob((b) => r(b!), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const red = await createRedactedExport(rt.app, rt.blobs, assetId, bytes, out.width, out.height).catch((e) => { toast({ text: e.message, kind: 'error' }); return undefined; });
    if (!red) return;
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = red.name; link.click();
    toast({ text: `Đã xuất ${red.name}: raster đã che, không kèm ảnh gốc, metadata hay chữ OCR vùng che.`, kind: 'ok' });
  };
  const preview = drag ? [...shapes, drag] : shapes;
  return (
    <div className="shade fixed" role="dialog" aria-modal="true" aria-label="Chú thích ảnh">
      <div className="modal wide annotmodal">
        <div className="toolrow">
          {TOOLS.map(([k, ic, label]) => <button key={k} className={'btn square ' + (tool === k ? 'soft' : 'ghost')} aria-pressed={tool === k} title={label} aria-label={label} onClick={() => setTool(k)}>{ic}</button>)}
          <input type="color" aria-label="Màu" value={color} onChange={(e) => setColor(e.target.value)} />
          <button className="btn ghost square" aria-label="Xoay" onClick={() => setRotate((rotate + 90) % 360)}>⟳</button>
          <span className="sep" />
          <button className="btn ghost" disabled={!undoS.length} onClick={() => { setRedoS([...redoS, shapes]); setShapes(undoS[undoS.length - 1]); setUndoS(undoS.slice(0, -1)); }}>↶ Hoàn tác</button>
          <button className="btn ghost" disabled={!redoS.length} onClick={() => { setUndoS([...undoS, shapes]); setShapes(redoS[redoS.length - 1]); setRedoS(redoS.slice(0, -1)); }}>↷ Làm lại</button>
          <button className="btn ghost" onClick={() => commit([])}>Xóa lớp</button>
          <div className="right row"><button className="btn" onClick={exportRedacted}>⇩ Xuất bản đã che</button><button className="btn" onClick={onClose}>Hủy</button><button className="btn primary" onClick={save}>Lưu</button></div>
        </div>
        <div className="stagebody">
          {url ? (
            <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="annot editing" onPointerDown={down} onPointerMove={moveP} onPointerUp={up} style={{ transform: `rotate(${rotate}deg)`, touchAction: 'none' }}>
              <image href={url} width={W} height={H} />
              <g className="layer"><AnnotationShapes shapes={preview} /></g>
              {crop && <rect x={crop.x} y={crop.y} width={crop.w} height={crop.h} fill="none" stroke="#2155d9" strokeDasharray="8 6" strokeWidth={3} />}
              {drag && (tool as string) === 'crop' && 'w' in drag && <rect x={Math.min((drag as any).x, (drag as any).x + (drag as any).w)} y={Math.min((drag as any).y, (drag as any).y + (drag as any).h)} width={Math.abs((drag as any).w)} height={Math.abs((drag as any).h)} fill="#2155d922" stroke="#2155d9" />}
            </svg>
          ) : <div className="skeleton" style={{ width: 600, height: 300 }} />}
        </div>
        <div className="modalfoot" style={{ justifyContent: 'flex-start' }}><small className="muted">Ảnh gốc bất biến · chú thích là lớp riêng, sửa lại được · {shapes.length} đối tượng · Che đặc khi xuất sẽ gộp thành raster và loại chữ OCR trong vùng che.</small></div>
      </div>
    </div>
  );
}
