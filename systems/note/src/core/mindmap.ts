import { NoteApp, ValidationError } from './app';
import type { ID, MapNode } from './types';
import { createItem } from './workspace';
import { createTask } from './tasks';
import { insertBlock } from './pages';
import { escapeHtml } from './util';

export function mapNodes(app: NoteApp, mapId: ID) {
  app.require(mapId, 'view', 'xem map');
  return app.store.list('mapNode', (n) => n.mapId === mapId);
}
export function rootOf(app: NoteApp, mapId: ID) { return app.store.list('mapNode', (n) => n.mapId === mapId && n.parentId === null)[0]; }
export function childrenOf(app: NoteApp, nodeId: ID) { return app.store.list('mapNode', (n) => n.parentId === nodeId).sort((a, b) => a.order - b.order); }

export interface TreeNode { node: MapNode; children: TreeNode[]; depth: number }
export function tree(app: NoteApp, mapId: ID): TreeNode | null {
  const root = rootOf(app, mapId);
  if (!root) return null;
  const all = app.store.list('mapNode', (n) => n.mapId === mapId);
  const by = new Map<ID | null, MapNode[]>();
  for (const n of all) by.set(n.parentId, [...(by.get(n.parentId) ?? []), n]);
  const build = (n: MapNode, d: number, seen: Set<ID>): TreeNode => {
    seen.add(n.id);
    return { node: n, depth: d, children: (by.get(n.id) ?? []).filter((c) => !seen.has(c.id)).sort((a, b) => a.order - b.order).map((c) => build(c, d + 1, seen)) };
  };
  return build(root, 0, new Set());
}

/** Outline phẳng (dùng cho chế độ Outline và thao tác bàn phím). */
export function outline(app: NoteApp, mapId: ID): TreeNode[] {
  const t = tree(app, mapId);
  const out: TreeNode[] = [];
  const walk = (x: TreeNode) => { out.push(x); if (!x.node.collapsed) x.children.forEach(walk); };
  if (t) walk(t);
  return out;
}

export function addChild(app: NoteApp, parentId: ID, label = 'Nhánh mới', at?: number): MapNode {
  const p = app.store.get(parentId, 'mapNode');
  if (!p) throw new ValidationError('Node cha không còn');
  app.require(p.mapId, 'edit', 'sửa map');
  return app.store.tx('addChild', () => {
    const sibs = childrenOf(app, parentId);
    const idx = at ?? sibs.length;
    sibs.slice(idx).forEach((s, i) => app.store.patch<'mapNode'>(s.id, { order: idx + i + 1 }));
    if (p.collapsed) app.store.patch<'mapNode'>(p.id, { collapsed: false });
    return app.store.create('mapNode', app.workspaceId, { mapId: p.mapId, parentId, order: idx, label, note: '', tags: [] });
  });
}

export function addSibling(app: NoteApp, nodeId: ID, label = 'Nhánh mới') {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n) throw new ValidationError('Node không còn');
  if (!n.parentId) return addChild(app, n.id, label);
  const idx = childrenOf(app, n.parentId).findIndex((s) => s.id === nodeId);
  return addChild(app, n.parentId, label, idx + 1);
}

/** Đặt/xóa ghi chú nhóm cho các nhánh con của một node. */
export function setGroupNote(app: NoteApp, nodeId: ID, text: string) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n) throw new ValidationError('Node không còn');
  app.require(n.mapId, 'edit', 'sửa Mind Map');
  if (text.trim() && !childrenOf(app, nodeId).length) throw new ValidationError('Nhánh chưa có node con để ghi chú nhóm');
  return app.store.patch<'mapNode'>(nodeId, { groupNote: text.trim() || undefined });
}

export function updateNode(app: NoteApp, id: ID, patch: Partial<MapNode>) {
  const n = app.store.get(id, 'mapNode');
  if (!n) throw new ValidationError('Node không còn');
  app.require(n.mapId, 'edit', 'sửa map');
  return app.store.patch<'mapNode'>(id, patch);
}

export function isAncestorNode(app: NoteApp, ancestorId: ID, nodeId: ID) {
  let cur = app.store.get(nodeId, 'mapNode');
  const seen = new Set<ID>();
  while (cur && !seen.has(cur.id)) { if (cur.id === ancestorId) return true; seen.add(cur.id); cur = cur.parentId ? app.store.get(cur.parentId, 'mapNode') : undefined; }
  return false;
}

/** Đổi cha / thứ tự. Chặn vòng lặp (kéo nhánh vào con của chính nó). Liên kết phụ giữ nguyên vì tách riêng. */
export function moveMapNode(app: NoteApp, nodeId: ID, newParentId: ID, index?: number) {
  const n = app.store.get(nodeId, 'mapNode');
  const p = app.store.get(newParentId, 'mapNode');
  if (!n || !p) throw new ValidationError('Node không còn');
  if (!n.parentId) throw new ValidationError('Không thể di chuyển node gốc');
  if (p.mapId !== n.mapId) throw new ValidationError('Chỉ di chuyển trong cùng một map');
  if (isAncestorNode(app, nodeId, newParentId)) throw new ValidationError('Không thể kéo nhánh vào con của chính nó');
  app.require(n.mapId, 'edit', 'sửa map');
  app.store.tx('moveMapNode', () => {
    const oldSibs = childrenOf(app, n.parentId!).filter((s) => s.id !== nodeId);
    oldSibs.forEach((s, i) => s.order !== i && app.store.patch<'mapNode'>(s.id, { order: i }));
    const sibs = childrenOf(app, newParentId).filter((s) => s.id !== nodeId);
    const idx = Math.max(0, Math.min(index ?? sibs.length, sibs.length));
    sibs.splice(idx, 0, n);
    sibs.forEach((s, i) => { if (s.id === nodeId) app.store.patch<'mapNode'>(s.id, { parentId: newParentId, order: i, manualPos: undefined }); else if (s.order !== i) app.store.patch<'mapNode'>(s.id, { order: i }); });
  });
}

/** Thụt/lùi trong Outline. */
export function indent(app: NoteApp, nodeId: ID) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n?.parentId) return;
  const sibs = childrenOf(app, n.parentId);
  const i = sibs.findIndex((s) => s.id === nodeId);
  if (i <= 0) return;
  moveMapNode(app, nodeId, sibs[i - 1].id);
}
export function outdent(app: NoteApp, nodeId: ID) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n?.parentId) return;
  const p = app.store.get(n.parentId, 'mapNode');
  if (!p?.parentId) return;
  const idx = childrenOf(app, p.parentId).findIndex((s) => s.id === p.id);
  moveMapNode(app, nodeId, p.parentId, idx + 1);
}
export function moveUpDown(app: NoteApp, nodeId: ID, dir: -1 | 1) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n?.parentId) return;
  const sibs = childrenOf(app, n.parentId);
  const i = sibs.findIndex((s) => s.id === nodeId);
  const j = i + dir;
  if (j < 0 || j >= sibs.length) return;
  moveMapNode(app, nodeId, n.parentId, j);
}

export function deleteNode(app: NoteApp, nodeId: ID) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n) return;
  if (!n.parentId) throw new ValidationError('Không xóa được node gốc');
  app.require(n.mapId, 'edit', 'xóa node');
  app.store.tx('deleteNode', () => {
    const walk = (id: ID) => {
      for (const c of childrenOf(app, id)) walk(c.id);
      for (const l of app.store.list('crossLink', (l) => l.fromId === id || l.toId === id)) app.store.destroy(l.id);
      app.store.destroy(id);
    };
    walk(nodeId);
  });
}

export function duplicateBranch(app: NoteApp, nodeId: ID) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n?.parentId) throw new ValidationError('Không nhân bản node gốc');
  return app.store.tx('dupBranch', () => {
    const copy = (src: MapNode, parentId: ID, order: number): MapNode => {
      const { id, rev, createdAt, updatedAt, createdBy, kind, workspaceId, ...rest } = src;
      const c = app.store.create('mapNode', app.workspaceId, { ...rest, parentId, order, manualPos: undefined });
      childrenOf(app, src.id).forEach((k, i) => copy(k, c.id, i));
      return c;
    };
    const idx = childrenOf(app, n.parentId!).findIndex((s) => s.id === nodeId);
    childrenOf(app, n.parentId!).slice(idx + 1).forEach((s) => app.store.patch<'mapNode'>(s.id, { order: s.order + 1 }));
    return copy(n, n.parentId!, idx + 1);
  });
}

export function addCrossLink(app: NoteApp, fromId: ID, toId: ID, label = '') {
  const a = app.store.get(fromId, 'mapNode'), b = app.store.get(toId, 'mapNode');
  if (!a || !b || a.mapId !== b.mapId) throw new ValidationError('Node không hợp lệ');
  if (fromId === toId) throw new ValidationError('Không nối node với chính nó');
  app.require(a.mapId, 'edit', 'thêm liên kết');
  return app.store.create('crossLink', app.workspaceId, { mapId: a.mapId, fromId, toId, label });
}

// ---------- Bố cục ----------
export type MapLayout = 'horizontal' | 'vertical' | 'radial' | 'org';
export const NODE_W = 160, NODE_H = 40;

export function layout(app: NoteApp, mapId: ID, mode: MapLayout): Map<ID, { x: number; y: number }> {
  const t = tree(app, mapId);
  const pos = new Map<ID, { x: number; y: number }>();
  if (!t) return pos;
  const visibleKids = (n: TreeNode) => (n.node.collapsed ? [] : n.children);
  const leaves = (n: TreeNode): number => { const k = visibleKids(n); return k.length ? k.reduce((s, c) => s + leaves(c), 0) : 1; };
  if (mode === 'radial') {
    const total = leaves(t);
    const place = (n: TreeNode, a0: number, a1: number) => {
      const r = n.depth * 200; const a = (a0 + a1) / 2;
      pos.set(n.node.id, { x: Math.cos(a) * r, y: Math.sin(a) * r });
      let cur = a0;
      for (const c of visibleKids(n)) { const span = ((a1 - a0) * leaves(c)) / leaves(n); place(c, cur, cur + span); cur += span; }
    };
    place(t, 0, Math.PI * 2 * (total > 1 ? 1 : 0.0001));
  } else {
    const horiz = mode === 'horizontal';
    const gapMain = horiz ? 220 : 90, gapCross = horiz ? 56 : 190;
    let cursor = 0;
    const place = (n: TreeNode): number => {
      const kids = visibleKids(n);
      let cross: number;
      if (!kids.length) { cross = cursor; cursor += gapCross; }
      else { const cs = kids.map(place); cross = (cs[0] + cs[cs.length - 1]) / 2; }
      const main = n.depth * gapMain;
      pos.set(n.node.id, horiz ? { x: main, y: cross } : { x: cross, y: main });
      return cross;
    };
    place(t);
  }
  // Vị trí chỉnh tay ghi đè
  for (const n of app.store.list('mapNode', (n) => n.mapId === mapId)) if (n.manualPos && pos.has(n.id)) pos.set(n.id, n.manualPos);
  return pos;
}

export function resetManualPositions(app: NoteApp, mapId: ID, branchId?: ID) {
  app.store.tx('resetPos', () => {
    for (const n of app.store.list('mapNode', (n) => n.mapId === mapId && !!n.manualPos)) {
      if (!branchId || isAncestorNode(app, branchId, n.id)) app.store.patch<'mapNode'>(n.id, { manualPos: undefined });
    }
  });
}

// ---------- Chuyển đổi ----------
export function nodeToPage(app: NoteApp, nodeId: ID, parentId: ID | null) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n) throw new ValidationError('Node không còn');
  app.require(n.mapId, 'edit', 'chuyển node');
  return app.store.tx('nodeToPage', () => {
    const p = createItem(app, { itemType: 'page', title: n.label, parentId });
    const first = app.store.list('block', (b) => b.pageId === p.id)[0];
    if (first) app.store.patch<'block'>(first.id, { text: n.note });
    insertBlock(app, p.id, { type: 'callout', text: `Nguồn: Mind Map — [[${n.label}|${n.mapId}]]`, props: { refId: n.id, refKind: 'mapNode' } });
    app.store.patch<'mapNode'>(n.id, { refId: p.id, refKind: 'item' });
    return p;
  });
}

export function nodeToTask(app: NoteApp, nodeId: ID) {
  const n = app.store.get(nodeId, 'mapNode');
  if (!n) throw new ValidationError('Node không còn');
  app.require(n.mapId, 'edit', 'chuyển node');
  return app.store.tx('nodeToTask', () => {
    const t = createTask(app, { title: n.label, note: n.note, source: { kind: 'mapNode', id: n.id, itemId: n.mapId, label: app.store.get(n.mapId, 'item')?.title } });
    app.store.patch<'mapNode'>(n.id, { refId: t.id, refKind: 'task' });
    return t;
  });
}

// ---------- Nhập/xuất ----------
export interface ParsedNode { label: string; children: ParsedNode[]; groupNote?: string }

export function parseMarkdownOutline(md: string): ParsedNode[] {
  const root: ParsedNode = { label: '', children: [] };
  const stack: { level: number; node: ParsedNode }[] = [{ level: -1, node: root }];
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    if (!raw.trim()) continue;
    let level: number; let label: string;
    const h = raw.match(/^(#{1,6})\s+(.*)/);
    const li = raw.match(/^(\s*)[-*+]\s+(.*)/) ?? raw.match(/^(\s*)\d+[.)]\s+(.*)/);
    if (h) { level = h[1].length - 1; label = h[2]; }
    else if (li) { level = 10 + Math.floor(li[1].replace(/\t/g, '  ').length / 2); label = li[2]; }
    else continue;
    const g = label.match(/\s*\{nhóm: ([^}]*)\}\s*$/);
    const node: ParsedNode = { label: (g ? label.slice(0, g.index) : label).trim(), children: [], ...(g ? { groupNote: g[1] } : {}) };
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level, node });
  }
  return root.children;
}

export function parseOpml(xml: string): ParsedNode[] {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.querySelector('parsererror')) throw new ValidationError('OPML không hợp lệ');
    const walk = (el: Element): ParsedNode => ({ label: el.getAttribute('text') ?? '', children: [...el.children].filter((c) => c.tagName === 'outline').map(walk), ...(el.getAttribute('_groupNote') ? { groupNote: el.getAttribute('_groupNote')! } : {}) });
    const body = doc.querySelector('body');
    return body ? [...body.children].filter((c) => c.tagName === 'outline').map(walk) : [];
  }
  // Bộ đọc tối giản cho môi trường không có DOM
  const root: ParsedNode = { label: '', children: [] };
  const stack = [root];
  const re = /<outline\b([^>]*?)(\/?)>|<\/outline>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[0].startsWith('</')) { stack.pop(); continue; }
    const text = (m[1].match(/text="([^"]*)"/)?.[1] ?? '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const dec = (x: string) => x.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const gn = m[1].match(/_groupNote="([^"]*)"/)?.[1];
    const n: ParsedNode = { label: text, children: [], ...(gn ? { groupNote: dec(gn) } : {}) };
    stack[stack.length - 1].children.push(n);
    if (!m[2]) stack.push(n);
  }
  return root.children;
}

export function importOutline(app: NoteApp, mapId: ID, parentId: ID, nodes: ParsedNode[]) {
  app.require(mapId, 'edit', 'nhập');
  let n = 0;
  app.store.tx('importOutline', () => {
    const add = (pid: ID, list: ParsedNode[]) => list.forEach((x) => { const c = addChild(app, pid, x.label); n++; add(c.id, x.children); if (x.groupNote && x.children.length) app.store.patch<'mapNode'>(c.id, { groupNote: x.groupNote }); });
    add(parentId, nodes);
  });
  return n;
}

export function exportMarkdown(app: NoteApp, mapId: ID) {
  const t = tree(app, mapId);
  if (!t) return { text: '', lost: [] as string[] };
  const lines = [`# ${t.node.label}`];
  const walk = (n: TreeNode, d: number) => { lines.push(`${'  '.repeat(d)}- ${n.node.label}${n.node.groupNote ? ` {nhóm: ${n.node.groupNote}}` : ''}`); n.children.forEach((c) => walk(c, d + 1)); };
  t.children.forEach((c) => walk(c, 0));
  return { text: lines.join('\n') + '\n', lost: lostOnExport(app, mapId) };
}

export function exportOpml(app: NoteApp, mapId: ID) {
  const t = tree(app, mapId);
  const walk = (n: TreeNode): string => `<outline text="${escapeHtml(n.node.label)}"${n.node.note ? ` _note="${escapeHtml(n.node.note)}"` : ''}${n.node.groupNote ? ` _groupNote="${escapeHtml(n.node.groupNote)}"` : ''}>${n.children.map(walk).join('')}</outline>`;
  const text = `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>${escapeHtml(t?.node.label ?? '')}</title></head><body>${t ? walk(t) : ''}</body></opml>\n`;
  return { text, lost: lostOnExport(app, mapId) };
}

function lostOnExport(app: NoteApp, mapId: ID) {
  const lost: string[] = [];
  const nodes = app.store.list('mapNode', (n) => n.mapId === mapId);
  if (nodes.some((n) => n.manualPos)) lost.push('Vị trí chỉnh tay');
  if (nodes.some((n) => n.color)) lost.push('Màu node');
  if (app.store.list('crossLink', (l) => l.mapId === mapId).length) lost.push('Đường nối phụ');
  if (nodes.some((n) => n.refId)) lost.push('Tham chiếu tới việc/trang');
  if (nodes.some((n) => n.assetId)) lost.push('Ảnh gắn node');
  return lost;
}
