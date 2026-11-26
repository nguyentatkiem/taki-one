/**
 * G6 · Báo cáo (M29), chốt ngày/kỳ (AC39), xuất dữ liệu theo quyền (AC35).
 * Định nghĩa chỉ số (đặc tả mục 12): giá trị đơn theo ngày xác nhận; số hợp đồng theo phiên bản hiệu lực; tiền thu theo ngày
 * giao dịch đã xác nhận; phân bổ theo ngày hiệu lực; hoàn theo ngày hoàn tất; công nợ là snapshot tại ngày chốt; tiền dự kiến theo
 * hạn chưa thu; doanh thu kế toán chỉ đọc từ nguồn kế toán ("Chưa kết nối"). Không cộng giá trị hợp đồng với giá trị đơn.
 * Báo cáo và drill-down dùng CÙNG bộ dòng (live hoặc snapshot đã chốt) và cùng hàm tính → số khớp nhau.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { CONNECTOR_STATUS, DomainError, zDate, zReason } from "@taki/contracts";
import { D, dstr, dsum, newId, toCsv } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { registerJobHandler } from "@taki/runtime";
import type { Ctx } from "../../context";
import { dateStr, iso, money, sendOk } from "../../http";
import { visibleOrderIds } from "../../lib/access";
import { acceptJob, lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { loadBookTotals, loadReceiptBalances } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import { DATASETS, DATASET_LABEL, DEFINITION_VERSION, SCOPE_LABEL, memberCtx, monthStart, moneyWide, scopeLegalEntities, scopeSignature } from "./g6-common";

export interface OrderLine { id: string; code: string; customer: string; legal_entity_id: string; dataset: string; confirmed_date: string | null; original: string; adjustments_down: string; adjustments_up: string; obligation: string; gross_allocated: string; refunded: string; net_allocated: string; receivable: string; credit: string; overdue: string; not_due: string; no_due: string; payment_status: string }
export interface InstLine { id: string; order_id: string; order_code: string; seq: number; label: string | null; amount: string; due_date: string | null; allocated_net: string; remaining: string; bucket: string; days_overdue: number | null }
export interface ReceiptLine { id: string; code: string; legal_entity_id: string; txn_date: string; amount: string; status: string; captured: string; refunded: string; unallocated: string; allocated: string; customer: string | null; order_codes: string[]; confirmed_at: string | null; received_at: string | null }
export interface AllocLine { id: string; code: string; receipt_id: string; receipt_code: string; order_id: string; order_code: string; amount: string; entry_type: string; effective_date: string }
export interface RefundLine { id: string; code: string; order_id: string | null; order_code: string | null; receipt_code: string; amount: string; completed_date: string | null; reduce_obligation: boolean; legal_entity_id: string }
export interface ContractLine { id: string; code: string; order_ids: string[]; order_codes: string[]; version: number | null; status: string; effective_status: string; effective_from: string | null }
export interface Lines {
  definition_version: string;
  as_of: string;
  dataset: string;
  legal_entity_ids: string[];
  timezone: string;
  money_wide: boolean;
  built_at: string;
  totals: Record<string, unknown>;
  orders: OrderLine[];
  installments: InstLine[];
  receipts: ReceiptLine[];
  allocations: AllocLine[];
  refunds: RefundLine[];
  contracts: ContractLine[];
}

/** Dựng bộ dòng tại ngày chốt (ngày giao dịch/hiệu lực ≤ as_of). orderIds null = mọi đơn trong pháp nhân. */
export async function buildLines(ctx: Ctx, p: { as_of: string; dataset: string; les: string[]; orderIds: string[] | null; wide: boolean }): Promise<Lines> {
  const tz = String(ctx.setting("business_timezone", ctx.tenant.timezone));
  return ctx.tx(async (q: Queryable) => {
    const book = await loadBookTotals(q, { legalEntityIds: p.les, datasets: [p.dataset], asOf: p.as_of, orderIds: p.orderIds });
    const ids = book.orders.map((o) => o.id);
    const meta = ids.length ? (await q.query<{ id: string; legal_entity_id: string; dataset: string; cd: string | null }>("SELECT id, legal_entity_id, dataset, (confirmed_at AT TIME ZONE $2)::date::text AS cd FROM orders WHERE id = ANY($1)", [ids, tz])).rows : [];
    const mm = new Map(meta.map((m) => [m.id, m]));
    const code = new Map(book.orders.map((o) => [o.id, o.code]));
    const orders: OrderLine[] = book.orders.map((o) => ({ id: o.id, code: o.code, customer: o.display_name, legal_entity_id: mm.get(o.id)?.legal_entity_id ?? "", dataset: mm.get(o.id)?.dataset ?? p.dataset, confirmed_date: mm.get(o.id)?.cd ?? null, original: o.ledger.original, adjustments_down: o.ledger.adjustments_down, adjustments_up: o.ledger.adjustments_up, obligation: o.ledger.obligation, gross_allocated: o.ledger.gross_allocated, refunded: o.ledger.refunded, net_allocated: o.ledger.net_allocated, receivable: o.ledger.receivable, credit: o.ledger.credit, overdue: o.overdue, not_due: o.not_due, no_due: o.no_due, payment_status: o.ledger.payment_status }));
    const installments: InstLine[] = book.orders.flatMap((o) => o.installments.map((i) => ({ id: i.id, order_id: o.id, order_code: o.code, seq: i.seq, label: i.label, amount: i.amount, due_date: i.due_date, allocated_net: i.allocated_net, remaining: i.remaining, bucket: i.bucket, days_overdue: i.days_overdue })));
    const al = ids.length ? (await q.query<any>("SELECT a.id, a.code, a.receipt_id, r.code AS receipt_code, a.order_id, a.amount, a.entry_type, a.effective_date::text AS effective_date FROM allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.order_id = ANY($1) AND a.status = 'posted' AND a.effective_date <= $2::date ORDER BY a.effective_date, a.code", [ids, p.as_of])).rows : [];
    const allocations: AllocLine[] = al.map((a) => ({ id: a.id, code: a.code, receipt_id: a.receipt_id, receipt_code: a.receipt_code, order_id: a.order_id, order_code: code.get(a.order_id) ?? a.order_id, amount: money(a.amount)!, entry_type: a.entry_type, effective_date: String(a.effective_date).slice(0, 10) }));
    const rfp: unknown[] = [p.les, p.dataset, p.as_of, tz];
    let rfCond = "";
    if (!p.wide) {
      rfp.push(ids);
      rfCond = ` AND rr.order_id = ANY($${rfp.length})`;
    }
    const rf = (await q.query<any>(`SELECT rr.id, rr.code, rr.order_id, rr.amount, rr.reduce_obligation, rr.legal_entity_id, r.code AS receipt_code, (rr.completed_at AT TIME ZONE $4)::date::text AS cd FROM refund_requests rr JOIN receipts r ON r.id = rr.receipt_id WHERE rr.status = 'succeeded' AND rr.legal_entity_id = ANY($1) AND rr.dataset = $2 AND rr.completed_at IS NOT NULL AND (rr.completed_at AT TIME ZONE $4)::date <= $3::date${rfCond} ORDER BY rr.code`, rfp)).rows;
    const refunds: RefundLine[] = rf.map((r) => ({ id: r.id, code: r.code, order_id: r.order_id, order_code: r.order_id ? code.get(r.order_id) ?? null : null, receipt_code: r.receipt_code, amount: money(r.amount)!, completed_date: r.cd, reduce_obligation: r.reduce_obligation, legal_entity_id: r.legal_entity_id }));
    let receipts: ReceiptLine[] = [];
    if (p.wide) {
      const rr = (await q.query<any>("SELECT r.id, r.code, r.legal_entity_id, r.txn_date::text AS txn_date, r.amount, r.status, r.confirmed_at, r.created_at, c.display_name AS customer FROM receipts r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.legal_entity_id = ANY($1) AND r.dataset = $2 AND r.txn_date <= $3::date AND r.status IN ('confirmed','reversed','pending_verification') ORDER BY r.txn_date, r.code", [p.les, p.dataset, p.as_of])).rows;
      const bal = await loadReceiptBalances(q, rr.map((r) => r.id));
      const allocOrders = rr.length ? (await q.query<{ receipt_id: string; order_id: string }>("SELECT DISTINCT a.receipt_id, a.order_id FROM allocations a WHERE a.receipt_id = ANY($1) AND a.status = 'posted'", [rr.map((r) => r.id)])).rows : [];
      const ocode = allocOrders.length ? new Map((await q.query<{ id: string; code: string }>("SELECT id, code FROM orders WHERE id = ANY($1)", [allocOrders.map((a) => a.order_id)])).rows.map((o) => [o.id, o.code])) : new Map<string, string>();
      receipts = rr.map((r) => {
        const b = bal.get(r.id)!;
        return { id: r.id, code: r.code, legal_entity_id: r.legal_entity_id, txn_date: String(r.txn_date).slice(0, 10), amount: money(r.amount)!, status: r.status, captured: b.captured, refunded: b.refunded, unallocated: b.unallocated, allocated: b.allocated_posted, customer: r.customer ?? null, order_codes: allocOrders.filter((a) => a.receipt_id === r.id).map((a) => ocode.get(a.order_id) ?? a.order_id), confirmed_at: iso(r.confirmed_at), received_at: iso(r.created_at) };
      });
    }
    const ct = ids.length ? (await q.query<any>("SELECT c.id, c.code, c.legal_status, c.effective_status, c.effective_from::text AS effective_from, cv.version, array_agg(co.order_id) AS order_ids FROM contracts c JOIN contract_orders co ON co.contract_id = c.id LEFT JOIN contract_versions cv ON cv.id = COALESCE(c.signed_version_id, c.current_version_id) WHERE co.order_id = ANY($1) AND c.kind = 'contract' GROUP BY c.id, c.code, c.legal_status, c.effective_status, c.effective_from, cv.version ORDER BY c.code", [ids])).rows : [];
    const contracts: ContractLine[] = ct.map((c) => ({ id: c.id, code: c.code, order_ids: c.order_ids, order_codes: c.order_ids.map((x: string) => code.get(x) ?? x), version: c.version ?? null, status: c.legal_status, effective_status: c.effective_status, effective_from: dateStr(c.effective_from) }));
    return { definition_version: DEFINITION_VERSION, as_of: p.as_of, dataset: p.dataset, legal_entity_ids: p.les, timezone: tz, money_wide: p.wide, built_at: ctx.nowIso(), totals: { ...book.totals, aging: book.aging }, orders, installments, receipts, allocations, refunds, contracts };
  });
}

/** Lọc bộ dòng (snapshot) theo quyền HIỆN TẠI của người xem: pháp nhân, đơn đọc được, quyền xem khoản thu toàn sổ. */
export async function filterLinesForViewer(ctx: Ctx, lines: Lines): Promise<Lines> {
  const les = new Set(ctx.legalEntityIds);
  const vis = ctx.scope === "legal_entity" ? null : new Set(await visibleOrderIds(ctx));
  const okOrder = (id: string | null, le?: string) => Boolean(id) && (vis ? vis.has(id!) : true) && (!le || les.has(le));
  const orders = lines.orders.filter((o) => okOrder(o.id, o.legal_entity_id));
  const oset = new Set(orders.map((o) => o.id));
  const wide = moneyWide(ctx) && lines.money_wide;
  return {
    ...lines,
    legal_entity_ids: lines.legal_entity_ids.filter((x) => les.has(x)),
    money_wide: wide,
    orders,
    installments: lines.installments.filter((i) => oset.has(i.order_id)),
    allocations: lines.allocations.filter((a) => oset.has(a.order_id)),
    refunds: lines.refunds.filter((r) => les.has(r.legal_entity_id) && (wide ? true : Boolean(r.order_id && oset.has(r.order_id)))),
    receipts: wide ? lines.receipts.filter((r) => les.has(r.legal_entity_id)) : [],
    contracts: lines.contracts.filter((c) => c.order_ids.some((x) => oset.has(x)))
  };
}

const inP = (d: string | null | undefined, from: string, to: string) => Boolean(d && d >= from && d <= to);
const sum = (xs: string[]) => dstr(dsum(xs));

export const METRIC_DEF: Record<string, { label: string; definition: string; source: string }> = {
  order_value: { label: "Giá trị đơn", definition: "Tổng giá trị gốc của đơn theo ngày xác nhận trong kỳ (không gồm điều chỉnh sau xác nhận)", source: "orders.original_total · confirmed_at" },
  contracts: { label: "Hợp đồng đang hiệu lực", definition: "Số hợp đồng có phiên bản đã ký đủ và đang hiệu lực tại ngày chốt; không cộng giá trị hợp đồng với giá trị đơn", source: "contracts.effective_status · effective_from" },
  receipts: { label: "Tiền thu đã xác nhận", definition: "Tổng khoản thu đã xác nhận theo NGÀY GIAO DỊCH trong kỳ (không theo ngày nhận sự kiện)", source: "receipts.txn_date · trạng thái đã xác nhận" },
  allocations: { label: "Phân bổ vào đơn", definition: "Phân bổ ròng (phân bổ − đảo) theo ngày hiệu lực phân bổ trong kỳ", source: "allocations.effective_date" },
  refunds: { label: "Hoàn tiền", definition: "Yêu cầu hoàn đã thành công theo ngày hoàn tất trong kỳ", source: "refund_requests.completed_at" },
  receivable: { label: "Công nợ tại ngày chốt", definition: "Còn phải thu = nghĩa vụ hiện tại − thu ròng phân bổ, snapshot tại ngày chốt", source: "Sổ đơn tại ngày chốt" },
  overdue: { label: "Nợ quá hạn", definition: "Phần còn lại của các đợt đã quá hạn tại ngày chốt (theo từng mốc)", source: "installments · thác nước phân bổ" },
  expected: { label: "Tiền dự kiến", definition: "Phần chưa thu của các đợt chưa đến hạn (và đợt chưa xác định hạn) sau ngày chốt", source: "installments.due_date" },
  unallocated: { label: "Tiền chưa phân bổ", definition: "Khoản thu đã xác nhận chưa phân bổ vào đơn", source: "receipts − allocations" },
  orders: { label: "Đối chiếu nghĩa vụ và thu tiền theo đơn", definition: "Nghĩa vụ, thu ròng, còn phải thu từng đơn tại ngày chốt", source: "Sổ đơn" },
  accounting_revenue: { label: "Doanh thu kế toán", definition: "Chỉ đọc từ hệ thống kế toán (sổ cái); không suy ra từ tiền thu", source: "Kết nối kế toán" }
};

export function computeReport(L: Lines, from: string, to: string) {
  const ov = L.orders.filter((o) => inP(o.confirmed_date, from, to));
  const effective = L.contracts.filter((c) => c.effective_status === "effective" && c.effective_from && c.effective_from <= L.as_of);
  const rcp = L.receipts.filter((r) => r.status === "confirmed" && inP(r.txn_date, from, to));
  const al = L.allocations.filter((a) => inP(a.effective_date, from, to));
  const alNet = dstr(dsum(al.filter((a) => a.entry_type === "allocate").map((a) => a.amount)).minus(dsum(al.filter((a) => a.entry_type === "reverse").map((a) => a.amount))));
  const rf = L.refunds.filter((r) => inP(r.completed_date, from, to));
  const overdueI = L.installments.filter((i) => ["d1_7", "d8_30", "d31_60", "d60p"].includes(i.bucket));
  const expected = L.installments.filter((i) => ["not_due", "no_due"].includes(i.bucket));
  const confirmedAll = L.receipts.filter((r) => r.status === "confirmed" || r.status === "reversed");
  const captured = sum(confirmedAll.map((r) => r.captured));
  const refundedAll = sum(confirmedAll.map((r) => r.refunded));
  const wide = L.money_wide;
  const m = (key: string, value: string | number | null, extra: Record<string, unknown> = {}) => ({ key, ...METRIC_DEF[key], value, ...extra });
  return {
    metrics: [
      m("order_value", sum(ov.map((o) => o.original)), { count: ov.length, unit: "VND", period: true }),
      m("contracts", effective.length, { count: effective.length, in_period: effective.filter((c) => inP(c.effective_from, from, to)).length, unit: "hợp đồng", period: false }),
      m("receipts", wide ? sum(rcp.map((r) => r.captured)) : null, { count: wide ? rcp.length : null, unit: "VND", period: true, reason: wide ? null : "Chỉ hiển thị với phạm vi pháp nhân có quyền xem khoản thu" }),
      m("allocations", alNet, { count: al.length, unit: "VND", period: true }),
      m("refunds", sum(rf.map((r) => r.amount)), { count: rf.length, unit: "VND", period: true }),
      m("receivable", sum(L.orders.map((o) => o.receivable)), { count: L.orders.filter((o) => D(o.receivable).gt(0)).length, unit: "VND", period: false }),
      m("overdue", sum(overdueI.map((i) => i.remaining)), { count: overdueI.length, unit: "VND", period: false }),
      m("expected", sum(expected.map((i) => i.remaining)), { count: expected.length, unit: "VND", period: false })
    ],
    orders: L.orders.map((o) => ({ order_id: o.id, code: o.code, customer: o.customer, obligation: o.obligation, original: o.original, net_allocated: o.net_allocated, refunded: o.refunded, receivable: o.receivable, overdue: o.overdue, payment_status: o.payment_status, confirmed_date: o.confirmed_date })),
    order_totals: { obligation: sum(L.orders.map((o) => o.obligation)), net_allocated: sum(L.orders.map((o) => o.net_allocated)), receivable: sum(L.orders.map((o) => o.receivable)), overdue: sum(L.orders.map((o) => o.overdue)), gross_allocated: sum(L.orders.map((o) => o.gross_allocated)), refunded: sum(L.orders.map((o) => o.refunded)) },
    book: wide ? { confirmed_receipts: captured, refunded_all: refundedAll, net_receipts_book: dstr(D(captured).minus(D(refundedAll))), unallocated: sum(L.receipts.filter((r) => r.status === "confirmed").map((r) => r.unallocated)), pending_unconfirmed: sum(L.receipts.filter((r) => r.status === "pending_verification").map((r) => r.amount)) } : null,
    expected_by_month: Object.entries(expected.reduce<Record<string, string[]>>((acc, i) => { const k = i.due_date ? i.due_date.slice(0, 7) : "chưa xác định"; (acc[k] ??= []).push(i.remaining); return acc; }, {})).sort(([a], [b]) => a.localeCompare(b)).map(([month, xs]) => ({ month, amount: sum(xs), count: xs.length }))
  };
}

const COLS: Record<string, { key: string; label: string }[]> = {
  order_value: [{ key: "code", label: "Mã đơn" }, { key: "customer", label: "Khách hàng" }, { key: "date", label: "Ngày xác nhận" }, { key: "amount", label: "Giá trị gốc (VND)" }],
  contracts: [{ key: "code", label: "Hợp đồng" }, { key: "version", label: "Phiên bản ký" }, { key: "orders", label: "Đơn liên kết" }, { key: "date", label: "Hiệu lực từ" }, { key: "status", label: "Trạng thái" }],
  receipts: [{ key: "code", label: "Khoản thu" }, { key: "date", label: "Ngày giao dịch" }, { key: "customer", label: "Khách hàng" }, { key: "amount", label: "Đã xác nhận (VND)" }, { key: "orders", label: "Đơn đã phân bổ" }, { key: "received_at", label: "Thời điểm ghi nhận" }],
  unallocated: [{ key: "code", label: "Khoản thu" }, { key: "date", label: "Ngày giao dịch" }, { key: "customer", label: "Khách hàng" }, { key: "amount", label: "Chưa phân bổ (VND)" }],
  allocations: [{ key: "code", label: "Bút toán" }, { key: "date", label: "Ngày hiệu lực" }, { key: "receipt", label: "Khoản thu" }, { key: "order", label: "Đơn" }, { key: "type", label: "Loại" }, { key: "amount", label: "Số tiền (VND)" }],
  refunds: [{ key: "code", label: "Hoàn" }, { key: "date", label: "Ngày hoàn tất" }, { key: "receipt", label: "Từ khoản thu" }, { key: "order", label: "Đơn" }, { key: "amount", label: "Số tiền (VND)" }],
  receivable: [{ key: "code", label: "Đơn" }, { key: "customer", label: "Khách hàng" }, { key: "obligation", label: "Nghĩa vụ (VND)" }, { key: "net", label: "Thu ròng (VND)" }, { key: "amount", label: "Còn phải thu (VND)" }],
  overdue: [{ key: "code", label: "Đơn · đợt" }, { key: "date", label: "Hạn" }, { key: "days", label: "Số ngày quá hạn" }, { key: "amount", label: "Còn lại (VND)" }],
  expected: [{ key: "code", label: "Đơn · đợt" }, { key: "date", label: "Hạn" }, { key: "amount", label: "Còn lại (VND)" }],
  orders: [{ key: "code", label: "Đơn" }, { key: "customer", label: "Khách hàng" }, { key: "obligation", label: "Nghĩa vụ (VND)" }, { key: "net", label: "Thu ròng (VND)" }, { key: "amount", label: "Còn phải thu (VND)" }, { key: "status", label: "Trạng thái thanh toán" }]
};
export const DRILL_METRICS = Object.keys(COLS) as [string, ...string[]];

const ENTRY_LABEL: Record<string, string> = { allocate: "Phân bổ", reverse: "Đảo", refund: "Hoàn" };
const PAY_LABEL: Record<string, string> = { no_obligation: "Không có nghĩa vụ", unpaid: "Chưa thu", partial: "Thu một phần", paid: "Thu đủ", credit: "Dư có" };

/** Giao dịch nguồn của một chỉ số (cùng bộ dòng với báo cáo). */
export function drill(L: Lines, metric: string, from: string, to: string) {
  type Row = Record<string, string | number | null> & { id: string; link: string | null; amount: string | null };
  let rows: Row[] = [];
  switch (metric) {
    case "order_value":
      rows = L.orders.filter((o) => inP(o.confirmed_date, from, to)).map((o) => ({ id: o.id, code: o.code, customer: o.customer, date: o.confirmed_date, amount: o.original, link: `/orders/${o.id}` }));
      break;
    case "contracts":
      rows = L.contracts.filter((c) => c.effective_status === "effective" && c.effective_from && c.effective_from <= L.as_of).map((c) => ({ id: c.id, code: c.code, version: c.version ? `v${c.version}` : null, orders: c.order_codes.join(", "), date: c.effective_from, status: "Đang hiệu lực", amount: null, link: `/contracts/${c.id}` }));
      break;
    case "receipts":
      rows = L.receipts.filter((r) => r.status === "confirmed" && inP(r.txn_date, from, to)).map((r) => ({ id: r.id, code: r.code, date: r.txn_date, customer: r.customer ?? "Chưa rõ khách", amount: r.captured, orders: r.order_codes.join(", ") || "Chưa phân bổ", received_at: r.received_at, link: `/payments/${r.id}` }));
      break;
    case "unallocated":
      rows = L.receipts.filter((r) => r.status === "confirmed" && D(r.unallocated).gt(0)).map((r) => ({ id: r.id, code: r.code, date: r.txn_date, customer: r.customer ?? "Chưa rõ khách", amount: r.unallocated, link: `/payments/${r.id}/allocate` }));
      break;
    case "allocations":
      rows = L.allocations.filter((a) => inP(a.effective_date, from, to)).map((a) => ({ id: a.id, code: a.code, date: a.effective_date, receipt: a.receipt_code, order: a.order_code, type: ENTRY_LABEL[a.entry_type] ?? a.entry_type, amount: a.entry_type === "allocate" ? a.amount : dstr(D(a.amount).neg()), link: `/payments/${a.receipt_id}` }));
      break;
    case "refunds":
      rows = L.refunds.filter((r) => inP(r.completed_date, from, to)).map((r) => ({ id: r.id, code: r.code, date: r.completed_date, receipt: r.receipt_code, order: r.order_code ?? "Không gắn đơn", amount: r.amount, link: `/refunds/${r.id}` }));
      break;
    case "receivable":
      rows = L.orders.filter((o) => D(o.receivable).gt(0)).map((o) => ({ id: o.id, code: o.code, customer: o.customer, obligation: o.obligation, net: o.net_allocated, amount: o.receivable, link: `/orders/${o.id}` }));
      break;
    case "overdue":
      rows = L.installments.filter((i) => ["d1_7", "d8_30", "d31_60", "d60p"].includes(i.bucket)).map((i) => ({ id: i.id, code: `${i.order_code} · ${i.label ?? `Đợt ${i.seq}`}`, date: i.due_date, days: i.days_overdue, amount: i.remaining, link: `/orders/${i.order_id}/schedule` }));
      break;
    case "expected":
      rows = L.installments.filter((i) => ["not_due", "no_due"].includes(i.bucket)).map((i) => ({ id: i.id, code: `${i.order_code} · ${i.label ?? `Đợt ${i.seq}`}`, date: i.due_date ?? "Chưa xác định hạn", amount: i.remaining, link: `/orders/${i.order_id}/schedule` }));
      break;
    case "orders":
      rows = L.orders.map((o) => ({ id: o.id, code: o.code, customer: o.customer, obligation: o.obligation, net: o.net_allocated, amount: o.receivable, status: PAY_LABEL[o.payment_status] ?? o.payment_status, link: `/orders/${o.id}` }));
      break;
    default:
      throw new DomainError("VALIDATION_FAILED", "Chỉ số không có drill-down", { fieldErrors: { metric: "Không hỗ trợ" } });
  }
  const amounts = rows.map((r) => r.amount).filter((x): x is string => typeof x === "string");
  return { metric, label: METRIC_DEF[metric]?.label ?? metric, definition: METRIC_DEF[metric]?.definition ?? null, columns: COLS[metric], rows, count: rows.length, total: amounts.length ? sum(amounts) : null };
}

// ---------------------------------------------------------------- Nguồn dòng: live hoặc snapshot đã chốt

interface Src { lines: Lines; from: string; to: string; snapshot: { id: string; status: string; as_of: string; closed_at: string | null; closed_by: unknown; definition_version: string; reopen_reason: string | null } | null }

async function resolveSource(ctx: Ctx, qy: { from?: string; to?: string; dataset?: string; legal_entity?: string; snapshot_id?: string }): Promise<Src> {
  if (qy.snapshot_id) {
    const s = (await ctx.q<any>("SELECT id, legal_entity_id, as_of::text AS as_of, dataset, status, snapshot, definition_version, closed_by, closed_at, reopen_reason FROM period_closes WHERE id = $1", [qy.snapshot_id]))[0];
    if (!s || (s.legal_entity_id && !ctx.inLegalEntity(s.legal_entity_id))) throw new DomainError("NOT_FOUND");
    const lines = await filterLinesForViewer(ctx, s.snapshot as Lines);
    if (!lines.legal_entity_ids.length) throw new DomainError("NOT_FOUND");
    const asOf = String(s.as_of).slice(0, 10);
    const from = qy.from ?? monthStart(asOf);
    if (from > asOf) throw new DomainError("VALIDATION_FAILED", "Từ ngày phải trước ngày chốt", { fieldErrors: { from: "Sau ngày chốt" } });
    const people = await membersLite(ctx, [s.closed_by]);
    return { lines, from, to: asOf, snapshot: { id: s.id, status: s.status, as_of: asOf, closed_at: iso(s.closed_at), closed_by: lite(people, s.closed_by), definition_version: s.definition_version, reopen_reason: s.reopen_reason } };
  }
  const to = qy.to ?? ctx.today();
  if (to > ctx.today()) throw new DomainError("VALIDATION_FAILED", "Đến ngày không được sau hôm nay", { fieldErrors: { to: "Ngày trong tương lai" } });
  const from = qy.from ?? monthStart(to);
  if (from > to) throw new DomainError("VALIDATION_FAILED", "Từ ngày phải trước hoặc bằng đến ngày", { fieldErrors: { from: "Sau đến ngày" } });
  const les = scopeLegalEntities(ctx, qy.legal_entity);
  const orderIds = ctx.scope === "legal_entity" ? null : await visibleOrderIds(ctx);
  const lines = await buildLines(ctx, { as_of: to, dataset: qy.dataset ?? "DEMO-A", les, orderIds, wide: moneyWide(ctx) });
  return { lines, from, to, snapshot: null };
}

const reportFields = { from: zDate.optional(), to: zDate.optional(), dataset: z.enum(DATASETS).optional(), legal_entity: z.string().max(80).optional(), snapshot_id: z.string().max(80).optional() };
const zReportQuery = z.object(reportFields);
const zReportFilters = z.strictObject(reportFields);

async function reportPayload(ctx: Ctx, src: Src) {
  const r = computeReport(src.lines, src.from, src.to);
  const acc = (await ctx.q<{ status: string; last_sync_at: Date | null; name: string }>("SELECT status, last_sync_at, name FROM integrations WHERE kind = 'accounting'"))[0];
  const closes = await ctx.q<any>("SELECT id, as_of::text AS as_of, dataset, legal_entity_id, status, closed_at, closed_by, definition_version FROM period_closes WHERE dataset = $1 AND (legal_entity_id IS NULL OR legal_entity_id = ANY($2)) ORDER BY as_of DESC, closed_at DESC LIMIT 10", [src.lines.dataset, ctx.legalEntityIds]);
  const people = await membersLite(ctx, closes.map((c: any) => c.closed_by));
  return {
    period: { from: src.from, to: src.to, as_of: src.lines.as_of, timezone: src.lines.timezone },
    dataset: src.lines.dataset,
    dataset_label: DATASET_LABEL[src.lines.dataset as keyof typeof DATASET_LABEL] ?? src.lines.dataset,
    legal_entity_ids: src.lines.legal_entity_ids,
    scope: ctx.scope,
    scope_label: SCOPE_LABEL[ctx.scope],
    source: src.snapshot ? "snapshot" : "live",
    snapshot: src.snapshot,
    built_at: src.lines.built_at,
    definition_version: src.lines.definition_version,
    ...r,
    accounting_revenue: { ...METRIC_DEF.accounting_revenue, value: null, status: acc?.status ?? "not_connected", status_label: acc?.status === "connected" ? CONNECTOR_STATUS.connected.label : "Chưa kết nối", last_sync_at: iso(acc?.last_sync_at) },
    closes: closes.map((c: any) => ({ id: c.id, as_of: String(c.as_of).slice(0, 10), dataset: c.dataset, legal_entity_id: c.legal_entity_id, status: c.status, closed_at: iso(c.closed_at), closed_by: lite(people, c.closed_by), definition_version: c.definition_version })),
    rules: ["Không lấy tiền thu làm doanh thu kế toán.", "Không cộng giá trị hợp đồng với giá trị đơn của cùng giao dịch.", "Tiền thu tính theo ngày giao dịch đã xác nhận, không theo ngày nhận sự kiện."]
  };
}

// ---------------------------------------------------------------- Xuất dữ liệu (job)

const EXPORT_KINDS = DRILL_METRICS;

registerJobHandler("report", "export_csv", async (deps, job) => {
  const exportId = String(job.payload.export_id);
  const ex = (await deps.db.tq<any>(job.tenant_id, "SELECT * FROM exports WHERE id = $1", [exportId]))[0];
  if (!ex || ex.status !== "queued") return { state: "done", result: { skipped: true } };
  const deny = async (reason: string) => {
    await deps.db.tenantTx(job.tenant_id, async (q) => {
      await q.query("UPDATE exports SET status = 'denied', denied_reason = $2 WHERE id = $1 AND status = 'queued'", [exportId, reason]);
    });
    return { state: "done" as const, result: { denied: reason } };
  };
  // Kiểm tra lại quyền NGAY TRƯỚC khi tạo tệp (quyền có thể đã bị thu hồi sau lúc yêu cầu)
  const ctx = await memberCtx(deps, job.tenant_id, ex.requested_by, job.correlation_id);
  if (!ctx) return deny("Người yêu cầu không còn hoạt động");
  if (!ctx.has("report.export")) return deny("Người yêu cầu không còn quyền xuất dữ liệu");
  if (scopeSignature(ctx) !== ex.scope_signature) return deny("Quyền người yêu cầu đã thay đổi sau lúc tạo yêu cầu");
  const f = ex.filters as { kind: string; from?: string; to?: string; dataset?: string; legal_entity?: string; snapshot_id?: string };
  try {
    const src = await resolveSource(ctx, f);
    const d = drill(src.lines, f.kind, src.from, src.to);
    const csvRows = d.rows.map((r) => Object.fromEntries(d.columns.map((c) => [c.key, r[c.key] ?? ""])));
    const csv = `${toCsv(csvRows, d.columns.map((c) => c.key), d.columns.map((c) => c.label))}\n`;
    const now = deps.clock.nowIso();
    const name = `taki-${f.kind}-${src.lines.dataset}-${src.from}_${src.to}${src.snapshot ? `-chot-${src.snapshot.id.slice(-6)}` : ""}.csv`;
    await deps.db.tenantTx(job.tenant_id, async (q) => {
      const u = await q.query("UPDATE exports SET status = 'ready', content = $2, content_sha256 = $3, row_count = $4, file_name = $5, expires_at = $6, legal_entity_ids = $7 WHERE id = $1 AND status = 'queued' RETURNING id", [exportId, csv, contentHash(csv), d.rows.length, name, new Date(deps.clock.now().getTime() + 24 * 3600_000).toISOString(), src.lines.legal_entity_ids]);
      if (!u.rows.length) return;
      await ctx.audit(q, { action: "export.generated", object_type: "export", object_id: exportId, summary: `Tạo tệp xuất ${d.label}: ${d.rows.length} dòng trong quyền`, actor_type: "system" });
      await notify(q, { tenant_id: job.tenant_id, member_ids: [ex.requested_by], category: "system", kind: "export.ready", title: `Tệp xuất ${d.label} đã sẵn sàng (${d.rows.length} dòng)`, link: `/reports?export=${exportId}`, object_type: "export", object_id: exportId, actor_member_id: null, at: now, skip_actor: false });
    });
    return { state: "done", result: { rows: d.rows.length } };
  } catch (e) {
    if (e instanceof DomainError && ["NOT_FOUND", "SCOPE_DENIED", "VALIDATION_FAILED"].includes(e.code)) return deny(e.message);
    throw e;
  }
});

// ---------------------------------------------------------------- Route

export async function registerReportRoutes(app: FastifyInstance) {
  app.get("/api/v1/reports", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.read");
    const qy = zReportQuery.parse(req.query ?? {});
    const src = await resolveSource(ctx, qy);
    const data = await reportPayload(ctx, src);
    const warnings = [`Phạm vi: ${SCOPE_LABEL[ctx.scope]}`];
    if (src.snapshot?.status === "reopened") warnings.push(`Kỳ chốt ${src.snapshot.as_of} đã được mở lại; số liệu snapshot giữ nguyên để truy vết`);
    if (src.lines.dataset === "DEMO-A") warnings.push("RF-205 và GATE-001 là fixture tình huống riêng, không cộng vào DEMO-A");
    return sendOk(reply, data, ctx.meta({ as_of: src.snapshot ? src.snapshot.as_of : src.to, freshness: src.snapshot ? "fresh" : "fresh", completeness: src.lines.money_wide ? "complete" : "partial", definition_version: src.lines.definition_version, warnings, missing_reasons: src.lines.money_wide ? {} : { receipts: "Khoản thu toàn sổ chỉ hiển thị cho phạm vi pháp nhân có quyền xem khoản thu" } }));
  });

  app.get("/api/v1/reports/drilldown", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.read");
    const qy = zReportQuery.extend({ metric: z.enum(DRILL_METRICS) }).parse(req.query ?? {});
    const src = await resolveSource(ctx, qy);
    const d = drill(src.lines, qy.metric, src.from, src.to);
    return sendOk(reply, { ...d, period: { from: src.from, to: src.to, as_of: src.lines.as_of }, source: src.snapshot ? "snapshot" : "live", snapshot_id: src.snapshot?.id ?? null }, ctx.meta({ as_of: src.to, definition_version: src.lines.definition_version, completeness: src.lines.money_wide ? "complete" : "partial" }));
  });

  // ------------------------------------------------------------ Chốt ngày/kỳ
  app.post("/api/v1/period-closes", async (req, reply) =>
    withIdempotency(req, reply, "POST /period-closes", async () => {
      const ctx = req.ctx;
      ctx.require("period.close");
      if (ctx.scope !== "legal_entity") throw new DomainError("SCOPE_DENIED", "Chốt kỳ cần phạm vi pháp nhân");
      const body = z.strictObject({ as_of: zDate, dataset: z.enum(DATASETS), legal_entity_id: z.string().max(80).nullable().optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      if (body.as_of > ctx.today()) throw new DomainError("VALIDATION_FAILED", "Không chốt ngày trong tương lai", { fieldErrors: { as_of: "Sau hôm nay" } });
      const les = scopeLegalEntities(ctx, body.legal_entity_id ?? null);
      const dup = (await ctx.q<{ id: string }>("SELECT id FROM period_closes WHERE dataset = $1 AND as_of = $2::date AND legal_entity_id IS NOT DISTINCT FROM $3 AND status = 'closed'", [body.dataset, body.as_of, body.legal_entity_id ?? null]))[0];
      if (dup) throw new DomainError("CONFLICT", "Ngày này đã được chốt; mở lại kỳ trước khi chốt lại", { context: { period_close_id: dup.id } });
      const lines = await buildLines(ctx, { as_of: body.as_of, dataset: body.dataset, les, orderIds: null, wide: moneyWide(ctx) });
      const id = newId("pcl");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO period_closes (id, tenant_id, legal_entity_id, as_of, dataset, status, snapshot, definition_version, closed_by, closed_at) VALUES ($1,$2,$3,$4,$5,'closed',$6,$7,$8,$9)", [id, ctx.tenant.id, body.legal_entity_id ?? null, body.as_of, body.dataset, JSON.stringify(lines), DEFINITION_VERSION, ctx.member.id, ctx.nowIso()]);
        const t = lines.totals as Record<string, string>;
        await ctx.audit(q, { action: "period.closed", object_type: "period_close", object_id: id, summary: `Chốt ngày ${body.as_of} (${body.dataset}): nghĩa vụ ${t.obligation}, thu ròng ${t.net_allocated}, phải thu ${t.receivable}, quá hạn ${t.overdue}`, reason: body.note ?? null, after: { obligation: t.obligation, net_allocated: t.net_allocated, receivable: t.receivable, overdue: t.overdue, net_receipts_book: t.net_receipts_book } });
        await ctx.outbox(q, { aggregate_type: "period_close", aggregate_id: id, type: "PeriodClosed", payload: { id, as_of: body.as_of, dataset: body.dataset } });
      });
      ctx.emit({ to: "tenant", type: "report.updated", data: { id } });
      return { status: 201, body: { data: { id, as_of: body.as_of, dataset: body.dataset, status: "closed", definition_version: DEFINITION_VERSION, rows: { orders: lines.orders.length, receipts: lines.receipts.length, allocations: lines.allocations.length } }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/period-closes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.read");
    const qy = z.object({ dataset: z.enum(DATASETS).optional() }).parse(req.query ?? {});
    const p: unknown[] = [ctx.legalEntityIds];
    let w = "(legal_entity_id IS NULL OR legal_entity_id = ANY($1))";
    if (qy.dataset) {
      p.push(qy.dataset);
      w += ` AND dataset = $${p.length}`;
    }
    const rows = await ctx.q<any>(`SELECT id, as_of::text AS as_of, dataset, legal_entity_id, status, definition_version, closed_by, closed_at, reopened_by, reopened_at, reopen_reason FROM period_closes WHERE ${w} ORDER BY as_of DESC, closed_at DESC LIMIT 100`, p);
    const people = await membersLite(ctx, rows.flatMap((r: any) => [r.closed_by, r.reopened_by]));
    return sendOk(reply, rows.map((r: any) => ({ ...r, as_of: String(r.as_of).slice(0, 10), closed_at: iso(r.closed_at), reopened_at: iso(r.reopened_at), closed_by: lite(people, r.closed_by), reopened_by: lite(people, r.reopened_by) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/period-closes/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.read");
    const { id } = req.params as { id: string };
    const src = await resolveSource(ctx, { snapshot_id: id });
    const data = await reportPayload(ctx, src);
    return sendOk(reply, data, ctx.meta({ as_of: src.to, definition_version: src.lines.definition_version, completeness: src.lines.money_wide ? "complete" : "partial" }));
  });

  app.post("/api/v1/period-closes/:id/reopen", async (req, reply) =>
    withIdempotency(req, reply, "POST /period-closes/:id/reopen", async () => {
      const ctx = req.ctx;
      ctx.require("period.close");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const s = (await ctx.q<any>("SELECT id, legal_entity_id, as_of::text AS as_of, dataset, status FROM period_closes WHERE id = $1", [id]))[0];
      if (!s || (s.legal_entity_id && !ctx.inLegalEntity(s.legal_entity_id))) throw new DomainError("NOT_FOUND");
      if (s.status !== "closed") throw new DomainError("ALREADY_DECIDED", "Kỳ này đã được mở lại");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE period_closes SET status = 'reopened', reopened_by = $2, reopened_at = $3, reopen_reason = $4 WHERE id = $1 AND status = 'closed' RETURNING id", [id, ctx.member.id, ctx.nowIso(), body.reason]);
        if (!u.rows.length) throw new DomainError("ALREADY_DECIDED");
        await ctx.audit(q, { action: "period.reopened", object_type: "period_close", object_id: id, summary: `Mở lại kỳ chốt ${String(s.as_of).slice(0, 10)} (${s.dataset}); snapshot cũ giữ nguyên để truy vết`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "period_close", aggregate_id: id, aggregate_version: 2, type: "PeriodReopened", payload: { id } });
      });
      ctx.emit({ to: "tenant", type: "report.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "reopened" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Xuất dữ liệu
  app.post("/api/v1/exports", async (req, reply) =>
    withIdempotency(req, reply, "POST /exports", async () => {
      const ctx = req.ctx;
      ctx.require("report.export");
      const body = z.strictObject({ kind: z.enum(EXPORT_KINDS), filters: zReportFilters.default({}) }).parse(req.body ?? {});
      ctx.requireStepUp();
      // Kiểm tra quyền NGAY lúc tạo: bộ lọc phải nằm trong quyền (pháp nhân, snapshot)
      await resolveSource(ctx, body.filters);
      const id = newId("exp");
      const filters = { ...body.filters, kind: body.kind };
      const sig = scopeSignature(ctx);
      const out = await ctx.tx(async (q) => {
        await q.query("INSERT INTO exports (id, tenant_id, kind, filters, status, requested_by, created_at, scope_signature) VALUES ($1,$2,$3,$4,'queued',$5,$6,$7)", [id, ctx.tenant.id, body.kind, JSON.stringify(filters), ctx.member.id, ctx.nowIso(), sig]);
        await ctx.audit(q, { action: "export.requested", object_type: "export", object_id: id, summary: `Yêu cầu xuất ${body.kind} (${body.filters.dataset ?? "DEMO-A"})`, after: filters });
        const j = await acceptJob(ctx, q, { queue: "report", kind: "export_csv", payload: { export_id: id }, dedupe_key: `export:${id}` }, { export_id: id });
        await q.query("UPDATE exports SET job_id = $2 WHERE id = $1", [id, (j.body.data as any).job_id]);
        return j;
      });
      return out;
    }, { required: true })
  );

  app.get("/api/v1/exports", async (req, reply) => {
    const ctx = req.ctx;
    const rows = await ctx.q<any>("SELECT id, kind, filters, status, row_count, file_name, denied_reason, created_at, expires_at, downloaded_at, content_sha256 FROM exports WHERE requested_by = $1 ORDER BY created_at DESC LIMIT 30", [ctx.member.id]);
    return sendOk(reply, rows.map((r: any) => ({ ...r, created_at: iso(r.created_at), expires_at: iso(r.expires_at), downloaded_at: iso(r.downloaded_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/exports/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>("SELECT id, kind, filters, status, row_count, file_name, denied_reason, created_at, expires_at, downloaded_at, content_sha256, job_id FROM exports WHERE id = $1 AND requested_by = $2", [id, ctx.member.id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    return sendOk(reply, { ...r, created_at: iso(r.created_at), expires_at: iso(r.expires_at), downloaded_at: iso(r.downloaded_at) }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Tải tệp: kiểm tra quyền LẠI lúc tải (AC35). Đổi vai trò/pháp nhân/đội sau lúc tạo → từ chối, phải tạo lại theo quyền mới. */
  app.get("/api/v1/exports/:id/download", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>("SELECT * FROM exports WHERE id = $1 AND requested_by = $2", [id, ctx.member.id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    const denyWith = async (code: "SCOPE_DENIED" | "CONFLICT", msg: string) => {
      await ctx.tx((q) => ctx.audit(q, { action: "export.download_denied", object_type: "export", object_id: id, summary: `Từ chối tải tệp xuất: ${msg}`, outcome: "denied" }));
      throw new DomainError(code, msg);
    };
    if (!ctx.has("report.export")) return denyWith("SCOPE_DENIED", "Bạn không còn quyền xuất dữ liệu");
    if (r.scope_signature !== scopeSignature(ctx)) return denyWith("SCOPE_DENIED", "Quyền của bạn đã thay đổi sau khi tạo tệp; tạo lại tệp theo quyền hiện tại");
    if (r.status !== "ready" || !r.content) throw new DomainError("CONFLICT", r.status === "denied" ? `Tệp không được tạo: ${r.denied_reason}` : "Tệp chưa sẵn sàng");
    if (r.expires_at && Date.parse(iso(r.expires_at)!) < ctx.now().getTime()) return denyWith("CONFLICT", "Tệp xuất đã hết hạn tải");
    await ctx.tx(async (q) => {
      await q.query("UPDATE exports SET downloaded_at = $2 WHERE id = $1", [id, ctx.nowIso()]);
      await ctx.audit(q, { action: "export.downloaded", object_type: "export", object_id: id, summary: `Tải tệp ${r.file_name} (${r.row_count} dòng, ${r.content_sha256})` });
    });
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${encodeURIComponent(r.file_name ?? `${id}.csv`)}"`).header("x-content-sha256", r.content_sha256 ?? "").send(`\ufeff${r.content}`);
  });
}
