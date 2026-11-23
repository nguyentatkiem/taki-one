/**
 * Phát sự kiện outbox tới consumer nội bộ. Consumer ghi inbox_receipts (event_id, consumer) trước khi xử lý:
 * cùng event đến hai lần (restart, gửi lặp) chỉ xử lý một lần (T109). Module đăng ký consumer bằng registerConsumer.
 */
import type { Queryable } from "@taki/db";
import type { RuntimeDeps } from "./common";

export interface OutboxEvent { id: string; tenant_id: string; legal_entity_id: string | null; aggregate_type: string; aggregate_id: string; aggregate_version: number; type: string; payload: Record<string, any>; correlation_id: string; occurred_at: string }

export interface Consumer {
  name: string;
  types: string[];
  handle: (q: Queryable, e: OutboxEvent, now: string) => Promise<void>;
}

const CONSUMERS: Consumer[] = [];

export function registerConsumer(c: Consumer): void {
  if (!CONSUMERS.some((x) => x.name === c.name)) CONSUMERS.push(c);
}

export async function dispatchOutbox(deps: RuntimeDeps, limit = 50): Promise<number> {
  const events = (await deps.db.system.query<OutboxEvent>("SELECT id, tenant_id, legal_entity_id, aggregate_type, aggregate_id, aggregate_version, type, payload, correlation_id, occurred_at FROM outbox_events WHERE published_at IS NULL ORDER BY occurred_at, id LIMIT $1", [limit])).rows;
  for (const e of events) {
    const now = deps.clock.nowIso();
    for (const c of CONSUMERS.filter((x) => x.types.includes(e.type) || x.types.includes("*"))) {
      const fresh = await deps.db.system.query("INSERT INTO inbox_receipts (event_id, consumer, processed_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id", [e.id, c.name, now]);
      if (!fresh.rows.length) continue;
      await deps.db.tenantTx(e.tenant_id, (q) => c.handle(q, e, now));
    }
    await deps.db.system.query("UPDATE outbox_events SET published_at = $2 WHERE id = $1", [e.id, now]);
  }
  return events.length;
}
