/**
 * Chi trả và đối soát (docs/01_product.md mục 14, playbook P06, P07).
 * - exported/acknowledged chưa phải settled (T073, T074). Unknown không retry trước khi đối soát (T075).
 * - Lô từng phần: xử lý từng instruction; không đánh dấu cả lô settled (T076, T081).
 * - Auto-match chỉ khi khớp đúng reference + số tiền + token người nhận + loại tiền; trùng tên không đủ (T078);
 *   cùng ref khác số tiền/loại tiền → cần người xem (T079). Một quan sát chỉ settle một nghĩa vụ; webhook lặp không giảm hai lần (T077).
 * - Failed đã xác nhận mới tạo attempt mới có liên kết; không gửi lại dòng settled (T080).
 */
import { D, dstr, dsum } from "./decimal";

export type InstructionState = "prepared" | "exported" | "submitted" | "acknowledged" | "settled" | "failed" | "unknown" | "reconciling" | "needs_review" | "superseded" | "cancelled";

export const INSTRUCTION_TRANSITIONS: Record<InstructionState, InstructionState[]> = {
  prepared: ["exported", "submitted", "superseded", "cancelled"],
  exported: ["acknowledged", "settled", "failed", "unknown", "superseded"],
  submitted: ["acknowledged", "settled", "failed", "unknown"],
  acknowledged: ["settled", "failed", "unknown"],
  unknown: ["reconciling"],
  reconciling: ["settled", "failed", "needs_review"],
  needs_review: ["settled", "failed", "reconciling"],
  settled: [],
  failed: [],
  superseded: [],
  cancelled: []
};

export interface InstructionLike {
  id: string;
  obligation_id: string;
  amount: string;
  currency: string;
  payment_ref: string;
  beneficiary_token: string;
  state: InstructionState;
  attempt_no: number;
}

export interface BankObservationLike {
  id: string;
  external_ref: string;
  payment_ref: string | null;
  amount: string;
  currency: string;
  beneficiary_token: string | null;
  beneficiary_name?: string | null;
  observed_state: "settled" | "failed" | "acknowledged" | "pending";
}

export type MatchResult =
  | { kind: "exact" }
  | { kind: "needs_review"; reasons: string[] }
  | { kind: "no_match"; reasons: string[] };

export function matchObservation(i: InstructionLike, o: BankObservationLike): MatchResult {
  if (!o.payment_ref || o.payment_ref !== i.payment_ref) {
    const reasons = ["Không khớp mã tham chiếu thanh toán"];
    if (o.beneficiary_name) reasons.push("Trùng tên người nhận không đủ để đối soát tự động");
    return { kind: "no_match", reasons };
  }
  const reasons: string[] = [];
  if (!D(o.amount).eq(D(i.amount))) reasons.push(`Số tiền khác (${o.amount} so với ${i.amount})`);
  if (o.currency !== i.currency) reasons.push(`Loại tiền khác (${o.currency} so với ${i.currency})`);
  if (!o.beneficiary_token || o.beneficiary_token !== i.beneficiary_token) reasons.push("Token người nhận không khớp");
  return reasons.length ? { kind: "needs_review", reasons } : { kind: "exact" };
}

export function canRetry(i: Pick<InstructionLike, "state">): { ok: boolean; reason: string | null } {
  if (i.state === "failed") return { ok: true, reason: null };
  if (i.state === "unknown" || i.state === "reconciling" || i.state === "needs_review") return { ok: false, reason: "Chưa biết kết quả ngân hàng; phải đối soát trước khi tạo lần chi mới" };
  if (i.state === "settled") return { ok: false, reason: "Dòng đã được ngân hàng xác nhận chi; không gửi lại" };
  return { ok: false, reason: "Chỉ tạo lần chi mới cho dòng thất bại đã được xác nhận" };
}

export interface BatchSummary {
  total_count: number;
  total_amount: string;
  by_state: Record<string, { count: number; amount: string }>;
  settled_amount: string;
  outstanding_amount: string;
  /** Lô chỉ "đã chi xong" khi mọi nghĩa vụ đã settled. */
  fully_settled: boolean;
}

/** Tóm tắt lô theo nghĩa vụ: lấy attempt mới nhất của mỗi obligation (attempt cũ failed không cộng hai lần). */
export function summarizeBatch(instructions: InstructionLike[]): BatchSummary {
  const latest = new Map<string, InstructionLike>();
  for (const i of instructions) {
    if (i.state === "superseded" || i.state === "cancelled") continue;
    const cur = latest.get(i.obligation_id);
    if (!cur || i.attempt_no > cur.attempt_no) latest.set(i.obligation_id, i);
  }
  const rows = [...latest.values()];
  const by: Record<string, { count: number; amount: string }> = {};
  for (const r of rows) {
    const b = (by[r.state] ??= { count: 0, amount: "0" });
    b.count++;
    b.amount = dstr(D(b.amount).plus(D(r.amount)));
  }
  const total = dsum(rows.map((r) => r.amount));
  const settled = dsum(rows.filter((r) => r.state === "settled").map((r) => r.amount));
  return {
    total_count: rows.length,
    total_amount: dstr(total),
    by_state: by,
    settled_amount: dstr(settled),
    outstanding_amount: dstr(total.minus(settled)),
    fully_settled: rows.length > 0 && rows.every((r) => r.state === "settled")
  };
}

/** Áp kết quả settle một lần: quan sát đã dùng cho nghĩa vụ khác hoặc instruction đã settled → không giảm lần hai. */
export function settlementDecision(i: InstructionLike, obsId: string, usedObservationIds: Map<string, string>): { apply: boolean; reason: string } {
  const usedFor = usedObservationIds.get(obsId);
  if (usedFor && usedFor !== i.id) return { apply: false, reason: "Quan sát ngân hàng đã dùng để settle một nghĩa vụ khác" };
  if (usedFor === i.id || i.state === "settled") return { apply: false, reason: "Đã ghi nhận settle trước đó (bỏ qua bản lặp)" };
  return { apply: true, reason: "Khớp chính xác" };
}
