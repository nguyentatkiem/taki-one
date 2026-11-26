/**
 * Hiệu suất (đặc tả mục 12). Không dùng một công thức cho mọi KPI. Mục tiêu bằng 0 hoặc thiếu dữ liệu không chia cho 0,
 * không mặc định đạt: trả null kèm lý do ("Chưa đủ dữ liệu"). Không suy luận từ số tin nhắn, giờ online, camera hay cảm xúc.
 */
export type MetricDirection = "higher_better" | "lower_better" | "binary" | "milestone";

export interface MetricInput {
  id: string;
  direction: MetricDirection;
  /** Trọng số dạng phần trăm (60 = 60%). */
  weight: number;
  target: number | null;
  actual: number | null;
  /** Đường cơ sở cho chỉ số càng thấp càng tốt (ví dụ thời gian phản hồi ban đầu). */
  baseline?: number | null;
  /** Mốc tiến độ: danh sách mốc và số mốc đã đạt. */
  milestones_total?: number | null;
  milestones_done?: number | null;
  /** Trần điểm vượt mục tiêu (ví dụ 1.2 = tối đa 120%); null = không cho vượt 100%. Cần cấu hình và duyệt đầu kỳ. */
  cap?: number | null;
  /** Mục tiêu bằng 0 với chỉ số càng thấp càng tốt: đạt khi thực tế bằng 0 (quy tắc đã thống nhất). */
  zero_target_rule?: "exact_zero_full" | null;
}

export interface MetricScore {
  id: string;
  /** Tỷ lệ hoàn thành 0..cap (1 = 100%); null khi chưa đủ dữ liệu. */
  completion: number | null;
  /** Đóng góp vào điểm tổng = completion × weight/100; null khi chưa đủ dữ liệu. */
  contribution: number | null;
  reason_null: string | null;
  rule: string;
}

function capOf(m: MetricInput): number {
  return m.cap && m.cap > 1 ? m.cap : 1;
}

export function scoreMetric(m: MetricInput): MetricScore {
  const cap = capOf(m);
  const none = (reason: string, rule: string): MetricScore => ({ id: m.id, completion: null, contribution: null, reason_null: reason, rule });
  const done = (c: number, rule: string): MetricScore => {
    const completion = Math.max(0, Math.min(cap, c));
    return { id: m.id, completion, contribution: (completion * m.weight) / 100, reason_null: null, rule };
  };
  switch (m.direction) {
    case "higher_better": {
      const rule = "Thực tế / mục tiêu (mục tiêu > 0)";
      if (m.actual === null || m.actual === undefined) return none("Chưa có số liệu thực tế", rule);
      if (m.target === null || m.target === undefined) return none("Chưa có mục tiêu", rule);
      if (m.target <= 0) return none("Mục tiêu bằng 0 hoặc âm: cần cấu hình quy tắc riêng, không chia cho 0", rule);
      return done(m.actual / m.target, rule);
    }
    case "lower_better": {
      const rule = "Càng thấp càng tốt: mục tiêu / thực tế, hoặc theo quy tắc mục tiêu 0 đã thống nhất";
      if (m.actual === null || m.actual === undefined) return none("Chưa có số liệu thực tế", rule);
      if (m.target === null || m.target === undefined) return none("Chưa có mục tiêu", rule);
      if (m.target === 0) {
        if (m.zero_target_rule === "exact_zero_full") return done(m.actual === 0 ? 1 : 0, "Mục tiêu 0: đạt 100% khi thực tế bằng 0, ngược lại 0%");
        return none("Mục tiêu bằng 0 chưa có quy tắc tính được duyệt", rule);
      }
      if (m.actual <= 0) return done(cap, rule);
      return done(m.target / m.actual, rule);
    }
    case "binary": {
      const rule = "Nhị phân: đạt = 100%, chưa đạt = 0%";
      if (m.actual === null || m.actual === undefined) return none("Chưa xác nhận đạt hay chưa đạt", rule);
      return done(m.actual >= 1 ? 1 : 0, rule);
    }
    case "milestone": {
      const rule = "Mốc tiến độ: số mốc đạt / tổng số mốc";
      const total = m.milestones_total ?? null;
      const doneN = m.milestones_done ?? null;
      if (total === null || doneN === null) return none("Chưa có dữ liệu mốc tiến độ", rule);
      if (total <= 0) return none("Chưa khai báo mốc tiến độ", rule);
      return done(doneN / total, rule);
    }
  }
}

export interface ScorecardResult {
  metrics: MetricScore[];
  /** Điểm tổng (1 = 100%) chỉ khi mọi KPI đủ dữ liệu và tổng trọng số = 100. */
  total: number | null;
  reason_null: string | null;
  weight_sum: number;
  /** Phần đã có dữ liệu, để hiển thị "tạm tính" nhưng không thay thế điểm tổng. */
  partial_total: number;
}

/** Ví dụ đặc tả: 60% × 90% + 40% × 80% = 86%. */
export function scoreScorecard(metrics: MetricInput[]): ScorecardResult {
  const scores = metrics.map(scoreMetric);
  const weightSum = Math.round(metrics.reduce((s, m) => s + m.weight, 0) * 1000) / 1000;
  const partial = scores.reduce((s, x) => s + (x.contribution ?? 0), 0);
  if (!metrics.length) return { metrics: scores, total: null, reason_null: "Chưa có KPI trong kỳ", weight_sum: 0, partial_total: 0 };
  if (Math.abs(weightSum - 100) > 0.001) return { metrics: scores, total: null, reason_null: `Tổng trọng số là ${weightSum}%, cần đúng 100%`, weight_sum: weightSum, partial_total: partial };
  const missing = scores.filter((s) => s.completion === null);
  if (missing.length) return { metrics: scores, total: null, reason_null: `Chưa đủ dữ liệu: ${missing.length} KPI chưa có số liệu hợp lệ`, weight_sum: weightSum, partial_total: partial };
  return { metrics: scores, total: Math.round(partial * 10000) / 10000, reason_null: null, weight_sum: weightSum, partial_total: partial };
}

export function validateWeights(weights: number[]): string | null {
  if (weights.some((w) => !(w > 0))) return "Mỗi KPI cần trọng số lớn hơn 0";
  const s = Math.round(weights.reduce((a, b) => a + b, 0) * 1000) / 1000;
  return Math.abs(s - 100) > 0.001 ? `Tổng trọng số là ${s}%, cần đúng 100%` : null;
}

export interface OnTimeTask {
  id: string;
  status: string;
  original_due_at: string | null;
  due_at: string | null;
  completed_at: string | null;
  requires_review: boolean;
  reopened?: boolean;
}

export interface OnTimeResult {
  /** null khi mẫu số = 0. */
  rate_original: number | null;
  rate_current: number | null;
  numerator_original: number;
  numerator_current: number;
  denominator: number;
  /** Việc đến hạn (theo hạn gốc) trong kỳ nhưng chưa hoàn thành: báo riêng để chỉ số không đẹp giả tạo. */
  due_not_done: string[];
  excluded: { id: string; reason: string }[];
  definition: string;
}

/**
 * Tỷ lệ đúng hạn = việc được nghiệm thu trong/trước hạn gốc / việc đã nghiệm thu có hạn gốc thuộc kỳ báo cáo.
 * Việc huỷ không tính hoàn thành; việc mở lại không còn tính là hoàn thành. Báo cáo cả theo hạn hiện hành để so sánh.
 */
export function onTimeRate(tasks: OnTimeTask[], period: { from: string; to: string }): OnTimeResult {
  const inPeriod = (iso: string | null) => Boolean(iso && iso >= period.from && iso < period.to);
  const excluded: { id: string; reason: string }[] = [];
  let den = 0;
  let numO = 0;
  let numC = 0;
  const dueNotDone: string[] = [];
  for (const t of tasks) {
    if (t.status === "cancelled") { if (inPeriod(t.original_due_at)) excluded.push({ id: t.id, reason: "Đã huỷ, không tính hoàn thành" }); continue; }
    if (!t.original_due_at) { excluded.push({ id: t.id, reason: "Không có hạn gốc" }); continue; }
    if (!inPeriod(t.original_due_at)) continue;
    if (t.status !== "done" || !t.completed_at) {
      dueNotDone.push(t.id);
      if (t.reopened) excluded.push({ id: t.id, reason: "Đã mở lại, không còn tính hoàn thành" });
      continue;
    }
    den++;
    if (t.completed_at <= t.original_due_at) numO++;
    if (t.completed_at <= (t.due_at ?? t.original_due_at)) numC++;
  }
  return {
    rate_original: den ? numO / den : null,
    rate_current: den ? numC / den : null,
    numerator_original: numO,
    numerator_current: numC,
    denominator: den,
    due_not_done: dueNotDone,
    excluded,
    definition: "Số việc được nghiệm thu trong hoặc trước hạn gốc / số việc đã nghiệm thu có hạn gốc thuộc kỳ báo cáo"
  };
}

/** Tải công việc: chỉ quy ra phần trăm khi có ước lượng và năng lực khả dụng đã xác nhận. */
export function workload(items: { estimate_hours: number | null }[], capacityHours: number | null): { count: number; estimated_hours: number | null; percent: number | null; reason_null: string | null } {
  const count = items.length;
  if (!count) return { count, estimated_hours: 0, percent: capacityHours ? 0 : null, reason_null: capacityHours ? null : "Chưa xác nhận năng lực khả dụng" };
  if (items.some((i) => i.estimate_hours === null || i.estimate_hours === undefined)) return { count, estimated_hours: null, percent: null, reason_null: "Có việc chưa ước lượng công sức: chỉ hiển thị số việc" };
  const est = items.reduce((s, i) => s + (i.estimate_hours ?? 0), 0);
  if (!capacityHours || capacityHours <= 0) return { count, estimated_hours: est, percent: null, reason_null: "Chưa xác nhận năng lực khả dụng" };
  return { count, estimated_hours: est, percent: est / capacityHours, reason_null: null };
}
