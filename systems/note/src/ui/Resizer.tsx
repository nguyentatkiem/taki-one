import React, { useEffect, useRef } from 'react';

const LS = (k: string, v?: string) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* */ } return null; };

/** Áp độ rộng đã lưu (theo thiết bị) vào biến CSS khi khởi động. */
export function applySavedWidths() {
  for (const [k, v] of [['taki:sideW', '--side-w'], ['taki:panelW', '--panel-w']]) { const w = Number(LS(k)); if (w) document.documentElement.style.setProperty(v, w + 'px'); }
}

/**
 * Thanh kéo đổi độ rộng panel (F01). Kéo chuột/chạm, hoặc bàn phím (←/→, Home = mặc định).
 * `edge`: panel nằm bên trái tay kéo ('left' — thanh bên) hay bên phải ('right' — bảng bên).
 */
export function Resizer({ cssVar, storageKey, min, max, def, edge, label }: { cssVar: string; storageKey: string; min: number; max: number; def: number; edge: 'left' | 'right'; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const cur = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(cssVar)) || def;
  const set = (w: number) => { const v = Math.round(Math.min(max, Math.max(min, w))); document.documentElement.style.setProperty(cssVar, v + 'px'); LS(storageKey, String(v)); ref.current?.setAttribute('aria-valuenow', String(v)); };
  useEffect(() => { ref.current?.setAttribute('aria-valuenow', String(cur())); }, []);
  return (
    <div ref={ref} className={'resizer ' + edge} role="separator" aria-orientation="vertical" aria-label={label} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault(); const x0 = e.clientX, w0 = cur();
        (e.target as Element).setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => set(edge === 'left' ? w0 + (ev.clientX - x0) : w0 - (ev.clientX - x0));
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
        document.body.classList.add('resizing');
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      }}
      onDoubleClick={() => set(def)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === 'ArrowLeft') { e.preventDefault(); set(cur() + (edge === 'left' ? -step : step)); }
        if (e.key === 'ArrowRight') { e.preventDefault(); set(cur() + (edge === 'left' ? step : -step)); }
        if (e.key === 'Home') { e.preventDefault(); set(def); }
      }} />
  );
}
