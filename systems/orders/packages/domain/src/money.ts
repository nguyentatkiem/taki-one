/**
 * Tính tiền đơn hàng (đặc tả mục 4): decimal ở mọi tầng, làm tròn theo đơn vị tiền tệ, thuế chưa xác định là trạng thái
 * chặn (KHÔNG mặc định 0%). Giảm toàn đơn phân bổ xuống dòng theo phương pháp phần dư lớn nhất (Hamilton):
 * mỗi dòng nhận phần làm tròn xuống tới đơn vị tiền, phần dư còn lại cấp từng đơn vị cho dòng có phần lẻ lớn nhất,
 * hoà thì dòng đứng trước được trước. Quy tắc này ghi ở docs/DECISIONS.md (D04) và cần chủ quy trình duyệt trước production.
 */
import { D, dsum, dstr, type Decimal, type DecimalInput } from "./decimal";

export type Currency = "VND" | "USD";
/** Đơn vị nhỏ nhất dùng để làm tròn tiền. VND: 1 đồng. */
export const CURRENCY_UNIT: Record<Currency, string> = { VND: "1", USD: "0.01" };

export function unitOf(currency: string): Decimal {
  return D(CURRENCY_UNIT[(currency as Currency)] ?? "0.01");
}

/** Làm tròn tiền tới đơn vị tiền tệ, HALF_UP. */
export function roundMoney(v: DecimalInput, currency = "VND"): Decimal {
  const u = unitOf(currency);
  return D(v).div(u).toDecimalPlaces(0, 4 /* ROUND_HALF_UP */).mul(u);
}

/** Trạng thái thuế của dòng: configured (có thuế suất), exempt (không chịu thuế, kế toán xác nhận), unknown (chưa xác định → chặn). */
export type TaxState = "configured" | "exempt" | "unknown";

export interface LineInput {
  key: string;
  quantity: DecimalInput;
  unit_price: DecimalInput;
  /** Giảm trực tiếp trên dòng (số tiền, không âm). */
  line_discount?: DecimalInput | null;
  tax_state: TaxState;
  /** Thuế suất dạng tỉ lệ '0.1' khi configured; null khi unknown. */
  tax_rate?: DecimalInput | null;
}

export interface LineResult {
  key: string;
  gross: string;
  line_discount: string;
  order_discount_share: string;
  net: string;
  tax_state: TaxState;
  tax_rate: string | null;
  tax_amount: string | null;
  total: string | null;
}

export interface OrderTotals {
  lines: LineResult[];
  subtotal_gross: string;
  discount_total: string;
  subtotal: string;
  tax_total: string | null;
  fees_total: string;
  total: string | null;
  tax_complete: boolean;
  /** Lý do chưa xác nhận được (thuế thiếu, giảm vượt giá trị...). Rỗng = đủ điều kiện tổng. */
  blockers: { code: string; message: string; line_key?: string }[];
}

/**
 * Phân bổ số tiền `amount` cho các trọng số theo phần dư lớn nhất. Tổng phần chia luôn bằng đúng `amount` (tới đơn vị tiền).
 * Trọng số âm hoặc tổng trọng số 0 → chia đều theo thứ tự.
 */
export function allocateByLargestRemainder(amount: DecimalInput, weights: DecimalInput[], currency = "VND"): Decimal[] {
  const unit = unitOf(currency);
  const total = roundMoney(amount, currency);
  const n = weights.length;
  if (!n) return [];
  const w = weights.map((x) => (D(x).isNegative() ? D(0) : D(x)));
  const sw = dsum(w);
  const exact = sw.isZero() ? w.map(() => total.div(n)) : w.map((x) => total.mul(x).div(sw));
  const floors = exact.map((x) => x.div(unit).floor().mul(unit));
  let rest = total.minus(dsum(floors)).div(unit).round().toNumber();
  const order = exact
    .map((x, i) => ({ i, frac: x.minus(floors[i]) }))
    .sort((a, b) => (b.frac.cmp(a.frac) !== 0 ? b.frac.cmp(a.frac) : a.i - b.i));
  const out = [...floors];
  for (let k = 0; rest > 0 && k < order.length * 2; k++, rest--) out[order[k % order.length].i] = out[order[k % order.length].i].plus(unit);
  return out;
}

/** Tính tổng đơn: dòng → giảm dòng → phân bổ giảm toàn đơn → thuế từng dòng → tổng. */
export function calculateOrder(input: { currency: string; lines: LineInput[]; order_discount?: DecimalInput | null; fees?: DecimalInput[] }): OrderTotals {
  const cur = input.currency;
  const blockers: OrderTotals["blockers"] = [];
  const pre = input.lines.map((l) => {
    const qty = D(l.quantity);
    if (qty.lte(0)) blockers.push({ code: "QUANTITY_INVALID", message: `Dòng ${l.key}: số lượng phải lớn hơn 0`, line_key: l.key });
    if (D(l.unit_price).isNegative()) blockers.push({ code: "PRICE_INVALID", message: `Dòng ${l.key}: đơn giá không được âm`, line_key: l.key });
    const gross = roundMoney(qty.mul(D(l.unit_price)), cur);
    const ld = roundMoney(D(l.line_discount ?? 0), cur);
    if (ld.isNegative() || ld.gt(gross)) blockers.push({ code: "DISCOUNT_INVALID", message: `Dòng ${l.key}: giảm giá vượt giá trị dòng`, line_key: l.key });
    return { l, gross, ld, afterLine: gross.minus(ld) };
  });
  const od = roundMoney(D(input.order_discount ?? 0), cur);
  const baseSum = dsum(pre.map((p) => p.afterLine));
  if (od.isNegative() || od.gt(baseSum)) blockers.push({ code: "DISCOUNT_INVALID", message: "Giảm toàn đơn vượt tổng giá trị dòng" });
  const shares = allocateByLargestRemainder(od.gt(baseSum) ? baseSum : od, pre.map((p) => p.afterLine), cur);
  let taxComplete = true;
  const lines: LineResult[] = pre.map((p, i) => {
    const net = p.afterLine.minus(shares[i] ?? 0);
    let tax: Decimal | null = null;
    let rate: string | null = null;
    if (p.l.tax_state === "unknown") {
      taxComplete = false;
      blockers.push({ code: "TAX_NOT_CONFIGURED", message: `Dòng ${p.l.key}: thuế chưa được kế toán xác định`, line_key: p.l.key });
    } else if (p.l.tax_state === "exempt") {
      tax = D(0);
      rate = null;
    } else {
      if (p.l.tax_rate === null || p.l.tax_rate === undefined) {
        taxComplete = false;
        blockers.push({ code: "TAX_NOT_CONFIGURED", message: `Dòng ${p.l.key}: thiếu thuế suất`, line_key: p.l.key });
      } else {
        rate = dstr(p.l.tax_rate);
        tax = roundMoney(net.mul(D(p.l.tax_rate)), cur);
      }
    }
    return {
      key: p.l.key,
      gross: dstr(p.gross),
      line_discount: dstr(p.ld),
      order_discount_share: dstr(shares[i] ?? 0),
      net: dstr(net),
      tax_state: p.l.tax_state,
      tax_rate: rate,
      tax_amount: tax === null ? null : dstr(tax),
      total: tax === null ? null : dstr(net.plus(tax))
    };
  });
  const subtotalGross = dsum(pre.map((p) => p.gross));
  const discountTotal = dsum(pre.map((p) => p.ld)).plus(dsum(shares));
  const subtotal = dsum(lines.map((l) => l.net));
  const fees = roundMoney(dsum(input.fees ?? []), cur);
  const taxTotal = taxComplete ? dsum(lines.map((l) => l.tax_amount ?? 0)) : null;
  return {
    lines,
    subtotal_gross: dstr(subtotalGross),
    discount_total: dstr(discountTotal),
    subtotal: dstr(subtotal),
    tax_total: taxTotal === null ? null : dstr(taxTotal),
    fees_total: dstr(fees),
    total: taxTotal === null ? null : dstr(subtotal.plus(taxTotal).plus(fees)),
    tax_complete: taxComplete,
    blockers
  };
}

/** Kiểm tra bất biến: tổng các dòng + phí = tổng đơn (đặc tả mục 14). */
export function totalsReconcile(t: OrderTotals): boolean {
  if (t.total === null) return true;
  return dsum(t.lines.map((l) => l.total ?? 0)).plus(D(t.fees_total)).eq(D(t.total));
}
