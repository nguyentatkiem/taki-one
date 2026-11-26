import { z } from 'zod';

/* Hợp đồng API nhóm G6: S21 Phân tích hiệu quả, S22 Học cải tiến, S23 Kho tài nguyên. */

/* ===================== S21 Phân tích ===================== */
export const ANALYTICS_WINDOWS = ['24h', '7d'] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];
export const ANALYTICS_WINDOW_LABELS: Record<AnalyticsWindow, string> = { '24h': '24 giờ sau đăng', '7d': '7 ngày sau đăng' };
export const ANALYTICS_TABS = ['videos', 'channels', 'topics', 'styles', 'agents', 'costs'] as const;
export type AnalyticsTab = (typeof ANALYTICS_TABS)[number];

export const analyticsQuery = z.object({
  window: z.enum(ANALYTICS_WINDOWS).default('24h'),
  period: z.enum(['24h', '7d', '30d', '90d']).default('30d'),
  brand_id: z.uuid().optional(),
  channel_id: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
});
export type AnalyticsQuery = z.infer<typeof analyticsQuery>;

const metricValue = z.number().int().min(0).nullable().optional();
export const manualMetricsBody = z.object({
  observed_at: z.iso.datetime({ offset: true, message: 'Thời điểm quan sát không hợp lệ' }).optional(),
  views: metricValue,
  likes: metricValue,
  comments: metricValue,
  shares: metricValue,
  completion_rate: z.number().min(0).max(1).nullable().optional(),
  source_note: z.string().trim().max(200).optional(),
});
export type ManualMetricsBody = z.infer<typeof manualMetricsBody>;

export const importCsvBody = z.object({
  csv: z.string().min(1, 'Dán nội dung CSV').max(1_500_000, 'CSV quá lớn (tối đa khoảng 1,5 MB)'),
  source_note: z.string().trim().max(200).optional(),
});

/** Chỉ số có nguồn: null kèm lý do khi thiếu, "unsupported" khi nền tảng không cung cấp. */
export type MetricCell = { value: number | null; reason?: string; unsupported?: boolean };

export type AnalyticsVideoRow = {
  id: string; // publication id
  video_id: string;
  video_code: string;
  title: string;
  thumbnail_url: string | null;
  channel: { id: string; name: string; platform: string } | null;
  style: { id: string | null; name: string | null };
  agent: { id: string | null; name: string | null };
  topic: string | null;
  published_at: string | null;
  age_hours: number | null;
  mature: boolean;
  views: MetricCell;
  likes: MetricCell;
  comments: MetricCell;
  shares: MetricCell;
  completion_rate: MetricCell;
  cost: { currency: string; amount_minor: number; is_estimate: boolean }[];
  first_pass: boolean | null;
  source: string | null;
  collection_method: string | null;
  synced_at: string | null;
  coverage: number | null;
  is_demo: boolean;
};

export type AnalyticsGroupRow = {
  id: string;
  key: string | null;
  name: string;
  publications: number;
  mature: number;
  with_data: number;
  views_total: number | null;
  views_avg: number | null;
  completion_rate: MetricCell;
  first_pass_rate: number | null;
  coverage: number | null;
  cost_per_video: { currency: string; amount_minor: number }[];
  synced_at: string | null;
  sources: string[];
};

/* ===================== S22 Học cải tiến ===================== */
export const EXPERIMENT_METRICS = ['views', 'likes', 'comments', 'shares', 'completion_rate', 'first_pass_rate'] as const;
export const EXPERIMENT_METRIC_LABELS: Record<(typeof EXPERIMENT_METRICS)[number], string> = {
  views: 'Lượt xem',
  likes: 'Lượt thích',
  comments: 'Bình luận',
  shares: 'Chia sẻ',
  completion_rate: 'Tỷ lệ xem hết',
  first_pass_rate: 'Tỷ lệ duyệt lần đầu',
};
export const EXPERIMENT_MIN_SAMPLE = 5;

const groupDef = z.object({
  label: z.string().trim().min(1, 'Nhập tên nhóm').max(120),
  description: z.string().trim().max(1000).optional().default(''),
  version_id: z.uuid().nullable().optional(),
  agent_ids: z.array(z.uuid()).optional().default([]),
  channel_ids: z.array(z.uuid()).optional().default([]),
  /** thay đổi áp vào bản nháp khi chấp nhận: skill {instructions, decision_rules}; style đường dẫn phẳng */
  patch: z.record(z.string(), z.unknown()).optional(),
});

export const experimentCreate = z.object({
  title: z.string().trim().min(3, 'Tên thử nghiệm ít nhất 3 ký tự').max(200),
  observation: z.string().trim().min(5, 'Mô tả quan sát ít nhất 5 ký tự').max(4000),
  sample: z.object({ description: z.string().trim().max(2000).optional().default(''), size: z.number().int().min(0).nullable().optional(), data_refs: z.array(z.string()).optional().default([]) }).default({ description: '', data_refs: [] }),
  hypothesis: z.string().trim().min(5, 'Mô tả giả thuyết ít nhất 5 ký tự').max(2000),
  variable: z.string().trim().min(2, 'Chỉ nêu MỘT biến muốn thay').max(200),
  primary_metric: z.enum(EXPERIMENT_METRICS),
  eval_window_hours: z.number().int().min(1).max(24 * 60).default(168),
  stop_conditions: z.string().trim().min(3, 'Nêu điều kiện dừng').max(2000),
  reviewer_id: z.uuid({ message: 'Chọn người duyệt' }),
  target_type: z.enum(['skill', 'style']).nullable().optional(),
  target_id: z.uuid().nullable().optional(),
  budget: z.object({ amount_minor: z.number().int().min(0), currency: z.string().length(3).default('VND') }).nullable().optional(),
  design: z.object({
    randomized: z.boolean().default(false),
    control: groupDef,
    treatment: groupDef,
    note: z.string().trim().max(2000).optional().default(''),
  }),
});
export type ExperimentCreate = z.infer<typeof experimentCreate>;

export const experimentPatch = experimentCreate.partial().extend({ expected_revision: z.number().int() });

export const experimentAction = z.object({ reason: z.string().trim().max(2000).optional() });

export const experimentRollout = z.object({
  agent_ids: z.array(z.uuid()).min(1, 'Chọn ít nhất một agent'),
  version_id: z.uuid(),
});
export const experimentRollback = z.object({ agent_ids: z.array(z.uuid()).optional() });

/* ===================== S23 Kho tài nguyên ===================== */
export const ASSET_TYPES = ['video', 'image', 'audio', 'font', 'character', 'voice', 'document', 'template'] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  video: 'Video',
  image: 'Ảnh',
  audio: 'Âm thanh',
  font: 'Font',
  character: 'Nhân vật',
  voice: 'Giọng đọc',
  document: 'Tài liệu',
  template: 'Template',
};
export const RIGHTS_STATUSES = ['unconfirmed', 'allowed', 'restricted', 'expired'] as const;
export const USAGE_PLATFORMS = ['tiktok', 'facebook', 'youtube', 'instagram'] as const;

/** Chuỗi trông như bí mật (token, mật khẩu) không được nằm trong tài nguyên. */
export const SECRET_LIKE = /(sk-[a-z0-9]|gh[op]_[a-z0-9]|EAA[a-z0-9]{8}|Bearer\s+[a-z0-9]|password\s*[:=]|token\s*[:=]|api[_-]?key\s*[:=])/i;

const noSecret = (label: string) => z.string().trim().max(2000).refine((s) => !SECRET_LIKE.test(s), { message: `${label} không được chứa mật khẩu hoặc token` });

export const assetCreate = z.object({
  type: z.enum(ASSET_TYPES),
  name: noSecret('Tên').pipe(z.string().min(2, 'Tên 2 đến 200 ký tự').max(200)),
  brand_id: z.uuid().nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  tags: z.array(noSecret('Nhãn').pipe(z.string().max(50))).max(30).default([]),
  source_url: z.url({ message: 'URL nguồn không hợp lệ' }).nullable().optional().or(z.literal('').transform(() => null)),
  source_note: noSecret('Ghi chú nguồn').nullable().optional(),
  license_note: noSecret('Ghi chú giấy phép').nullable().optional(),
  consent_reference: noSecret('Tham chiếu đồng ý').nullable().optional(),
  permitted_channels: z.array(z.enum(USAGE_PLATFORMS)).default([]),
  rights_status: z.enum(RIGHTS_STATUSES).default('unconfirmed'),
  expires_at: z.iso.datetime({ offset: true, message: 'Ngày hết hạn không hợp lệ' }).nullable().optional(),
});
export type AssetCreate = z.infer<typeof assetCreate>;

export const assetPatch = assetCreate.omit({ type: true }).partial().extend({ expected_revision: z.number().int() });

export const assetCheckUsage = z.object({
  asset_ids: z.array(z.uuid()).min(1).max(200),
  channel_id: z.uuid().nullable().optional(),
});

export type AssetUsageResult = {
  asset_id: string;
  usable: boolean;
  blockers: string[];
  warnings: string[];
};
