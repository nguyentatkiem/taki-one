/**
 * Bản đọc thanh toán (đặc tả mục 12, AC13-AC15): CRM KHÔNG sửa tiền; chỉ tổng hợp sổ sự kiện từ nguồn có thẩm quyền.
 * - Sự kiện có event_id duy nhất (trùng → không cộng thêm) và aggregate_version.
 * - Trạng thái tính lại từ toàn bộ sổ theo thứ tự version: event đến muộn/sai thứ tự không ghi đè trạng thái mới.
 * - Snapshot có version từ nguồn chuẩn được ưu tiên: đặt lại tổng tại version đó; delta sau đó cộng tiếp.
 * - Tiền thu ròng = thu xác nhận − hoàn xác nhận. Còn phải thu = tổng đơn − thu ròng (theo nguồn tài chính).
 */
import { D, dstr } from "./decimal";

export interface PaymentEventIn {
  event_id: string;
  aggregate_version: number;
  kind: "received" | "refunded" | "snapshot" | "order_total" | "cancelled";
  amount?: string | null;
  gross_received?: string | null;
  refunded?: string | null;
  order_total?: string | null;
  occurred_at: string;
}

export interface PaymentState {
  aggregate_version: number;
  order_total: string | null;
  gross_received: string;
  refunded: string;
  net_received: string;
  outstanding: string | null;
  cancelled: boolean;
  /** Version bị thiếu trong chuỗi (chỉ có delta) → cần đối soát, số liệu đánh dấu chưa đầy đủ. */
  gaps: number[];
  applied: string[];
}

export function foldPaymentLedger(events: PaymentEventIn[]): PaymentState {
  const seen = new Set<string>();
  const ordered = [...events].filter((e) => (seen.has(e.event_id) ? false : (seen.add(e.event_id), true))).sort((a, b) => a.aggregate_version - b.aggregate_version || a.event_id.localeCompare(b.event_id));
  let gross = D(0);
  let refund = D(0);
  let orderTotal: string | null = null;
  let version = 0;
  let cancelled = false;
  const applied: string[] = [];
  let lastSnapshot = -1;
  ordered.forEach((e, i) => {
    if (e.kind === "snapshot") {
      gross = D(e.gross_received ?? "0");
      refund = D(e.refunded ?? "0");
      if (e.order_total) orderTotal = dstr(e.order_total);
      lastSnapshot = i;
    } else if (e.kind === "received") gross = gross.plus(D(e.amount ?? "0"));
    else if (e.kind === "refunded") refund = refund.plus(D(e.amount ?? "0"));
    else if (e.kind === "order_total") orderTotal = dstr(e.amount ?? "0");
    else if (e.kind === "cancelled") cancelled = true;
    version = Math.max(version, e.aggregate_version);
    applied.push(e.event_id);
  });
  // Khoảng trống version tính từ snapshot cuối (trước snapshot đã được nguồn chuẩn chốt)
  const tail = ordered.slice(Math.max(0, lastSnapshot));
  const gaps: number[] = [];
  const startV = lastSnapshot >= 0 ? ordered[lastSnapshot].aggregate_version : 0;
  const versions = new Set(tail.map((e) => e.aggregate_version));
  for (let v = startV + 1; v < version; v++) if (!versions.has(v)) gaps.push(v);
  const net = gross.minus(refund);
  return {
    aggregate_version: version,
    order_total: orderTotal,
    gross_received: dstr(gross),
    refunded: dstr(refund),
    net_received: dstr(net),
    outstanding: orderTotal === null ? null : dstr(D(orderTotal).minus(net)),
    cancelled,
    gaps,
    applied
  };
}

/** Trạng thái hiển thị cho cơ hội thắng: thắng KHÔNG đồng nghĩa đã thu (AC13). */
export function collectionLabel(s: Pick<PaymentState, "order_total" | "net_received"> | null): "not_linked" | "unpaid" | "partial" | "paid" | "overpaid" {
  if (!s || s.order_total === null) return "not_linked";
  const net = D(s.net_received);
  const total = D(s.order_total);
  if (net.lte(0)) return "unpaid";
  if (net.lt(total)) return "partial";
  if (net.eq(total)) return "paid";
  return "overpaid";
}
