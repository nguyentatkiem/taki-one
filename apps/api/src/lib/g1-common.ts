/**
 * Tiện ích riêng của nhóm G1 (kho và nhập nguồn): kiểm không gian theo ACL, chủ thể (principal) đọc từ DB cho job,
 * tạo tài liệu + bản nháp v1 với ACL khởi tạo tối thiểu (không mở rộng phạm vi), tóm tắt người dùng.
 * Các hàm nhận `q` dùng được TRONG transaction; các hàm nhận `ctx` gọi NGOÀI ctx.tx (PGlite một kết nối).
 */
import type { Queryable } from "@taki/db";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { fold, newId, type Principal } from "@taki/domain";
import { versionHash } from "@taki/domain/server";
import { realtime } from "../realtime";
import type { Ctx } from "../context";
import { aclSnapshot, decide, type AclSnapshot } from "./access";
import { nextCode, policyEpoch } from "./serving";

export interface SpaceRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  org_unit_id: string | null;
  default_classification: "public" | "internal" | "restricted" | "secret";
  owner_member_id: string | null;
  version: number;
}

export const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) });

export async function loadSpaces(ctx: Ctx): Promise<SpaceRow[]> {
  return ctx.q<SpaceRow>("SELECT id, code, name, description, org_unit_id, default_classification, owner_member_id, version FROM spaces ORDER BY code");
}

/** Không gian "đọc được" khi có grant đọc cấp không gian (thăm dò bằng tài liệu giả mức Nội bộ) hoặc là chủ không gian. */
export function spaceReadable(snap: AclSnapshot, principal: Principal, space: Pick<SpaceRow, "id" | "owner_member_id">): boolean {
  if (principal.kind === "member" && space.owner_member_id === principal.id) return true;
  return decide(snap, principal, { id: "__space_probe__", space_id: space.id, classification: "internal" }, "read").allowed;
}

/** Không gian trong phạm vi người dùng; ngoài phạm vi → 404 (không lộ tồn tại). */
export async function requireSpace(ctx: Ctx, spaceId: string): Promise<SpaceRow> {
  const s = (await ctx.q<SpaceRow>("SELECT id, code, name, description, org_unit_id, default_classification, owner_member_id, version FROM spaces WHERE id = $1 OR code = $1", [spaceId]))[0];
  if (!s) throw new DomainError("NOT_FOUND", "Không có không gian này trong phạm vi của bạn");
  const snap = await aclSnapshot(ctx);
  if (!spaceReadable(snap, ctx.principal, s)) throw new DomainError("NOT_FOUND", "Không có không gian này trong phạm vi của bạn");
  return s;
}

/** Thành viên đang hoạt động trong doanh nghiệp; sai → 422 kèm lỗi cạnh trường. */
export async function requireActiveMember(ctx: Ctx, memberId: string, field: string): Promise<{ id: string; display_name: string; full_name: string; org_unit_id: string | null }> {
  const m = (await ctx.q<{ id: string; display_name: string; full_name: string; org_unit_id: string | null }>("SELECT id, display_name, full_name, org_unit_id FROM members WHERE id = $1 AND status = 'active'", [memberId]))[0];
  if (!m) throw new DomainError("VALIDATION_FAILED", "Người được chọn không còn hoạt động hoặc không thuộc doanh nghiệp", { fieldErrors: { [field]: "Chọn người đang hoạt động" } });
  return m;
}

/** Principal của một thành viên đọc trực tiếp từ DB (dùng trong job/processor, không có ctx). */
export async function principalFromDb(q: Queryable, memberId: string): Promise<Principal | null> {
  const m = (await q.query<{ id: string; org_unit_id: string | null; roles: string[] | null }>("SELECT m.id, m.org_unit_id, ms.roles FROM members m LEFT JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.id = $1 AND m.status = 'active'", [memberId])).rows[0];
  if (!m) return null;
  const orgs = (await q.query<{ id: string; parent_id: string | null }>("SELECT id, parent_id FROM org_units")).rows;
  const ids: string[] = [];
  let cur = m.org_unit_id;
  while (cur && !ids.includes(cur)) {
    ids.push(cur);
    cur = orgs.find((o) => o.id === cur)?.parent_id ?? null;
  }
  return { kind: "member", id: m.id, org_ids: ids, roles: m.roles ?? [] };
}

/** Principal của MỌI thành viên đang hoạt động (đếm "quyền thực tế" của một tài liệu, AC05). Một lần truy vấn. */
export async function allMemberPrincipals(ctx: Ctx): Promise<Principal[]> {
  const rows = await ctx.q<{ id: string; org_unit_id: string | null; roles: string[] | null }>("SELECT m.id, m.org_unit_id, ms.roles FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.status = 'active'");
  const orgs = await ctx.q<{ id: string; parent_id: string | null }>("SELECT id, parent_id FROM org_units");
  return rows.map((m) => {
    const ids: string[] = [];
    let cur = m.org_unit_id;
    while (cur && !ids.includes(cur)) {
      ids.push(cur);
      cur = orgs.find((o) => o.id === cur)?.parent_id ?? null;
    }
    return { kind: "member" as const, id: m.id, org_ids: ids, roles: m.roles ?? [] };
  });
}

/** Thành viên có vai trò đọc tài liệu (doc.read); admin kỹ thuật không tính. */
export function roleReads(p: Principal): boolean {
  return p.kind !== "member" || permissionsForRoles(p.roles).has("doc.read");
}

// ------------------------------------------------------------------ ACL khởi tạo

/**
 * Grant khởi tạo cho tài liệu mới (đặc tả mục 3, 19 "initial ACL"): người tạo được biên soạn + gửi duyệt, chủ sở hữu quản lý.
 * Quyền đọc đi theo không gian; mức Hạn chế/Mật cần grant trực tiếp nên chỉ cấp đọc cho người tạo, chủ sở hữu, người kiểm tra.
 * KHÔNG cấp cho đơn vị/toàn công ty (không tự mở rộng phạm vi).
 */
export async function grantInitialAcl(q: Queryable, a: { tenantId: string; documentId: string; classification: string; creator: string | null; owner: string | null; extraReaders?: string[]; at: string; actor: string; reason: string }): Promise<string[]> {
  const epoch = await policyEpoch(q);
  const want: [string, string][] = [];
  if (a.creator?.startsWith("mem_")) want.push([a.creator, "edit"], [a.creator, "submit"]);
  if (a.owner) want.push([a.owner, "manage"]);
  if (a.classification === "restricted" || a.classification === "secret") {
    for (const m of [a.creator, a.owner, ...(a.extraReaders ?? [])]) if (m?.startsWith("mem_")) want.push([m, "read"]);
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const [subject, action] of want) {
    const k = `${subject}|${action}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const id = newId("acl");
    await q.query("INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, action, effect, expires_at, reason, granted_by, granted_at, policy_epoch) VALUES ($1,$2,'member',$3,'document',$4,$5,'allow',NULL,$6,$7,$8,$9)", [id, a.tenantId, subject, a.documentId, action, a.reason, a.actor, a.at, epoch]);
    await q.query("INSERT INTO acl_grant_events (id, tenant_id, grant_id, event, actor_id, reason, epoch, occurred_at) VALUES ($1,$2,$3,'granted',$4,$5,$6,$7)", [newId("age"), a.tenantId, id, a.actor, a.reason, epoch, a.at]);
    ids.push(id);
  }
  return ids;
}

// ------------------------------------------------------------------ tạo tài liệu + bản nháp

export interface NewDocInput {
  tenantId: string;
  at: string;
  actor: string;
  spaceId: string;
  orgUnitId: string | null;
  title: string;
  type: string;
  classification: string;
  ownerId: string | null;
  appliesTo?: string | null;
  origin?: string | null;
  labels?: string[];
  language?: string;
  reviewCycleDays?: number | null;
  reviewDueAt?: string | null;
  content: string;
  changeReason: string;
  processingState: "pending" | "processing" | "needs_review" | "ready" | "failed";
  importId?: string | null;
  sourceArtifactId?: string | null;
  authorId?: string | null;
  extraReaders?: string[];
}

/** Tạo tài liệu (mã KB-xxx tiếp nối) + phiên bản v1 NHÁP. Không phát hành, không lập chỉ mục. Trường chưa biết ghi "Unknown". */
export async function createDocumentWithDraft(q: Queryable, a: NewDocInput): Promise<{ document_id: string; code: string; version_id: string }> {
  const code = await nextCode(q, a.tenantId, "KB");
  const docId = newId("doc");
  const versionId = newId("ver");
  const labels = (a.labels ?? []).map((l) => l.trim()).filter(Boolean).slice(0, 20);
  await q.query(
    `INSERT INTO documents (id, tenant_id, code, title, type, space_id, owner_member_id, deputy_member_id, org_unit_id, applies_to, classification, language, labels, origin, review_cycle_days, review_due_at,
       current_version_id, serving_blocked_reason, lifecycle, legal_hold, retention_class, search_text, created_by, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9,$10,$11,$12,$13,$14,$15,NULL,NULL,'active',false,'standard',$16,$17,$18,$18,1)`,
    [docId, a.tenantId, code, a.title, a.type, a.spaceId, a.ownerId, a.orgUnitId, a.appliesTo?.trim() || "Unknown", a.classification, a.language ?? "vi", labels, a.origin?.trim() || "Unknown", a.reviewCycleDays ?? null, a.reviewDueAt ?? null, fold(`${code} ${a.title} ${labels.join(" ")}`), a.actor, a.at]
  );
  await q.query(
    `INSERT INTO document_versions (id, tenant_id, document_id, version_no, label, revision, content, content_hash, content_state, processing_state, index_state, processing_note, author_member_id, change_reason, material_change, source_artifact_id, import_id, created_at, updated_at)
     VALUES ($1,$2,$3,1,'v1',1,$4,$5,'draft',$6,'none',NULL,$7,$8,false,$9,$10,$11,$11)`,
    [versionId, a.tenantId, docId, a.content, versionHash(a.content), a.processingState, a.authorId ?? (a.actor.startsWith("mem_") ? a.actor : null), a.changeReason, a.sourceArtifactId ?? null, a.importId ?? null, a.at]
  );
  await grantInitialAcl(q, { tenantId: a.tenantId, documentId: docId, classification: a.classification, creator: a.actor.startsWith("mem_") ? a.actor : null, owner: a.ownerId, extraReaders: a.extraReaders, at: a.at, actor: a.actor, reason: "Quyền khởi tạo khi tạo tài liệu (không mở rộng phạm vi)" });
  return { document_id: docId, code, version_id: versionId };
}

/** Bản đang mở (nháp/chờ duyệt/đã duyệt chưa hiệu lực) của tài liệu, nếu có. */
export async function openVersionOf(q: Queryable, documentId: string): Promise<{ id: string; label: string; content_state: string } | null> {
  return (await q.query<{ id: string; label: string; content_state: string }>("SELECT id, label, content_state FROM document_versions WHERE document_id = $1 AND content_state IN ('draft','in_review','approved') ORDER BY version_no DESC LIMIT 1", [documentId])).rows[0] ?? null;
}

/** Thêm phiên bản NHÁP mới (số tiếp theo) cho tài liệu đã có. Bản hiện hành giữ nguyên (AC11). */
export async function addDraftVersion(q: Queryable, a: { tenantId: string; documentId: string; at: string; content: string; changeReason: string; processingState: NewDocInput["processingState"]; authorId: string | null; importId?: string | null; sourceArtifactId?: string | null }): Promise<{ version_id: string; label: string }> {
  const n = Number((await q.query<{ n: number }>("SELECT COALESCE(max(version_no), 0)::int AS n FROM document_versions WHERE document_id = $1", [a.documentId])).rows[0].n) + 1;
  const id = newId("ver");
  await q.query(
    `INSERT INTO document_versions (id, tenant_id, document_id, version_no, label, revision, content, content_hash, content_state, processing_state, index_state, author_member_id, change_reason, material_change, source_artifact_id, import_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,1,$6,$7,'draft',$8,'none',$9,$10,false,$11,$12,$13,$13)`,
    [id, a.tenantId, a.documentId, n, `v${n}`, a.content, versionHash(a.content), a.processingState, a.authorId, a.changeReason, a.sourceArtifactId ?? null, a.importId ?? null, a.at]
  );
  await q.query("UPDATE documents SET updated_at = $2, version = version + 1 WHERE id = $1", [a.documentId, a.at]);
  return { version_id: id, label: `v${n}` };
}

/** Phát sự kiện thời gian thực từ job/processor (không có ctx.emit). Chỉ mang id; client tải lại qua API. */
export function publishRealtime(tenantId: string, memberIds: (string | null | undefined)[], type: string, data: Record<string, unknown>, at: string) {
  const to = [...new Set(memberIds.filter((m): m is string => Boolean(m && m.startsWith("mem_"))))];
  if (to.length) realtime.publish(tenantId, to, { type, data, at });
}

/** Rút gọn URL để lưu/ghi log: bỏ query, fragment, thông tin đăng nhập (URL bí mật không vào client/log). */
export function urlRef(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return "url-khong-hop-le";
  }
}
