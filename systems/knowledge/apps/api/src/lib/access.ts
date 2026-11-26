/**
 * QUYỀN BẢN GHI — nguồn duy nhất (đặc tả mục 2, 20; master prompt mục 3).
 * Quyền hiệu lực = vai trò (ctx.require) ∩ grant bản ghi (acl_grants trên tài liệu + không gian chứa nó) ∩ mức phân loại; deny thắng allow.
 * Bộ sưu tập KHÔNG cấp quyền. Admin kỹ thuật không có grant → không đọc. AI thay mặt người dùng: quyền người dùng ∩ quyền agent.
 * Ngoài quyền đọc → 404 NOT_FOUND (không lộ tên, số lượng, snippet). Đọc được nhưng thiếu hành động → 403 SCOPE_DENIED.
 * Dùng cho MỌI danh sách, đếm, tìm kiếm, hỏi AI, xuất, link nguồn, job. Gọi NGOÀI ctx.tx (PGlite một kết nối).
 */
import type { Queryable } from "@taki/db";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { decideAction, type AclAction, type AclDecision, type ClassificationPolicy, type Grant, type Principal } from "@taki/domain";
import type { Ctx } from "../context";

export interface DocRow {
  id: string;
  code: string;
  title: string;
  type: string;
  space_id: string;
  classification: "public" | "internal" | "restricted" | "secret";
  owner_member_id: string | null;
  deputy_member_id: string | null;
  org_unit_id: string | null;
  applies_to: string;
  language: string;
  labels: string[];
  origin: string;
  review_cycle_days: number | null;
  review_due_at: string | null;
  current_version_id: string | null;
  serving_blocked_reason: string | null;
  lifecycle: string;
  legal_hold: boolean;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export const DOC_COLUMNS = "d.id, d.code, d.title, d.type, d.space_id, d.classification, d.owner_member_id, d.deputy_member_id, d.org_unit_id, d.applies_to, d.language, d.labels, d.origin, d.review_cycle_days, d.review_due_at::text AS review_due_at, d.current_version_id, d.serving_blocked_reason, d.lifecycle, d.legal_hold, d.version, d.created_by, d.created_at, d.updated_at";

export interface AclSnapshot {
  grants: Grant[];
  policies: Map<string, ClassificationPolicy>;
  nowIso: string;
}

const CACHE = new WeakMap<Ctx, AclSnapshot>();

export async function loadAclSnapshot(q: Queryable, nowIso: string): Promise<AclSnapshot> {
  const grants = (await q.query<Grant & { expires_at: Date | null; revoked_at: Date | null }>("SELECT id, subject_type, subject_id, resource_type, resource_id, action, effect, expires_at, revoked_at FROM acl_grants WHERE revoked_at IS NULL")).rows.map((g) => ({ ...g, expires_at: g.expires_at ? new Date(g.expires_at).toISOString() : null, revoked_at: null }));
  const pol = (await q.query<ClassificationPolicy>("SELECT level, ai_allowed, download_allowed, export_requires_grant, requires_document_grant, requires_member_grant FROM classification_policies")).rows;
  return { grants, policies: new Map(pol.map((p) => [p.level, p])), nowIso };
}

/** Ảnh chụp grant + policy cho request (nạp một lần, cache theo ctx). */
export async function aclSnapshot(ctx: Ctx): Promise<AclSnapshot> {
  const c = CACHE.get(ctx);
  if (c) return c;
  const snap = await loadAclSnapshot({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) }, ctx.nowIso());
  CACHE.set(ctx, snap);
  return snap;
}

/** Xoá cache trong request sau khi đổi grant (lệnh cấp/thu hồi quyền). */
export function invalidateAcl(ctx: Ctx) {
  CACHE.delete(ctx);
}

const ROLE_READ = new Map<string, boolean>();
/** Vai trò phải có quyền đọc tài liệu (doc.read) thì grant bản ghi mới có hiệu lực: admin kỹ thuật không tự đọc nội dung. */
function roleCanRead(p: Principal): boolean {
  if (p.kind !== "member") return true;
  const k = p.roles.join(",");
  let v = ROLE_READ.get(k);
  if (v === undefined) {
    v = permissionsForRoles(p.roles).has("doc.read");
    ROLE_READ.set(k, v);
  }
  return v;
}

export function decide(snap: AclSnapshot, principal: Principal, doc: Pick<DocRow, "id" | "space_id" | "classification">, action: AclAction): AclDecision {
  if (!roleCanRead(principal)) return { allowed: false, reason: "no_grant", matched: [] };
  const policy = snap.policies.get(doc.classification) ?? { level: doc.classification, ai_allowed: false, download_allowed: false, export_requires_grant: true, requires_document_grant: true, requires_member_grant: true };
  return decideAction(snap.grants, principal, { document_id: doc.id, space_id: doc.space_id, classification: doc.classification }, action, policy, snap.nowIso);
}

export function policyOf(snap: AclSnapshot, level: string): ClassificationPolicy | null {
  return snap.policies.get(level) ?? null;
}

/** Principal của agent: đơn vị của agent (không kế thừa vai trò người dùng). */
export async function agentPrincipal(ctx: Ctx, agentId: string): Promise<Principal> {
  const a = (await ctx.q<{ id: string; org_unit_id: string | null; status: string }>("SELECT id, org_unit_id, status FROM agents WHERE id = $1", [agentId]))[0];
  if (!a) throw new DomainError("NOT_FOUND", "Không có agent này");
  if (a.status !== "active") throw new DomainError("AUTOMATION_FROZEN", "Agent đang tạm dừng");
  return { kind: "agent", id: a.id, org_ids: a.org_unit_id ? [a.org_unit_id] : [], roles: [] };
}

/** Quyết định cho người dùng, hoặc GIAO của người dùng và agent khi chạy thay (AC34). */
export function decideFor(snap: AclSnapshot, principals: Principal[], doc: Pick<DocRow, "id" | "space_id" | "classification">, action: AclAction): AclDecision {
  let last: AclDecision = { allowed: false, reason: "no_grant", matched: [] };
  for (const p of principals) {
    last = decide(snap, p, doc, action);
    if (!last.allowed) return last;
  }
  return last;
}

export async function loadDocuments(ctx: Ctx, where = "TRUE", params: unknown[] = []): Promise<DocRow[]> {
  return ctx.q<DocRow>(`SELECT ${DOC_COLUMNS} FROM documents d WHERE ${where} ORDER BY d.code`, params);
}

/** Tài liệu người dùng (hoặc người dùng ∩ agent) được làm `action`. Không lọc trạng thái vòng đời (route tự lọc). */
export async function visibleDocuments(ctx: Ctx, opts: { action?: AclAction; principals?: Principal[]; where?: string; params?: unknown[] } = {}): Promise<DocRow[]> {
  const snap = await aclSnapshot(ctx);
  const ps = opts.principals ?? [ctx.principal];
  const docs = await loadDocuments(ctx, opts.where ?? "TRUE", opts.params ?? []);
  return docs.filter((d) => decideFor(snap, ps, d, opts.action ?? "read").allowed);
}

export async function visibleDocumentIds(ctx: Ctx, opts: { action?: AclAction; principals?: Principal[] } = {}): Promise<string[]> {
  return (await visibleDocuments(ctx, opts)).map((d) => d.id);
}

/**
 * Lấy tài liệu theo id hoặc mã (KB-002) trong doanh nghiệp hiện tại. Không đọc được → 404 (không lộ tồn tại).
 * Đọc được nhưng thiếu `action` → 403 SCOPE_DENIED (kèm lý do an toàn).
 */
export async function requireDocument(ctx: Ctx, idOrCode: string, action: AclAction = "read"): Promise<DocRow> {
  const d = (await loadDocuments(ctx, "d.id = $1 OR d.code = $1", [idOrCode]))[0];
  if (!d) throw new DomainError("NOT_FOUND");
  const snap = await aclSnapshot(ctx);
  const read = decide(snap, ctx.principal, d, "read");
  if (!read.allowed) {
    await auditDenied(ctx, d.id, "read", read.reason);
    throw new DomainError("NOT_FOUND");
  }
  if (action !== "read") {
    const r = decide(snap, ctx.principal, d, action);
    if (!r.allowed) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền thực hiện thao tác này trên tài liệu", { context: { action, reason: r.reason } });
  }
  return d;
}

export async function canDocument(ctx: Ctx, doc: Pick<DocRow, "id" | "space_id" | "classification">, action: AclAction, principals?: Principal[]): Promise<boolean> {
  const snap = await aclSnapshot(ctx);
  return decideFor(snap, principals ?? [ctx.principal], doc, action).allowed;
}

/** Danh sách hành động người dùng làm được trên tài liệu (UI ẩn/khoá nút; server vẫn kiểm lại). */
export async function allowedActions(ctx: Ctx, doc: Pick<DocRow, "id" | "space_id" | "classification">): Promise<Record<AclAction, boolean>> {
  const snap = await aclSnapshot(ctx);
  const acts: AclAction[] = ["read", "edit", "submit", "review", "publish", "revoke", "export", "manage"];
  return Object.fromEntries(acts.map((a) => [a, decide(snap, ctx.principal, doc, a).allowed])) as Record<AclAction, boolean>;
}

/** Bản nháp/chờ duyệt chỉ hiện cho tác giả, người biên soạn, người duyệt, chủ sở hữu (không nằm trong tìm kiếm mặc định). */
export async function canSeeNonCurrent(ctx: Ctx, doc: DocRow, authorId?: string | null): Promise<boolean> {
  if (authorId && authorId === ctx.member.id) return true;
  if (doc.owner_member_id === ctx.member.id || doc.deputy_member_id === ctx.member.id) return true;
  const a = await allowedActions(ctx, doc);
  return a.edit || a.review || a.publish || a.manage;
}

/** Ghi audit truy cập bị chặn (AC01): không lưu nội dung, chỉ mã đối tượng + lý do. */
export async function auditDenied(ctx: Ctx, objectId: string, action: string, reason: string) {
  await ctx.tx((q) => ctx.audit(q, { action: `access.denied.${action}`, object_type: "document", object_id: objectId, summary: `Từ chối ${action}: ${reason}`, outcome: "denied" })).catch(() => undefined);
}

/** Kiểm tra quyền hiệu lực cho một chủ thể bất kỳ (M31 "Xem quyền hiệu lực"). Không tiết lộ tài liệu người xem không đọc được. */
export async function inspectPrincipal(ctx: Ctx, target: Principal, docs: DocRow[]): Promise<{ document_id: string; code: string; title: string; classification: string; decisions: Record<AclAction, AclDecision> }[]> {
  const snap = await aclSnapshot(ctx);
  const acts: AclAction[] = ["read", "edit", "submit", "review", "publish", "revoke", "export"];
  const mine = docs.filter((d) => decide(snap, ctx.principal, d, "read").allowed);
  return mine.map((d) => ({ document_id: d.id, code: d.code, title: d.title, classification: d.classification, decisions: Object.fromEntries(acts.map((a) => [a, decide(snap, target, d, a)])) as Record<AclAction, AclDecision> }));
}

/** Principal của thành viên khác (để kiểm tra quyền hiệu lực, giao đọc, giao việc). */
export async function memberPrincipal(ctx: Ctx, memberId: string): Promise<Principal> {
  const m = (await ctx.q<{ id: string; org_unit_id: string | null; roles: string[] | null }>("SELECT m.id, m.org_unit_id, ms.roles FROM members m LEFT JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.id = $1", [memberId]))[0];
  if (!m) throw new DomainError("NOT_FOUND", "Không có thành viên này");
  const orgs = await ctx.q<{ id: string; parent_id: string | null }>("SELECT id, parent_id FROM org_units");
  const ids: string[] = [];
  let cur = m.org_unit_id;
  while (cur && !ids.includes(cur)) {
    ids.push(cur);
    cur = orgs.find((o) => o.id === cur)?.parent_id ?? null;
  }
  return { kind: "member", id: m.id, org_ids: ids, roles: m.roles ?? [] };
}
