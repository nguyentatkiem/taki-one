/**
 * S20 Quản trị và nhật ký: thành viên (mời, gán quyền, thu hồi), ma trận vai trò × quyền (chỉ đọc),
 * nhật ký append-only (tìm theo request ID, correlation ID, người thực hiện, hành động; truy nguyên chuỗi
 * KPI → đề xuất → duyệt → lệnh → kết quả; xuất CSV theo quyền audit.export) và cấu hình bảo mật.
 *
 * Quy tắc:
 * - Membership được đọc lại mỗi request (context.ts) nên đổi vai trò hay thu hồi có hiệu lực ngay (T04).
 * - Không tự sửa membership của chính mình.
 * - Vai trò có tập quyền nằm trong quyền người cấp: cấp bình thường. Vai trò vượt quyền người cấp: chỉ khi người cấp
 *   có member.grant_any (quản trị doanh nghiệp), bắt buộc ghi lý do và ghi thêm một dòng nhật ký riêng
 *   "membership.grant_beyond_self" nêu rõ quyền vượt, nhất là quyền ngân sách (Sếp chốt 23/11/2026).
 * - Vai trò và phạm vi tài khoản độc lập: sửa cái này không đụng cái kia.
 * - Không có endpoint sửa hay xoá nhật ký; DB trigger chặn UPDATE/DELETE trên audit_events.
 * - Quyền vượt ngân sách không phát sinh từ quyền quản trị giao diện: tắt bốn mắt cần policy.approve.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, PERMISSIONS, ROLES, permissionsForRoles, type Permission, type RoleKey } from "@taki/contracts";
import { newId } from "@taki/domain";
import { hashPayload, redact, sha256 } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { decodeCursor, encodeCursor, iso, pageOf, pickSort, sendOk, sortRows, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";

// ---------------------------------------------------------------------------
// Nhãn tiếng Việt (trả qua API để giao diện không phải chép lại)
// ---------------------------------------------------------------------------

export const ROLE_KEYS = Object.keys(ROLES) as RoleKey[];

export const ROLE_LABEL_VI: Record<RoleKey, string> = {
  ceo: "CEO",
  marketing_lead: "Trưởng marketing",
  media_buyer: "Media buyer",
  content_creator: "Sáng tạo nội dung",
  content_reviewer: "Kiểm duyệt nội dung",
  data_operator: "Vận hành dữ liệu",
  sales_manager: "Quản lý bán hàng",
  finance: "Tài chính",
  auditor: "Kiểm toán",
  tenant_admin: "Quản trị",
  viewer: "Người xem"
};

const ROLE_DESC_VI: Record<RoleKey, string> = {
  ceo: "Xem kết quả kinh doanh, duyệt mục tiêu và chính sách tự động.",
  marketing_lead: "Điều phối chiến lược, kênh, ngân sách và đội vận hành.",
  media_buyer: "Theo dõi chiến dịch, tạo đề xuất thay đổi để người khác duyệt.",
  content_creator: "Soạn nội dung và tải tài sản quảng cáo.",
  content_reviewer: "Xác minh tuyên bố và duyệt phiên bản nội dung.",
  data_operator: "Quản lý nguồn dữ liệu, ánh xạ và sự cố dữ liệu.",
  sales_manager: "Xem doanh thu, lead và năng lực đội bán hàng.",
  finance: "Xác nhận chi phí, doanh thu và trần chi tiêu.",
  auditor: "Chỉ xem lịch sử và xuất nhật ký, không sửa được dữ liệu.",
  tenant_admin: "Quản lý thành viên, kết nối và cấu hình bảo mật.",
  viewer: "Chỉ xem tổng quan, chiến dịch và cảnh báo."
};

export const PERMISSION_LABEL_VI: Record<Permission, string> = {
  "overview.read": "Xem tổng quan",
  "org.read": "Xem doanh nghiệp",
  "org.manage": "Sửa thông tin doanh nghiệp",
  "brand.manage": "Quản lý thương hiệu",
  "knowledge.read": "Xem tri thức",
  "knowledge.manage": "Nạp và sửa tri thức",
  "knowledge.verify": "Xác minh tri thức",
  "product.read": "Xem sản phẩm",
  "product.manage": "Sửa sản phẩm và giá",
  "goal.read": "Xem KPI và mục tiêu",
  "goal.manage": "Lập KPI và mục tiêu",
  "goal.approve": "Duyệt KPI và mục tiêu",
  "account.read": "Xem tài khoản quảng cáo",
  "account.connect": "Kết nối tài khoản quảng cáo",
  "account.manage": "Quản lý tài khoản quảng cáo",
  "data.read": "Xem nguồn dữ liệu",
  "data.manage": "Quản lý nguồn và ánh xạ dữ liệu",
  "campaign.read": "Xem chiến dịch",
  "campaign.plan": "Lập kế hoạch thay đổi chiến dịch",
  "revenue.read": "Xem phễu và doanh thu",
  "alert.read": "Xem cảnh báo",
  "alert.manage": "Xử lý cảnh báo",
  "recommendation.read": "Xem đề xuất",
  "recommendation.create": "Tạo đề xuất",
  "recommendation.approve": "Duyệt đề xuất thay đổi ngân sách",
  "automation.read": "Xem tự động hoá",
  "automation.manage": "Soạn quy tắc tự động",
  "policy.approve": "Duyệt chính sách tự động",
  "allocation.read": "Xem điều phối ngân sách",
  "allocation.manage": "Điều phối ngân sách",
  "creative.read": "Xem nội dung quảng cáo",
  "creative.edit": "Soạn nội dung quảng cáo",
  "creative.approve": "Duyệt nội dung quảng cáo",
  "campaign_draft.manage": "Soạn chiến dịch nháp",
  "campaign_draft.publish": "Gửi xuất bản chiến dịch",
  "experiment.read": "Xem thử nghiệm",
  "experiment.manage": "Quản lý thử nghiệm",
  "lesson.review": "Duyệt bài học",
  "assistant.use": "Dùng trợ lý AI",
  "report.create": "Tạo báo cáo",
  "report.export": "Xuất báo cáo",
  "pii.export": "Xuất dữ liệu cá nhân",
  "member.read": "Xem thành viên",
  "member.manage": "Mời, gán và thu hồi quyền",
  "member.grant_any": "Cấp mọi vai trò cho người khác",
  "audit.read": "Xem nhật ký",
  "audit.export": "Xuất nhật ký",
  "operations.read": "Xem thực thi",
  "emergency.freeze": "Dừng khẩn cấp tự động hoá",
  "emergency.pause_ads": "Tạm dừng quảng cáo khẩn cấp",
  "emergency.resume": "Mở lại sau dừng khẩn cấp"
};

/** Nhóm chức năng cho ma trận quyền. Mỗi quyền thuộc đúng một nhóm. */
const PERMISSION_GROUPS: { key: string; label: string; permissions: Permission[] }[] = [
  { key: "system", label: "Quản trị hệ thống", permissions: ["org.read", "org.manage", "brand.manage", "operations.read"] },
  { key: "members", label: "Quản lý thành viên & phân quyền", permissions: ["member.read", "member.manage", "member.grant_any"] },
  { key: "data", label: "Dữ liệu & báo cáo", permissions: ["overview.read", "account.read", "account.connect", "account.manage", "data.read", "data.manage", "revenue.read", "alert.read", "alert.manage", "report.create", "report.export", "pii.export"] },
  {
    key: "campaign",
    label: "Chiến dịch & ngân sách",
    permissions: ["campaign.read", "campaign.plan", "goal.read", "goal.manage", "goal.approve", "recommendation.read", "recommendation.create", "recommendation.approve", "automation.read", "automation.manage", "policy.approve", "allocation.read", "allocation.manage", "campaign_draft.manage", "campaign_draft.publish", "experiment.read", "experiment.manage", "emergency.freeze", "emergency.pause_ads", "emergency.resume"]
  },
  { key: "content", label: "Tri thức & nội dung", permissions: ["knowledge.read", "knowledge.manage", "knowledge.verify", "product.read", "product.manage", "creative.read", "creative.edit", "creative.approve", "lesson.review", "assistant.use"] },
  { key: "audit", label: "Nhật ký & tuân thủ", permissions: ["audit.read", "audit.export"] }
];

/** Quyền tác động trực tiếp tới tiền hoặc trần chi tiêu. Không vai trò quản trị giao diện nào có các quyền này. */
const BUDGET_PERMISSIONS: Permission[] = ["recommendation.approve", "allocation.manage", "policy.approve", "goal.approve", "campaign_draft.publish", "emergency.resume"];

const ACTION_LABEL_VI: Record<string, string> = {
  "session.created": "Đăng nhập hệ thống",
  "session.revoked": "Thu hồi phiên đăng nhập",
  "membership.invited": "Mời người dùng",
  "membership.updated": "Gán quyền",
  "membership.revoked": "Thu hồi quyền",
  "membership.grant_beyond_self": "Cấp vai trò vượt quyền người cấp",
  "membership.reactivated": "Kích hoạt lại thành viên",
  "settings.retention_updated": "Cấu hình lưu trữ",
  "settings.four_eyes_changed": "Đổi chính sách bốn mắt",
  "audit.exported": "Xuất nhật ký",
  "onboarding.company_saved": "Lưu thông tin doanh nghiệp",
  "onboarding.step_skipped": "Bỏ qua bước thiết lập",
  "onboarding.completed": "Hoàn tất thiết lập",
  "goal_plan.activated": "Kích hoạt kế hoạch KPI",
  "policy.approved": "Duyệt chính sách tự động",
  "recommendation.created": "Tạo đề xuất",
  "recommendation.edited": "Sửa đề xuất",
  "approval.granted": "Duyệt đề xuất",
  "approval.rejected": "Từ chối đề xuất",
  "approval.request_changes": "Yêu cầu sửa đề xuất",
  "action.queued": "Xếp hàng lệnh",
  "action.submitted": "Gửi lệnh tới nền tảng",
  "action.verified": "Xác minh kết quả trên nền tảng",
  "action.unknown": "Chưa rõ kết quả, đang đối soát",
  "action.partial": "Thực thi một phần",
  "action.failed": "Lệnh thất bại",
  "lesson.candidate": "Ghi nhận bài học",
  "alert.assigned": "Nhận xử lý cảnh báo",
  "creative.approved": "Duyệt nội dung",
  "allocation.saga_partial": "Điều phối ngân sách một phần"
};

const STATUS_LABEL_VI: Record<string, string> = { active: "Đang hoạt động", invited: "Đã mời", revoked: "Đã thu hồi" };

export function roleLabel(r: string): string {
  return (ROLE_LABEL_VI as Record<string, string>)[r] ?? (ROLES as Record<string, { label: string }>)[r]?.label ?? r;
}

export function actionLabel(a: string): string {
  return ACTION_LABEL_VI[a] ?? a;
}

// ---------------------------------------------------------------------------
// Tiện ích quyền, phạm vi, che dữ liệu
// ---------------------------------------------------------------------------

export function requireAny(ctx: Ctx, ...ps: Permission[]) {
  if (!ps.some((p) => ctx.has(p))) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền xem nội dung này", { details: { missing_permission: ps.join(" | ") } });
}

/** Quyền của vai trò mà người cấp không có. Rỗng nghĩa là vai trò nằm trong quyền người cấp. */
function missingFor(has: (p: Permission) => boolean, role: string): Permission[] {
  const def = (ROLES as Record<string, { permissions: readonly Permission[] }>)[role];
  if (!def) return [];
  return def.permissions.filter((p) => !has(p));
}

function missingForGrant(ctx: Ctx, role: string): Permission[] {
  return missingFor((p) => ctx.has(p), role);
}

export interface BeyondGrant { role: string; missing: Permission[]; budget: Permission[] }

/**
 * Kiểm cấp vai trò. Vai trò vượt quyền người cấp:
 * - không có member.grant_any: 403 (không tự nâng quyền);
 * - có member.grant_any: bắt buộc lý do từ 5 ký tự, trả danh sách vượt quyền để ghi nhật ký riêng.
 */
export function checkGrant(has: (p: Permission) => boolean, roles: string[], reason?: string | null): BeyondGrant[] {
  const beyond = roles
    .map((r) => {
      const missing = missingFor(has, r);
      return { role: r, missing, budget: missing.filter((p) => BUDGET_PERMISSIONS.includes(p)) };
    })
    .filter((x) => x.missing.length);
  if (!beyond.length) return [];
  const details = { roles: beyond.map((p) => ({ role: p.role, missing_permissions: p.missing, budget_permissions: p.budget })) };
  if (!has("member.grant_any")) {
    throw new DomainError("TENANT_FORBIDDEN", `Không thể cấp vai trò có quyền vượt quyền của bạn: ${beyond.map((p) => `${roleLabel(p.role)} (thiếu ${p.missing.map((m) => PERMISSION_LABEL_VI[m]).join(", ")})`).join("; ")}`, { details });
  }
  if (!reason || reason.trim().length < 5) {
    throw new DomainError("VALIDATION_FAILED", `Cấp vai trò vượt quyền của bạn (${beyond.map((p) => roleLabel(p.role)).join(", ")}) cần ghi lý do để lưu vào nhật ký`, { fieldErrors: { reason: "Nhập lý do ít nhất 5 ký tự" }, details });
  }
  return beyond;
}

function beyondSummary(email: string, beyond: BeyondGrant[], reason: string): string {
  const budget = [...new Set(beyond.flatMap((b) => b.budget))];
  const extra = new Set(beyond.flatMap((b) => b.missing)).size;
  return `Cấp ${beyond.map((b) => roleLabel(b.role)).join(", ")} cho ${email}, vượt quyền người cấp ${extra} quyền${budget.length ? `, gồm quyền ngân sách: ${budget.map((p) => PERMISSION_LABEL_VI[p]).join(", ")}` : ""} · dùng quyền "${PERMISSION_LABEL_VI["member.grant_any"]}" · lý do: ${reason.trim()}`;
}

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** Che email và số điện thoại khi người xuất không có quyền pii.export (T59); luôn che secret (T07). */
export function maskPii(text: string): string {
  return text
    .replace(/([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "$1***@$2")
    .replace(/(?<!\d)(\+?84|0)\d{8,10}(?!\d)/g, "$1*********");
}

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  // Chống CSV injection khi mở bằng bảng tính
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

type ScopeIn = { brand_ids?: string[] | null; account_ids?: string[] | null } | undefined;

async function normalizeScope(ctx: Ctx, scope: ScopeIn): Promise<{ brand_ids: string[] | null; account_ids: string[] | null }> {
  const brandIds = scope?.brand_ids && scope.brand_ids.length ? [...new Set(scope.brand_ids)] : null;
  const accountIds = scope?.account_ids && scope.account_ids.length ? [...new Set(scope.account_ids)] : null;
  if (brandIds) {
    const found = await ctx.q<{ id: string }>("SELECT id FROM brands WHERE id = ANY($1)", [brandIds]);
    if (found.length !== brandIds.length) throw new DomainError("VALIDATION_FAILED", "Thương hiệu trong phạm vi không thuộc doanh nghiệp này", { fieldErrors: { "scope.brand_ids": "Có thương hiệu không tồn tại" } });
  }
  if (accountIds) {
    const found = await ctx.q<{ id: string }>("SELECT id FROM ad_accounts WHERE id = ANY($1)", [accountIds]);
    if (found.length !== accountIds.length) throw new DomainError("VALIDATION_FAILED", "Tài khoản trong phạm vi không thuộc doanh nghiệp này", { fieldErrors: { "scope.account_ids": "Có tài khoản không tồn tại" } });
  }
  // Người cấp có phạm vi giới hạn thì chỉ cấp được trong phạm vi của mình
  const mine = ctx.membership.scope;
  if (mine.brand_ids || mine.account_ids) {
    if (!brandIds && !accountIds) throw new DomainError("TENANT_FORBIDDEN", "Bạn chỉ có phạm vi giới hạn nên không cấp được phạm vi toàn doanh nghiệp");
    const myBrands = await ctx.scopedBrandIds();
    if (brandIds && myBrands && !brandIds.every((b) => myBrands.includes(b))) throw new DomainError("TENANT_FORBIDDEN", "Không cấp được thương hiệu ngoài phạm vi của bạn");
    const myAccounts = (await ctx.scopedAccountIds()) ?? [];
    const effective = await ctx.q<{ id: string }>(
      `WITH RECURSIVE t AS (SELECT id FROM brands WHERE $1::text[] IS NULL OR id = ANY($1) UNION SELECT b.id FROM brands b JOIN t ON b.parent_brand_id = t.id)
       SELECT id FROM ad_accounts WHERE ($1::text[] IS NULL OR brand_id IN (SELECT id FROM t)) AND ($2::text[] IS NULL OR id = ANY($2))`,
      [brandIds, accountIds]
    );
    if (!effective.every((a) => myAccounts.includes(a.id))) throw new DomainError("TENANT_FORBIDDEN", "Không cấp được tài khoản ngoài phạm vi của bạn");
  }
  return { brand_ids: brandIds, account_ids: accountIds };
}

function stateHash(m: { roles: string[]; scope_json: unknown; status: string }) {
  return hashPayload({ roles: [...m.roles].sort(), scope: m.scope_json ?? null, status: m.status });
}

// ---------------------------------------------------------------------------
// Nhật ký: bộ lọc dùng chung cho danh sách và xuất CSV
// ---------------------------------------------------------------------------

const zAuditQuery = z.object({
  q: z.string().trim().max(200).optional(),
  request_id: z.string().trim().max(128).optional(),
  correlation_id: z.string().trim().max(128).optional(),
  actor: z.string().trim().max(128).optional(),
  action: z.string().trim().max(128).optional(),
  role: z.string().trim().max(64).optional(),
  object_id: z.string().trim().max(128).optional(),
  days: z.coerce.number().int().min(1).max(3650).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});
type AuditQuery = z.infer<typeof zAuditQuery>;

function auditWhere(ctx: Ctx, f: AuditQuery): { where: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.q) {
    const x = p(`%${escapeLike(f.q)}%`);
    where.push(`(summary ILIKE ${x} OR action ILIKE ${x} OR object_id ILIKE ${x} OR coalesce(actor_name,'') ILIKE ${x} OR coalesce(request_id,'') ILIKE ${x} OR correlation_id ILIKE ${x})`);
  }
  if (f.request_id) where.push(`request_id = ${p(f.request_id)}`);
  if (f.correlation_id) where.push(`correlation_id = ${p(f.correlation_id)}`);
  if (f.actor) where.push(`actor = ${p(f.actor)}`);
  if (f.object_id) where.push(`object_id = ${p(f.object_id)}`);
  if (f.action) {
    if (f.action.endsWith(".")) where.push(`action LIKE ${p(`${escapeLike(f.action)}%`)}`);
    else where.push(`action = ${p(f.action)}`);
  }
  if (f.role) where.push(`actor IN (SELECT user_id FROM memberships WHERE ${p(f.role)}::text = ANY(roles))`);
  if (f.days) where.push(`occurred_at >= ${p(new Date(ctx.now().getTime() - f.days * 86_400_000).toISOString())}`);
  return { where: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

function auditItem(e: any) {
  const isSystem = !String(e.actor).startsWith("usr_");
  return {
    id: e.id,
    occurred_at: iso(e.occurred_at),
    actor: e.actor,
    actor_name: e.actor_name ?? e.actor,
    actor_kind: isSystem ? "system" : "human",
    action: e.action,
    action_label: actionLabel(e.action),
    category: String(e.action).split(".")[0],
    object_type: e.object_type,
    object_id: e.object_id,
    summary: redact(String(e.summary)),
    correlation_id: e.correlation_id,
    request_id: e.request_id,
    before_hash: e.before_hash,
    after_hash: e.after_hash
  };
}

// ---------------------------------------------------------------------------
// Truy nguyên chuỗi KPI → đề xuất → duyệt → lệnh → kết quả (T68)
// ---------------------------------------------------------------------------

async function buildTrace(ctx: Ctx, correlationId: string) {
  const events = await ctx.q<any>("SELECT * FROM audit_events WHERE correlation_id = $1 ORDER BY occurred_at, id", [correlationId]);
  let plans = await ctx.q<any>("SELECT * FROM action_plans WHERE correlation_id = $1 ORDER BY created_at", [correlationId]);
  const recId: string | null = events.find((e) => e.object_type === "recommendation")?.object_id ?? plans.find((p) => p.proposal_id)?.proposal_id ?? null;
  const rec = recId ? (await ctx.q<any>("SELECT id, title, kind, created_by, created_at, state, payload_hash, evidence_snapshot_id, policy_version, reason FROM recommendations WHERE id = $1", [recId]))[0] ?? null : null;
  if (rec && !plans.length) plans = await ctx.q<any>("SELECT * FROM action_plans WHERE proposal_id = $1 ORDER BY created_at", [rec.id]);
  const planIds = plans.map((p) => p.id);
  const approvals = rec ? await ctx.q<any>("SELECT a.id, a.decision, a.reason, a.payload_hash, a.revoked, a.created_at, a.actor_id, u.name AS actor_name FROM approvals a LEFT JOIN users u ON u.id = a.actor_id WHERE a.proposal_id = $1 ORDER BY a.created_at", [rec.id]) : [];
  const ops = planIds.length ? await ctx.q<any>("SELECT id, plan_id, seq, target_id, provider, op_kind, state, provider_receipt, error_code, error_message, submitted_at, verified_at FROM action_operations WHERE plan_id = ANY($1) ORDER BY plan_id, seq", [planIds]) : [];
  const learning = planIds.length ? await ctx.q<any>("SELECT id, action_plan_id, outcome, scope, evaluation_at FROM learning_records WHERE action_plan_id = ANY($1) ORDER BY evaluation_at", [planIds]) : [];

  // KPI: kế hoạch trong cùng chuỗi, hoặc kế hoạch có hiệu lực tại thời điểm tạo đề xuất
  let goal: any = null;
  let goalLink = "";
  const goalEvent = events.find((e) => e.object_type === "goal_plan");
  if (goalEvent) {
    goal = (await ctx.q<any>("SELECT id, name, state, plan_version, period_start, period_end, effective_from FROM goal_plans WHERE id = $1", [goalEvent.object_id]))[0] ?? null;
    goalLink = "Cùng correlation ID";
  } else if (rec) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.tenant.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(rec.created_at));
    goal = (await ctx.q<any>("SELECT id, name, state, plan_version, period_start, period_end, effective_from FROM goal_plans WHERE state IN ('active','approved','closed','superseded') AND period_start <= $1::date AND period_end >= $1::date ORDER BY (state = 'active') DESC, plan_version DESC LIMIT 1", [day]))[0] ?? null;
    goalLink = "Kế hoạch KPI có hiệu lực tại thời điểm tạo đề xuất";
  }
  const goalMetrics = goal ? await ctx.q<any>("SELECT metric_key, target::text AS target, unit, basis FROM goal_metrics WHERE plan_id = $1 ORDER BY priority LIMIT 6", [goal.id]) : [];
  const goalEvents = goal ? await ctx.q<any>("SELECT * FROM audit_events WHERE object_type = 'goal_plan' AND object_id = $1 ORDER BY occurred_at, id", [goal.id]) : [];

  const byAction = (pred: (a: string) => boolean) => events.filter((e) => pred(e.action)).map(auditItem);
  const verifiedOps = ops.filter((o) => ["VERIFIED", "FAILED", "PARTIAL", "MANUAL_REVIEW"].includes(o.state));
  const stages = [
    {
      key: "goal",
      label: "KPI và mục tiêu",
      found: Boolean(goal),
      link_reason: goal ? goalLink : null,
      href: goal ? "/goals" : null,
      items: goal ? [{ id: goal.id, title: goal.name, detail: `Trạng thái ${goal.state} · phiên bản ${goal.plan_version} · kỳ ${ymd(goal.period_start)} đến ${ymd(goal.period_end)}`, at: iso(goal.effective_from) }] : [],
      metrics: goalMetrics,
      events: goalEvents.map(auditItem)
    },
    {
      key: "proposal",
      label: "Đề xuất",
      found: Boolean(rec),
      href: rec ? `/recommendations/${rec.id}` : null,
      items: rec ? [{ id: rec.id, title: rec.title, detail: `Người tạo ${rec.created_by} · chính sách v${rec.policy_version} · bằng chứng ${rec.evidence_snapshot_id} · payload ${String(rec.payload_hash).slice(0, 12)}`, at: iso(rec.created_at) }] : [],
      events: byAction((a) => a.startsWith("recommendation."))
    },
    {
      key: "approval",
      label: "Phê duyệt",
      found: approvals.length > 0,
      href: rec ? `/recommendations/${rec.id}` : null,
      items: approvals.map((a) => ({ id: a.id, title: `${a.decision === "approve" ? "Duyệt" : a.decision === "reject" ? "Từ chối" : "Yêu cầu sửa"} bởi ${a.actor_name ?? a.actor_id}`, detail: `${a.reason ?? ""}${a.revoked ? " · đã mất hiệu lực" : ""}${rec ? ` · payload ${a.payload_hash === rec.payload_hash ? "khớp" : "không khớp"} nội dung đề xuất` : ""}`.replace(/^ · /, ""), at: iso(a.created_at) })),
      events: byAction((a) => a.startsWith("approval."))
    },
    {
      key: "action",
      label: "Lệnh thực thi",
      found: plans.length > 0,
      href: plans.length ? "/operations" : null,
      items: plans.map((p) => ({ id: p.id, title: p.title, detail: `Trạng thái ${p.state} · ${ops.filter((o) => o.plan_id === p.id).length} thao tác · khoá chống lặp ${p.idempotency_key}`, at: iso(p.created_at) })),
      events: byAction((a) => a === "action.queued" || a === "action.submitted" || a.startsWith("allocation."))
    },
    {
      key: "result",
      label: "Kết quả",
      found: verifiedOps.length > 0 || learning.length > 0,
      href: plans.length ? "/operations" : null,
      items: [
        ...verifiedOps.map((o) => ({ id: o.id, title: `Thao tác ${o.seq}: ${o.state}`, detail: o.state === "VERIFIED" ? `Đã đối soát với nền tảng (biên nhận ${o.provider_receipt ?? "không có"})` : `${o.error_code ?? ""} ${o.error_message ?? ""}`.trim(), at: iso(o.verified_at ?? o.submitted_at) })),
        ...learning.map((l) => ({ id: l.id, title: "Đánh giá sau thực thi", detail: `${l.outcome} · ${l.scope}`, at: iso(l.evaluation_at) }))
      ],
      events: byAction((a) => ["action.verified", "action.unknown", "action.partial", "action.failed"].includes(a) || a.startsWith("lesson."))
    }
  ];
  const all = [...goalEvents, ...events].filter((e, i, arr) => arr.findIndex((x) => x.id === e.id) === i).sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime() || String(a.id).localeCompare(String(b.id)));
  return {
    correlation_id: correlationId,
    complete: stages.every((s) => s.found),
    missing: stages.filter((s) => !s.found).map((s) => s.label),
    stages,
    events: all.map(auditItem)
  };
}

// ---------------------------------------------------------------------------
// Cấu hình bảo mật
// ---------------------------------------------------------------------------

const RETENTION_DEFAULTS = { raw_retention_days: 365, audit_retention_months: 24 };
const RAW_RETENTION_OPTIONS = [90, 180, 365, 730, 1095];
const AUDIT_RETENTION_OPTIONS = [12, 24, 36, 60, 84, 120];
const SESSION_MAX_HOURS = 12; // đặt ở routes/auth.ts khi tạo phiên

async function loadSettings(ctx: Ctx, q?: Queryable) {
  const sql = "SELECT * FROM tenant_settings WHERE tenant_id = $1";
  const row = q ? (await q.query<any>(sql, [ctx.tenant.id])).rows[0] : (await ctx.q<any>(sql, [ctx.tenant.id]))[0];
  return row ?? null;
}

function sessionHandle(id: string) {
  return sha256(`session:${id}`).slice(0, 20);
}

async function securityView(ctx: Ctx) {
  const s = await loadSettings(ctx);
  const tenant = (await ctx.q<any>("SELECT four_eyes, version FROM tenants WHERE id = $1", [ctx.tenant.id]))[0];
  const sessions = await ctx.q<any>(
    "SELECT s.id, s.user_id, s.created_at, s.expires_at, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.tenant_id = $1 AND s.revoked_at IS NULL AND s.expires_at > $2 ORDER BY s.created_at DESC LIMIT 50",
    [ctx.tenant.id, ctx.nowIso()]
  );
  const policy = (await ctx.q<any>("SELECT policy_version, autonomy, approved_at FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0] ?? null;
  const canEdit = ctx.has("member.manage");
  return {
    four_eyes: Boolean(tenant?.four_eyes),
    four_eyes_note: "Khi bật, người tạo đề xuất không được tự duyệt đề xuất của mình (T49). Tắt chính sách này cần quyền duyệt chính sách tự động, không chỉ quyền quản trị giao diện.",
    retention: {
      raw_retention_days: s?.raw_retention_days ?? RETENTION_DEFAULTS.raw_retention_days,
      audit_retention_months: s?.audit_retention_months ?? RETENTION_DEFAULTS.audit_retention_months,
      is_default: !s || (s.raw_retention_days === RETENTION_DEFAULTS.raw_retention_days && s.audit_retention_months === RETENTION_DEFAULTS.audit_retention_months),
      defaults: RETENTION_DEFAULTS,
      options: { raw_retention_days: RAW_RETENTION_OPTIONS, audit_retention_months: AUDIT_RETENTION_OPTIONS },
      min_audit_months: 12,
      purge_job: { available: false, reason: "Bản demo chưa có tác vụ dọn dữ liệu theo thời hạn. Cấu hình được lưu và ghi nhật ký; nhật ký vẫn append-only, không xoá dòng nào." },
      updated_at: s ? iso(s.updated_at) : null
    },
    session: { max_hours: SESSION_MAX_HOURS, editable: false, reason: "Thời hạn phiên đặt ở cấu hình hệ thống, chưa tách theo doanh nghiệp trong bản này." },
    sessions: sessions.map((x) => ({ handle: sessionHandle(x.id), user_id: x.user_id, name: x.name, email: x.email, created_at: iso(x.created_at), expires_at: iso(x.expires_at), is_current: x.id === ctx.session.id })),
    policy: policy ? { policy_version: policy.policy_version, autonomy: policy.autonomy, approved_at: iso(policy.approved_at) } : null,
    version: s?.version ?? 0,
    tenant_version: tenant?.version ?? 1,
    can_edit: canEdit,
    edit_reason: canEdit ? null : "Bạn không có quyền quản lý cấu hình bảo mật",
    can_disable_four_eyes: canEdit && ctx.has("policy.approve"),
    disable_four_eyes_reason: !canEdit ? "Bạn không có quyền quản lý cấu hình bảo mật" : ctx.has("policy.approve") ? null : "Tắt bốn mắt cần quyền duyệt chính sách tự động (policy.approve)"
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const zScope = z.object({ brand_ids: z.array(z.string().min(1).max(80)).max(50).nullable().optional(), account_ids: z.array(z.string().min(1).max(80)).max(100).nullable().optional() });
const zRoles = z.array(z.enum(ROLE_KEYS as [RoleKey, ...RoleKey[]])).min(1, "Chọn ít nhất một vai trò").max(6);

const MEMBER_SORTS = ["name", "email", "status", "last_login_at", "created_at"] as const;

export async function register(app: FastifyInstance, deps: ServerDeps) {
  const { config } = deps;

  // Tóm tắt cho thẻ chỉ số đầu trang
  app.get("/api/v1/settings/summary", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "member.read", "audit.read");
    const now = ctx.now().getTime();
    const d30 = new Date(now - 30 * 86_400_000).toISOString();
    const d60 = new Date(now - 60 * 86_400_000).toISOString();
    let members = null;
    if (ctx.has("member.read")) {
      const rows = await ctx.q<any>("SELECT status, roles, created_at FROM memberships WHERE tenant_id = $1", [ctx.tenant.id]);
      const active = rows.filter((r) => r.status === "active");
      members = {
        total: rows.filter((r) => r.status !== "revoked").length,
        active: active.length,
        invited: rows.filter((r) => r.status === "invited").length,
        revoked: rows.filter((r) => r.status === "revoked").length,
        added_30d: rows.filter((r) => r.status !== "revoked" && new Date(r.created_at).getTime() >= now - 30 * 86_400_000).length,
        roles_in_use: new Set(active.flatMap((r) => r.roles as string[])).size
      };
    }
    let auditCounts = null;
    if (ctx.has("audit.read")) {
      const c = (await ctx.q<any>("SELECT count(*) FILTER (WHERE occurred_at >= $1)::int AS last30, count(*) FILTER (WHERE occurred_at >= $2 AND occurred_at < $1)::int AS prev30 FROM audit_events", [d30, d60]))[0];
      auditCounts = { last_30d: Number(c.last30), prev_30d: Number(c.prev30), change: Number(c.prev30) ? (Number(c.last30) - Number(c.prev30)) / Number(c.prev30) : null };
    }
    return sendOk(reply, { members, roles_defined: ROLE_KEYS.length, permissions_total: PERMISSIONS.length, audit: auditCounts, can: { member_manage: ctx.has("member.manage"), audit_read: ctx.has("audit.read"), audit_export: ctx.has("audit.export"), member_read: ctx.has("member.read"), pii_export: ctx.has("pii.export") } }, await ctx.meta());
  });

  // ---------------- Thành viên ----------------
  app.get("/api/v1/memberships", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("member.read");
    const f = z.object({ q: z.string().trim().max(120).optional(), role: z.string().max(40).optional(), status: z.enum(["active", "invited", "revoked"]).optional(), sort: z.string().max(40).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>(
      `SELECT m.id, m.user_id, m.roles, m.scope_json, m.status, m.invited_by, m.created_at, m.updated_at, m.version, u.name, u.email, iu.name AS invited_by_name
       FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN users iu ON iu.id = m.invited_by
       WHERE m.tenant_id = $1 AND ($2::text IS NULL OR m.status = $2::text) AND ($3::text IS NULL OR $3::text = ANY(m.roles))
         AND ($4::text IS NULL OR u.name ILIKE $4::text OR u.email ILIKE $4::text OR EXISTS (SELECT 1 FROM unnest(m.roles) r WHERE r ILIKE $4::text))`,
      [ctx.tenant.id, f.status ?? null, f.role ?? null, f.q ? `%${escapeLike(f.q)}%` : null]
    );
    const logins = await ctx.q<any>("SELECT user_id, max(created_at) AS last_login_at FROM sessions WHERE tenant_id = $1 GROUP BY user_id", [ctx.tenant.id]);
    const lastLogin = new Map(logins.map((l) => [l.user_id, iso(l.last_login_at)]));
    const brands = await ctx.q<any>("SELECT id, name, parent_brand_id FROM brands ORDER BY name");
    const accounts = await ctx.q<any>("SELECT id, name, provider, brand_id FROM ad_accounts ORDER BY provider, name");
    const brandName = new Map(brands.map((b) => [b.id, b.name]));
    const accName = new Map(accounts.map((a) => [a.id, a.name]));
    const canManage = ctx.has("member.manage");
    const grantAny = canManage && ctx.has("member.grant_any");
    const items = rows.map((m) => {
      const scope = (m.scope_json ?? { brand_ids: null, account_ids: null }) as { brand_ids: string[] | null; account_ids: string[] | null };
      const isSelf = m.user_id === ctx.user.id;
      const scopeLabel = !scope.brand_ids && !scope.account_ids ? "Toàn doanh nghiệp" : [scope.brand_ids?.length ? `Thương hiệu: ${scope.brand_ids.map((b) => brandName.get(b) ?? b).join(", ")}` : null, scope.account_ids?.length ? `Tài khoản: ${scope.account_ids.map((a) => accName.get(a) ?? a).join(", ")}` : null].filter(Boolean).join(" · ");
      return {
        id: m.id,
        user_id: m.user_id,
        name: m.name,
        email: m.email,
        roles: (m.roles as string[]).map((r) => ({ key: r, label: roleLabel(r) })),
        scope: { brand_ids: scope.brand_ids ?? null, account_ids: scope.account_ids ?? null, label: scopeLabel },
        status: m.status,
        status_label: STATUS_LABEL_VI[m.status] ?? m.status,
        last_login_at: lastLogin.get(m.user_id) ?? null,
        invited_by_name: m.invited_by_name ?? null,
        created_at: iso(m.created_at),
        updated_at: iso(m.updated_at),
        version: m.version,
        is_self: isSelf,
        edit_reason: !canManage ? "Bạn không có quyền quản lý thành viên" : isSelf ? "Không thể tự sửa quyền hoặc phạm vi của chính mình" : null
      };
    });
    const s = pickSort(f.sort, MEMBER_SORTS, "name");
    const sorted = sortRows(items, s.key, f.sort ? s.dir : "asc");
    const { items: pageItems, page } = pageOf(sorted, f.cursor, f.limit ?? 50);
    return sendOk(reply, {
      items: pageItems,
      roles: ROLE_KEYS.map((k) => {
        const missing = missingForGrant(ctx, k);
        return {
          key: k,
          label: roleLabel(k),
          grantable: canManage && (missing.length === 0 || grantAny),
          beyond_my_permissions: missing.length > 0,
          missing_permissions: missing.map((p) => PERMISSION_LABEL_VI[p]),
          budget_beyond: missing.filter((p) => BUDGET_PERMISSIONS.includes(p)).map((p) => PERMISSION_LABEL_VI[p])
        };
      }),
      brands: brands.map((b) => ({ id: b.id, name: b.name, parent_brand_id: b.parent_brand_id })),
      accounts: accounts.map((a) => ({ id: a.id, name: a.name, provider: a.provider, brand_id: a.brand_id })),
      can_manage: canManage,
      can_grant_any: grantAny,
      invite_domain: config.appMode === "demo" ? "example.com" : null,
      my_scope_limited: Boolean(ctx.membership.scope.brand_ids || ctx.membership.scope.account_ids)
    }, await ctx.meta(), { page });
  });

  app.post("/api/v1/memberships/invite", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("member.manage");
    return withIdempotency(req, reply, "POST /memberships/invite", async () => {
      const b = z.object({
        email: z.string().trim().toLowerCase().max(160).regex(EMAIL_RE, "Email không đúng định dạng"),
        name: z.string().trim().min(2, "Nhập họ tên ít nhất 2 ký tự").max(120),
        roles: zRoles,
        scope: zScope.optional(),
        reason: z.string().trim().max(500).optional()
      }).parse(req.body ?? {});
      if (config.appMode === "demo" && !b.email.endsWith("@example.com")) {
        throw new DomainError("VALIDATION_FAILED", "Bản demo chỉ mời được email @example.com", { fieldErrors: { email: "Dùng email @example.com trong bản demo" } });
      }
      const roles = [...new Set(b.roles)];
      const beyond = checkGrant((p) => ctx.has(p), roles, b.reason);
      const scope = await normalizeScope(ctx, b.scope);
      const status = config.appMode === "demo" ? "active" : "invited";
      const result = await ctx.tx(async (q) => {
        let user = (await q.query<any>("SELECT id, name FROM users WHERE lower(email) = $1", [b.email])).rows[0];
        let userCreated = false;
        if (!user) {
          user = { id: newId("usr"), name: b.name };
          await q.query("INSERT INTO users (id, email, name, created_at, updated_at) VALUES ($1,$2,$3,$4,$4)", [user.id, b.email, b.name, ctx.nowIso()]);
          userCreated = true;
        }
        const existing = (await q.query<any>("SELECT id, roles, scope_json, status, version FROM memberships WHERE tenant_id = $1 AND user_id = $2", [ctx.tenant.id, user.id])).rows[0];
        let membershipId: string;
        let action = "membership.invited";
        if (existing) {
          if (existing.status === "active") throw new DomainError("CONFLICT", "Người này đã là thành viên đang hoạt động của doanh nghiệp", { fieldErrors: { email: "Đã là thành viên" } });
          membershipId = existing.id;
          action = "membership.reactivated";
          await q.query("UPDATE memberships SET roles = $2, scope_json = $3, status = $4, invited_by = $5, updated_at = $6, version = version + 1 WHERE id = $1 AND tenant_id = $7", [existing.id, roles, JSON.stringify(scope), status, ctx.user.id, ctx.nowIso(), ctx.tenant.id]);
        } else {
          membershipId = newId("mem");
          await q.query("INSERT INTO memberships (id, tenant_id, user_id, roles, scope_json, status, invited_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,1)", [membershipId, ctx.tenant.id, user.id, roles, JSON.stringify(scope), status, ctx.user.id, ctx.nowIso()]);
        }
        const after = { roles, scope_json: scope, status };
        await audit(q, ctx, {
          action,
          object_type: "membership",
          object_id: membershipId,
          summary: `${action === "membership.reactivated" ? "Mời lại" : "Mời"} ${b.email} với vai trò ${roles.map(roleLabel).join(", ")}${scope.brand_ids || scope.account_ids ? " (phạm vi giới hạn)" : ""}${status === "active" ? " · bản demo kích hoạt ngay, không gửi email thật" : ""}`,
          before_hash: existing ? stateHash(existing) : null,
          after_hash: stateHash(after)
        });
        if (beyond.length) {
          await audit(q, ctx, { action: "membership.grant_beyond_self", object_type: "membership", object_id: membershipId, summary: beyondSummary(b.email, beyond, b.reason!), after_hash: stateHash(after) });
        }
        await outbox(q, ctx, "membership.invited", membershipId, { membership_id: membershipId, user_id: user.id, roles, status });
        return { membership_id: membershipId, user_id: user.id, user_created: userCreated, status, reactivated: Boolean(existing), granted_beyond_self: beyond.map((x) => x.role) };
      });
      return {
        status: 201,
        body: {
          data: { ...result, activated_immediately: status === "active", note_vi: status === "active" ? "Bản demo: thành viên được kích hoạt ngay, không gửi email mời thật." : "Đã tạo lời mời. Người được mời cần đăng nhập để kích hoạt." },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  app.patch("/api/v1/memberships/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("member.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "PATCH /memberships/:id", async () => {
      const b = z.object({ roles: zRoles.optional(), scope: zScope.optional(), status: z.enum(["active", "revoked"]).optional(), reason: z.string().trim().max(500).optional(), version: z.number().int().min(1) }).parse(req.body ?? {});
      if (!b.roles && !b.scope && !b.status) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào", { fieldErrors: { _: "Gửi vai trò, phạm vi hoặc trạng thái" } });
      const m = (await ctx.q<any>("SELECT m.*, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.id = $1 AND m.tenant_id = $2", [id, ctx.tenant.id]))[0];
      if (!m) throw new DomainError("NOT_FOUND");
      if (m.user_id === ctx.user.id || m.id === ctx.membership.id) throw new DomainError("TENANT_FORBIDDEN", "Không thể tự sửa quyền hoặc phạm vi của chính mình. Nhờ một quản trị viên khác thực hiện.");
      if (m.version !== b.version) throw new DomainError("CONFLICT", "Thành viên vừa được người khác cập nhật. Vui lòng tải lại.");
      if (b.status === "revoked" && (b.roles || b.scope)) throw new DomainError("VALIDATION_FAILED", "Thu hồi quyền không đi kèm đổi vai trò hay phạm vi");
      if (b.status === "revoked" && (!b.reason || b.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Thu hồi quyền cần lý do", { fieldErrors: { reason: "Nhập lý do ít nhất 5 ký tự" } });
      if (b.status === "revoked" && m.status === "revoked") throw new DomainError("CONFLICT", "Thành viên đã bị thu hồi quyền trước đó");

      const oldRoles = m.roles as string[];
      const newRoles = b.roles ? [...new Set(b.roles)] : oldRoles;
      const reactivating = b.status === "active" && m.status !== "active";
      // Chỉ kiểm vai trò được cấp thêm; kích hoạt lại tương đương cấp lại toàn bộ vai trò
      const granted = reactivating ? newRoles : newRoles.filter((r) => !oldRoles.includes(r));
      const beyond = checkGrant((p) => ctx.has(p), granted, b.reason);
      const newScope = b.scope ? await normalizeScope(ctx, b.scope) : m.scope_json;
      const newStatus = b.status ?? m.status;

      const out = await ctx.tx(async (q) => {
        const upd = await q.query<any>("UPDATE memberships SET roles = $2, scope_json = $3, status = $4, updated_at = $5, version = version + 1 WHERE id = $1 AND tenant_id = $6 AND version = $7 RETURNING version", [id, newRoles, JSON.stringify(newScope), newStatus, ctx.nowIso(), ctx.tenant.id, b.version]);
        if (!upd.rows.length) throw new DomainError("CONFLICT", "Thành viên vừa được người khác cập nhật. Vui lòng tải lại.");
        let sessionsRevoked = 0;
        if (newStatus === "revoked") {
          // Thu hồi mọi phiên của user tại doanh nghiệp này: tab cũ không thể tiếp tục duyệt (T04)
          const r = await q.query<any>("UPDATE sessions SET revoked_at = $3 WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL RETURNING id", [m.user_id, ctx.tenant.id, ctx.nowIso()]);
          sessionsRevoked = r.rows.length;
        }
        const action = newStatus === "revoked" ? "membership.revoked" : reactivating ? "membership.reactivated" : "membership.updated";
        const parts: string[] = [];
        if (b.roles) parts.push(`vai trò ${oldRoles.map(roleLabel).join(", ")} → ${newRoles.map(roleLabel).join(", ")}`);
        if (b.scope) parts.push(`phạm vi ${!newScope?.brand_ids && !newScope?.account_ids ? "toàn doanh nghiệp" : "giới hạn"}`);
        const summary = action === "membership.revoked"
          ? `Thu hồi quyền của ${m.email}: ${b.reason}; ${sessionsRevoked} phiên đăng nhập bị vô hiệu`
          : `${action === "membership.reactivated" ? "Kích hoạt lại" : "Cập nhật"} ${m.email}${parts.length ? `: ${parts.join("; ")}` : ""}${b.reason ? ` (${b.reason})` : ""}`;
        await audit(q, ctx, { action, object_type: "membership", object_id: id, summary, before_hash: stateHash(m), after_hash: stateHash({ roles: newRoles, scope_json: newScope, status: newStatus }) });
        if (beyond.length) {
          await audit(q, ctx, { action: "membership.grant_beyond_self", object_type: "membership", object_id: id, summary: beyondSummary(m.email, beyond, b.reason!), before_hash: stateHash(m), after_hash: stateHash({ roles: newRoles, scope_json: newScope, status: newStatus }) });
        }
        await outbox(q, ctx, "membership.changed", id, { membership_id: id, user_id: m.user_id, status: newStatus, roles: newRoles });
        return { version: upd.rows[0].version as number, sessions_revoked: sessionsRevoked, action, granted_beyond_self: beyond.map((x) => x.role) };
      });
      return {
        status: 200,
        body: {
          data: { id, roles: newRoles, scope: newScope, status: newStatus, version: out.version, sessions_revoked: out.sessions_revoked, action: out.action, granted_beyond_self: out.granted_beyond_self, effective_note_vi: "Quyền được kiểm lại ở mỗi request: thay đổi có hiệu lực ngay ở thao tác kế tiếp của người dùng." },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // ---------------- Vai trò (chỉ đọc) ----------------
  app.get("/api/v1/roles", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "member.read", "audit.read");
    const counts = await ctx.q<any>("SELECT r AS role, count(*)::int AS n FROM memberships m, unnest(m.roles) r WHERE m.tenant_id = $1 AND m.status = 'active' GROUP BY r", [ctx.tenant.id]);
    const countMap = new Map(counts.map((c) => [c.role, Number(c.n)]));
    const roles = ROLE_KEYS.map((k) => {
      const perms = ROLES[k].permissions as readonly Permission[];
      const missing = missingForGrant(ctx, k);
      const groups = PERMISSION_GROUPS.map((g) => {
        const has = g.permissions.filter((p) => perms.includes(p));
        const writes = has.filter((p) => !p.endsWith(".read"));
        const level = has.length === 0 ? "none" : has.length === g.permissions.length ? "full" : writes.length === 0 ? "read" : "partial";
        return { key: g.key, level, granted: has };
      });
      return {
        key: k,
        label: roleLabel(k),
        label_en: ROLES[k].label,
        description: ROLE_DESC_VI[k],
        permissions: [...perms],
        member_count: countMap.get(k) ?? 0,
        budget_authority: perms.some((p) => BUDGET_PERMISSIONS.includes(p)),
        budget_permissions: perms.filter((p) => BUDGET_PERMISSIONS.includes(p)),
        groups,
        grantable_by_me: ctx.has("member.manage") && (missing.length === 0 || ctx.has("member.grant_any")),
        beyond_my_permissions: missing.length > 0,
        missing_for_me: missing
      };
    });
    return sendOk(reply, {
      roles,
      groups: PERMISSION_GROUPS.map((g) => ({ key: g.key, label: g.label, permissions: g.permissions.map((p) => ({ key: p, label: PERMISSION_LABEL_VI[p], kind: p.endsWith(".read") ? "read" : "write", budget: BUDGET_PERMISSIONS.includes(p) })) })),
      permissions_total: PERMISSIONS.length,
      my_roles: ctx.membership.roles,
      notes: [
        "Quyền cuối cùng là giao của vai trò, phạm vi thương hiệu/tài khoản và chính sách hành động.",
        "Quyền vượt ngân sách không phát sinh từ quyền quản trị giao diện: vai trò Quản trị không có quyền duyệt đề xuất ngân sách, điều phối ngân sách hay duyệt chính sách tự động.",
        "Quản trị cấp được mọi vai trò cho người khác (quyền Cấp mọi vai trò cho người khác). Vai trò vượt quyền của chính người cấp bắt buộc ghi lý do và được ghi một dòng nhật ký riêng, nêu rõ quyền ngân sách nếu có.",
        "Không ai tự sửa quyền hoặc phạm vi của chính mình."
      ]
    }, await ctx.meta());
  });

  // ---------------- Nhật ký (append-only) ----------------
  app.get("/api/v1/audit-events", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const f = zAuditQuery.parse(req.query ?? {});
    const { where, params } = auditWhere(ctx, f);
    const off = decodeCursor(f.cursor);
    const lim = f.limit ?? 25;
    const total = Number((await ctx.q<any>(`SELECT count(*)::int AS n FROM audit_events ${where}`, params))[0].n);
    const rows = await ctx.q<any>(`SELECT * FROM audit_events ${where} ORDER BY occurred_at DESC, id DESC LIMIT ${lim} OFFSET ${off}`, params);
    const facetsActions = await ctx.q<any>("SELECT action, count(*)::int AS n FROM audit_events GROUP BY action ORDER BY action");
    const facetsActors = await ctx.q<any>("SELECT actor, max(actor_name) AS actor_name, count(*)::int AS n FROM audit_events GROUP BY actor ORDER BY max(actor_name)");
    return sendOk(reply, {
      items: rows.map(auditItem),
      immutable: true,
      immutable_note: "Nhật ký append-only: không có API sửa hay xoá; cơ sở dữ liệu chặn UPDATE/DELETE.",
      facets: {
        actions: facetsActions.map((a) => ({ key: a.action, label: actionLabel(a.action), count: Number(a.n) })),
        actors: facetsActors.map((a) => ({ key: a.actor, label: a.actor_name ?? a.actor, count: Number(a.n) })),
        roles: ROLE_KEYS.map((k) => ({ key: k, label: roleLabel(k) }))
      },
      can_export: ctx.has("audit.export"),
      export_redacts_pii: !ctx.has("pii.export")
    }, await ctx.meta(), { page: { next_cursor: off + lim < total ? encodeCursor(off + lim) : null, limit: lim, total } });
  });

  app.get("/api/v1/audit-events/trace", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const f = z.object({ correlation_id: z.string().trim().min(3).max(128).optional(), request_id: z.string().trim().min(3).max(128).optional() }).parse(req.query ?? {});
    let corr = f.correlation_id ?? null;
    if (!corr && f.request_id) corr = (await ctx.q<any>("SELECT correlation_id FROM audit_events WHERE request_id = $1 ORDER BY occurred_at LIMIT 1", [f.request_id]))[0]?.correlation_id ?? null;
    if (!corr) {
      if (!f.correlation_id && !f.request_id) throw new DomainError("VALIDATION_FAILED", "Nhập correlation ID hoặc request ID để truy nguyên", { fieldErrors: { correlation_id: "Bắt buộc" } });
      throw new DomainError("NOT_FOUND", "Không tìm thấy sự kiện với request ID này");
    }
    const trace = await buildTrace(ctx, corr);
    if (!trace.events.length && !trace.stages.some((s) => s.found)) throw new DomainError("NOT_FOUND", "Không tìm thấy chuỗi sự kiện với correlation ID này");
    return sendOk(reply, trace, await ctx.meta());
  });

  // Xuất CSV theo quyền audit.export; che email/số điện thoại nếu không có pii.export; ghi nhật ký cho chính việc xuất
  app.get("/api/v1/audit-events/export", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.export");
    const f = zAuditQuery.parse(req.query ?? {});
    const { where, params } = auditWhere(ctx, f);
    const MAX = 10_000;
    const rows = await ctx.q<any>(`SELECT * FROM audit_events ${where} ORDER BY occurred_at DESC, id DESC LIMIT ${MAX + 1}`, params);
    const truncated = rows.length > MAX;
    const list = rows.slice(0, MAX);
    const pii = ctx.has("pii.export");
    const clean = (s: unknown) => {
      const t = redact(String(s ?? ""));
      return pii ? t : maskPii(t);
    };
    const tz = ctx.tenant.timezone;
    const local = (d: unknown) => new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(String(iso(d))));
    const header = ["event_id", "occurred_at_utc", `occurred_at_${tz}`, "actor", "actor_name", "action", "action_label", "object_type", "object_id", "summary", "correlation_id", "request_id", "before_hash", "after_hash"];
    const lines = [header.join(",")];
    for (const e of list) {
      lines.push([e.id, iso(e.occurred_at), local(e.occurred_at), e.actor, clean(e.actor_name), e.action, actionLabel(e.action), e.object_type, clean(e.object_id), clean(e.summary), e.correlation_id, e.request_id, e.before_hash, e.after_hash].map(csvCell).join(","));
    }
    const filters = Object.entries(f).filter(([k, v]) => v !== undefined && k !== "cursor" && k !== "limit").map(([k, v]) => `${k}=${String(v)}`).join(", ");
    await ctx.tx((q) => audit(q, ctx, { action: "audit.exported", object_type: "audit_export", object_id: `exp_${ctx.requestId}`, summary: `Xuất ${list.length} dòng nhật ký CSV${filters ? ` (lọc: ${redact(filters)})` : ""}${pii ? "" : " · email và số điện thoại đã che"}${truncated ? ` · cắt ở ${MAX} dòng` : ""}` }));
    const day = ymd(ctx.nowIso())!.replace(/-/g, "");
    return reply
      .status(200)
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="nhat-ky-${ctx.tenant.id}-${day}.csv"`)
      .header("x-export-rows", String(list.length))
      .header("x-export-truncated", truncated ? "true" : "false")
      .header("x-pii-redacted", pii ? "false" : "true")
      .send(`﻿${lines.join("\r\n")}\r\n`);
  });

  // ---------------- Bảo mật ----------------
  app.get("/api/v1/settings/security", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "member.read", "audit.read");
    return sendOk(reply, await securityView(ctx), await ctx.meta());
  });

  app.patch("/api/v1/settings/security", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("member.manage");
    return withIdempotency(req, reply, "PATCH /settings/security", async () => {
      const b = z.object({
        four_eyes: z.boolean().optional(),
        raw_retention_days: z.number().int().refine((v) => RAW_RETENTION_OPTIONS.includes(v), "Chọn một mức lưu trữ dữ liệu thô có sẵn").optional(),
        audit_retention_months: z.number().int().min(12, "Nhật ký lưu tối thiểu 12 tháng").refine((v) => AUDIT_RETENTION_OPTIONS.includes(v), "Chọn một mức lưu trữ nhật ký có sẵn").optional(),
        reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500),
        version: z.number().int().min(0)
      }).parse(req.body ?? {});
      if (b.four_eyes === undefined && b.raw_retention_days === undefined && b.audit_retention_months === undefined) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào");
      const out = await ctx.tx(async (q) => {
        const cur = await loadSettings(ctx, q);
        if ((cur?.version ?? 0) !== b.version) throw new DomainError("CONFLICT", "Cấu hình bảo mật vừa được người khác cập nhật. Vui lòng tải lại.");
        const tenant = (await q.query<any>("SELECT four_eyes FROM tenants WHERE id = $1 FOR UPDATE", [ctx.tenant.id])).rows[0];
        const changes: string[] = [];
        if (b.four_eyes !== undefined && b.four_eyes !== tenant.four_eyes) {
          // Tắt bốn mắt mở đường tự duyệt thay đổi ngân sách: cần quyền duyệt chính sách, không chỉ quyền quản trị
          if (!b.four_eyes && !ctx.has("policy.approve")) throw new DomainError("TENANT_FORBIDDEN", "Tắt chính sách bốn mắt cần quyền duyệt chính sách tự động (policy.approve)", { details: { missing_permission: "policy.approve" } });
          await q.query("UPDATE tenants SET four_eyes = $2, updated_at = $3, version = version + 1 WHERE id = $1", [ctx.tenant.id, b.four_eyes, ctx.nowIso()]);
          await audit(q, ctx, { action: "settings.four_eyes_changed", object_type: "tenant", object_id: ctx.tenant.id, summary: `${b.four_eyes ? "Bật" : "Tắt"} chính sách bốn mắt (người tạo khác người duyệt): ${b.reason}`, before_hash: hashPayload({ four_eyes: tenant.four_eyes }), after_hash: hashPayload({ four_eyes: b.four_eyes }) });
          changes.push("four_eyes");
        }
        const raw = b.raw_retention_days ?? cur?.raw_retention_days ?? RETENTION_DEFAULTS.raw_retention_days;
        const aud = b.audit_retention_months ?? cur?.audit_retention_months ?? RETENTION_DEFAULTS.audit_retention_months;
        const before = { raw_retention_days: cur?.raw_retention_days ?? RETENTION_DEFAULTS.raw_retention_days, audit_retention_months: cur?.audit_retention_months ?? RETENTION_DEFAULTS.audit_retention_months };
        const retentionChanged = raw !== before.raw_retention_days || aud !== before.audit_retention_months;
        let version = cur?.version ?? 0;
        // Mọi thay đổi (kể cả chỉ bốn mắt) đều tăng version để hai tab không ghi đè nhau
        if (retentionChanged || changes.length || !cur) {
          if (!cur) {
            const ins = await q.query<any>("INSERT INTO tenant_settings (tenant_id, raw_retention_days, audit_retention_months, updated_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$5,1) ON CONFLICT (tenant_id) DO NOTHING RETURNING version", [ctx.tenant.id, raw, aud, ctx.user.id, ctx.nowIso()]);
            if (!ins.rows.length) throw new DomainError("CONFLICT", "Cấu hình bảo mật vừa được người khác cập nhật. Vui lòng tải lại.");
            version = ins.rows[0].version;
          } else {
            const upd = await q.query<any>("UPDATE tenant_settings SET raw_retention_days = $2, audit_retention_months = $3, updated_by = $4, updated_at = $5, version = version + 1 WHERE tenant_id = $1 AND version = $6 RETURNING version", [ctx.tenant.id, raw, aud, ctx.user.id, ctx.nowIso(), b.version]);
            if (!upd.rows.length) throw new DomainError("CONFLICT", "Cấu hình bảo mật vừa được người khác cập nhật. Vui lòng tải lại.");
            version = upd.rows[0].version;
          }
          if (retentionChanged) {
            await audit(q, ctx, { action: "settings.retention_updated", object_type: "tenant_settings", object_id: ctx.tenant.id, summary: `Cập nhật thời hạn lưu trữ: dữ liệu thô ${before.raw_retention_days} → ${raw} ngày, nhật ký ${before.audit_retention_months} → ${aud} tháng: ${b.reason}`, before_hash: hashPayload(before), after_hash: hashPayload({ raw_retention_days: raw, audit_retention_months: aud }) });
            changes.push("retention");
          }
        }
        return { changes, version };
      });
      return { status: 200, body: { data: { ...(await securityView(ctx)), changed: out.changes }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/settings/sessions/revoke", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("member.manage");
    return withIdempotency(req, reply, "POST /settings/sessions/revoke", async () => {
      const b = z.object({ handle: z.string().trim().min(8).max(64), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const sessions = await ctx.q<any>("SELECT s.id, s.user_id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.tenant_id = $1 AND s.revoked_at IS NULL AND s.expires_at > $2", [ctx.tenant.id, ctx.nowIso()]);
      const target = sessions.find((s) => sessionHandle(s.id) === b.handle);
      if (!target) throw new DomainError("NOT_FOUND", "Không tìm thấy phiên đang hoạt động");
      if (target.id === ctx.session.id) throw new DomainError("VALIDATION_FAILED", "Đây là phiên bạn đang dùng. Dùng Đăng xuất để kết thúc phiên này.");
      await ctx.tx(async (q) => {
        await q.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND tenant_id = $3 AND revoked_at IS NULL", [target.id, ctx.nowIso(), ctx.tenant.id]);
        await audit(q, ctx, { action: "session.revoked", object_type: "session", object_id: sessionHandle(target.id), summary: `Thu hồi một phiên đăng nhập của ${target.email}: ${b.reason}` });
      });
      return { status: 200, body: { data: { revoked: true, handle: b.handle }, meta: await ctx.meta() } };
    }, { required: true });
  });
}
