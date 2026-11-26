/**
 * G6 · Quản trị quy tắc và phân quyền (M31) + Kết nối và nhật ký (M32).
 * - Quy tắc duyệt có phiên bản: "Lưu bản cấu hình" = gửi đề xuất "policy_change" (giám đốc duyệt có MFA); duyệt xong mới kích hoạt
 *   policy_set_version mới, bộ cũ chuyển superseded. Quyền duyệt và thực hiện tiền tách biệt; tài khoản nhận cần xác minh độc lập.
 * - Uỷ quyền có hạn, hạn mức, pháp nhân; chỉ uỷ quyền phần mình đang có; thu hồi có hiệu lực ngay.
 * - Đổi vai trò (admin.roles, xác thực lại, audit). Quản trị kỹ thuật KHÔNG tự cấp quyền tiền/tài liệu cho chính mình.
 * - Kết nối: trạng thái thật ("Chưa kết nối"), mapping, sandbox, lần đồng bộ/lỗi cuối, lời gọi gần đây, inbox webhook (đã che),
 *   outbox chưa phát/dead-letter + phát lại có quyền và idempotency. Secret chỉ là TÊN tham chiếu kho bí mật.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { CONNECTOR_STATUS, DomainError, PERMISSION_MATRIX, ROLES, permissionsForRoles, zMoney, zReason, type Permission } from "@taki/contracts";
import { D, newId } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { registeredConsumers, replayOutboxEvent, writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, pageOf, sendOk } from "../../http";
import { createApprovalRequest, expirePendingFor, registerApprovalHandler, type ApprovalRow, type DecisionInfo } from "../../lib/approvals";
import { lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { nextCode } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import { SCOPE_LABEL, businessDate } from "./g6-common";

// ---------------------------------------------------------------- Quy tắc phê duyệt

/** Loại đối tượng tiền: không cho kiêm nhiệm (allow_self) qua màn này; ngoại lệ phải qua chính sách ngoại lệ có audit. */
const MONEY_TYPES = new Set(["order_adjustment", "schedule_version", "allocation", "refund_request", "receiving_account_version", "reconciliation", "policy_exception", "policy_change"]);
const POLICY_TYPES = ["order_confirm", "order_adjustment", "schedule_version", "allocation", "refund_request", "contract_version", "template_version", "receiving_account_version", "reminder", "reconciliation", "policy_exception", "policy_change"] as const;
const POLICY_TYPE_LABEL: Record<string, string> = { order_confirm: "Xác nhận đơn", order_adjustment: "Điều chỉnh nghĩa vụ", schedule_version: "Lịch thu", allocation: "Phân bổ tiền", refund_request: "Hoàn tiền", contract_version: "Nội dung hợp đồng", template_version: "Mẫu hợp đồng", receiving_account_version: "Tài khoản nhận", reminder: "Nhắc thu", reconciliation: "Phiên đối soát", policy_exception: "Ngoại lệ chính sách", policy_change: "Quy tắc phê duyệt / phân quyền" };
const APPROVER_ROLES = Object.entries(ROLES).filter(([, r]) => r.permissions.includes("approval.decide")).map(([k]) => k);

const zPolicyRow = z.strictObject({
  object_type: z.enum(POLICY_TYPES),
  legal_entity_id: z.string().max(80).nullable(),
  min_amount: zMoney.nullable(),
  max_amount: zMoney.nullable(),
  approver_roles: z.array(z.string().max(40)).min(1).max(5),
  require_step_up: z.boolean(),
  allow_self: z.boolean(),
  separate_executor: z.boolean(),
  description: z.string().trim().min(5).max(300)
});
type PolicyInput = z.infer<typeof zPolicyRow>;

interface PolicyRow extends PolicyInput { id: string; policy_set_version: number; status: string; effective_from: string; approved_by: string | null; created_by: string }

function normRow(p: PolicyInput): PolicyInput {
  return { object_type: p.object_type, require_step_up: Boolean(p.require_step_up), allow_self: Boolean(p.allow_self), separate_executor: Boolean(p.separate_executor), legal_entity_id: p.legal_entity_id || null, min_amount: p.min_amount === null ? null : money(p.min_amount), max_amount: p.max_amount === null ? null : money(p.max_amount), approver_roles: [...p.approver_roles].sort(), description: p.description.trim() };
}

function sortRows(rows: PolicyInput[]): PolicyInput[] {
  return [...rows].sort((a, b) => a.object_type.localeCompare(b.object_type) || String(a.legal_entity_id ?? "").localeCompare(String(b.legal_entity_id ?? "")) || D(a.min_amount ?? "-1").cmp(D(b.min_amount ?? "-1")));
}

async function activePolicies(q: Queryable): Promise<PolicyRow[]> {
  const rows = (await q.query<any>("SELECT id, policy_set_version, status, object_type, legal_entity_id, min_amount, max_amount, approver_roles, require_step_up, allow_self, separate_executor, description, effective_from::text, approved_by, created_by FROM approval_policies WHERE status = 'active' ORDER BY object_type, legal_entity_id NULLS FIRST, min_amount NULLS FIRST")).rows;
  return rows.map((r) => ({ ...r, min_amount: money(r.min_amount), max_amount: money(r.max_amount), effective_from: String(r.effective_from).slice(0, 10) }));
}

/** Kiểm tra bộ quy tắc: vai trò duyệt hợp lệ, không kiêm nhiệm tiền, hoàn tách người thực hiện + MFA, tài khoản nhận MFA, khoảng tiền phủ kín không chồng lấn. */
export function validatePolicySet(rows: PolicyInput[], current: PolicyRow[], legalEntities: string[]): Record<string, string> {
  const err: Record<string, string> = {};
  rows.forEach((p, i) => {
    const k = `policies.${i}`;
    const bad = p.approver_roles.filter((r) => !APPROVER_ROLES.includes(r));
    if (bad.length) err[`${k}.approver_roles`] = `Vai trò không có quyền duyệt: ${bad.map((r) => ROLES[r]?.label ?? r).join(", ")} (quản trị kỹ thuật, Sales, vận hành không duyệt tiền)`;
    if (p.allow_self && MONEY_TYPES.has(p.object_type)) err[`${k}.allow_self`] = "Không mở kiêm nhiệm (tự duyệt) cho nghiệp vụ tiền tại đây; cần chính sách ngoại lệ riêng có audit";
    if (p.object_type === "refund_request" && (!p.separate_executor || !p.require_step_up)) err[`${k}.separate_executor`] = "Hoàn tiền: người duyệt và người thực hiện phải tách biệt, duyệt cần xác thực lại (MFA)";
    if (p.object_type === "receiving_account_version" && !p.require_step_up) err[`${k}.require_step_up`] = "Tài khoản nhận: duyệt cần MFA sau khi xác minh độc lập";
    if (p.object_type === "policy_change" && !p.require_step_up) err[`${k}.require_step_up`] = "Đổi quy tắc phê duyệt cần MFA";
    if (p.legal_entity_id && !legalEntities.includes(p.legal_entity_id)) err[`${k}.legal_entity_id`] = "Pháp nhân không thuộc doanh nghiệp";
    if (p.min_amount !== null && p.max_amount !== null && !D(p.min_amount).lt(D(p.max_amount))) err[`${k}.max_amount`] = "Hạn mức tối đa phải lớn hơn tối thiểu";
    if ((p.min_amount && D(p.min_amount).lt(0)) || (p.max_amount && D(p.max_amount).lt(0))) err[`${k}.min_amount`] = "Hạn mức không âm";
  });
  // Phủ kín và không chồng lấn theo (loại, pháp nhân)
  const groups = new Map<string, PolicyInput[]>();
  for (const p of rows) {
    const key = `${p.object_type}|${p.legal_entity_id ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  for (const [key, list] of groups) {
    const s = [...list].sort((a, b) => D(a.min_amount ?? "-1").cmp(D(b.min_amount ?? "-1")));
    const [type] = key.split("|");
    if (s[0].min_amount !== null) err[`coverage.${type}`] = `${POLICY_TYPE_LABEL[type] ?? type}: khoảng tiền đầu tiên phải bắt đầu từ 0 (để trống tối thiểu)`;
    for (let i = 1; i < s.length; i++) if (s[i - 1].max_amount === null || s[i].min_amount === null || !D(s[i - 1].max_amount!).eq(D(s[i].min_amount!))) err[`coverage.${type}`] = `${POLICY_TYPE_LABEL[type] ?? type}: khoảng tiền phải nối tiếp, không chồng lấn hay hở (tối thiểu < số tiền ≤ tối đa)`;
    if (s[s.length - 1].max_amount !== null) err[`coverage.${type}`] = `${POLICY_TYPE_LABEL[type] ?? type}: khoảng cuối phải không giới hạn tối đa`;
  }
  const types = new Set(rows.map((r) => r.object_type));
  for (const t of new Set(current.map((c) => c.object_type))) if (!types.has(t as any)) err[`coverage.${t}`] = `Không được bỏ trống quy tắc cho ${POLICY_TYPE_LABEL[t] ?? t}`;
  if (!types.has("policy_change")) err["coverage.policy_change"] = "Phải giữ quy tắc duyệt cho thay đổi quy tắc";
  return err;
}

function describeRow(p: Pick<PolicyInput, "approver_roles" | "min_amount" | "max_amount" | "require_step_up" | "separate_executor">): string {
  const range = p.min_amount === null && p.max_amount === null ? "mọi mức tiền" : p.min_amount === null ? `đến ${money(p.max_amount)} đ` : p.max_amount === null ? `trên ${money(p.min_amount)} đ` : `trên ${money(p.min_amount)} đến ${money(p.max_amount)} đ`;
  return `${p.approver_roles.map((r) => ROLES[r]?.label ?? r).join(" hoặc ")} · ${range}${p.require_step_up ? " · MFA" : ""}${p.separate_executor ? " · tách người thực hiện" : ""}`;
}

/** Khác biệt bộ đề xuất so với bộ hiện hành (theo loại đối tượng). */
export function policyDiff(current: PolicyInput[], next: PolicyInput[]) {
  const types = [...new Set([...current, ...next].map((r) => r.object_type))].sort();
  return types
    .map((t) => {
      const a = sortRows(current.filter((r) => r.object_type === t).map(normRow));
      const b = sortRows(next.filter((r) => r.object_type === t).map(normRow));
      const sig = (xs: PolicyInput[]) => JSON.stringify(xs.map((x) => ({ ...x, description: "" })));
      return { object_type: t, label: POLICY_TYPE_LABEL[t] ?? t, before: a.map(describeRow), after: b.map(describeRow), changed: sig(a) !== sig(b) || a.map((x) => x.description).join("|") !== b.map((x) => x.description).join("|") };
    });
}

function proposalHash(rows: PolicyInput[], reason: string) {
  return contentHash({ policies: sortRows(rows.map(normRow)), reason });
}

registerApprovalHandler("policy_change", {
  label: "Quy tắc phê duyệt và phân quyền",
  async snapshot(q, objectId) {
    const p = (await q.query<any>("SELECT * FROM policy_change_proposals WHERE id = $1", [objectId])).rows[0];
    if (!p) throw new DomainError("NOT_FOUND", "Không còn đề xuất quy tắc này");
    const cur = await activePolicies(q);
    const diff = policyDiff(cur, p.policies);
    return {
      version: p.version,
      content_hash: p.content_hash,
      amount: null,
      legal_entity_id: p.legal_entity_id,
      order_id: null,
      code: p.code,
      preview: { kind: "policy_change", base_set_version: p.base_set_version, target_set_version: p.target_set_version, current_set_version: cur[0]?.policy_set_version ?? null, reason: p.reason, status: p.status, rule_count: p.policies.length, changes: diff.filter((d) => d.changed), unchanged: diff.filter((d) => !d.changed).map((d) => d.label) }
    };
  },
  async onApproved(q: Queryable, req: ApprovalRow, d: DecisionInfo) {
    const p = (await q.query<any>("SELECT * FROM policy_change_proposals WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
    if (!p || p.status !== "pending_approval") throw new DomainError("CONFLICT", "Đề xuất không còn ở trạng thái chờ duyệt");
    const cur = (await q.query<{ v: number | null }>("SELECT max(policy_set_version) AS v FROM approval_policies WHERE status = 'active'")).rows[0]?.v ?? 0;
    if (Number(cur) !== Number(p.base_set_version)) throw new DomainError("CONFLICT", `Bộ quy tắc hiện hành đã đổi sang v${cur}; cần đề xuất lại trên bộ mới`);
    const eff = d.at.slice(0, 10);
    await q.query("UPDATE approval_policies SET status = 'superseded' WHERE status = 'active'");
    for (const r of p.policies as PolicyInput[]) {
      await q.query(
        "INSERT INTO approval_policies (id, tenant_id, policy_set_version, status, object_type, legal_entity_id, min_amount, max_amount, approver_roles, require_step_up, allow_self, separate_executor, description, effective_from, created_by, approved_by, created_at) VALUES ($1,$2,$3,'active',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
        [newId("pol"), d.tenant_id, p.target_set_version, r.object_type, r.legal_entity_id, r.min_amount, r.max_amount, r.approver_roles, r.require_step_up, r.allow_self, r.separate_executor, r.description, eff, p.requested_by, d.decided_by, d.at]
      );
    }
    await q.query("UPDATE policy_change_proposals SET status = 'approved', decided_by = $2, decided_at = $3, effective_from = $4, updated_at = $3 WHERE id = $1", [p.id, d.decided_by, d.at, eff]);
    await writeAudit(q, { tenant_id: d.tenant_id, actor_id: d.decided_by, actor_type: "user", action: "policy_set.activated", object_type: "approval_policy_set", object_id: `v${p.target_set_version}`, summary: `Kích hoạt bộ quy tắc phê duyệt v${p.target_set_version} (${p.code}); bộ v${p.base_set_version} chuyển thay thế`, reason: p.reason, before: { set_version: p.base_set_version }, after: { set_version: p.target_set_version, rules: p.policies.length }, trace_id: d.trace_id, at: d.at });
    await writeOutbox(q, { tenant_id: d.tenant_id, aggregate_type: "approval_policy_set", aggregate_id: p.id, aggregate_version: p.target_set_version, type: "PolicySetActivated", payload: { proposal_id: p.id, set_version: p.target_set_version }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
  },
  async onRejected(q, req, d) {
    const st = (await q.query<{ state: string }>("SELECT state FROM approval_requests WHERE id = $1", [req.id])).rows[0]?.state;
    const next = st === "withdrawn" ? "withdrawn" : st === "changes_requested" ? "changes_requested" : "rejected";
    await q.query("UPDATE policy_change_proposals SET status = $2, decided_by = $3, decided_at = $4, updated_at = $4 WHERE id = $1 AND status = 'pending_approval'", [req.object_id, next, d.decided_by, d.at]);
  },
  link: (req) => `/admin/policies?proposal=${req.object_id}`
});

async function legalEntityForPolicy(ctx: Ctx, le?: string | null): Promise<string> {
  if (le) {
    if (!ctx.inLegalEntity(le)) throw new DomainError("NOT_FOUND", "Pháp nhân không thuộc phạm vi của bạn");
    return le;
  }
  // Quy tắc áp cho toàn doanh nghiệp: gắn yêu cầu duyệt vào pháp nhân đầu tiên theo tên trong phạm vi của người đề nghị
  const r = (await ctx.q<{ id: string }>("SELECT id FROM legal_entities WHERE id = ANY($1) AND status = 'active' ORDER BY name LIMIT 1", [ctx.legalEntityIds]))[0];
  if (!r) throw new DomainError("SCOPE_DENIED", "Bạn không có pháp nhân nào trong phạm vi");
  return r.id;
}

// ---------------------------------------------------------------- Vai trò

const TECH_PERMS = new Set<Permission>(ROLES.tech_admin.permissions);
/** Quyền tiền/tài liệu/giao dịch: mọi quyền ngoài nhóm quản trị kỹ thuật. */
function sensitivePerms(roles: string[]): Permission[] {
  return [...permissionsForRoles(roles)].filter((p) => !TECH_PERMS.has(p));
}

// ---------------------------------------------------------------- Kết nối

const MAPPING_LABEL: Record<string, string> = { designed: "Mapping đã thiết kế", pending_provider: "Chờ chọn nhà cung cấp", pending_config: "Chờ cấu hình", pending_mapping: "Chờ mapping", mapped: "Đã mapping" };
const KIND_LABEL: Record<string, string> = { crm: "CRM", workspace: "TAKI Workspace", people: "People OS", bank: "Ngân hàng / sao kê", gateway: "Cổng thu", esign: "Chữ ký điện tử", invoice: "Hoá đơn điện tử", accounting: "Kế toán / sổ cái", lms: "LMS / vận hành", operations: "Vận hành" };
const CONNECTOR_OF_KIND: Record<string, string[]> = { crm: ["crm"], bank: ["bank"], gateway: ["gateway"], esign: ["esign"], invoice: ["invoice"], accounting: ["accounting"], lms: ["lms", "operations"], operations: ["operations"], workspace: [], people: [] };
const PROVIDERS_OF_KIND: Record<string, string[]> = { bank: ["bank_demo"], gateway: ["gateway_demo"], esign: ["esign_sandbox"], invoice: ["invoice_sandbox"], lms: ["lms_sandbox"], crm: ["crm"] };

function maskMerchant(v: string | null): string | null {
  if (!v) return null;
  return v.length <= 6 ? "••••" : `${v.slice(0, 4)}••••${v.slice(-3)}`;
}

export async function registerAdminRoutes(app: FastifyInstance, deps: ServerDeps) {
  // ------------------------------------------------------------ M31 đọc
  app.get("/api/v1/admin/policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.policies", "admin.roles", "approval.decide", "audit.read");
    const policies = await ctx.tx((q) => activePolicies(q));
    const les = await ctx.q<{ id: string; code: string; short_name: string }>("SELECT id, code, short_name FROM legal_entities ORDER BY code");
    const leName = new Map(les.map((l) => [l.id, l.short_name]));
    const props = await ctx.q<any>("SELECT id, code, status, base_set_version, target_set_version, reason, requested_by, decided_by, decided_at, created_at, updated_at, version, content_hash, policies FROM policy_change_proposals ORDER BY created_at DESC LIMIT 20");
    const apr = props.length ? await ctx.q<{ id: string; object_id: string; state: string; code: string; version: number; content_hash: string }>("SELECT id, object_id, state, code, version, content_hash FROM approval_requests WHERE object_type = 'policy_change' AND object_id = ANY($1) ORDER BY created_at DESC", [props.map((p: any) => p.id)]) : [];
    const canSeeMembers = ctx.has("admin.roles") || ctx.has("admin.policies");
    const members = canSeeMembers ? await ctx.q<any>("SELECT m.id, m.display_name, m.full_name, m.title, m.status, m.legal_entity_ids, ms.roles, ms.status AS membership_status, ms.version AS membership_version FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE ms.kind = 'employee' ORDER BY m.display_name") : [];
    const dlgWhere = ctx.has("admin.policies") ? "TRUE" : "(d.from_member_id = $1 OR d.to_member_id = $1)";
    const delegations = await ctx.q<any>(`SELECT d.* FROM delegations d WHERE ${dlgWhere} ORDER BY d.status, d.ends_at DESC LIMIT 50`, ctx.has("admin.policies") ? [] : [ctx.member.id]);
    const people = await membersLite(ctx, [...props.flatMap((p: any) => [p.requested_by, p.decided_by]), ...delegations.flatMap((d: any) => [d.from_member_id, d.to_member_id, d.revoked_by]), ...policies.flatMap((p) => [p.approved_by])]);
    const roleCount = new Map<string, number>();
    for (const m of members) for (const r of m.roles) if (m.membership_status === "active") roleCount.set(r, (roleCount.get(r) ?? 0) + 1);
    const changes = ctx.has("admin.policies") || ctx.has("audit.read") ? await ctx.q<any>("SELECT id, actor_name, action, object_type, object_id, summary, reason, outcome, occurred_at FROM audit_events WHERE object_type IN ('approval_policy_set','policy_change_proposal','delegation','membership') OR action LIKE 'policy%' OR action LIKE 'delegation%' OR action LIKE 'role%' ORDER BY occurred_at DESC LIMIT 30") : [];
    const now = ctx.nowIso();
    // Phạm vi duyệt tôi có thể uỷ quyền (chỉ phần mình đang có)
    const delegable = ctx.has("approval.decide") ? policies.filter((p) => p.approver_roles.some((r) => ctx.roles.includes(r))).map((p) => ({ object_type: p.object_type, label: POLICY_TYPE_LABEL[p.object_type] ?? p.object_type, legal_entity_id: p.legal_entity_id, max_amount: p.max_amount })) : [];
    return sendOk(
      reply,
      {
        set_version: policies[0]?.policy_set_version ?? null,
        effective_from: policies.map((p) => p.effective_from).sort().pop() ?? null,
        policies: policies.map((p) => ({ ...p, type_label: POLICY_TYPE_LABEL[p.object_type] ?? p.object_type, legal_entity_label: p.legal_entity_id ? leName.get(p.legal_entity_id) ?? p.legal_entity_id : "Mọi pháp nhân", approver_role_labels: p.approver_roles.map((r) => ROLES[r]?.label ?? r), approved_by_member: lite(people, p.approved_by), rule_text: describeRow(p) })),
        policy_types: POLICY_TYPES.map((t) => ({ key: t, label: POLICY_TYPE_LABEL[t], money: MONEY_TYPES.has(t) })),
        approver_roles: APPROVER_ROLES.map((r) => ({ key: r, label: ROLES[r].label })),
        proposals: props.map((p: any) => {
          const a = apr.find((x) => x.object_id === p.id && x.state === "pending") ?? apr.find((x) => x.object_id === p.id) ?? null;
          return { id: p.id, code: p.code, status: p.status, base_set_version: p.base_set_version, target_set_version: p.target_set_version, reason: p.reason, version: p.version, content_hash: p.content_hash, rule_count: p.policies.length, requested_by_member: lite(people, p.requested_by), decided_by_member: lite(people, p.decided_by), decided_at: iso(p.decided_at), created_at: iso(p.created_at), approval: a, mine: p.requested_by === ctx.member.id, policies: p.policies };
        }),
        controls: [
          { key: "obligation", label: "Giảm nghĩa vụ", handler: "Người lập + người duyệt", control: "Không tự duyệt" },
          { key: "refund", label: "Hoàn tiền", handler: "Duyệt + thực hiện (hai người khác nhau)", control: "Theo hạn mức, duyệt có MFA" },
          { key: "bank_account", label: "Tài khoản nhận", handler: "Đề nghị + xác minh độc lập + duyệt", control: "MFA, người xác minh khác người đề nghị" },
          { key: "export", label: "Xuất dữ liệu", handler: "Quyền riêng (report.export)", control: "Kiểm tra quyền lúc tạo và lúc tải, có nhật ký" },
          { key: "tech_admin", label: "Quản trị kỹ thuật", handler: "Kết nối, tài khoản, nhật ký", control: "Không có quyền tiền/tài liệu mặc định; không tự cấp cho mình" }
        ],
        matrix: PERMISSION_MATRIX.map((m) => ({ ...m, roles: Object.entries(ROLES).filter(([, r]) => m.perms.some((p) => r.permissions.includes(p))).map(([k, r]) => ({ key: k, label: r.label, perms: m.perms.filter((p) => r.permissions.includes(p)) })) })),
        roles: Object.entries(ROLES).map(([k, r]) => ({ key: k, label: r.label, scope: r.scope, scope_label: SCOPE_LABEL[r.scope], description: r.description, permissions: r.permissions, money_permissions: r.permissions.filter((p) => !TECH_PERMS.has(p)).length, members: roleCount.get(k) ?? 0 })),
        members: members.map((m: any) => ({ id: m.id, display_name: m.display_name, full_name: m.full_name, title: m.title, status: m.status, membership_status: m.membership_status, roles: m.roles, role_labels: m.roles.map((r: string) => ROLES[r]?.label ?? r), legal_entities: m.legal_entity_ids ? m.legal_entity_ids.map((x: string) => leName.get(x) ?? x) : ["Mọi pháp nhân"], version: m.membership_version, is_me: m.id === ctx.member.id })),
        delegations: delegations.map((d: any) => ({ id: d.id, from_member: lite(people, d.from_member_id), to_member: lite(people, d.to_member_id), object_types: d.object_types, object_type_labels: d.object_types.map((t: string) => POLICY_TYPE_LABEL[t] ?? t), legal_entity_label: d.legal_entity_id ? leName.get(d.legal_entity_id) ?? d.legal_entity_id : "Mọi pháp nhân", max_amount: money(d.max_amount), starts_at: iso(d.starts_at), ends_at: iso(d.ends_at), reason: d.reason, status: d.status, effective_now: d.status === "active" && iso(d.starts_at)! <= now && iso(d.ends_at)! > now, revoked_at: iso(d.revoked_at), revoked_by: lite(people, d.revoked_by), can_revoke: d.status === "active" && (d.from_member_id === ctx.member.id || ctx.has("admin.policies")) })),
        delegable,
        legal_entities: les.filter((l) => ctx.legalEntityIds.includes(l.id)),
        recent_changes: changes.map((c: any) => ({ ...c, occurred_at: iso(c.occurred_at) })),
        can: { propose: ctx.has("admin.policies"), manage_roles: ctx.has("admin.roles"), delegate: ctx.has("approval.decide"), see_members: canSeeMembers }
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: policies[0]?.policy_set_version ?? null })
    );
  });

  // ------------------------------------------------------------ M31 đề xuất bộ quy tắc
  const zProposal = z.strictObject({ policies: z.array(zPolicyRow).min(1).max(80), reason: zReason, legal_entity_id: z.string().max(80).optional() });

  app.post("/api/v1/admin/policies/proposals", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/policies/proposals", async () => {
      const ctx = req.ctx;
      ctx.require("admin.policies");
      const body = zProposal.parse(req.body ?? {});
      const rows = body.policies.map(normRow);
      const current = await ctx.tx((q) => activePolicies(q));
      const leAll = (await ctx.q<{ id: string }>("SELECT id FROM legal_entities")).map((r) => r.id);
      const errs = validatePolicySet(rows, current, leAll);
      if (Object.keys(errs).length) throw new DomainError("VALIDATION_FAILED", "Bộ quy tắc chưa hợp lệ", { fieldErrors: errs });
      const diff = policyDiff(current, rows);
      if (!diff.some((d) => d.changed)) throw new DomainError("VALIDATION_FAILED", "Bộ đề xuất không khác bộ đang hiệu lực");
      const pending = (await ctx.q<{ code: string }>("SELECT code FROM policy_change_proposals WHERE status = 'pending_approval' LIMIT 1"))[0];
      if (pending) throw new DomainError("CONFLICT", `Đang có đề xuất ${pending.code} chờ duyệt; sửa hoặc rút đề xuất đó trước`);
      const le = await legalEntityForPolicy(ctx, body.legal_entity_id);
      const base = current[0]?.policy_set_version ?? 0;
      const id = newId("pcp");
      const hash = proposalHash(rows, body.reason);
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, le, "policy_change", "QT-");
        await q.query("INSERT INTO policy_change_proposals (id, tenant_id, legal_entity_id, code, base_set_version, target_set_version, policies, effective_from, reason, content_hash, status, requested_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending_approval',$11,$12,$12,1)", [id, ctx.tenant.id, le, code, base, base + 1, JSON.stringify(rows), ctx.today(), body.reason, hash, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "policy.proposed", object_type: "policy_change_proposal", object_id: id, summary: `Đề xuất bộ quy tắc v${base + 1} (${code}): ${diff.filter((d) => d.changed).map((d) => d.label).join(", ")}`, reason: body.reason, after: { rules: rows.length, changed: diff.filter((d) => d.changed).map((d) => d.object_type) } });
        const a = await createApprovalRequest(q, ctx, { object_type: "policy_change", object_id: id, object_code: code, order_id: null, object_version: 1, content_hash: hash, title: `Đổi quy tắc phê duyệt: bộ v${base + 1}`, summary: `${diff.filter((d) => d.changed).length} nhóm thay đổi · ${body.reason}`, amount: null, legal_entity_id: le, dataset: ctx.isDemoTenant ? "DEMO-A" : "LIVE" });
        await q.query("UPDATE policy_change_proposals SET approval_id = $2 WHERE id = $1", [id, a.id]);
        return { code, approval: a };
      });
      return { status: 201, body: { data: { id, code: out.code, status: "pending_approval", version: 1, content_hash: hash, approval_id: out.approval.id, approval_code: out.approval.code, target_set_version: base + 1, changes: diff.filter((d) => d.changed) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Sửa đề xuất đang chờ: phiên bản mới + hash mới; yêu cầu duyệt cũ hết hiệu lực (duyệt cũ không gắn lên nội dung mới). */
  app.post("/api/v1/admin/policies/proposals/:id/revise", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/policies/proposals/:id/revise", async () => {
      const ctx = req.ctx;
      ctx.require("admin.policies");
      const { id } = req.params as { id: string };
      const body = zProposal.extend({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const p = (await ctx.q<any>("SELECT * FROM policy_change_proposals WHERE id = $1 OR code = $1", [id]))[0];
      if (!p) throw new DomainError("NOT_FOUND");
      if (p.requested_by !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người đề xuất được sửa đề xuất này");
      if (!["pending_approval", "changes_requested"].includes(p.status)) throw new DomainError("CONFLICT", "Đề xuất đã đóng; tạo đề xuất mới");
      if (p.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Đề xuất đã ở phiên bản ${p.version}`, { currentVersion: p.version });
      const rows = body.policies.map(normRow);
      const current = await ctx.tx((q) => activePolicies(q));
      const leAll = (await ctx.q<{ id: string }>("SELECT id FROM legal_entities")).map((r) => r.id);
      const errs = validatePolicySet(rows, current, leAll);
      if (Object.keys(errs).length) throw new DomainError("VALIDATION_FAILED", "Bộ quy tắc chưa hợp lệ", { fieldErrors: errs });
      const hash = proposalHash(rows, body.reason);
      const nv = p.version + 1;
      const out = await ctx.tx(async (q) => {
        const u = await q.query("UPDATE policy_change_proposals SET policies = $2, reason = $3, content_hash = $4, version = version + 1, status = 'pending_approval', updated_at = $5 WHERE id = $1 AND version = $6 RETURNING id", [p.id, JSON.stringify(rows), body.reason, hash, ctx.nowIso(), p.version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đề xuất vừa thay đổi", { currentVersion: p.version + 1 });
        await expirePendingFor(q, ctx, "policy_change", p.id, "Đề xuất đã sửa sang phiên bản mới");
        await ctx.audit(q, { action: "policy.revised", object_type: "policy_change_proposal", object_id: p.id, summary: `Sửa đề xuất ${p.code} sang phiên bản ${nv}; yêu cầu duyệt cũ hết hiệu lực`, reason: body.reason });
        const a = await createApprovalRequest(q, ctx, { object_type: "policy_change", object_id: p.id, object_code: p.code, order_id: null, object_version: nv, content_hash: hash, title: `Đổi quy tắc phê duyệt: bộ v${p.target_set_version} (sửa lần ${nv - 1})`, summary: body.reason, amount: null, legal_entity_id: p.legal_entity_id, dataset: ctx.isDemoTenant ? "DEMO-A" : "LIVE" });
        await q.query("UPDATE policy_change_proposals SET approval_id = $2 WHERE id = $1", [p.id, a.id]);
        return a;
      });
      ctx.emit({ to: "tenant", type: "approval.updated", data: { id: out.id } });
      return { status: 200, body: { data: { id: p.id, code: p.code, version: nv, content_hash: hash, approval_id: out.id, approval_code: out.code }, meta: ctx.meta({ version: nv }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Uỷ quyền
  app.post("/api/v1/admin/delegations", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/delegations", async () => {
      const ctx = req.ctx;
      ctx.require("approval.decide");
      const body = z.strictObject({ to_member_id: z.string().min(1).max(80), object_types: z.array(z.enum(POLICY_TYPES)).min(1).max(12), legal_entity_id: z.string().max(80).nullable().optional(), max_amount: zMoney.nullable().optional(), starts_at: z.string().datetime({ offset: true }), ends_at: z.string().datetime({ offset: true }), reason: zReason }).parse(req.body ?? {});
      if (body.to_member_id === ctx.member.id) throw new DomainError("VALIDATION_FAILED", "Không uỷ quyền cho chính mình", { fieldErrors: { to_member_id: "Chọn người khác" } });
      const to = (await ctx.q<any>("SELECT m.id, m.display_name, m.status, ms.roles, ms.status AS ms_status FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.id = $1", [body.to_member_id]))[0];
      if (!to || to.status !== "active" || to.ms_status !== "active") throw new DomainError("NOT_FOUND", "Người nhận uỷ quyền không còn hoạt động");
      if (!sensitivePerms(to.roles).length) throw new DomainError("SEGREGATION_VIOLATION", "Không uỷ quyền duyệt tiền/tài liệu cho tài khoản chỉ có vai trò quản trị kỹ thuật");
      if (body.legal_entity_id && !ctx.inLegalEntity(body.legal_entity_id)) throw new DomainError("NOT_FOUND", "Pháp nhân ngoài phạm vi của bạn");
      const starts = Date.parse(body.starts_at);
      const ends = Date.parse(body.ends_at);
      if (!(ends > starts)) throw new DomainError("VALIDATION_FAILED", "Thời điểm kết thúc phải sau thời điểm bắt đầu", { fieldErrors: { ends_at: "Sau thời điểm bắt đầu" } });
      if (ends - starts > 90 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Uỷ quyền tối đa 90 ngày", { fieldErrors: { ends_at: "Tối đa 90 ngày" } });
      if (ends <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Uỷ quyền đã hết hạn ngay khi tạo", { fieldErrors: { ends_at: "Phải ở tương lai" } });
      // Chỉ uỷ quyền phần mình đang có: loại đối tượng mình là người duyệt theo quy tắc hiện hành, trong hạn mức của mình
      const pol = await ctx.tx((q) => activePolicies(q));
      const errs: Record<string, string> = {};
      for (const t of body.object_types) {
        const mine = pol.filter((p) => p.object_type === t && p.approver_roles.some((r) => ctx.roles.includes(r)) && (!body.legal_entity_id || !p.legal_entity_id || p.legal_entity_id === body.legal_entity_id));
        if (!mine.length) {
          errs[`object_types.${t}`] = `Bạn không có quyền duyệt ${POLICY_TYPE_LABEL[t] ?? t} để uỷ quyền`;
          continue;
        }
        const cap = mine.some((p) => p.max_amount === null) ? null : mine.map((p) => D(p.max_amount!)).reduce((a, b) => (a.gt(b) ? a : b));
        if (cap !== null && (!body.max_amount || D(body.max_amount).gt(cap))) errs.max_amount = `Hạn mức uỷ quyền cho ${POLICY_TYPE_LABEL[t] ?? t} không vượt hạn mức của bạn (${money(cap.toString())} đ)`;
      }
      if (Object.keys(errs).length) throw new DomainError("LIMIT_EXCEEDED", "Chỉ uỷ quyền được phần quyền duyệt mình đang có", { fieldErrors: errs });
      const id = newId("dlg");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO delegations (id, tenant_id, from_member_id, to_member_id, object_types, legal_entity_id, max_amount, starts_at, ends_at, reason, status, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12)", [id, ctx.tenant.id, ctx.member.id, body.to_member_id, body.object_types, body.legal_entity_id ?? null, body.max_amount ?? null, body.starts_at, body.ends_at, body.reason, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "delegation.created", object_type: "delegation", object_id: id, summary: `Uỷ quyền duyệt ${body.object_types.map((t) => POLICY_TYPE_LABEL[t] ?? t).join(", ")} cho ${to.display_name}${body.max_amount ? ` đến ${money(body.max_amount)} đ` : ""}`, reason: body.reason, after: { to: body.to_member_id, object_types: body.object_types, max_amount: body.max_amount ?? null, starts_at: body.starts_at, ends_at: body.ends_at } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.to_member_id], category: "approval", kind: "delegation.created", title: `${ctx.member.display_name} uỷ quyền duyệt cho bạn đến ${body.ends_at.slice(0, 10).split("-").reverse().join("/")}`, link: "/approvals?box=to_me", object_type: "delegation", object_id: id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
      });
      ctx.emit({ to: [body.to_member_id], type: "approval.updated", data: { delegation: id } });
      return { status: 201, body: { data: { id, status: "active" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/delegations/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/delegations/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const d = (await ctx.q<any>("SELECT * FROM delegations WHERE id = $1", [id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      if (d.from_member_id !== ctx.member.id && !ctx.has("admin.policies")) throw new DomainError("NOT_FOUND");
      if (d.status !== "active") throw new DomainError("ALREADY_DECIDED", "Uỷ quyền đã thu hồi");
      await ctx.tx(async (q) => {
        await q.query("UPDATE delegations SET status = 'revoked', revoked_at = $2, revoked_by = $3 WHERE id = $1 AND status = 'active'", [id, ctx.nowIso(), ctx.member.id]);
        await ctx.audit(q, { action: "delegation.revoked", object_type: "delegation", object_id: id, summary: "Thu hồi uỷ quyền duyệt (hiệu lực ngay ở request tiếp theo)", reason: body.reason });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [d.to_member_id], category: "approval", kind: "delegation.revoked", title: "Uỷ quyền duyệt của bạn đã bị thu hồi", link: "/approvals", object_type: "delegation", object_id: id, actor_member_id: ctx.member.id, at: ctx.nowIso(), dedupe_key: `delegation.revoked:${id}` });
      });
      ctx.emit({ to: [d.to_member_id], type: "approval.updated", data: { delegation: id } });
      ctx.emit({ to: [d.to_member_id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { id, status: "revoked" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Vai trò thành viên
  app.post("/api/v1/admin/members/:id/roles", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/:id/roles", async () => {
      const ctx = req.ctx;
      ctx.require("admin.roles");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ roles: z.array(z.string().max(40)).min(1).max(5), reason: zReason, expected_version: z.number().int().min(1).optional() }).parse(req.body ?? {});
      const bad = body.roles.filter((r) => !ROLES[r]);
      if (bad.length) throw new DomainError("VALIDATION_FAILED", `Vai trò không tồn tại: ${bad.join(", ")}`, { fieldErrors: { roles: "Vai trò không hợp lệ" } });
      const ms = (await ctx.q<any>("SELECT ms.id, ms.user_id, ms.member_id, ms.roles, ms.version, ms.status, m.display_name FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.member_id = $1 AND ms.tenant_id = $2", [id, ctx.tenant.id]))[0];
      if (!ms) throw new DomainError("NOT_FOUND");
      if (ms.member_id === ctx.member.id) {
        const gained = sensitivePerms(body.roles).filter((p) => !sensitivePerms(ms.roles).includes(p));
        if (gained.length) {
          await ctx.tx((q) => ctx.audit(q, { action: "role.self_grant_denied", object_type: "membership", object_id: ms.id, summary: `Từ chối tự cấp quyền tiền/tài liệu cho chính mình (${gained.slice(0, 5).join(", ")}${gained.length > 5 ? "…" : ""})`, outcome: "denied" }));
          throw new DomainError("SEGREGATION_VIOLATION", "Quản trị viên không tự cấp quyền tiền/tài liệu cho chính mình; cần người có thẩm quyền khác thực hiện");
        }
      }
      const at = ctx.requireStepUp();
      if (body.expected_version !== undefined && body.expected_version !== ms.version) throw new DomainError("VERSION_CONFLICT", `Vai trò đã đổi (phiên bản ${ms.version})`, { currentVersion: ms.version });
      const before = [...ms.roles].sort();
      const after = [...new Set(body.roles)].sort();
      if (JSON.stringify(before) === JSON.stringify(after)) throw new DomainError("VALIDATION_FAILED", "Vai trò không thay đổi");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE memberships SET roles = $2, version = version + 1, updated_at = $3 WHERE id = $1 AND version = $4 RETURNING version", [ms.id, after, ctx.nowIso(), ms.version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Vai trò vừa thay đổi", { currentVersion: ms.version + 1 });
        // Quyền mới có hiệu lực ngay ở request tiếp theo (context đọc lại membership). Huỷ xác thực lại đang có và job chưa chạy của người đó.
        await q.query("UPDATE sessions SET mfa_verified_at = NULL WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL", [ms.user_id, ctx.tenant.id]);
        await q.query("UPDATE jobs SET state = 'cancelled', last_error = 'Quyền người yêu cầu đã thay đổi', updated_at = $3 WHERE tenant_id = $1 AND created_by = $2 AND state = 'queued' AND queue IN ('report','ai')", [ctx.tenant.id, ms.member_id, ctx.nowIso()]);
        await q.query("UPDATE exports SET status = 'denied', denied_reason = 'Quyền người yêu cầu đã thay đổi trước khi tạo tệp' WHERE requested_by = $1 AND status = 'queued'", [ms.member_id]);
        await ctx.audit(q, { action: "role.changed", object_type: "membership", object_id: ms.id, summary: `Đổi vai trò ${ms.display_name}: ${before.map((r: string) => ROLES[r]?.label ?? r).join(", ")} → ${after.map((r) => ROLES[r]?.label ?? r).join(", ")} (xác thực lại ${at})`, reason: body.reason, before: { roles: before }, after: { roles: after } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [ms.member_id], category: "system", kind: "role.changed", title: `Vai trò của bạn đã đổi: ${after.map((r) => ROLES[r]?.label ?? r).join(", ")}`, link: "/dashboard", object_type: "membership", object_id: ms.id, actor_member_id: ctx.member.id, at: ctx.nowIso(), dedupe_key: `role.changed:${ms.id}:${ms.version + 1}` });
      });
      ctx.emit({ to: [ms.member_id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { member_id: ms.member_id, roles: after, version: ms.version + 1, effective: "Áp dụng ngay ở request tiếp theo (API, tìm kiếm, xuất, AI)" }, meta: ctx.meta({ version: ms.version + 1 }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ M32 kết nối và nhật ký
  app.get("/api/v1/admin/integrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "audit.read");
    const integ = await ctx.q<any>("SELECT * FROM integrations ORDER BY CASE kind WHEN 'crm' THEN 1 WHEN 'workspace' THEN 2 WHEN 'people' THEN 3 WHEN 'bank' THEN 4 WHEN 'gateway' THEN 5 WHEN 'esign' THEN 6 WHEN 'invoice' THEN 7 WHEN 'accounting' THEN 8 ELSE 9 END");
    const calls = await ctx.q<any>("SELECT id, connector, operation, request_key, object_type, object_id, outcome, external_id, error, actor_id, created_at FROM connector_calls ORDER BY created_at DESC LIMIT 40");
    const inbox = (await ctx.db.system.query<any>("SELECT id, provider, event_id, event_type, merchant_account, signature_ok, status, outcome, error, attempts, received_at, processed_at FROM webhook_inbox w WHERE w.tenant_id = $1 OR (w.tenant_id IS NULL AND w.merchant_account IN (SELECT merchant_account FROM provider_accounts WHERE tenant_id = $1)) ORDER BY received_at DESC LIMIT 40", [ctx.tenant.id])).rows;
    const outbox = (await ctx.db.system.query<any>("SELECT id, aggregate_type, aggregate_id, aggregate_version, type, attempts, last_error, next_attempt_at, dead_at, published_at, occurred_at FROM outbox_events WHERE tenant_id = $1 AND (published_at IS NULL OR dead_at IS NOT NULL) ORDER BY occurred_at DESC LIMIT 50", [ctx.tenant.id])).rows;
    const recent = (await ctx.db.system.query<any>("SELECT id, type, aggregate_type, aggregate_id, aggregate_version, published_at, occurred_at FROM outbox_events WHERE tenant_id = $1 AND published_at IS NOT NULL ORDER BY occurred_at DESC LIMIT 15", [ctx.tenant.id])).rows;
    const dead = (await ctx.db.system.query<any>("SELECT id, source, error_class, redacted_payload, operator_note, resolved_at, created_at FROM dead_letters WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 30", [ctx.tenant.id])).rows;
    const stats = (await ctx.db.system.query<any>("SELECT count(*) FILTER (WHERE published_at IS NULL AND dead_at IS NULL)::int AS pending, count(*) FILTER (WHERE dead_at IS NOT NULL)::int AS dead, count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published FROM outbox_events WHERE tenant_id = $1", [ctx.tenant.id])).rows[0];
    const people = await membersLite(ctx, [...integ.map((i: any) => i.owner_member_id), ...calls.map((c: any) => c.actor_id)]);
    const consumers = registeredConsumers();
    const ownerOf = (type: string) => consumers.filter((c) => c.types.includes(type) || c.types.includes("*")).map((c) => c.name);
    const backlogByProvider = new Map<string, number>();
    for (const w of inbox) if (["received", "failed"].includes(w.status)) backlogByProvider.set(w.provider, (backlogByProvider.get(w.provider) ?? 0) + 1);
    return sendOk(
      reply,
      {
        integrations: integ.map((i: any) => {
          const kinds = CONNECTOR_OF_KIND[i.kind] ?? [i.kind];
          const last = calls.filter((c: any) => kinds.includes(c.connector))[0] ?? null;
          const providers = PROVIDERS_OF_KIND[i.kind] ?? [];
          return {
            id: i.id,
            kind: i.kind,
            kind_label: KIND_LABEL[i.kind] ?? i.kind,
            name: i.name,
            status: i.status,
            status_label: CONNECTOR_STATUS[i.status]?.label ?? i.status,
            status_tone: CONNECTOR_STATUS[i.status]?.tone ?? "neutral",
            mapping_status: i.mapping_status,
            mapping_label: MAPPING_LABEL[i.mapping_status] ?? i.mapping_status,
            provider_name: i.provider_name,
            // Chỉ là TÊN tham chiếu trong kho bí mật; không bao giờ trả giá trị
            secret_ref: i.secret_ref ?? null,
            secret_note: i.secret_ref ? "Tên tham chiếu trong kho bí mật (giá trị không hiển thị)" : "Chưa cấu hình tham chiếu bí mật",
            sandbox_enabled: i.sandbox_enabled,
            mode_label: i.status === "connected" ? "Đã kết nối" : i.sandbox_enabled ? "Chưa kết nối thật · đang dùng mô phỏng" : "Chưa kết nối",
            capabilities: i.capabilities,
            simulate: i.simulate,
            last_sync_at: iso(i.last_sync_at),
            last_error: i.last_error,
            owner: lite(people, i.owner_member_id),
            note: i.note,
            updated_at: iso(i.updated_at),
            version: i.version,
            last_call: last ? { operation: last.operation, outcome: last.outcome, at: iso(last.created_at) } : null,
            webhook_backlog: providers.reduce((s, p) => s + (backlogByProvider.get(p) ?? 0), 0)
          };
        }),
        connector_calls: calls.map((c: any) => ({ ...c, created_at: iso(c.created_at), actor: lite(people, c.actor_id) })),
        webhook_inbox: inbox.map((w: any) => ({ id: w.id, provider: w.provider, event_id: w.event_id?.startsWith("rejected:") ? "(đã che: chữ ký sai)" : w.event_id, event_type: w.event_type, merchant_account: maskMerchant(w.merchant_account), signature_ok: w.signature_ok, status: w.status, outcome: w.outcome, error: w.error, attempts: w.attempts, received_at: iso(w.received_at), processed_at: iso(w.processed_at) })),
        outbox_pending: outbox.map((e: any) => ({ id: e.id, type: e.type, aggregate: `${e.aggregate_type}:${e.aggregate_id}`, aggregate_version: e.aggregate_version, attempts: e.attempts, last_error: e.last_error, next_attempt_at: iso(e.next_attempt_at), dead_at: iso(e.dead_at), occurred_at: iso(e.occurred_at), owners: ownerOf(e.type), state: e.dead_at ? "dead" : e.attempts > 0 ? "retrying" : "pending" })),
        outbox_recent: recent.map((e: any) => ({ id: e.id, type: e.type, aggregate: `${e.aggregate_type}:${e.aggregate_id}`, aggregate_version: e.aggregate_version, published_at: iso(e.published_at), occurred_at: iso(e.occurred_at), owners: ownerOf(e.type) })),
        dead_letters: dead.map((d: any) => ({ ...d, created_at: iso(d.created_at), resolved_at: iso(d.resolved_at) })),
        outbox_stats: stats,
        consumers,
        can: { check: ctx.has("admin.integrations"), replay: ctx.has("admin.integrations"), simulate: ctx.has("admin.integrations") && ctx.config.appMode === "demo", audit: ctx.has("audit.read") },
        notes: ["Token chỉ lưu tên tham chiếu trong kho bí mật, không hiển thị giá trị.", "Webhook xác thực chữ ký + thời điểm trước khi lưu inbox; sự kiện trùng trả trạng thái cũ.", "Outbox thử lại có backoff, quá hạn chuyển dead-letter; phát lại kiểm tra quyền và idempotency, consumer chống lặp theo inbox."]
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" })
    );
  });

  /** Kiểm tra kết nối mô phỏng: KHÔNG đổi trạng thái "Chưa kết nối"; ghi lần kiểm tra cuối/lỗi cuối + connector_calls + audit. */
  app.post("/api/v1/admin/integrations/:kind/check", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/integrations/:kind/check", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { kind } = req.params as { kind: string };
      z.strictObject({}).parse(req.body ?? {});
      const i = (await ctx.q<any>("SELECT * FROM integrations WHERE kind = $1", [kind]))[0];
      if (!i) throw new DomainError("NOT_FOUND");
      const now = ctx.nowIso();
      const raw: string = i.simulate?.health_check ?? "ok";
      const mode = raw.replace(/_always$/, "");
      const outcome = !i.sandbox_enabled && i.status !== "connected" ? "error" : mode.startsWith("timeout") ? "timeout" : mode === "error" ? "error" : "ok";
      const error = outcome === "ok" ? null : !i.sandbox_enabled ? "Chưa cấu hình kết nối và môi trường mô phỏng đang tắt" : outcome === "timeout" ? "Hết thời gian chờ phản hồi (mô phỏng)" : "Nhà cung cấp trả lỗi (mô phỏng)";
      const message = outcome === "ok" ? (i.status === "connected" ? "Kết nối phản hồi bình thường" : "Chưa kết nối thật; môi trường mô phỏng phản hồi bình thường") : error!;
      await ctx.tx(async (q) => {
        if (!raw.endsWith("_always") && i.simulate?.health_check) {
          const next = { ...(i.simulate ?? {}) };
          delete next.health_check;
          await q.query("UPDATE integrations SET simulate = $2 WHERE id = $1", [i.id, JSON.stringify(next)]);
        }
        await q.query("INSERT INTO connector_calls (id, tenant_id, connector, operation, request_key, object_type, object_id, outcome, external_id, error, actor_id, created_at) VALUES ($1,$2,$3,'health_check',$4,'integration',$5,$6,NULL,$7,$8,$9)", [newId("ccl"), ctx.tenant.id, kind, `check:${kind}:${now}`, i.id, outcome, error, ctx.member.id, now]);
        await q.query(`UPDATE integrations SET ${outcome === "ok" ? "last_sync_at = $2, last_error = NULL" : "last_error = $3"}, updated_at = $2, version = version + 1 WHERE id = $1`, outcome === "ok" ? [i.id, now] : [i.id, now, error]);
        await ctx.audit(q, { action: "integration.checked", object_type: "integration", object_id: i.id, summary: `Kiểm tra kết nối ${i.name}: ${message}` });
      });
      ctx.emit({ to: "tenant", type: "integration.updated", data: { kind } });
      return { status: 200, body: { data: { kind, outcome, message, status: i.status, status_label: CONNECTOR_STATUS[i.status]?.label ?? i.status, checked_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phát lại sự kiện outbox (dead-letter hoặc đã phát). Consumer chống lặp theo inbox_receipts nên không lặp tác dụng. */
  app.post("/api/v1/admin/outbox/:id/replay", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/outbox/:id/replay", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const e = (await ctx.db.system.query<any>("SELECT id, tenant_id, type, aggregate_type, aggregate_id, published_at, dead_at FROM outbox_events WHERE id = $1", [id])).rows[0];
      if (!e || e.tenant_id !== ctx.tenant.id) throw new DomainError("NOT_FOUND");
      let ok: boolean;
      if (e.dead_at) ok = await replayOutboxEvent({ db: ctx.db, clock: ctx.clock, workerId: "admin-replay", appMode: ctx.config.appMode }, id);
      else ok = (await ctx.db.system.query("UPDATE outbox_events SET published_at = NULL, attempts = 0, next_attempt_at = NULL, last_error = NULL WHERE id = $1 AND tenant_id = $2 RETURNING id", [id, ctx.tenant.id])).rows.length > 0;
      if (!ok) throw new DomainError("CONFLICT", "Sự kiện không ở trạng thái phát lại được");
      await ctx.db.system.query("UPDATE dead_letters SET operator_note = $3, resolved_at = $4 WHERE tenant_id = $1 AND resolved_at IS NULL AND redacted_payload->>'event_id' = $2", [ctx.tenant.id, id, `Phát lại bởi ${ctx.member.display_name}: ${body.reason}`, ctx.nowIso()]);
      await ctx.tx((q) => ctx.audit(q, { action: "outbox.replayed", object_type: "outbox_event", object_id: id, summary: `Phát lại sự kiện ${e.type} (${e.aggregate_type}:${e.aggregate_id}); consumer chống lặp theo inbox`, reason: body.reason }));
      return { status: 200, body: { data: { id, state: "queued_for_replay", note: "Bộ phát sẽ gửi lại; consumer đã xử lý sự kiện này sẽ bỏ qua (không lặp tác dụng)." }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhật ký audit (append-only), lọc theo đối tượng/người/hành động/kết quả. */
  app.get("/api/v1/admin/audit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const qy = z.object({ object_type: z.string().max(60).optional(), object_id: z.string().max(80).optional(), actor_id: z.string().max(80).optional(), action: z.string().max(80).optional(), outcome: z.enum(["allowed", "denied"]).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const p: unknown[] = [];
    const w: string[] = ["TRUE"];
    const add = (sql: string, v: unknown) => {
      p.push(v);
      w.push(sql.replace("?", `$${p.length}`));
    };
    if (qy.object_type) add("object_type = ?", qy.object_type);
    if (qy.object_id) add("object_id = ?", qy.object_id);
    if (qy.actor_id) add("actor_id = ?", qy.actor_id);
    if (qy.action) add("action LIKE ?", `${qy.action}%`);
    if (qy.outcome) add("outcome = ?", qy.outcome);
    if (qy.from) add("(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= ?::date", qy.from);
    if (qy.to) add("(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= ?::date", qy.to);
    const rows = await ctx.q<any>(`SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, before_redacted, after_redacted, outcome, trace_id, occurred_at FROM audit_events WHERE ${w.join(" AND ")} ORDER BY occurred_at DESC, id DESC LIMIT 1000`, p);
    const pg = pageOf(rows.map((r: any) => ({ ...r, occurred_at: iso(r.occurred_at) })), qy.cursor, qy.limit ?? 50, `audit:${JSON.stringify({ ...qy, cursor: undefined, limit: undefined })}`);
    return sendOk(reply, pg.items, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }), { page: pg.page });
  });

  void deps;
  void businessDate;
}
