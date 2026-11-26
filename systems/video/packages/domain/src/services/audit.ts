import { q, type Db } from './db';

const SECRET_KEY = /(token|secret|password|passwd|authorization|api[_-]?key|cookie|credential|private[_-]?key)/i;

/** Che dữ liệu nhạy cảm trước khi ghi log, audit hoặc trả về trình duyệt. */
export function redact<T>(value: T, depth = 0): T {
  if (depth > 8 || value == null) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1)) as T;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) && k !== 'secret_ref' ? '***' : redact(v, depth + 1);
    }
    return out as T;
  }
  if (typeof value === 'string' && /^(sk-|gho_|ghp_|EAA|Bearer\s)/.test(value)) return '***' as T;
  return value;
}

export type AuditInput = {
  workspace_id: string | null;
  actor_id?: string | null;
  actor_type?: 'user' | 'worker' | 'system';
  action: string;
  entity_type: string;
  entity_id?: string | null;
  before?: unknown;
  after?: unknown;
  request_id?: string | null;
};

/** Ghi nhật ký audit (chỉ ghi thêm). Gọi trong cùng giao dịch với thay đổi. */
export async function audit(db: Db, a: AuditInput) {
  await q(
    db,
    `insert into audit_events (workspace_id, actor_id, actor_type, action, entity_type, entity_id, before, after, request_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      a.workspace_id,
      a.actor_id ?? null,
      a.actor_type ?? (a.actor_id ? 'user' : 'system'),
      a.action,
      a.entity_type,
      a.entity_id ?? null,
      a.before === undefined ? null : JSON.stringify(redact(a.before)),
      a.after === undefined ? null : JSON.stringify(redact(a.after)),
      a.request_id ?? null,
    ],
  );
}

/** Sự kiện nghiệp vụ qua outbox cùng giao dịch (task.created, run.step_failed, ...). */
export async function emit(db: Db, workspaceId: string | null, eventType: string, payload: unknown, correlationId?: string | null) {
  await q(db, `insert into outbox_events (workspace_id, event_type, payload, correlation_id) values ($1,$2,$3,$4)`, [
    workspaceId,
    eventType,
    JSON.stringify(redact(payload ?? {})),
    correlationId ?? null,
  ]);
}

export async function notify(
  db: Db,
  n: { workspace_id: string; user_id?: string | null; kind: string; severity?: 'info' | 'warning' | 'error' | 'critical'; title: string; body?: string; link?: string; entity_type?: string; entity_id?: string },
) {
  await q(
    db,
    `insert into notifications (workspace_id, user_id, kind, severity, title, body, link, entity_type, entity_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [n.workspace_id, n.user_id ?? null, n.kind, n.severity ?? 'info', n.title, n.body ?? null, n.link ?? null, n.entity_type ?? null, n.entity_id ?? null],
  );
}

export async function openIncident(
  db: Db,
  i: { workspace_id: string; title: string; severity?: 'info' | 'warning' | 'error' | 'critical'; source: string; owner_id?: string | null; entity_type?: string; entity_id?: string; detail?: unknown },
) {
  await q(
    db,
    `insert into incidents (workspace_id, title, severity, source, owner_id, entity_type, entity_id, detail)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [i.workspace_id, i.title, i.severity ?? 'warning', i.source, i.owner_id ?? null, i.entity_type ?? null, i.entity_id ?? null, JSON.stringify(redact(i.detail ?? {}))],
  );
}
