import { NoteApp, ValidationError, PermissionError } from './app';
import type { Block, ID, Item, ItemType, Workspace, Role } from './types';
import { between, uid } from './util';
import { canRead } from './permissions';
import type { Store } from './store';

export function createWorkspace(store: Store, opts: { name: string; mode: 'personal' | 'team'; userId: ID; userName: string; email?: string; id?: ID }): Workspace {
  return store.tx('createWorkspace', () => {
    const id = opts.id ?? uid('ws');
    const ws = store.create('workspace', id, {
      id, name: opts.name, mode: opts.mode, aiEnabled: true, aiProvider: 'local', settings: { reviewDays: 90 },
    } as any) as Workspace;
    store.create('member', ws.id, { userId: opts.userId, name: opts.userName, email: opts.email ?? '', role: 'owner', groupIds: [], active: true });
    return store.get(ws.id, 'workspace')!;
  });
}

export function children(app: NoteApp, parentId: ID | null, opts: { includeRecords?: boolean } = {}): Item[] {
  return app.store
    .list('item', (i) => i.workspaceId === app.workspaceId && i.parentId === parentId && (opts.includeRecords || i.itemType !== 'record'))
    .filter((i) => canRead(app.store, app.userId, i.id))
    .sort((a, b) => a.order - b.order);
}

export function isDescendant(app: NoteApp, candidateId: ID, ancestorId: ID): boolean {
  let cur = app.store.get(candidateId, 'item');
  const seen = new Set<ID>();
  while (cur && !seen.has(cur.id)) {
    if (cur.id === ancestorId) return true;
    seen.add(cur.id);
    cur = cur.parentId ? app.store.get(cur.parentId, 'item') : undefined;
  }
  return false;
}

export function createItem(app: NoteApp, opts: { itemType: ItemType; title: string; parentId: ID | null; id?: ID; visibility?: 'workspace' | 'private'; icon?: string; after?: ID; extra?: Partial<Item> }): Item {
  if (opts.parentId) app.require(opts.parentId, 'edit', 'tạo mục con');
  else {
    const m = app.requireMember();
    if (m.role === 'guest') throw new PermissionError('Khách không tạo được mục gốc');
  }
  return app.store.tx('createItem', () => {
    const sibs = children(app, opts.parentId, { includeRecords: opts.itemType === 'record' });
    let order: number;
    if (opts.after) {
      const i = sibs.findIndex((s) => s.id === opts.after);
      order = between(sibs[i]?.order, sibs[i + 1]?.order);
    } else order = between(sibs[sibs.length - 1]?.order, undefined);
    const item = app.store.create('item', app.workspaceId, {
      id: opts.id, itemType: opts.itemType, title: opts.title, parentId: opts.parentId, order,
      visibility: opts.visibility ?? 'workspace', pinnedBy: [], favoriteBy: [], tags: [], ownerId: app.userId, icon: opts.icon,
      ...(opts.itemType === 'page' ? { docStatus: 'draft' as const } : {}),
      ...opts.extra,
    });
    if (opts.itemType === 'page' && !opts.extra?.isTemplate) {
      app.store.create('block', app.workspaceId, { pageId: item.id, parentBlockId: null, order: 1000, type: 'paragraph', text: '', props: {} });
    }
    if (opts.itemType === 'map') {
      app.store.create('mapNode', app.workspaceId, { mapId: item.id, parentId: null, order: 0, label: opts.title, note: '', tags: [] });
    }
    if (opts.itemType === 'database') {
      app.store.create('property', app.workspaceId, { databaseId: item.id, name: 'Tên', type: 'title', order: 0, schemaVersion: 1 });
      app.store.create('view', app.workspaceId, { databaseId: item.id, name: 'Bảng', layout: 'table', filter: { mode: 'and', conds: [] }, sorts: [], hidden: [], order: 0 });
    }
    return item;
  });
}

export function renameItem(app: NoteApp, id: ID, title: string) {
  app.require(id, 'edit', 'đổi tên');
  if (!title.trim()) throw new ValidationError('Tên không được để trống');
  return app.store.patch<'item'>(id, { title: title.trim() });
}

/** Xem trước quyền sau khi chuyển: ai mất/được quyền đọc. */
export function previewMove(app: NoteApp, id: ID, newParentId: ID | null) {
  const item = app.require(id, 'manage', 'di chuyển');
  if (newParentId && isDescendant(app, newParentId, id)) return { ok: false as const, reason: 'Không thể chuyển mục vào chính nó hoặc mục con của nó' };
  const members = app.store.list('member', (m) => m.workspaceId === app.workspaceId && m.active);
  const before = members.filter((m) => canRead(app.store, m.userId, id)).map((m) => m.userId);
  // mô phỏng
  const fake = { ...item, parentId: newParentId };
  app.store.entities.set(id, fake as Item);
  app.store.touch();
  const after = members.filter((m) => canRead(app.store, m.userId, id)).map((m) => m.userId);
  app.store.entities.set(id, item);
  app.store.touch();
  return {
    ok: true as const,
    lose: members.filter((m) => before.includes(m.userId) && !after.includes(m.userId)).map((m) => m.name),
    gain: members.filter((m) => !before.includes(m.userId) && after.includes(m.userId)).map((m) => m.name),
  };
}

export function moveItem(app: NoteApp, id: ID, newParentId: ID | null, afterId?: ID) {
  app.require(id, 'manage', 'di chuyển');
  if (newParentId) app.require(newParentId, 'edit', 'chuyển vào');
  if (newParentId && isDescendant(app, newParentId, id)) throw new ValidationError('Không thể chuyển mục vào chính nó hoặc mục con của nó');
  const sibs = children(app, newParentId).filter((s) => s.id !== id);
  let order: number;
  if (afterId === undefined) order = between(sibs[sibs.length - 1]?.order, undefined);
  else if (afterId === '') order = between(undefined, sibs[0]?.order);
  else { const i = sibs.findIndex((s) => s.id === afterId); order = between(sibs[i]?.order, sibs[i + 1]?.order); }
  app.store.tx('moveItem', () => { app.store.patch<'item'>(id, { parentId: newParentId, order }); app.audit('move', id); });
}

export function togglePin(app: NoteApp, id: ID) {
  const it = app.require(id, 'view', 'ghim');
  const has = it.pinnedBy.includes(app.userId);
  app.store.patch<'item'>(id, { pinnedBy: has ? it.pinnedBy.filter((u) => u !== app.userId) : [...it.pinnedBy, app.userId] });
}
export function toggleFavorite(app: NoteApp, id: ID) {
  const it = app.require(id, 'view', 'yêu thích');
  const has = it.favoriteBy.includes(app.userId);
  app.store.patch<'item'>(id, { favoriteBy: has ? it.favoriteBy.filter((u) => u !== app.userId) : [...it.favoriteBy, app.userId] });
}

export function breadcrumb(app: NoteApp, id: ID): Item[] {
  const out: Item[] = [];
  let cur = app.store.get(id, 'item');
  const seen = new Set<ID>();
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); out.unshift(cur); cur = cur.parentId ? app.store.get(cur.parentId, 'item') : undefined; }
  return out;
}

/**
 * Nhân bản một trang hoặc cả cây. linkMode='remap' đổi liên kết nội bộ sang bản sao, 'keep' giữ link về bản gốc.
 */
export function duplicateTree(app: NoteApp, id: ID, opts: { linkMode: 'remap' | 'keep'; parentId?: ID | null } = { linkMode: 'remap' }): Item {
  const src = app.require(id, 'view', 'nhân bản');
  const s = app.store;
  return s.tx('duplicate', () => {
    const map = new Map<ID, ID>();
    const items: Item[] = [];
    const walk = (it: Item) => { items.push(it); map.set(it.id, uid('ite')); for (const c of s.list('item', (x) => x.parentId === it.id)) walk(c); };
    walk(src);
    const targetParent = opts.parentId === undefined ? src.parentId : opts.parentId;
    for (const it of items) {
      const newId = map.get(it.id)!;
      const parentId = it.id === src.id ? targetParent : map.get(it.parentId!)!;
      const { id: _i, rev, createdAt, updatedAt, createdBy, kind, workspaceId, ...rest } = it;
      s.create('item', app.workspaceId, { ...rest, id: newId, parentId, title: it.id === src.id ? it.title + ' (bản sao)' : it.title, ownerId: app.userId, pinnedBy: [], favoriteBy: [], docStatus: it.itemType === 'page' ? 'draft' : it.docStatus, publishedVersionId: undefined, databaseId: it.databaseId && map.get(it.databaseId) ? map.get(it.databaseId) : it.databaseId } as any);
      copyContents(app, it.id, newId, map, opts.linkMode);
    }
    return s.get(map.get(src.id)!, 'item')!;
  });
}

function copyContents(app: NoteApp, fromId: ID, toId: ID, map: Map<ID, ID>, linkMode: 'remap' | 'keep') {
  const s = app.store;
  const remap = (rid?: ID) => (rid && linkMode === 'remap' && map.has(rid) ? map.get(rid) : rid);
  const strip = (e: any) => { const { id, rev, createdAt, updatedAt, createdBy, kind, workspaceId, ...rest } = e; return rest; };
  const bmap = new Map<ID, ID>();
  const blocks = s.list('block', (b) => b.pageId === fromId);
  for (const b of blocks) bmap.set(b.id, uid('blo'));
  for (const b of blocks) {
    s.create('block', app.workspaceId, { ...strip(b), id: bmap.get(b.id), pageId: toId, parentBlockId: b.parentBlockId ? bmap.get(b.parentBlockId) ?? null : null, props: { ...b.props, refId: remap(b.props.refId) }, text: linkMode === 'remap' ? remapWikiLinks(app, b.text, map) : b.text });
  }
  const omap = new Map<ID, ID>();
  for (const o of s.list('boardObject', (o) => o.boardId === fromId)) {
    const n = s.create('boardObject', app.workspaceId, { ...strip(o), boardId: toId, refId: remap(o.refId) });
    omap.set(o.id, n.id);
  }
  for (const c of s.list('connector', (c) => c.boardId === fromId)) {
    if (omap.has(c.from.objectId) && omap.has(c.to.objectId)) s.create('connector', app.workspaceId, { ...strip(c), boardId: toId, from: { ...c.from, objectId: omap.get(c.from.objectId)! }, to: { ...c.to, objectId: omap.get(c.to.objectId)! } });
  }
  const nmap = new Map<ID, ID>();
  const nodes = s.list('mapNode', (n) => n.mapId === fromId);
  for (const n of nodes) nmap.set(n.id, uid('map'));
  for (const n of nodes) s.create('mapNode', app.workspaceId, { ...strip(n), id: nmap.get(n.id), mapId: toId, parentId: n.parentId ? nmap.get(n.parentId)! : null, refId: remap(n.refId) });
  for (const c of s.list('crossLink', (c) => c.mapId === fromId)) s.create('crossLink', app.workspaceId, { ...strip(c), mapId: toId, fromId: nmap.get(c.fromId)!, toId: nmap.get(c.toId)! });
  const pmap = new Map<ID, ID>();
  for (const p of s.list('property', (p) => p.databaseId === fromId)) { const n = s.create('property', app.workspaceId, { ...strip(p), databaseId: toId }); pmap.set(p.id, n.id); }
  for (const v of s.list('view', (v) => v.databaseId === fromId)) s.create('view', app.workspaceId, { ...strip(v), databaseId: toId, groupBy: v.groupBy && pmap.get(v.groupBy), dateProp: v.dateProp && pmap.get(v.dateProp), sorts: v.sorts.map((x) => ({ ...x, propId: pmap.get(x.propId) ?? x.propId })), hidden: v.hidden.map((h) => pmap.get(h) ?? h) });
  if (pmap.size) {
    for (const r of s.list('item', (r) => r.itemType === 'record' && r.parentId === toId)) {
      const vals: Record<ID, unknown> = {};
      for (const [k, v] of Object.entries(r.values ?? {})) vals[pmap.get(k) ?? k] = v;
      s.patch<'item'>(r.id, { values: vals, databaseId: toId });
    }
  }
}

function remapWikiLinks(app: NoteApp, text: string, map: Map<ID, ID>) {
  return text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (m, label, id) => (map.has(id) ? `[[${label}|${map.get(id)}]]` : m));
}

// ---------- Thùng rác ----------
export function trashItem(app: NoteApp, id: ID) {
  const it = app.require(id, 'manage', 'xóa');
  app.store.tx('trash', () => {
    const t = app.store.now();
    const walk = (x: Item) => {
      for (const c of app.store.list('item', (c) => c.parentId === x.id)) walk(c);
      app.store.patch<'item'>(x.id, { trashedAt: t, trashedFrom: x.parentId });
    };
    walk(it);
    app.audit('trash', id);
  });
}

export function trashList(app: NoteApp): Item[] {
  return app.store.list('item', (i) => i.workspaceId === app.workspaceId && !!i.trashedAt && !(i.parentId && app.store.getRaw(i.parentId) && (app.store.getRaw(i.parentId) as Item).trashedAt === i.trashedAt), { includeTrashed: true })
    .filter((i) => app.isAdmin || i.ownerId === app.userId || i.createdBy === app.userId);
}

export function restoreItem(app: NoteApp, id: ID, newParentId?: ID | null) {
  const it = app.store.list('item', (i) => i.id === id, { includeTrashed: true })[0];
  if (!it) throw new ValidationError('Không tìm thấy trong thùng rác');
  if (!(app.isAdmin || it.ownerId === app.userId || it.createdBy === app.userId)) throw new PermissionError();
  let parent = newParentId === undefined ? it.trashedFrom ?? null : newParentId;
  if (parent && !app.store.get(parent, 'item')) parent = null; // chỗ cũ không còn -> về gốc
  app.store.tx('restore', () => {
    const t = it.trashedAt;
    const walk = (x: Item) => {
      app.store.patch<'item'>(x.id, { trashedAt: undefined, trashedFrom: undefined });
      for (const c of app.store.list('item', (c) => c.parentId === x.id && c.trashedAt === t, { includeTrashed: true })) walk(c);
    };
    walk(it);
    app.store.patch<'item'>(id, { parentId: parent });
    app.audit('restore', id);
  });
  return parent;
}

export function purgeItem(app: NoteApp, id: ID) {
  const it = app.store.list('item', (i) => i.id === id, { includeTrashed: true })[0];
  if (!it || !(app.isAdmin || it.ownerId === app.userId)) throw new PermissionError();
  app.store.tx('purge', () => {
    const walk = (x: Item) => {
      for (const c of app.store.list('item', (c) => c.parentId === x.id, { includeTrashed: true })) walk(c);
      for (const k of ['block', 'boardObject', 'connector', 'mapNode', 'crossLink', 'property', 'view'] as const) {
        for (const e of app.store.list(k as any, (e: any) => e.pageId === x.id || e.boardId === x.id || e.mapId === x.id || e.databaseId === x.id)) app.store.destroy(e.id);
      }
      app.store.destroy(x.id);
    };
    walk(it);
    app.audit('purge', id);
  });
}

/** Trạng thái khi mở link: có / đã xóa / trong thùng rác / không có quyền. */
export function resolveLink(app: NoteApp, id: ID): { state: 'ok' | 'trashed' | 'deleted' | 'forbidden' | 'missing'; item?: Item } {
  const raw = app.store.getRaw(id) as Item | undefined;
  if (!raw) return { state: 'missing' };
  const itemId = raw.kind === 'item' ? raw.id : (raw as any).pageId ?? (raw as any).boardId ?? (raw as any).mapId ?? (raw as any).itemId;
  const item = app.store.getRaw(itemId) as Item | undefined;
  if (raw.deletedAt || !item || item.deletedAt) {
    if ((raw as any).kind === 'block' && item && !item.deletedAt && canRead(app.store, app.userId, item.id)) return { state: 'ok', item };
    return { state: 'deleted' };
  }
  if (item.trashedAt) return { state: 'trashed', item: canRead(app.store, app.userId, item.id) ? item : undefined };
  if (!canRead(app.store, app.userId, item.id)) return { state: 'forbidden' };
  return { state: 'ok', item };
}

// ---------- Chia sẻ ----------
export function grant(app: NoteApp, itemId: ID, principalId: ID, role: Role) {
  app.require(itemId, 'share', 'chia sẻ');
  app.store.tx('grant', () => {
    for (const g of app.store.list('grant', (g) => g.itemId === itemId && g.principalId === principalId)) app.store.destroy(g.id);
    if (role !== 'none') app.store.create('grant', app.workspaceId, { itemId, principalId, role });
    app.audit('grant:' + role, itemId, 'ok', principalId);
  });
}

export function setVisibility(app: NoteApp, itemId: ID, visibility: 'workspace' | 'private') {
  app.require(itemId, 'manage', 'đổi phạm vi');
  app.store.patch<'item'>(itemId, { visibility });
  app.audit('visibility:' + visibility, itemId);
}

export function createShareLink(app: NoteApp, itemId: ID, opts: { role: Role; recipients?: string[]; isPublic?: boolean; expiresAt?: number }) {
  app.require(itemId, 'share', 'tạo link chia sẻ');
  const link = app.store.create('shareLink', app.workspaceId, { itemId, token: uid('shr'), role: opts.role, recipients: opts.recipients ?? [], isPublic: !!opts.isPublic, expiresAt: opts.expiresAt });
  app.audit(opts.isPublic ? 'share:public' : 'share:link', itemId);
  return link;
}

export function revokeShareLink(app: NoteApp, linkId: ID) {
  const l = app.store.get(linkId, 'shareLink');
  if (!l) return;
  app.require(l.itemId, 'share', 'thu hồi link');
  app.store.patch<'shareLink'>(linkId, { revokedAt: app.store.now() });
  app.audit('share:revoke', l.itemId);
}

export function checkShareLink(app: NoteApp, token: string, email?: string) {
  const l = app.store.list('shareLink', (l) => l.token === token)[0];
  if (!l || l.revokedAt) return { ok: false, reason: 'Link đã bị thu hồi' };
  if (l.expiresAt && l.expiresAt < app.store.now()) return { ok: false, reason: 'Link đã hết hạn' };
  if (!l.isPublic && l.recipients.length && (!email || !l.recipients.includes(email))) return { ok: false, reason: 'Link chỉ dành cho người nhận được chỉ định' };
  return { ok: true, itemId: l.itemId, role: l.role };
}

export function inviteMember(app: NoteApp, opts: { userId: ID; name: string; email: string; role: 'admin' | 'member' | 'guest'; groupIds?: ID[] }) {
  if (!app.isAdmin) throw new PermissionError('Chỉ quản trị viên được mời thành viên');
  const m = app.store.create('member', app.workspaceId, { userId: opts.userId, name: opts.name, email: opts.email, role: opts.role, groupIds: opts.groupIds ?? [], active: true });
  app.audit('member:invite', m.id);
  return m;
}

export function transferOwnership(app: NoteApp, toUserId: ID, confirmName: string) {
  const me = app.member;
  if (me?.role !== 'owner') throw new PermissionError('Chỉ chủ sở hữu được chuyển giao');
  if (confirmName !== app.workspace?.name) throw new ValidationError('Nhập đúng tên workspace để xác nhận');
  const target = app.store.list('member', (m) => m.workspaceId === app.workspaceId && m.userId === toUserId)[0];
  if (!target) throw new ValidationError('Không tìm thấy thành viên');
  app.store.tx('transfer', () => {
    app.store.patch<'member'>(target.id, { role: 'owner' });
    app.store.patch<'member'>(me.id, { role: 'admin' });
    app.audit('owner:transfer', target.id);
  });
}

/** Nghỉ việc: khóa thành viên, chuyển quyền sở hữu tài liệu. */
export function offboardMember(app: NoteApp, userId: ID, toUserId: ID) {
  if (!app.isAdmin) throw new PermissionError();
  const m = app.store.list('member', (m) => m.workspaceId === app.workspaceId && m.userId === userId)[0];
  if (!m) return 0;
  if (m.role === 'owner') throw new ValidationError('Chuyển giao chủ sở hữu trước');
  return app.store.tx('offboard', () => {
    app.store.patch<'member'>(m.id, { active: false });
    let n = 0;
    for (const it of app.store.list('item', (i) => i.workspaceId === app.workspaceId && i.ownerId === userId)) { app.store.patch<'item'>(it.id, { ownerId: toUserId }); n++; }
    for (const g of app.store.list('grant', (g) => g.principalId === userId)) app.store.destroy(g.id);
    app.audit('member:offboard', m.id, 'ok', `${n} tài liệu chuyển`);
    return n;
  });
}

export function recentItems(app: NoteApp, limit = 10): Item[] {
  return app.store.list('item', (i) => i.workspaceId === app.workspaceId && i.itemType !== 'record' && i.itemType !== 'space' && i.itemType !== 'folder' && !i.isTemplate)
    .filter((i) => canRead(app.store, app.userId, i.id))
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

export function blocksOf(app: NoteApp, pageId: ID): Block[] {
  return app.store.list('block', (b) => b.pageId === pageId).sort((a, b) => a.order - b.order);
}
