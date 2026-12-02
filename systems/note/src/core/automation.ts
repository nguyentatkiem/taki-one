import type { NoteApp } from './app';
import type { ID, Rule } from './types';

const MAX_DEPTH = 3;

export interface AutoEvent { type: string; entityId: ID; to?: string; eventId: string; databaseId?: ID; depth?: number }

/**
 * Chạy quy tắc: idempotent theo (ruleId, eventId), chặn vòng lặp theo độ sâu, ghi nhật ký từng lần chạy.
 */
export function handleEvent(app: NoteApp, ev: AutoEvent, opts: { dryRun?: boolean } = {}) {
  const depth = ev.depth ?? 0;
  const rules = app.store.list('rule', (r) => r.workspaceId === app.workspaceId && r.enabled && r.trigger.type === ev.type);
  const runs: { ruleId: ID; status: string; log: string }[] = [];
  for (const r of rules) {
    if (r.trigger.to && r.trigger.to !== ev.to) continue;
    if (r.trigger.databaseId && r.trigger.databaseId !== ev.databaseId) continue;
    if (!opts.dryRun && app.store.list('ruleRun', (x) => x.ruleId === r.id && x.eventId === ev.eventId && x.status === 'ok').length) {
      runs.push({ ruleId: r.id, status: 'skipped', log: 'Đã chạy với sự kiện này' });
      continue;
    }
    if (depth >= MAX_DEPTH) {
      app.store.create('ruleRun', app.workspaceId, { ruleId: r.id, eventId: ev.eventId, status: 'skipped', depth, log: 'Dừng: vượt giới hạn kích hoạt dây chuyền (chống vòng lặp)' });
      continue;
    }
    const entity: any = app.store.get(ev.entityId);
    if (!r.conditions.every((c) => entity && entity[c.field] === c.eq)) { runs.push({ ruleId: r.id, status: 'skipped', log: 'Không thỏa điều kiện' }); continue; }
    const logs: string[] = [];
    try {
      if (!opts.dryRun) {
        app.store.tx('rule:' + r.name, () => {
          for (const a of r.actions) logs.push(runAction(app, r, a, ev, depth));
          app.store.create('ruleRun', app.workspaceId, { ruleId: r.id, eventId: ev.eventId, status: 'ok', depth, log: logs.join('; ') });
        });
      } else for (const a of r.actions) logs.push('[chạy thử] ' + describeAction(a));
      runs.push({ ruleId: r.id, status: opts.dryRun ? 'dryRun' : 'ok', log: logs.join('; ') });
    } catch (e: any) {
      app.store.create('ruleRun', app.workspaceId, { ruleId: r.id, eventId: ev.eventId, status: 'error', depth, log: String(e?.message ?? e) });
      runs.push({ ruleId: r.id, status: 'error', log: String(e?.message ?? e) });
    }
  }
  return runs;
}

function describeAction(a: Rule['actions'][number]) {
  if (a.type === 'createTask') return `Tạo việc "${a.title}"`;
  if (a.type === 'notify') return `Thông báo: ${a.text}`;
  return `Đặt ${a.field} = ${String(a.value)}`;
}

function runAction(app: NoteApp, r: Rule, a: Rule['actions'][number], ev: AutoEvent, depth: number) {
  const s = app.store;
  if (a.type === 'createTask') {
    s.create('task', app.workspaceId, { title: a.title, status: 'todo', priority: 'normal', dependsOn: [], reminders: [], source: { kind: 'task', id: ev.entityId, itemId: (s.get(ev.entityId) as any)?.projectId ?? ev.entityId, label: 'Tự động: ' + r.name } });
    return describeAction(a);
  }
  if (a.type === 'notify') { app.notify(a.userId, 'system', a.text, ev.entityId, `rule:${r.id}:${ev.eventId}`); return describeAction(a); }
  const e: any = s.get(ev.entityId);
  if (e) {
    s.patch(ev.entityId, { [a.field]: a.value } as any);
    if (a.field === 'status' && e.kind === 'task') handleEvent(app, { type: 'statusChanged', entityId: ev.entityId, to: String(a.value), eventId: ev.eventId + '>' + r.id, depth: depth + 1 });
  }
  return describeAction(a);
}

export function createRule(app: NoteApp, rule: Omit<Rule, keyof import('./types').Base | 'kind'>) {
  if (!app.isAdmin) throw new Error('Chỉ quản trị viên tạo quy tắc tự động');
  return app.store.create('rule', app.workspaceId, rule as any);
}
