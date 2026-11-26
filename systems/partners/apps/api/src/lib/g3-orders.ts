/**
 * G3 · ĐƠN TỪ ĐỐI TÁC (M17, M36). Số tiền lấy từ nguồn chuẩn đã lưu: receipt_allocations (thu), refund_allocations (hoàn),
 * line_balances (projection sổ của người hưởng hiện hành) và commission_entries (Earn gộp). KHÔNG tính lại tiền ở đây.
 * Phân loại dòng để lọc riêng: earn (có Earn), not_collected (chưa thu), cancelled (huỷ), no_source (không attribution),
 * review (đang kiểm tra: pending_review / risk_review / unresolved), pending_data (thiếu phân bổ), no_earn (còn lại).
 */
import { ATTRIBUTION_RULE, ATTRIBUTION_STATE } from "@taki/contracts";
import { iso } from "../http";
import type { Read } from "./g3-lead";

export const ORDER_CATEGORIES = ["earn", "not_collected", "cancelled", "no_source", "review", "pending_data", "no_earn"] as const;
export type OrderCategory = (typeof ORDER_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<OrderCategory, string> = {
  earn: "Có Earn",
  not_collected: "Chưa thu",
  cancelled: "Đơn huỷ",
  no_source: "Không nguồn ghi nhận",
  review: "Đang kiểm tra",
  pending_data: "Chờ phân bổ tiền thu",
  no_earn: "Chưa phát sinh hoa hồng"
};

export interface LineView {
  line_id: string;
  order_id: string;
  line_no: number;
  product_code: string;
  product_name: string;
  customer_code: string;
  currency: string;
  order_status: string;
  confirmed_at: string | null;
  period_code: string | null;
  program_code: string | null;
  policy: { id: string; code: string; version: number; label: string } | null;
  rate_bps: number | null;
  attribution: { state: string; state_label: string; rule: string | null; rule_label: string | null; revision: number | null; reason_code: string | null; decided_at: string | null };
  partner_id: string | null;
  membership_id: string | null;
  allocation_state: string;
  service_eligible: boolean;
  hold_until: string | null;
  maturity_note: string | null;
  eligible: string;
  collected: string;
  refunded: string;
  commission: { gross_earned: string; earned_net: string; holding: string; available: string; reserved: string; paid: string; recoverable: string };
  category: OrderCategory;
  version: number;
}

const LINE_SQL = `
SELECT ol.id, ol.order_id, ol.line_no, ol.product_code, ol.product_name, ol.customer_code, ol.customer_ref, ol.currency, ol.order_status, ol.confirmed_at, ol.period_code,
  ol.policy_version_id, ol.rate_bps, ol.attribution_state, ol.partner_id, ol.membership_id, ol.allocation_state, ol.service_eligible, ol.hold_until, ol.maturity_note, ol.version,
  ol.eligible_value_minor::text AS eligible,
  pv.policy_code, pv.version AS policy_version, pr.code AS program_code,
  ad.rule AS attribution_rule, ad.revision AS attribution_revision, ad.reason_code, ad.decided_at,
  COALESCE((SELECT sum(amount_minor) FROM receipt_allocations ra WHERE ra.order_line_id = ol.id), 0)::text AS collected,
  COALESCE((SELECT sum(amount_minor) FROM refund_allocations rf WHERE rf.order_line_id = ol.id), 0)::text AS refunded,
  COALESCE((SELECT sum(amount_minor) FROM commission_entries ce WHERE ce.order_line_id = ol.id AND ce.type = 'Earn' AND ce.partner_id = ol.partner_id), 0)::text AS gross_earned,
  COALESCE(lb.holding_minor, 0)::text AS holding, COALESCE(lb.available_minor, 0)::text AS available, COALESCE(lb.reserved_minor, 0)::text AS reserved,
  COALESCE(lb.paid_minor, 0)::text AS paid, COALESCE(lb.recoverable_minor, 0)::text AS recoverable, COALESCE(lb.earned_net_minor, 0)::text AS earned_net
FROM order_lines ol
LEFT JOIN policy_versions pv ON pv.id = ol.policy_version_id
LEFT JOIN programs pr ON pr.id = pv.program_id
LEFT JOIN attribution_decisions ad ON ad.id = ol.attribution_decision_id
LEFT JOIN line_balances lb ON lb.order_line_id = ol.id AND lb.partner_id = ol.partner_id`;

export function categoryOf(r: { order_status: string; attribution_state: string; partner_id: string | null; gross_earned: string; allocation_state: string; collected: string }): OrderCategory {
  if (r.order_status === "cancelled") return "cancelled";
  if (["pending_review", "risk_review", "unresolved"].includes(r.attribution_state)) return "review";
  if (r.attribution_state === "none" || !r.partner_id) return "no_source";
  if (BigInt(r.gross_earned) > 0n) return "earn";
  if (r.allocation_state === "pending_data") return "pending_data";
  if (BigInt(r.collected) === 0n) return "not_collected";
  return "no_earn";
}

/** Dòng hàng kèm tiền thu/hoàn/hoa hồng. where: điều kiện SQL trên alias ol (đã gồm lọc quyền bản ghi). */
export async function lineViews(read: Read, where: string, params: unknown[]): Promise<(LineView & { customer_ref: string })[]> {
  const rows = await read<Record<string, any>>(`${LINE_SQL} WHERE ${where} ORDER BY ol.order_id, ol.line_no`, params);
  return rows.map((r) => ({
    line_id: r.id,
    order_id: r.order_id,
    line_no: Number(r.line_no),
    product_code: r.product_code,
    product_name: r.product_name,
    customer_code: r.customer_code,
    customer_ref: r.customer_ref,
    currency: r.currency,
    order_status: r.order_status,
    confirmed_at: iso(r.confirmed_at),
    period_code: r.period_code ?? null,
    program_code: r.program_code ?? null,
    policy: r.policy_version_id ? { id: r.policy_version_id, code: r.policy_code, version: Number(r.policy_version), label: `${r.policy_code} v${r.policy_version}` } : null,
    rate_bps: r.rate_bps === null ? null : Number(r.rate_bps),
    attribution: { state: r.attribution_state, state_label: ATTRIBUTION_STATE[r.attribution_state]?.label ?? r.attribution_state, rule: r.attribution_rule ?? null, rule_label: r.attribution_rule ? ATTRIBUTION_RULE[r.attribution_rule]?.label ?? r.attribution_rule : null, revision: r.attribution_revision === null || r.attribution_revision === undefined ? null : Number(r.attribution_revision), reason_code: r.reason_code ?? null, decided_at: iso(r.decided_at) },
    partner_id: r.partner_id ?? null,
    membership_id: r.membership_id ?? null,
    allocation_state: r.allocation_state,
    service_eligible: Boolean(r.service_eligible),
    hold_until: iso(r.hold_until),
    maturity_note: r.maturity_note ?? null,
    eligible: r.eligible,
    collected: r.collected,
    refunded: r.refunded,
    commission: { gross_earned: r.gross_earned, earned_net: r.earned_net, holding: r.holding, available: r.available, reserved: r.reserved, paid: r.paid, recoverable: r.recoverable },
    category: categoryOf(r as any),
    version: Number(r.version)
  }));
}

const add = (a: string, b: string) => (BigInt(a) + BigInt(b)).toString();

export interface OrderView {
  order_id: string;
  customer_code: string;
  confirmed_at: string | null;
  order_status: string;
  period_code: string | null;
  program_code: string | null;
  partner_id: string | null;
  lines: LineView[];
  eligible: string;
  collected: string;
  refunded: string;
  commission: LineView["commission"];
  category: OrderCategory;
  attribution_state: string;
}

const CATEGORY_RANK: OrderCategory[] = ["review", "pending_data", "earn", "no_earn", "not_collected", "no_source", "cancelled"];

/** Gộp dòng theo đơn (đơn nhiều dòng có thể khác người hưởng: partner_id null khi khác nhau). */
export function groupOrders(lines: LineView[]): OrderView[] {
  const map = new Map<string, LineView[]>();
  for (const l of lines) map.set(l.order_id, [...(map.get(l.order_id) ?? []), l]);
  return [...map.entries()].map(([order_id, ls]) => {
    const sum = (f: (l: LineView) => string) => ls.reduce((s, l) => add(s, f(l)), "0");
    const partners = [...new Set(ls.map((l) => l.partner_id))];
    const cats = new Set(ls.map((l) => l.category));
    return {
      order_id,
      customer_code: ls[0].customer_code,
      confirmed_at: ls[0].confirmed_at,
      order_status: ls.every((l) => l.order_status === "cancelled") ? "cancelled" : "confirmed",
      period_code: ls[0].period_code,
      program_code: ls[0].program_code,
      partner_id: partners.length === 1 ? partners[0] : null,
      lines: ls,
      eligible: sum((l) => l.eligible),
      collected: sum((l) => l.collected),
      refunded: sum((l) => l.refunded),
      commission: { gross_earned: sum((l) => l.commission.gross_earned), earned_net: sum((l) => l.commission.earned_net), holding: sum((l) => l.commission.holding), available: sum((l) => l.commission.available), reserved: sum((l) => l.commission.reserved), paid: sum((l) => l.commission.paid), recoverable: sum((l) => l.commission.recoverable) },
      category: CATEGORY_RANK.find((c) => cats.has(c)) ?? "no_earn",
      attribution_state: ls.length === 1 ? ls[0].attribution.state : ls.every((l) => l.attribution.state === ls[0].attribution.state) ? ls[0].attribution.state : "mixed"
    };
  });
}

/** Trạng thái thu cho cổng (M36): đủ / một phần / chưa thu / huỷ. */
export function collectionStatus(o: { order_status: string; eligible: string; collected: string; refunded: string }): "cancelled" | "full" | "partial" | "none" | "refunded" {
  if (o.order_status === "cancelled") return "cancelled";
  const c = BigInt(o.collected);
  if (c === 0n) return "none";
  if (BigInt(o.refunded) > 0n) return "refunded";
  return c >= BigInt(o.eligible) ? "full" : "partial";
}

/** Trạng thái hoa hồng cho cổng (M36): không phát sinh / đang giữ / khả dụng / chờ chi / đã chi một phần / đã chi / đang kiểm tra. */
export function commissionStatus(o: { category: OrderCategory; commission: LineView["commission"] }): "none" | "review" | "holding" | "available" | "reserved" | "partially_paid" | "paid" {
  const c = o.commission;
  const net = BigInt(c.earned_net);
  if (o.category === "review") return "review";
  if (net <= 0n) return "none";
  const paid = BigInt(c.paid);
  if (paid > 0n && paid < net) return "partially_paid";
  if (paid > 0n && paid >= net) return "paid";
  if (BigInt(c.holding) > 0n) return "holding";
  if (BigInt(c.reserved) > 0n) return "reserved";
  return "available";
}
