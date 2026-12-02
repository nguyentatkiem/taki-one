// Đồ thị liên kết tri thức: nút = mục nội dung người dùng được xem; cạnh = wiki link, tham chiếu, nhúng, trang con, thẻ trên board/map.
import type { NoteApp } from './app';
import type { ID, Item } from './types';
import { canRead } from './permissions';
import { wikiLinks, resolveWiki } from './pages';

export interface GraphEdge { from: ID; to: ID; kind: 'wiki' | 'ref' | 'embed' | 'child' | 'board' | 'map' | 'task' }
export interface Graph { nodes: (Item & { degree: number })[]; edges: GraphEdge[] }

export function linkGraph(app: NoteApp, opts: { includeTasks?: boolean } = {}): Graph {
  const s = app.store;
  const items = s.list('item', (i) => i.workspaceId === app.workspaceId && ['page', 'board', 'map', 'database'].includes(i.itemType) && !i.isTemplate).filter((i) => canRead(s, app.userId, i.id));
  const ids = new Set(items.map((i) => i.id));
  const edges = new Map<string, GraphEdge>();
  const add = (from: ID, to: ID | undefined, kind: GraphEdge['kind']) => {
    if (!to || from === to) return;
    // Bản ghi CSDL quy về CSDL; việc quy về nguồn của việc
    const rec = s.get(to, 'item'); if (rec?.itemType === 'record' && rec.databaseId) to = rec.databaseId;
    const task = s.get(to, 'task'); if (task) to = task.source?.itemId ?? task.projectId ?? undefined;
    if (!to || !ids.has(to) || from === to) return;
    const k = [from, to].sort().join('|') + kind;
    if (!edges.has(k)) edges.set(k, { from, to, kind });
  };
  for (const b of s.list('block', (b) => ids.has(b.pageId))) {
    for (const l of wikiLinks(b.text)) add(b.pageId, resolveWiki(app, l.title, l.id)?.id, 'wiki');
    if (b.type === 'ref') add(b.pageId, b.props.refId, b.props.refKind === 'task' ? 'task' : 'ref');
    if (b.type === 'embed') add(b.pageId, b.props.refId, 'embed');
    if (b.type === 'childPage') add(b.pageId, b.props.refId, 'child');
    if (b.type === 'synced') add(b.pageId, s.get(b.props.syncedFrom, 'block')?.pageId, 'embed');
  }
  for (const o of s.list('boardObject', (o) => ids.has(o.boardId) && !!o.refId)) add(o.boardId, o.refId, 'board');
  for (const n of s.list('mapNode', (n) => ids.has(n.mapId) && !!n.refId)) add(n.mapId, n.refId, 'map');
  void opts;
  const list = [...edges.values()];
  const deg = new Map<ID, number>();
  for (const e of list) { deg.set(e.from, (deg.get(e.from) ?? 0) + 1); deg.set(e.to, (deg.get(e.to) ?? 0) + 1); }
  return { nodes: items.map((i) => ({ ...i, degree: deg.get(i.id) ?? 0 })), edges: list };
}

/** Bố cục lực đơn giản, xác định (không ngẫu nhiên) để kết quả ổn định giữa các lần vẽ. */
export function forceLayout(g: Graph, w = 900, h = 600, iterations = 220) {
  const n = g.nodes.length;
  const pos = new Map<ID, { x: number; y: number }>();
  g.nodes.forEach((nd, i) => { const a = (i / Math.max(1, n)) * Math.PI * 2; pos.set(nd.id, { x: w / 2 + Math.cos(a) * w * 0.35, y: h / 2 + Math.sin(a) * h * 0.35 }); });
  const k = Math.min(160, Math.sqrt((w * h) / Math.max(1, n)) * 0.3);
  for (let it = 0; it < iterations; it++) {
    const disp = new Map<ID, { x: number; y: number }>(g.nodes.map((nd) => [nd.id, { x: 0, y: 0 }]));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = pos.get(g.nodes[i].id)!, b = pos.get(g.nodes[j].id)!;
      let dx = a.x - b.x, dy = a.y - b.y; const d = Math.max(0.01, Math.hypot(dx, dy)); const f = (k * k) / d;
      dx /= d; dy /= d; const da = disp.get(g.nodes[i].id)!, db = disp.get(g.nodes[j].id)!;
      da.x += dx * f; da.y += dy * f; db.x -= dx * f; db.y -= dy * f;
    }
    for (const e of g.edges) {
      const a = pos.get(e.from)!, b = pos.get(e.to)!; if (!a || !b) continue;
      let dx = a.x - b.x, dy = a.y - b.y; const d = Math.max(0.01, Math.hypot(dx, dy)); const f = (d * d) / k;
      dx /= d; dy /= d; disp.get(e.from)!.x -= dx * f; disp.get(e.from)!.y -= dy * f; disp.get(e.to)!.x += dx * f; disp.get(e.to)!.y += dy * f;
    }
    // Lực hút về tâm giữ cụm rời không trôi ra mép
    for (const nd of g.nodes) { const p = pos.get(nd.id)!, d = disp.get(nd.id)!; d.x += (w / 2 - p.x) * 0.08 * k / 10; d.y += (h / 2 - p.y) * 0.08 * k / 10; }
    const temp = (w / 10) * (1 - it / iterations);
    for (const nd of g.nodes) {
      const p = pos.get(nd.id)!, d = disp.get(nd.id)!; const len = Math.max(0.01, Math.hypot(d.x, d.y));
      p.x = Math.min(w - 40, Math.max(40, p.x + (d.x / len) * Math.min(len, temp)));
      p.y = Math.min(h - 30, Math.max(30, p.y + (d.y / len) * Math.min(len, temp)));
    }
  }
  return pos;
}
