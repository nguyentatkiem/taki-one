/**
 * Quyền bản ghi (record ACL) của TAKI CRM (đặc tả mục 17, 20; AC20, AC29). Một nguồn duy nhất cho API, danh sách, đếm, tìm kiếm,
 * xuất dữ liệu, tệp và retrieval AI: mọi chỗ đọc khách hàng/lead/cơ hội PHẢI đi qua các hàm ở đây.
 *
 * Phạm vi theo vai trò (packages/contracts permissions.ts):
 * - tenant (GĐ kinh doanh): mọi bản ghi của doanh nghiệp
 * - team (trưởng nhóm): bản ghi của đội mình phụ trách (team_id ∈ ledTeamIds) + bản ghi được giao/chia sẻ
 * - own (sales): bản ghi được giao (owner) + được chia sẻ (record_shares còn hạn, chưa thu hồi) + lead mình là người trực hàng chờ
 * - shared_only (marketing): chỉ bản ghi được chia sẻ + lead do mình nhập
 * - handoff (CSKH): khách hàng/cơ hội đã được bàn giao cho mình (hoặc cho đội CSKH chưa chỉ định người)
 * - finance (tài chính): cơ hội đã thắng/có đơn hàng và khách hàng tương ứng, CHỈ ĐỌC để đối soát
 * - none (quản trị kỹ thuật): không đọc nội dung khách hàng
 * Ngoài phạm vi → 404 NOT_FOUND (không lộ bản ghi có tồn tại). Trong phạm vi đọc nhưng không được sửa → 403 SCOPE_DENIED.
 * Gọi các hàm require* NGOÀI ctx.tx (PGlite một kết nối).
 */
import { DomainError } from "@taki/contracts";
import { maskEmail, maskPhone } from "@taki/domain";
import type { Ctx } from "../context";

export type Access = "none" | "read" | "edit";
type ObjType = "lead" | "customer" | "opportunity";

function p(params: unknown[], v: unknown): string {
  params.push(v);
  return `$${params.length}`;
}

/** Đội trong phạm vi "team": đội mình là trưởng. */
export function scopeTeams(ctx: Ctx): string[] {
  return ctx.scope === "team" ? ctx.ledTeamIds : [];
}

/** Điều kiện SQL: bản ghi được chia sẻ cho người xem (theo người hoặc đội), còn hạn, chưa thu hồi. Dùng cho lọc "của tôi + được chia sẻ". */
export function recordShareSql(ctx: Ctx, type: ObjType, idExpr: string, params: unknown[], access: "read" | "edit" = "read"): string {
  return shareSql(ctx, type, idExpr, params, access);
}

function shareSql(ctx: Ctx, type: ObjType, idExpr: string, params: unknown[], access: "read" | "edit" = "read"): string {
  const me = p(params, ctx.member.id);
  const teams = p(params, ctx.teamIds);
  const now = p(params, ctx.nowIso());
  return `EXISTS (SELECT 1 FROM record_shares rs WHERE rs.object_type = '${type}' AND rs.object_id = ${idExpr} AND rs.revoked_at IS NULL AND (rs.expires_at IS NULL OR rs.expires_at > ${now}) AND (rs.member_id = ${me} OR rs.team_id = ANY(${teams}))${access === "edit" ? " AND rs.access = 'edit'" : ""})`;
}

/** Điều kiện SQL: lead alias đọc được. */
export function leadVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (ctx.scope === "tenant") return "TRUE";
  const parts: string[] = [shareSql(ctx, "lead", `${alias}.id`, params)];
  if (ctx.scope === "own" || ctx.scope === "team") {
    const me = p(params, ctx.member.id);
    parts.push(`${alias}.owner_id = ${me}`, `${alias}.duty_member_id = ${me}`);
  }
  if (ctx.scope === "team" && ctx.ledTeamIds.length) parts.push(`${alias}.team_id = ANY(${p(params, ctx.ledTeamIds)})`);
  if (ctx.scope === "shared_only") parts.push(`${alias}.created_by = ${p(params, ctx.member.id)}`);
  return `(${parts.join(" OR ")})`;
}

function handoffSql(ctx: Ctx, oppExpr: string | null, custExpr: string | null, params: unknown[]): string | null {
  if (!ctx.extraScopes.includes("handoff")) return null;
  const me = p(params, ctx.member.id);
  const cond = `h.status <> 'not_sent' AND (h.receiver_member_id = ${me} OR h.receiver_member_id IS NULL)`;
  if (oppExpr) return `EXISTS (SELECT 1 FROM handoffs h WHERE h.opportunity_id = ${oppExpr} AND ${cond})`;
  return `EXISTS (SELECT 1 FROM handoffs h WHERE h.customer_id = ${custExpr} AND ${cond})`;
}

/** Điều kiện SQL: cơ hội alias đọc được. */
export function opportunityVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (ctx.scope === "tenant") return "TRUE";
  const parts: string[] = [shareSql(ctx, "opportunity", `${alias}.id`, params), shareSql(ctx, "customer", `${alias}.customer_id`, params)];
  if (ctx.scope === "own" || ctx.scope === "team") parts.push(`${alias}.owner_id = ${p(params, ctx.member.id)}`);
  if (ctx.scope === "team" && ctx.ledTeamIds.length) parts.push(`${alias}.team_id = ANY(${p(params, ctx.ledTeamIds)})`);
  const h = handoffSql(ctx, `${alias}.id`, null, params);
  if (h) parts.push(h);
  if (ctx.extraScopes.includes("finance")) parts.push(`(${alias}.status = 'won' OR EXISTS (SELECT 1 FROM order_links ol WHERE ol.opportunity_id = ${alias}.id))`);
  return `(${parts.join(" OR ")})`;
}

/** Điều kiện SQL: khách hàng alias đọc được (chủ sở hữu, đội, chia sẻ, có cơ hội/lead đọc được, bàn giao, đối soát). */
export function customerVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  // Cùng điều kiện với customerAccess: thiếu quyền customer.read thì không đọc hồ sơ khách nào
  if (!ctx.has("customer.read")) return "FALSE";
  if (ctx.scope === "tenant") return "TRUE";
  const parts: string[] = [shareSql(ctx, "customer", `${alias}.id`, params)];
  if (ctx.scope === "own" || ctx.scope === "team") {
    const me = p(params, ctx.member.id);
    parts.push(`${alias}.owner_id = ${me}`, `EXISTS (SELECT 1 FROM opportunities o2 WHERE o2.customer_id = ${alias}.id AND o2.owner_id = ${me})`);
  }
  if (ctx.scope === "team" && ctx.ledTeamIds.length) {
    const teams = p(params, ctx.ledTeamIds);
    parts.push(`${alias}.team_id = ANY(${teams})`, `EXISTS (SELECT 1 FROM opportunities o3 WHERE o3.customer_id = ${alias}.id AND o3.team_id = ANY(${teams}))`);
  }
  parts.push(`EXISTS (SELECT 1 FROM opportunities o4 WHERE o4.customer_id = ${alias}.id AND ${shareSql(ctx, "opportunity", "o4.id", params)})`);
  const h = handoffSql(ctx, null, `${alias}.id`, params);
  if (h) parts.push(h);
  if (ctx.extraScopes.includes("finance")) parts.push(`EXISTS (SELECT 1 FROM opportunities o5 WHERE o5.customer_id = ${alias}.id AND (o5.status = 'won' OR EXISTS (SELECT 1 FROM order_links ol WHERE ol.opportunity_id = o5.id)))`);
  return `(${parts.join(" OR ")})`;
}

/** Điều kiện SQL: hoạt động alias đọc được (theo bản ghi liên kết; ghi chú riêng chỉ người tạo/chủ sở hữu). */
export function activityVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  const me = p(params, ctx.member.id);
  const priv = `(${alias}.is_private = false OR ${alias}.owner_id = ${me} OR ${alias}.created_by = ${me})`;
  if (ctx.scope === "tenant") return priv;
  const parts = [
    `${alias}.owner_id = ${me}`,
    // Người tham gia (nội bộ) thấy hoạt động không riêng tư, kể cả khi không có quyền với bản ghi liên kết
    `(${alias}.is_private = false AND ${me} = ANY(${alias}.participant_ids))`,
    `(${alias}.opportunity_id IS NOT NULL AND EXISTS (SELECT 1 FROM opportunities ao WHERE ao.id = ${alias}.opportunity_id AND ${opportunityVisibilitySql(ctx, "ao", params)}))`,
    `(${alias}.lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM leads al WHERE al.id = ${alias}.lead_id AND ${leadVisibilitySql(ctx, "al", params)}))`,
    `(${alias}.customer_id IS NOT NULL AND ${alias}.opportunity_id IS NULL AND EXISTS (SELECT 1 FROM customers ac WHERE ac.id = ${alias}.customer_id AND ${customerVisibilitySql(ctx, "ac", params)}))`
  ];
  return `(${priv} AND (${parts.join(" OR ")}))`;
}

/** Điều kiện SQL: hội thoại hộp thư đọc được (cần quyền inbox.read + bản ghi khách/lead đọc được). Tài chính, marketing không đọc hội thoại. */
export function threadVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (!ctx.has("inbox.read")) return "FALSE";
  if (ctx.scope === "tenant") return "TRUE";
  const me = p(params, ctx.member.id);
  return `(${alias}.owner_id = ${me} OR (${alias}.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM customers tc WHERE tc.id = ${alias}.customer_id AND ${customerVisibilitySql(ctx, "tc", params)})) OR (${alias}.lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM leads tl WHERE tl.id = ${alias}.lead_id AND ${leadVisibilitySql(ctx, "tl", params)})))`;
}

async function shareAccess(ctx: Ctx, type: ObjType, id: string): Promise<Access> {
  const rows = await ctx.q<{ access: string }>("SELECT access FROM record_shares WHERE object_type = $1 AND object_id = $2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $3) AND (member_id = $4 OR team_id = ANY($5))", [type, id, ctx.nowIso(), ctx.member.id, ctx.teamIds]);
  if (rows.some((r) => r.access === "edit")) return "edit";
  return rows.length ? "read" : "none";
}

/** Quyền sửa theo phạm vi: chủ sở hữu (own), trưởng đội (team), toàn doanh nghiệp (tenant) hoặc chia sẻ 'edit'. */
function editByScope(ctx: Ctx, row: Record<string, any>): boolean {
  if (ctx.scope === "tenant") return true;
  if ((ctx.scope === "own" || ctx.scope === "team") && row.owner_id === ctx.member.id) return true;
  if (ctx.scope === "team" && row.team_id && ctx.ledTeamIds.includes(row.team_id)) return true;
  return false;
}

export async function leadAccess(ctx: Ctx, id: string): Promise<{ access: Access; row: any | null }> {
  if (!ctx.has("lead.read") && ctx.scope !== "shared_only") return { access: "none", row: null };
  const params: unknown[] = [id];
  const row = (await ctx.q(`SELECT l.* FROM leads l WHERE l.id = $1 AND ${leadVisibilitySql(ctx, "l", params)}`, params))[0] ?? null;
  if (!row) return { access: "none", row: null };
  const edit = ctx.has("lead.edit") && (editByScope(ctx, row) || row.duty_member_id === ctx.member.id || (await shareAccess(ctx, "lead", id)) === "edit");
  return { access: edit ? "edit" : "read", row };
}

export async function opportunityAccess(ctx: Ctx, id: string): Promise<{ access: Access; row: any | null }> {
  const params: unknown[] = [id];
  const row = (await ctx.q(`SELECT o.* FROM opportunities o WHERE o.id = $1 AND ${opportunityVisibilitySql(ctx, "o", params)}`, params))[0] ?? null;
  if (!row) return { access: "none", row: null };
  const edit = ctx.has("opportunity.edit") && (editByScope(ctx, row) || (await shareAccess(ctx, "opportunity", id)) === "edit");
  return { access: edit ? "edit" : "read", row };
}

export async function customerAccess(ctx: Ctx, id: string): Promise<{ access: Access; row: any | null }> {
  if (!ctx.has("customer.read")) return { access: "none", row: null };
  const params: unknown[] = [id];
  const row = (await ctx.q(`SELECT c.* FROM customers c WHERE c.id = $1 AND c.merged_into_id IS NULL AND ${customerVisibilitySql(ctx, "c", params)}`, params))[0] ?? null;
  if (!row) return { access: "none", row: null };
  let edit = ctx.has("customer.edit") && (editByScope(ctx, row) || (await shareAccess(ctx, "customer", id)) === "edit");
  // Sales có cơ hội của khách được sửa hồ sơ khách (liên hệ, quyền liên hệ) trong phạm vi bản ghi của mình
  if (!edit && ctx.has("customer.edit") && (ctx.scope === "own" || ctx.scope === "team")) {
    edit = (await ctx.q("SELECT 1 FROM opportunities WHERE customer_id = $1 AND owner_id = $2 LIMIT 1", [id, ctx.member.id])).length > 0;
  }
  return { access: edit ? "edit" : "read", row };
}

function deny(access: Access, mode: "read" | "edit") {
  if (access === "none") throw new DomainError("NOT_FOUND");
  if (mode === "edit" && access !== "edit") throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem bản ghi này");
}

export async function requireLead(ctx: Ctx, id: string, mode: "read" | "edit" = "read") {
  const a = await leadAccess(ctx, id);
  deny(a.access, mode);
  return { ...a, row: a.row! };
}

export async function requireOpportunity(ctx: Ctx, id: string, mode: "read" | "edit" = "read") {
  const a = await opportunityAccess(ctx, id);
  deny(a.access, mode);
  return { ...a, row: a.row! };
}

export async function requireCustomer(ctx: Ctx, id: string, mode: "read" | "edit" = "read") {
  const a = await customerAccess(ctx, id);
  deny(a.access, mode);
  return { ...a, row: a.row! };
}

/** Báo giá theo cơ hội: đọc khi đọc được cơ hội; soạn/sửa khi sửa được cơ hội + quyền quote.create. */
export async function requireQuote(ctx: Ctx, quoteId: string, mode: "read" | "edit" = "read") {
  const q = (await ctx.q("SELECT * FROM quotes WHERE id = $1", [quoteId]))[0];
  if (!q) throw new DomainError("NOT_FOUND");
  const o = await opportunityAccess(ctx, q.opportunity_id);
  if (o.access === "none") throw new DomainError("NOT_FOUND");
  if (mode === "edit" && (o.access !== "edit" || !ctx.has("quote.create"))) throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem báo giá này");
  return { quote: q, opportunity: o.row, access: (o.access === "edit" && ctx.has("quote.create") ? "edit" : "read") as Access };
}

/** Che liên hệ theo quyền: tài chính và người chỉ có quyền tổng hợp thấy dạng che; máy chủ không gửi giá trị gốc. */
export function canSeeContactDetails(ctx: Ctx): boolean {
  return ctx.scope === "tenant" || ctx.scope === "team" || ctx.scope === "own" || ctx.extraScopes.includes("handoff");
}

export function maskContactFields<T extends Record<string, any>>(ctx: Ctx, row: T): T & { contact_masked: boolean } {
  if (canSeeContactDetails(ctx)) return { ...row, contact_masked: false };
  const out: Record<string, any> = { ...row, contact_masked: true };
  for (const k of ["phone", "phone_norm", "phone_raw"]) if (k in out) out[k] = maskPhone(out[k]);
  for (const k of ["email", "email_norm"]) if (k in out) out[k] = maskEmail(out[k]);
  return out as T & { contact_masked: boolean };
}

/** Danh sách id thành viên trong phạm vi báo cáo của người xem (cá nhân / đội / toàn bộ). */
export async function reportMemberScope(ctx: Ctx): Promise<{ level: "self" | "team" | "org"; member_ids: string[] | null; team_ids: string[] | null }> {
  if (ctx.has("report.org")) return { level: "org", member_ids: null, team_ids: null };
  if (ctx.has("report.team") && ctx.ledTeamIds.length) {
    const rows = await ctx.q<{ member_id: string }>("SELECT DISTINCT member_id FROM team_memberships WHERE team_id = ANY($1)", [ctx.ledTeamIds]);
    return { level: "team", member_ids: [...new Set([ctx.member.id, ...rows.map((r) => r.member_id)])], team_ids: ctx.ledTeamIds };
  }
  return { level: "self", member_ids: [ctx.member.id], team_ids: null };
}
