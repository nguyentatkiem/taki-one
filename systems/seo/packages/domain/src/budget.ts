/**
 * Ngân sách: estimate → reserve → settle actual → release phần dư. Không gộp reserved vào actual;
 * không tự nâng cap (T081-T084).
 */
export interface BudgetState { cap_minor: bigint; settled_minor: bigint; reserved_minor: bigint }

export function available(b: BudgetState): bigint {
  const a = b.cap_minor - b.settled_minor - b.reserved_minor;
  return a > 0n ? a : 0n;
}

export function canReserve(b: BudgetState, amount: bigint): { ok: boolean; available: bigint; reason: string | null } {
  const av = available(b);
  if (amount <= 0n) return { ok: false, available: av, reason: "Ước tính chi phí phải > 0" };
  if (amount > av) return { ok: false, available: av, reason: `Cần ${amount} nhưng chỉ còn ${av} trong hạn mức` };
  return { ok: true, available: av, reason: null };
}

export function settle(b: BudgetState, reserved: bigint, actual: bigint): BudgetState & { released: bigint; overrun: bigint } {
  const released = actual < reserved ? reserved - actual : 0n;
  const overrun = actual > reserved ? actual - reserved : 0n;
  return { cap_minor: b.cap_minor, settled_minor: b.settled_minor + actual, reserved_minor: b.reserved_minor - reserved, released, overrun };
}
