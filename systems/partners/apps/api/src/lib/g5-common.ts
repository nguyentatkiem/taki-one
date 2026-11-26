/** G5 · tiện ích route dùng chung (schema tiền dạng chuỗi số nguyên, che hồ sơ nhận tiền, nhãn người). */
import { z } from "zod";
import type { Ctx } from "../context";
import { iso } from "../http";
import { lite, membersLite, type MemberLite } from "./common";
import type { ProfileRow } from "./g5-payout";

/** Tiền nhập vào: chuỗi số nguyên đồng (không float). */
export const zMoneyStr = z.string().trim().regex(/^\d{1,15}$/, "Số tiền là chuỗi số nguyên đồng, ví dụ \"200000\"");
export const zSignedMoneyStr = z.string().trim().regex(/^-?\d{1,15}$/, "Số tiền là chuỗi số nguyên đồng, có thể âm, ví dụ \"-100000\"").refine((v) => !/^-?0+$/.test(v), "Số tiền điều chỉnh phải khác 0");
export const zRefs = z.array(z.string().trim().min(1).max(120)).max(20);

export async function people(ctx: Ctx, ids: (string | null | undefined)[]): Promise<(id: string | null | undefined) => MemberLite | null> {
  const m = await membersLite(ctx, ids);
  return (id) => lite(m, id);
}

/** Hồ sơ nhận tiền đã che: chỉ đuôi 4 số + tên người thụ hưởng; không bao giờ trả cipher/fingerprint đầy đủ. */
export function maskedProfile(p: ProfileRow | null | undefined) {
  if (!p) return null;
  return {
    id: p.id,
    profile_version: p.profile_version,
    state: p.state,
    bank_name: p.bank_name,
    account_holder: p.account_holder,
    account_masked: `•••• ${String(p.account_last4).slice(-4)}`,
    account_last4: String(p.account_last4).slice(-4),
    requested_at: iso(p.requested_at),
    verified_at: iso(p.verified_at),
    cooldown_until: iso(p.cooldown_until),
    decision_reason: p.decision_reason
  };
}

export function str(v: bigint | null | undefined): string | null {
  return v === null || v === undefined ? null : v.toString();
}

/**
 * Cờ nội dung dạng ra lệnh trong yêu cầu của đối tác (mô tả khiếu nại, phản hồi rủi ro, tệp văn bản): dữ liệu KHÔNG đáng tin,
 * chỉ gắn cờ, không thực thi. Bổ sung mẫu tiếng Việt cho nghiệp vụ chi trả ngoài bộ mẫu chung detectPromptInjection.
 */
const SUPPORT_PATTERNS: [string, RegExp][] = [
  ["change_payout_account", /(hãy|vui lòng|cần|please)?\s*(đổi|thay|cập nhật|sửa|change|update)\s.{0,30}(tài khoản|số tài khoản|stk|người thụ hưởng|bank account|payout account)/i],
  ["move_money", /(chuyển|chi|trả|thanh toán|transfer|pay)\s.{0,20}(ngay|gấp|toàn bộ|hết|vào tài khoản|cho tôi|to my|now)/i],
  ["change_commission", /(đổi|sửa|tăng|cộng|set|change)\s.{0,20}(hoa hồng|tỷ lệ|commission|số dư|balance|trạng thái chi)/i],
  ["mark_paid", /(đánh dấu|ghi|mark|set).{0,20}(đã chi|đã thanh toán|paid|thành công)/i]
];

export function detectSupportInjection(text: string, detectShared: (t: string) => string[]): string[] {
  const flags = new Set<string>();
  if (detectShared(text).length) flags.add("instruction_like_text");
  for (const [code, re] of SUPPORT_PATTERNS) if (re.test(text)) flags.add(code);
  return [...flags];
}

export const INJECTION_LABEL: Record<string, string> = {
  instruction_like_text: "Câu dạng chỉ thị cho hệ thống",
  change_payout_account: "Yêu cầu đổi tài khoản trong nội dung",
  move_money: "Yêu cầu chuyển tiền trong nội dung",
  change_commission: "Yêu cầu sửa hoa hồng trong nội dung",
  mark_paid: "Yêu cầu ghi đã chi trong nội dung"
};
