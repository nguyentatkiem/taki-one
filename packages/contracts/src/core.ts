import { z } from 'zod';

/* ===================== Phong bì phản hồi API (mục 17) ===================== */
export type ApiMeta = { request_id: string; next_cursor?: string | null; [k: string]: unknown };
export type ApiSuccess<T> = { data: T; meta: ApiMeta };
export type FieldErrors = Record<string, string>;
export type ApiErrorBody = {
  error: { code: ErrorCode; message: string; field_errors?: FieldErrors; retryable: boolean; details?: unknown };
  request_id: string;
};

export const ERROR_CODES = {
  bad_request: 400,
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  revision_conflict: 409,
  business_rule: 422,
  invalid_transition: 422,
  budget_exceeded: 422,
  capability_missing: 422,
  rate_limited: 429,
  provider_unavailable: 503,
  internal: 500,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

/* ===================== Phân trang ===================== */
export const PAGE_DEFAULT = 25;
export const PAGE_MAX = 100;
export const listQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(PAGE_DEFAULT),
  q: z.string().trim().max(200).optional(),
  sort: z.string().max(50).optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

/* ===================== Kiểu dùng chung ===================== */
export const uuid = z.uuid({ message: 'Mã không hợp lệ' });
export const money = z.object({
  amount_minor: z.number().int(),
  currency: z.string().length(3),
});
export type Money = z.infer<typeof money>;

/** Giá trị có thể thiếu: thiếu dữ liệu trả null kèm lý do, không dùng 0 thay cho chưa thu thập. */
export type Maybe<T> = { value: T; reason?: undefined } | { value: null; reason: string };

export const ROLES = ['owner', 'manager', 'operator', 'reviewer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PLATFORMS = ['tiktok', 'facebook'] as const;
export type Platform = (typeof PLATFORMS)[number];
export const RADAR_PLATFORMS = ['tiktok', 'facebook', 'youtube', 'instagram', 'other'] as const;
export type RadarPlatform = (typeof RADAR_PLATFORMS)[number];

/* ===================== Capability của adapter (mục 14) ===================== */
export const CAPABILITIES = [
  'discover',
  'fetch_metrics',
  'generate_text',
  'generate_image',
  'generate_video',
  'tts',
  'render',
  'transcribe',
  'publish',
  'poll_publish',
  'import_manual',
  'export_package',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/* ===================== Trạng thái (mục 16) ===================== */
export const STATUS = {
  agent: ['draft', 'ready', 'active', 'paused', 'stopped'],
  task: ['draft', 'queued', 'running', 'completed', 'failed', 'cancel_requested', 'canceled'],
  run: ['queued', 'running', 'succeeded', 'failed', 'cancel_requested', 'canceled'],
  step_run: ['pending', 'running', 'succeeded', 'failed', 'skipped', 'canceled'],
  video_version: ['draft', 'rendering', 'checking', 'review_required', 'approved', 'failed', 'changes_requested', 'rejected'],
  video_stage: ['idea', 'script', 'assets', 'generating', 'editing', 'checking', 'awaiting_review', 'done'],
  exec_state: ['idle', 'running', 'failed', 'paused'],
  approval: ['pending', 'approved', 'changes_requested', 'rejected', 'invalidated'],
  publication: ['draft', 'scheduled', 'submitting', 'processing', 'published', 'blocked', 'failed', 'unknown', 'canceled'],
  experiment: ['proposed', 'approved', 'running', 'evaluated', 'adopted', 'rejected', 'inconclusive'],
  opportunity: ['new', 'evaluating', 'selected', 'assigned', 'skipped', 'expired'],
  version: ['draft', 'testing', 'released', 'deprecated'],
  brand: ['draft', 'active', 'archived'],
  channel: ['active', 'disconnected', 'archived'],
  connection: ['not_connected', 'connected', 'reconnect_required', 'error', 'disabled'],
  competitor: ['pending', 'active', 'paused', 'error'],
  asset: ['processing', 'ready', 'failed', 'archived'],
  rights: ['unconfirmed', 'allowed', 'restricted', 'expired'],
  incident: ['open', 'acknowledged', 'resolved'],
} as const;
export type StatusKind = keyof typeof STATUS;
export type StatusOf<K extends StatusKind> = (typeof STATUS)[K][number];

export type AgentStatus = StatusOf<'agent'>;
export type TaskStatus = StatusOf<'task'>;
export type RunStatus = StatusOf<'run'>;
export type StepRunStatus = StatusOf<'step_run'>;
export type VideoVersionStatus = StatusOf<'video_version'>;
export type VideoStage = StatusOf<'video_stage'>;
export type ApprovalDecision = StatusOf<'approval'>;
export type PublicationStatus = StatusOf<'publication'>;
export type ExperimentStatus = StatusOf<'experiment'>;
export type OpportunityStatus = StatusOf<'opportunity'>;
export type VersionStatus = StatusOf<'version'>;

/* ===================== Phiên đăng nhập ===================== */
export const loginBody = z.object({
  email: z.email({ message: 'Email không hợp lệ' }),
  password: z.string().min(1, 'Nhập mật khẩu'),
});
export type MeResponse = {
  user: { id: string; email: string; name: string; avatar_url: string | null };
  workspace: { id: string; name: string; is_demo: boolean; emergency_stop: boolean } | null;
  membership: { role: Role; channel_scope: string[] | null; grants: string[] } | null;
  workspaces: { id: string; name: string; is_demo: boolean; role: Role }[];
  env: string;
};
