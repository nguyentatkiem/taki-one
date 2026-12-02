import { NoteApp, ValidationError } from './app';
import type { Anchor, BoardObject, Connector, ID } from './types';
import { uid } from './util';
import { createTask } from './tasks';

export function boardObjects(app: NoteApp, boardId: ID) {
  app.require(boardId, 'view', 'xem board');
  return app.store.list('boardObject', (o) => o.boardId === boardId).sort((a, b) => a.z - b.z);
}
export function boardConnectors(app: NoteApp, boardId: ID) { return app.store.list('connector', (c) => c.boardId === boardId); }

export function addObject(app: NoteApp, boardId: ID, data: Partial<BoardObject> & { type: BoardObject['type'] }): BoardObject {
  app.require(boardId, 'edit', 'sửa board');
  const z = Math.max(0, ...app.store.list('boardObject', (o) => o.boardId === boardId).map((o) => o.z)) + 1;
  const defaults: Record<string, Partial<BoardObject>> = {
    sticky: { w: 180, h: 140, color: '#fff3a8', text: '' },
    text: { w: 200, h: 40, color: 'transparent', text: 'Văn bản' },
    shape: { w: 160, h: 100, color: '#dbeafe', shape: 'rect', text: '' },
    frame: { w: 640, h: 420, color: '#f8fafc', text: 'Frame' },
    link: { w: 240, h: 64, color: '#ffffff' },
    ref: { w: 240, h: 96, color: '#ffffff' },
    pen: { w: 1, h: 1, color: '#1f2937' },
    image: { w: 320, h: 240, color: '#fff' },
    file: { w: 220, h: 64, color: '#fff' },
    icon: { w: 48, h: 48, color: 'transparent', text: '⭐' },
  };
  return app.store.create('boardObject', app.workspaceId, { x: 0, y: 0, text: '', ...defaults[data.type], ...data, boardId, z: data.type === 'frame' ? -z : z } as any);
}

export function updateObject(app: NoteApp, id: ID, patch: Partial<BoardObject>) {
  const o = app.store.get(id, 'boardObject');
  if (!o) throw new ValidationError('Đối tượng không còn');
  app.require(o.boardId, 'edit', 'sửa board');
  if (o.locked && (patch.x !== undefined || patch.y !== undefined || patch.w !== undefined) && patch.locked === undefined) throw new ValidationError('Đối tượng đang khóa');
  return app.store.patch<'boardObject'>(id, patch);
}

export function moveObjects(app: NoteApp, ids: ID[], dx: number, dy: number) {
  app.store.tx('moveObjects', () => {
    for (const id of ids) {
      const o = app.store.get(id, 'boardObject');
      if (!o || o.locked) continue;
      updateObject(app, id, { x: Math.round(o.x + dx), y: Math.round(o.y + dy) });
      // Đối tượng trong frame di chuyển theo frame
      if (o.type === 'frame') for (const c of objectsInFrame(app, o)) if (!ids.includes(c.id)) app.store.patch<'boardObject'>(c.id, { x: Math.round(c.x + dx), y: Math.round(c.y + dy) });
    }
  });
}

export function objectsInFrame(app: NoteApp, f: BoardObject) {
  return app.store.list('boardObject', (o) => o.boardId === f.boardId && o.id !== f.id && o.type !== 'frame' && o.x >= f.x && o.y >= f.y && o.x + o.w <= f.x + f.w && o.y + o.h <= f.y + f.h);
}

export function deleteObjects(app: NoteApp, ids: ID[]) {
  app.store.tx('deleteObjects', () => {
    for (const id of ids) {
      const o = app.store.get(id, 'boardObject');
      if (!o) continue;
      app.require(o.boardId, 'edit', 'xóa');
      for (const c of app.store.list('connector', (c) => c.from.objectId === id || c.to.objectId === id)) app.store.destroy(c.id);
      app.store.destroy(id);
    }
  });
}

export function connect(app: NoteApp, boardId: ID, fromId: ID, toId: ID, opts: { label?: string; fromAnchor?: Anchor; toAnchor?: Anchor; arrow?: Connector['arrow'] } = {}) {
  app.require(boardId, 'edit', 'nối');
  if (fromId === toId) throw new ValidationError('Không nối một đối tượng với chính nó');
  for (const id of [fromId, toId]) if (app.store.get(id, 'boardObject')?.boardId !== boardId) throw new ValidationError('Đối tượng không thuộc board');
  return app.store.create('connector', app.workspaceId, { boardId, from: { objectId: fromId, anchor: opts.fromAnchor ?? 'center' }, to: { objectId: toId, anchor: opts.toAnchor ?? 'center' }, label: opts.label ?? '', arrow: opts.arrow ?? 'end' });
}

export function anchorPoint(o: Pick<BoardObject, 'x' | 'y' | 'w' | 'h'>, a: Anchor, toward?: { x: number; y: number }) {
  const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
  if (a === 'center' && toward) {
    // Điểm trên cạnh theo hướng tới đối tượng kia
    const dx = toward.x - cx, dy = toward.y - cy;
    if (!dx && !dy) return { x: cx, y: cy };
    const sx = Math.abs(dx) > 0 ? (o.w / 2) / Math.abs(dx) : Infinity;
    const sy = Math.abs(dy) > 0 ? (o.h / 2) / Math.abs(dy) : Infinity;
    const s = Math.min(sx, sy);
    return { x: cx + dx * s, y: cy + dy * s };
  }
  return { top: { x: cx, y: o.y }, bottom: { x: cx, y: o.y + o.h }, left: { x: o.x, y: cy }, right: { x: o.x + o.w, y: cy }, center: { x: cx, y: cy } }[a];
}

/** Tính lại hình học connector từ vị trí hiện tại của 2 đầu (connector bám theo vật thể). */
export function connectorGeometry(app: NoteApp, c: Connector) {
  const a = app.store.get(c.from.objectId, 'boardObject');
  const b = app.store.get(c.to.objectId, 'boardObject');
  if (!a || !b) return null;
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const p1 = anchorPoint(a, c.from.anchor, cb);
  const p2 = anchorPoint(b, c.to.anchor, ca);
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx: (p1.x + p2.x) / 2, my: (p1.y + p2.y) / 2 };
}

export function reorder(app: NoteApp, ids: ID[], where: 'front' | 'back') {
  const first = app.store.get(ids[0], 'boardObject');
  if (!first) return;
  const all = app.store.list('boardObject', (o) => o.boardId === first.boardId);
  const zs = all.map((o) => o.z);
  let z = where === 'front' ? Math.max(...zs) + 1 : Math.min(...zs) - ids.length;
  app.store.tx('reorder', () => { for (const id of ids) updateObject(app, id, { z: z++ }); });
}

export function groupObjects(app: NoteApp, ids: ID[]) {
  const g = uid('grp');
  app.store.tx('group', () => { for (const id of ids) updateObject(app, id, { groupId: g }); });
  return g;
}

export function align(app: NoteApp, ids: ID[], mode: 'left' | 'right' | 'top' | 'bottom' | 'hcenter' | 'vcenter' | 'hdist' | 'vdist') {
  const objs = ids.map((id) => app.store.get(id, 'boardObject')!).filter(Boolean);
  if (objs.length < 2) return;
  app.store.tx('align', () => {
    const minX = Math.min(...objs.map((o) => o.x)), maxX = Math.max(...objs.map((o) => o.x + o.w));
    const minY = Math.min(...objs.map((o) => o.y)), maxY = Math.max(...objs.map((o) => o.y + o.h));
    if (mode === 'hdist' || mode === 'vdist') {
      const key = mode === 'hdist' ? 'x' : 'y'; const size = mode === 'hdist' ? 'w' : 'h';
      const sorted = [...objs].sort((a, b) => a[key] - b[key]);
      const total = sorted.reduce((s, o) => s + o[size], 0);
      const span = (mode === 'hdist' ? maxX - minX : maxY - minY) - total;
      const gap = span / (sorted.length - 1);
      let cur = mode === 'hdist' ? minX : minY;
      for (const o of sorted) { updateObject(app, o.id, { [key]: Math.round(cur) } as any); cur += o[size] + gap; }
      return;
    }
    for (const o of objs) {
      const p: Partial<BoardObject> = {};
      if (mode === 'left') p.x = minX; if (mode === 'right') p.x = maxX - o.w;
      if (mode === 'top') p.y = minY; if (mode === 'bottom') p.y = maxY - o.h;
      if (mode === 'hcenter') p.x = Math.round((minX + maxX) / 2 - o.w / 2);
      if (mode === 'vcenter') p.y = Math.round((minY + maxY) / 2 - o.h / 2);
      updateObject(app, o.id, p);
    }
  });
}

export const snap = (v: number, grid = 8) => Math.round(v / grid) * grid;

export function bounds(objs: Pick<BoardObject, 'x' | 'y' | 'w' | 'h'>[]) {
  if (!objs.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...objs.map((o) => o.x)), y = Math.min(...objs.map((o) => o.y));
  return { x, y, w: Math.max(...objs.map((o) => o.x + o.w)) - x, h: Math.max(...objs.map((o) => o.y + o.h)) - y };
}

/** Gom sticky theo màu hoặc thẻ thành cột. */
export function clusterStickies(app: NoteApp, boardId: ID, by: 'color' | 'tag') {
  const st = app.store.list('boardObject', (o) => o.boardId === boardId && o.type === 'sticky');
  const groups = new Map<string, BoardObject[]>();
  for (const s of st) { const k = by === 'color' ? s.color : s.tags?.[0] ?? 'Chưa gắn thẻ'; groups.set(k, [...(groups.get(k) ?? []), s]); }
  const b = bounds(st);
  app.store.tx('cluster', () => {
    let col = 0;
    for (const [, arr] of groups) {
      arr.forEach((s, i) => updateObject(app, s.id, { x: b.x + col * 210, y: b.y + i * 160 }));
      col++;
    }
  });
  return [...groups.keys()];
}

/** Outline theo trật tự (trên→dưới, trái→phải) từ các sticky đã chọn. */
export function outlineFromStickies(app: NoteApp, ids: ID[]) {
  return ids.map((id) => app.store.get(id, 'boardObject')!).filter(Boolean).sort((a, b) => a.y - b.y || a.x - b.x).map((o) => o.text.trim()).filter(Boolean);
}

export function stickyToTask(app: NoteApp, id: ID) {
  const o = app.store.get(id, 'boardObject');
  if (!o) throw new ValidationError('Sticky không còn');
  app.require(o.boardId, 'edit', 'chuyển thành việc');
  return app.store.tx('stickyToTask', () => {
    const t = createTask(app, { title: o.text || 'Việc từ sticky', source: { kind: 'boardObject', id: o.id, itemId: o.boardId, label: app.store.get(o.boardId, 'item')?.title } });
    app.store.patch<'boardObject'>(o.id, { type: 'ref', refId: t.id, refKind: 'task', h: Math.max(o.h, 96) });
    return t;
  });
}

export function vote(app: NoteApp, id: ID) {
  const o = app.store.get(id, 'boardObject');
  if (!o) return;
  app.require(o.boardId, 'comment', 'bình chọn');
  const v = o.votes ?? [];
  app.store.patch<'boardObject'>(id, { votes: v.includes(app.userId) ? v.filter((x) => x !== app.userId) : [...v, app.userId] });
}

export const BOARD_TEMPLATES: Record<string, { title: string; objects: Partial<BoardObject>[] }> = {
  storyboard: { title: 'Storyboard', objects: [1, 2, 3, 4].map((i) => ({ type: 'frame' as const, x: (i - 1) * 340, y: 0, w: 320, h: 220, text: 'Cảnh ' + i })) },
  journey: { title: 'Customer Journey', objects: ['Nhận biết', 'Cân nhắc', 'Mua', 'Sử dụng', 'Giới thiệu'].map((t, i) => ({ type: 'frame' as const, x: i * 260, y: 0, w: 240, h: 360, text: t })) },
  flowchart: { title: 'Flowchart', objects: [{ type: 'shape', shape: 'ellipse', x: 0, y: 0, text: 'Bắt đầu' }, { type: 'shape', shape: 'rect', x: 0, y: 160, text: 'Xử lý' }, { type: 'shape', shape: 'diamond', x: 0, y: 320, text: 'Điều kiện?' }, { type: 'shape', shape: 'ellipse', x: 0, y: 480, text: 'Kết thúc' }] },
  brainstorm: { title: 'Brainstorming', objects: [{ type: 'frame', x: 0, y: 0, w: 900, h: 520, text: 'Ý tưởng' }, ...[0, 1, 2, 3, 4, 5].map((i) => ({ type: 'sticky' as const, x: 40 + (i % 3) * 200, y: 60 + Math.floor(i / 3) * 170, text: '' }))] },
  roadmap: { title: 'Roadmap', objects: ['Q1', 'Q2', 'Q3', 'Q4'].map((t, i) => ({ type: 'frame' as const, x: i * 300, y: 0, w: 280, h: 400, text: t })) },
  agent: { title: 'Sơ đồ AI Agent', objects: [{ type: 'shape', x: 0, y: 120, text: 'Người dùng' }, { type: 'shape', x: 240, y: 120, text: 'Agent điều phối' }, { type: 'shape', x: 480, y: 0, text: 'Công cụ' }, { type: 'shape', x: 480, y: 120, text: 'Bộ nhớ' }, { type: 'shape', x: 480, y: 240, text: 'Mô hình' }] },
};

export function applyBoardTemplate(app: NoteApp, boardId: ID, key: string) {
  const t = BOARD_TEMPLATES[key];
  if (!t) throw new ValidationError('Không có mẫu');
  return app.store.tx('boardTemplate', () => {
    const objs = t.objects.map((o) => addObject(app, boardId, o as any));
    if (key === 'flowchart' || key === 'agent') {
      const pairs = key === 'flowchart' ? [[0, 1], [1, 2], [2, 3]] : [[0, 1], [1, 2], [1, 3], [1, 4]];
      for (const [a, b] of pairs) connect(app, boardId, objs[a].id, objs[b].id);
    }
    return objs;
  });
}

export function frames(app: NoteApp, boardId: ID) {
  return app.store.list('boardObject', (o) => o.boardId === boardId && o.type === 'frame').sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Lasso: chọn đối tượng có tâm nằm trong đa giác (ray casting). */
export function pointInPolygon(p: { x: number; y: number }, poly: { x: number; y: number }[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export function objectsInLasso(objs: BoardObject[], poly: { x: number; y: number }[]) {
  if (poly.length < 3) return [];
  return objs.filter((o) => o.type !== 'frame' && pointInPolygon({ x: o.x + o.w / 2, y: o.y + o.h / 2 }, poly)).map((o) => o.id);
}

/** Chia vùng xuất thành các trang A4 ngang khi board lớn. */
export function pageTiles(b: { x: number; y: number; w: number; h: number }, pageW = 1600, pageH = 1131) {
  const tiles: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = b.y; y < b.y + b.h; y += pageH) for (let x = b.x; x < b.x + b.w; x += pageW) tiles.push({ x, y, w: Math.min(pageW, b.x + b.w - x), h: Math.min(pageH, b.y + b.h - y) });
  return tiles;
}
