/**
 * Approval gắn payload_hash (docs/01_product.md mục 13). Server tính lại hash từ canonical serialization,
 * không tin hash client gửi. Bất kỳ đổi nội dung hoặc target nào làm approval mất hiệu lực (T053-T058).
 */
import { hashPayload } from "./hash";

export interface ChangesetPayload {
  site_id: string;
  operation: string;
  target_ids: string[];
  content_revision_id?: string | null;
  base_remote_hash?: string | null;
  after_payload: unknown;
  scope_urls: string[];
  policy_version_id: string;
}

/** Canonical: sắp target/scope để thứ tự không đổi hash, giữ nguyên nội dung. */
export function changesetHash(p: ChangesetPayload): string {
  return `sha256:${hashPayload({ ...p, target_ids: [...p.target_ids].sort(), scope_urls: [...p.scope_urls].sort() })}`;
}

export interface ApprovalRecord {
  id: string;
  tenant_id: string;
  changeset_id: string;
  payload_hash: string;
  reviewer_id: string;
  reviewer_roles: string[];
  decision: "approve" | "reject";
  state: "pending" | "approved" | "rejected" | "expired" | "revoked" | "invalidated";
  expires_at: string;
}

export interface ApprovalRequirement {
  /** Số người duyệt độc lập cần có. */
  approvers: number;
  /** Vai trò được phép duyệt. */
  roles: string[];
  /** Người tạo không được tự duyệt (rủi ro cao). */
  forbidSelf: boolean;
}

export function requirementFor(risk: "low" | "medium" | "high" | "critical", opts: { twoPersonForCritical?: boolean } = {}): ApprovalRequirement {
  if (risk === "critical") return { approvers: opts.twoPersonForCritical === false ? 1 : 2, roles: ["owner", "seo_lead"], forbidSelf: true };
  if (risk === "high") return { approvers: 1, roles: ["owner", "seo_lead"], forbidSelf: true };
  if (risk === "medium") return { approvers: 1, roles: ["owner", "seo_lead", "content_strategist", "technical_seo"], forbidSelf: false };
  return { approvers: 1, roles: ["owner", "seo_lead", "content_strategist", "technical_seo", "publisher"], forbidSelf: false };
}

export interface ApprovalCheck {
  ok: boolean;
  valid: ApprovalRecord[];
  problems: string[];
}

/** Kiểm tra bộ approval hiện có có đủ cho changeset ở hash hiện tại hay không. */
export function evaluateApprovals(input: { tenant_id: string; changeset_id: string; current_hash: string; creator_id: string; now: string; requirement: ApprovalRequirement; approvals: ApprovalRecord[] }): ApprovalCheck {
  const problems: string[] = [];
  const valid: ApprovalRecord[] = [];
  for (const a of input.approvals) {
    if (a.tenant_id !== input.tenant_id || a.changeset_id !== input.changeset_id) { problems.push(`Approval ${a.id} không thuộc changeset/tenant này`); continue; }
    if (a.decision !== "approve" || a.state !== "approved") continue;
    if (a.payload_hash !== input.current_hash) { problems.push(`Approval ${a.id} duyệt bản hash khác (nội dung đã đổi)`); continue; }
    if (Date.parse(a.expires_at) <= Date.parse(input.now)) { problems.push(`Approval ${a.id} đã hết hạn`); continue; }
    if (!a.reviewer_roles.some((r) => input.requirement.roles.includes(r))) { problems.push(`Người duyệt ${a.reviewer_id} không có vai trò được phép`); continue; }
    if (input.requirement.forbidSelf && a.reviewer_id === input.creator_id) { problems.push("Người tạo changeset rủi ro cao không được tự duyệt"); continue; }
    if (valid.some((v) => v.reviewer_id === a.reviewer_id)) continue; // hai lần duyệt của cùng người tính là một
    valid.push(a);
  }
  if (input.approvals.some((a) => a.decision === "reject" && a.state === "rejected" && a.payload_hash === input.current_hash)) problems.push("Có quyết định từ chối cho bản hiện tại");
  const ok = valid.length >= input.requirement.approvers && !problems.some((p) => p.startsWith("Có quyết định từ chối"));
  if (!ok && valid.length < input.requirement.approvers) problems.push(`Cần ${input.requirement.approvers} người duyệt hợp lệ, hiện có ${valid.length}`);
  return { ok, valid, problems };
}
