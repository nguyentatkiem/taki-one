import type { Entity, ID, Op } from './types';
import type { Store } from './store';
import { uid } from './util';

export type OpResult = { opId: string; status: 'applied' | 'duplicate' | 'merged' | 'conflict' | 'rejected'; rev?: number; reason?: string; conflictId?: ID };

/**
 * Máy chủ đồng bộ (thuần logic, dùng được in-process và bọc HTTP trong server/).
 * - Idempotent theo opId.
 * - Gộp cấp trường: trường không bị ai sửa từ baseRev thì áp; khác nhau thì xung đột, giữ cả hai bản.
 * - Tombstone: thao tác cũ không hồi sinh đối tượng đã xóa.
 */
export class SyncServer {
  entities = new Map<ID, Entity>();
  /** Lịch sử giá trị trường theo rev để biết trường nào đã đổi kể từ baseRev. */
  fieldRev = new Map<ID, Record<string, number>>();
  /** Thiết bị ghi cuối cùng của từng trường: sửa liên tiếp từ cùng thiết bị không phải xung đột. */
  fieldDev = new Map<ID, Record<string, string>>();
  applied = new Map<string, OpResult>();
  log: { seq: number; entityId: ID }[] = [];
  seq = 0;
  conflicts: Entity[] = [];
  revoked = new Map<string, Set<ID>>(); // deviceId/userId -> itemIds bị thu hồi

  toJSON() { return { entities: [...this.entities.values()], fieldRev: Object.fromEntries(this.fieldRev), fieldDev: Object.fromEntries(this.fieldDev), applied: Object.fromEntries(this.applied), log: this.log, seq: this.seq }; }
  static fromJSON(j: any) {
    const s = new SyncServer();
    for (const e of j.entities ?? []) s.entities.set(e.id, e);
    s.fieldRev = new Map(Object.entries(j.fieldRev ?? {}));
    s.fieldDev = new Map(Object.entries(j.fieldDev ?? {}));
    s.applied = new Map(Object.entries(j.applied ?? {}));
    s.log = j.log ?? []; s.seq = j.seq ?? 0;
    return s;
  }

  private bump(id: ID) { this.seq++; this.log.push({ seq: this.seq, entityId: id }); }

  push(ops: Op[]): OpResult[] {
    return ops.map((op) => {
      const prior = this.applied.get(op.opId);
      if (prior) return { ...prior, status: 'duplicate' as const };
      const res = this.applyOne(op);
      this.applied.set(op.opId, res);
      return res;
    });
  }

  private applyOne(op: Op): OpResult {
    const cur = this.entities.get(op.entityId);
    if (op.type === 'create') {
      if (cur && !cur.deletedAt) return { opId: op.opId, status: 'duplicate', rev: cur.rev };
      if (cur?.deletedAt) return { opId: op.opId, status: 'rejected', reason: 'Đối tượng đã bị xóa' };
      const e = { ...(op.patch as any), rev: 1 } as any;
      delete e.srev;
      this.entities.set(e.id, e);
      this.fieldRev.set(e.id, Object.fromEntries(Object.keys(op.patch).map((k) => [k, 1])));
      this.fieldDev.set(e.id, Object.fromEntries(Object.keys(op.patch).map((k) => [k, op.deviceId])));
      this.bump(e.id);
      return { opId: op.opId, status: 'applied', rev: 1 };
    }
    if (!cur) return { opId: op.opId, status: 'rejected', reason: 'Không tồn tại trên máy chủ' };
    if (cur.deletedAt && op.type !== 'delete' && !('deletedAt' in op.patch && op.patch.deletedAt === null)) return { opId: op.opId, status: 'rejected', reason: 'Đối tượng đã bị xóa (tombstone)' };
    const fr = this.fieldRev.get(cur.id) ?? {};
    const fd = this.fieldDev.get(cur.id) ?? {};
    const conflictFields: string[] = [];
    const apply: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(op.patch)) {
      const changedSince = (fr[k] ?? 0) > op.baseRev && fd[k] !== op.deviceId;
      const same = JSON.stringify((cur as any)[k] ?? null) === JSON.stringify(v ?? null);
      if (!changedSince || same) apply[k] = v;
      else if (mergeable(k, (cur as any)[k], op.before[k], v)) apply[k] = mergeValue(k, (cur as any)[k], op.before[k], v as any[]);
      else conflictFields.push(k);
    }
    if (conflictFields.length) {
      const conflict: Entity = {
        id: uid('cfl'), kind: 'conflict', workspaceId: cur.workspaceId, rev: 1, createdAt: op.at, updatedAt: op.at, createdBy: op.actorId,
        entityId: cur.id, entityKind: cur.kind, fields: conflictFields,
        mine: Object.fromEntries(conflictFields.map((k) => [k, op.patch[k]])),
        theirs: Object.fromEntries(conflictFields.map((k) => [k, (cur as any)[k]])), status: 'open',
      } as Entity;
      this.entities.set(conflict.id, conflict);
      this.fieldRev.set(conflict.id, {});
      this.bump(conflict.id);
    }
    const rev = cur.rev + 1;
    if (Object.keys(apply).length) {
      const next = { ...cur, ...apply, rev, updatedAt: op.at } as any;
      for (const k of Object.keys(apply)) if (apply[k] === null && k !== 'deletedAt') delete next[k];
      if (apply.deletedAt === null) delete next.deletedAt;
      this.entities.set(cur.id, next);
      for (const k of Object.keys(apply)) { fr[k] = rev; fd[k] = op.deviceId; }
      this.fieldRev.set(cur.id, fr);
      this.fieldDev.set(cur.id, fd);
      this.bump(cur.id);
    }
    if (conflictFields.length) return { opId: op.opId, status: 'conflict', rev: this.entities.get(cur.id)!.rev, conflictId: [...this.entities.values()].filter((e) => e.kind === 'conflict').pop()!.id };
    return { opId: op.opId, status: op.baseRev === cur.rev ? 'applied' : 'merged', rev: this.entities.get(cur.id)!.rev };
  }

  pull(since: number, workspaceId?: ID): { checkpoint: number; entities: Entity[] } {
    const ids = new Set(this.log.filter((l) => l.seq > since).map((l) => l.entityId));
    const entities = [...ids].map((id) => this.entities.get(id)!).filter((e) => e && (!workspaceId || e.workspaceId === workspaceId));
    return { checkpoint: this.seq, entities };
  }
}

/** Gộp an toàn cho mảng tập hợp (pinnedBy, tags, votes...): hợp 3 chiều. */
function mergeable(k: string, theirs: unknown, base: unknown, mine: unknown) {
  return Array.isArray(theirs) && Array.isArray(mine) && (Array.isArray(base) || base === null || base === undefined) && ['pinnedBy', 'favoriteBy', 'tags', 'votes', 'dependsOn', 'assetIds', 'reviewerIds'].includes(k);
}
function mergeValue(k: string, theirs: any[], base: any, mine: any[]) {
  const b: any[] = Array.isArray(base) ? base : [];
  const added = mine.filter((x) => !b.includes(x));
  const removed = b.filter((x) => !mine.includes(x));
  return [...new Set([...theirs.filter((x) => !removed.includes(x)), ...added])];
}

export interface Transport {
  push(ops: Op[]): Promise<OpResult[]>;
  pull(since: number, workspaceId: ID): Promise<{ checkpoint: number; entities: Entity[] }>;
}

export class LocalTransport implements Transport {
  online = true;
  constructor(public server: SyncServer) {}
  async push(ops: Op[]) { if (!this.online) throw new Error('offline'); return this.server.push(structuredClone(ops)); }
  async pull(since: number, ws: ID) { if (!this.online) throw new Error('offline'); return structuredClone(this.server.pull(since, ws)); }
}

export class HttpTransport implements Transport {
  constructor(public baseUrl: string, public token?: string) {}
  private async req(path: string, body: unknown) {
    const r = await fetch(this.baseUrl + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(this.token ? { authorization: 'Bearer ' + this.token } : {}) }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  push(ops: Op[]) { return this.req('/api/sync/push', { ops }); }
  pull(since: number, workspaceId: ID) { return this.req('/api/sync/pull', { since, workspaceId }); }
}

export type SyncState = 'local' | 'pending' | 'synced' | 'attention';
export const SYNC_LABEL: Record<SyncState, string> = { local: 'Lưu trên máy', pending: 'Chờ đồng bộ', synced: 'Đã đồng bộ', attention: 'Cần xử lý' };

/** Đồng bộ theo checkpoint; giữ tiến độ khi gián đoạn; retry có giới hạn. */
export async function applySyncBatch(store: Store, transport: Transport, workspaceId: ID, opts: { batchSize?: number; maxAttempts?: number } = {}) {
  const maxAttempts = opts.maxAttempts ?? 5;
  const pending = store.ops.filter((o) => (o.status === 'pending' || (o.status === 'failed' && o.attempts < maxAttempts)) && o.workspaceId === workspaceId);
  const batch = pending.slice(0, opts.batchSize ?? 200);
  let pushed = 0, conflicts = 0;
  if (batch.length) {
    let results: OpResult[];
    try { results = await transport.push(batch); }
    catch (e: any) {
      for (const o of batch) { o.attempts++; o.status = 'failed'; o.lastError = String(e?.message ?? e); }
      store.updateOps(batch);
      store.meta.syncError = String(e?.message ?? e);
      return { ok: false, pushed: 0, pulled: 0, conflicts: 0, error: String(e?.message ?? e) };
    }
    for (const r of results) {
      const o = batch.find((x) => x.opId === r.opId)!;
      if (r.status === 'conflict') { o.status = 'conflict'; conflicts++; }
      else if (r.status === 'rejected') { o.status = 'synced'; o.lastError = r.reason; }
      else o.status = 'synced';
      pushed++;
    }
    store.updateOps(batch);
  }
  const since = Number(store.meta['checkpoint:' + workspaceId] ?? 0);
  let pulled = 0;
  try {
    const { checkpoint, entities } = await transport.pull(since, workspaceId);
    const localPending = new Set(store.ops.filter((o) => o.status === 'pending').map((o) => o.entityId));
    for (const e of entities) {
      if (localPending.has(e.id)) continue; // sẽ gửi ở lượt sau, server tự gộp
      store.applyRemote(e); pulled++;
    }
    store.meta['checkpoint:' + workspaceId] = checkpoint;
    store.meta.lastSyncAt = store.now();
    delete store.meta.syncError;
    store.flush();
  } catch (e: any) {
    store.meta.syncError = String(e?.message ?? e);
    return { ok: false, pushed, pulled, conflicts, error: String(e?.message ?? e) };
  }
  return { ok: true, pushed, pulled, conflicts };
}

export function syncState(store: Store, workspaceId: ID, teamMode: boolean): SyncState {
  if (store.list('conflict', (c) => c.workspaceId === workspaceId && c.status === 'open').length) return 'attention';
  if (store.ops.some((o) => o.workspaceId === workspaceId && o.status === 'failed' && o.attempts >= 5)) return 'attention';
  if (!teamMode) return 'local';
  if (store.ops.some((o) => o.workspaceId === workspaceId && (o.status === 'pending' || o.status === 'failed'))) return 'pending';
  return store.meta.lastSyncAt ? 'synced' : 'pending';
}

/** Giải quyết xung đột: chọn bản của tôi, của họ, hoặc giá trị hợp nhất. Tạo op mới trên rev hiện tại. */
export function resolveConflict(store: Store, conflictId: ID, choice: 'mine' | 'theirs' | { merged: Record<string, unknown> }) {
  const c = store.get(conflictId, 'conflict');
  if (!c) return;
  store.tx('resolveConflict', () => {
    if (choice !== 'theirs') {
      const vals = choice === 'mine' ? c.mine : choice.merged;
      store.patch(c.entityId, vals as any);
    }
    store.patch<'conflict'>(conflictId, { status: 'resolved' });
  });
}
