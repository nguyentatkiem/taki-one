/**
 * QUYỀN BẢN GHI (nguồn duy nhất). Đặc tả mục 2 và 17; AC01, AC02, AC03, AC14, AC38.
 *
 * - Tenant luôn từ phiên (RLS ở DB chặn đọc chéo doanh nghiệp kể cả khi code quên điều kiện).
 * - Nhân viên: vai trò quyết định loại thao tác; phạm vi đối tác:
 *     · owner/channel_manager/reconciler/approver/finance/risk_officer/auditor: mọi đối tác trong doanh nghiệp (theo grant vai trò);
 *     · sales: chỉ đối tác có lead mà mình là sales owner (số tổng hợp, không thấy tài khoản nhận tiền);
 *     · tech_admin: không đọc dữ liệu đối tác hay tiền (AC03).
 * - Đối tác (cổng): CHỈ partner_id của phiên; đổi URL sang đối tác khác → 404 nhất quán, không lộ tồn tại/số dư (AC02).
 * - Ngoài phạm vi đọc → 404 NOT_FOUND (không lộ tên, tổng, tồn tại). Có đọc nhưng thiếu quyền thao tác → 403.
 */
import { DomainError, type Permission } from "@taki/contracts";
import type { Ctx, PartnerInfo } from "../context";

export interface PartnerRow {
  id: string;
  code: string;
  name: string;
  kind: string;
  status: string;
  owner_member_id: string | null;
  legal_name: string | null;
  contact_masked: string | null;
  channels: string[];
  display_consent: boolean;
  created_at: string;
  version: number;
}

const ALL_PARTNERS_ROLES = new Set(["owner", "channel_manager", "reconciler", "approver", "finance", "risk_officer", "auditor"]);

/** "all" = mọi đối tác của doanh nghiệp; mảng = danh sách id được xem. Phiên cổng → chỉ chính mình. */
export async function visiblePartnerIds(ctx: Ctx): Promise<"all" | string[]> {
  if (ctx.actorKind === "partner") return ctx.partner ? [ctx.partner.id] : [];
  if (!ctx.has("partner.read") && !ctx.has("lead.read")) return [];
  if (ctx.roles.some((r) => ALL_PARTNERS_ROLES.has(r))) return "all";
  if (ctx.roles.includes("sales")) {
    const rows = await ctx.q<{ partner_id: string }>("SELECT DISTINCT partner_id FROM referrals WHERE sales_owner_member_id = $1", [ctx.member.id]);
    return rows.map((r) => r.partner_id);
  }
  return [];
}

/** Điều kiện SQL lọc partner_id theo phạm vi. Trả { sql, params } để ghép vào WHERE (cột partner_id của bảng cho trước). */
export async function partnerFilter(ctx: Ctx, column = "partner_id", startIndex = 1): Promise<{ sql: string; params: unknown[] }> {
  const v = await visiblePartnerIds(ctx);
  if (v === "all") return { sql: "TRUE", params: [] };
  return { sql: `${column} = ANY($${startIndex})`, params: [v] };
}

export async function canSeePartner(ctx: Ctx, partnerId: string | null | undefined): Promise<boolean> {
  if (!partnerId) return false;
  const v = await visiblePartnerIds(ctx);
  return v === "all" || v.includes(partnerId);
}

/** Đối tác theo id hoặc mã (P-001) trong phạm vi; ngoài phạm vi → 404 (AC02). Ghi audit từ chối khi là phiên cổng dò URL. */
export async function requirePartner(ctx: Ctx, idOrCode: string): Promise<PartnerRow> {
  const row = (await ctx.q<PartnerRow>("SELECT id, code, name, kind, status, owner_member_id, legal_name, contact_masked, channels, display_consent, created_at, version FROM partners WHERE id = $1 OR code = $1", [idOrCode]))[0];
  if (!row || !(await canSeePartner(ctx, row.id))) {
    if (ctx.actorKind === "partner") await auditDenied(ctx, "partner", idOrCode, "Đối tác truy cập hồ sơ không thuộc mình");
    throw new DomainError("NOT_FOUND");
  }
  return row;
}

/** Phiên cổng bắt buộc; trả đối tác của phiên. */
export function portalPartner(ctx: Ctx): PartnerInfo {
  return ctx.requirePartnerSession();
}

/** Dòng hàng (O-001-L1) hoặc đơn (O-001) trong phạm vi người xem. Phiên cổng chỉ thấy dòng đã ghi nhận cho mình. */
export async function requireLine(ctx: Ctx, idOrOrder: string): Promise<Record<string, any>> {
  const row = (await ctx.q("SELECT * FROM order_lines WHERE id = $1 OR order_id = $1 ORDER BY line_no LIMIT 1", [idOrOrder]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  if (ctx.actorKind === "partner") {
    if (row.partner_id !== ctx.partner?.id) {
      await auditDenied(ctx, "order_line", idOrOrder, "Đối tác truy cập đơn không ghi nhận cho mình");
      throw new DomainError("NOT_FOUND");
    }
    return row;
  }
  if (!ctx.has("order.read")) throw new DomainError("NOT_FOUND");
  // Dòng chưa có người hưởng (none/pending_review) chỉ người có phạm vi toàn doanh nghiệp được xem; phạm vi hẹp chỉ dòng của đối tác trong phạm vi
  const scope = await visiblePartnerIds(ctx);
  if (scope !== "all" && (!row.partner_id || !scope.includes(row.partner_id))) throw new DomainError("NOT_FOUND");
  return row;
}

/** Tài khoản nhận tiền: quyền riêng; admin kỹ thuật bị chặn kể cả có quyền quản trị (AC03). */
export function requirePayoutProfileRead(ctx: Ctx): void {
  if (!ctx.has("payout_profile.read_masked")) throw new DomainError("SCOPE_DENIED", "Tài khoản nhận tiền chỉ người có quyền riêng được xem (đã che)");
}

export function requirePerm(ctx: Ctx, p: Permission): void {
  ctx.require(p);
}

/** Ghi nhận truy cập bị từ chối (dò URL/ID) vào nhật ký, không lộ dữ liệu. Gọi NGOÀI ctx.tx. */
export async function auditDenied(ctx: Ctx, objectType: string, objectId: string, summary: string): Promise<void> {
  await ctx.tx((q) => ctx.audit(q, { action: "access.denied", object_type: objectType, object_id: objectId.slice(0, 80), summary, outcome: "denied" }));
}

/** Che khách cho đối tác: chỉ mã khách đã che, không số điện thoại/tên (AC14, M36). */
export function maskCustomerForPartner<T extends Record<string, any>>(row: T): Omit<T, "customer_ref" | "contact_masked" | "sales_owner_member_id" | "crm_lead_ref" | "organization" | "contact_hash" | "note"> {
  const { customer_ref: _a, contact_masked: _b, sales_owner_member_id: _c, crm_lead_ref: _d, organization: _e, contact_hash: _f, note: _g, ...rest } = row;
  return rest;
}
