/** Tiện ích dùng chung cho route G3 (đọc NGOÀI ctx.tx). */
import type { Queryable, Row } from "@taki/db";
import { DomainError, LEAD_PUBLIC_RESULT, LEAD_STATE, permissionsForRoles, type Permission } from "@taki/contracts";
import type { Ctx } from "../../context";
import { visiblePartnerIds } from "../../lib/access";
import type { Read } from "../../lib/g3-lead";

export interface PartnerLite {
  id: string;
  code: string;
  name: string;
  kind: string;
  status: string;
}

/** Đọc bằng ctx.q (mỗi câu một transaction ngắn, KHÔNG dùng trong ctx.tx). */
export const readCtx = (ctx: Ctx): Read => (sql, params) => ctx.q(sql, params);

/** Queryable chỉ đọc dựa trên ctx.q, cho hàm lib nhận q (blockingReason...) khi gọi ngoài transaction. */
export const queryableOf = (ctx: Ctx): Queryable => ({ query: async <T extends Row = Row>(sql: string, params?: unknown[]) => ({ rows: (await ctx.q<T>(sql, params)) as T[] }) });

export async function partnersLite(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, PartnerLite>> {
  const uniq = [...new Set(ids.filter(Boolean) as string[])];
  const out = new Map<string, PartnerLite>();
  if (!uniq.length) return out;
  for (const p of await ctx.q<PartnerLite>("SELECT id, code, name, kind, status FROM partners WHERE id = ANY($1::text[])", [uniq])) out.set(p.id, p);
  return out;
}

export function plite(map: Map<string, PartnerLite>, id: string | null | undefined): PartnerLite | null {
  return id ? map.get(id) ?? null : null;
}

/** Đối tác theo id hoặc mã (P-001); không thấy → null. */
export async function partnerByRef(ctx: Ctx, ref: string): Promise<PartnerLite | null> {
  return (await ctx.q<PartnerLite>("SELECT id, code, name, kind, status FROM partners WHERE id = $1 OR code = $1", [ref]))[0] ?? null;
}

/**
 * Điều kiện SQL phạm vi lead cho nhân viên: theo đối tác được xem; vai trò sales chỉ thấy lead mình phụ trách.
 * Trả { sql, params } với chỉ số tham số bắt đầu từ start.
 */
export async function leadScope(ctx: Ctx, alias = "r", start = 1): Promise<{ sql: string; params: unknown[] }> {
  const v = await visiblePartnerIds(ctx);
  if (v === "all") return { sql: "TRUE", params: [] };
  if (ctx.roles.includes("sales")) return { sql: `(${alias}.partner_id = ANY($${start}::text[]) AND ${alias}.sales_owner_member_id = $${start + 1})`, params: [v, ctx.member.id] };
  return { sql: `${alias}.partner_id = ANY($${start}::text[])`, params: [v] };
}

export function leadStateLabel(s: string): string {
  return LEAD_STATE[s]?.label ?? s;
}

export function publicResultLabel(s: string): string {
  return LEAD_PUBLIC_RESULT[s]?.label ?? s;
}

/** Thông điệp công bố cho đối tác theo kết quả tiếp nhận (không lộ owner, hồ sơ, tên khách). */
export function publicResultMessage(s: string): string {
  if (s === "receivable") return "Có thể tiếp nhận. Thông tin được chuyển để kiểm tra và phân công; chưa phải lead được chấp nhận.";
  if (s === "needs_check") return "Cần kiểm tra. Bộ phận phụ trách sẽ xem xét nguồn trước khi tiếp nhận.";
  return "Không đủ điều kiện tiếp nhận theo quy định chương trình.";
}

/** Người dùng có các quyền (theo vai trò hiện hành) hay không: dùng kiểm tra người được phân công. */
export async function memberHasPerms(ctx: Ctx, memberId: string, perms: string[]): Promise<{ ok: boolean; kind: string | null; status: string | null }> {
  const m = (await ctx.q<{ kind: string; status: string }>("SELECT kind, status FROM members WHERE id = $1", [memberId]))[0];
  if (!m) return { ok: false, kind: null, status: null };
  const rows = await ctx.q<{ roles: string[] }>("SELECT roles FROM memberships WHERE member_id = $1 AND status = 'active'", [memberId]);
  const set = permissionsForRoles(rows.flatMap((r) => r.roles ?? []));
  return { ok: m.kind === "employee" && m.status === "active" && perms.every((p) => set.has(p as Permission)), kind: m.kind, status: m.status };
}

export function notFound(): never {
  throw new DomainError("NOT_FOUND");
}

/** Thành viên cổng của các đối tác (để gửi thông báo cho đối tác). */
export async function portalMembersOf(q: Queryable, partnerIds: string[]): Promise<string[]> {
  if (!partnerIds.length) return [];
  return (await q.query<{ id: string }>("SELECT id FROM members WHERE partner_id = ANY($1::text[]) AND kind = 'partner' AND status = 'active'", [partnerIds])).rows.map((r) => r.id);
}
