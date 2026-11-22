import type { Queryable } from "@taki/db";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../context";

/** Ghi audit (append-only) trong cùng transaction nghiệp vụ. */
export function audit(q: Queryable, ctx: Ctx, a: { action: string; object_type: string; object_id: string; summary: string; before_hash?: string | null; after_hash?: string | null; correlation_id?: string }) {
  return writeAudit(q, {
    tenant_id: ctx.tenant.id,
    actor: ctx.user.id,
    actor_name: ctx.user.name,
    action: a.action,
    object_type: a.object_type,
    object_id: a.object_id,
    summary: a.summary,
    before_hash: a.before_hash ?? null,
    after_hash: a.after_hash ?? null,
    correlation_id: a.correlation_id ?? ctx.correlationId,
    request_id: ctx.requestId,
    at: ctx.nowIso()
  });
}

/** Ghi sự kiện domain vào transactional outbox. */
export function outbox(q: Queryable, ctx: Ctx, topic: string, aggregateId: string, payload: unknown, correlationId?: string) {
  return writeOutbox(q, { tenant_id: ctx.tenant.id, topic, aggregate_id: aggregateId, payload, correlation_id: correlationId ?? ctx.correlationId, at: ctx.nowIso() });
}
