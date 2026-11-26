/**
 * Nhãn tiếng Việt cho trạng thái (đặc tả mục 19). Máy trạng thái ở @taki/domain (state.ts).
 * Bốn trục độc lập của một giao dịch: thương mại (đơn), pháp lý (hợp đồng), tài chính (thanh toán), thực hiện (bàn giao).
 * Không gộp thành một nhãn "Hoàn tất" (M35).
 */
export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "pending" | "ai";

export const ORDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_approval: { label: "Chờ duyệt", tone: "pending" },
  confirmed: { label: "Đã xác nhận", tone: "info" },
  closed: { label: "Đã đóng", tone: "success" },
  cancelled: { label: "Đã huỷ", tone: "danger" }
};

/** Trục pháp lý (hợp đồng). "Đã ký đủ" khác "Đang hiệu lực" (effective là trường riêng). */
export const CONTRACT_STATUS: Record<string, { label: string; tone: Tone }> = {
  not_required: { label: "Không cần hợp đồng riêng", tone: "neutral" },
  none: { label: "Chưa có hợp đồng", tone: "warning" },
  draft: { label: "Nháp", tone: "neutral" },
  pending_approval: { label: "Chờ duyệt", tone: "pending" },
  changes_requested: { label: "Cần sửa", tone: "warning" },
  approved: { label: "Được duyệt", tone: "info" },
  signing: { label: "Đang ký", tone: "pending" },
  signed: { label: "Đã ký đủ", tone: "success" },
  rejected: { label: "Bị từ chối ký", tone: "danger" },
  expired: { label: "Hết hạn ký", tone: "danger" },
  revoked: { label: "Đã thu hồi", tone: "danger" },
  superseded: { label: "Đã thay thế", tone: "neutral" }
};

export const EFFECTIVE_STATUS: Record<string, { label: string; tone: Tone }> = {
  not_effective: { label: "Chưa hiệu lực", tone: "neutral" },
  pending_conditions: { label: "Chờ điều kiện hiệu lực", tone: "pending" },
  effective: { label: "Đang hiệu lực", tone: "success" },
  terminated: { label: "Đã chấm dứt", tone: "danger" }
};

/** Trục tài chính: tính từ nghĩa vụ và phân bổ đã xác nhận, KHÔNG sửa tay. */
export const PAYMENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  no_obligation: { label: "Không có nghĩa vụ", tone: "neutral" },
  unpaid: { label: "Chưa thu", tone: "warning" },
  partial: { label: "Thu một phần", tone: "pending" },
  paid: { label: "Thu đủ", tone: "success" },
  credit: { label: "Dư có", tone: "info" }
};

export const FULFILLMENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  not_eligible: { label: "Chưa đủ điều kiện", tone: "warning" },
  ready: { label: "Sẵn sàng", tone: "info" },
  sent: { label: "Đã gửi", tone: "pending" },
  unknown: { label: "Chưa rõ kết quả", tone: "warning" },
  accepted: { label: "Đã tiếp nhận", tone: "info" },
  in_progress: { label: "Đang thực hiện", tone: "info" },
  completed: { label: "Hoàn tất", tone: "success" },
  failed: { label: "Lỗi bàn giao", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const RECEIPT_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending_verification: { label: "Chờ kiểm tra", tone: "pending" },
  confirmed: { label: "Đã xác nhận", tone: "success" },
  reversed: { label: "Đã đảo", tone: "danger" },
  rejected: { label: "Đã loại (không phải giao dịch thật)", tone: "neutral" }
};

export const PAYMENT_REQUEST_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Nháp", tone: "neutral" },
  active: { label: "Đang hiệu lực", tone: "info" },
  fulfilled: { label: "Đã thanh toán", tone: "success" },
  expired: { label: "Hết hạn", tone: "neutral" },
  revoked: { label: "Đã thu hồi", tone: "danger" },
  superseded: { label: "Đã thay thế", tone: "neutral" }
};

export const APPROVAL_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt", tone: "success" },
  rejected: { label: "Từ chối", tone: "danger" },
  changes_requested: { label: "Yêu cầu sửa", tone: "warning" },
  expired: { label: "Hết hiệu lực", tone: "neutral" },
  withdrawn: { label: "Đã rút", tone: "neutral" }
};

export const REFUND_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_approval: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt, chưa hoàn", tone: "info" },
  processing: { label: "Đang xử lý", tone: "pending" },
  unknown: { label: "Chưa rõ kết quả", tone: "warning" },
  succeeded: { label: "Đã hoàn", tone: "success" },
  failed: { label: "Hoàn thất bại", tone: "danger" },
  rejected: { label: "Từ chối", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const ALLOCATION_STATUS: Record<string, { label: string; tone: Tone }> = {
  proposed: { label: "Đề xuất, chờ duyệt", tone: "pending" },
  posted: { label: "Đã ghi", tone: "success" },
  rejected: { label: "Bị từ chối", tone: "danger" }
};

export const DISPUTE_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Đang mở", tone: "warning" },
  reviewing: { label: "Đang xem xét", tone: "pending" },
  resolved_customer: { label: "Giải quyết cho khách", tone: "info" },
  resolved_merchant: { label: "Giải quyết cho doanh nghiệp", tone: "success" },
  chargeback: { label: "Bị hoàn thanh toán", tone: "danger" },
  closed: { label: "Đã đóng", tone: "neutral" }
};

export const INVOICE_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Nháp", tone: "neutral" },
  needs_info: { label: "Cần bổ sung thông tin", tone: "warning" },
  pending_accounting: { label: "Chờ kế toán", tone: "pending" },
  submitted: { label: "Đã gửi nhà cung cấp", tone: "pending" },
  unknown: { label: "Chưa rõ kết quả", tone: "warning" },
  issued: { label: "Đã phát hành (từ nguồn)", tone: "success" },
  failed: { label: "Phát hành lỗi", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const CONNECTOR_STATUS: Record<string, { label: string; tone: Tone }> = {
  not_connected: { label: "Chưa kết nối", tone: "neutral" },
  sandbox: { label: "Mô phỏng (sandbox)", tone: "pending" },
  connected: { label: "Đã kết nối", tone: "success" },
  degraded: { label: "Suy giảm", tone: "warning" },
  error: { label: "Lỗi", tone: "danger" }
};

export const AGING_BUCKETS = [
  { key: "not_due", label: "Chưa đến hạn" },
  { key: "d1_7", label: "Quá hạn 1–7 ngày" },
  { key: "d8_30", label: "Quá hạn 8–30 ngày" },
  { key: "d31_60", label: "Quá hạn 31–60 ngày" },
  { key: "d60p", label: "Quá hạn trên 60 ngày" },
  { key: "no_due", label: "Chưa xác định hạn" }
] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number]["key"];

export const STATE_LABELS: Record<string, string> = Object.fromEntries(
  [ORDER_STATUS, CONTRACT_STATUS, PAYMENT_STATUS, FULFILLMENT_STATUS, RECEIPT_STATUS, REFUND_STATUS, APPROVAL_STATUS, INVOICE_STATUS].flatMap((m) => Object.entries(m).map(([k, v]) => [k, v.label]))
);

export const NOTIFICATION_CATEGORIES = { approval: "Phê duyệt", money: "Tiền", contract: "Hợp đồng", fulfillment: "Bàn giao", system: "Hệ thống" } as const;
export type NotificationCategory = keyof typeof NOTIFICATION_CATEGORIES;
