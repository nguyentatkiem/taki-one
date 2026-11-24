/**
 * G4 · Phát sự kiện CommissionPosted (đặc tả mục 13: App 10 phát CommissionPosted) cho bút toán đổi tiền sinh ra từ một sự kiện nguồn.
 *
 * Lõi engine (lib/engine.ts) ghi bút toán và outbox "SourceEventProcessed" trong CÙNG transaction xử lý inbox nhưng chưa phát
 * CommissionPosted. Consumer này nghe SourceEventProcessed và ghi outbox CommissionPosted trong transaction của consumer:
 *  - inbox_receipts (event_id + consumer) chống xử lý lặp; thêm kiểm tra đã có CommissionPosted cho event_id → replay không phát trùng (AC21);
 *  - chỉ phát khi sự kiện tạo bút toán Earn/Reverse/Recover (khoá nghiệp vụ earn:/reverse:/recover:<event_id>:...).
 * Đề xuất ghép (docs/notes/g4.md): ghi CommissionPosted ngay trong recomputeLine/engine để cùng transaction với bút toán.
 */
import type { Queryable } from "@taki/db";
import { registerConsumer, writeOutbox, type OutboxEvent } from "@taki/runtime";

export async function emitCommissionPostedFor(q: Queryable, tenantId: string, sourceEventId: string, correlationId: string, causationId: string | null, at: string): Promise<boolean> {
  const done = (await q.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND type = 'CommissionPosted' AND aggregate_type = 'source_event' AND aggregate_id = $2 LIMIT 1", [tenantId, sourceEventId])).rows[0];
  if (done) return false;
  const rows = (
    await q.query<{ id: string; code: string; type: string; amount_minor: string; partner_id: string; order_line_id: string | null; period_code: string; period_of_origin: string | null; target_after_minor: string | null }>(
      "SELECT id, code, type, amount_minor::text amount_minor, partner_id, order_line_id, period_code, period_of_origin, target_after_minor::text target_after_minor FROM commission_entries WHERE starts_with(source_key, 'earn:' || $1 || ':') OR starts_with(source_key, 'reverse:' || $1 || ':') OR starts_with(source_key, 'recover:' || $1 || ':') ORDER BY code",
      [sourceEventId]
    )
  ).rows;
  if (!rows.length) return false;
  await writeOutbox(q, {
    tenant_id: tenantId,
    aggregate_type: "source_event",
    aggregate_id: sourceEventId,
    type: "CommissionPosted",
    payload: { source_event_id: sourceEventId, entries: rows.map((r) => ({ id: r.id, code: r.code, type: r.type, amount_minor: r.amount_minor, partner_id: r.partner_id, order_line_id: r.order_line_id, period_code: r.period_code, period_of_origin: r.period_of_origin, target_after_minor: r.target_after_minor })) },
    correlation_id: correlationId,
    causation_id: causationId,
    at
  });
  return true;
}

registerConsumer({
  name: "g4.commission_posted",
  types: ["SourceEventProcessed"],
  async handle(q: Queryable, e: OutboxEvent, now: string) {
    const evId = String(e.payload?.event_id ?? "");
    const status = String(e.payload?.status ?? "");
    if (!evId || !["processed", "exception"].includes(status)) return;
    await emitCommissionPostedFor(q, e.tenant_id, evId, e.correlation_id, e.id, now);
  }
});
