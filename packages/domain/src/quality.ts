/**
 * DataQualityGate (đặc tả mục 8, S08). Ngưỡng là chính sách từng nguồn, không dùng chung.
 * Sự cố ở một nguồn chỉ chặn quyết định phụ thuộc nguồn đó.
 */
export interface QualityPolicy {
  source_id: string;
  version: number;
  max_freshness_hours: number;
  min_completeness: number; // 0..1
  max_duplicate_ratio: number; // 0..1
  max_reconciliation_delta: number; // 0..1 chênh lệch tương đối so nguồn đối chiếu
}

export interface QualityObservation {
  source_id: string;
  last_success_at: string | null;
  expected_days: string[];
  present_days: string[];
  duplicate_ratio: number;
  reconciliation_delta: number | null;
  schema_valid: boolean;
}

export interface QualityGateResult {
  source_id: string;
  passed: boolean;
  checks: { key: "freshness" | "completeness" | "duplicates" | "reconciliation" | "schema"; passed: boolean; value: number | null; threshold: number | null; message_vi: string }[];
  missing_days: string[];
  partial: boolean;
  score: number; // 0..1 tỷ lệ check đạt, có định nghĩa
}

export function evaluateQuality(p: QualityPolicy, o: QualityObservation, now: Date): QualityGateResult {
  const ageH = o.last_success_at ? (now.getTime() - new Date(o.last_success_at).getTime()) / 3_600_000 : null;
  const missing = o.expected_days.filter((d) => !o.present_days.includes(d));
  const completeness = o.expected_days.length ? (o.expected_days.length - missing.length) / o.expected_days.length : 1;
  const checks: QualityGateResult["checks"] = [
    { key: "freshness", passed: ageH !== null && ageH <= p.max_freshness_hours, value: ageH === null ? null : Math.round(ageH * 10) / 10, threshold: p.max_freshness_hours, message_vi: ageH === null ? "Chưa đồng bộ thành công lần nào" : `Dữ liệu cách đây ${ageH.toFixed(1)} giờ (ngưỡng ${p.max_freshness_hours} giờ)` },
    { key: "completeness", passed: completeness >= p.min_completeness, value: completeness, threshold: p.min_completeness, message_vi: missing.length ? `Thiếu ${missing.length} ngày: ${missing.join(", ")}` : "Đủ ngày trong kỳ" },
    { key: "duplicates", passed: o.duplicate_ratio <= p.max_duplicate_ratio, value: o.duplicate_ratio, threshold: p.max_duplicate_ratio, message_vi: `Tỷ lệ trùng ${(o.duplicate_ratio * 100).toFixed(2)}%` },
    { key: "reconciliation", passed: o.reconciliation_delta === null ? false : Math.abs(o.reconciliation_delta) <= p.max_reconciliation_delta, value: o.reconciliation_delta, threshold: p.max_reconciliation_delta, message_vi: o.reconciliation_delta === null ? "Chưa có nguồn đối chiếu" : `Chênh lệch đối soát ${(o.reconciliation_delta * 100).toFixed(2)}%` },
    { key: "schema", passed: o.schema_valid, value: null, threshold: null, message_vi: o.schema_valid ? "Schema hợp lệ" : "Schema nguồn thay đổi, cần kiểm tra adapter" }
  ];
  const passedCount = checks.filter((c) => c.passed).length;
  return {
    source_id: o.source_id,
    passed: checks.every((c) => c.passed),
    checks,
    missing_days: missing,
    partial: missing.length > 0,
    score: passedCount / checks.length
  };
}

/** Quyết định phụ thuộc nguồn nào thì bị chặn khi nguồn đó lỗi. */
export function decisionsBlockedBy(failedSources: string[], decisions: { id: string; depends_on: string[] }[]): string[] {
  const f = new Set(failedSources);
  return decisions.filter((d) => d.depends_on.some((s) => f.has(s))).map((d) => d.id);
}
