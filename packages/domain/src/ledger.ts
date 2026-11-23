/**
 * Sổ nghĩa vụ và tiền (đặc tả mục 8, 10, 14). Hàm thuần, decimal, dùng chung cho API (ghi tiền có khoá) và báo cáo.
 *
 * Định nghĩa (mục 10):
 *   Nghĩa vụ hiện tại   = tổng đơn đã xác nhận + điều chỉnh tăng − điều chỉnh giảm (chỉ điều chỉnh đã duyệt/hiệu lực)
 *   Thu phân bổ gộp     = Σ phân bổ thu đã ghi − Σ bút toán đảo phân bổ đã ghi           (DEMO-A: 150 triệu)
 *   Hoàn phân bổ        = Σ bút toán hoàn gắn đơn đã ghi                                  (DEMO-A: 6 triệu)
 *   Thu ròng phân bổ    = thu phân bổ gộp − hoàn phân bổ                                  (DEMO-A: 144 triệu)
 *   Số dư nghĩa vụ      = nghĩa vụ hiện tại − thu ròng phân bổ
 *   Phải thu            = max(số dư, 0); Dư có = max(−số dư, 0)
 *   Tiền chưa phân bổ KHÔNG tự giảm nợ đơn.
 *
 * Khoản thu (mục 8):
 *   captured            = số tiền nếu Receipt đã xác nhận (chờ kiểm tra/đã đảo = 0)
 *   allocated_posted    = Σ phân bổ − Σ đảo − Σ hoàn gắn đơn (đã ghi) từ khoản này
 *   unallocated         = captured − đã hoàn thành công − allocated_posted
 *   available_allocate  = unallocated − Σ phân bổ đề xuất (giữ chỗ) − Σ hoàn chưa xong không gắn đơn (giữ chỗ)
 *   refundable          = captured − đã hoàn thành công − Σ hoàn đang xử lý (chờ duyệt/đã duyệt/processing/unknown)
 */
import { D, dsum, dstr, dmax, type Decimal, type DecimalInput } from "./decimal";
import { daysBetween } from "./temporal";

export type EntryType = "allocate" | "reverse" | "refund";
export type EntryStatus = "proposed" | "posted" | "rejected";

export interface AllocationEntry {
  id?: string;
  receipt_id: string;
  order_id: string;
  installment_id?: string | null;
  amount: DecimalInput;
  entry_type: EntryType;
  status: EntryStatus;
  /** Ngày hiệu lực phân bổ (YYYY-MM-DD) để báo cáo theo kỳ. */
  effective_date?: string | null;
}

export interface AdjustmentEntry {
  delta: DecimalInput;
  status: string;
  effective_date?: string | null;
}

export type PaymentStatus = "no_obligation" | "unpaid" | "partial" | "paid" | "credit";

export interface OrderLedger {
  original: string;
  adjustments_up: string;
  adjustments_down: string;
  obligation: string;
  gross_allocated: string;
  refunded: string;
  net_allocated: string;
  proposed_allocations: string;
  balance: string;
  receivable: string;
  credit: string;
  payment_status: PaymentStatus;
}

export const ADJUSTMENT_EFFECTIVE = new Set(["approved", "effective"]);
export const REFUND_IN_FLIGHT = new Set(["pending_approval", "approved", "processing", "unknown"]);

function upTo(date: string | null | undefined, asOf: string | null | undefined): boolean {
  return !asOf || !date || date <= asOf;
}

export function paymentStatusOf(obligation: DecimalInput, netAllocated: DecimalInput): PaymentStatus {
  const o = D(obligation);
  const n = D(netAllocated);
  if (n.gt(o)) return "credit";
  if (o.isZero()) return "no_obligation";
  if (n.lte(0)) return "unpaid";
  if (n.lt(o)) return "partial";
  return "paid";
}

/** Sổ của một đơn. asOf (YYYY-MM-DD) giới hạn điều chỉnh/phân bổ có ngày hiệu lực tới ngày chốt (AC39). */
export function orderLedger(input: { original_total: DecimalInput | null; adjustments: AdjustmentEntry[]; entries: AllocationEntry[]; as_of?: string | null }): OrderLedger {
  const asOf = input.as_of ?? null;
  const original = D(input.original_total ?? 0);
  const adj = input.adjustments.filter((a) => ADJUSTMENT_EFFECTIVE.has(a.status) && upTo(a.effective_date, asOf));
  const up = dsum(adj.filter((a) => D(a.delta).gt(0)).map((a) => a.delta));
  const down = dsum(adj.filter((a) => D(a.delta).lt(0)).map((a) => D(a.delta).neg()));
  const obligation = original.plus(up).minus(down);
  const posted = input.entries.filter((e) => e.status === "posted" && upTo(e.effective_date, asOf));
  const sum = (t: EntryType) => dsum(posted.filter((e) => e.entry_type === t).map((e) => e.amount));
  const gross = sum("allocate").minus(sum("reverse"));
  const refunded = sum("refund");
  const net = gross.minus(refunded);
  const proposed = dsum(input.entries.filter((e) => e.status === "proposed" && e.entry_type === "allocate").map((e) => e.amount));
  const balance = obligation.minus(net);
  return {
    original: dstr(original),
    adjustments_up: dstr(up),
    adjustments_down: dstr(down),
    obligation: dstr(obligation),
    gross_allocated: dstr(gross),
    refunded: dstr(refunded),
    net_allocated: dstr(net),
    proposed_allocations: dstr(proposed),
    balance: dstr(balance),
    receivable: dstr(dmax(balance, 0)),
    credit: dstr(dmax(balance.neg(), 0)),
    payment_status: paymentStatusOf(obligation, net)
  };
}

export interface RefundLite {
  id?: string;
  receipt_id: string;
  order_id: string | null;
  amount: DecimalInput;
  status: string;
}

export interface ReceiptLite {
  id: string;
  amount: DecimalInput;
  status: "pending_verification" | "confirmed" | "reversed";
}

export interface ReceiptBalance {
  captured: string;
  allocated_posted: string;
  proposed: string;
  refunded: string;
  refund_in_flight: string;
  refund_in_flight_unallocated: string;
  unallocated: string;
  available_to_allocate: string;
  refundable: string;
}

export function receiptBalance(r: ReceiptLite, entries: AllocationEntry[], refunds: RefundLite[]): ReceiptBalance {
  const mine = entries.filter((e) => e.receipt_id === r.id);
  const refs = refunds.filter((x) => x.receipt_id === r.id);
  const captured = r.status === "confirmed" ? D(r.amount) : D(0);
  const posted = mine.filter((e) => e.status === "posted");
  const s = (t: EntryType) => dsum(posted.filter((e) => e.entry_type === t).map((e) => e.amount));
  const allocatedPosted = s("allocate").minus(s("reverse")).minus(s("refund"));
  const proposed = dsum(mine.filter((e) => e.status === "proposed" && e.entry_type === "allocate").map((e) => e.amount));
  const refunded = dsum(refs.filter((x) => x.status === "succeeded").map((x) => x.amount));
  const inflight = refs.filter((x) => REFUND_IN_FLIGHT.has(x.status));
  const inflightAll = dsum(inflight.map((x) => x.amount));
  const inflightUnalloc = dsum(inflight.filter((x) => !x.order_id).map((x) => x.amount));
  const unallocated = captured.minus(refunded).minus(allocatedPosted);
  return {
    captured: dstr(captured),
    allocated_posted: dstr(allocatedPosted),
    proposed: dstr(proposed),
    refunded: dstr(refunded),
    refund_in_flight: dstr(inflightAll),
    refund_in_flight_unallocated: dstr(inflightUnalloc),
    unallocated: dstr(unallocated),
    available_to_allocate: dstr(unallocated.minus(proposed).minus(inflightUnalloc)),
    refundable: dstr(captured.minus(refunded).minus(inflightAll))
  };
}

/** Phần đã phân bổ ròng từ một khoản thu vào một đơn, trừ hoàn đang giữ chỗ cho đúng cặp đó (giới hạn hoàn/đảo theo đơn). */
export function receiptOrderAvailable(receiptId: string, orderId: string, entries: AllocationEntry[], refunds: RefundLite[]): { allocated: string; reserved: string; available: string } {
  const posted = entries.filter((e) => e.receipt_id === receiptId && e.order_id === orderId && e.status === "posted");
  const s = (t: EntryType) => dsum(posted.filter((e) => e.entry_type === t).map((e) => e.amount));
  const alloc = s("allocate").minus(s("reverse")).minus(s("refund"));
  const reserved = dsum(refunds.filter((x) => x.receipt_id === receiptId && x.order_id === orderId && REFUND_IN_FLIGHT.has(x.status)).map((x) => x.amount));
  return { allocated: dstr(alloc), reserved: dstr(reserved), available: dstr(alloc.minus(reserved)) };
}

/** Kiểm tra trước khi ghi phân bổ mới: không vượt số dư khả dụng (kể cả đề xuất và hoàn giữ chỗ). */
export function checkAllocate(bal: ReceiptBalance, amount: DecimalInput): { ok: boolean; available: string; shortfall: string } {
  const a = D(amount);
  const avail = D(bal.available_to_allocate);
  return { ok: a.gt(0) && a.lte(avail), available: dstr(avail), shortfall: dstr(dmax(a.minus(avail), 0)) };
}

/** Kiểm tra trước khi tạo yêu cầu hoàn: tổng hoàn thành công + đang xử lý không vượt số thu có thể hoàn (mục 10, AC28). */
export function checkRefund(bal: ReceiptBalance, amount: DecimalInput, orderAvail?: { available: string } | null): { ok: boolean; limit: string; reason: string | null } {
  const a = D(amount);
  if (a.lte(0)) return { ok: false, limit: "0", reason: "Số tiền hoàn phải lớn hơn 0" };
  const limits: Decimal[] = [D(bal.refundable)];
  if (orderAvail) limits.push(D(orderAvail.available));
  else limits.push(D(bal.available_to_allocate));
  const limit = limits.reduce((m, x) => (x.lt(m) ? x : m));
  if (a.gt(limit)) return { ok: false, limit: dstr(dmax(limit, 0)), reason: orderAvail ? "Vượt phần đã phân bổ từ khoản thu này vào đơn (đã trừ hoàn đang giữ chỗ)" : "Vượt số dư chưa phân bổ có thể hoàn (đã trừ phần đang giữ chỗ)" };
  return { ok: true, limit: dstr(limit), reason: null };
}

// ---------------------------------------------------------------- Lịch thu, phân bổ theo đợt, tuổi nợ

export interface InstallmentIn {
  id: string;
  seq: number;
  label?: string | null;
  amount: DecimalInput;
  due_date: string | null;
}

export interface InstallmentOut {
  id: string;
  seq: number;
  label: string | null;
  amount: string;
  due_date: string | null;
  allocated_net: string;
  remaining: string;
  /** Số ngày quá hạn tại ngày chốt (null nếu chưa có hạn hoặc chưa tới hạn hoặc đã trả đủ). */
  days_overdue: number | null;
  bucket: "paid" | "not_due" | "d1_7" | "d8_30" | "d31_60" | "d60p" | "no_due";
}

function sortInstallments<T extends InstallmentIn>(xs: T[]): T[] {
  return [...xs].sort((a, b) => {
    if (a.due_date && b.due_date && a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
    if (a.due_date && !b.due_date) return -1;
    if (!a.due_date && b.due_date) return 1;
    return a.seq - b.seq;
  });
}

export function bucketOf(dueDate: string | null, asOf: string, remaining: DecimalInput): { bucket: InstallmentOut["bucket"]; days: number | null } {
  if (D(remaining).lte(0)) return { bucket: "paid", days: null };
  if (!dueDate) return { bucket: "no_due", days: null };
  if (asOf <= dueDate) return { bucket: "not_due", days: null };
  const days = daysBetween(dueDate, asOf);
  if (days <= 7) return { bucket: "d1_7", days };
  if (days <= 30) return { bucket: "d8_30", days };
  if (days <= 60) return { bucket: "d31_60", days };
  return { bucket: "d60p", days };
}

/**
 * Áp thu ròng phân bổ của đơn lên các đợt của lịch đang hiệu lực theo thứ tự hạn (FIFO, đợt chưa có hạn sau cùng).
 * Cách tính dẫn xuất này bảo đảm đổi lịch không phân bổ cùng khoản tiền hai lần (mục 7) — ghi ở DECISIONS D06.
 */
export function applyWaterfall(installments: InstallmentIn[], netAllocated: DecimalInput, asOf: string): { items: InstallmentOut[]; credit: string } {
  let left = dmax(D(netAllocated), 0);
  const items = sortInstallments(installments).map((i) => {
    const amt = D(i.amount);
    const take = left.gt(amt) ? amt : left;
    left = left.minus(take);
    const remaining = amt.minus(take);
    const b = bucketOf(i.due_date, asOf, remaining);
    return { id: i.id, seq: i.seq, label: i.label ?? null, amount: dstr(amt), due_date: i.due_date, allocated_net: dstr(take), remaining: dstr(remaining), days_overdue: b.days, bucket: b.bucket };
  });
  return { items: items.sort((a, b) => a.seq - b.seq), credit: dstr(left) };
}

export type AgingTotals = Record<"not_due" | "d1_7" | "d8_30" | "d31_60" | "d60p" | "no_due", string> & { total: string; overdue: string };

export function agingTotals(items: Pick<InstallmentOut, "bucket" | "remaining">[]): AgingTotals {
  const keys = ["not_due", "d1_7", "d8_30", "d31_60", "d60p", "no_due"] as const;
  const acc: Record<string, Decimal> = Object.fromEntries(keys.map((k) => [k, D(0)]));
  for (const i of items) if (i.bucket !== "paid") acc[i.bucket] = acc[i.bucket].plus(D(i.remaining));
  const overdue = acc.d1_7.plus(acc.d8_30).plus(acc.d31_60).plus(acc.d60p);
  const total = overdue.plus(acc.not_due).plus(acc.no_due);
  return { ...(Object.fromEntries(keys.map((k) => [k, dstr(acc[k])])) as Record<(typeof keys)[number], string>), total: dstr(total), overdue: dstr(overdue) };
}

/** Tổng các đợt phải bằng nghĩa vụ hiện tại (AC14). */
export function validateSchedule(installments: { amount: DecimalInput; due_date?: string | null }[], obligation: DecimalInput): { ok: boolean; total: string; obligation: string; diff: string; errors: string[] } {
  const errors: string[] = [];
  for (const [i, x] of installments.entries()) if (D(x.amount).lte(0)) errors.push(`Đợt ${i + 1}: số tiền phải lớn hơn 0`);
  const total = dsum(installments.map((x) => x.amount));
  const diff = total.minus(D(obligation));
  if (!diff.isZero()) errors.push(diff.gt(0) ? `Tổng các đợt vượt nghĩa vụ ${dstr(diff)}` : `Tổng các đợt thiếu ${dstr(diff.neg())} so với nghĩa vụ`);
  return { ok: errors.length === 0, total: dstr(total), obligation: dstr(obligation), diff: dstr(diff), errors };
}

/**
 * Điều chỉnh lịch khi nghĩa vụ đổi `delta` (mục 7, AC13): giảm từ đợt cuối ngược lên nhưng không thấp hơn phần đã phân bổ ròng
 * của đợt đó; tăng thì cộng vào đợt cuối. Trả lỗi nếu không thể giảm mà vẫn giữ tiền đã thu.
 */
export function rebalanceSchedule(installments: InstallmentIn[], netAllocated: DecimalInput, delta: DecimalInput, asOf: string): { ok: boolean; items: { id: string; seq: number; label: string | null; due_date: string | null; amount: string }[]; error: string | null } {
  const d = D(delta);
  const w = applyWaterfall(installments, netAllocated, asOf).items;
  const sorted = sortInstallments(installments);
  const amounts = new Map(sorted.map((i) => [i.id, D(i.amount)]));
  if (d.gte(0)) {
    const last = sorted[sorted.length - 1];
    if (last) amounts.set(last.id, amounts.get(last.id)!.plus(d));
  } else {
    let need = d.neg();
    for (const i of [...sorted].reverse()) {
      if (need.lte(0)) break;
      const paid = D(w.find((x) => x.id === i.id)?.allocated_net ?? 0);
      const room = amounts.get(i.id)!.minus(paid);
      const cut = room.gt(need) ? need : room;
      if (cut.gt(0)) {
        amounts.set(i.id, amounts.get(i.id)!.minus(cut));
        need = need.minus(cut);
      }
    }
    if (need.gt(0)) return { ok: false, items: [], error: `Không giảm được ${dstr(need)} vì các đợt đã thu; cần lập hoàn tiền hoặc dư có riêng` };
  }
  const items = installments
    .map((i) => ({ id: i.id, seq: i.seq, label: i.label ?? null, due_date: i.due_date, amount: dstr(amounts.get(i.id)!) }))
    .filter((i) => D(i.amount).gt(0) || !installments.length);
  return { ok: true, items, error: null };
}

/** Phân bổ số tiền vào các đợt còn nợ theo FIFO (gợi ý đợt đích khi phân bổ). */
export function suggestInstallmentSplit(items: Pick<InstallmentOut, "id" | "remaining" | "due_date" | "seq">[], amount: DecimalInput): { installment_id: string; amount: string }[] {
  let left = D(amount);
  const out: { installment_id: string; amount: string }[] = [];
  for (const i of sortInstallments(items.map((x) => ({ ...x, amount: x.remaining })))) {
    if (left.lte(0)) break;
    const r = D(i.amount);
    if (r.lte(0)) continue;
    const take = r.gt(left) ? left : r;
    out.push({ installment_id: i.id, amount: dstr(take) });
    left = left.minus(take);
  }
  return out;
}
