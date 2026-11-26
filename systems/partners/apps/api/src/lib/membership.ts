/**
 * Điều kiện dùng membership cho hoạt động MỚI (link, coupon, referral, ghi nhận mới). Đặc tả mục 3; AC06, AC07.
 * - Membership phải Active, trong ngày hiệu lực; đối tác không Suspended/Terminated.
 * - Phải đã chấp thuận đúng phiên bản điều khoản đang yêu cầu (thay đổi trọng yếu → cần chấp thuận lại; KHÔNG ghi là đã chấp thuận).
 * Khoá/chấm dứt chỉ chặn hoạt động mới; KHÔNG xoá hoa hồng đã phát sinh hay lịch sử.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { localParts } from "@taki/domain";

export interface MembershipRow {
  id: string;
  code: string;
  partner_id: string;
  program_id: string;
  state: string;
  agreement_code: string;
  agreement_version_required: number;
  agreement_version_accepted: number | null;
  valid_from: string | null;
  valid_to: string | null;
  partner_status: string;
  version: number;
}

export async function loadMembership(q: Queryable, membershipIdOrCode: string): Promise<MembershipRow | null> {
  return (await q.query<MembershipRow>("SELECT m.id, m.code, m.partner_id, m.program_id, m.state, m.agreement_code, m.agreement_version_required, m.agreement_version_accepted, m.valid_from::text, m.valid_to::text, p.status AS partner_status, m.version FROM partner_memberships m JOIN partners p ON p.id = m.partner_id WHERE m.id = $1 OR m.code = $1", [membershipIdOrCode])).rows[0] ?? null;
}

/** Lý do membership chưa dùng được cho hoạt động mới; null = dùng được. */
export function membershipBlocker(m: MembershipRow, atIso: string): { code: "MEMBERSHIP_INACTIVE" | "TERMS_NOT_ACCEPTED"; message: string } | null {
  const today = localParts(atIso, "Asia/Ho_Chi_Minh").date;
  if (m.partner_status === "suspended" || m.partner_status === "terminated") return { code: "MEMBERSHIP_INACTIVE", message: `Đối tác đang ${m.partner_status === "suspended" ? "tạm khoá" : "đã chấm dứt"}: chặn hoạt động mới, giữ nguyên lịch sử và nghĩa vụ cũ` };
  if (m.state !== "active") return { code: "MEMBERSHIP_INACTIVE", message: `Membership ${m.code} đang ở trạng thái ${m.state}: chưa tạo được hoạt động mới` };
  if (m.valid_from && today < m.valid_from.slice(0, 10)) return { code: "MEMBERSHIP_INACTIVE", message: "Membership chưa tới ngày hiệu lực" };
  if (m.valid_to && today >= m.valid_to.slice(0, 10)) return { code: "MEMBERSHIP_INACTIVE", message: "Membership đã hết hiệu lực" };
  if ((m.agreement_version_accepted ?? 0) < m.agreement_version_required) return { code: "TERMS_NOT_ACCEPTED", message: `Cần chấp thuận ${m.agreement_code} v${m.agreement_version_required} trước khi tạo hoạt động mới (đã chấp thuận v${m.agreement_version_accepted ?? 0})` };
  return null;
}

/** Ném lỗi nếu membership không dùng được. partnerId (tuỳ chọn): membership phải thuộc đối tác này (phiên cổng). */
export async function assertMembershipUsable(q: Queryable, membershipIdOrCode: string, atIso: string, partnerId?: string): Promise<MembershipRow> {
  const m = await loadMembership(q, membershipIdOrCode);
  if (!m || (partnerId && m.partner_id !== partnerId)) throw new DomainError("NOT_FOUND", "Không tìm thấy membership trong phạm vi của bạn");
  const b = membershipBlocker(m, atIso);
  if (b) throw new DomainError(b.code, b.message, { context: { membership: m.code } });
  return m;
}
