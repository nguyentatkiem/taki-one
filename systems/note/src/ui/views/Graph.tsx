import React, { useMemo, useState } from 'react';
import { useRt, go, itemHref } from '../runtime';
import { Topbar, Icon, ICON, TYPE_LABEL } from '../App';
import { linkGraph, forceLayout } from '../../core/graph';
import { overdueReviews } from '../../core/approvals';

const COLOR: Record<string, string> = { page: '#2155d9', board: '#1b704f', map: '#8064c0', database: '#b06a00' };

/** F09 — Sơ đồ liên kết tri thức (chỉ gồm mục người xem có quyền). */
export function GraphView() {
  const { rt } = useRt();
  const [types, setTypes] = useState<string[]>(['page', 'board', 'map', 'database']);
  const [hover, setHover] = useState<string | null>(null);
  const [orphans, setOrphans] = useState(false);
  const g = useMemo(() => linkGraph(rt.app), [rt.store.version, rt.userId]);
  const shown = { nodes: g.nodes.filter((n) => types.includes(n.itemType) && (!orphans || n.degree === 0)), edges: g.edges };
  const ids = new Set(shown.nodes.map((n) => n.id));
  const sub = { nodes: shown.nodes, edges: shown.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
  const W = 1000, H = 640;
  const pos = useMemo(() => forceLayout(sub, W, H), [JSON.stringify(sub.nodes.map((n) => n.id)), sub.edges.length]);
  const overdue = new Set(overdueReviews(rt.app).map((i) => i.id));
  const near = hover ? new Set(sub.edges.flatMap((e) => (e.from === hover ? [e.to] : e.to === hover ? [e.from] : []))) : null;
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Đồ thị tri thức' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll">
        <div className="heading"><div><h1>Đồ thị tri thức</h1><p>{sub.nodes.length} mục · {sub.edges.length} liên kết (wiki, tham chiếu, nhúng, thẻ trên board/map). Chỉ gồm mục bạn có quyền xem.</p></div></div>
        <div className="row wrap" style={{ marginBottom: 12 }}>
          {Object.keys(COLOR).map((t) => <label key={t} className="row"><input type="checkbox" checked={types.includes(t)} onChange={(e) => setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t))} /><span className="dot" style={{ background: COLOR[t] }} />{TYPE_LABEL[t]}</label>)}
          <label className="row"><input type="checkbox" checked={orphans} onChange={(e) => setOrphans(e.target.checked)} />Chỉ mục chưa có liên kết</label>
          <small className="right"><span className="dot" style={{ background: '#a3223b' }} />Viền đỏ: quá hạn rà soát</small>
        </div>
        <div className="card flush">
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Đồ thị liên kết tri thức" style={{ display: 'block', background: 'var(--paper)' }}>
            {sub.edges.map((e, i) => { const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) return null; const on = hover && (e.from === hover || e.to === hover); return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={on ? '#2155d9' : '#c3d0e6'} strokeWidth={on ? 2.5 : 1.2} strokeDasharray={e.kind === 'wiki' ? undefined : '4 3'} />; })}
            {sub.nodes.map((n) => { const p = pos.get(n.id)!; const r = 7 + Math.min(10, n.degree * 2); const dim = near && hover !== n.id && !near.has(n.id); return (
              <g key={n.id} transform={`translate(${p.x},${p.y})`} style={{ cursor: 'pointer', opacity: dim ? 0.25 : 1 }} onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onClick={() => go(itemHref(n.id))} tabIndex={0} role="link" aria-label={`${TYPE_LABEL[n.itemType]} ${n.title}, ${n.degree} liên kết`} onKeyDown={(e) => e.key === 'Enter' && go(itemHref(n.id))}>
                <circle r={r} fill={COLOR[n.itemType]} stroke={overdue.has(n.id) ? '#a3223b' : '#fff'} strokeWidth={overdue.has(n.id) ? 3 : 2} />
                <text y={r + 13} textAnchor="middle" fontSize={11} fill="var(--ink)" style={{ paintOrder: 'stroke', stroke: 'var(--paper)', strokeWidth: 3 }}>{n.title.length > 26 ? n.title.slice(0, 25) + '…' : n.title}</text>
              </g>); })}
          </svg>
        </div>
        <h2 className="section">Danh sách (dùng bàn phím)</h2>
        <div className="card list">{[...sub.nodes].sort((a, b) => b.degree - a.degree).map((n) => <a key={n.id} className="listrow" href={itemHref(n.id)}><Icon c={ICON[n.itemType]} /><div className="listcopy"><strong>{n.title}</strong><small>{TYPE_LABEL[n.itemType]} · {n.degree} liên kết{overdue.has(n.id) ? ' · quá hạn rà soát' : ''}</small></div></a>)}</div>
      </div></main>
    </>
  );
}
