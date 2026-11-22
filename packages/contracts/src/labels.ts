import type { StatusKind } from './core';

/** Sắc thái hiển thị; trạng thái luôn kèm chữ, không chỉ bằng màu. */
export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'muted';

type LabelMap = Record<string, { label: string; tone: Tone }>;

export const STATUS_LABELS: Record<StatusKind, LabelMap> = {
  agent: {
    draft: { label: 'Bản nháp', tone: 'muted' },
    ready: { label: 'Sẵn sàng', tone: 'info' },
    active: { label: 'Hoạt động', tone: 'success' },
    paused: { label: 'Tạm dừng', tone: 'warning' },
    stopped: { label: 'Đã dừng', tone: 'danger' },
  },
  task: {
    draft: { label: 'Nháp', tone: 'muted' },
    queued: { label: 'Đang chờ', tone: 'info' },
    running: { label: 'Đang chạy', tone: 'info' },
    completed: { label: 'Hoàn thành', tone: 'success' },
    failed: { label: 'Lỗi', tone: 'danger' },
    cancel_requested: { label: 'Đang yêu cầu huỷ', tone: 'warning' },
    canceled: { label: 'Đã huỷ', tone: 'muted' },
  },
  run: {
    queued: { label: 'Đang chờ', tone: 'info' },
    running: { label: 'Đang chạy', tone: 'info' },
    succeeded: { label: 'Thành công', tone: 'success' },
    failed: { label: 'Lỗi', tone: 'danger' },
    cancel_requested: { label: 'Đang yêu cầu huỷ', tone: 'warning' },
    canceled: { label: 'Đã huỷ', tone: 'muted' },
  },
  step_run: {
    pending: { label: 'Chờ', tone: 'muted' },
    running: { label: 'Đang chạy', tone: 'info' },
    succeeded: { label: 'Xong', tone: 'success' },
    failed: { label: 'Lỗi', tone: 'danger' },
    skipped: { label: 'Bỏ qua', tone: 'muted' },
    canceled: { label: 'Đã huỷ', tone: 'muted' },
  },
  video_version: {
    draft: { label: 'Bản nháp', tone: 'muted' },
    rendering: { label: 'Đang dựng', tone: 'info' },
    checking: { label: 'Đang kiểm tra', tone: 'info' },
    review_required: { label: 'Chờ duyệt', tone: 'warning' },
    approved: { label: 'Đã duyệt', tone: 'success' },
    failed: { label: 'Lỗi', tone: 'danger' },
    changes_requested: { label: 'Yêu cầu sửa', tone: 'warning' },
    rejected: { label: 'Từ chối', tone: 'danger' },
  },
  video_stage: {
    idea: { label: 'Ý tưởng', tone: 'neutral' },
    script: { label: 'Kịch bản', tone: 'neutral' },
    assets: { label: 'Tài nguyên', tone: 'neutral' },
    generating: { label: 'Tạo video', tone: 'neutral' },
    editing: { label: 'Dựng', tone: 'neutral' },
    checking: { label: 'Kiểm tra', tone: 'neutral' },
    awaiting_review: { label: 'Chờ duyệt', tone: 'warning' },
    done: { label: 'Hoàn tất', tone: 'success' },
  },
  exec_state: {
    idle: { label: 'Đứng yên', tone: 'muted' },
    running: { label: 'Đang chạy', tone: 'info' },
    failed: { label: 'Lỗi', tone: 'danger' },
    paused: { label: 'Tạm dừng', tone: 'warning' },
  },
  approval: {
    pending: { label: 'Chờ duyệt', tone: 'warning' },
    approved: { label: 'Đã duyệt', tone: 'success' },
    changes_requested: { label: 'Yêu cầu sửa', tone: 'warning' },
    rejected: { label: 'Từ chối', tone: 'danger' },
    invalidated: { label: 'Mất hiệu lực', tone: 'muted' },
  },
  publication: {
    draft: { label: 'Nháp', tone: 'muted' },
    scheduled: { label: 'Đã lên lịch', tone: 'info' },
    submitting: { label: 'Đang gửi', tone: 'info' },
    processing: { label: 'Nền tảng đang xử lý', tone: 'info' },
    published: { label: 'Đã xuất bản', tone: 'success' },
    blocked: { label: 'Bị chặn', tone: 'danger' },
    failed: { label: 'Lỗi đăng', tone: 'danger' },
    unknown: { label: 'Chưa rõ, cần đối soát', tone: 'warning' },
    canceled: { label: 'Đã huỷ', tone: 'muted' },
  },
  experiment: {
    proposed: { label: 'Đề xuất', tone: 'neutral' },
    approved: { label: 'Đã duyệt', tone: 'info' },
    running: { label: 'Đang chạy', tone: 'info' },
    evaluated: { label: 'Đã đánh giá', tone: 'info' },
    adopted: { label: 'Đã áp dụng', tone: 'success' },
    rejected: { label: 'Bác bỏ', tone: 'danger' },
    inconclusive: { label: 'Chưa kết luận', tone: 'warning' },
  },
  opportunity: {
    new: { label: 'Mới', tone: 'info' },
    evaluating: { label: 'Đang đánh giá', tone: 'warning' },
    selected: { label: 'Đã chọn', tone: 'success' },
    assigned: { label: 'Đã giao', tone: 'success' },
    skipped: { label: 'Bỏ qua', tone: 'muted' },
    expired: { label: 'Hết thời điểm', tone: 'muted' },
  },
  version: {
    draft: { label: 'Bản nháp', tone: 'muted' },
    testing: { label: 'Đang kiểm thử', tone: 'info' },
    released: { label: 'Đã phát hành', tone: 'success' },
    deprecated: { label: 'Ngừng dùng', tone: 'muted' },
  },
  brand: {
    draft: { label: 'Bản nháp', tone: 'muted' },
    active: { label: 'Hoạt động', tone: 'success' },
    archived: { label: 'Lưu trữ', tone: 'muted' },
  },
  channel: {
    active: { label: 'Hoạt động', tone: 'success' },
    disconnected: { label: 'Mất kết nối', tone: 'danger' },
    archived: { label: 'Lưu trữ', tone: 'muted' },
  },
  connection: {
    not_connected: { label: 'Chưa kết nối', tone: 'muted' },
    connected: { label: 'Đã kết nối', tone: 'success' },
    reconnect_required: { label: 'Cần kết nối lại', tone: 'warning' },
    error: { label: 'Lỗi', tone: 'danger' },
    disabled: { label: 'Đã tắt', tone: 'muted' },
  },
  competitor: {
    pending: { label: 'Chờ xác thực', tone: 'warning' },
    active: { label: 'Đang theo dõi', tone: 'success' },
    paused: { label: 'Tạm dừng', tone: 'muted' },
    error: { label: 'Lỗi nguồn', tone: 'danger' },
  },
  asset: {
    processing: { label: 'Đang xử lý', tone: 'info' },
    ready: { label: 'Sẵn sàng', tone: 'success' },
    failed: { label: 'Lỗi', tone: 'danger' },
    archived: { label: 'Lưu trữ', tone: 'muted' },
  },
  rights: {
    unconfirmed: { label: 'Chưa xác nhận', tone: 'warning' },
    allowed: { label: 'Được dùng', tone: 'success' },
    restricted: { label: 'Hạn chế', tone: 'danger' },
    expired: { label: 'Hết hạn', tone: 'danger' },
  },
  incident: {
    open: { label: 'Đang mở', tone: 'danger' },
    acknowledged: { label: 'Đã nhận', tone: 'warning' },
    resolved: { label: 'Đã xử lý', tone: 'success' },
  },
};

export const ROLE_LABELS = {
  owner: 'Chủ sở hữu',
  manager: 'Quản lý',
  operator: 'Vận hành',
  reviewer: 'Người duyệt',
  viewer: 'Người xem',
} as const;

export const PLATFORM_LABELS: Record<string, string> = {
  tiktok: 'TikTok',
  facebook: 'Facebook',
  youtube: 'YouTube',
  instagram: 'Instagram',
  other: 'Khác',
};

export const CAPABILITY_LABELS: Record<string, string> = {
  discover: 'Khám phá',
  fetch_metrics: 'Lấy chỉ số',
  generate_text: 'Sinh văn bản',
  generate_image: 'Tạo ảnh',
  generate_video: 'Tạo video',
  tts: 'Đọc giọng (TTS)',
  render: 'Dựng video',
  transcribe: 'Bóc lời nói',
  publish: 'Đăng bài',
  poll_publish: 'Đối soát đăng',
  import_manual: 'Nhập thủ công',
  export_package: 'Xuất gói thủ công',
};

export const AGENT_MODE_LABELS = {
  guided: 'Có hướng dẫn',
  auto_production: 'Sản xuất tự động',
  policy_publish: 'Xuất bản theo chính sách',
} as const;

export const AGENT_TYPE_LABELS: Record<string, string> = {
  talking_head: 'Talking head',
  news_short: 'Tin tức ngắn',
  short_film: 'Phim ngắn',
  product_review: 'Review sản phẩm',
  tutorial: 'Video hướng dẫn',
};

export const GATE_LABELS = { idea: 'Ý tưởng', video: 'Video', publication: 'Bản đăng' } as const;

export const SKILL_TYPE_LABELS: Record<string, string> = {
  analysis: 'Phân tích',
  script: 'Kịch bản',
  prompt: 'Prompt',
  media: 'Tạo media',
  edit: 'Dựng',
  qa: 'Kiểm tra',
  measure: 'Đo lường',
};
