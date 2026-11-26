/**
 * Sổ phép dạng ledger (docs/01_product.md mục 9, playbook P03):
 * available = opening + accrual + carryover + adjustments − taken − reserved − expired.
 * Mỗi entry có khoá nguồn duy nhất (source_type + source_id + operation + revision) nên duyệt hai lần,
 * huỷ hai lần hay replay không ghi trùng (T042, T043). Đơn vị gốc là phút; ngày là quy đổi theo policy.
 */
export type LedgerKind = "opening" | "accrual" | "carryover" | "adjustment" | "taken" | "reserve" | "release" | "expire";

export interface LedgerEntry {
  kind: LedgerKind;
  /** Phút, luôn dương; dấu do kind quyết định (adjustment cho phép âm). */
  minutes: number;
  source_type: string;
  source_id: string;
  operation: string;
  revision: number;
  effective_date: string;
}

export interface LeaveBalance {
  opening: number;
  accrual: number;
  carryover: number;
  adjustment: number;
  taken: number;
  reserved: number;
  expired: number;
  available: number;
}

export function ledgerKey(e: Pick<LedgerEntry, "source_type" | "source_id" | "operation" | "revision">): string {
  return `${e.source_type}:${e.source_id}:${e.operation}:${e.revision}`;
}

/** Tính số dư từ ledger (phút). Entry trùng khoá chỉ tính một lần. asOf (YYYY-MM-DD) lọc theo ngày hiệu lực. */
export function balanceOf(entries: LedgerEntry[], asOf?: string): LeaveBalance {
  const seen = new Set<string>();
  const b: LeaveBalance = { opening: 0, accrual: 0, carryover: 0, adjustment: 0, taken: 0, reserved: 0, expired: 0, available: 0 };
  for (const e of entries) {
    if (asOf && e.effective_date > asOf) continue;
    const k = ledgerKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    switch (e.kind) {
      case "opening": b.opening += e.minutes; break;
      case "accrual": b.accrual += e.minutes; break;
      case "carryover": b.carryover += e.minutes; break;
      case "adjustment": b.adjustment += e.minutes; break;
      case "taken": b.taken += e.minutes; break;
      case "reserve": b.reserved += e.minutes; break;
      case "release": b.reserved -= e.minutes; break;
      case "expire": b.expired += e.minutes; break;
    }
  }
  b.available = b.opening + b.accrual + b.carryover + b.adjustment - b.taken - b.reserved - b.expired;
  return b;
}

export function toDays(minutes: number, minutesPerDay = 480): string {
  const v = minutes / minutesPerDay;
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/** Bút toán khi gửi đơn (giữ chỗ theo policy). */
export function reserveEntries(requestId: string, revision: number, minutes: number, date: string): LedgerEntry[] {
  return [{ kind: "reserve", minutes, source_type: "leave_request", source_id: requestId, operation: "reserve", revision, effective_date: date }];
}

/** Bút toán khi duyệt: giải phóng giữ chỗ và ghi đã dùng. */
export function approveEntries(requestId: string, revision: number, minutes: number, date: string, hadReservation: boolean): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  if (hadReservation) out.push({ kind: "release", minutes, source_type: "leave_request", source_id: requestId, operation: "release_on_approve", revision, effective_date: date });
  out.push({ kind: "taken", minutes, source_type: "leave_request", source_id: requestId, operation: "take", revision, effective_date: date });
  return out;
}

/** Bút toán khi huỷ/từ chối: giải phóng đúng lượng đang giữ hoặc hoàn lại phần đã dùng (nếu kỳ chưa khoá). */
export function cancelEntries(requestId: string, revision: number, state: { reserved: number; taken: number }, date: string): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  if (state.reserved > 0) out.push({ kind: "release", minutes: state.reserved, source_type: "leave_request", source_id: requestId, operation: "release_on_cancel", revision, effective_date: date });
  if (state.taken > 0) out.push({ kind: "adjustment", minutes: state.taken, source_type: "leave_request", source_id: requestId, operation: "reverse_taken", revision, effective_date: date });
  return out;
}

/** Trạng thái giữ chỗ/đã dùng của một đơn tính từ ledger (để huỷ không trả lại hai lần). */
export function requestPosition(entries: LedgerEntry[], requestId: string): { reserved: number; taken: number } {
  let reserved = 0;
  let taken = 0;
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.source_id !== requestId) continue;
    const k = ledgerKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    if (e.kind === "reserve") reserved += e.minutes;
    if (e.kind === "release") reserved -= e.minutes;
    if (e.kind === "taken") taken += e.minutes;
    if (e.kind === "adjustment" && e.operation === "reverse_taken") taken -= e.minutes;
  }
  return { reserved: Math.max(0, reserved), taken: Math.max(0, taken) };
}

/** Kiểm tra đủ số dư; hết phép không tự chuyển nghỉ không lương (cần lựa chọn của người dùng). */
export function checkSufficient(balance: LeaveBalance, requestMinutes: number): { ok: boolean; shortfall: number } {
  const shortfall = Math.max(0, requestMinutes - balance.available);
  return { ok: shortfall === 0, shortfall };
}
