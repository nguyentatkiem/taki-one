/**
 * Transactional outbox (đặc tả mục 15): sự kiện được ghi cùng commit với thay đổi nghiệp vụ; bộ phát gửi tới consumer nội bộ.
 * - Inbox dedup: consumer ghi inbox_receipts (event_id, consumer) TRONG cùng transaction xử lý → cùng event đến hai lần chỉ một tác dụng.
 * - Lỗi consumer: retry có backoff, giới hạn số lần, quá hạn → dead-letter (dashboard vận hành hiển thị lỗi và owner).
 * - Envelope: event_id, tenant_id, entity_id (aggregate_id), aggregate_version, occurred_at, schema_version, correlation_id, payload tối thiểu.
 * Module đăng ký consumer bằng registerConsumer.
 */
import type { Queryable } from "@taki/db";
import { newId } from "@taki/domain";
import type { RuntimeDeps } from "./common";

export interface OutboxEvent { id: string; tenant_id: string; legal_entity_id: string | null; aggregate_type: string; aggregate_id: string; aggregate_version: number; type: string; schema_version: number; payload: Record<string, any>; correlation_id: string; occurred_at: string; attempts: number }

export interface Consumer {
  name: string;
  types: string[];
  handle: (q: Queryable, e: OutboxEvent, now: string) => Promise<void>;
}

const CONSUMERS: Consumer[] = [];
export const OUTBOX_MAX_ATTEMPTS = 6;

export function registerConsumer(c: Consumer): void {
  if (!CONSUMERS.some((x) => x.name === c.name)) CONSUMERS.push(c);
}

export function registeredConsumers(): { name: string; types: string[] }[] {
  return CONSUMERS.map((c) => ({ name: c.name, types: c.types }));
}

export async function dispatchOutbox(deps: RuntimeDeps, limit = 50): Promise<number> {
  const now0 = deps.clock.nowIso();
  const events = (await deps.db.system.query<OutboxEvent>("SELECT id, tenant_id, legal_entity_id, aggregate_type, aggregate_id, aggregate_version, type, schema_version, payload, correlation_id, occurred_at, attempts FROM outbox_events WHERE published_at IS NULL AND dead_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= $2) ORDER BY occurred_at, id LIMIT $1", [limit, now0])).rows;
  for (const e of events) {
    const now = deps.clock.nowIso();
    let failed: string | null = null;
    for (const c of CONSUMERS.filter((x) => x.types.includes(e.type) || x.types.includes("*"))) {
      try {
        await deps.db.tenantTx(e.tenant_id, async (q) => {
          const fresh = await q.query("INSERT INTO inbox_receipts (event_id, consumer, processed_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id", [e.id, c.name, now]);
          if (!fresh.rows.length) return;
          await c.handle(q, e, now);
        });
      } catch (err) {
        failed = `${c.name}: ${String((err as Error)?.message ?? err).slice(0, 300)}`;
        deps.log?.("Consumer outbox lỗi", { event: e.id, consumer: c.name, error: failed });
      }
    }
    if (!failed) {
      await deps.db.system.query("UPDATE outbox_events SET published_at = $2, last_error = NULL WHERE id = $1", [e.id, now]);
      continue;
    }
    const attempts = e.attempts + 1;
    if (attempts >= OUTBOX_MAX_ATTEMPTS) {
      await deps.db.system.query("UPDATE outbox_events SET attempts = $2, last_error = $3, dead_at = $4 WHERE id = $1", [e.id, attempts, failed, now]);
      await deps.db.system.query("INSERT INTO dead_letters (id, tenant_id, source, error_class, redacted_payload, created_at) VALUES ($1,$2,$3,'outbox',$4,$5)", [newId("dl"), e.tenant_id, `outbox:${e.type}`, JSON.stringify({ event_id: e.id, aggregate: `${e.aggregate_type}:${e.aggregate_id}`, error: failed }), now]);
    } else {
      const backoffS = Math.min(3600, 2 ** attempts * 15);
      await deps.db.system.query("UPDATE outbox_events SET attempts = $2, last_error = $3, next_attempt_at = $4 WHERE id = $1", [e.id, attempts, failed, new Date(deps.clock.now().getTime() + backoffS * 1000).toISOString()]);
    }
  }
  return events.length;
}

/** Phát lại thủ công một sự kiện dead-letter (kiểm tra quyền ở route; consumer vẫn idempotent theo inbox). */
export async function replayOutboxEvent(deps: RuntimeDeps, eventId: string): Promise<boolean> {
  const r = await deps.db.system.query("UPDATE outbox_events SET dead_at = NULL, next_attempt_at = NULL, attempts = 0 WHERE id = $1 AND published_at IS NULL RETURNING id", [eventId]);
  return r.rows.length > 0;
}
