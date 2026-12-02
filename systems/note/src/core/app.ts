import { Store, PermissionError, ValidationError } from './store';
import type { ID, Item, Role, Notification, Workspace } from './types';
import { effectiveRole, roleAtLeast, memberOf } from './permissions';

export { PermissionError, ValidationError };

/** Ngữ cảnh thực thi lệnh: kho + người dùng + workspace hiện tại. */
export class NoteApp {
  store: Store;
  userId: ID;
  workspaceId: ID;
  constructor(store: Store, userId: ID, workspaceId: ID) {
    this.store = store;
    this.userId = userId;
    this.workspaceId = workspaceId;
    store.actorId = userId;
  }

  as(userId: ID): NoteApp { return new NoteApp(this.store, userId, this.workspaceId); }

  get workspace(): Workspace | undefined { return this.store.get(this.workspaceId, 'workspace'); }
  get member() { return memberOf(this.store, this.workspaceId, this.userId); }
  get isAdmin() { const r = this.member?.role; return r === 'owner' || r === 'admin'; }

  role(itemId: ID | null | undefined): Role { return effectiveRole(this.store, this.userId, itemId); }

  require(itemId: ID | null | undefined, min: Role, action = 'thao tác'): Item {
    // Luôn kiểm quyền với danh tính hiện tại của kho, tránh lệch giữa các phiên.
    this.store.actorId = this.userId;
    const item = itemId ? this.store.get(itemId, 'item') : undefined;
    if (!item) throw new ValidationError('Không tìm thấy mục hoặc mục đã bị xóa');
    if (!roleAtLeast(this.role(itemId), min)) {
      this.audit('denied:' + action, itemId!, 'denied');
      throw new PermissionError(`Bạn cần quyền "${min}" để ${action}`);
    }
    return item;
  }

  requireMember() {
    this.store.actorId = this.userId;
    const m = this.member;
    if (!m) throw new PermissionError('Bạn không thuộc workspace này');
    return m;
  }

  audit(action: string, objectId?: ID, result: 'ok' | 'denied' | 'error' = 'ok', detail?: string) {
    this.store.create('audit', this.workspaceId, { actorId: this.userId, action, objectId, result, detail });
  }

  notify(userId: ID, type: Notification['type'], text: string, targetId: ID | undefined, dedupeKey: string) {
    if (userId === this.userId && type !== 'due' && type !== 'system') return;
    if (this.store.list('notification', (n) => n.dedupeKey === dedupeKey).length) return; // không trùng khi retry
    const muted = (this.store.meta['mute:' + userId] as ID[] | undefined) ?? [];
    if (targetId && muted.includes(targetId)) return;
    this.store.create('notification', this.workspaceId, { userId, type, text, targetId, read: false, dedupeKey });
  }
}
