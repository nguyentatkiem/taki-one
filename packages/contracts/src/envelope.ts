/** Envelope chung cho /api/v1: { data, page?, meta }. */
export type FreshnessState = "fresh" | "delayed" | "stale" | "unknown";
export type CompletenessState = "complete" | "partial" | "incomplete" | "unknown";

export interface ResponseMeta {
  trace_id: string;
  mode: "demo" | "live";
  /** Ngày cuối cùng nguồn có dữ liệu đầy đủ (YYYY-MM-DD), null nếu không áp dụng. */
  data_through: string | null;
  freshness: FreshnessState;
  completeness: CompletenessState;
  definition_version: string | null;
  scope: { tenant_id: string; project_id: string | null; site_id: string | null };
  warnings: string[];
}

export interface PageInfo {
  next_cursor: string | null;
  limit: number;
  total: number | null;
}

export interface ApiResponse<T> {
  data: T;
  page?: PageInfo;
  meta: ResponseMeta;
}

/** Tiền truyền qua JSON dạng chuỗi minor units để không mất độ chính xác. */
export interface MoneyDTO {
  amount_minor: string;
  currency: string;
}

/** Giá trị có thể chưa xác định (null) kèm lý do; không thay null bằng 0. */
export interface Metric {
  value: number | null;
  numerator?: number | null;
  denominator?: number | null;
  reason_null?: string | null;
  source: string;
  definition: string;
}

/** Job dài: API trả 202 + job_id + status_url. */
export interface Accepted {
  job_id: string;
  status_url: string;
  state: string;
}
