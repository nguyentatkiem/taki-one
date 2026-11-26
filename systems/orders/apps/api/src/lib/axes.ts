/**
 * Bốn trục trạng thái độc lập của đơn (đặc tả mục 3, 19) + cổng bàn giao có phiên bản.
 *   thương mại  = orders.status
 *   pháp lý     = trạng thái phiên bản hợp đồng hiện hành (đã ký đủ ≠ đang hiệu lực: effective_status riêng)
 *   tài chính   = tính từ nghĩa vụ và phân bổ đã xác nhận (không sửa tay nhãn)
 *   thực hiện   = yêu cầu bàn giao mới nhất; chưa có yêu cầu → ready nếu đủ cổng, ngược lại not_eligible
 * Cổng bàn giao (fulfillment_gate của đơn): hợp đồng ký đủ + đang hiệu lực khi bắt buộc, thu ròng đạt ngưỡng, không bị giữ do
 * tranh chấp, thông tin người nhận đầy đủ. Dùng chung cho chi tiết đơn (G1), bàn giao (G5), tổng quan (G6).
 */
import type { Queryable } from "@taki/db";
import { D, dstr } from "@taki/domain";
import { dateStr } from "../http";
import { loadOrderMoney, type OrderMoney } from "./ledger";

export interface Gate { key: "contract_signed" | "paid_threshold" | "no_dispute_hold" | "recipient_complete"; label: string; ok: boolean; detail: string }

export interface OrderAxes {
  order_id: string;
  status: string;
  contract_status: string;
  effective_status: string | null;
  contract: { id: string; code: string; version: number | null; version_id: string | null; effective_from: string | null } | null;
  payment_status: string;
  fulfillment_status: string;
  fulfillment: { id: string; code: string; status: string; order_version: number; external_id: string | null } | null;
  gates: Gate[];
  eligible: boolean;
  money: OrderMoney;
}

export async function loadOrderAxes(q: Queryable, orderIds: string[], asOf: string): Promise<Map<string, OrderAxes>> {
  const out = new Map<string, OrderAxes>();
  if (!orderIds.length) return out;
  const orders = (await q.query<{ id: string; status: string; version: number; contract_required: boolean; fulfillment_gate: { require_contract_signed?: boolean; min_paid_amount?: string | null }; buyer_snapshot: Record<string, any> }>("SELECT id, status, version, contract_required, fulfillment_gate, buyer_snapshot FROM orders WHERE id = ANY($1)", [orderIds])).rows;
  const money = await loadOrderMoney(q, orderIds, asOf);
  const ctr = (await q.query<{ order_id: string; id: string; code: string; legal_status: string; effective_status: string; effective_from: string | null; current_version_id: string | null; version: number | null; vstatus: string | null }>(
    `SELECT co.order_id, c.id, c.code, c.legal_status, c.effective_status, c.effective_from::text, c.current_version_id, v.version, v.status AS vstatus
     FROM contract_orders co JOIN contracts c ON c.id = co.contract_id LEFT JOIN contract_versions v ON v.id = c.current_version_id
     WHERE co.order_id = ANY($1) AND c.kind = 'contract' ORDER BY c.created_at`, [orderIds]
  )).rows;
  const disputes = (await q.query<{ order_id: string; n: number }>("SELECT order_id, count(*)::int AS n FROM disputes WHERE order_id = ANY($1) AND status IN ('open','reviewing') AND pause_fulfillment GROUP BY order_id", [orderIds])).rows;
  const ful = (await q.query<{ id: string; code: string; order_id: string; status: string; order_version: number; external_id: string | null }>("SELECT DISTINCT ON (order_id) id, code, order_id, status, order_version, external_id FROM fulfillment_requests WHERE order_id = ANY($1) AND status <> 'cancelled' ORDER BY order_id, created_at DESC", [orderIds])).rows;
  for (const o of orders) {
    const m = money.get(o.id)!;
    const c = ctr.filter((x) => x.order_id === o.id).pop() ?? null;
    const contractStatus = !o.contract_required ? "not_required" : c ? (c.vstatus ?? c.legal_status) : "none";
    const gate = o.fulfillment_gate ?? {};
    const gates: Gate[] = [];
    if (gate.require_contract_signed !== false && o.contract_required) {
      const ok = contractStatus === "signed" && c?.effective_status === "effective";
      gates.push({ key: "contract_signed", label: "Hợp đồng ký đủ và đang hiệu lực", ok, detail: c ? `${c.code}${c.version ? ` v${c.version}` : ""}: ${contractStatus === "signed" ? (c.effective_status === "effective" ? "đã ký đủ, đang hiệu lực" : "đã ký đủ nhưng chưa hiệu lực") : "chưa ký đủ"}` : "Chưa có hợp đồng" });
    } else gates.push({ key: "contract_signed", label: "Hợp đồng", ok: true, detail: "Không yêu cầu hợp đồng riêng theo chính sách" });
    const need = gate.min_paid_amount ? D(gate.min_paid_amount) : D(m.ledger.obligation);
    const paidOk = D(m.ledger.net_allocated).gte(need) && ["confirmed", "closed"].includes(o.status);
    gates.push({ key: "paid_threshold", label: "Thu ròng đạt ngưỡng quy định", ok: paidOk, detail: `Đã phân bổ ròng ${dstr(m.ledger.net_allocated)} / cần ${dstr(need)}` });
    const held = (disputes.find((d) => d.order_id === o.id)?.n ?? 0) > 0;
    gates.push({ key: "no_dispute_hold", label: "Không bị giữ do tranh chấp", ok: !held, detail: held ? "Có tranh chấp yêu cầu tạm dừng bàn giao" : "Không có" });
    const b = o.buyer_snapshot ?? {};
    const recOk = Boolean(b.legal_name && (b.contract_email || b.invoice_email));
    gates.push({ key: "recipient_complete", label: "Thông tin người nhận đầy đủ", ok: recOk, detail: recOk ? "Đủ tên và kênh liên hệ" : "Thiếu tên hoặc email người nhận" });
    const eligible = gates.every((g) => g.ok);
    const f = ful.find((x) => x.order_id === o.id) ?? null;
    out.set(o.id, {
      order_id: o.id,
      status: o.status,
      contract_status: contractStatus,
      effective_status: c?.effective_status ?? null,
      contract: c ? { id: c.id, code: c.code, version: c.version, version_id: c.current_version_id, effective_from: dateStr(c.effective_from) } : null,
      payment_status: m.ledger.payment_status,
      fulfillment_status: f ? f.status : eligible ? "ready" : "not_eligible",
      fulfillment: f ? { id: f.id, code: f.code, status: f.status, order_version: f.order_version, external_id: f.external_id } : null,
      gates,
      eligible,
      money: m
    });
  }
  return out;
}
