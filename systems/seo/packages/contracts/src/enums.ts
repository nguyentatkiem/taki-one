/** Trạng thái và state machine theo đặc tả (docs/02_data_api.md mục 7, docs/01_product.md mục 12). */
export const CONTENT_STATES = ["idea", "brief_draft", "brief_approved", "drafting", "factual_review", "editorial_review", "changes_requested", "approved", "scheduled", "publishing", "published_verified", "monitoring", "refresh_candidate", "archived"] as const;
export type ContentState = (typeof CONTENT_STATES)[number];

export const COMMAND_STATES = ["proposed", "validated", "awaiting_approval", "approved", "queued", "executing", "succeeded", "failed", "unknown", "partial", "reconciling", "manual_review", "cancelled"] as const;
export type CommandState = (typeof COMMAND_STATES)[number];

export const CRAWL_STATES = ["planned", "running", "pausing", "paused", "completed", "cancelled", "failed"] as const;
export type CrawlState = (typeof CRAWL_STATES)[number];

export const APPROVAL_STATES = ["pending", "approved", "rejected", "expired", "revoked", "invalidated"] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export const LESSON_STATES = ["candidate", "reviewed", "approved", "active", "expired", "revoked"] as const;
export type LessonState = (typeof LESSON_STATES)[number];

export const SOURCE_STATES = ["imported", "parsed", "reviewed", "active", "superseded", "revoked"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

export const SCHEDULE_STATES = ["planned", "approved", "scheduled_local", "accepted_remote", "published_verified", "cancelled", "failed"] as const;
export type ScheduleState = (typeof SCHEDULE_STATES)[number];

export const CAPABILITY_STATUSES = ["supported", "unsupported", "unknown", "degraded"] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const CLAIM_STATUSES = ["draft", "needs_evidence", "verified", "disputed", "expired", "revoked"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const COVERAGE_STATES = ["missing", "planned", "drafted", "published"] as const;
export type CoverageState = (typeof COVERAGE_STATES)[number];

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const AI_SURFACES = ["first_party_report", "model_api", "consumer_ui", "serp_provider"] as const;
export type AiSurface = (typeof AI_SURFACES)[number];

/** Nhãn tiếng Việt cho trạng thái hay dùng ở UI. */
export const STATE_LABELS: Record<string, string> = {
  idea: "Ý tưởng", brief_draft: "Brief nháp", brief_approved: "Brief đã duyệt", drafting: "Đang viết", factual_review: "Kiểm chứng dữ kiện", editorial_review: "Biên tập duyệt",
  changes_requested: "Yêu cầu sửa", approved: "Đã duyệt", scheduled: "Đã lên lịch", publishing: "Đang xuất bản", published_verified: "Đã đăng, đã xác minh", monitoring: "Đang theo dõi",
  refresh_candidate: "Cần làm mới", archived: "Lưu trữ nội bộ",
  proposed: "Đề xuất", validated: "Đã kiểm tra", awaiting_approval: "Chờ duyệt", queued: "Trong hàng đợi", executing: "Đang thực thi", succeeded: "Thành công", failed: "Thất bại",
  unknown: "Chưa rõ kết quả", partial: "Một phần", reconciling: "Đang đối soát", manual_review: "Cần người xem", cancelled: "Đã huỷ",
  planned: "Lên kế hoạch", running: "Đang chạy", pausing: "Đang tạm dừng", paused: "Tạm dừng", completed: "Hoàn tất",
  pending: "Chờ duyệt", rejected: "Từ chối", expired: "Hết hạn", revoked: "Thu hồi", invalidated: "Mất hiệu lực",
  candidate: "Ứng viên", reviewed: "Đã xem xét", active: "Đang hiệu lực",
  imported: "Đã nhập", parsed: "Đã phân tích", superseded: "Bị thay thế",
  scheduled_local: "Đã lên lịch nội bộ", accepted_remote: "CMS đã nhận",
  supported: "Hỗ trợ", unsupported: "Không hỗ trợ", degraded: "Suy giảm",
  draft: "Nháp", needs_evidence: "Thiếu bằng chứng", verified: "Đã xác minh", disputed: "Mâu thuẫn",
  missing: "Chưa có", drafted: "Đã có nháp", published: "Đã đăng"
};
