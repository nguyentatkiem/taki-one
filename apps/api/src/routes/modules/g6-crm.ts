/**
 * G6 · Snapshot thanh toán gửi CRM (đặc tả mục 15, master prompt mục 5): CRM nhận SNAPSHOT có version, không nhận delta.
 * Consumer outbox (idempotent theo inbox_receipts) tính lại trạng thái tiền của đơn từ sổ và chỉ ghi khi aggregate_version MỚI HƠN.
 * aggregate_version = phiên bản đơn + số bút toán đã ghi + số điều chỉnh đã duyệt + số hoàn thành công (chỉ tăng, tất định):
 * phát lại cùng sự kiện hay sự kiện cũ đến muộn không làm đổi snapshot, không cộng lặp.
 */
import type { FastifyInstance } from "fastify";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { localParts } from "@taki/domain";
import { registerConsumer, type OutboxEvent } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { requireOrder } from "../../lib/access";
import { loadOrderMoney } from "../../lib/ledger";

export const CRM_EVENT_TYPES = ["OrderConfirmed", "OrderAdjusted", "PaymentBalanceChanged", "RefundConfirmed"];

/** Số thứ tự sổ của đơn (đơn điệu tăng). */
export async function ledgerVersion(q: Queryable, orderId: string): Promise<number | null> {
  const r = (await q.query<{ v: number | null }>(
    `SELECT o.version
       + (SELECT count(*) FROM allocations a WHERE a.order_id = o.id AND a.status = 'posted')
       + (SELECT count(*) FROM order_adjustments x WHERE x.order_id = o.id AND x.status IN ('approved','effective'))
       + (SELECT count(*) FROM refund_requests rr WHERE rr.order_id = o.id AND rr.status = 'succeeded') AS v
     FROM orders o WHERE o.id = $1 AND o.status IN ('confirmed','closed')`,
    [orderId]
  )).rows[0];
  return r?.v === null || r?.v === undefined ? null : Number(r.v);
}

async function ordersOfEvent(q: Queryable, e: OutboxEvent): Promise<string[]> {
  const p = e.payload ?? {};
  const ids = new Set<string>();
  if (typeof p.order_id === "string") ids.add(p.order_id);
  if (Array.isArray(p.order_ids)) for (const x of p.order_ids) if (typeof x === "string") ids.add(x);
  if (e.aggregate_type === "order") ids.add(e.aggregate_id);
  if (!ids.size && (e.aggregate_type === "refund_request" || typeof p.refund_id === "string")) {
    const r = (await q.query<{ order_id: string | null }>("SELECT order_id FROM refund_requests WHERE id = $1", [p.refund_id ?? e.aggregate_id])).rows[0];
    if (r?.order_id) ids.add(r.order_id);
  }
  if (!ids.size && (e.aggregate_type === "receipt" || typeof p.receipt_id === "string")) {
    for (const r of (await q.query<{ order_id: string }>("SELECT DISTINCT order_id FROM allocations WHERE receipt_id = $1", [p.receipt_id ?? e.aggregate_id])).rows) ids.add(r.order_id);
  }
  return [...ids];
}

/** Tính và ghi snapshot của một đơn (chỉ khi version mới hơn). Trả true nếu đã ghi. */
export async function upsertCrmSnapshot(q: Queryable, tenantId: string, orderId: string, now: string, source: { id: string; type: string } | null): Promise<boolean> {
  const v = await ledgerVersion(q, orderId);
  if (v === null) return false;
  const t = (await q.query<{ timezone: string; settings: Record<string, unknown> }>("SELECT timezone, settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
  const tz = String(t?.settings?.business_timezone ?? t?.timezone ?? "Asia/Ho_Chi_Minh");
  const asOf = localParts(new Date(now), tz).date;
  const o = (await q.query<{ code: string; legal_entity_id: string; currency: string }>("SELECT code, legal_entity_id, currency FROM orders WHERE id = $1", [orderId])).rows[0];
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId)!;
  const snapshot = { order_code: o.code, currency: o.currency, obligation: m.ledger.obligation, net_allocated: m.ledger.net_allocated, receivable: m.ledger.receivable, payment_status: m.ledger.payment_status };
  const r = await q.query(
    `INSERT INTO crm_payment_snapshots (order_id, tenant_id, legal_entity_id, aggregate_version, snapshot, as_of, source_event_id, source_event_type, push_status, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'not_connected',$9)
     ON CONFLICT (order_id) DO UPDATE SET aggregate_version = EXCLUDED.aggregate_version, snapshot = EXCLUDED.snapshot, as_of = EXCLUDED.as_of, source_event_id = EXCLUDED.source_event_id, source_event_type = EXCLUDED.source_event_type, updated_at = EXCLUDED.updated_at
     WHERE crm_payment_snapshots.aggregate_version < EXCLUDED.aggregate_version
     RETURNING order_id`,
    [orderId, tenantId, o.legal_entity_id, v, JSON.stringify(snapshot), asOf, source?.id ?? null, source?.type ?? null, now]
  );
  return r.rows.length > 0;
}

registerConsumer({
  name: "g6.crm_payment_snapshot",
  types: CRM_EVENT_TYPES,
  async handle(q, e, now) {
    for (const id of await ordersOfEvent(q, e)) await upsertCrmSnapshot(q, e.tenant_id, id, now, { id: e.id, type: e.type });
  }
});

export async function registerCrmRoutes(app: FastifyInstance) {
  /** Snapshot thanh toán gửi CRM của một đơn (quyền đọc đơn). Kết nối CRM chưa có → trạng thái gửi "Chưa kết nối". */
  app.get("/api/v1/crm-snapshots/:orderId", async (req, reply) => {
    const ctx = req.ctx;
    const { orderId } = req.params as { orderId: string };
    const o = await requireOrder(ctx, orderId, "read");
    const s = (await ctx.q<any>("SELECT order_id, aggregate_version, snapshot, as_of::text AS as_of, source_event_id, source_event_type, push_status, pushed_at, updated_at FROM crm_payment_snapshots WHERE order_id = $1", [o.id]))[0];
    const crm = (await ctx.q<{ status: string; last_sync_at: Date | null }>("SELECT status, last_sync_at FROM integrations WHERE kind = 'crm'"))[0];
    const current = await ctx.tx(async (q) => ({ version: await ledgerVersion(q, o.id) }));
    if (!s && current.version === null) throw new DomainError("NOT_FOUND", "Đơn chưa xác nhận nên chưa có snapshot thanh toán");
    return sendOk(
      reply,
      {
        order_id: o.id,
        order_code: o.code,
        snapshot: s ? s.snapshot : null,
        aggregate_version: s?.aggregate_version ?? null,
        ledger_version_now: current.version,
        up_to_date: Boolean(s && current.version !== null && s.aggregate_version >= current.version),
        as_of: s ? String(s.as_of).slice(0, 10) : null,
        source_event: s?.source_event_id ? { id: s.source_event_id, type: s.source_event_type } : null,
        push_status: s?.push_status ?? "not_connected",
        push_label: crm?.status === "connected" ? "Đã kết nối CRM" : "Chưa gửi: CRM chưa kết nối (snapshot giữ ở app)",
        crm_last_sync_at: iso(crm?.last_sync_at),
        updated_at: iso(s?.updated_at),
        rule: "CRM nhận snapshot có version; chỉ ghi khi version mới hơn, không cộng delta lặp."
      },
      ctx.meta({ as_of: iso(s?.updated_at) ?? ctx.nowIso(), version: s?.aggregate_version ?? null, missing_reasons: s ? {} : { snapshot: "Chưa có sự kiện tiền nào sau khi đơn xác nhận" } })
    );
  });
}
