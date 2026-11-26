/**
 * Hợp đồng connector (docs/01_product.md mục 6): discover, authorize, capabilities, sync, health, revoke;
 * connector ghi thêm prepare, execute, reconcile (compensate chỉ khi thực sự hỗ trợ).
 * Demo adapter tách hẳn khỏi live adapter. Live chỉ bật khi được bật tường minh + contract test đạt.
 */
export type CapabilityStatus = "supported" | "unsupported" | "unknown" | "degraded";

export interface CapabilityReport {
  capability: string;
  status: CapabilityStatus;
  api_version: string | null;
  documentation_ref: string | null;
  note: string | null;
}

export interface HealthReport {
  status: "healthy" | "degraded" | "down" | "needs_reauth" | "not_configured";
  checked_at: string;
  detail: string;
  limitations: string[];
}

export class RemoteTimeoutError extends Error {
  constructor(public phase: "before_send" | "after_send", message = "Hết thời gian chờ hệ thống đích") {
    super(message);
  }
}

export class RemoteRateLimitError extends Error {
  constructor(public retryAfterSeconds: number) {
    super(`Hệ thống đích giới hạn tần suất, thử lại sau ${retryAfterSeconds} giây`);
  }
}

export class RemoteConflictError extends Error {
  constructor(public expected: number | null, public actual: number) {
    super(`Bản remote đã đổi (mong đợi revision ${expected ?? "?"}, hiện tại ${actual})`);
  }
}

export class RemoteRejectedError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface RemotePost {
  remote_id: string;
  marker: string | null;
  slug: string;
  title: string;
  status: string; // publish | draft | future | trash
  body_hash: string;
  remote_revision: number;
  link: string;
  modified_at: string;
  modified_by: string;
}

export interface CmsWritePayload {
  title: string;
  slug: string;
  status: "publish" | "draft" | "future";
  body_hash: string;
  body_html?: string;
  author?: string | null;
  meta_description?: string | null;
  scheduled_utc?: string | null;
}

/** Adapter CMS cho action gateway. LLM không bao giờ có quyền gọi trực tiếp. */
export interface CmsAdapter {
  provider: string;
  mode: "demo" | "live";
  capabilities(): Promise<CapabilityReport[]>;
  health(): Promise<HealthReport>;
  /** Tìm bài theo marker đã ghi khi tạo. null = không đọc được remote (không suy luận). */
  findByMarker(marker: string): Promise<RemotePost[] | null>;
  read(remoteId: string): Promise<RemotePost | null>;
  findBySlug(slug: string): Promise<RemotePost | null>;
  create(payload: CmsWritePayload, marker: string): Promise<{ remote_id: string; accepted: true }>;
  update(remoteId: string, payload: CmsWritePayload, expectedRevision: number | null): Promise<{ remote_id: string; accepted: true; remote_revision: number }>;
  /** Adapter có bảo đảm retry create an toàn khi chắc chắn chưa tạo hay không. */
  safeRetryCreate: boolean;
}

export interface FetchResult {
  url: string;
  final_url: string;
  status: number | null;
  headers: Record<string, string>;
  body: string;
  bytes: number;
  timing_ms: number;
  redirect_chain: { url: string; status: number }[];
  blocked_reason: string | null;
}

/** Fetcher cho crawler. Live: HTTP có SSRF guard; demo: site fixture trong bộ nhớ. */
export interface Fetcher {
  kind: "fixture" | "http";
  fetch(url: string, opts: { maxBytes: number; timeoutMs: number; allowedHosts: string[] }): Promise<FetchResult>;
}
