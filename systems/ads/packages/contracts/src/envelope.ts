/** Envelope chung cho mọi response /api/v1 (đặc tả mục 19). */
export interface ResponseMeta {
  request_id: string;
  data_as_of: string | null;
  snapshot_id: string | null;
  partial: boolean;
  stale: boolean;
  warnings: string[];
  mode: "demo" | "live";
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

/** Giá trị số có thể chưa xác định (N/A) kèm lý do, không thay null bằng 0. */
export interface MaybeNumber {
  value: number | null;
  reason_na?: string;
}
