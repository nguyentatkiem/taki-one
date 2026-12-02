import type { Store } from './store';
import type { Asset, BoardObject, Block, Comment, ID, Item, MapNode, Member, Role, Task } from './types';
import { ROLE_ORDER } from './types';

export const roleAtLeast = (r: Role, min: Role) => ROLE_ORDER.indexOf(r) >= ROLE_ORDER.indexOf(min);
const maxRole = (a: Role, b: Role) => (ROLE_ORDER.indexOf(a) >= ROLE_ORDER.indexOf(b) ? a : b);

/** Bộ nhớ đệm theo phiên bản kho: mọi ghi đều tăng version nên cache tự hết hạn. */
interface PermCache { version: string; members: Map<string, Member | undefined>; grants: Map<ID, import('./types').Grant[]>; roles: Map<string, Role> }
const caches = new WeakMap<Store, PermCache>();
function cacheOf(store: Store): PermCache {
  let c = caches.get(store);
  const v = store.version + ':' + store.mutations;
  if (!c || c.version !== v) {
    const grants = new Map<ID, import('./types').Grant[]>();
    for (const g of store.list('grant')) grants.set(g.itemId, [...(grants.get(g.itemId) ?? []), g]);
    c = { version: v, members: new Map(), grants, roles: new Map() };
    caches.set(store, c);
  }
  return c;
}

export function memberOf(store: Store, workspaceId: ID, userId: ID): Member | undefined {
  const c = cacheOf(store); const k = workspaceId + '|' + userId;
  if (!c.members.has(k)) c.members.set(k, store.list('member', (m) => m.workspaceId === workspaceId && m.userId === userId && m.active)[0]);
  return c.members.get(k);
}

export function ancestors(store: Store, item: Item): Item[] {
  const out: Item[] = [];
  const seen = new Set<ID>();
  let cur: Item | undefined = item;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur);
    cur = cur.parentId ? (store.get(cur.parentId, 'item') ?? (store.getRaw(cur.parentId) as Item | undefined)) : undefined;
  }
  return out;
}

/**
 * Quyền hiệu lực của user trên một mục nội dung.
 * - owner/admin: manage mọi mục.
 * - member: mặc định 'edit' với mục 'workspace' nếu không có tổ tiên riêng tư; grant tăng quyền.
 * - guest: chỉ theo grant.
 * - Mục riêng tư: người tạo/chủ sở hữu + grant.
 */
export function effectiveRole(store: Store, userId: ID, itemId: ID | undefined | null): Role {
  if (!itemId) return 'none';
  const c = cacheOf(store); const k = userId + '|' + itemId;
  const hit = c.roles.get(k);
  if (hit) return hit;
  const r = computeRole(store, userId, itemId, c);
  c.roles.set(k, r);
  return r;
}

function computeRole(store: Store, userId: ID, itemId: ID, c: PermCache): Role {
  const item = store.get(itemId, 'item') ?? (store.getRaw(itemId) as Item | undefined);
  if (!item || item.kind !== 'item' || item.deletedAt) return 'none';
  const m = memberOf(store, item.workspaceId, userId);
  if (!m) return 'none';
  if (m.role === 'owner' || m.role === 'admin') return 'manage';
  const chain = ancestors(store, item);
  const principals = new Set([userId, ...m.groupIds]);
  let role: Role = 'none';
  let privateChain = false;
  for (const a of chain) {
    if (a.visibility === 'private') {
      privateChain = true;
      if (a.ownerId === userId || a.createdBy === userId) role = maxRole(role, 'manage');
    }
    for (const g of c.grants.get(a.id) ?? []) if (principals.has(g.principalId)) role = maxRole(role, g.role);
  }
  if (!privateChain && m.role === 'member') role = maxRole(role, item.ownerId === userId ? 'manage' : 'edit');
  return role;
}

export const canRead = (s: Store, u: ID, itemId?: ID | null) => roleAtLeast(effectiveRole(s, u, itemId), 'view');
export const canComment = (s: Store, u: ID, itemId?: ID | null) => roleAtLeast(effectiveRole(s, u, itemId), 'comment');
export const canEdit = (s: Store, u: ID, itemId?: ID | null) => roleAtLeast(effectiveRole(s, u, itemId), 'edit');
export const canManage = (s: Store, u: ID, itemId?: ID | null) => roleAtLeast(effectiveRole(s, u, itemId), 'manage');

/** Item chứa thực thể (để kiểm quyền mọi loại đối tượng qua cùng một đường). */
export function containerItemId(store: Store, e: { kind: string } & Record<string, any>): ID | null {
  switch (e.kind) {
    case 'item': return e.id;
    case 'block': return (e as Block).pageId;
    case 'boardObject': return (e as BoardObject).boardId;
    case 'connector': return e.boardId;
    case 'mapNode': return (e as MapNode).mapId;
    case 'crossLink': return e.mapId;
    case 'asset': return (e as Asset).ownerItemId;
    case 'comment': return (e as Comment).itemId;
    case 'version': case 'approval': return e.itemId;
    case 'property': case 'view': return e.databaseId;
    case 'transcript': return e.pageId;
    case 'task': {
      const t = e as Task;
      return t.projectId ?? t.source?.itemId ?? null;
    }
    default: return null;
  }
}

/** Kiểm quyền đọc cho mọi loại thực thể. */
export function canReadEntity(store: Store, userId: ID, e: any): boolean {
  if (!e || e.deletedAt) return false;
  const m = memberOf(store, e.workspaceId, userId);
  if (!m) return false;
  if (e.kind === 'task') {
    const t = e as Task;
    if (t.assigneeId === userId || t.createdBy === userId) return true;
    const c = containerItemId(store, t);
    if (!c) return m.role !== 'guest';
    return canRead(store, userId, c);
  }
  if (e.kind === 'inbox') return e.ownerId === userId;
  if (e.kind === 'notification') return e.userId === userId;
  if (e.kind === 'audit') return m.role === 'owner' || m.role === 'admin';
  const c = containerItemId(store, e);
  if (!c) return m.role !== 'guest';
  return canRead(store, userId, c);
}

export function canEditEntity(store: Store, userId: ID, e: any): boolean {
  if (e.kind === 'task') {
    const t = e as Task;
    const m = memberOf(store, e.workspaceId, userId);
    if (!m) return false;
    if (t.assigneeId === userId || t.createdBy === userId) return true;
    const c = containerItemId(store, t);
    return c ? canEdit(store, userId, c) : m.role !== 'guest';
  }
  if (e.kind === 'inbox') return e.ownerId === userId;
  const c = containerItemId(store, e);
  return c ? canEdit(store, userId, c) : (memberOf(store, e.workspaceId, userId)?.role ?? 'guest') !== 'guest';
}
