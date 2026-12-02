import { NoteApp, ValidationError, PermissionError } from './app';
import type { ID, RefKind, SourceLink, Task, TaskStatus } from './types';
import { canEditEntity, canReadEntity, canRead } from './permissions';
import { DAY, startOfDay } from './util';
import { insertBlock } from './pages';

export function createTask(app: NoteApp, data: Partial<Task> & { title: string }): Task {
  app.requireMember();
  if (data.projectId) app.require(data.projectId, 'edit', 'tạo việc trong dự án');
  if (!data.title.trim()) throw new ValidationError('Tên việc không được trống');
  return app.store.tx('createTask', () => {
    const t = app.store.create('task', app.workspaceId, {
      id: data.id, title: data.title.trim(), status: data.status ?? 'todo', assigneeId: data.assigneeId, priority: data.priority ?? 'normal',
      due: data.due, projectId: data.projectId, parentTaskId: data.parentTaskId, dependsOn: data.dependsOn ?? [], repeat: data.repeat,
      reminders: data.reminders ?? [], source: data.source, note: data.note, copiedFrom: data.copiedFrom,
    });
    if (t.assigneeId && t.assigneeId !== app.userId) app.notify(t.assigneeId, 'assign', `Bạn được giao: ${t.title}`, t.id, 'assign:' + t.id + ':' + t.assigneeId);
    return t;
  });
}

function getTask(app: NoteApp, id: ID) {
  const t = app.store.get(id, 'task');
  if (!t) throw new ValidationError('Không tìm thấy công việc');
  if (!canEditEntity(app.store, app.userId, t)) throw new PermissionError('Bạn không có quyền sửa công việc này');
  return t;
}

export function updateTask(app: NoteApp, id: ID, patch: Partial<Task>) {
  const t = getTask(app, id);
  if (patch.dependsOn) for (const d of patch.dependsOn) if (wouldCycle(app, id, d)) throw new ValidationError('Phụ thuộc vòng: không thể phụ thuộc vào việc đang chờ chính nó');
  if (patch.parentTaskId) { let p: Task | undefined = app.store.get(patch.parentTaskId, 'task'); while (p) { if (p.id === id) throw new ValidationError('Không thể đặt việc con làm cha'); p = p.parentTaskId ? app.store.get(p.parentTaskId, 'task') : undefined; } }
  return app.store.tx('updateTask', () => {
    const before = t.status;
    const n = app.store.patch<'task'>(id, patch);
    if (patch.assigneeId && patch.assigneeId !== t.assigneeId) app.notify(patch.assigneeId, 'assign', `Bạn được giao: ${n.title}`, id, 'assign:' + id + ':' + patch.assigneeId);
    if (patch.status && patch.status !== before) {
      emitEvent(app, { type: 'statusChanged', entityId: id, to: patch.status, eventId: `status:${id}:${n.rev}` });
      if (patch.status === 'done' && n.repeat) spawnRepeat(app, n);
    }
    return n;
  });
}

export function setTaskStatus(app: NoteApp, id: ID, status: TaskStatus) { return updateTask(app, id, { status }); }

function spawnRepeat(app: NoteApp, t: Task) {
  const step = t.repeat === 'daily' ? DAY : t.repeat === 'weekly' ? 7 * DAY : 30 * DAY;
  const key = `repeat:${t.id}:${t.due ?? 0}`;
  if (app.store.list('task', (x) => x.note === key).length) return;
  createTask(app, { ...t, id: undefined, status: 'todo', due: (t.due ?? app.store.now()) + step, note: key, reminders: [] } as any);
}

export function wouldCycle(app: NoteApp, taskId: ID, dependsOnId: ID): boolean {
  if (taskId === dependsOnId) return true;
  const stack = [dependsOnId]; const seen = new Set<ID>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(app.store.get(cur, 'task')?.dependsOn ?? []));
  }
  return false;
}

export function addDependency(app: NoteApp, id: ID, dependsOnId: ID) {
  const t = getTask(app, id);
  if (t.dependsOn.includes(dependsOnId)) return t;
  return updateTask(app, id, { dependsOn: [...t.dependsOn, dependsOnId] });
}

/** Sao chép: ID mới, lịch sử riêng, không liên kết trạng thái với bản gốc. */
export function copyTask(app: NoteApp, id: ID): Task {
  const t = app.store.get(id, 'task');
  if (!t || !canReadEntity(app.store, app.userId, t)) throw new PermissionError();
  return createTask(app, { title: t.title + ' (bản sao)', status: 'todo', assigneeId: t.assigneeId, priority: t.priority, due: t.due, projectId: t.projectId, source: t.source, copiedFrom: t.id, note: t.note });
}

export function visibleTasks(app: NoteApp) {
  return app.store.list('task', (t) => t.workspaceId === app.workspaceId).filter((t) => canReadEntity(app.store, app.userId, t));
}

export type MyTaskBucket = 'today' | 'upcoming' | 'overdue' | 'waiting' | 'done' | 'nodate';
export function myTasks(app: NoteApp, tz?: string): Record<MyTaskBucket, Task[]> {
  const now = app.store.now();
  const sod = startOfDay(now, tz);
  const eod = sod + DAY;
  const out: Record<MyTaskBucket, Task[]> = { today: [], upcoming: [], overdue: [], waiting: [], done: [], nodate: [] };
  for (const t of visibleTasks(app).filter((t) => t.assigneeId === app.userId || (!t.assigneeId && t.createdBy === app.userId))) {
    if (t.status === 'done') out.done.push(t);
    else if (t.status === 'waiting') out.waiting.push(t);
    else if (!t.due) out.nodate.push(t);
    else if (t.due < sod) out.overdue.push(t);
    else if (t.due < eod) out.today.push(t);
    else out.upcoming.push(t);
  }
  for (const k of Object.keys(out) as MyTaskBucket[]) out[k].sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
  return out;
}

/** Chạy nhắc việc: idempotent theo khóa nhắc, an toàn khi retry. */
export function runReminders(app: NoteApp) {
  const now = app.store.now();
  let sent = 0;
  app.store.tx('reminders', () => {
    for (const t of app.store.list('task', (t) => t.workspaceId === app.workspaceId && t.status !== 'done')) {
      const target = t.assigneeId ?? t.createdBy;
      const rem = t.reminders.map((r) => {
        if (r.sentAt || r.at > now) return r;
        app.notify(target, 'due', `Nhắc việc: ${t.title}`, t.id, 'reminder:' + t.id + ':' + r.key);
        sent++;
        return { ...r, sentAt: now };
      });
      if (rem.some((r, i) => r !== t.reminders[i])) app.store.patch<'task'>(t.id, { reminders: rem });
      if (t.due && t.due < now + DAY && t.due > now - DAY) app.notify(target, 'due', `Sắp đến hạn: ${t.title}`, t.id, 'due:' + t.id + ':' + t.due);
    }
  });
  return sent;
}

// ---------- Tham chiếu: một nguồn dữ liệu, nhiều bề mặt ----------
/** Ghim một thực thể (việc, trang, bản ghi) lên trang/board/map bằng tham chiếu cùng ID. */
export function createReference(app: NoteApp, refKind: RefKind, refId: ID, host: { pageId?: ID; afterBlockId?: ID | null; boardId?: ID; x?: number; y?: number; mapId?: ID; parentNodeId?: ID }) {
  const target = app.store.get(refId);
  if (!target) throw new ValidationError('Đối tượng tham chiếu không còn');
  if (!canReadEntity(app.store, app.userId, target)) throw new PermissionError('Bạn không có quyền xem đối tượng nguồn');
  if (host.pageId) return insertBlock(app, host.pageId, { afterId: host.afterBlockId, type: 'ref', props: { refId, refKind } });
  if (host.boardId) {
    app.require(host.boardId, 'edit', 'ghim lên board');
    return app.store.create('boardObject', app.workspaceId, { boardId: host.boardId, type: 'ref', x: host.x ?? 0, y: host.y ?? 0, w: 240, h: 96, z: app.store.now(), text: '', color: '#ffffff', refId, refKind });
  }
  if (host.mapId) {
    app.require(host.mapId, 'edit', 'gắn vào map');
    const parent = host.parentNodeId ?? app.store.list('mapNode', (n) => n.mapId === host.mapId && n.parentId === null)[0]?.id;
    const sibs = app.store.list('mapNode', (n) => n.parentId === parent);
    return app.store.create('mapNode', app.workspaceId, { mapId: host.mapId, parentId: parent ?? null, order: sibs.length, label: (target as any).title ?? '', note: '', tags: [], refId, refKind });
  }
  throw new ValidationError('Thiếu nơi gắn tham chiếu');
}

/** Mọi nơi đang tham chiếu tới một ID (để hiện "đang dùng ở"). */
export function referencesTo(app: NoteApp, refId: ID) {
  const out: { hostKind: 'block' | 'boardObject' | 'mapNode'; hostId: ID; itemId: ID }[] = [];
  for (const b of app.store.list('block', (b) => b.props.refId === refId)) out.push({ hostKind: 'block', hostId: b.id, itemId: b.pageId });
  for (const o of app.store.list('boardObject', (o) => o.refId === refId)) out.push({ hostKind: 'boardObject', hostId: o.id, itemId: o.boardId });
  for (const n of app.store.list('mapNode', (n) => n.refId === refId)) out.push({ hostKind: 'mapNode', hostId: n.id, itemId: n.mapId });
  return out.filter((r) => canRead(app.store, app.userId, r.itemId));
}

/** Đọc tham chiếu đã lọc quyền — không rò tiêu đề khi người xem không có quyền nguồn. */
export function readReference(app: NoteApp, refId?: ID): { state: 'ok'; title: string; entity: any } | { state: 'forbidden' | 'missing' } {
  if (!refId) return { state: 'missing' };
  const e = app.store.get(refId);
  if (!e) return { state: 'missing' };
  if (!canReadEntity(app.store, app.userId, e)) return { state: 'forbidden' };
  return { state: 'ok', title: (e as any).title ?? (e as any).label ?? '', entity: e };
}

/** Tạo việc từ checklist / đoạn / sticky / node — lưu liên kết nguồn. */
export function taskFromSource(app: NoteApp, src: { kind: RefKind; id: ID }, extra: Partial<Task> = {}): Task {
  const e: any = app.store.get(src.id);
  if (!e) throw new ValidationError('Nguồn không còn');
  const itemId = e.kind === 'block' ? e.pageId : e.kind === 'boardObject' ? e.boardId : e.kind === 'mapNode' ? e.mapId : e.id;
  app.require(itemId, 'edit', 'tạo việc từ nội dung');
  const title = (e.text ?? e.label ?? e.title ?? '').trim() || 'Việc mới';
  const source: SourceLink = { kind: src.kind, id: src.id, itemId, label: app.store.get(itemId, 'item')?.title };
  return app.store.tx('taskFromSource', () => {
    const task = createTask(app, { title, source, projectId: extra.projectId, ...extra });
    if (e.kind === 'block') app.store.patch<'block'>(e.id, { props: { ...e.props, refId: task.id, refKind: 'task' }, type: e.type === 'todo' ? 'todo' : e.type });
    if (e.kind === 'boardObject') app.store.patch<'boardObject'>(e.id, { type: 'ref', refId: task.id, refKind: 'task' });
    if (e.kind === 'mapNode') app.store.patch<'mapNode'>(e.id, { refId: task.id, refKind: 'task' });
    return task;
  });
}

// ---------- Sự kiện → tự động hóa ----------
import { handleEvent } from './automation';
export function emitEvent(app: NoteApp, ev: { type: string; entityId: ID; to?: string; eventId: string; databaseId?: ID; depth?: number }) {
  handleEvent(app, ev);
}
