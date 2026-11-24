/**
 * Lõi thuần của kho tri thức: quyền hiệu lực (ACL), nhóm vòng đời, trục rà soát, mức sẵn sàng AI.
 * Không phụ thuộc DB; API (apps/api/src/lib/access.ts, lib/serving.ts) nạp dữ liệu rồi gọi các hàm này.
 */
export type AclAction = "read" | "edit" | "submit" | "review" | "publish" | "revoke" | "export" | "manage";
export type Classification = "public" | "internal" | "restricted" | "secret";

export interface Grant {
  id: string;
  subject_type: "member" | "org" | "role" | "agent" | "everyone";
  subject_id: string;
  resource_type: "space" | "document" | "collection";
  resource_id: string;
  action: AclAction;
  effect: "allow" | "deny";
  expires_at: string | null;
  revoked_at?: string | null;
}

export interface Principal {
  kind: "member" | "agent";
  id: string;
  /** Đơn vị tổ chức của thành viên (kể cả đơn vị cha: công ty). */
  org_ids: string[];
  roles: string[];
}

export interface ClassificationPolicy {
  level: Classification;
  ai_allowed: boolean;
  download_allowed: boolean;
  export_requires_grant: boolean;
  /** Hạn chế/Mật: allow phải nằm trên chính tài liệu (không kế thừa từ không gian). */
  requires_document_grant: boolean;
  /** Mật: allow phải chỉ đích danh thành viên/agent (không qua đơn vị/vai trò). */
  requires_member_grant: boolean;
}

export interface AclResource {
  document_id: string;
  space_id: string;
  classification: Classification;
}

export interface AclDecision {
  allowed: boolean;
  reason: "allowed" | "explicit_deny" | "no_grant" | "classification_requires_document_grant" | "classification_requires_member_grant";
  matched: string[];
}

function subjectMatches(g: Grant, p: Principal): boolean {
  switch (g.subject_type) {
    case "everyone":
      return p.kind === "member";
    case "member":
      return p.kind === "member" && g.subject_id === p.id;
    case "agent":
      return p.kind === "agent" && g.subject_id === p.id;
    case "org":
      return p.org_ids.includes(g.subject_id);
    case "role":
      return p.roles.includes(g.subject_id);
  }
}

function live(g: Grant, nowIso: string): boolean {
  if (g.revoked_at) return false;
  return !g.expires_at || g.expires_at > nowIso;
}

/**
 * Quyết định ACL cho một hành động trên tài liệu. Xét grant trên tài liệu và trên không gian chứa nó (kế thừa).
 * Bộ sưu tập KHÔNG cấp quyền đọc tài liệu (AC05). Deny thắng allow. "manage" trên tài liệu bao hàm mọi hành động khác.
 */
export function decideAcl(grants: Grant[], principal: Principal, res: AclResource, action: AclAction, policy: ClassificationPolicy, nowIso: string): AclDecision {
  const relevant = grants.filter(
    (g) => live(g, nowIso) && subjectMatches(g, principal) && ((g.resource_type === "document" && g.resource_id === res.document_id) || (g.resource_type === "space" && g.resource_id === res.space_id))
  );
  // Deny "read" chặn mọi hành động; deny hành động X chặn X.
  const denies = relevant.filter((g) => g.effect === "deny" && (g.action === action || g.action === "read"));
  if (denies.length) return { allowed: false, reason: "explicit_deny", matched: denies.map((g) => g.id) };
  let allows = relevant.filter((g) => g.effect === "allow" && (g.action === action || (g.action === "manage" && action !== "read")));
  if (!allows.length) return { allowed: false, reason: "no_grant", matched: [] };
  if (policy.requires_document_grant) {
    allows = allows.filter((g) => g.resource_type === "document");
    if (!allows.length) return { allowed: false, reason: "classification_requires_document_grant", matched: [] };
  }
  if (policy.requires_member_grant) {
    allows = allows.filter((g) => g.subject_type === "member" || g.subject_type === "agent");
    if (!allows.length) return { allowed: false, reason: "classification_requires_member_grant", matched: [] };
  }
  if (!allows.length) return { allowed: false, reason: "no_grant", matched: [] };
  return { allowed: true, reason: "allowed", matched: allows.map((g) => g.id) };
}

/** Hành động khác "read" luôn đòi kèm quyền đọc (không duyệt/xuất thứ mình không được đọc). */
export function decideAction(grants: Grant[], principal: Principal, res: AclResource, action: AclAction, policy: ClassificationPolicy, nowIso: string): AclDecision {
  const read = decideAcl(grants, principal, res, "read", policy, nowIso);
  if (action === "read" || !read.allowed) return read;
  return decideAcl(grants, principal, res, action, policy, nowIso);
}

export const ACL_REASON_LABEL: Record<AclDecision["reason"], string> = {
  allowed: "Được phép theo grant",
  explicit_deny: "Bị từ chối tường minh (deny ưu tiên)",
  no_grant: "Không có grant cho hành động này",
  classification_requires_document_grant: "Mức bảo mật yêu cầu grant trực tiếp trên tài liệu",
  classification_requires_member_grant: "Mức Mật yêu cầu grant chỉ đích danh"
};

// ------------------------------------------------------------------ Vòng đời

export type LifecycleBucket = "current" | "pending_review" | "draft" | "ingestion_error" | "archived" | "revoked" | "approved" | "superseded" | "rejected";

/** Nhóm vòng đời loại trừ nhau để đếm dashboard (AC40). Rà soát KHÔNG là nhóm (thuộc tính chồng lấp). */
export function lifecycleBucket(v: { content_state: string; processing_state: string }): LifecycleBucket {
  if (v.content_state === "revoked") return "revoked";
  if (v.content_state === "archived") return "archived";
  if (v.content_state === "current") return "current";
  if (v.content_state === "superseded") return "superseded";
  if (v.processing_state === "failed" || v.processing_state === "quarantined") return "ingestion_error";
  if (v.content_state === "in_review") return "pending_review";
  if (v.content_state === "approved") return "approved";
  if (v.content_state === "rejected") return "rejected";
  return "draft";
}

export type ReviewState = "not_due" | "due" | "overdue" | "unknown";

/**
 * Trục rà soát: chưa tới hạn / đến hạn (trong cửa sổ trước hạn hoặc đúng ngày) / quá hạn.
 * Đến hạn là cảnh báo; chặn hay không do policy (approval_policies.review_block_when_overdue), hiện rõ trên UI.
 */
export function reviewState(dueDate: string | null | undefined, today: string, windowDays = 14): ReviewState {
  if (!dueDate) return "unknown";
  const due = dueDate.slice(0, 10);
  if (today > due) return "overdue";
  const start = new Date(Date.parse(`${due}T00:00:00Z`) - windowDays * 86_400_000).toISOString().slice(0, 10);
  return today >= start ? "due" : "not_due";
}

export type AiReadiness = "ready" | "not_indexed" | "index_failed" | "not_current" | "revoked" | "blocked" | "policy_denied";

/** Chỉ tài liệu hiện hành + thế hệ chỉ mục đang phục vụ + không bị chặn + policy cho AI mới cấp cho AI (M01, AC16). */
export function aiReadiness(v: { content_state: string; index_state: string; serving_generation: boolean; blocked: boolean; revoked: boolean; ai_allowed: boolean }): AiReadiness {
  if (v.revoked || v.content_state === "revoked") return "revoked";
  if (v.blocked) return "blocked";
  if (v.content_state !== "current") return "not_current";
  if (!v.ai_allowed) return "policy_denied";
  if (v.index_state === "failed") return "index_failed";
  if (!v.serving_generation) return "not_indexed";
  return "ready";
}

/** Metadata tối thiểu trước khi gửi duyệt (đặc tả mục 3). Trường chưa biết ghi "Unknown" là hợp lệ nhưng được cảnh báo. */
export function missingMetadata(d: { title?: string | null; owner_member_id?: string | null; applies_to?: string | null; classification?: string | null; review_cycle_days?: number | null; review_due_at?: string | null; language?: string | null }, v: { change_reason?: string | null; content?: string | null }): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  if (!d.title?.trim()) out.push({ key: "title", label: "Tiêu đề" });
  if (!d.owner_member_id) out.push({ key: "owner", label: "Chủ sở hữu" });
  if (!d.applies_to?.trim() || d.applies_to === "Unknown") out.push({ key: "applies_to", label: "Phạm vi áp dụng" });
  if (!d.classification) out.push({ key: "classification", label: "Mức bảo mật" });
  if (!d.review_cycle_days && !d.review_due_at) out.push({ key: "review", label: "Kỳ rà soát" });
  if (!v.change_reason?.trim()) out.push({ key: "change_reason", label: "Lý do thay đổi" });
  if (!v.content?.trim()) out.push({ key: "content", label: "Nội dung" });
  return out;
}

/** Khoảng hiệu lực chồng lấn (cùng tài liệu + phạm vi). to = null là vô hạn. */
export function windowsOverlap(a: { from: string; to: string | null }, b: { from: string; to: string | null }): boolean {
  const aEnd = a.to ?? "9999-12-31T00:00:00Z";
  const bEnd = b.to ?? "9999-12-31T00:00:00Z";
  return a.from < bEnd && b.from < aEnd;
}

/** Tỷ lệ có mẫu số: không có mẫu số → null (Chưa có dữ liệu), không thay bằng 0. */
export function ratio(numerator: number, denominator: number): number | null {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}
