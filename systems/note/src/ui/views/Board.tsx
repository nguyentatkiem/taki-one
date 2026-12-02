import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRt, useCmd, go, itemHref, useAssetUrl, usePeers } from '../runtime';
import { Topbar, Icon, crumbsFor } from '../App';
import * as B from '../../core/board';
import { readReference, setTaskStatus, createReference } from '../../core/tasks';
import { addComment } from '../../core/pages';
import { suggestStickyGroups } from '../../core/ai';
import { canEdit } from '../../core/permissions';
import { TASK_STATUS_LABEL, type BoardObject, type Item, type TaskStatus } from '../../core/types';
import { AnnotationShapes } from './Page';
import { jpegsToPdf } from '../../core/pdf';

type Tool = 'select' | 'lasso' | 'hand' | 'pen' | 'shape' | 'text' | 'connect' | 'frame' | 'sticky';
const TOOLS: [Tool, string, string][] = [['select', '➤', 'Chọn (V)'], ['lasso', '◌', 'Lasso (L)'], ['hand', '✋', 'Kéo canvas (H)'], ['sticky', '▭', 'Sticky (S)'], ['pen', '✎', 'Bút (P)'], ['shape', '◇', 'Hình (R)'], ['text', 'T', 'Văn bản (T)'], ['connect', '↪', 'Đường nối (C)'], ['frame', '▣', 'Frame (F)']];
const COLORS: [string, string][] = [['#fff0bc', 'Vàng'], ['#ffe2dd', 'Hồng'], ['#d9f5e9', 'Bạc hà'], ['#eae3ff', 'Tím nhạt'], ['#dbeafe', 'Xanh'], ['#ffffff', 'Trắng']];

export function BoardView({ board }: { board: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const editable = canEdit(rt.store, rt.userId, board.id);
  const objs = B.boardObjects(rt.app, board.id);
  const conns = B.boardConnectors(rt.app, board.id);
  const frames = B.frames(rt.app, board.id);
  const [tool, setTool] = useState<Tool>('select');
  const [view, setView] = useState(() => ({ x: 80, y: 120, z: 0.85 }));
  const [sel, setSel] = useState<string[]>([]);
  const [connFrom, setConnFrom] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [penPts, setPenPts] = useState<{ x: number; y: number; p?: number }[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [present, setPresent] = useState<{ i: number; start: number } | null>(null);
  const [showList, setShowList] = useState(false);
  const [voting, setVoting] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ kind: 'move' | 'pan' | 'resize' | 'marquee'; sx: number; sy: number; ids?: string[]; last?: { x: number; y: number }; id?: string; orig?: Map<string, { x: number; y: number; w: number; h: number }> } | null>(null);
  const snapshotOrig = (ids: string[]) => new Map(ids.map((id) => { const o = rt.store.get(id, 'boardObject')!; return [id, { x: o.x, y: o.y, w: o.w, h: o.h }]; }));
  useEffect(() => { window.__takiCaptureTarget = { workspaceId: rt.workspaceId, boardId: board.id }; });

  const toWorld = (cx: number, cy: number) => { const r = wrap.current!.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; };
  const fit = (target?: { x: number; y: number; w: number; h: number }) => {
    const b = target ?? B.bounds(objs); const r = wrap.current?.getBoundingClientRect(); if (!r || !b.w) return;
    const z = Math.min(2, Math.max(0.15, Math.min((r.width - 120) / b.w, (r.height - 160) / b.h)));
    setView({ z, x: (r.width - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z + 30 });
  };
  useEffect(() => { if (objs.length) setTimeout(() => fit(), 0); }, [board.id]);
  useEffect(() => { if (present && frames[present.i]) fit(frames[present.i]); rt.presence.update({ presenting: present ? { itemId: board.id, step: present.i } : undefined }); }, [present?.i, !!present]);
  // Chế độ theo người trình bày: người xem bám frame của người trình bày, có thể thoát bất cứ lúc nào.
  const peers = usePeers(board.id);
  const presenter = peers.find((p) => p.presenting?.itemId === board.id);
  const [following, setFollowing] = useState<string | null>(null);
  const followed = peers.find((p) => p.sessionId === following && p.presenting);
  useEffect(() => { if (followed && frames[followed.presenting!.step]) fit(frames[followed.presenting!.step]); }, [followed?.presenting?.step]);
  useEffect(() => { if (following && !followed) setFollowing(null); }, [!!followed]);
  const lastCursor = useRef(0);

  const onKey = (e: React.KeyboardEvent) => {
    if (editing || (e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    const map: Record<string, Tool> = { l: 'lasso', v: 'select', h: 'hand', s: 'sticky', p: 'pen', r: 'shape', t: 'text', c: 'connect', f: 'frame' };
    if (map[k] && !e.ctrlKey && !e.metaKey) setTool(map[k]);
    if ((k === 'delete' || k === 'backspace') && sel.length && editable) { run(() => B.deleteObjects(rt.app, sel)); setSel([]); }
    if (k.startsWith('arrow') && sel.length && editable) { e.preventDefault(); const d = e.shiftKey ? 32 : 8; run(() => B.moveObjects(rt.app, sel, k === 'arrowleft' ? -d : k === 'arrowright' ? d : 0, k === 'arrowup' ? -d : k === 'arrowdown' ? d : 0)); }
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); rt.store.actorId = rt.userId; e.shiftKey ? rt.store.redo() : rt.store.undo(); }
    if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); setSel(objs.map((o) => o.id)); }
    if (k === 'escape') { setSel([]); setConnFrom(null); setPresent(null); }
    if (present && (k === 'arrowright' || k === ' ')) setPresent({ ...present, i: Math.min(frames.length - 1, present.i + 1) });
    if (present && k === 'arrowleft') setPresent({ ...present, i: Math.max(0, present.i - 1) });
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const w = toWorld(e.clientX, e.clientY);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    if (tool === 'hand' || e.shiftKey && e.altKey) { dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, last: { x: view.x, y: view.y } }; return; }
    if (!editable) { dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, last: { x: view.x, y: view.y } }; return; }
    if (tool === 'pen' || tool === 'lasso') { setPenPts([{ x: w.x, y: w.y, p: e.pressure || 0.5 }]); return; }
    if (tool === 'sticky' || tool === 'shape' || tool === 'text' || tool === 'frame') {
      e.preventDefault(); // giữ focus cho ô sửa chữ vừa tạo
      const o = run(() => B.addObject(rt.app, board.id, { type: tool, x: B.snap(w.x), y: B.snap(w.y) }));
      if (o) { setSel([o.id]); if (tool !== 'frame') setEditing(o.id); }
      setTool('select');
      return;
    }
    setSel([]);
    dragRef.current = { kind: 'marquee', sx: w.x, sy: w.y };
    setMarquee({ x: w.x, y: w.y, w: 0, h: 0 });
  };
  const onMove = (e: React.PointerEvent) => {
    if (Date.now() - lastCursor.current > 60) { lastCursor.current = Date.now(); rt.presence.update({ cursor: toWorld(e.clientX, e.clientY) }); }
    const d = dragRef.current;
    if (penPts) { const w = toWorld(e.clientX, e.clientY); setPenPts([...penPts, { x: w.x, y: w.y, p: e.pressure || 0.5 }]); return; }
    if (!d) return;
    if (d.kind === 'pan') { setView((v) => ({ ...v, x: d.last!.x + e.clientX - d.sx, y: d.last!.y + e.clientY - d.sy })); return; }
    const w = toWorld(e.clientX, e.clientY);
    if (d.kind === 'marquee') { setMarquee({ x: Math.min(d.sx, w.x), y: Math.min(d.sy, w.y), w: Math.abs(w.x - d.sx), h: Math.abs(w.y - d.sy) }); return; }
    if (d.kind === 'move' && d.ids) {
      const dx = w.x - d.last!.x, dy = w.y - d.last!.y;
      if (Math.abs(dx) + Math.abs(dy) < 1) return;
      for (const id of d.ids) { const o = rt.store.get(id, 'boardObject'); if (o && !o.locked) rt.store.entities.set(id, { ...o, x: o.x + dx, y: o.y + dy }); }
      d.last = w; rt.store.emit();
    }
    if (d.kind === 'resize' && d.id) { const o = rt.store.get(d.id, 'boardObject')!; rt.store.entities.set(o.id, { ...o, w: Math.max(40, w.x - o.x), h: Math.max(30, w.y - o.y) }); rt.store.emit(); }
  };
  const onUp = (e: React.PointerEvent) => {
    const d = dragRef.current; dragRef.current = null;
    if (penPts && tool === 'lasso') { setSel(B.objectsInLasso(objs, penPts)); setPenPts(null); return; }
    if (penPts) {
      if (penPts.length > 1) { const bb = B.bounds(penPts.map((p) => ({ ...p, w: 1, h: 1 }))); run(() => B.addObject(rt.app, board.id, { type: 'pen', x: bb.x, y: bb.y, w: Math.max(bb.w, 1), h: Math.max(bb.h, 1), points: penPts.map((p) => ({ x: p.x - bb.x, y: p.y - bb.y, p: p.p })) })); }
      setPenPts(null); return;
    }
    if (d?.kind === 'marquee' && marquee) { setSel(objs.filter((o) => o.x >= marquee.x && o.y >= marquee.y && o.x + o.w <= marquee.x + marquee.w && o.y + o.h <= marquee.y + marquee.h).map((o) => o.id)); setMarquee(null); }
    if ((d?.kind === 'move' || d?.kind === 'resize')) {
      // Ghi một lần khi thả (một bước hoàn tác), có snap lưới
      const ids = d.kind === 'move' ? d.ids! : [d.id!];
      // Kéo chỉ đổi hiển thị; khi thả ghi một giao dịch (một bước hoàn tác), có snap lưới.
      const orig = d.orig!;
      const finals = ids.map((id) => { const o = rt.store.get(id, 'boardObject')!; return { id, x: B.snap(o.x), y: B.snap(o.y), w: Math.round(o.w), h: Math.round(o.h) }; });
      for (const f of finals) { const cur = rt.store.entities.get(f.id)!; rt.store.entities.set(f.id, { ...cur, ...orig.get(f.id) } as any); }
      run(() => rt.store.tx('dragObjects', () => { for (const f of finals) rt.store.patch(f.id, { x: f.x, y: f.y, w: f.w, h: f.h } as any); }));
    }
    void e;
  };
  const startMove = (e: React.PointerEvent, o: BoardObject) => {
    // Công cụ tạo/vẽ được ưu tiên: để sự kiện đi tiếp tới canvas.
    if (['sticky', 'shape', 'text', 'frame', 'pen', 'hand', 'lasso'].includes(tool)) return;
    e.stopPropagation();
    if (tool === 'connect') {
      if (!connFrom) setConnFrom(o.id);
      else { if (connFrom !== o.id) { const lbl = prompt('Nhãn đường nối (có thể để trống)') ?? ''; run(() => B.connect(rt.app, board.id, connFrom, o.id, { label: lbl })); } setConnFrom(null); }
      return;
    }
    if (voting) { run(() => B.vote(rt.app, o.id)); return; }
    let ids = sel.includes(o.id) ? sel : e.shiftKey ? [...sel, o.id] : [o.id];
    if (o.groupId && !e.shiftKey) ids = [...new Set([...ids, ...objs.filter((x) => x.groupId === o.groupId).map((x) => x.id)])];
    if (o.type === 'frame') ids = [...new Set([...ids, ...B.objectsInFrame(rt.app, o).map((x) => x.id)])];
    setSel(ids);
    if (!editable || o.locked) return;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    dragRef.current = { kind: 'move', sx: e.clientX, sy: e.clientY, ids, last: toWorld(e.clientX, e.clientY), orig: snapshotOrig(ids) };
  };
  const wheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) { const r = wrap.current!.getBoundingClientRect(); const cx = e.clientX - r.left, cy = e.clientY - r.top; const z = Math.min(3, Math.max(0.1, view.z * (e.deltaY < 0 ? 1.1 : 0.9))); setView({ z, x: cx - ((cx - view.x) * z) / view.z, y: cy - ((cy - view.y) * z) / view.z }); }
    else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
  };
  const selected = sel.length === 1 ? rt.store.get(sel[0], 'boardObject') : undefined;
  const renderRegion = async (b: { x: number; y: number; w: number; h: number }, pad = 20, scale = 2) => {
    const svgText = boardSvg(rt, objs.filter((o) => o.x < b.x + b.w && o.x + o.w > b.x && o.y < b.y + b.h && o.y + o.h > b.y), conns, { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 });
    const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText); await img.decode();
    const c = document.createElement('canvas'); c.width = (b.w + pad * 2) * scale; c.height = (b.h + pad * 2) * scale;
    const ctx = c.getContext('2d')!; ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0);
    return c;
  };
  const exportPng = async (target?: { x: number; y: number; w: number; h: number }) => {
    const c = await renderRegion(target ?? B.bounds(objs));
    const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = board.title + '.png'; a.click();
  };
  /** PDF: theo frame (mỗi frame một trang) hoặc toàn board chia trang khi lớn. */
  const exportPdf = async (mode: 'frames' | 'board' | 'selection') => {
    const regions = mode === 'frames' ? frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h })) : mode === 'selection' ? [B.bounds(sel.map((id) => rt.store.get(id, 'boardObject')!).filter(Boolean))] : B.pageTiles(B.bounds(objs));
    if (!regions.length || !regions[0].w) { alert('Không có vùng để xuất'); return; }
    const pages = [];
    for (const r of regions) { const c = await renderRegion(r, 20, 1.5); const blob: Blob = await new Promise((res) => c.toBlob((x) => res(x!), 'image/jpeg', 0.9)); pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height }); }
    const pdf = jpegsToPdf(pages, board.title);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([pdf as any], { type: 'application/pdf' })); a.download = board.title + '.pdf'; a.click();
  };
  const elapsed = present ? Math.floor((Date.now() - present.start) / 1000) : 0;
  const [, tick] = useState(0);
  useEffect(() => { if (!present) return; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [present]);

  return (
    <>
      <Topbar crumbs={crumbsFor(rt.app, board.id)} extra={<a className="btn" href={itemHref(board.id) + '/share'}><Icon c="♙" />Chia sẻ</a>} />
      <main className="main" id="main-content" onKeyDown={onKey} tabIndex={-1}>
        <div className="canvas" style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${19 * view.z}px ${19 * view.z}px` }}>
          <div className="canvasbar">
            <span className="symbol"><Icon c="▦" /></span>
            <div><h2>{board.title}</h2><small>Freeform · {rt.store.get(board.parentId, 'item')?.title}</small></div>
            <div className="right row">
              <FrameMenu frames={frames} onJump={(f) => fit(f)} onExport={(f) => exportPng(f)} />
              <button className={'btn ' + (voting ? 'soft' : '')} onClick={() => setVoting(!voting)} aria-pressed={voting}><Icon c="♙" />{voting ? 'Đang bình chọn — bấm thẻ' : 'Bình chọn'}</button>
              <MoreMenu board={board} editable={editable} onExport={() => exportPng()} onPdf={exportPdf} hasSel={sel.length > 0} onList={() => setShowList(!showList)} />
              <button className="btn primary" disabled={!frames.length} onClick={() => setPresent({ i: 0, start: Date.now() })}><Icon c="▷" />Trình chiếu</button>
            </div>
          </div>
          {editable && (
            <div className="tools" role="toolbar" aria-label="Công cụ canvas" aria-orientation="vertical">
              {TOOLS.map(([k, ic, l]) => <button key={k} className={'btn square ' + (tool === k ? 'soft' : 'ghost')} aria-pressed={tool === k} title={l} aria-label={l} onClick={() => { setTool(k); setConnFrom(null); }}>{ic}</button>)}
            </div>
          )}
          <div ref={wrap} className={'world-wrap tool-' + tool} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onWheel={wheel} aria-label="Canvas Freeform" role="application">
            <div className="world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
              {objs.map((o) => <BoardObj key={o.id} o={o} selected={sel.includes(o.id)} connFrom={connFrom === o.id} editing={editing === o.id} editable={editable} onDown={(e) => startMove(e, o)} onEdit={() => editable && setEditing(o.id)} onDone={(t) => { setEditing(null); if (t !== o.text) run(() => B.updateObject(rt.app, o.id, { text: t })); }} onResize={(e) => { e.stopPropagation(); (e.target as Element).setPointerCapture(e.pointerId); dragRef.current = { kind: 'resize', sx: e.clientX, sy: e.clientY, id: o.id, orig: snapshotOrig([o.id]) }; }} />)}
              <svg className="connlayer" style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0, width: 1, height: 1, zIndex: 3, pointerEvents: 'none' }}>
                <defs><marker id="carrow" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#5980cf" /></marker></defs>
                {conns.map((c) => { const g = B.connectorGeometry(rt.app, c); if (!g) return null; return (
                  <g key={c.id}><line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} stroke="#5980cf" strokeWidth={2} markerEnd={c.arrow !== 'none' ? 'url(#carrow)' : undefined} />
                    {c.label && <text x={g.mx} y={g.my - 6} textAnchor="middle" fontSize={12} fill="#2b466e" style={{ paintOrder: 'stroke', stroke: '#f2f6fd', strokeWidth: 4 }}>{c.label}</text>}
                    {editable && <circle cx={g.mx} cy={g.my} r={6} fill="#fff" stroke="#5980cf" style={{ cursor: 'pointer', pointerEvents: 'all' }} onPointerDown={(e) => { e.stopPropagation(); const l = prompt('Nhãn đường nối (xóa hết nội dung + OK để giữ, gõ "xoa" để xóa)', c.label); if (l === 'xoa') run(() => rt.store.destroy(c.id)); else if (l !== null) run(() => rt.store.patch(c.id, { label: l } as any)); }} />}</g>); })}
                {penPts && (tool === 'lasso' ? <polygon points={penPts.map((p) => `${p.x},${p.y}`).join(' ')} fill="#2155d914" stroke="#2155d9" strokeDasharray="6 4" strokeWidth={1.5} /> : <polyline points={penPts.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#1f2937" strokeWidth={3} />)}
              </svg>
              {peers.filter((p) => p.cursor).map((p) => <div key={p.sessionId} className="rcursor" style={{ transform: `translate(${p.cursor!.x}px, ${p.cursor!.y}px)` }} aria-hidden="true"><svg width="16" height="18"><path d="M1 1 L1 15 L5 11 L9 17 L11 16 L7 10 L13 10 Z" fill={p.color} stroke="#fff" /></svg><span style={{ background: p.color }}>{p.name}</span></div>)}
              {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
            </div>
          </div>
          {connFrom && <div className="hint floating">Chọn đối tượng thứ hai để nối · Esc để hủy</div>}
          <div className="zoom row">
            <button className="btn square" aria-label="Vừa màn hình" onClick={() => fit(sel.length ? B.bounds(sel.map((id) => rt.store.get(id, 'boardObject')!).filter(Boolean)) : undefined)}>⤢</button>
            <button className="btn square" aria-label="Thu nhỏ" onClick={() => setView({ ...view, z: Math.max(0.1, view.z / 1.2) })}>−</button>
            <span className="btn">{Math.round(view.z * 100)}%</span>
            <button className="btn square" aria-label="Phóng to" onClick={() => setView({ ...view, z: Math.min(3, view.z * 1.2) })}>+</button>
          </div>
          <MiniMap objs={objs} onJump={(x, y) => { const r = wrap.current!.getBoundingClientRect(); setView({ ...view, x: r.width / 2 - x * view.z, y: r.height / 2 - y * view.z }); }} />
          {selected && editable && !present && <Inspector o={selected} onClose={() => setSel([])} />}
          {sel.length > 1 && editable && (
            <div className="multibar row">
              <span>{sel.length} đối tượng</span>
              {(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom', 'hdist', 'vdist'] as const).map((m) => <button key={m} className="btn ghost tinybtn" onClick={() => run(() => B.align(rt.app, sel, m))}>{({ left: '⇤', hcenter: '↔', right: '⇥', top: '⤒', vcenter: '↕', bottom: '⤓', hdist: '⋯', vdist: '⋮' } as any)[m]}</button>)}
              <button className="btn ghost tinybtn" onClick={() => run(() => B.groupObjects(rt.app, sel), 'Đã nhóm')}>Nhóm</button>
              <button className="btn ghost tinybtn" onClick={() => { const o = B.outlineFromStickies(rt.app, sel); navigator.clipboard?.writeText(o.map((x) => '- ' + x).join('\n')); alert('Outline (đã copy):\n' + o.map((x, i) => `${i + 1}. ${x}`).join('\n')); }}>Tạo outline</button>
              <button className="btn ghost tinybtn" onClick={() => run(() => B.reorder(rt.app, sel, 'front'))}>Lên trên</button>
              <button className="btn ghost tinybtn" onClick={() => run(() => B.reorder(rt.app, sel, 'back'))}>Xuống dưới</button>
              <button className="btn ghost tinybtn danger" onClick={() => { run(() => B.deleteObjects(rt.app, sel)); setSel([]); }}>Xóa</button>
            </div>
          )}
          {showList && <ObjectList objs={objs} sel={sel} onSel={(id) => { setSel([id]); const o = rt.store.get(id, 'boardObject')!; fit({ x: o.x - 100, y: o.y - 100, w: o.w + 200, h: o.h + 200 }); }} onClose={() => setShowList(false)} />}
          {presenter && !present && (
            <div className="presentbar row" role="status">
              {following ? <><strong>Đang theo {followed?.name}: frame {(followed?.presenting?.step ?? 0) + 1}/{frames.length}</strong><button className="btn primary" onClick={() => setFollowing(null)}>Thoát chế độ theo</button></>
                : <><span>{presenter.name} đang trình chiếu board này</span><button className="btn primary" onClick={() => setFollowing(presenter.sessionId)}>Theo dõi</button></>}
            </div>
          )}
          {present && (
            <div className="presentbar row">
              <strong>Frame {present.i + 1}/{frames.length}: {frames[present.i]?.text}</strong>
              <span className="chip">⏱ {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(elapsed % 60).padStart(2, '0')}</span>
              <button className="btn" disabled={present.i === 0} onClick={() => setPresent({ ...present, i: present.i - 1 })}>‹ Trước</button>
              <button className="btn" disabled={present.i >= frames.length - 1} onClick={() => setPresent({ ...present, i: present.i + 1 })}>Sau ›</button>
              <button className="btn primary" onClick={() => setPresent(null)}>Kết thúc</button>
            </div>
          )}
        </div>
      </main>
    </>
  );
}

function BoardObj({ o, selected, connFrom, editing, editable, onDown, onEdit, onDone, onResize }: { o: BoardObject; selected: boolean; connFrom: boolean; editing: boolean; editable: boolean; onDown(e: React.PointerEvent): void; onEdit(): void; onDone(t: string): void; onResize(e: React.PointerEvent): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const url = useAssetUrl(o.assetId);
  const cls = 'bobj t-' + o.type + (selected ? ' chosen' : '') + (connFrom ? ' connfrom' : '') + (o.locked ? ' locked' : '');
  const style: React.CSSProperties = { left: o.x, top: o.y, width: o.w, height: o.type === 'text' ? undefined : o.h, background: o.type === 'sticky' || o.type === 'shape' || o.type === 'frame' ? o.color : undefined, zIndex: o.type === 'frame' ? 0 : 1 };
  let inner: React.ReactNode;
  const text = editing ? <textarea autoFocus className="objedit" defaultValue={o.text} aria-label="Nội dung" onBlur={(e) => onDone(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) (e.target as HTMLTextAreaElement).blur(); e.stopPropagation(); }} onPointerDown={(e) => e.stopPropagation()} /> : <p>{o.text}</p>;
  switch (o.type) {
    case 'frame': inner = <div className="frametitle"><Icon c="▦" />{editing ? text : <span>{o.text}</span>}</div>; break;
    case 'shape': inner = <div className={'shapebody ' + (o.shape ?? 'rect')}>{text}</div>; break;
    case 'image': inner = url ? <svg viewBox={`0 0 ${rt.store.get(o.assetId, 'asset')?.width ?? 400} ${rt.store.get(o.assetId, 'asset')?.height ?? 300}`} width="100%" height="100%"><image href={url} width="100%" height="100%" /><AnnotationShapes shapes={rt.store.get(o.assetId, 'asset')?.annotations ?? []} /></svg> : <div className="skeleton" />; break;
    case 'pen': inner = <svg width={o.w} height={o.h} style={{ overflow: 'visible' }}>{(o.points ?? []).slice(1).map((p, i) => { const a = o.points![i]; return <line key={i} x1={a.x} y1={a.y} x2={p.x} y2={p.y} stroke={o.color} strokeWidth={1 + 4 * (p.p ?? 0.5)} strokeLinecap="round" />; })}</svg>; break;
    case 'link': inner = <a href={o.url} target="_blank" rel="noopener noreferrer" onPointerDown={(e) => e.stopPropagation()}>↗ {o.text || o.url}</a>; break;
    case 'ref': {
      const r = readReference(rt.app, o.refId);
      if (r.state === 'forbidden') inner = <div className="live muted">🔒 Không có quyền xem nguồn</div>;
      else if (r.state === 'missing') inner = <div className="live muted">⚠ Nguồn đã bị xóa</div>;
      else { const e: any = (r as any).entity; inner = e.kind === 'task' ? (
        <div className="live"><a href={e.source ? itemHref(e.source.id) : '#/tasks'} onPointerDown={(ev) => ev.stopPropagation()}>↗ {e.title}</a>
          <div className="tiny">{rt.store.list('member', (m) => m.userId === e.assigneeId)[0]?.name.replace(' (demo)', '') ?? 'Chưa giao'} · {TASK_STATUS_LABEL[e.status as TaskStatus]}</div>
          {editable && <select className="field tinyfield" aria-label="Trạng thái" value={e.status} onPointerDown={(ev) => ev.stopPropagation()} onChange={(ev) => run(() => setTaskStatus(rt.app, e.id, ev.target.value as TaskStatus))}>{Object.entries(TASK_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</div>
      ) : <a className="live" href={itemHref(e.id)} onPointerDown={(ev) => ev.stopPropagation()}>↗ {e.title}</a>; }
      break;
    }
    default: inner = text;
  }
  return (
    <div className={cls} style={style} onPointerDown={onDown} onDoubleClick={(e) => { e.stopPropagation(); onEdit(); }} tabIndex={0} role="group" aria-label={`${o.type} ${o.text}`} onKeyDown={(e) => { if (e.key === 'Enter' && !editing) { e.stopPropagation(); onEdit(); } }}>
      {inner}
      {o.votes?.length ? <span className="votes">▲ {o.votes.length}</span> : null}
      {selected && editable && !o.locked && <span className="resize" onPointerDown={onResize} aria-hidden="true" />}
    </div>
  );
}

function Inspector({ o, onClose }: { o: BoardObject; onClose(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const p = (patch: Partial<BoardObject>) => run(() => B.updateObject(rt.app, o.id, { ...patch, ...(patch.locked === undefined && o.locked && ('x' in patch) ? {} : {}) }));
  return (
    <aside className="inspector boardinsp" aria-label="Thuộc tính đối tượng">
      <div className="row spread"><h2>{({ sticky: 'Sticky', text: 'Văn bản', shape: 'Hình', frame: 'Frame', ref: 'Thẻ sống', image: 'Ảnh', pen: 'Nét bút', link: 'Link', file: 'Tệp', icon: 'Biểu tượng' } as any)[o.type]}</h2><button className="btn ghost square" aria-label="Đóng" onClick={onClose}>✕</button></div>
      <div className="stack">
        {['sticky', 'shape', 'frame'].includes(o.type) && <div className="row wrap">{COLORS.map(([c, n]) => <button key={c} className="swatch" style={{ background: c }} aria-label={n} aria-pressed={o.color === c} onClick={() => p({ color: c })} />)}</div>}
        {o.type === 'shape' && <select className="field" value={o.shape} onChange={(e) => p({ shape: e.target.value as any })}><option value="rect">Chữ nhật</option><option value="ellipse">Elip</option><option value="diamond">Thoi</option></select>}
        {o.type === 'sticky' && <input className="field" placeholder="Thẻ (để gom nhóm)" defaultValue={o.tags?.join(', ')} onBlur={(e) => p({ tags: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />}
        <div className="grid g2"><label><span className="label">X</span><input className="field" type="number" value={Math.round(o.x)} onChange={(e) => p({ x: +e.target.value })} /></label><label><span className="label">Y</span><input className="field" type="number" value={Math.round(o.y)} onChange={(e) => p({ y: +e.target.value })} /></label>
          <label><span className="label">Rộng</span><input className="field" type="number" value={Math.round(o.w)} onChange={(e) => p({ w: +e.target.value })} /></label><label><span className="label">Cao</span><input className="field" type="number" value={Math.round(o.h)} onChange={(e) => p({ h: +e.target.value })} /></label></div>
        <label className="row"><input type="checkbox" checked={!!o.locked} onChange={(e) => p({ locked: e.target.checked })} /> Khóa vị trí</label>
        <div className="row"><button className="btn" onClick={() => run(() => B.reorder(rt.app, [o.id], 'front'))}>Lên trên</button><button className="btn" onClick={() => run(() => B.reorder(rt.app, [o.id], 'back'))}>Xuống dưới</button></div>
        {o.type === 'sticky' && <button className="btn primary" onClick={() => run(() => B.stickyToTask(rt.app, o.id), 'Đã chuyển thành việc, thẻ giữ liên hệ nguồn')}>→ Chuyển thành việc</button>}
        {o.type === 'frame' && <button className="btn" onClick={() => { navigator.clipboard?.writeText(location.origin + location.pathname + itemHref(o.id)); }}>Copy link tới frame</button>}
        <button className="btn" onClick={() => { const b = prompt('Bình luận gắn vào đối tượng'); if (b) run(() => addComment(rt.app, o.boardId, b, { objectId: o.id, x: o.x, y: o.y }), 'Đã bình luận'); }}>✎ Bình luận</button>
        <CommentsAt boardId={o.boardId} objectId={o.id} />
        <button className="btn danger" onClick={() => { run(() => B.deleteObjects(rt.app, [o.id])); onClose(); }}>Xóa</button>
      </div>
    </aside>
  );
}

function CommentsAt({ boardId, objectId }: { boardId: string; objectId: string }) {
  const { rt } = useRt();
  const cs = rt.store.list('comment', (c) => c.itemId === boardId && c.anchor.objectId === objectId);
  return <>{cs.map((c) => <div key={c.id} className="card"><strong>{rt.store.list('member', (m) => m.userId === c.authorId)[0]?.name}</strong><p>{c.body}</p></div>)}</>;
}

function FrameMenu({ frames, onJump, onExport }: { frames: BoardObject[]; onJump(f: BoardObject): void; onExport(f: BoardObject): void }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <button className="btn" onClick={() => setOpen(!open)} aria-haspopup="menu"><Icon c="▦" />Khung ({frames.length})</button>
      {open && <div className="menu pop" role="menu" style={{ top: 40, right: 0, width: 260 }}>
        {frames.map((f) => <div key={f.id} className="row"><button className="menuitem fill" onClick={() => { onJump(f); setOpen(false); }}>{f.text}</button><button className="btn ghost tinybtn" title="Xuất PNG" onClick={() => onExport(f)}>PNG</button></div>)}
        {!frames.length && <small className="muted" style={{ padding: 8, display: 'block' }}>Chưa có frame. Dùng công cụ ▣.</small>}
      </div>}
    </div>
  );
}

function MoreMenu({ board, editable, onExport, onPdf, hasSel, onList }: { board: Item; editable: boolean; onExport(): void; onPdf(m: 'frames' | 'board' | 'selection'): void; hasSel: boolean; onList(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <button className="btn square" aria-label="Thêm" onClick={() => setOpen(!open)}>⋯</button>
      {open && <div className="menu pop" role="menu" style={{ top: 40, right: 0, width: 260 }} onClick={() => setOpen(false)}>
        <button className="menuitem" onClick={onList}>☰ Danh sách đối tượng (bàn phím)</button>
        <button className="menuitem" onClick={onExport}>⇩ Xuất toàn board PNG</button>
        <button className="menuitem" onClick={() => onPdf('frames')}>⇩ Xuất PDF — mỗi frame một trang</button>
        <button className="menuitem" onClick={() => onPdf('board')}>⇩ Xuất PDF toàn board (tự chia trang)</button>
        {hasSel && <button className="menuitem" onClick={() => onPdf('selection')}>⇩ Xuất PDF vùng đang chọn</button>}
        {editable && <>
          <button className="menuitem" onClick={() => run(() => B.clusterStickies(rt.app, board.id, 'color'), 'Đã gom sticky theo màu')}>Gom sticky theo màu</button>
          <button className="menuitem" onClick={() => run(() => B.clusterStickies(rt.app, board.id, 'tag'), 'Đã gom sticky theo thẻ')}>Gom sticky theo thẻ</button>
          <button className="menuitem" onClick={() => { const g = run(() => suggestStickyGroups(rt.app, board.id)); if (g) alert('AI đề xuất nhóm (chưa áp dụng):\n' + g.map((x) => `• ${x.label}: ${x.ids.length} sticky`).join('\n')); }}>✦ AI gợi ý phân nhóm</button>
          <button className="menuitem" onClick={() => { const u = prompt('URL'); if (u && /^https?:\/\//.test(u)) run(() => B.addObject(rt.app, board.id, { type: 'link', url: u, text: u, x: 0, y: -200 })); }}>↗ Thêm link URL</button>
          <button className="menuitem" onClick={() => { const q = prompt('Tên trang, việc hoặc CSDL cần ghim'); if (!q) return; const t = rt.store.list('task', (t) => t.title.toLowerCase().includes(q.toLowerCase()))[0]; const i = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.title.toLowerCase().includes(q.toLowerCase()))[0]; if (t) run(() => createReference(rt.app, 'task', t.id, { boardId: board.id, x: 0, y: -320 })); else if (i) run(() => createReference(rt.app, 'item', i.id, { boardId: board.id, x: 0, y: -320 })); }}>⌖ Ghim thẻ tham chiếu</button>
          {Object.entries(B.BOARD_TEMPLATES).map(([k, t]) => <button key={k} className="menuitem" onClick={() => run(() => B.applyBoardTemplate(rt.app, board.id, k))}>❏ Thêm mẫu: {t.title}</button>)}
        </>}
      </div>}
    </div>
  );
}

function ObjectList({ objs, sel, onSel, onClose }: { objs: BoardObject[]; sel: string[]; onSel(id: string): void; onClose(): void }) {
  return (
    <aside className="inspector" aria-label="Danh sách đối tượng">
      <div className="row spread"><h2>Đối tượng ({objs.length})</h2><button className="btn ghost square" aria-label="Đóng" onClick={onClose}>✕</button></div>
      <small className="muted">Tab/Enter để chọn; mũi tên để di chuyển đối tượng đã chọn; Delete để xóa.</small>
      <div className="list scroll" style={{ maxHeight: '80%' }}>{objs.map((o) => <button key={o.id} className={'listrow btn-reset ' + (sel.includes(o.id) ? 'active' : '')} onClick={() => onSel(o.id)}>{o.type} · {o.text.slice(0, 40) || '(trống)'}</button>)}</div>
    </aside>
  );
}

function MiniMap({ objs, onJump }: { objs: BoardObject[]; onJump(x: number, y: number): void }) {
  const b = B.bounds(objs);
  const s = b.w ? Math.min(110 / b.w, 60 / b.h) : 1;
  return (
    <div className="miniMap" aria-label="Tổng quan">
      <svg width={110} height={60} onClick={(e) => { const r = (e.currentTarget as SVGElement).getBoundingClientRect(); onJump(b.x + (e.clientX - r.left) / s, b.y + (e.clientY - r.top) / s); }} style={{ cursor: 'pointer', background: '#eff4ff', borderRadius: 4 }}>
        {objs.map((o) => <rect key={o.id} x={(o.x - b.x) * s} y={(o.y - b.y) * s} width={Math.max(2, o.w * s)} height={Math.max(2, o.h * s)} fill={o.type === 'frame' ? '#cadaf5' : '#7ea0e6'} />)}
      </svg>
      <small>Tổng quan</small>
    </div>
  );
}

function boardSvg(rt: any, objs: BoardObject[], conns: any[], b: { x: number; y: number; w: number; h: number }) {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
  const parts = objs.map((o) => {
    if (o.type === 'pen') return `<polyline transform="translate(${o.x},${o.y})" points="${(o.points ?? []).map((p) => p.x + ',' + p.y).join(' ')}" fill="none" stroke="${o.color}" stroke-width="3"/>`;
    const title = o.type === 'ref' ? (readReference(rt.app, o.refId) as any).title ?? '🔒' : o.text;
    return `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="8" fill="${o.type === 'text' ? 'none' : o.color}" stroke="#cad8ef"/><text x="${o.x + 10}" y="${o.y + 24}" font-family="sans-serif" font-size="14" fill="#101a30">${esc((title ?? '').slice(0, 60))}</text>`;
  });
  const cs = conns.map((c) => { const g = B.connectorGeometry(rt.app, c); return g ? `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="#5980cf" stroke-width="2"/><text x="${g.mx}" y="${g.my - 6}" font-size="12" text-anchor="middle" font-family="sans-serif">${esc(c.label)}</text>` : ''; });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${b.w}" height="${b.h}" viewBox="${b.x} ${b.y} ${b.w} ${b.h}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#f2f6fd"/>${parts.join('')}${cs.join('')}</svg>`;
}

export const _u = useMemo;
void go;
