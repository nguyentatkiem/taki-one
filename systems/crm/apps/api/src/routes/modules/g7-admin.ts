/**
 * M31 Vai trò và phân quyền + trung tâm quản trị /admin + API dùng chung của G7: chia sẻ bản ghi (AC20), nghỉ việc/khoá (AC06).
 * - Mặc định từ chối: vai trò chỉ nhận khoá trong ROLES; quyền kiểm tra ở API, export, tìm kiếm, tệp và AI (lib/access.ts).
 * - Đổi vai trò cần admin.roles + xác thực lại; không tự đổi vai trò của mình; quản trị kỹ thuật không tự có quyền nội dung.
 * - Nghỉ việc/khoá: khoá hồ sơ + membership, thu hồi phiên, không nhận lead mới, lead/cơ hội/khách mở bàn giao có lịch sử.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, PERMISSIONS, PERMISSION_MATRIX, ROLES, type Permission } from "@taki/contracts";
import { addBusinessMinutes, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { membersLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import { teamCalendar } from "../../lib/crm";
import { customerAccess, leadAccess, opportunityAccess, requireCustomer, requireLead, requireOpportunity } from "../../lib/access";
import { clip } from "./g7-shared";

const SCOPE_LABEL: Record<string, string> = { own: "Bản ghi được giao hoặc được chia sẻ", team: "Đội phụ trách", tenant: "Phạm vi được cấp toàn doanh nghiệp", shared_only: "Chỉ dữ liệu được chia sẻ", handoff: "Hồ sơ đã được bàn giao", finance: "Cơ hội thắng/đơn hàng để đối soát (chỉ đọc)", none: "Không đọc nội dung khách hàng" };

export const PERMISSION_LABELS: Record<Permission, { group: string; label: string }> = {
  "lead.read": { group: "Lead", label: "Xem lead" }, "lead.create": { group: "Lead", label: "Tạo lead" }, "lead.edit": { group: "Lead", label: "Sửa lead" }, "lead.accept": { group: "Lead", label: "Nhận lead" },
  "lead.assign": { group: "Lead", label: "Phân công lead trong đội" }, "lead.assign_cross_team": { group: "Lead", label: "Phân công liên đội" }, "lead.import": { group: "Lead", label: "Nhập lead" }, "lead.merge": { group: "Lead", label: "Hợp nhất lead" },
  "routing.manage": { group: "Lead", label: "Cấu hình chia lead" }, "scoring.manage": { group: "Lead", label: "Cấu hình chấm điểm" },
  "customer.read": { group: "Khách hàng", label: "Xem khách hàng" }, "customer.edit": { group: "Khách hàng", label: "Sửa khách hàng" }, "customer.merge": { group: "Khách hàng", label: "Hợp nhất khách" }, "consent.manage": { group: "Khách hàng", label: "Ghi quyền liên hệ" },
  "segment.manage": { group: "Khách hàng", label: "Quản lý phân khúc" }, "data_request.manage": { group: "Khách hàng", label: "Xử lý yêu cầu dữ liệu" },
  "opportunity.read": { group: "Cơ hội", label: "Xem cơ hội" }, "opportunity.edit": { group: "Cơ hội", label: "Sửa cơ hội" }, "opportunity.close": { group: "Cơ hội", label: "Chốt thắng/mất" }, "opportunity.reopen": { group: "Cơ hội", label: "Mở lại cơ hội" }, "pipeline.configure": { group: "Cơ hội", label: "Cấu hình pipeline" },
  "activity.use": { group: "Hoạt động", label: "Hoạt động và lịch" }, "inbox.read": { group: "Hoạt động", label: "Đọc hộp thư khách" }, "inbox.send": { group: "Hoạt động", label: "Gửi tin cho khách" }, "inbox.bulk_send": { group: "Hoạt động", label: "Gửi hàng loạt" },
  "sequence.manage": { group: "Hoạt động", label: "Soạn chuỗi chăm sóc" }, "sequence.approve": { group: "Hoạt động", label: "Duyệt chuỗi chăm sóc" },
  "product.read": { group: "Thương mại", label: "Xem sản phẩm, bảng giá" }, "price.propose": { group: "Thương mại", label: "Đề xuất đổi giá" }, "price.approve": { group: "Thương mại", label: "Duyệt đổi giá" }, "quote.create": { group: "Thương mại", label: "Soạn báo giá" },
  "quote.approve": { group: "Thương mại", label: "Duyệt giảm giá theo hạn mức" }, "discount_policy.manage": { group: "Thương mại", label: "Chính sách giảm giá" },
  "handoff.create": { group: "Thương mại", label: "Tạo bàn giao" }, "handoff.receive": { group: "Thương mại", label: "Nhận bàn giao" }, "payment.read": { group: "Thương mại", label: "Xem thanh toán (đọc từ tài chính)" }, "payment.reconcile": { group: "Thương mại", label: "Đối soát thanh toán" },
  "report.self": { group: "Báo cáo", label: "Báo cáo cá nhân" }, "report.team": { group: "Báo cáo", label: "Báo cáo đội" }, "report.org": { group: "Báo cáo", label: "Báo cáo toàn doanh nghiệp" }, "report.marketing": { group: "Báo cáo", label: "Báo cáo marketing" },
  "forecast.commit": { group: "Báo cáo", label: "Chốt dự báo" }, "target.manage": { group: "Báo cáo", label: "Đặt mục tiêu" },
  "data.export": { group: "Dữ liệu", label: "Xuất dữ liệu (quyền riêng, có audit)" },
  "ai.use": { group: "AI", label: "Dùng Trợ lý AI" }, "agent.propose": { group: "AI", label: "Đề xuất Agent" }, "agent.approve": { group: "AI", label: "Duyệt nghiệp vụ Agent" }, "agent.configure": { group: "AI", label: "Cấu hình kỹ thuật Agent" }, "automation.stop": { group: "AI", label: "Dừng AI/tự động hoá" },
  "admin.roles": { group: "Quản trị", label: "Quản lý vai trò" }, "admin.integrations": { group: "Quản trị", label: "Quản lý kết nối" }, "admin.security": { group: "Quản trị", label: "Bảo mật, phiên" }, "admin.backup": { group: "Quản trị", label: "Sao lưu, khôi phục" },
  "audit.read": { group: "Quản trị", label: "Xem nhật ký kiểm soát" }, "member.offboard": { group: "Quản trị", label: "Nghỉ việc, khoá tài khoản" }, "webhook.replay": { group: "Quản trị", label: "Phát lại webhook lỗi" }
};

export const SENSITIVE_FIELDS = [
  { field: "Điện thoại, email của khách", rule: "Tài chính và marketing chỉ thấy dạng che; máy chủ không gửi giá trị gốc về trình duyệt" },
  { field: "Ghi chú riêng", rule: "Chỉ người tạo/chủ sở hữu đọc; AI không dùng ghi chú riêng của người khác" },
  { field: "Nội dung hội thoại khách", rule: "Cần quyền hộp thư và quyền bản ghi; marketing, tài chính, quản trị kỹ thuật không đọc" },
  { field: "Tiền đã thu, hoàn tiền", rule: "Chỉ đọc từ hệ thống tài chính; không ai sửa trong CRM" },
  { field: "Xuất dữ liệu", rule: "Quyền riêng + xác thực lại; chỉ bản ghi có quyền tại lúc chạy; link tải ngắn hạn; audit người xuất, phạm vi, số dòng" },
  { field: "Payload webhook", rule: "Quản trị kỹ thuật chỉ thấy tên trường, không thấy giá trị" }
];

const CONTENT_ROLES = new Set(["sales", "team_lead", "sales_director"]);
const OPEN_LEAD = ["new", "needs_info", "assigned", "verifying", "qualified", "nurturing", "unreachable"];

const zRoles = z.strictObject({ roles: z.array(z.enum(Object.keys(ROLES) as [string, ...string[]])).min(1, "Chọn ít nhất một vai trò").max(4), expected_version: z.number().int(), reason: z.string().trim().min(5, "Ghi lý do (tối thiểu 5 ký tự)").max(500) });
const zOffboard = z.strictObject({ mode: z.enum(["left", "locked"]), handover_to_member_id: z.string().trim().min(1).max(80), reason: z.string().trim().min(5, "Ghi lý do (tối thiểu 5 ký tự)").max(500) });
const zShare = z.strictObject({
  object_type: z.enum(["lead", "customer", "opportunity"]),
  object_id: z.string().trim().min(1).max(80),
  member_id: z.string().trim().max(80).nullable().optional(),
  team_id: z.string().trim().max(80).nullable().optional(),
  access: z.enum(["read", "edit"]).default("read"),
  reason: z.string().trim().min(5, "Ghi lý do (tối thiểu 5 ký tự)").max(300),
  expires_at: z.string().datetime({ offset: true }).nullable().optional()
});

async function objectLabel(ctx: Ctx, type: string, id: string): Promise<string | null> {
  const a = type === "lead" ? await leadAccess(ctx, id) : type === "customer" ? await customerAccess(ctx, id) : await opportunityAccess(ctx, id);
  if (a.access === "none" || !a.row) return null;
  const r = a.row;
  return `${r.code} · ${type === "lead" ? r.org_name ?? r.full_name ?? "" : type === "customer" ? r.display_name : r.name}`;
}

async function requireObject(ctx: Ctx, type: string, id: string, mode: "read" | "edit") {
  if (type === "lead") return requireLead(ctx, id, mode);
  if (type === "customer") return requireCustomer(ctx, id, mode);
  return requireOpportunity(ctx, id, mode);
}

export async function registerAdmin(app: FastifyInstance, deps: ServerDeps) {
  /** Trung tâm quản trị: chỉ trả phần người xem có quyền. */
  app.get("/api/v1/admin/overview", async (req, reply) => {
    const ctx = req.ctx;
    const out: Record<string, unknown> = {};
    if (["ai.use", "agent.propose", "agent.approve", "agent.configure", "automation.stop"].some((p) => ctx.has(p as Permission))) {
      const r = (await ctx.q("SELECT count(*)::int AS total, count(*) FILTER (WHERE enabled)::int AS enabled, count(*) FILTER (WHERE status = 'testing')::int AS testing, count(*) FILTER (WHERE status = 'draft')::int AS draft, count(*) FILTER (WHERE pending_change IS NOT NULL)::int AS pending FROM ai_agents"))[0];
      const fr = (await ctx.q("SELECT count(*)::int AS n, count(*) FILTER (WHERE scope_type = 'tenant')::int AS tenant FROM automation_freezes WHERE active"))[0];
      out.agents = { ...r, freezes: fr.n, tenant_frozen: fr.tenant > 0 };
    }
    if (["admin.roles", "admin.security", "member.offboard", "audit.read"].some((p) => ctx.has(p as Permission))) {
      const r = (await ctx.q("SELECT count(*) FILTER (WHERE status IN ('active','on_leave'))::int AS active, count(*) FILTER (WHERE status IN ('locked','left'))::int AS inactive FROM members WHERE kind = 'employee'"))[0];
      const h = (await ctx.q(`SELECT (SELECT count(*)::int FROM leads l JOIN members m ON m.id = l.owner_id WHERE m.status IN ('locked','left') AND l.status = ANY($1)) AS leads, (SELECT count(*)::int FROM opportunities o JOIN members m ON m.id = o.owner_id WHERE m.status IN ('locked','left') AND o.status = 'open') AS opps`, [OPEN_LEAD]))[0];
      const sh = (await ctx.q("SELECT count(*)::int AS n FROM record_shares WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $1)", [ctx.nowIso()]))[0];
      out.roles = { members_active: r.active, members_inactive: r.inactive, pending_handover_leads: h.leads, pending_handover_opportunities: h.opps, active_shares: sh.n };
    }
    if (["admin.integrations", "audit.read", "webhook.replay", "admin.backup"].some((p) => ctx.has(p as Permission))) {
      const r = (await ctx.q("SELECT count(*) FILTER (WHERE status = 'connected')::int AS connected, count(*) FILTER (WHERE status = 'not_connected')::int AS not_connected, count(*) FILTER (WHERE status = 'error')::int AS error, count(*) FILTER (WHERE status = 'evaluating')::int AS evaluating FROM integrations"))[0];
      const w = (await ctx.q("SELECT count(*) FILTER (WHERE status IN ('failed','dead_letter'))::int AS failed FROM webhook_receipts"))[0];
      const al = (await ctx.q("SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'open' AND severity = 'high')::int AS high FROM ops_alerts"))[0];
      const bk = (await ctx.q("SELECT max(finished_at) AS last FROM backups WHERE status = 'succeeded'"))[0];
      out.integrations = { ...r, failed_webhooks: w.failed, open_alerts: al.open, high_alerts: al.high, last_backup_at: iso(bk?.last) };
    }
    if (ctx.has("data.export")) {
      const r = (await ctx.q("SELECT count(*) FILTER (WHERE status IN ('queued','running'))::int AS running, count(*) FILTER (WHERE status = 'ready')::int AS ready FROM export_jobs WHERE created_by = $1", [ctx.member.id]))[0];
      out.exports = r;
    }
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** M31: vai trò, ma trận quyền, thành viên + phạm vi + đội, trường nhạy cảm. */
  app.get("/api/v1/admin/roles", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.roles", "admin.security", "member.offboard", "audit.read");
    const members = await ctx.q(
      `SELECT m.id, m.full_name, m.display_name, m.email, m.title, m.team_id, t.name AS team_name, m.status, m.kind, m.accepts_leads, m.left_at, m.avatar_color, ms.id AS membership_id, ms.roles, ms.status AS membership_status, ms.valid_to::text AS valid_to, ms.version, ms.user_id
         FROM members m JOIN memberships ms ON ms.member_id = m.id LEFT JOIN teams t ON t.id = m.team_id ORDER BY CASE m.status WHEN 'active' THEN 0 WHEN 'on_leave' THEN 1 ELSE 2 END, m.full_name`
    );
    const counts = await ctx.q(`SELECT owner_id, count(*)::int AS n FROM leads WHERE status = ANY($1) AND owner_id IS NOT NULL GROUP BY owner_id`, [OPEN_LEAD]);
    const oc = await ctx.q("SELECT owner_id, count(*)::int AS n FROM opportunities WHERE status = 'open' GROUP BY owner_id");
    const ledBy = await ctx.q("SELECT id, name, lead_member_id FROM teams");
    const sessions = await deps.db.system.query<{ user_id: string; n: number }>("SELECT user_id, count(*)::int AS n FROM sessions WHERE tenant_id = $1 AND revoked_at IS NULL AND expires_at > $2 GROUP BY user_id", [ctx.tenant.id, ctx.nowIso()]);
    const ses = new Map(sessions.rows.map((r) => [r.user_id, r.n]));
    const lc = new Map(counts.map((r) => [r.owner_id, r.n]));
    const ocm = new Map(oc.map((r) => [r.owner_id, r.n]));
    const leave = new Set((await ctx.q("SELECT member_id FROM member_leaves WHERE starts_on <= $1 AND ends_on >= $1", [ctx.today()])).map((r) => r.member_id));
    return sendOk(reply, {
      roles: Object.entries(ROLES).map(([key, r]) => ({ key, label: r.label, description: r.description, scope: r.scope, scope_label: SCOPE_LABEL[r.scope], permissions: r.permissions })),
      permissions: PERMISSIONS.map((p) => ({ key: p, ...PERMISSION_LABELS[p] })),
      matrix: PERMISSION_MATRIX,
      members: members.map((m) => ({
        id: m.id, full_name: m.full_name, display_name: m.display_name, email: m.email, title: m.title, team_id: m.team_id, team_name: m.team_name, avatar_color: m.avatar_color,
        status: m.status, on_leave: leave.has(m.id), kind: m.kind, accepts_leads: m.accepts_leads, left_at: iso(m.left_at),
        membership_id: m.membership_id, membership_status: m.membership_status, valid_to: m.valid_to, version: m.version,
        roles: m.roles, role_labels: (m.roles ?? []).map((r: string) => ROLES[r]?.label ?? r), scope: ((): string => { const s = (m.roles ?? []).map((r: string) => ROLES[r]?.scope); return s.includes("tenant") ? "tenant" : s.includes("team") ? "team" : s.includes("own") ? "own" : s[0] ?? "none"; })(),
        led_teams: ledBy.filter((t) => t.lead_member_id === m.id).map((t) => t.name),
        open_leads: lc.get(m.id) ?? 0, open_opportunities: ocm.get(m.id) ?? 0, active_sessions: ses.get(m.user_id) ?? 0,
        is_me: m.id === ctx.member.id
      })),
      sensitive_fields: SENSITIVE_FIELDS,
      export_link_minutes: ctx.setting("export_link_minutes", 10),
      can: { edit_roles: ctx.has("admin.roles"), offboard: ctx.has("member.offboard"), view_audit: ctx.has("audit.read") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** Đổi vai trò: admin.roles + xác thực lại; mặc định từ chối vai trò lạ; không tự đổi vai trò của mình. */
  app.patch("/api/v1/admin/members/:id/roles", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /admin/members/:id/roles", async () => {
      const ctx = req.ctx;
      ctx.require("admin.roles");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const body = zRoles.parse(req.body ?? {});
      if (id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự đổi vai trò của chính mình; nhờ quản trị viên khác thực hiện");
      const m = (await ctx.q("SELECT ms.id, ms.roles, ms.version, ms.status, mb.status AS member_status, mb.full_name FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.member_id = $1", [id]))[0];
      if (!m) throw new DomainError("NOT_FOUND");
      if (m.member_status === "left" || m.status === "revoked") throw new DomainError("MEMBER_INACTIVE", "Thành viên đã nghỉ việc; không đổi vai trò");
      const roles = [...new Set(body.roles)];
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE memberships SET roles = $3, updated_at = $4, version = version + 1 WHERE member_id = $1 AND version = $2 RETURNING id", [id, body.expected_version, roles, ctx.nowIso()]);
        if (!r.rows.length) return false;
        const addedContent = roles.filter((x) => CONTENT_ROLES.has(x) && !(m.roles ?? []).includes(x));
        await ctx.audit(q, { action: "member.roles_changed", object_type: "member", object_id: id, summary: `Đổi vai trò: ${(m.roles ?? []).join(", ")} → ${roles.join(", ")}${addedContent.length ? " (cấp quyền nội dung khách hàng)" : ""}`, reason: body.reason, before: { roles: m.roles }, after: { roles } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [id], kind: "roles_changed", title: "Vai trò của bạn đã thay đổi", body: roles.map((x) => ROLES[x]?.label ?? x).join(", "), link: "/dashboard", object_type: "member", object_id: id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
        return true;
      });
      if (!ok) throw new DomainError("VERSION_CONFLICT", "Vai trò vừa được người khác thay đổi", { currentVersion: m.version });
      return { status: 200, body: { data: { member_id: id, roles, version: m.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nghỉ việc/khoá (AC06): khoá hồ sơ + membership, thu hồi phiên, không nhận lead mới; bàn giao lead/cơ hội/khách/việc mở có lịch sử. */
  app.post("/api/v1/admin/members/:id/offboard", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/:id/offboard", async () => {
      const ctx = req.ctx;
      ctx.require("member.offboard");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const body = zOffboard.parse(req.body ?? {});
      if (id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự khoá tài khoản của chính mình");
      if (body.handover_to_member_id === id) throw new DomainError("VALIDATION_FAILED", "Người nhận bàn giao phải khác người nghỉ", { fieldErrors: { handover_to_member_id: "Không hợp lệ" } });
      const target = (await ctx.q("SELECT m.*, ms.user_id, ms.status AS membership_status FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.id = $1", [id]))[0];
      if (!target) throw new DomainError("NOT_FOUND");
      const to = (await ctx.q("SELECT m.id, m.status, m.display_name, m.team_id, ms.roles, ms.status AS membership_status FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.id = $1", [body.handover_to_member_id]))[0];
      if (!to) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy người nhận bàn giao", { fieldErrors: { handover_to_member_id: "Không hợp lệ" } });
      const onLeave = (await ctx.q("SELECT 1 FROM member_leaves WHERE member_id = $1 AND starts_on <= $2 AND ends_on >= $2", [to.id, ctx.today()])).length > 0;
      if (to.status !== "active" || to.membership_status !== "active" || onLeave) throw new DomainError("MEMBER_INACTIVE", `${to.display_name} đang nghỉ, bị khoá hoặc nghỉ phép; chọn người nhận khác`, { fieldErrors: { handover_to_member_id: "Không nhận được bàn giao" } });
      if (!(to.roles ?? []).some((r: string) => CONTENT_ROLES.has(r))) throw new DomainError("VALIDATION_FAILED", "Người nhận bàn giao cần vai trò bán hàng", { fieldErrors: { handover_to_member_id: "Không có vai trò bán hàng" } });
      const leads = await ctx.q("SELECT id, code, status, accepted_at, team_id, version FROM leads WHERE owner_id = $1 AND status = ANY($2)", [id, OPEN_LEAD]);
      const duty = await ctx.q("SELECT id FROM leads WHERE duty_member_id = $1 AND status = ANY($2)", [id, OPEN_LEAD]);
      const opps = await ctx.q("SELECT id, code, version FROM opportunities WHERE owner_id = $1 AND status = 'open'", [id]);
      const custs = await ctx.q("SELECT id, code FROM customers WHERE owner_id = $1 AND merged_into_id IS NULL", [id]);
      const acts = await ctx.q("SELECT id FROM activities WHERE owner_id = $1 AND status = 'planned'", [id]);
      const now = ctx.nowIso();
      const newStatus = body.mode;
      const reason = `Bàn giao do ${body.mode === "left" ? "nghỉ việc" : "khoá tài khoản"}: ${body.reason}`;
      await ctx.tx(async (q) => {
        await q.query("UPDATE members SET status = $2, accepts_leads = false, left_at = CASE WHEN $2 = 'left' THEN COALESCE(left_at, $3::timestamptz) ELSE left_at END, updated_at = $3, version = version + 1 WHERE id = $1", [id, newStatus, now]);
        await q.query("UPDATE memberships SET status = $2, valid_to = CASE WHEN $2 = 'revoked' THEN COALESCE(valid_to, $4::date) ELSE valid_to END, updated_at = $3, version = version + 1 WHERE member_id = $1", [id, body.mode === "left" ? "revoked" : "suspended", now, ctx.today()]);
        const cal = await teamCalendar(q, to.team_id);
        for (const l of leads) {
          const unaccepted = l.status === "assigned" && !l.accepted_at;
          await q.query(`UPDATE leads SET owner_id = $2, updated_at = $3, version = version + 1${unaccepted ? ", assigned_at = $3, accept_due_at = $4, sla_breached_at = NULL" : ""} WHERE id = $1`, unaccepted ? [l.id, to.id, now, addBusinessMinutes(now, 15, cal)] : [l.id, to.id, now]);
          await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,'handover',$4,$5,$6,NULL,$7,$8)", [newId("loh"), ctx.tenant.id, l.id, id, to.id, clip(reason, 500), ctx.member.id, now]);
          await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: l.id, aggregate_version: Number(l.version) + 1, type: "LeadAssigned", payload: { lead_id: l.id, owner_id: to.id, from_owner_id: id, reason: "handover" } });
        }
        if (duty.length) await q.query("UPDATE leads SET duty_member_id = $2, updated_at = $3 WHERE id = ANY($1)", [duty.map((d) => d.id), to.id, now]);
        for (const o of opps) {
          await q.query("UPDATE opportunities SET owner_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [o.id, to.id, now]);
          await ctx.audit(q, { action: "opportunity.handover", object_type: "opportunity", object_id: o.id, summary: `Bàn giao ${o.code} sang ${to.display_name}`, reason, before: { owner_id: id }, after: { owner_id: to.id } });
          await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: o.id, aggregate_version: Number(o.version) + 1, type: "OpportunityOwnerChanged", payload: { opportunity_id: o.id, owner_id: to.id, from_owner_id: id, reason: "handover" } });
        }
        if (custs.length) {
          await q.query("UPDATE customers SET owner_id = $2, updated_at = $3, version = version + 1 WHERE id = ANY($1)", [custs.map((c) => c.id), to.id, now]);
          for (const c of custs) await ctx.audit(q, { action: "customer.handover", object_type: "customer", object_id: c.id, summary: `Bàn giao khách ${c.code} sang ${to.display_name}`, reason, before: { owner_id: id }, after: { owner_id: to.id } });
        }
        if (acts.length) await q.query("UPDATE activities SET owner_id = $2, updated_at = $3, version = version + 1 WHERE id = ANY($1)", [acts.map((a) => a.id), to.id, now]);
        await ctx.audit(q, { action: body.mode === "left" ? "member.offboarded" : "member.locked", object_type: "member", object_id: id, summary: `${body.mode === "left" ? "Nghỉ việc" : "Khoá tài khoản"} ${target.full_name}: thu hồi phiên, ngừng nhận lead; bàn giao ${leads.length} lead, ${opps.length} cơ hội, ${custs.length} khách, ${acts.length} việc cho ${to.display_name}`, reason: body.reason, before: { status: target.status }, after: { status: newStatus, handover_to: to.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [to.id], kind: "handover", title: `Bạn nhận bàn giao từ ${target.display_name}`, body: `${leads.length} lead, ${opps.length} cơ hội, ${custs.length} khách hàng, ${acts.length} việc`, link: "/workspace", object_type: "member", object_id: id, actor_member_id: ctx.member.id, priority: "high", at: now });
      });
      // Thu hồi phiên trong doanh nghiệp này (bảng hệ thống, ngoài transaction tenant)
      const rev = await deps.db.system.query("UPDATE sessions SET revoked_at = $2, revoked_reason = $3 WHERE user_id = $1 AND revoked_at IS NULL AND (tenant_id = $4 OR tenant_id IS NULL) RETURNING id", [target.user_id, now, body.mode === "left" ? "offboard" : "locked", ctx.tenant.id]);
      if (body.mode === "left") {
        const other = await deps.db.userTx(target.user_id, (q) => q.query("SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND tenant_id <> $2", [target.user_id, ctx.tenant.id]));
        if (!other.rows.length) await deps.db.system.query("UPDATE users SET status = 'disabled' WHERE id = $1", [target.user_id]);
      }
      ctx.emit({ to: [to.id], type: "lead.assigned", data: { ids: leads.map((l) => l.id) } });
      ctx.emit({ to: [to.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { member_id: id, status: newStatus, handover_to: to.id, handed_over: { leads: leads.length, opportunities: opps.length, customers: custs.length, activities: acts.length }, sessions_revoked: rev.rows.length }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Chia sẻ bản ghi (hợp đồng "G7 → chia sẻ", AC20)

  app.get("/api/v1/shares", async (req, reply) => {
    const ctx = req.ctx;
    const q = z.object({ object_type: z.enum(["lead", "customer", "opportunity"]).optional(), object_id: z.string().max(80).optional(), status: z.enum(["active", "all"]).optional() }).parse(req.query ?? {});
    let rows: Record<string, any>[];
    if (q.object_type && q.object_id) {
      await requireObject(ctx, q.object_type, q.object_id, "read");
      rows = await ctx.q("SELECT * FROM record_shares WHERE object_type = $1 AND object_id = $2 ORDER BY granted_at DESC", [q.object_type, q.object_id]);
    } else if (ctx.has("admin.roles") || ctx.has("audit.read")) {
      rows = await ctx.q("SELECT * FROM record_shares ORDER BY granted_at DESC LIMIT 200");
    } else {
      rows = await ctx.q("SELECT * FROM record_shares WHERE granted_by = $1 OR member_id = $1 OR team_id = ANY($2) ORDER BY granted_at DESC LIMIT 200", [ctx.member.id, ctx.teamIds]);
    }
    const now = ctx.nowIso();
    if (q.status === "active") rows = rows.filter((r) => !r.revoked_at && (!r.expires_at || iso(r.expires_at)! > now));
    const people = await membersLite(ctx, rows.flatMap((r) => [r.member_id, r.granted_by, r.revoked_by]));
    const teams = new Map((await ctx.q("SELECT id, name FROM teams")).map((t) => [t.id, t.name]));
    const out = [];
    for (const r of rows) {
      const label = await objectLabel(ctx, r.object_type, r.object_id);
      const state = r.revoked_at ? "revoked" : r.expires_at && iso(r.expires_at)! <= now ? "expired" : "active";
      const canRevoke = state === "active" && (r.granted_by === ctx.member.id || ctx.has("admin.roles") || (label !== null && (await requireObject(ctx, r.object_type, r.object_id, "read")).access === "edit"));
      out.push({
        id: r.id, object_type: r.object_type, object_id: r.object_id, object_label: label, object_readable: label !== null, link: label ? `/${r.object_type === "lead" ? "leads" : r.object_type === "customer" ? "customers" : "opportunities"}/${r.object_id}` : null,
        member: r.member_id ? people.get(r.member_id) ?? null : null, team: r.team_id ? { id: r.team_id, name: teams.get(r.team_id) ?? r.team_id } : null, access: r.access, reason: r.reason,
        granted_by: people.get(r.granted_by) ?? null, granted_at: iso(r.granted_at), expires_at: iso(r.expires_at), revoked_at: iso(r.revoked_at), revoked_by: r.revoked_by ? people.get(r.revoked_by) ?? null : null, state, can_revoke: canRevoke
      });
    }
    return sendOk(reply, out, ctx.meta({ as_of: now, freshness: "fresh" }));
  });

  /** Chia sẻ: người cấp phải có quyền SỬA bản ghi; có lý do, hạn; người nhận thấy ngay (access.ts đọc record_shares mỗi request). */
  app.post("/api/v1/shares", async (req, reply) =>
    withIdempotency(req, reply, "POST /shares", async () => {
      const ctx = req.ctx;
      const body = zShare.parse(req.body ?? {});
      if (!body.member_id === !body.team_id) throw new DomainError("VALIDATION_FAILED", "Chọn một người hoặc một đội nhận chia sẻ", { fieldErrors: { member_id: "Chọn người hoặc đội" } });
      const obj = await requireObject(ctx, body.object_type, body.object_id, "edit");
      if (body.member_id) {
        if (body.member_id === ctx.member.id) throw new DomainError("VALIDATION_FAILED", "Không chia sẻ cho chính mình", { fieldErrors: { member_id: "Không hợp lệ" } });
        const m = (await ctx.q("SELECT m.id, m.status, m.kind FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.id = $1 AND ms.status = 'active'", [body.member_id]))[0];
        if (!m || !["active", "on_leave"].includes(m.status)) throw new DomainError("MEMBER_INACTIVE", "Người nhận đã nghỉ hoặc bị khoá", { fieldErrors: { member_id: "Không nhận được chia sẻ" } });
      }
      if (body.team_id && !(await ctx.q("SELECT 1 FROM teams WHERE id = $1", [body.team_id])).length) throw new DomainError("VALIDATION_FAILED", "Đội không hợp lệ", { fieldErrors: { team_id: "Không hợp lệ" } });
      if (body.expires_at && Date.parse(body.expires_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn chia sẻ phải ở tương lai", { fieldErrors: { expires_at: "Phải sau thời điểm hiện tại" } });
      const existing = (await ctx.q("SELECT id FROM record_shares WHERE object_type = $1 AND object_id = $2 AND COALESCE(member_id, '') = $3 AND COALESCE(team_id, '') = $4 AND access = $5 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $6)", [body.object_type, body.object_id, body.member_id ?? "", body.team_id ?? "", body.access, ctx.nowIso()]))[0];
      if (existing) return { status: 200, body: { data: { id: existing.id, existing: true }, meta: ctx.meta() } };
      const id = newId("rs");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO record_shares (id, tenant_id, object_type, object_id, member_id, team_id, access, reason, granted_by, granted_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [id, ctx.tenant.id, body.object_type, body.object_id, body.member_id ?? null, body.team_id ?? null, body.access, body.reason, ctx.member.id, now, body.expires_at ?? null]);
        await ctx.audit(q, { action: "share.granted", object_type: body.object_type, object_id: body.object_id, summary: `Chia sẻ ${obj.row.code} (${body.access === "edit" ? "được sửa" : "chỉ xem"}) cho ${body.member_id ? "một thành viên" : "một đội"}${body.expires_at ? " có hạn" : ""}`, reason: body.reason, after: { share_id: id, member_id: body.member_id ?? null, team_id: body.team_id ?? null, access: body.access, expires_at: body.expires_at ?? null } });
        if (body.member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.member_id], kind: "share_granted", title: `${ctx.member.display_name} chia sẻ ${obj.row.code} cho bạn`, body: body.reason, link: `/${body.object_type === "lead" ? "leads" : body.object_type === "customer" ? "customers" : "opportunities"}/${body.object_id}`, object_type: body.object_type, object_id: body.object_id, actor_member_id: ctx.member.id, dedupe_key: `share:${id}`, at: now });
      });
      if (body.member_id) ctx.emit({ to: [body.member_id], type: `${body.object_type}.updated`, data: { id: body.object_id } });
      return { status: 201, body: { data: { id, existing: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thu hồi có hiệu lực NGAY ở API, tìm kiếm, export, AI (access.ts đọc record_shares mỗi request). */
  app.post("/api/v1/shares/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /shares/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Ghi lý do (tối thiểu 5 ký tự)").max(300) }).parse(req.body ?? {});
      const s = (await ctx.q("SELECT * FROM record_shares WHERE id = $1", [id]))[0];
      if (!s) throw new DomainError("NOT_FOUND");
      let allowed = s.granted_by === ctx.member.id || ctx.has("admin.roles");
      if (!allowed) {
        const a = s.object_type === "lead" ? await leadAccess(ctx, s.object_id) : s.object_type === "customer" ? await customerAccess(ctx, s.object_id) : await opportunityAccess(ctx, s.object_id);
        if (a.access === "none") throw new DomainError("NOT_FOUND");
        allowed = a.access === "edit";
      }
      if (!allowed) throw new DomainError("SCOPE_DENIED", "Chỉ người cấp, người sửa được bản ghi hoặc quản trị vai trò thu hồi chia sẻ");
      if (s.revoked_at) throw new DomainError("CONFLICT", "Chia sẻ đã được thu hồi trước đó");
      const now = ctx.nowIso();
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE record_shares SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND revoked_at IS NULL RETURNING id", [id, now, ctx.member.id]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "share.revoked", object_type: s.object_type, object_id: s.object_id, summary: "Thu hồi chia sẻ bản ghi (hiệu lực ngay ở API, tìm kiếm, xuất dữ liệu, AI)", reason: body.reason, before: { share_id: id, member_id: s.member_id, team_id: s.team_id, access: s.access } });
        if (s.member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [s.member_id], kind: "share_revoked", title: "Một bản ghi được chia sẻ cho bạn đã bị thu hồi", body: body.reason, link: null, object_type: s.object_type, object_id: s.object_id, actor_member_id: ctx.member.id, dedupe_key: `share_revoked:${id}`, at: now });
        return true;
      });
      if (!ok) throw new DomainError("CONFLICT", "Chia sẻ đã được thu hồi trước đó");
      if (s.member_id) ctx.emit({ to: [s.member_id], type: `${s.object_type}.updated`, data: { id: s.object_id } });
      return { status: 200, body: { data: { id, revoked_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );
}
