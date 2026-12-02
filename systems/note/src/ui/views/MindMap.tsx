import React, { useEffect, useRef, useState } from 'react';
import { useRt, useCmd, go, itemHref } from '../runtime';
import { Topbar, Icon, crumbsFor } from '../App';
import * as M from '../../core/mindmap';
import { readReference, setTaskStatus } from '../../core/tasks';
import { addRecord, properties } from '../../core/database';
import { canEdit } from '../../core/permissions';
import { jpegsToPdf } from '../../core/pdf';
import { fold } from '../../core/util';
import { TASK_STATUS_LABEL, type Item, type MapNode, type TaskStatus } from '../../core/types';

const W = M.NODE_W, H = M.NODE_H;
const PALETTE: Record<string, [string, string, string]> = { blue: ['#e6efff', '#a9c2f2', '#1b3f8a'], teal: ['#ddf5ec', '#aadccd', '#1c6555'], violet: ['#ede6ff', '#ccbcf7', '#553c93'], gold: ['#fff0cd', '#ebd09a', '#7b4a04'], red: ['#ffe2dd', '#efbeb5', '#8a2b1b'] };
const LINE: Record<string, string> = { blue: '#8eaee8', teal: '#6fb9a2', violet: '#a98bd8', gold: '#d6a548', red: '#d98b7c' };

export function MapView({ map }: { map: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const editable = canEdit(rt.store, rt.userId, map.id);
  const [layoutMode, setLayoutMode] = useState<M.MapLayout>(() => (rt.store.meta['mapLayout:' + map.id] as M.MapLayout) ?? 'horizontal');
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [showOutline, setShowOutline] = useState(false);
  const [filter, setFilter] = useState('');
  const [focusBranch, setFocusBranch] = useState<string | null>(null);
  const [present, setPresent] = useState<number | null>(null);
  const [view, setView] = useState({ x: 260, y: 360, z: 0.9 });
  const [layoutMenu, setLayoutMenu] = useState(false);
  const [ioMenu, setIoMenu] = useState(false);
  const [crossFrom, setCrossFrom] = useState<string | null>(null);
  const drag = useRef<{ id?: string; sx: number; sy: number; pan?: { x: number; y: number }; moved?: boolean; start?: { x: number; y: number } } | null>(null);
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  const tree = M.tree(rt.app, map.id);
  const pos = M.layout(rt.app, map.id, layoutMode);
  const nodes = rt.store.list('mapNode', (n) => n.mapId === map.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const branchColor = (n: MapNode): string => { let cur: MapNode | undefined = n; while (cur && cur.parentId && byId.get(cur.parentId)?.parentId) cur = byId.get(cur.parentId); return cur?.color ?? 'blue'; };
  const visible = new Set<string>();
  // Hiển thị: bỏ qua nhánh thu gọn; khi phóng theo nhánh chỉ hiện nhánh đó và đường lên gốc.
  const walk = (t: M.TreeNode | null, inside: boolean) => { if (!t) return; const inn = inside || !focusBranch || t.node.id === focusBranch; if (inn) visible.add(t.node.id); if (!t.node.collapsed) t.children.forEach((c) => walk(c, inn && (!focusBranch || inside || t.node.id === focusBranch))); };
  walk(tree, false);
  if (focusBranch) { let c = byId.get(focusBranch); while (c) { visible.add(c.id); c = c.parentId ? byId.get(c.parentId) : undefined; } }
  const matches = filter ? new Set(nodes.filter((n) => fold(n.label + ' ' + n.note + ' ' + n.tags.join(' ')).includes(fold(filter))).map((n) => n.id)) : null;
  const P = (id: string) => (dragPos?.id === id ? dragPos : pos.get(id));
  const branches = tree?.children ?? [];

  useEffect(() => { if (present !== null && branches[present]) { setFocusBranch(branches[present].node.id); } }, [present]);
  useEffect(() => { window.__takiCaptureTarget = sel ? { workspaceId: rt.workspaceId, mapNodeId: sel } : undefined; });

  const key = (e: React.KeyboardEvent) => {
    if (editing || !sel || (e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
    const n = byId.get(sel)!;
    if (!n) return;
    if (e.key === 'Tab' && editable) { e.preventDefault(); const c = run(() => M.addChild(rt.app, sel)); if (c) { setSel(c.id); setEditing(c.id); } }
    else if (e.key === 'Enter' && editable) { e.preventDefault(); const c = run(() => M.addSibling(rt.app, sel)); if (c) { setSel(c.id); setEditing(c.id); } }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && editable && n.parentId) { run(() => M.deleteNode(rt.app, sel)); setSel(n.parentId); }
    else if (e.key === 'F2' && editable) setEditing(sel);
    else if (e.key === ' ') { e.preventDefault(); run(() => M.updateNode(rt.app, sel, { collapsed: !n.collapsed })); }
    else if (e.key === 'ArrowLeft' && n.parentId) setSel(n.parentId);
    else if (e.key === 'ArrowRight') { const k = M.childrenOf(rt.app, sel)[0]; if (k) setSel(k.id); }
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && n.parentId) {
      if (e.altKey && editable) { e.preventDefault(); run(() => M.moveUpDown(rt.app, sel, e.key === 'ArrowUp' ? -1 : 1)); return; }
      const s = M.childrenOf(rt.app, n.parentId); const i = s.findIndex((x) => x.id === sel); const j = s[i + (e.key === 'ArrowUp' ? -1 : 1)]; if (j) setSel(j.id);
    }
  };

  const toWorld = (cx: number, cy: number) => { const r = wrap.current!.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; };
  const down = (e: React.PointerEvent, id?: string) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    if (id && crossFrom) { if (crossFrom !== id) { const l = prompt('Nhãn quan hệ', '') ?? ''; run(() => M.addCrossLink(rt.app, crossFrom, id, l)); } setCrossFrom(null); return; }
    if (id) { setSel(id); drag.current = { id, sx: e.clientX, sy: e.clientY, start: pos.get(id) }; }
    else { setSel(null); drag.current = { sx: e.clientX, sy: e.clientY, pan: { x: view.x, y: view.y } }; }
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    if (d.pan) { setView((v) => ({ ...v, x: d.pan!.x + e.clientX - d.sx, y: d.pan!.y + e.clientY - d.sy })); return; }
    if (!editable || !d.id || !byId.get(d.id)?.parentId) return;
    if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) < 4) return;
    d.moved = true;
    setDragPos({ id: d.id, x: d.start!.x + (e.clientX - d.sx) / view.z, y: d.start!.y + (e.clientY - d.sy) / view.z });
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current; drag.current = null;
    if (d?.id && d.moved && dragPos) {
      // Thả lên node khác = đổi cha (chặn vòng); thả vào chỗ trống = chỉnh tay vị trí
      const w = toWorld(e.clientX, e.clientY);
      const target = nodes.find((n) => n.id !== d.id && visible.has(n.id) && Math.abs((pos.get(n.id)?.x ?? 1e9) - w.x) < W / 2 && Math.abs((pos.get(n.id)?.y ?? 1e9) - w.y) < H / 2);
      if (target) run(() => M.moveMapNode(rt.app, d.id!, target.id));
      else run(() => M.updateNode(rt.app, d.id!, { manualPos: { x: Math.round(dragPos.x), y: Math.round(dragPos.y) } }));
    }
    setDragPos(null);
  };
  const exportPng = async (branchId?: string, format: 'png' | 'pdf' = 'png') => {
    const ids = branchId ? nodes.filter((n) => M.isAncestorNode(rt.app, branchId, n.id)).map((n) => n.id) : nodes.map((n) => n.id);
    const pts = ids.map((id) => pos.get(id)!).filter(Boolean);
    const minX = Math.min(...pts.map((p) => p.x)) - W, minY = Math.min(...pts.map((p) => p.y)) - H, maxX = Math.max(...pts.map((p) => p.x)) + W, maxY = Math.max(...pts.map((p) => p.y)) + H;
    const svg = wrap.current!.querySelector('svg')!.cloneNode(true) as SVGSVGElement;
    svg.setAttribute('viewBox', `${minX} ${minY} ${maxX - minX} ${maxY - minY}`); svg.setAttribute('width', String(maxX - minX)); svg.setAttribute('height', String(maxY - minY));
    svg.querySelector('g.vp')?.setAttribute('transform', '');
    const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg)); await img.decode();
    const c = document.createElement('canvas'); c.width = (maxX - minX) * 2; c.height = (maxY - minY) * 2; const ctx = c.getContext('2d')!; ctx.fillStyle = '#f2f6fd'; ctx.fillRect(0, 0, c.width, c.height); ctx.scale(2, 2); ctx.drawImage(img, 0, 0);
    if (format === 'pdf') {
      const blob: Blob = await new Promise((res) => c.toBlob((x) => res(x!), 'image/jpeg', 0.92));
      const pdf = jpegsToPdf([{ jpeg: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height }], map.title);
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([pdf as any], { type: 'application/pdf' })); a.download = map.title + '.pdf'; a.click();
      return;
    }
    const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = map.title + '.png'; a.click();
  };
  const download = (name: string, text: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text])); a.download = name; a.click(); };
  const selNode = sel ? byId.get(sel) : undefined;
  const crosses = rt.store.list('crossLink', (l) => l.mapId === map.id);

  return (
    <>
      <Topbar crumbs={crumbsFor(rt.app, map.id)} extra={<a className="btn" href={itemHref(map.id) + '/share'}><Icon c="♙" />Chia sẻ</a>} />
      <main className="main" id="main-content" onKeyDown={key} tabIndex={-1}>
        <div className="canvas">
          <div className="canvasbar">
            <span className="symbol"><Icon c="⌘" /></span>
            <div><h2>{map.title}</h2><small>Mind Map · {rt.store.get(map.parentId, 'item')?.title}</small></div>
            <div className="right row">
              <input className="field" style={{ width: 160 }} placeholder="Tìm / lọc node" aria-label="Lọc node" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <button className={'btn ' + (showOutline ? 'soft' : '')} aria-pressed={showOutline} onClick={() => setShowOutline(!showOutline)}><Icon c="≡" />Outline</button>
              <div style={{ position: 'relative' }}>
                <button className="btn" onClick={() => setLayoutMenu(!layoutMenu)}><Icon c="▤" />Bố cục</button>
                {layoutMenu && <div className="menu pop" style={{ top: 40, right: 0 }} onClick={() => setLayoutMenu(false)}>
                  {([['horizontal', 'Ngang'], ['vertical', 'Dọc'], ['radial', 'Tỏa tròn'], ['org', 'Tổ chức']] as const).map(([k, l]) => <button key={k} className="menuitem" onClick={() => { setLayoutMode(k === 'org' ? 'vertical' : k); rt.store.meta['mapLayout:' + map.id] = k === 'org' ? 'vertical' : k; rt.store.flush(); }}>{layoutMode === k ? '✓ ' : ''}{l}</button>)}
                  <div className="rule" /><button className="menuitem" onClick={() => run(() => M.resetManualPositions(rt.app, map.id), 'Đã đặt lại vị trí')}>Đặt lại vị trí chỉnh tay</button>
                </div>}
              </div>
              {editable && <button className="btn primary" disabled={!sel && !tree} onClick={() => { const c = run(() => M.addChild(rt.app, sel ?? tree!.node.id)); if (c) { setSel(c.id); setEditing(c.id); } }}><Icon c="+" />Thêm nhánh</button>}
              <button className="btn" onClick={() => setPresent(present === null ? 0 : null)}><Icon c="▷" />{present === null ? 'Trình bày' : 'Thoát'}</button>
              <div style={{ position: 'relative' }}>
                <button className="btn" onClick={() => setIoMenu(!ioMenu)}><Icon c="↓" />Xuất</button>
                {ioMenu && <div className="menu pop" style={{ top: 40, right: 0, width: 280 }} onClick={() => setIoMenu(false)}>
                  <button className="menuitem" onClick={() => { const r = M.exportMarkdown(rt.app, map.id); download(map.title + '.md', r.text); if (r.lost.length) alert('Đã xuất Markdown. Chỉ còn ở bản gốc: ' + r.lost.join(', ')); }}>Markdown</button>
                  <button className="menuitem" onClick={() => { const r = M.exportOpml(rt.app, map.id); download(map.title + '.opml', r.text); if (r.lost.length) alert('Đã xuất OPML. Chỉ còn ở bản gốc: ' + r.lost.join(', ')); }}>OPML</button>
                  <button className="menuitem" onClick={() => exportPng()}>PNG toàn sơ đồ</button>
                  {sel && <button className="menuitem" onClick={() => exportPng(sel)}>PNG nhánh đang chọn</button>}
                  <button className="menuitem" onClick={() => exportPng(undefined, 'pdf')}>PDF toàn sơ đồ</button>
                  {sel && <button className="menuitem" onClick={() => exportPng(sel, 'pdf')}>PDF nhánh đang chọn</button>}
                  {editable && <><div className="rule" /><ImportButton mapId={map.id} parentId={sel ?? tree?.node.id} /></>}
                </div>}
              </div>
            </div>
          </div>
          <div ref={wrap} className="world-wrap" onPointerDown={(e) => down(e)} onPointerMove={move} onPointerUp={up} onWheel={(e) => { if (e.ctrlKey || e.metaKey) setView((v) => ({ ...v, z: Math.min(2.5, Math.max(0.2, v.z * (e.deltaY < 0 ? 1.1 : 0.9))) })); else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })); }} role="tree" aria-label="Mind Map">
            <svg width="100%" height="100%">
              <g className="vp" transform={`translate(${view.x},${view.y}) scale(${view.z})`}>
                {nodes.filter((n) => n.parentId && visible.has(n.id) && visible.has(n.parentId)).map((n) => {
                  const a = P(n.parentId!)!, b = P(n.id)!; if (!a || !b) return null;
                  const col = LINE[branchColor(n)] ?? '#99afe0';
                  const d = layoutMode === 'vertical' ? `M${a.x},${a.y + H / 2} V${(a.y + b.y) / 2} H${b.x} V${b.y - H / 2}` : layoutMode === 'radial' ? `M${a.x},${a.y} L${b.x},${b.y}` : `M${a.x + W / 2},${a.y} H${(a.x + b.x) / 2} V${b.y} H${b.x - W / 2}`;
                  return <path key={'e' + n.id} d={d} fill="none" stroke={col} strokeWidth={2} />;
                })}
                {nodes.filter((n) => n.groupNote && visible.has(n.id) && !n.collapsed).map((n) => {
                  // Ghi chú nhóm: ngoặc bao các node con đang hiện, nhãn tóm tắt bên ngoài
                  const kids = nodes.filter((c) => c.parentId === n.id && visible.has(c.id)).map((c) => P(c.id)).filter(Boolean) as { x: number; y: number }[];
                  if (!kids.length) return null;
                  const x0 = Math.min(...kids.map((k) => k.x)) - W / 2 - 10, x1 = Math.max(...kids.map((k) => k.x)) + W / 2 + 10;
                  const y0 = Math.min(...kids.map((k) => k.y)) - H / 2 - 8, y1 = Math.max(...kids.map((k) => k.y)) + H / 2 + 8;
                  return <g key={'g' + n.id} className="groupnote" data-testid="group-note"><rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={12} fill="rgba(128,100,192,.06)" stroke="#8064c0" strokeDasharray="5 4" /><text x={layoutMode === 'vertical' ? (x0 + x1) / 2 : x1 + 8} y={layoutMode === 'vertical' ? y1 + 16 : (y0 + y1) / 2} fontSize={12} fontWeight={700} fill="#5f459d" textAnchor={layoutMode === 'vertical' ? 'middle' : 'start'}>{n.groupNote}</text></g>;
                })}
                {crosses.filter((l) => visible.has(l.fromId) && visible.has(l.toId)).map((l) => { const a = P(l.fromId), b = P(l.toId); if (!a || !b) return null; return <g key={l.id}><path d={`M${a.x},${a.y} Q${(a.x + b.x) / 2 + 60},${(a.y + b.y) / 2 - 60} ${b.x},${b.y}`} fill="none" stroke="#9d76bd" strokeDasharray="6 5" strokeWidth={2} /><text x={(a.x + b.x) / 2 + 30} y={(a.y + b.y) / 2 - 34} fontSize={11} fill="#6b4a8f" textAnchor="middle">{l.label}</text></g>; })}
                {nodes.filter((n) => visible.has(n.id)).map((n) => {
                  const p = P(n.id); if (!p) return null;
                  const root = !n.parentId;
                  const [bg, bd, fg] = root ? ['#2155d9', '#2155d9', '#fff'] : PALETTE[branchColor(n)] ?? PALETTE.blue;
                  const kids = M.childrenOf(rt.app, n.id).length;
                  const r = n.refKind === 'task' ? readReference(rt.app, n.refId) : null;
                  const dim = matches && !matches.has(n.id);
                  const w = root ? W + 50 : W;
                  return (
                    <g key={n.id} transform={`translate(${p.x - w / 2},${p.y - H / 2})`} onPointerDown={(e) => down(e, n.id)} onDoubleClick={(e) => { e.stopPropagation(); editable && setEditing(n.id); }} style={{ cursor: 'pointer', opacity: dim ? 0.25 : 1 }} role="treeitem" aria-selected={sel === n.id} aria-label={n.label}>
                      <rect width={w} height={H} rx={10} fill={bg} stroke={sel === n.id ? '#2155d9' : bd} strokeWidth={sel === n.id ? 3 : 1.5} />
                      {editing === n.id ? (
                        <foreignObject x={4} y={4} width={w - 8} height={H - 8}><input autoFocus className="nodeedit" defaultValue={n.label} aria-label="Tên node" onBlur={(e) => { setEditing(null); if (e.target.value !== n.label) run(() => M.updateNode(rt.app, n.id, { label: e.target.value })); }} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }} onPointerDown={(e) => e.stopPropagation()} /></foreignObject>
                      ) : <text x={w / 2} y={H / 2 + 5} textAnchor="middle" fontSize={root ? 15 : 12.5} fontWeight={700} fill={fg}>{(r && r.state === 'forbidden' ? '🔒 ' : r && r.state === 'ok' && (r.entity as any).status === 'done' ? '✓ ' : '') + (n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label)}{n.collapsed && kids ? `  +${kids}` : ''}</text>}
                      {n.progress !== undefined && <rect x={8} y={H - 6} width={(w - 16) * (n.progress / 100)} height={3} rx={2} fill={fg} opacity={0.6} />}
                      {n.priority && <text x={w - 10} y={13} fontSize={10} fill={fg} textAnchor="end">{'!'.repeat(n.priority)}</text>}
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>
          {crossFrom && <div className="hint floating">Chọn node đích cho quan hệ chéo · Esc để hủy</div>}
          {present !== null && <div className="presentbar row"><strong>Nhánh {present + 1}/{branches.length}: {branches[present]?.node.label}</strong><button className="btn" disabled={present === 0} onClick={() => setPresent(present - 1)}>‹</button><button className="btn" disabled={present >= branches.length - 1} onClick={() => setPresent(present + 1)}>›</button><button className="btn primary" onClick={() => { setPresent(null); setFocusBranch(null); }}>Kết thúc</button></div>}
          {focusBranch && present === null && <div className="hint floating">Đang phóng theo nhánh “{byId.get(focusBranch)?.label}” <button className="btn" onClick={() => setFocusBranch(null)}>Xem toàn bộ</button></div>}
          <div className="zoom row"><button className="btn square" aria-label="Thu nhỏ" onClick={() => setView({ ...view, z: view.z / 1.2 })}>−</button><span className="btn">{Math.round(view.z * 100)}%</span><button className="btn square" aria-label="Phóng to" onClick={() => setView({ ...view, z: view.z * 1.2 })}>+</button></div>
          {showOutline && <OutlinePanel map={map} sel={sel} setSel={setSel} editable={editable} onClose={() => setShowOutline(false)} />}
          {selNode && !showOutline && <NodeInspector n={selNode} editable={editable} onClose={() => setSel(null)} onFocus={() => setFocusBranch(selNode.id)} onCross={() => setCrossFrom(selNode.id)} />}
        </div>
      </main>
    </>
  );
}

function ImportButton({ mapId, parentId }: { mapId: string; parentId?: string }) {
  const { rt } = useRt();
  const run = useCmd();
  return (
    <label className="menuitem" style={{ cursor: 'pointer' }}>⇪ Nhập Markdown / OPML…<input type="file" accept=".md,.markdown,.opml,.xml,.txt" hidden onChange={async (e) => {
      const f = e.target.files?.[0]; if (!f || !parentId) return;
      const text = await f.text();
      const parsed = /\.opml$|\.xml$/i.test(f.name) ? M.parseOpml(text) : M.parseMarkdownOutline(text);
      const count = (l: M.ParsedNode[]): number => l.reduce((s, x) => s + 1 + count(x.children), 0);
      if (confirm(`Xem trước: ${count(parsed)} node sẽ được thêm.\nCấp 1: ${parsed.map((p) => p.label).slice(0, 8).join(', ')}\nTiếp tục?`)) run(() => M.importOutline(rt.app, mapId, parentId, parsed), 'Đã nhập');
    }} /></label>
  );
}

/** D32 — Outline và Mind Map chỉnh trên cùng một cây. */
function OutlinePanel({ map, sel, setSel, editable, onClose }: { map: Item; sel: string | null; setSel(id: string): void; editable: boolean; onClose(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const rows = M.outline(rt.app, map.id);
  const refocus = (id: string) => setTimeout(() => (document.getElementById('ol-' + id) as HTMLInputElement)?.focus(), 0);
  return (
    <aside className="inspector scroll" aria-label="Outline">
      <div className="row spread"><h2>Outline</h2><button className="btn ghost square" aria-label="Đóng" onClick={onClose}>✕</button></div>
      <small className="muted">Enter: cùng cấp · Tab/Shift+Tab: thụt/lùi (đổi cha) · Alt+↑/↓: đổi thứ tự</small>
      <div role="tree">
        {rows.map((r) => (
          <div key={r.node.id} className={'olrow ' + (sel === r.node.id ? 'active' : '')} style={{ paddingLeft: r.depth * 16 }} role="treeitem" aria-level={r.depth + 1}>
            <button className="btn ghost tinybtn" aria-label={r.node.collapsed ? 'Mở' : 'Thu'} onClick={() => run(() => M.updateNode(rt.app, r.node.id, { collapsed: !r.node.collapsed }))}>{r.children.length ? (r.node.collapsed ? '▸' : '▾') : '•'}</button>
            <input id={'ol-' + r.node.id} className="cellinput" defaultValue={r.node.label} key={r.node.label} readOnly={!editable} onFocus={() => setSel(r.node.id)} aria-label="Node"
              onBlur={(e) => e.target.value !== r.node.label && run(() => M.updateNode(rt.app, r.node.id, { label: e.target.value }))}
              onKeyDown={(e) => {
                if (!editable) return;
                const id = r.node.id;
                if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); const c = run(() => M.addSibling(rt.app, id, '')); if (c) refocus(c.id); }
                if (e.key === 'Tab') { e.preventDefault(); (e.target as HTMLInputElement).blur(); run(() => (e.shiftKey ? M.outdent : M.indent)(rt.app, id)); refocus(id); }
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); run(() => M.moveUpDown(rt.app, id, e.key === 'ArrowUp' ? -1 : 1)); refocus(id); }
                if (e.key === 'Backspace' && (e.target as HTMLInputElement).value === '' && r.node.parentId) { e.preventDefault(); run(() => M.deleteNode(rt.app, id)); }
              }} />
          </div>
        ))}
      </div>
    </aside>
  );
}

/** D33 — Thuộc tính node. */
function NodeInspector({ n, editable, onClose, onFocus, onCross }: { n: MapNode; editable: boolean; onClose(): void; onFocus(): void; onCross(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const u = (p: Partial<MapNode>) => run(() => M.updateNode(rt.app, n.id, p));
  const ref = n.refId ? readReference(rt.app, n.refId) : null;
  const dbs = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.itemType === 'database');
  return (
    <aside className="inspector scroll" aria-label="Thuộc tính node">
      <div className="row spread"><h2>Node</h2><button className="btn ghost square" aria-label="Đóng" onClick={onClose}>✕</button></div>
      <div className="stack">
        <input className="field" defaultValue={n.label} key={n.id + n.label} readOnly={!editable} aria-label="Nhãn" onBlur={(e) => e.target.value !== n.label && u({ label: e.target.value })} />
        <textarea className="field" rows={3} defaultValue={n.note} key={n.id + 'n'} readOnly={!editable} placeholder="Ghi chú" onBlur={(e) => e.target.value !== n.note && u({ note: e.target.value })} />
        {M.childrenOf(rt.app, n.id).length > 0 && <input className="field" aria-label="Ghi chú nhóm" placeholder="Ghi chú nhóm cho các nhánh con (vd: Giai đoạn 1)" defaultValue={n.groupNote ?? ''} key={n.id + 'g' + (n.groupNote ?? '')} readOnly={!editable} onBlur={(e) => e.target.value !== (n.groupNote ?? '') && run(() => M.setGroupNote(rt.app, n.id, e.target.value))} />}
        {n.parentId && <div className="row wrap">{Object.entries(PALETTE).map(([k, [bg]]) => <button key={k} className="swatch" style={{ background: bg }} aria-label={k} aria-pressed={n.color === k} disabled={!editable} onClick={() => u({ color: k })} />)}</div>}
        <label className="row">Ưu tiên <select className="field" value={n.priority ?? ''} disabled={!editable} onChange={(e) => u({ priority: e.target.value ? (+e.target.value as any) : undefined })}><option value="">—</option><option value={1}>Thấp</option><option value={2}>Vừa</option><option value={3}>Cao</option></select></label>
        <label className="row">Tiến độ <input type="range" min={0} max={100} step={10} value={n.progress ?? 0} disabled={!editable} onChange={(e) => u({ progress: +e.target.value })} /> {n.progress ?? 0}%</label>
        <input className="field" placeholder="Thẻ" defaultValue={n.tags.join(', ')} key={n.id + 't'} readOnly={!editable} onBlur={(e) => u({ tags: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
        {ref && (ref.state === 'ok' ? (
          <div className="live">↗ <a href={(ref.entity as any).kind === 'task' ? ((ref.entity as any).source ? itemHref((ref.entity as any).source.id) : '#/tasks') : itemHref((ref.entity as any).id)}>{ref.title}</a>
            {(ref.entity as any).kind === 'task' && <select className="field" value={(ref.entity as any).status} onChange={(e) => run(() => setTaskStatus(rt.app, (ref.entity as any).id, e.target.value as TaskStatus))}>{Object.entries(TASK_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</div>
        ) : <div className="live muted">🔒 Không có quyền xem nguồn được tham chiếu</div>)}
        <div className="row wrap">
          <button className="btn" onClick={onFocus}>Phóng theo nhánh</button>
          {editable && n.parentId && <>
            <button className="btn" onClick={() => run(() => M.duplicateBranch(rt.app, n.id), 'Đã nhân bản nhánh')}>Nhân bản nhánh</button>
            <button className="btn" onClick={onCross}>Quan hệ chéo…</button>
            {!n.refId && <button className="btn" onClick={() => { const p = run(() => M.nodeToPage(rt.app, n.id, rt.store.get(n.mapId, 'item')?.parentId ?? null)); if (p) go(itemHref(p.id)); }}>→ Trang</button>}
            {!n.refId && <button className="btn" onClick={() => run(() => M.nodeToTask(rt.app, n.id), 'Đã tạo việc, node giữ liên kết')}>→ Việc</button>}
            {!n.refId && dbs.length > 0 && <select className="field" defaultValue="" onChange={(e) => { const db = e.target.value; if (!db) return; run(() => rt.store.tx('nodeToRecord', () => { const r = addRecord(rt.app, db, {}, n.label); void properties; M.updateNode(rt.app, n.id, { refId: r.id, refKind: 'record' }); }), 'Đã tạo bản ghi'); }}><option value="">→ Bản ghi trong…</option>{dbs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>}
            <button className="btn danger" onClick={() => { run(() => M.deleteNode(rt.app, n.id)); onClose(); }}>Xóa nhánh</button>
          </>}
        </div>
        <h3>Quan hệ chéo</h3>
        {rt.store.list('crossLink', (l) => l.fromId === n.id || l.toId === n.id).map((l) => <div key={l.id} className="row"><small className="fill">{rt.store.get(l.fromId, 'mapNode')?.label} → {rt.store.get(l.toId, 'mapNode')?.label} {l.label && `(${l.label})`}</small>{editable && <button className="btn ghost tinybtn" onClick={() => run(() => rt.store.destroy(l.id))}>✕</button>}</div>)}
      </div>
    </aside>
  );
}
