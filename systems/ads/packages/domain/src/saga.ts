/**
 * Điều phối nhiều nền tảng là saga có trạng thái partial, không giả atomic (đặc tả mục 13, S15).
 * Thứ tự: giảm trước, tăng sau để không vượt trần tạm thời.
 */
export interface AllocationStep {
  channel: string;
  target_id: string;
  before_minor: bigint;
  after_minor: bigint;
}

export function orderSagaSteps(steps: AllocationStep[]): AllocationStep[] {
  return [...steps].sort((a, b) => {
    const da = a.after_minor - a.before_minor;
    const db = b.after_minor - b.before_minor;
    return da < db ? -1 : da > db ? 1 : 0;
  });
}

export type StepOutcome = "verified" | "failed" | "unknown" | "skipped";

export interface SagaSummary {
  state: "verified" | "partial" | "failed" | "reconciling";
  applied_delta_minor: bigint;
  remaining_steps: AllocationStep[];
  message_vi: string;
}

export function summarizeSaga(steps: AllocationStep[], outcomes: Record<string, StepOutcome>): SagaSummary {
  let applied = 0n;
  const remaining: AllocationStep[] = [];
  let anyUnknown = false;
  let anyOk = false;
  let anyFail = false;
  for (const s of steps) {
    const o = outcomes[s.target_id] ?? "skipped";
    if (o === "verified") {
      applied += s.after_minor - s.before_minor;
      anyOk = true;
    } else {
      if (o === "unknown") anyUnknown = true;
      if (o === "failed" || o === "skipped") anyFail = true;
      remaining.push(s);
    }
  }
  if (anyUnknown) return { state: "reconciling", applied_delta_minor: applied, remaining_steps: remaining, message_vi: "Có thao tác chưa rõ kết quả, đang đối soát trước khi tính bù" };
  if (!anyFail) return { state: "verified", applied_delta_minor: applied, remaining_steps: [], message_vi: "Tất cả thao tác đã xác minh" };
  if (!anyOk) return { state: "failed", applied_delta_minor: 0n, remaining_steps: remaining, message_vi: "Không thao tác nào thành công, cấu hình giữ nguyên" };
  return { state: "partial", applied_delta_minor: applied, remaining_steps: remaining, message_vi: "Thành công một phần: giữ trạng thái thật, tính lại ngân sách và đề xuất bù, không tự rollback bằng tăng ngân sách" };
}

/** Kiểm tra phân bổ: tổng trong envelope, từng kênh trong min/max. */
export function validateAllocation(vector: Record<string, bigint>, constraints: { total_minor: bigint; min: Record<string, bigint>; max: Record<string, bigint>; locked?: Record<string, bigint> }): string[] {
  const errs: string[] = [];
  const total = Object.values(vector).reduce((a, b) => a + b, 0n);
  if (total > constraints.total_minor) errs.push("Tổng phân bổ vượt ngân sách envelope");
  for (const [ch, v] of Object.entries(vector)) {
    if (constraints.min[ch] !== undefined && v < constraints.min[ch]) errs.push(`${ch} thấp hơn mức tối thiểu`);
    if (constraints.max[ch] !== undefined && v > constraints.max[ch]) errs.push(`${ch} vượt mức tối đa`);
    if (constraints.locked?.[ch] !== undefined && v !== constraints.locked[ch]) errs.push(`${ch} đang bị khoá, không đổi giá trị`);
  }
  return errs;
}
