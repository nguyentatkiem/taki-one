import type { Capability } from '@tva/contracts';

/**
 * Hợp đồng adapter (đặc tả mục 14): chuẩn hoá capability, request, response, lỗi và provider ID.
 * Mỗi kết nối chỉ mở chức năng mà adapter xác nhận có khả năng và quyền thực hiện.
 */
export type CapabilityCheck = { supported: boolean; verified: boolean; message?: string };

export type AdapterContext = {
  workspace_id: string;
  connection?: { id: string; account_label?: string | null; secret_ref?: string | null; is_mock?: boolean } | null;
  idempotency_key?: string;
  timeout_ms?: number;
  signal?: AbortSignal;
};

export type AdapterCost = { actual_minor: number | null; currency: string; note?: string };

export type AdapterResult<T = any> = {
  /** ok: đã có kết quả; processing: nhà cung cấp đang xử lý; unknown: không rõ kết quả (timeout sau khi gửi) */
  state: 'ok' | 'processing' | 'unknown';
  output: T;
  provider_request_id?: string | null;
  cost?: AdapterCost;
};

export type AdapterErrorKind = 'timeout' | 'auth' | 'rate_limit' | 'input' | 'unavailable' | 'provider' | 'not_supported';

export class AdapterError extends Error {
  readonly kind: AdapterErrorKind;
  readonly retryable: boolean;
  readonly retry_after_s?: number;
  readonly provider_request_id?: string | null;
  constructor(kind: AdapterErrorKind, message: string, opts: { retry_after_s?: number; provider_request_id?: string | null } = {}) {
    super(message);
    this.name = 'AdapterError';
    this.kind = kind;
    this.retryable = kind === 'rate_limit' || kind === 'unavailable' || kind === 'provider';
    this.retry_after_s = opts.retry_after_s;
    this.provider_request_id = opts.provider_request_id;
  }
}

export interface Adapter {
  readonly id: string;
  readonly label: string;
  readonly is_mock: boolean;
  /** Capability adapter khai báo có thể hỗ trợ (chưa chắc đã được cấp quyền). */
  readonly declared: readonly Capability[];
  /** Kiểm tra kết nối, trả kết quả từng capability. */
  test(ctx: AdapterContext): Promise<Partial<Record<Capability, CapabilityCheck>>>;
  /** Ước tính chi phí trước khi chạy (đơn vị nhỏ nhất). */
  estimate(cap: Capability, input: any): { amount_minor: number; currency: string; basis: string };
  invoke(cap: Capability, input: any, ctx: AdapterContext): Promise<AdapterResult>;
}

/* Schema chung cho từng capability (đầu vào, đầu ra tối thiểu) */
export type GenerateTextIn = { prompt: string; system?: string; json_schema?: Record<string, unknown>; max_tokens?: number };
export type GenerateTextOut = { text: string; json?: unknown; model: string };
export type TtsIn = { text: string; voice?: string | null; rate?: number; out_key: string };
export type TtsOut = { media_key: string; duration_ms: number; checksum: string };
export type RenderScene = { order: number; text: string; image_key?: string | null; color?: string; audio_key?: string | null; duration_ms: number };
export type RenderIn = { scenes: RenderScene[]; width: number; height: number; fps?: number; out_key: string; style?: Record<string, unknown> };
export type RenderOut = { media_key: string; checksum: string; duration_ms: number; width: number; height: number; thumbnail_key?: string };
export type FetchMetricsIn = { platform: string; external_id?: string; url?: string };
export type FetchMetricsOut = {
  observed_at: string;
  published_at?: string | null;
  metrics: { views: number | null; likes: number | null; comments: number | null; shares: number | null };
  completeness: number;
  availability: 'available' | 'private' | 'deleted' | 'unsupported';
};
export type PublishIn = { idempotency_key: string; video_key: string; caption: string; thumbnail_key?: string | null; channel_external_id?: string | null };
export type PublishOut = { external_post_id?: string | null; url?: string | null };
export type PollPublishIn = { idempotency_key: string; provider_request_id?: string | null };
export type PollPublishOut = { status: 'published' | 'processing' | 'failed' | 'absent'; external_post_id?: string | null; url?: string | null; message?: string };
