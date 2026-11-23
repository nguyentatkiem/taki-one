/**
 * Sổ tiền phía máy chủ: nạp dữ liệu từ DB rồi tính bằng hàm thuần @taki/domain (ledger.ts). Dùng ở mọi màn có số tiền
 * để một định nghĩa duy nhất cho nghĩa vụ, thu ròng, phải thu, quá hạn, số dư khoản thu.
 *
 * Ghi tiền: gọi `lockReceipt(q, id)` TRONG transaction trước khi kiểm tra số dư (SELECT ... FOR UPDATE trên Postgres;
 * PGlite một kết nối tự tuần tự hoá). DB còn chốt chặn cuối bằng constraint trigger (migration 005).
 *
 * Các hàm nhận `q` (Queryable) nên gọi được trong ctx.tx; caller phải tự lọc quyền (lib/access.ts) trước khi trả dữ liệu.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { agingTotals, applyWaterfall, D, dstr, dsum, orderLedger, receiptBalance, receiptOrderAvailable, type AllocationEntry, type InstallmentOut, type OrderLedger, type ReceiptBalance, type RefundLite } from "@taki/domain";
import { dateStr, money } from "../http";

export interface OrderMoney {
  order_id: string;
  ledger: OrderLedger;
  schedule_version_id: string | null;
  schedule_version: number | null;
  installments: InstallmentOut[];
  overdue: string;
  not_due: string;
  no_due: string;
  next_due: { date: string; amount: string } | null;
  aging: ReturnType<typeof agingTotals>;
}

function entryOf(r: any): AllocationEntry {
  return { id: r.id, receipt_id: r.receipt_id, order_id: r.order_id, installment_id: r.installment_id, amount: money(r.amount)!, entry_type: r.entry_type, status: r.status, effective_date: dateStr(r.effective_date) };
}

/**
 * Sổ của nhiều đơn tại ngày chốt `asOf` (YYYY-MM-DD, ngày kinh doanh theo timezone doanh nghiệp).
 * Điều chỉnh và phân bổ có ngày hiệu lực sau asOf không tính (AC39); lịch thu dùng bản đang hiệu lực.
 */
export async function loadOrderMoney(q: Queryable, orderIds: string[], asOf: string): Promise<Map<string, OrderMoney>> {
  const out = new Map<string, OrderMoney>();
  if (!orderIds.length) return out;
  const orders = (await q.query<{ id: string; original_total: string | null; status: string }>("SELECT id, original_total, status FROM orders WHERE id = ANY($1)", [orderIds])).rows;
  const adjs = (await q.query<{ order_id: string; delta: string; status: string; effective_date: string | null }>("SELECT order_id, delta, status, effective_date::text FROM order_adjustments WHERE order_id = ANY($1)", [orderIds])).rows;
  const allocs = (await q.query("SELECT id, receipt_id, order_id, installment_id, amount, entry_type, status, effective_date FROM allocations WHERE order_id = ANY($1)", [orderIds])).rows.map(entryOf);
  const sched = (await q.query<{ id: string; order_id: string; version: number }>("SELECT id, order_id, version FROM payment_schedule_versions WHERE order_id = ANY($1) AND status = 'active'", [orderIds])).rows;
  const insts = sched.length ? (await q.query<{ id: string; schedule_version_id: string; seq: number; label: string; amount: string; due_date: string | null }>("SELECT id, schedule_version_id, seq, label, amount, due_date::text FROM installments WHERE schedule_version_id = ANY($1)", [sched.map((s) => s.id)])).rows : [];
  for (const o of orders) {
    const confirmed = ["confirmed", "closed"].includes(o.status);
    const ledger = orderLedger({ original_total: confirmed ? money(o.original_total) : "0", adjustments: adjs.filter((a) => a.order_id === o.id).map((a) => ({ delta: money(a.delta)!, status: a.status, effective_date: a.effective_date })), entries: allocs.filter((e) => e.order_id === o.id), as_of: asOf });
    const sv = sched.find((s) => s.order_id === o.id) ?? null;
    const items = sv ? applyWaterfall(insts.filter((i) => i.schedule_version_id === sv.id).map((i) => ({ id: i.id, seq: i.seq, label: i.label, amount: money(i.amount)!, due_date: i.due_date })), ledger.net_allocated, asOf).items : [];
    const aging = agingTotals(items);
    const upcoming = items.filter((i) => D(i.remaining).gt(0) && i.due_date && i.due_date >= asOf).sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1))[0];
    out.set(o.id, { order_id: o.id, ledger, schedule_version_id: sv?.id ?? null, schedule_version: sv?.version ?? null, installments: items, overdue: aging.overdue, not_due: aging.not_due, no_due: aging.no_due, next_due: upcoming ? { date: upcoming.due_date!, amount: upcoming.remaining } : null, aging });
  }
  return out;
}

export interface ReceiptState {
  receipt: Record<string, any>;
  balance: ReceiptBalance;
  entries: AllocationEntry[];
  refunds: RefundLite[];
}

async function receiptParts(q: Queryable, receiptIds: string[]) {
  const entries = (await q.query("SELECT id, receipt_id, order_id, installment_id, amount, entry_type, status, effective_date FROM allocations WHERE receipt_id = ANY($1)", [receiptIds])).rows.map(entryOf);
  const refunds = (await q.query<{ id: string; receipt_id: string; order_id: string | null; amount: string; status: string }>("SELECT id, receipt_id, order_id, amount, status FROM refund_requests WHERE receipt_id = ANY($1)", [receiptIds])).rows.map((r) => ({ id: r.id, receipt_id: r.receipt_id, order_id: r.order_id, amount: money(r.amount)!, status: r.status }));
  return { entries, refunds };
}

/** Số dư nhiều khoản thu (chỉ đọc). */
export async function loadReceiptBalances(q: Queryable, receiptIds: string[]): Promise<Map<string, ReceiptBalance>> {
  const out = new Map<string, ReceiptBalance>();
  if (!receiptIds.length) return out;
  const rows = (await q.query<{ id: string; amount: string; status: any }>("SELECT id, amount, status FROM receipts WHERE id = ANY($1)", [receiptIds])).rows;
  const { entries, refunds } = await receiptParts(q, receiptIds);
  for (const r of rows) out.set(r.id, receiptBalance({ id: r.id, amount: money(r.amount)!, status: r.status === "rejected" ? "reversed" : r.status }, entries, refunds));
  return out;
}

/**
 * Khoá khoản thu trong transaction rồi trả trạng thái số dư mới nhất (AC21: người sau thấy số dư mới).
 * BẮT BUỘC gọi trong ctx.tx trước mọi kiểm tra/ghi phân bổ, hoàn, đảo.
 */
export async function lockReceipt(q: Queryable, receiptId: string): Promise<ReceiptState> {
  const r = (await q.query("SELECT * FROM receipts WHERE id = $1 FOR UPDATE", [receiptId])).rows[0];
  if (!r) throw new DomainError("NOT_FOUND", "Không tìm thấy khoản thu");
  const { entries, refunds } = await receiptParts(q, [receiptId]);
  const balance = receiptBalance({ id: r.id, amount: money(r.amount)!, status: r.status === "rejected" ? "reversed" : r.status }, entries, refunds);
  return { receipt: r, balance, entries, refunds };
}

export function pairAvailable(state: ReceiptState, orderId: string) {
  return receiptOrderAvailable(state.receipt.id, orderId, state.entries, state.refunds);
}

/** Cập nhật read model nghĩa vụ hiện tại của đơn (trong transaction ghi điều chỉnh). Trả nghĩa vụ mới. */
export async function refreshObligation(q: Queryable, orderId: string): Promise<string> {
  const o = (await q.query<{ original_total: string | null }>("SELECT original_total FROM orders WHERE id = $1", [orderId])).rows[0];
  const adj = (await q.query<{ delta: string }>("SELECT delta FROM order_adjustments WHERE order_id = $1 AND status = 'approved'", [orderId])).rows;
  const obligation = dstr(D(money(o?.original_total) ?? "0").plus(dsum(adj.map((a) => money(a.delta)!))));
  await q.query("UPDATE orders SET current_obligation = $2 WHERE id = $1", [orderId, obligation]);
  return obligation;
}

/**
 * Tổng sổ cho dashboard/báo cáo theo pháp nhân + dataset (DEMO-A/SCENARIO/LIVE) tại ngày chốt.
 * Đơn được tính khi đã xác nhận trước/đúng ngày chốt. Khoản thu theo ngày giao dịch đã xác nhận (txn_date ≤ asOf).
 */
export async function loadBookTotals(q: Queryable, opts: { legalEntityIds: string[]; datasets: string[]; asOf: string; orderIds?: string[] | null }) {
  const asOfEnd = opts.asOf;
  const params: unknown[] = [opts.legalEntityIds, opts.datasets, asOfEnd];
  let cond = "o.legal_entity_id = ANY($1) AND o.dataset = ANY($2) AND o.status IN ('confirmed','closed') AND (o.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date";
  if (opts.orderIds) {
    params.push(opts.orderIds);
    cond += ` AND o.id = ANY($${params.length})`;
  }
  const orders = (await q.query<{ id: string; code: string; customer_id: string; display_name: string }>(`SELECT o.id, o.code, o.customer_id, c.display_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${cond} ORDER BY o.code`, params)).rows;
  const money_ = await loadOrderMoney(q, orders.map((o) => o.id), opts.asOf);
  const rows = orders.map((o) => ({ ...o, ...money_.get(o.id)! }));
  const sum = (f: (r: (typeof rows)[number]) => string) => dstr(dsum(rows.map(f)));
  const rcpt = (await q.query<{ id: string; amount: string; status: string; txn_date: string }>("SELECT id, amount, status, txn_date::text FROM receipts WHERE legal_entity_id = ANY($1) AND dataset = ANY($2) AND txn_date <= $3::date", [opts.legalEntityIds, opts.datasets, asOfEnd])).rows;
  const bal = await loadReceiptBalances(q, rcpt.map((r) => r.id));
  const confirmed = rcpt.filter((r) => r.status === "confirmed" || r.status === "reversed");
  const captured = dsum([...bal.values()].map((b) => b.captured));
  const refundedAll = dsum([...bal.values()].map((b) => b.refunded));
  return {
    as_of: opts.asOf,
    orders: rows,
    totals: {
      order_count: rows.length,
      original: sum((r) => r.ledger.original),
      adjustments_down: sum((r) => r.ledger.adjustments_down),
      adjustments_up: sum((r) => r.ledger.adjustments_up),
      obligation: sum((r) => r.ledger.obligation),
      gross_allocated: sum((r) => r.ledger.gross_allocated),
      refunded_allocated: sum((r) => r.ledger.refunded),
      net_allocated: sum((r) => r.ledger.net_allocated),
      receivable: sum((r) => r.ledger.receivable),
      credit: sum((r) => r.ledger.credit),
      overdue: sum((r) => r.overdue),
      not_due: sum((r) => r.not_due),
      no_due: sum((r) => r.no_due),
      confirmed_receipts: dstr(captured),
      refunded_all: dstr(refundedAll),
      net_receipts_book: dstr(captured.minus(refundedAll)),
      unallocated: dstr(dsum([...bal.values()].map((b) => b.unallocated))),
      pending_unconfirmed: dstr(dsum(rcpt.filter((r) => r.status === "pending_verification").map((r) => money(r.amount)!))),
      confirmed_receipt_count: confirmed.length
    },
    aging: agingTotals(rows.flatMap((r) => r.installments))
  };
}

/** Số chứng từ theo pháp nhân + loại (không dùng max(id)+1). Gọi trong transaction. */
export async function nextCode(q: Queryable, tenantId: string, legalEntityId: string, docType: string, fallbackPrefix?: string): Promise<string> {
  const r = await q.query<{ prefix: string; v: number }>(
    `INSERT INTO doc_sequences (tenant_id, legal_entity_id, doc_type, prefix, next_value) VALUES ($1,$2,$3,$4,2)
     ON CONFLICT (tenant_id, legal_entity_id, doc_type) DO UPDATE SET next_value = doc_sequences.next_value + 1
     RETURNING prefix, next_value - 1 AS v`,
    [tenantId, legalEntityId, docType, fallbackPrefix ?? `${docType.toUpperCase()}-`]
  );
  const row = r.rows[0];
  return `${row.prefix}${String(row.v).padStart(3, "0")}`;
}

/** Mã con theo đơn: PR-201-03, ADJ-201-02, PL-201-02, INVREQ-201-2... (đếm theo đơn + loại). */
export async function nextChildCode(q: Queryable, tenantId: string, legalEntityId: string, kind: string, orderCode: string): Promise<string> {
  const num = orderCode.replace(/^[A-Z]+-?/, "");
  const r = await q.query<{ v: number }>(
    `INSERT INTO doc_sequences (tenant_id, legal_entity_id, doc_type, prefix, next_value) VALUES ($1,$2,$3,$4,2)
     ON CONFLICT (tenant_id, legal_entity_id, doc_type) DO UPDATE SET next_value = doc_sequences.next_value + 1
     RETURNING next_value - 1 AS v`,
    [tenantId, legalEntityId, `${kind}:${orderCode}`, `${kind}-${num}-`]
  );
  return `${kind}-${num}-${String(r.rows[0].v).padStart(2, "0")}`;
}
