/**
 * Nhãn tiếng Việt cho trạng thái (đặc tả mục 15). Máy trạng thái ở @taki/domain (state.ts).
 * Màu luôn đi kèm chữ (không truyền ý chỉ bằng màu). Bucket sổ và trạng thái lệnh chi là hai trục khác nhau.
 */
export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "pending" | "ai";
export type Labelled = Record<string, { label: string; tone: Tone }>;

export const PARTNER_KIND: Labelled = {
  company: { label: "Đối tác doanh nghiệp", tone: "info" },
  collaborator: { label: "Cộng tác viên", tone: "neutral" },
  affiliate: { label: "Affiliate", tone: "neutral" }
};

export const PARTNER_STATUS: Labelled = {
  active: { label: "Hoạt động", tone: "success" },
  pending: { label: "Chờ kích hoạt", tone: "pending" },
  suspended: { label: "Tạm khoá", tone: "warning" },
  terminated: { label: "Đã chấm dứt", tone: "neutral" }
};

export const APPLICATION_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  submitted: { label: "Chờ thẩm định", tone: "pending" },
  needs_info: { label: "Cần bổ sung", tone: "warning" },
  approved: { label: "Đã duyệt hồ sơ", tone: "success" },
  rejected: { label: "Từ chối", tone: "danger" }
};

export const MEMBERSHIP_STATE: Labelled = {
  invited: { label: "Đã mời", tone: "neutral" },
  pending: { label: "Chờ điều kiện", tone: "pending" },
  active: { label: "Hoạt động", tone: "success" },
  suspended: { label: "Tạm khoá", tone: "warning" },
  terminated: { label: "Đã chấm dứt", tone: "neutral" }
};

export const POLICY_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  review: { label: "Chờ duyệt", tone: "pending" },
  scheduled: { label: "Đã lên lịch", tone: "info" },
  active: { label: "Hiệu lực", tone: "success" },
  retired: { label: "Hết hiệu lực", tone: "neutral" },
  rejected: { label: "Bị từ chối", tone: "danger" }
};

export const PROGRAM_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  active: { label: "Đang chạy", tone: "success" },
  paused: { label: "Tạm dừng", tone: "warning" },
  ended: { label: "Đã kết thúc", tone: "neutral" }
};

export const ATTRIBUTION_STATE: Labelled = {
  unresolved: { label: "Chưa xác định", tone: "neutral" },
  locked: { label: "Đã khoá", tone: "success" },
  none: { label: "Không attribution", tone: "neutral" },
  pending_review: { label: "Chờ xem xét", tone: "pending" },
  risk_review: { label: "Kiểm tra rủi ro", tone: "warning" }
};

export const ATTRIBUTION_RULE: Labelled = {
  accepted_protected_lead: { label: "Lead được bảo vệ", tone: "info" },
  valid_coupon: { label: "Coupon hợp lệ", tone: "info" },
  last_eligible_click: { label: "Click hợp lệ gần nhất", tone: "info" },
  manual: { label: "Quyết định thủ công", tone: "info" },
  none: { label: "Không có bằng chứng đủ", tone: "neutral" }
};

/** Trạng thái hoa hồng của một dòng (đặc tả mục 15: PendingData / Risk → Holding → Available). */
export const COMMISSION_STATE: Labelled = {
  pending_data: { label: "Chờ dữ liệu", tone: "warning" },
  risk: { label: "Đang kiểm tra rủi ro", tone: "warning" },
  not_collected: { label: "Chưa thu", tone: "neutral" },
  holding: { label: "Đang giữ", tone: "pending" },
  available: { label: "Khả dụng", tone: "success" },
  reserved: { label: "Đã giữ cho lệnh chi", tone: "info" },
  paid: { label: "Đã chi", tone: "success" },
  none: { label: "Không phát sinh", tone: "neutral" },
  cancelled: { label: "Huỷ", tone: "neutral" }
};

export const LEDGER_TYPE: Labelled = {
  Earn: { label: "Ghi nhận", tone: "success" },
  Reverse: { label: "Đảo", tone: "danger" },
  Release: { label: "Giải phóng", tone: "info" },
  Reserve: { label: "Giữ cho lệnh chi", tone: "info" },
  Unreserve: { label: "Bỏ giữ", tone: "neutral" },
  Settle: { label: "Tất toán", tone: "success" },
  Recover: { label: "Phải thu hồi", tone: "warning" }
};

export const BUCKET: Labelled = {
  Holding: { label: "Đang giữ", tone: "pending" },
  Available: { label: "Khả dụng", tone: "success" },
  Reserved: { label: "Đã giữ cho lệnh chi", tone: "info" },
  Paid: { label: "Đã chi", tone: "success" },
  Recoverable: { label: "Phải thu hồi", tone: "warning" }
};

export const LEAD_STATE: Labelled = {
  submitted: { label: "Đã tiếp nhận", tone: "pending" },
  accepted: { label: "CRM chấp nhận", tone: "success" },
  needs_review: { label: "Cần kiểm tra", tone: "warning" },
  rejected: { label: "Không đủ điều kiện", tone: "neutral" },
  expired: { label: "Hết bảo vệ", tone: "neutral" }
};

/** Kết quả đối tác được thấy khi gửi lead (AC14: không lộ owner hay hồ sơ khách). */
export const LEAD_PUBLIC_RESULT: Labelled = {
  receivable: { label: "Có thể tiếp nhận", tone: "success" },
  needs_check: { label: "Cần kiểm tra", tone: "warning" },
  ineligible: { label: "Không đủ điều kiện", tone: "neutral" }
};

export const PERIOD_STATE: Labelled = {
  open: { label: "Đang mở", tone: "info" },
  closing: { label: "Đang chốt", tone: "pending" },
  finalized: { label: "Đã chốt", tone: "success" }
};

export const STATEMENT_STATE: Labelled = {
  draft: { label: "Dự thảo", tone: "neutral" },
  issued: { label: "Đã phát hành, chờ phản hồi", tone: "pending" },
  disputed: { label: "Có khiếu nại", tone: "warning" },
  accepted: { label: "Đối tác xác nhận", tone: "success" },
  finalized: { label: "Đã chốt", tone: "success" },
  superseded: { label: "Đã thay bằng bản mới", tone: "neutral" }
};

export const DISPUTE_STATE: Labelled = {
  open: { label: "Mới", tone: "pending" },
  investigating: { label: "Đang xử lý", tone: "info" },
  resolved: { label: "Đã kết luận", tone: "success" },
  rejected: { label: "Không chấp nhận", tone: "neutral" }
};

export const DISPUTE_CATEGORY: Labelled = {
  missing_order: { label: "Thiếu đơn", tone: "neutral" },
  attribution: { label: "Sai người ghi nhận", tone: "neutral" },
  rate: { label: "Sai tỷ lệ", tone: "neutral" },
  refund: { label: "Hoàn sai", tone: "neutral" },
  payout: { label: "Chưa nhận tiền", tone: "neutral" }
};

export const ADJUSTMENT_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  pending: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt, đã ghi bút toán bù", tone: "success" },
  rejected: { label: "Từ chối", tone: "neutral" }
};

export const BATCH_STATE: Labelled = {
  draft: { label: "Nháp, chưa giữ số dư", tone: "neutral" },
  ready: { label: "Đủ điều kiện", tone: "info" },
  in_review: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt", tone: "success" },
  sending: { label: "Đang gửi App 05", tone: "info" },
  closed: { label: "Đã đóng", tone: "success" },
  exception: { label: "Ngoại lệ", tone: "danger" },
  rejected: { label: "Bị từ chối", tone: "neutral" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const PAYOUT_LINE_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  reserved: { label: "Đã giữ", tone: "info" },
  sent: { label: "Đã gửi", tone: "info" },
  processing: { label: "Đang xử lý", tone: "pending" },
  succeeded: { label: "Thành công đã xác minh", tone: "success" },
  failed: { label: "Thất bại chắc chắn", tone: "danger" },
  unknown: { label: "Chưa rõ kết quả", tone: "warning" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const PROFILE_STATE: Labelled = {
  verified: { label: "Đã xác minh", tone: "success" },
  pending_verification: { label: "Chờ xác minh độc lập", tone: "pending" },
  rejected: { label: "Từ chối", tone: "danger" },
  superseded: { label: "Đã thay thế", tone: "neutral" }
};

export const RISK_STATE: Labelled = {
  open: { label: "Mới", tone: "pending" },
  investigating: { label: "Đang kiểm tra", tone: "info" },
  resolved: { label: "Đã giải toả", tone: "success" },
  rejected: { label: "Xác nhận vi phạm", tone: "danger" }
};

export const ASSET_STATE: Labelled = {
  active: { label: "Còn hiệu lực", tone: "success" },
  expired: { label: "Hết hạn", tone: "neutral" },
  revoked: { label: "Đã thu hồi", tone: "danger" }
};

export const LINK_STATE: Labelled = {
  active: { label: "Đang dùng", tone: "success" },
  expired: { label: "Hết hạn", tone: "neutral" },
  blocked: { label: "Bị khoá theo membership", tone: "warning" }
};

export const SOURCE_EVENT_STATUS: Labelled = {
  processed: { label: "Đã xử lý", tone: "success" },
  duplicate: { label: "Trùng (bỏ qua)", tone: "neutral" },
  waiting_predecessor: { label: "Chờ sự kiện trước", tone: "warning" },
  pending_data: { label: "Thiếu dữ liệu", tone: "warning" },
  rejected: { label: "Từ chối", tone: "danger" },
  exception: { label: "Ngoại lệ cần xác minh", tone: "danger" }
};

export const CONNECTOR_STATUS: Labelled = {
  not_connected: { label: "Chưa kết nối", tone: "neutral" },
  sandbox: { label: "Mô phỏng", tone: "info" },
  connected: { label: "Đã kết nối", tone: "success" },
  degraded: { label: "Chậm / lỗi một phần", tone: "warning" },
  error: { label: "Lỗi", tone: "danger" },
  paused: { label: "Tạm dừng", tone: "warning" }
};

export const APPROVAL_STATE: Labelled = {
  pending: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt", tone: "success" },
  rejected: { label: "Từ chối", tone: "danger" },
  stale: { label: "Hết hiệu lực (nội dung đã đổi)", tone: "warning" },
  withdrawn: { label: "Đã rút", tone: "neutral" }
};

export function labelOf(map: Labelled, key: string | null | undefined): string {
  if (!key) return "Chưa có";
  return map[key]?.label ?? key;
}

export type NotificationCategory = "application" | "policy" | "lead" | "attribution" | "commission" | "statement" | "dispute" | "payout" | "risk" | "asset" | "system";

/** Nhãn gộp cho StateBadge (design-system): khoá trạng thái → nhãn tiếng Việt. */
export const STATE_LABELS: Record<string, string> = Object.fromEntries(
  [PARTNER_STATUS, APPLICATION_STATE, MEMBERSHIP_STATE, POLICY_STATE, PROGRAM_STATE, ATTRIBUTION_STATE, COMMISSION_STATE, LEAD_STATE, PERIOD_STATE, STATEMENT_STATE, DISPUTE_STATE, ADJUSTMENT_STATE, BATCH_STATE, PAYOUT_LINE_STATE, PROFILE_STATE, RISK_STATE, ASSET_STATE, LINK_STATE, SOURCE_EVENT_STATUS, CONNECTOR_STATUS, APPROVAL_STATE]
    .flatMap((m) => Object.entries(m).map(([k, v]) => [k, v.label] as const))
);
