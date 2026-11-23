/** G4 · tiện ích dùng chung cho các route lương/quy tắc/thuế: schema zod, tên người dùng, kiểm tra lại quyền trong job. */
import { z } from "zod";
import { DomainError, permissionsForRoles, type Permission } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { localParts, type Clock } from "@taki/domain";
import type { Ctx } from "../../context";
import { entityAllowed, membershipActive, type MembershipRow } from "../../context";

export const zDecimal = z.string().trim().regex(/^-?\d{1,15}(\.\d{1,6})?$/, "Số thập phân dạng chuỗi, ví dụ '20000000' hoặc '0.05'");
export const zMoneyPos = z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/, "Số tiền dạng chuỗi không âm, ví dụ '20000000'");
export const zRate = z.string().trim().regex(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/, "Tỷ lệ dạng chuỗi từ 0 đến 1, ví dụ '0.05'");
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
export const zPeriod = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Kỳ dạng YYYY-MM");
export const zId = z.string().trim().min(1).max(120);
export const zReason = z.string().trim().min(5, "Tối thiểu 5 ký tự").max(2000);

/** Tên người dùng (bảng hệ thống, chỉ gọi ngoài transaction). */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x) && !String(x).startsWith("emp:") && x !== "system"))];
  if (!list.length) return new Map();
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  return new Map(r.rows.map((x) => [x.id, x.name]));
}

/** Kiểm tra lại quyền người tạo job ngay trước side effect (membership còn hiệu lực, còn quyền, còn pháp nhân). Trả lý do từ chối hoặc null. */
export async function recheckActor(q: Queryable, clock: Clock, userId: string | null | undefined, entityId: string, perm: Permission): Promise<string | null> {
  if (!userId) return "Không xác định người yêu cầu";
  const m = (await q.query<MembershipRow>("SELECT id, roles, legal_entity_ids, scope_mode, unit_ids, employment_id, field_denies, status, valid_from::text, valid_to::text FROM memberships WHERE user_id = $1", [userId])).rows[0];
  const today = localParts(clock.now(), "Asia/Ho_Chi_Minh").date;
  if (!membershipActive(m, today)) return "Người yêu cầu không còn là thành viên hoạt động";
  if (!entityAllowed(m, entityId)) return "Người yêu cầu không còn phạm vi pháp nhân này";
  if (m.scope_mode !== "entity") return "Người yêu cầu không có phạm vi toàn pháp nhân";
  if (!permissionsForRoles(m.roles).has(perm)) return `Người yêu cầu không còn quyền ${perm}`;
  return null;
}

/** Đọc quyền xem số tiền cá nhân: payroll role + trường comp không bị chặn. */
export function canSeeAmounts(ctx: Ctx): boolean {
  return ctx.canSeeField("comp") && (ctx.has("payroll.read") || ctx.has("comp.read"));
}

export function requirePayrollView(ctx: Ctx) {
  ctx.requireAny("payroll.read", "overview.payroll_aggregate");
}

export function notFound(): never {
  throw new DomainError("NOT_FOUND");
}

export const STATUS_LABEL_RUN: Record<string, string> = {
  draft: "Nháp", calculating: "Đang tính", calculated: "Đã tính", failed: "Lỗi khi tính", checked: "Đã kiểm tra", approved: "Đã duyệt", locked: "Đã khoá (chưa phải đã chi)", cancelled: "Đã huỷ / thay thế"
};
