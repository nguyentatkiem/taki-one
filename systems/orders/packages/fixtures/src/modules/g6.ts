/**
 * Dữ liệu bổ sung của nhóm G6. Không sửa số liệu DEMO-A.
 * - crm_payment_snapshots: snapshot thanh toán gửi CRM của các đơn đã xác nhận, tính bằng CÙNG công thức với consumer
 *   (apps/api/src/routes/modules/g6-crm.ts): sổ đơn tại ngày chốt + aggregate_version = phiên bản đơn + số bút toán đã ghi
 *   + số điều chỉnh đã duyệt + số hoàn thành công. Tính ở finalize (sau khi mọi nhóm đã thêm dữ liệu).
 */
import { orderLedger, type AllocationEntry } from "@taki/domain";
import type { FixtureModule } from "./index";
import { DEMO_ANCHOR, DEMO_TODAY, type Row } from "../util";

const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function crmSnapshots(tables: Record<string, Row[]>): Row[] {
  const orders = (tables.orders ?? []).filter((o) => ["confirmed", "closed"].includes(String(o.status)));
  const adj = tables.order_adjustments ?? [];
  const alloc = tables.allocations ?? [];
  const refunds = tables.refund_requests ?? [];
  return orders.map((o) => {
    const id = String(o.id);
    const entries: AllocationEntry[] = alloc.filter((a) => a.order_id === id).map((a) => ({ receipt_id: String(a.receipt_id), order_id: id, amount: String(a.amount), entry_type: a.entry_type as AllocationEntry["entry_type"], status: a.status as AllocationEntry["status"], effective_date: str(a.effective_date)?.slice(0, 10) ?? null }));
    const L = orderLedger({ original_total: str(o.original_total) ?? "0", adjustments: adj.filter((a) => a.order_id === id).map((a) => ({ delta: String(a.delta), status: String(a.status), effective_date: str(a.effective_date)?.slice(0, 10) ?? null })), entries, as_of: DEMO_TODAY });
    const version = Number(o.version ?? 1) + entries.filter((e) => e.status === "posted").length + adj.filter((a) => a.order_id === id && ["approved", "effective"].includes(String(a.status))).length + refunds.filter((r) => r.order_id === id && r.status === "succeeded").length;
    return {
      order_id: id,
      tenant_id: o.tenant_id,
      legal_entity_id: o.legal_entity_id,
      aggregate_version: version,
      snapshot: { order_code: o.code, currency: o.currency ?? "VND", obligation: L.obligation, net_allocated: L.net_allocated, receivable: L.receivable, payment_status: L.payment_status },
      as_of: DEMO_TODAY,
      source_event_id: null,
      source_event_type: "seed",
      push_status: "not_connected",
      pushed_at: null,
      updated_at: DEMO_ANCHOR
    };
  });
}

export const module: FixtureModule = {
  name: "g6",
  extraOrder: ["crm_payment_snapshots"],
  tables: () => ({ crm_payment_snapshots: [] }),
  finalize: (tables) => {
    tables.crm_payment_snapshots = crmSnapshots(tables);
  }
};
