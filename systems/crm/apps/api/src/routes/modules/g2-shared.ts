/**
 * Tiện ích dùng chung của nhóm G2 (khách hàng 360, doanh nghiệp, liên hệ, phân khúc, tái mua, tìm kiếm).
 * Quyền bản ghi luôn đi qua lib/access.ts; các hàm ở đây chỉ gom truy vấn lặp lại.
 * Gọi hàm nhận ctx NGOÀI ctx.tx; hàm nhận q (Queryable) gọi được trong transaction.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { fold, normalizeEmail, normalizePhone } from "@taki/domain";
import type { Ctx } from "../../context";
import { customerAccess, customerVisibilitySql } from "../../lib/access";

export const LIFECYCLE_LABELS: Record<string, string> = { prospect: "Khách tiềm năng", customer: "Khách hiện hữu", former: "Khách cũ" };
export const KIND_LABELS: Record<string, string> = { person: "Cá nhân", organization: "Doanh nghiệp" };
export const ROLE_LABELS: Record<string, string> = { decision_maker: "Người quyết định", influencer: "Người ảnh hưởng", champion: "Người ủng hộ", accountant: "Kế toán", technical: "Đầu mối kỹ thuật", user: "Người dùng / đầu mối triển khai", other: "Khác" };

/** Queryable từ ctx (để gọi các hàm lib/crm.ts nhận q ngoài transaction). */
export function qOf(ctx: Ctx): Queryable {
  return { query: async (sql, params) => ({ rows: await ctx.q(sql, params) as any[] }) };
}

/** Tập id khách hàng đọc được trong danh sách ids (lọc quyền một lần cho nhiều bản ghi). */
export async function readableCustomerIds(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Set<string>> {
  const uniq = [...new Set(ids.filter(Boolean) as string[])];
  if (!uniq.length || !ctx.has("customer.read")) return new Set();
  const params: unknown[] = [uniq];
  const rows = await ctx.q<{ id: string }>(`SELECT c.id FROM customers c WHERE c.id = ANY($1) AND c.merged_into_id IS NULL AND ${customerVisibilitySql(ctx, "c", params)}`, params);
  return new Set(rows.map((r) => r.id));
}

/** Khách hàng gắn với một liên hệ: trực tiếp (cá nhân) hoặc qua quan hệ doanh nghiệp. */
export async function customersOfContact(ctx: Ctx, contactId: string): Promise<string[]> {
  const rows = await ctx.q<{ customer_id: string }>(
    `SELECT customer_id FROM contacts WHERE id = $1 AND customer_id IS NOT NULL
     UNION SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = $1 AND a.customer_id IS NOT NULL`,
    [contactId]
  );
  return rows.map((r) => r.customer_id);
}

/** Liên hệ đọc được khi một trong các khách hàng gắn với liên hệ đọc được; sửa được khi sửa được một khách hàng đó. */
export async function requireContact(ctx: Ctx, contactId: string, mode: "read" | "edit" = "read") {
  const row = (await ctx.q("SELECT * FROM contacts WHERE id = $1 AND merged_into_id IS NULL", [contactId]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  const custs = await customersOfContact(ctx, contactId);
  let access: "none" | "read" | "edit" = "none";
  let customerId: string | null = null;
  for (const cid of custs) {
    const a = await customerAccess(ctx, cid);
    if (a.access === "edit") { access = "edit"; customerId = cid; break; }
    if (a.access === "read" && access === "none") { access = "read"; customerId = cid; }
  }
  if (access === "none") throw new DomainError("NOT_FOUND");
  if (mode === "edit" && access !== "edit") throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem người liên hệ này");
  return { row, access, customer_id: customerId!, customer_ids: custs };
}

/** Doanh nghiệp đọc được khi khách hàng sở hữu doanh nghiệp (hoặc công ty mẹ) đọc được. */
export async function requireAccount(ctx: Ctx, accountId: string, mode: "read" | "edit" = "read") {
  const row = (await ctx.q("SELECT * FROM accounts WHERE id = $1", [accountId]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  let custId: string | null = row.customer_id;
  if (!custId && row.parent_account_id) custId = (await ctx.q<{ customer_id: string | null }>("SELECT customer_id FROM accounts WHERE id = $1", [row.parent_account_id]))[0]?.customer_id ?? null;
  if (!custId) throw new DomainError("NOT_FOUND");
  const a = await customerAccess(ctx, custId);
  if (a.access === "none") throw new DomainError("NOT_FOUND");
  if (mode === "edit" && a.access !== "edit") throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem doanh nghiệp này");
  return { row, access: a.access, customer: a.row };
}

export interface NormalizedContact { display_name: string; email: string | null; email_norm: string | null; phone: string | null; phone_norm: string | null; phone_raw: string | null; title: string | null }

/** Chuẩn hoá liên hệ nhập tay; chuỗi không hợp lệ báo lỗi cạnh trường; không giả số khi trống. */
export function normalizeContactInput(c: { display_name: string; email?: string | null; phone?: string | null; title?: string | null }, prefix = "contact", requireMethod = true): NormalizedContact {
  const fe: Record<string, string> = {};
  const em = c.email?.trim() ? normalizeEmail(c.email) : null;
  const ph = c.phone?.trim() ? normalizePhone(c.phone) : null;
  if (em && !em.ok) fe[`${prefix}.email`] = em.error ?? "Email chưa đúng định dạng";
  if (ph && !ph.ok) fe[`${prefix}.phone`] = ph.error ?? "Số điện thoại chưa đúng định dạng";
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thông tin liên hệ chưa hợp lệ", { fieldErrors: fe });
  if (requireMethod && !em?.ok && !ph?.ok) throw new DomainError("CONTACT_REQUIRED", "Cần ít nhất một số điện thoại hoặc email hợp lệ", { fieldErrors: { [`${prefix}.phone`]: "Nhập số điện thoại hoặc email", [`${prefix}.email`]: "Nhập số điện thoại hoặc email" } });
  return { display_name: c.display_name.trim(), email: em?.ok ? c.email!.trim() : null, email_norm: em?.normalized ?? null, phone: ph?.ok ? c.phone!.trim() : null, phone_norm: ph?.e164 ?? null, phone_raw: c.phone?.trim() || null, title: c.title?.trim() || null };
}

export function contactSearchText(c: { display_name: string; email?: string | null; phone_norm?: string | null; title?: string | null }): string {
  return fold(`${c.display_name} ${c.email ?? ""} ${c.phone_norm ?? ""} ${c.title ?? ""}`);
}

export interface DuplicateHit { contact_id: string; contact_name: string; match_on: "phone" | "email"; phone_shared: boolean; customer_ids: string[]; same_name: boolean }

/**
 * Tìm liên hệ có thể trùng trong CÙNG doanh nghiệp (RLS chặn chéo doanh nghiệp) theo điện thoại/email đã chuẩn hoá.
 * Chỉ là gợi ý: điện thoại dùng chung (gia đình, tổng đài) không đủ để tự hợp nhất (AC04).
 */
export async function findContactDuplicates(ctx: Ctx, n: { display_name: string; phone_norm: string | null; email_norm: string | null }, excludeContactIds: string[] = []): Promise<DuplicateHit[]> {
  if (!n.phone_norm && !n.email_norm) return [];
  const rows = await ctx.q<{ id: string; display_name: string; phone_norm: string | null; email_norm: string | null; phone_shared: boolean }>(
    `SELECT id, display_name, phone_norm, email_norm, phone_shared FROM contacts WHERE merged_into_id IS NULL AND NOT (id = ANY($3)) AND ((phone_norm IS NOT NULL AND phone_norm = $1) OR (email_norm IS NOT NULL AND lower(email_norm) = lower($2)))`,
    [n.phone_norm ?? "", n.email_norm ?? "", excludeContactIds]
  );
  const out: DuplicateHit[] = [];
  for (const r of rows) {
    const byEmail = Boolean(n.email_norm && r.email_norm && r.email_norm.toLowerCase() === n.email_norm.toLowerCase());
    out.push({ contact_id: r.id, contact_name: r.display_name, match_on: byEmail ? "email" : "phone", phone_shared: r.phone_shared, customer_ids: await customersOfContact(ctx, r.id), same_name: fold(r.display_name) === fold(n.display_name) });
  }
  return out;
}

/** Ghi nhận ứng viên trùng (chỉ gợi ý; không hợp nhất). Gọi trong transaction. */
export async function recordDuplicate(q: Queryable, tenantId: string, a: { object_type: "contact" | "customer"; a_id: string; b_id: string; match_on: "phone" | "email"; shared: boolean; same_name: boolean; at: string; note: string }) {
  const [x, y] = [a.a_id, a.b_id].sort();
  const confidence = a.match_on === "email" ? (a.same_name ? "high" : "medium") : a.shared || !a.same_name ? "low" : "medium";
  await q.query(
    `INSERT INTO duplicate_candidates (id, tenant_id, object_type, a_id, b_id, match_on, confidence, shared_contact, status, note, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10) ON CONFLICT (tenant_id, object_type, a_id, b_id) DO NOTHING`,
    [`dup_${a.object_type}_${x}_${y}`.slice(0, 120), tenantId, a.object_type, x, y, a.match_on, confidence, a.shared || (a.match_on === "phone" && !a.same_name), a.note, a.at]
  );
}

/** Tính lại chuỗi tìm kiếm của khách hàng (mã, tên, pháp nhân, MST, tên/email/điện thoại chuẩn hoá của người liên hệ). Gọi trong transaction. */
export async function refreshCustomerSearch(q: Queryable, customerId: string): Promise<void> {
  const c = (await q.query<{ code: string; display_name: string }>("SELECT code, display_name FROM customers WHERE id = $1", [customerId])).rows[0];
  if (!c) return;
  const accs = (await q.query<{ legal_name: string; short_name: string | null; tax_code: string | null }>("SELECT legal_name, short_name, tax_code FROM accounts WHERE customer_id = $1", [customerId])).rows;
  const cons = (await q.query<{ display_name: string; email: string | null; phone_norm: string | null }>(
    `SELECT ct.display_name, ct.email, ct.phone_norm FROM contacts ct WHERE ct.merged_into_id IS NULL AND (ct.customer_id = $1 OR EXISTS (SELECT 1 FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ct.id AND a.customer_id = $1))`,
    [customerId]
  )).rows;
  const text = fold(`${c.code} ${c.display_name} ${accs.map((a) => `${a.legal_name} ${a.short_name ?? ""} ${a.tax_code ?? ""}`).join(" ")} ${cons.map((x) => `${x.display_name} ${x.email ?? ""} ${x.phone_norm ?? ""}`).join(" ")}`);
  await q.query("UPDATE customers SET search_text = $2 WHERE id = $1", [customerId, text]);
}

/** Câu SQL lấy liên hệ của khách hàng (trực tiếp hoặc qua doanh nghiệp của khách). $1 = customer_id. */
export const CUSTOMER_CONTACTS_SQL = `ct.merged_into_id IS NULL AND (ct.customer_id = $1 OR EXISTS (SELECT 1 FROM account_contacts ac0 JOIN accounts a0 ON a0.id = ac0.account_id WHERE ac0.contact_id = ct.id AND a0.customer_id = $1))`;

export function activeRelation(validFrom: unknown, validTo: unknown, today: string): "active" | "expired" | "upcoming" {
  const f = validFrom ? String(validFrom instanceof Date ? validFrom.toISOString() : validFrom).slice(0, 10) : null;
  const t = validTo ? String(validTo instanceof Date ? validTo.toISOString() : validTo).slice(0, 10) : null;
  if (f && f > today) return "upcoming";
  if (t && t < today) return "expired";
  return "active";
}

/** Người thực hiện được giao chủ sở hữu mới: chỉ trưởng nhóm/GĐ; người nhận phải còn làm việc. */
export async function assertAssignableOwner(ctx: Ctx, ownerId: string) {
  if (ownerId !== ctx.member.id && ctx.scope !== "team" && ctx.scope !== "tenant") throw new DomainError("SCOPE_DENIED", "Chỉ trưởng nhóm hoặc giám đốc được giao khách cho người khác");
  const m = (await ctx.q<{ status: string; team_id: string | null }>("SELECT status, team_id FROM members WHERE id = $1", [ownerId]))[0];
  if (!m) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không hợp lệ", { fieldErrors: { owner_id: "Không hợp lệ" } });
  if (m.status === "left" || m.status === "locked") throw new DomainError("MEMBER_INACTIVE");
  if (ctx.scope === "team" && ownerId !== ctx.member.id && !(m.team_id && ctx.ledTeamIds.includes(m.team_id))) throw new DomainError("SCOPE_DENIED", "Chỉ giao cho thành viên trong đội bạn phụ trách");
  return m;
}
