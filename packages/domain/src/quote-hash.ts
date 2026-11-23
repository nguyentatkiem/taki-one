/** Chỉ dùng phía máy chủ (node:crypto). */
import { dstr } from "./decimal";
import { hashPayload } from "./hash";
import type { QuoteLineInput } from "./quote";

/** Hash nội dung phiên bản báo giá: duyệt gắn với hash; đổi giá/dòng/điều khoản → hash khác → duyệt cũ hết hiệu lực. */
export function quoteContentHash(v: { currency: string; lines: Pick<QuoteLineInput, "product_id" | "product_version" | "quantity" | "unit_price" | "line_discount_pct" | "line_discount_amount" | "tax_rate">[]; order_discount_pct?: string | null; order_discount_amount?: string | null; valid_until: string | null; payment_terms: string | null; terms: string | null }): string {
  return hashPayload({
    currency: v.currency,
    lines: v.lines.map((l) => ({ p: l.product_id, pv: l.product_version, q: dstr(l.quantity), u: dstr(l.unit_price), dp: l.line_discount_pct ? dstr(l.line_discount_pct) : null, da: l.line_discount_amount ? dstr(l.line_discount_amount) : null, t: l.tax_rate ? dstr(l.tax_rate) : null })),
    odp: v.order_discount_pct ? dstr(v.order_discount_pct) : null,
    oda: v.order_discount_amount ? dstr(v.order_discount_amount) : null,
    valid_until: v.valid_until,
    payment_terms: v.payment_terms ?? null,
    terms: v.terms ?? null
  });
}
