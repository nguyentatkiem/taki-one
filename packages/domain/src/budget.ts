/**
 * BudgetEnvelope và reservation (đặc tả mục 13). Khả dụng = trần - đã chi - dự báo nghĩa vụ - đang giữ - đệm an toàn.
 * Không dùng spend báo cáo trễ làm lý do cấp ngân sách vô hạn.
 */
export interface EnvelopeState {
  ceiling_minor: bigint;
  actual_spend_minor: bigint;
  committed_forecast_minor: bigint;
  reserved_minor: bigint;
  safety_buffer_minor: bigint;
  currency: string;
  forecast_reliable: boolean;
}

export function availableInEnvelope(e: EnvelopeState): bigint {
  const avail = e.ceiling_minor - e.actual_spend_minor - e.committed_forecast_minor - e.reserved_minor - e.safety_buffer_minor;
  return avail > 0n ? avail : 0n;
}

export type ReservationDecision =
  | { ok: true; amount_minor: bigint; available_after_minor: bigint }
  | { ok: false; code: "BUDGET_GUARD_REJECTED" | "DATA_NOT_READY" | "VALIDATION_FAILED"; reason_vi: string; available_minor: bigint };

/**
 * Quyết định giữ chỗ. Phải gọi bên trong transaction đã khoá envelope (SELECT ... FOR UPDATE).
 * amount là nghĩa vụ chi bổ sung dự kiến cho phần còn lại của kỳ.
 */
export function decideReservation(e: EnvelopeState, amount_minor: bigint, currency: string): ReservationDecision {
  const available = availableInEnvelope(e);
  if (currency !== e.currency) {
    return { ok: false, code: "VALIDATION_FAILED", reason_vi: `Envelope dùng ${e.currency}, không giữ chỗ bằng ${currency}`, available_minor: available };
  }
  if (amount_minor < 0n) {
    return { ok: false, code: "VALIDATION_FAILED", reason_vi: "Số tiền giữ chỗ không được âm", available_minor: available };
  }
  if (amount_minor > 0n && !e.forecast_reliable) {
    return { ok: false, code: "DATA_NOT_READY", reason_vi: "Chưa ước lượng được nghĩa vụ chi đủ tin cậy, chặn tăng tự động", available_minor: available };
  }
  if (amount_minor > available) {
    return { ok: false, code: "BUDGET_GUARD_REJECTED", reason_vi: "Vượt phần ngân sách khả dụng của envelope", available_minor: available };
  }
  return { ok: true, amount_minor, available_after_minor: available - amount_minor };
}

/**
 * Nghĩa vụ chi bổ sung khi tăng daily budget: delta/ngày × số ngày còn lại trong kỳ.
 * Là ước lượng trần (nền tảng có thể chi khác), dùng cho giữ chỗ chứ không phải dự báo chi thực.
 */
export function incrementalObligation(beforeDailyMinor: bigint, afterDailyMinor: bigint, remainingDays: number): bigint {
  const d = afterDailyMinor - beforeDailyMinor;
  if (d <= 0n) return 0n;
  return d * BigInt(Math.max(0, Math.ceil(remainingDays)));
}

export type ReservationState = "held" | "committed" | "released" | "reconciling";
