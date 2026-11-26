/** Enum nghiệp vụ, version hoá theo ENUM_VERSION. Đổi nghĩa phải tăng version. */
export const ENUM_VERSION = 1;

export const PLATFORMS = ["meta", "tiktok", "google"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_LABEL: Record<Platform, string> = { meta: "Meta", tiktok: "TikTok", google: "Google" };

/** Cấu trúc gốc của từng nền tảng: UI chung tên trung tính, detail hiện cấu trúc gốc. */
export const PLATFORM_HIERARCHY: Record<Platform, string[]> = {
  meta: ["Tài khoản", "Chiến dịch", "Nhóm quảng cáo (ad set)", "Quảng cáo", "Creative"],
  tiktok: ["Tài khoản", "Chiến dịch", "Nhóm quảng cáo (ad group)", "Quảng cáo"],
  google: ["Customer", "Chiến dịch", "Nhóm quảng cáo / asset group", "Quảng cáo / asset"]
};

export const CAPABILITY_KEYS = [
  "read_insights",
  "read_entities",
  "create_campaign",
  "update_budget",
  "pause_entity",
  "create_creative",
  "upload_conversion",
  "manage_rules",
  "retrieve_recommendations"
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];
export type CapabilityState = "supported" | "unsupported" | "requires_access" | "unknown";
export const CAPABILITY_LABEL: Record<CapabilityKey, string> = {
  read_insights: "Đọc số liệu",
  read_entities: "Đọc cấu trúc",
  create_campaign: "Tạo chiến dịch",
  update_budget: "Đổi ngân sách",
  pause_entity: "Tạm dừng",
  create_creative: "Tạo mẫu",
  upload_conversion: "Gửi chuyển đổi",
  manage_rules: "Quy tắc nền tảng",
  retrieve_recommendations: "Đề xuất nền tảng"
};

export type ConnectionState = "healthy" | "expired" | "read_only" | "revoked" | "error" | "pending";
export const CONNECTION_STATE_LABEL: Record<ConnectionState, string> = {
  healthy: "Hoạt động",
  expired: "Token hết hạn",
  read_only: "Chỉ đọc",
  revoked: "Đã thu hồi",
  error: "Lỗi kết nối",
  pending: "Đang kết nối"
};

export type AutonomyLevel = "observation" | "recommend" | "bounded" | "portfolio";
export const AUTONOMY_LABEL: Record<AutonomyLevel, string> = {
  observation: "Quan sát",
  recommend: "Đề xuất",
  bounded: "Tự động trong hạn mức",
  portfolio: "Điều phối danh mục"
};

export type ProposalState =
  | "draft" | "evaluated" | "awaiting_approval" | "approved" | "scheduled" | "executing" | "verified"
  | "rejected" | "expired" | "cancelled" | "failed" | "partial" | "blocked";
export const PROPOSAL_STATE_LABEL: Record<ProposalState, string> = {
  draft: "Nháp",
  evaluated: "Đã đánh giá",
  awaiting_approval: "Chờ duyệt",
  approved: "Đã duyệt",
  scheduled: "Đã xếp lịch",
  executing: "Đang thực thi",
  verified: "Đã xác minh",
  rejected: "Đã từ chối",
  expired: "Hết hạn",
  cancelled: "Đã huỷ",
  failed: "Thất bại",
  partial: "Thành công một phần",
  blocked: "Bị chặn"
};

export type OperationState = "QUEUED" | "SUBMITTED" | "RECONCILING" | "VERIFIED" | "UNKNOWN" | "FAILED" | "BLOCKED" | "PENDING_REVIEW" | "MANUAL_REVIEW" | "CANCELLED";
export const OPERATION_STATE_LABEL: Record<OperationState, string> = {
  QUEUED: "Trong hàng đợi",
  SUBMITTED: "Đã gửi, chờ xác minh",
  RECONCILING: "Đang đối soát",
  VERIFIED: "Đã xác minh",
  UNKNOWN: "Chưa rõ kết quả",
  FAILED: "Thất bại",
  BLOCKED: "Bị chặn",
  PENDING_REVIEW: "Chờ nền tảng xét duyệt",
  MANUAL_REVIEW: "Cần kiểm tra thủ công",
  CANCELLED: "Đã huỷ"
};

export type AlertState = "open" | "acknowledged" | "investigating" | "resolved" | "snoozed";
export const ALERT_STATE_LABEL: Record<AlertState, string> = {
  open: "Mới",
  acknowledged: "Đã nhận",
  investigating: "Đang xử lý",
  resolved: "Đã xử lý",
  snoozed: "Tạm ẩn"
};
export type AlertCategory = "data" | "connection" | "spend" | "performance" | "content" | "capacity";
export const ALERT_CATEGORY_LABEL: Record<AlertCategory, string> = {
  data: "Dữ liệu",
  connection: "Kết nối",
  spend: "Chi tiêu",
  performance: "Hiệu quả",
  content: "Nội dung",
  capacity: "Công suất"
};
export type Severity = "P1" | "P2" | "P3";

export type GoalPlanState = "draft" | "validated" | "approved" | "active" | "closed" | "superseded";
export const GOAL_STATE_LABEL: Record<GoalPlanState, string> = {
  draft: "Nháp",
  validated: "Đã kiểm tra",
  approved: "Đã duyệt",
  active: "Đang áp dụng",
  closed: "Đã đóng",
  superseded: "Đã thay thế"
};

export type DocumentState = "uploaded" | "scanning" | "extracting" | "indexed" | "reviewed" | "rejected";
export type VerificationState = "unverified" | "verified" | "rejected" | "expired" | "conflict";
export type CreativeStatus = "draft" | "in_review" | "approved" | "rejected" | "archived";
export type RuleMode = "shadow" | "canary" | "active" | "disabled" | "blocked";
export type ExperimentState = "draft" | "running" | "contaminated" | "inconclusive" | "concluded" | "stopped";
export type LessonState = "candidate" | "reviewed" | "validated" | "active" | "retired";
export type SyncState = "queued" | "running" | "success" | "partial" | "failed";
export type ReportingBasis = "platform" | "business" | "internal";
export const REPORTING_BASIS_LABEL: Record<ReportingBasis, string> = {
  platform: "Nền tảng tự ghi nhận",
  business: "Doanh nghiệp (CRM)",
  internal: "Phân bổ nội bộ"
};

export const ACTION_KINDS = [
  "UPDATE_DAILY_BUDGET",
  "PAUSE_ENTITY",
  "RESUME_ENTITY",
  "CREATE_CAMPAIGN",
  "PAUSE_KEYWORDS",
  "SCALE_CREATIVE",
  "REALLOCATE_BUDGET"
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export const ACTION_KIND_LABEL: Record<ActionKind, string> = {
  UPDATE_DAILY_BUDGET: "Điều chỉnh ngân sách ngày",
  PAUSE_ENTITY: "Tạm dừng",
  RESUME_ENTITY: "Chạy lại",
  CREATE_CAMPAIGN: "Tạo chiến dịch",
  PAUSE_KEYWORDS: "Tạm dừng từ khoá",
  SCALE_CREATIVE: "Nhân rộng mẫu",
  REALLOCATE_BUDGET: "Chuyển ngân sách giữa kênh"
};
/** Hành động cần capability nào. */
export const ACTION_CAPABILITY: Record<ActionKind, CapabilityKey> = {
  UPDATE_DAILY_BUDGET: "update_budget",
  PAUSE_ENTITY: "pause_entity",
  RESUME_ENTITY: "pause_entity",
  CREATE_CAMPAIGN: "create_campaign",
  PAUSE_KEYWORDS: "pause_entity",
  SCALE_CREATIVE: "update_budget",
  REALLOCATE_BUDGET: "update_budget"
};
