/**
 * Nguồn đọc (GSC, GA4, CRM, keyword/SERP, CrUX...). Demo adapter trả hành vi tất định theo trạng thái kết nối;
 * live adapter chỉ khai báo capability "unknown" và trả CAPABILITY_UNAVAILABLE cho tới khi được cấu hình,
 * kiểm chứng scope và chạy contract test (không bịa endpoint hay quota).
 */
import { RemoteRateLimitError } from "./types";

export interface SyncRequest { connection_id: string; provider: string; status: string; partition_key: string; window_start: string | null; window_end: string | null; data_through: string | null }
export type SyncOutcome =
  | { kind: "ok"; row_count: number; checksum: string; schema_hash: string; data_through: string | null; note: string | null }
  | { kind: "needs_reauth"; detail: string }
  | { kind: "rate_limited"; retry_after_s: number; checkpoint: Record<string, unknown> }
  | { kind: "schema_drift"; detail: string; schema_hash: string }
  | { kind: "unsupported"; detail: string };

export interface SourceAdapter {
  mode: "demo" | "live";
  sync(req: SyncRequest): Promise<SyncOutcome>;
}

export class DemoSourceAdapter implements SourceAdapter {
  mode = "demo" as const;
  constructor(private checksumOf: (req: SyncRequest) => Promise<{ rows: number; checksum: string }>, private faults: { rateLimitOnce?: boolean } = {}) {}
  async sync(req: SyncRequest): Promise<SyncOutcome> {
    if (req.status === "expired" || req.status === "revoked") return { kind: "needs_reauth", detail: "Token hết hạn hoặc bị thu hồi: cần người có quyền cấp lại" };
    if (req.status === "not_connected") return { kind: "unsupported", detail: "Chưa kết nối" };
    if (this.faults.rateLimitOnce) {
      this.faults.rateLimitOnce = false;
      throw new RemoteRateLimitError(3600);
    }
    if (req.partition_key.startsWith("landing/") && req.provider === "ga4") return { kind: "schema_drift", detail: "Metric 'conversions' không còn trong response; xuất hiện 'keyEvents'", schema_hash: "sha256:ga4-schema-v2" };
    const c = await this.checksumOf(req);
    return { kind: "ok", row_count: c.rows, checksum: c.checksum, schema_hash: `sha256:${req.provider}-schema-v1`, data_through: req.data_through, note: null };
  }
}

export class UnconfiguredLiveSource implements SourceAdapter {
  mode = "live" as const;
  constructor(private provider: string) {}
  async sync(): Promise<SyncOutcome> {
    return { kind: "unsupported", detail: `Live adapter ${this.provider} chưa được cấu hình và kiểm chứng (cần OAuth client, phạm vi quyền và contract test)` };
  }
}

/** Tài liệu tham chiếu (docs/spec/docs/07_sources.md) theo provider. */
export const PROVIDER_DOCS: Record<string, { ref: string; title: string; limits: string[] }> = {
  gsc: { ref: "R03", title: "Search Analytics query", limits: ["Không đồng nhất tổng property với tổng query", "Phân trang không bảo đảm có mọi hàng", "Query ẩn danh không trả về"] },
  gsc_bigquery: { ref: "R05", title: "GSC bulk export", limits: ["Không có lịch sử trước ngày bật export", "Có chi phí Cloud"] },
  ga4: { ref: "R06", title: "GA4 Data API", limits: ["Ghi metadata sampling/threshold nếu có", "Không suy identity từ aggregate"] },
  wordpress: { ref: "R07", title: "WordPress REST Posts", limits: ["Trường SEO plugin phải xác minh riêng"] },
  crux: { ref: "R08", title: "PageSpeed Insights / CrUX", limits: ["Thiếu mẫu field không phải điểm 0"] },
  indexnow: { ref: "R09", title: "IndexNow", limits: ["Nhận thông báo không có nghĩa đã index"] },
  bing_wmt: { ref: "R11", title: "Bing AI Performance", limits: ["Citation theo surface được hỗ trợ; tách khỏi rank/traffic"] },
  ai_visibility: { ref: "R10", title: "AI features reporting", limits: ["Giao diện có báo cáo không đồng nghĩa API đã có", "Model API khác consumer UI"] }
};
