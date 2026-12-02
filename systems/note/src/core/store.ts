import type { Base, Entity, EntityKind, EntityOf, ID, Op } from './types';
import { uid } from './util';

export interface Persistence {
  load(): Promise<{ entities: Entity[]; ops: Op[]; meta: Record<string, unknown> } | null>;
  /** Ghi thực thể và hàng đợi trong cùng một giao dịch. */
  commit(entities: Entity[], ops: Op[], meta?: Record<string, unknown>): Promise<void>;
  clear?(): Promise<void>;
}

export class MemoryPersistence implements Persistence {
  data: { entities: Map<ID, Entity>; ops: Map<string, Op>; meta: Record<string, unknown> } = {
    entities: new Map(), ops: new Map(), meta: {},
  };
  async load() {
    if (!this.data.entities.size) return null;
    return {
      entities: [...this.data.entities.values()].map((e) => structuredClone(e)),
      ops: [...this.data.ops.values()].map((o) => structuredClone(o)),
      meta: structuredClone(this.data.meta),
    };
  }
  async commit(entities: Entity[], ops: Op[], meta?: Record<string, unknown>) {
    for (const e of entities) this.data.entities.set(e.id, structuredClone(e));
    for (const o of ops) this.data.ops.set(o.opId, structuredClone(o));
    if (meta) Object.assign(this.data.meta, structuredClone(meta));
  }
  async clear() { this.data = { entities: new Map(), ops: new Map(), meta: {} }; }
}

export class PermissionError extends Error {
  constructor(msg = 'Bạn không có quyền thực hiện thao tác này') { super(msg); this.name = 'PermissionError'; }
}
export class ValidationError extends Error {
  constructor(msg: string) { super(msg); this.name = 'ValidationError'; }
}

interface TxRecord { txId: string; label: string; ops: Op[]; actorId: ID }

/**
 * Kho thực thể local. Mỗi lần ghi tạo Op (có opId idempotency, baseRev) đưa vào hàng đợi đồng bộ.
 * Undo/redo chỉ đảo các giao dịch của chính phiên này và bỏ qua trường đã bị người khác sửa sau đó.
 */
export class Store {
  entities = new Map<ID, Entity>();
  ops: Op[] = [];
  meta: Record<string, unknown> = {};
  actorId: ID = 'system';
  deviceId: string = uid('dev');
  private listeners = new Set<() => void>();
  private currentTx: TxRecord | null = null;
  private undoStack: TxRecord[] = [];
  private redoStack: TxRecord[] = [];
  private dirty: Entity[] = [];
  private dirtyOps: Op[] = [];
  private savePromise: Promise<void> = Promise.resolve();
  version = 0;
  /** Tăng ở MỌI lần ghi (kể cả giữa giao dịch) để bộ đệm quyền/chỉ mục hết hạn đúng lúc. */
  mutations = 0;
  touch() { this.mutations++; }
  replaying = false;
  persistence: Persistence;
  now: () => number = () => Date.now();

  constructor(persistence: Persistence = new MemoryPersistence()) {
    this.persistence = persistence;
  }

  async load() {
    const data = await this.persistence.load();
    if (!data) return false;
    this.entities.clear();
    for (const e of data.entities) this.entities.set(e.id, e);
    this.ops = data.ops.filter((o) => o.status !== 'synced');
    this.meta = data.meta ?? {};
    if (typeof this.meta.deviceId === 'string') this.deviceId = this.meta.deviceId;
    this.emit();
    return true;
  }

  subscribe(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { this.mutations++; this.version++; for (const l of this.listeners) l(); }

  get<K extends EntityKind>(id: ID | undefined | null, kind?: K): EntityOf<K> | undefined {
    if (!id) return undefined;
    const e = this.entities.get(id);
    if (!e || e.deletedAt) return undefined;
    if (kind && e.kind !== kind) return undefined;
    return e as EntityOf<K>;
  }

  /** Lấy cả bản đã xóa (tombstone) — dùng cho màn khôi phục link. */
  getRaw(id: ID) { return this.entities.get(id); }

  list<K extends EntityKind>(kind: K, pred?: (e: EntityOf<K>) => boolean, opts: { includeTrashed?: boolean } = {}): EntityOf<K>[] {
    const out: EntityOf<K>[] = [];
    for (const e of this.entities.values()) {
      if (e.kind !== kind || e.deletedAt) continue;
      if (e.trashedAt && !opts.includeTrashed) continue;
      if (!pred || pred(e as EntityOf<K>)) out.push(e as EntityOf<K>);
    }
    return out;
  }

  tx<T>(label: string, fn: () => T): T {
    if (this.currentTx) return fn();
    const rec: TxRecord = { txId: uid('tx'), label, ops: [], actorId: this.actorId };
    this.currentTx = rec;
    try {
      const r = fn();
      this.currentTx = null;
      if (rec.ops.length && !this.replaying) { this.undoStack.push(rec); this.redoStack = []; if (this.undoStack.length > 200) this.undoStack.shift(); }
      this.flush();
      return r;
    } catch (err) {
      // Hoàn tác các thay đổi đã áp trong giao dịch lỗi.
      this.currentTx = null;
      for (const op of rec.ops.reverse()) this.revertOp(op, true);
      this.ops = this.ops.filter((o) => o.txId !== rec.txId);
      this.dirtyOps = this.dirtyOps.filter((o) => o.txId !== rec.txId);
      throw err;
    }
  }

  create<K extends EntityKind>(kind: K, workspaceId: ID, data: Omit<EntityOf<K>, keyof Base> & Partial<Base>): EntityOf<K> {
    return this.tx('create ' + kind, () => {
      const t = this.now();
      const e = {
        ...data,
        id: data.id ?? uid(kind.slice(0, 3)),
        kind,
        workspaceId,
        rev: 1,
        createdAt: data.createdAt ?? t,
        updatedAt: t,
        createdBy: data.createdBy ?? this.actorId,
      } as unknown as EntityOf<K>;
      if (this.entities.get(e.id) && !this.entities.get(e.id)!.deletedAt) throw new ValidationError('ID đã tồn tại: ' + e.id);
      this.entities.set(e.id, e);
      this.record(e, 'create', 0, { ...e } as unknown as Record<string, unknown>, {});
      return e;
    });
  }

  patch<K extends EntityKind>(id: ID, patch: Partial<EntityOf<K>>): EntityOf<K> {
    return this.tx('patch', () => {
      const cur = this.entities.get(id);
      if (!cur || cur.deletedAt) throw new ValidationError('Không tìm thấy đối tượng ' + id);
      const before: Record<string, unknown> = {};
      const changed: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        const old = (cur as any)[k];
        if (JSON.stringify(old) === JSON.stringify(v)) continue;
        before[k] = old === undefined ? null : structuredClone(old);
        changed[k] = v === undefined ? null : structuredClone(v);
      }
      if (!Object.keys(changed).length) return cur as EntityOf<K>;
      const next = { ...cur, ...patch, rev: cur.rev + 1, updatedAt: this.now() } as Entity;
      for (const k of Object.keys(changed)) if ((patch as any)[k] === undefined) delete (next as any)[k];
      this.entities.set(id, next);
      this.record(next, 'patch', (cur as any).srev ?? 0, changed, before);
      return next as EntityOf<K>;
    });
  }

  /** Xóa vĩnh viễn: giữ tombstone để đồng bộ không phục hồi lại do gói cũ. */
  destroy(id: ID) {
    return this.tx('delete', () => {
      const cur = this.entities.get(id);
      if (!cur || cur.deletedAt) return;
      const t = this.now();
      const next = { ...cur, deletedAt: t, rev: cur.rev + 1, updatedAt: t } as Entity;
      this.entities.set(id, next);
      this.record(next, 'delete', (cur as any).srev ?? 0, { deletedAt: t }, { deletedAt: null });
    });
  }

  private record(e: Entity, type: Op['type'], baseRev: number, patch: Record<string, unknown>, before: Record<string, unknown>) {
    this.mutations++;
    this.dirty.push(e);
    if (this.replaying) return;
    const op: Op = {
      opId: uid('op'), entityId: e.id, entityKind: e.kind, workspaceId: e.workspaceId, type, baseRev,
      patch: structuredClone(patch), before, at: this.now(), actorId: this.actorId, deviceId: this.deviceId,
      txId: this.currentTx?.txId ?? uid('tx'), attempts: 0, status: 'pending',
    };
    this.ops.push(op);
    this.dirtyOps.push(op);
    this.currentTx?.ops.push(op);
  }

  private revertOp(op: Op, silent = false) {
    const cur = this.entities.get(op.entityId);
    if (!cur) return;
    if (op.type === 'create') {
      if (silent) { this.mutations++; this.entities.delete(op.entityId); return; }
      this.destroy(op.entityId);
      return;
    }
    if (silent) { this.mutations++; this.entities.set(op.entityId, { ...cur, ...op.before } as Entity); return; }
    // Chỉ hoàn tác trường chưa bị thao tác khác ghi đè sau op này.
    const p: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(op.patch)) {
      if (JSON.stringify((cur as any)[k] ?? null) === JSON.stringify(v)) p[k] = op.before[k] ?? undefined;
    }
    if (op.type === 'delete') { const next = { ...cur, deletedAt: undefined, rev: cur.rev + 1 } as Entity; delete (next as any).deletedAt; this.entities.set(cur.id, next); this.record(next, 'patch', (cur as any).srev ?? 0, { deletedAt: null }, { deletedAt: cur.deletedAt }); return; }
    if (Object.keys(p).length) this.patch(op.entityId, p as any);
  }

  canUndo() { return this.undoStack.some((t) => t.actorId === this.actorId); }
  canRedo() { return this.redoStack.length > 0; }
  undo() {
    const idx = this.undoStack.map((t) => t.actorId).lastIndexOf(this.actorId);
    if (idx < 0) return false;
    const [rec] = this.undoStack.splice(idx, 1);
    const len = this.undoStack.length;
    const redo = this.redoStack;
    this.tx('undo', () => { for (const op of [...rec.ops].reverse()) this.revertOp(op); });
    if (this.undoStack.length > len) this.undoStack.pop(); // bỏ giao dịch 'undo' khỏi ngăn undo
    this.redoStack = redo;
    this.redoStack.push(rec);
    return true;
  }
  redo() {
    const rec = this.redoStack.pop();
    if (!rec) return false;
    const rest = this.redoStack;
    this.tx('redo', () => {
      for (const op of rec.ops) {
        if (op.type === 'create') {
          const cur = this.entities.get(op.entityId);
          if (cur?.deletedAt) { const n = { ...cur, rev: cur.rev + 1 } as Entity; delete (n as any).deletedAt; this.entities.set(n.id, n); this.record(n, 'patch', (cur as any).srev ?? 0, { deletedAt: null }, {}); }
        } else if (op.type === 'patch') this.patch(op.entityId, op.patch as any);
        else this.destroy(op.entityId);
      }
    });
    this.redoStack = rest;
    return true;
  }

  /** Áp thay đổi từ máy chủ (không tạo op mới). */
  applyRemote(e: Entity) {
    this.mutations++;
    const n = { ...e, srev: e.rev } as Entity;
    this.entities.set(e.id, n);
    this.dirty.push(n);
  }

  flush() {
    const ents = this.dirty; const ops = this.dirtyOps;
    this.dirty = []; this.dirtyOps = [];
    this.meta.deviceId = this.deviceId;
    if (ents.length || ops.length) {
      this.savePromise = this.savePromise.then(() => this.persistence.commit(ents, ops, this.meta)).catch((err) => {
        console.error('Lưu thất bại', err?.name);
        this.meta.lastSaveError = String(err?.message ?? err);
      });
    }
    this.emit();
  }

  /** Đánh dấu trạng thái op (đồng bộ) và lưu. */
  updateOps(ops: Op[]) {
    this.dirtyOps.push(...ops);
    this.ops = this.ops.filter((o) => o.status !== 'synced');
    this.flush();
  }

  whenSaved() { return this.savePromise; }

  pendingOps() { return this.ops.filter((o) => o.status === 'pending' || o.status === 'failed'); }

  snapshot(): Entity[] { return [...this.entities.values()].map((e) => structuredClone(e)); }
}
