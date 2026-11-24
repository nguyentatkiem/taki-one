/**
 * INBOX SỰ KIỆN NGUỒN (App 05/CRM → App 10). Đặc tả mục 13; AC21, AC22, AC23, AC28.
 *
 * Envelope (api_contract SourceEvent): event_id, tenant_id, aggregate_id, aggregate_version, occurred_at, schema_version, correlation_id, event_type, payload.
 * - POST /api/v1/source-events: producer ký HMAC trên raw body (header X-Source-Signature "t=<ts>,v1=<hex>", X-Source-Producer, X-Source-Account).
 *   Tenant lấy từ producer mapping (provider_accounts), envelope.tenant_id phải khớp; không tin tenant client gửi.
 * - Inbox unique (tenant, event_id): replay cùng event → trả kết quả cũ, không tạo Earn/outbox trùng (AC21). Cùng event_id khác nội dung → 409.
 * - Sự kiện có thứ tự theo aggregate (đơn): version phải = last_version + 1. Đến sớm → waiting_predecessor (AC22); predecessor tới
 *   thì xử lý tiếp chuỗi chờ. Version cũ hơn → duplicate/ignored (không khôi phục trạng thái cũ).
 * - Xử lý nền qua job "integration:source_event"; handler đăng ký theo event_type (OrderConfirmed: G3, Receipt/Refund/Allocation: G4, PayoutStatusChanged: G5).
 */
import type { Db, Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId, type Clock } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { verifyWebhook } from "@taki/domain/server";
import { enqueueJob, registerJobHandler, writeOutbox, type RuntimeDeps } from "@taki/runtime";
import { z } from "zod";

export const SOURCE_EVENT_TYPES = ["OrderConfirmed", "LineAllocationChanged", "ReceiptReconciled", "RefundConfirmed", "PayoutStatusChanged", "LeadAccepted", "LeadRejected", "CustomerMerged"] as const;
/** Loại sự kiện xử lý theo thứ tự version của aggregate đơn hàng. */
export const ORDERED_TYPES = new Set(["OrderConfirmed", "LineAllocationChanged", "ReceiptReconciled", "RefundConfirmed"]);

export const zSourceEvent = z.strictObject({
  event_id: z.string().min(1).max(120),
  tenant_id: z.string().min(1).max(64),
  aggregate_id: z.string().min(1).max(120),
  aggregate_version: z.number().int().min(0),
  occurred_at: z.string().datetime({ offset: true }),
  schema_version: z.string().min(1).max(20),
  correlation_id: z.string().min(1).max(120),
  event_type: z.enum(SOURCE_EVENT_TYPES),
  payload: z.record(z.string(), z.unknown())
});
export type SourceEnvelope = z.infer<typeof zSourceEvent>;

export interface InboxEvent {
  id: string;
  tenant_id: string;
  event_id: string;
  producer: string;
  event_type: string;
  aggregate_id: string;
  aggregate_version: number;
  occurred_at: string;
  received_at: string;
  payload: Record<string, any>;
}

export interface HandlerResult {
  status: "processed" | "pending_data" | "exception" | "rejected";
  result: Record<string, unknown>;
}

/** Handler nhận q của tenantTx; KHÔNG gọi API khác. Phải idempotent theo event_id (dùng làm source_key của bút toán). */
export type SourceHandler = (q: Queryable, ev: InboxEvent, deps: { tenantId: string; at: string; actorId: string }) => Promise<HandlerResult>;
const HANDLERS = new Map<string, SourceHandler>();
export function registerSourceHandler(type: string, fn: SourceHandler) {
  HANDLERS.set(type, fn);
}

/** Nhận envelope đã xác thực nguồn: ghi inbox rồi xếp job. Trả trạng thái tiếp nhận (không phải kết quả xử lý). */
export async function acceptSourceEvent(db: Db, clock: Clock, tenantId: string, producer: string, env: SourceEnvelope): Promise<{ inbox_id: string; status: string; duplicate: boolean }> {
  if (env.tenant_id !== tenantId) throw new DomainError("SCOPE_DENIED", "tenant_id của sự kiện không khớp producer mapping");
  const now = clock.nowIso();
  const hash = hashPayload({ t: env.event_type, a: env.aggregate_id, v: env.aggregate_version, p: env.payload });
  return db.tenantTx(tenantId, async (q) => {
    const prev = (await q.query<{ id: string; status: string; request_hash: string }>("SELECT id, status, request_hash FROM source_event_inbox WHERE event_id = $1", [env.event_id])).rows[0];
    if (prev) {
      if (prev.request_hash !== hash) throw new DomainError("IDEMPOTENCY_CONFLICT", "event_id đã dùng cho nội dung khác");
      return { inbox_id: prev.id, status: prev.status, duplicate: true };
    }
    const id = newId("sei");
    await q.query(
      "INSERT INTO source_event_inbox (id, tenant_id, event_id, producer, event_type, aggregate_id, aggregate_version, schema_version, correlation_id, occurred_at, received_at, payload, request_hash, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'received')",
      [id, tenantId, env.event_id, producer, env.event_type, env.aggregate_id, env.aggregate_version, env.schema_version, env.correlation_id, env.occurred_at, now, JSON.stringify(env.payload), hash]
    );
    await enqueueJob(q, { tenant_id: tenantId, queue: "integration", kind: "source_event", payload: { inbox_id: id }, dedupe_key: `source_event:${id}`, correlation_id: env.correlation_id, run_after: now });
    return { inbox_id: id, status: "received", duplicate: false };
  });
}

async function processOne(q: Queryable, row: InboxEvent & { status: string }, at: string): Promise<{ status: string; chain: boolean }> {
  const fn = HANDLERS.get(row.event_type);
  if (ORDERED_TYPES.has(row.event_type)) {
    const agg = (await q.query<{ last_version: number }>("SELECT last_version FROM source_aggregates WHERE aggregate_id = $1", [row.aggregate_id])).rows[0];
    const last = agg ? Number(agg.last_version) : 0;
    const v = Number(row.aggregate_version);
    if (v <= last) {
      await q.query("UPDATE source_event_inbox SET status = 'duplicate', result = $2, processed_at = $3, attempts = attempts + 1 WHERE id = $1", [row.id, JSON.stringify({ note: `Phiên bản ${v} cũ hơn hoặc bằng phiên bản đã xử lý ${last}; bỏ qua, không khôi phục trạng thái cũ` }), at]);
      return { status: "duplicate", chain: false };
    }
    if (v > last + 1) {
      await q.query("UPDATE source_event_inbox SET status = 'waiting_predecessor', result = $2, attempts = attempts + 1 WHERE id = $1", [row.id, JSON.stringify({ note: `Chờ sự kiện phiên bản ${last + 1} của ${row.aggregate_id} (đang có ${last})`, waiting_for: last + 1 })]);
      return { status: "waiting_predecessor", chain: false };
    }
  }
  if (!fn) {
    await q.query("UPDATE source_event_inbox SET status = 'rejected', error = $2, processed_at = $3 WHERE id = $1", [row.id, "Chưa có bộ xử lý cho loại sự kiện này (adapter chưa ánh xạ)", at]);
    return { status: "rejected", chain: false };
  }
  const r = await fn(q, row, { tenantId: row.tenant_id, at, actorId: `system:${row.producer}` });
  await q.query("UPDATE source_event_inbox SET status = $2, result = $3, processed_at = $4, attempts = attempts + 1 WHERE id = $1", [row.id, r.status, JSON.stringify(r.result), at]);
  if (ORDERED_TYPES.has(row.event_type) && r.status !== "rejected") {
    await q.query("INSERT INTO source_aggregates (tenant_id, aggregate_id, last_version, updated_at) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, aggregate_id) DO UPDATE SET last_version = GREATEST(source_aggregates.last_version, EXCLUDED.last_version), updated_at = EXCLUDED.updated_at", [row.tenant_id, row.aggregate_id, row.aggregate_version, at]);
  }
  // CommissionPosted cùng transaction với bút toán (đặc tả mục 13: outbox ghi cùng transaction nghiệp vụ); replay không phát trùng
  const posted = (await q.query<{ id: string; code: string; type: string; amount_minor: string; partner_id: string; order_line_id: string | null; period_code: string; period_of_origin: string | null; target_after_minor: string | null }>(
    "SELECT id, code, type, amount_minor::text amount_minor, partner_id, order_line_id, period_code, period_of_origin, target_after_minor::text target_after_minor FROM commission_entries WHERE starts_with(source_key, 'earn:' || $1 || ':') OR starts_with(source_key, 'reverse:' || $1 || ':') OR starts_with(source_key, 'recover:' || $1 || ':') ORDER BY code",
    [row.event_id]
  )).rows;
  const already = (await q.query("SELECT 1 FROM outbox_events WHERE type = 'CommissionPosted' AND aggregate_type = 'source_event' AND aggregate_id = $1 LIMIT 1", [row.event_id])).rows[0];
  if (posted.length && !already) await writeOutbox(q, { tenant_id: row.tenant_id, aggregate_type: "source_event", aggregate_id: row.event_id, type: "CommissionPosted", payload: { source_event_id: row.event_id, entries: posted }, correlation_id: `corr_${row.event_id}`, at });
  await writeOutbox(q, { tenant_id: row.tenant_id, aggregate_type: "source_event", aggregate_id: row.event_id, type: "SourceEventProcessed", payload: { event_id: row.event_id, event_type: row.event_type, status: r.status }, correlation_id: `corr_${row.event_id}`, at });
  return { status: r.status, chain: ORDERED_TYPES.has(row.event_type) };
}

/** Xử lý một inbox + mọi sự kiện đang chờ của cùng aggregate có version kế tiếp. Dùng bởi job và bởi nút "xử lý lại" có quyền. */
export async function processInbox(db: Db, clock: Clock, tenantId: string, inboxId: string): Promise<{ status: string; chained: string[] }> {
  return db.tenantTx(tenantId, async (q) => {
    const at = clock.nowIso();
    const row = (await q.query<InboxEvent & { status: string }>("SELECT id, tenant_id, event_id, producer, event_type, aggregate_id, aggregate_version, occurred_at, received_at, payload, status FROM source_event_inbox WHERE id = $1", [inboxId])).rows[0];
    if (!row || !["received", "waiting_predecessor"].includes(row.status)) return { status: row?.status ?? "missing", chained: [] };
    const first = await processOne(q, { ...row, occurred_at: new Date(row.occurred_at).toISOString() }, at);
    const chained: string[] = [];
    if (first.chain && first.status !== "waiting_predecessor") {
      for (let i = 0; i < 50; i++) {
        const agg = (await q.query<{ last_version: number }>("SELECT last_version FROM source_aggregates WHERE aggregate_id = $1", [row.aggregate_id])).rows[0];
        const next = (await q.query<InboxEvent & { status: string }>("SELECT id, tenant_id, event_id, producer, event_type, aggregate_id, aggregate_version, occurred_at, received_at, payload, status FROM source_event_inbox WHERE aggregate_id = $1 AND status = 'waiting_predecessor' AND aggregate_version = $2 ORDER BY received_at LIMIT 1", [row.aggregate_id, Number(agg?.last_version ?? 0) + 1])).rows[0];
        if (!next) break;
        const r = await processOne(q, { ...next, occurred_at: new Date(next.occurred_at).toISOString() }, at);
        chained.push(`${next.event_id}:${r.status}`);
        if (r.status === "waiting_predecessor") break;
      }
    }
    return { status: first.status, chained };
  });
}

registerJobHandler("integration", "source_event", async (deps: RuntimeDeps, job) => {
  const r = await processInbox(deps.db, deps.clock, job.tenant_id, String(job.payload.inbox_id));
  return { state: "done", result: r };
});

/** Xác thực chữ ký producer trên raw body (HMAC "t=<ts>,v1=<hex>", ±5 phút chống replay). */
export function verifyProducer(secret: string | undefined, raw: string, header: string | undefined, nowSec: number) {
  if (!secret) return { ok: false, reason: "unknown_producer" };
  return verifyWebhook(secret, raw, header, nowSec);
}
