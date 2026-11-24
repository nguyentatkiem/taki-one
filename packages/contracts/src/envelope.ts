/** Envelope chung cho /api/v1: { data, page?, meta } (docs/02_data_api.md mục 5). */
export type FreshnessState = "fresh" | "delayed" | "stale" | "unknown";
export type CompletenessState = "complete" | "partial" | "incomplete" | "unknown";

export interface ResponseMeta {
  request_id: string;
  trace_id: string;
  mode: "demo" | "live";
  /** Thời điểm dữ liệu được tính/chốt (ISO) hoặc ngày cuối nguồn đủ (YYYY-MM-DD). */
  as_of: string | null;
  freshness: FreshnessState;
  completeness: CompletenessState;
  definition_version: string | null;
  version?: number | null;
  scope: { tenant_id: string; member_id: string | null; roles: string[]; partner_id?: string };
  /** Trường đã bị che theo quyền (server), để UI hiển thị nhãn "đã ẩn theo quyền". */
  redacted_fields?: string[];
  missing_reasons?: Record<string, string>;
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

/** Tiền: chuỗi số nguyên đơn vị nhỏ nhất + currency (VND = đồng). null = chưa xác định (không thay bằng 0). */
export interface MoneyDTO {
  amount_minor: string | null;
  currency: string;
}

/** Giá trị có thể chưa xác định (null) kèm lý do; không thay null bằng 0. */
export interface MetricValue {
  value: string | number | null;
  numerator?: string | number | null;
  denominator?: string | number | null;
  reason_null?: string | null;
  definition: string;
  as_of?: string | null;
}

/** Job dài: API trả 202 + job_id + status_url. */
export interface Accepted {
  job_id: string;
  status_url: string;
  state: string;
}
