/**
 * Tính báo giá (đặc tả mục 11). Toàn bộ dùng Decimal; VND làm tròn tới đồng (half up) ở từng dòng rồi cộng dồn để
 * tổng luôn khớp danh sách dòng.
 *
 * Thứ tự giảm (cố định, tránh giảm hai lần ngoài ý muốn):
 *   1. Trước giảm (subtotal) = Σ số lượng × đơn giá
 *   2. Giảm theo dòng (phần trăm HOẶC số tiền, không cả hai) → giá dòng sau giảm dòng
 *   3. Giảm toàn đơn (phần trăm HOẶC số tiền) tính trên tổng sau giảm dòng, phân bổ về các dòng theo tỷ lệ (phần dư dồn dòng cuối)
 *   4. Giá sau giảm trước thuế = trước giảm − tổng giảm hợp lệ
 *   5. Thuế theo cấu hình từng dòng; một dòng chưa cấu hình thuế → tax_state = not_configured, thuế và tổng thanh toán để trống (null)
 *   6. Tổng thanh toán = giá sau giảm trước thuế + thuế
 */
import { D, dsum, roundTo, dstr, type Decimal } from "./decimal";

export const CURRENCY_UNIT: Record<string, string> = { VND: "1", USD: "0.01", EUR: "0.01" };

export interface QuoteLineInput {
  product_id: string;
  product_version: number;
  product_name: string;
  quantity: string;
  unit_price: string;
  line_discount_pct?: string | null;
  line_discount_amount?: string | null;
  /** Thuế suất dạng phần trăm ('10'); null + tax_configured=false là chưa cấu hình. */
  tax_rate: string | null;
  tax_configured: boolean;
}

export interface QuoteInput {
  currency: string;
  lines: QuoteLineInput[];
  order_discount_pct?: string | null;
  order_discount_amount?: string | null;
}

export interface QuoteLineResult {
  line_no: number;
  product_id: string;
  product_version: number;
  product_name: string;
  quantity: string;
  unit_price: string;
  line_subtotal: string;
  line_discount: string;
  order_discount_alloc: string;
  line_net: string;
  tax_rate: string | null;
  tax_state: "configured" | "not_configured";
  line_tax: string | null;
}

export interface QuoteResult {
  currency: string;
  lines: QuoteLineResult[];
  subtotal: string;
  line_discount_total: string;
  order_discount_total: string;
  discount_total: string;
  /** Tổng giảm / trước giảm × 100, 2 chữ số. null khi trước giảm = 0. */
  discount_pct: string | null;
  net_before_tax: string;
  tax_state: "configured" | "not_configured";
  tax_amount: string | null;
  total: string | null;
  errors: Record<string, string>;
}

function pct(v: string | null | undefined): Decimal | null {
  if (v === null || v === undefined || v === "") return null;
  return D(v);
}

export function calculateQuote(input: QuoteInput): QuoteResult {
  const unit = CURRENCY_UNIT[input.currency] ?? "0.01";
  const r = (x: Decimal) => roundTo(x, unit);
  const errors: Record<string, string> = {};
  if (!input.lines.length) errors.lines = "Báo giá cần ít nhất một dòng hàng";

  const step1 = input.lines.map((l, i) => {
    const qty = D(l.quantity);
    const price = D(l.unit_price);
    if (qty.lte(0)) errors[`lines.${i}.quantity`] = "Số lượng phải lớn hơn 0";
    if (price.lt(0)) errors[`lines.${i}.unit_price`] = "Đơn giá không âm";
    const sub = r(qty.mul(price));
    const dp = pct(l.line_discount_pct);
    const da = pct(l.line_discount_amount);
    if (dp && da) errors[`lines.${i}.discount`] = "Chỉ chọn giảm theo phần trăm hoặc số tiền cho một dòng";
    let disc = D(0);
    if (dp) {
      if (dp.lt(0) || dp.gt(100)) errors[`lines.${i}.line_discount_pct`] = "Phần trăm giảm từ 0 đến 100";
      else disc = r(sub.mul(dp).div(100));
    } else if (da) {
      if (da.lt(0) || da.gt(sub)) errors[`lines.${i}.line_discount_amount`] = "Số tiền giảm không vượt giá trị dòng";
      else disc = r(da);
    }
    return { l, i, sub, disc, afterLine: sub.minus(disc) };
  });

  const afterLineTotal = dsum(step1.map((x) => x.afterLine));
  const op = pct(input.order_discount_pct);
  const oa = pct(input.order_discount_amount);
  if (op && oa) errors.order_discount = "Chỉ chọn giảm toàn đơn theo phần trăm hoặc số tiền";
  let orderDisc = D(0);
  if (op) {
    if (op.lt(0) || op.gt(100)) errors.order_discount_pct = "Phần trăm giảm từ 0 đến 100";
    else orderDisc = r(afterLineTotal.mul(op).div(100));
  } else if (oa) {
    if (oa.lt(0) || oa.gt(afterLineTotal)) errors.order_discount_amount = "Số tiền giảm toàn đơn không vượt tổng sau giảm dòng";
    else orderDisc = r(oa);
  }

  // Phân bổ giảm toàn đơn theo tỷ lệ giá trị dòng sau giảm dòng; phần dư làm tròn dồn về dòng cuối có giá trị
  const allocs: Decimal[] = step1.map(() => D(0));
  if (orderDisc.gt(0) && afterLineTotal.gt(0)) {
    let used = D(0);
    const lastIdx = step1.reduce((acc, x, i) => (x.afterLine.gt(0) ? i : acc), -1);
    step1.forEach((x, i) => {
      if (i === lastIdx) return;
      const a = r(orderDisc.mul(x.afterLine).div(afterLineTotal));
      allocs[i] = a;
      used = used.plus(a);
    });
    if (lastIdx >= 0) allocs[lastIdx] = orderDisc.minus(used);
  }

  let taxConfigured = true;
  const lines: QuoteLineResult[] = step1.map((x, i) => {
    const net = x.afterLine.minus(allocs[i]);
    const configured = x.l.tax_configured && x.l.tax_rate !== null && x.l.tax_rate !== undefined;
    if (!configured) taxConfigured = false;
    const tax = configured ? r(net.mul(D(x.l.tax_rate!)).div(100)) : null;
    return {
      line_no: i + 1,
      product_id: x.l.product_id,
      product_version: x.l.product_version,
      product_name: x.l.product_name,
      quantity: dstr(x.l.quantity),
      unit_price: dstr(x.l.unit_price),
      line_subtotal: dstr(x.sub),
      line_discount: dstr(x.disc),
      order_discount_alloc: dstr(allocs[i]),
      line_net: dstr(net),
      tax_rate: configured ? dstr(x.l.tax_rate!) : null,
      tax_state: configured ? "configured" : "not_configured",
      line_tax: tax ? dstr(tax) : null
    };
  });

  const subtotal = dsum(step1.map((x) => x.sub));
  const lineDisc = dsum(step1.map((x) => x.disc));
  const discount = lineDisc.plus(orderDisc);
  const net = subtotal.minus(discount);
  const taxAmount = taxConfigured ? dsum(lines.map((l) => l.line_tax ?? "0")) : null;
  return {
    currency: input.currency,
    lines,
    subtotal: dstr(subtotal),
    line_discount_total: dstr(lineDisc),
    order_discount_total: dstr(orderDisc),
    discount_total: dstr(discount),
    discount_pct: subtotal.gt(0) ? dstr(discount.mul(100).div(subtotal).toDecimalPlaces(2)) : null,
    net_before_tax: dstr(net),
    tax_state: taxConfigured ? "configured" : "not_configured",
    tax_amount: taxAmount ? dstr(taxAmount) : null,
    total: taxAmount ? dstr(net.plus(taxAmount)) : null,
    errors
  };
}

/** Hạn mức giảm giá (cấu hình, có phiên bản). Ví dụ đặc tả: ≤5% sales tự quyết; >5% trưởng nhóm; >15% giám đốc. */
export interface DiscountTier { max_pct: string; approver: "none" | "team_lead" | "sales_director" }

export const DEFAULT_DISCOUNT_TIERS: DiscountTier[] = [
  { max_pct: "5", approver: "none" },
  { max_pct: "15", approver: "team_lead" },
  { max_pct: "100", approver: "sales_director" }
];

export function approvalTierFor(discountPct: string | null, tiers: DiscountTier[] = DEFAULT_DISCOUNT_TIERS): DiscountTier["approver"] {
  const p = D(discountPct ?? "0");
  const sorted = [...tiers].sort((a, b) => D(a.max_pct).cmp(D(b.max_pct)));
  for (const t of sorted) if (p.lte(D(t.max_pct))) return t.approver;
  return "sales_director";
}
