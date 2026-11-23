/**
 * G7 · M31 Quản trị thành viên và quyền: danh sách, chi tiết (vai trò, ma trận quyền, phiên đăng nhập), lời mời có hạn dùng,
 * đổi vai trò (xác thực lại + lý do + phiên bản; không gỡ quản trị kỹ thuật cuối cùng), hành động hàng loạt, tạm khoá/mở khoá,
 * nghỉ việc và bàn giao (AC15), phòng ban, khách (hạn ≤ 90 ngày, nhóm chỉ định).
 * memberships và sessions là bảng hệ thống (không RLS): luôn lọc tenant_id.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { DomainError, PERMISSION_MATRIX, ROLES, permissionsForRoles } from "@taki/contracts";
import { fold, newId, searchText } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite } from "../../lib/common";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import { PRIVILEGED_ROLES, ROLE_KEYS, activeItAdmins, isoOrNull, liteMap, shortIp, stateLabel } from "./g7-common";
import { executeOffboard } from "./g7-engine";

const MEMBER_PERMS = ["admin.members", "admin.roles", "member.offboard"] as const;

function roleView(k: string) {
  return { key: k, label: ROLES[k]?.label ?? k, description: ROLES[k]?.description ?? "" };
}

function matrixFor(roles: string[]) {
  const perms = permissionsForRoles(roles);
  const has = (ps: string[]) => ps.some((p) => perms.has(p as any));
  return PERMISSION_MATRIX.map((m) => ({ module: m.module, label: m.label, view: has(m.view), create: has(m.create), edit: has(m.edit), delete: has(m.delete), admin: has(m.admin) }));
}

async function memberRow(ctx: Ctx, id: string) {
  return (await ctx.q<any>(
    `SELECT m.*, d.name AS department_name, ms.id AS membership_id, ms.roles, ms.status AS membership_status, ms.version AS membership_version, ms.valid_from::text AS valid_from, ms.valid_to::text AS valid_to, ms.kind AS membership_kind
     FROM members m LEFT JOIN memberships ms ON ms.member_id = m.id AND ms.tenant_id = $2 LEFT JOIN departments d ON d.id = m.department_id WHERE m.id = $1`,
    [id, ctx.tenant.id]
  ))[0];
}

async function sessionsOf(ctx: Ctx, userId: string | null, currentSessionId?: string) {
  if (!userId) return [];
  const rows = await ctx.q<any>("SELECT id, device_label, platform, ip, created_at, last_seen_at, expires_at, mfa_verified_at, remember FROM sessions WHERE user_id = $1 AND (tenant_id = $2 OR tenant_id IS NULL) AND revoked_at IS NULL AND expires_at > $3 ORDER BY last_seen_at DESC NULLS LAST", [userId, ctx.tenant.id, ctx.nowIso()]);
  return rows.map((s) => ({ id: s.id, device: s.device_label ?? "Thiết bị không rõ", platform: s.platform, ip: shortIp(s.ip), created_at: iso(s.created_at), last_seen_at: isoOrNull(s.last_seen_at), expires_at: iso(s.expires_at), current: s.id === currentSessionId, mfa_verified: Boolean(s.mfa_verified_at) }));
}

function listItem(r: any, lastSeen: Map<string, string>) {
  return {
    id: r.id,
    full_name: r.full_name,
    display_name: r.display_name,
    email: r.email,
    title: r.title,
    employee_code: r.employee_code,
    department_id: r.department_id,
    department_name: r.department_name,
    avatar_color: r.avatar_color,
    avatar_url: r.avatar_url,
    kind: r.kind,
    status: r.status,
    status_label: stateLabel(r.status),
    membership_status: r.membership_status,
    roles: (r.roles ?? []).map(roleView),
    guest_company: r.guest_company,
    guest_expires_at: isoOrNull(r.guest_expires_at),
    last_seen_at: r.user_id ? lastSeen.get(r.user_id) ?? null : null,
    membership_version: r.membership_version,
    member_version: r.version
  };
}

const zRoles = z.array(z.enum(ROLE_KEYS)).min(1).max(6);

/** Kiểm tra bộ vai trò hợp lệ với loại thành viên và không gỡ quản trị kỹ thuật cuối cùng. */
async function assertRoleChange(ctx: Ctx, target: any, roles: string[]) {
  const guest = target.kind === "guest";
  if (guest && (roles.length !== 1 || roles[0] !== "guest")) throw new DomainError("VALIDATION_FAILED", "Khách chỉ có vai trò Khách", { fieldErrors: { roles: "Không hợp lệ" } });
  if (!guest && roles.includes("guest")) throw new DomainError("VALIDATION_FAILED", "Nhân viên không mang vai trò Khách", { fieldErrors: { roles: "Không hợp lệ" } });
  if ((target.roles ?? []).includes("it_admin") && !roles.includes("it_admin") && (await activeItAdmins(ctx, [target.id])) === 0) throw new DomainError("CONFLICT", "Không thể gỡ quản trị kỹ thuật cuối cùng của doanh nghiệp. Cấp vai trò này cho người khác trước.");
}

const zInvite = z.strictObject({
  email: z.string().trim().toLowerCase().email("Email không hợp lệ").max(200),
  full_name: z.string().trim().min(2).max(120),
  roles: zRoles,
  kind: z.enum(["employee", "guest"]),
  department_id: z.string().max(60).nullable().optional(),
  title: z.string().trim().max(120).nullable().optional(),
  guest_expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  conversation_ids: z.array(z.string().max(80)).max(20).optional()
});

export async function registerAdminRoutes(app: FastifyInstance, _deps: ServerDeps) {
  // ---------------------------------------------------------------- Danh sách và chi tiết
  app.get("/api/v1/admin/members", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...MEMBER_PERMS);
    const qy = z.object({ q: z.string().max(100).optional(), department_id: z.string().max(60).optional(), role: z.string().max(40).optional(), status: z.string().max(20).optional(), kind: z.enum(["employee", "guest"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [ctx.tenant.id];
    let where = "TRUE";
    if (qy.q?.trim()) { params.push(`%${fold(qy.q)}%`); where += ` AND m.search_text LIKE $${params.length}`; }
    if (qy.department_id) { params.push(qy.department_id); where += ` AND m.department_id = $${params.length}`; }
    if (qy.role) { params.push(qy.role); where += ` AND $${params.length} = ANY(ms.roles)`; }
    if (qy.status && qy.status !== "all") { params.push(qy.status); where += ` AND m.status = $${params.length}`; }
    else if (!qy.status) where += " AND m.status <> 'offboarded'";
    if (qy.kind) { params.push(qy.kind); where += ` AND m.kind = $${params.length}`; }
    const rows = await ctx.q<any>(
      `SELECT m.*, d.name AS department_name, d.code AS department_code, ms.roles, ms.status AS membership_status, ms.version AS membership_version
       FROM members m LEFT JOIN memberships ms ON ms.member_id = m.id AND ms.tenant_id = $1 LEFT JOIN departments d ON d.id = m.department_id
       WHERE ${where} ORDER BY m.kind, d.code NULLS LAST, m.full_name`,
      params
    );
    const seen = await ctx.q<{ user_id: string; last: Date }>("SELECT user_id, max(last_seen_at) AS last FROM sessions WHERE tenant_id = $1 GROUP BY user_id", [ctx.tenant.id]);
    const lastSeen = new Map(seen.map((s) => [s.user_id, iso(s.last)!]));
    const { items, page } = pageOf(rows, qy.cursor, qy.limit ?? 50, `adm:${JSON.stringify({ ...qy, cursor: undefined, limit: undefined })}`);
    const counts = (await ctx.q<{ employees: number; guests: number; offboarded: number; suspended: number }>(
      "SELECT count(*) FILTER (WHERE kind = 'employee' AND status <> 'offboarded')::int AS employees, count(*) FILTER (WHERE kind = 'guest' AND status <> 'offboarded')::int AS guests, count(*) FILTER (WHERE status = 'offboarded')::int AS offboarded, count(*) FILTER (WHERE status = 'suspended')::int AS suspended FROM members"
    ))[0];
    const deps = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM departments"))[0].n;
    const invites = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM invitations WHERE status = 'pending' AND expires_at > $1", [ctx.nowIso()]))[0].n;
    return sendOk(reply, { items: items.map((r) => listItem(r, lastSeen)), counts: { members: counts.employees, guests: counts.guests, offboarded: counts.offboarded, suspended: counts.suspended, departments: deps, roles: ROLE_KEYS.length, invitations_pending: invites }, can: { members: ctx.has("admin.members"), roles: ctx.has("admin.roles"), offboard: ctx.has("member.offboard") } }, ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  app.get("/api/v1/admin/members/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...MEMBER_PERMS);
    const { id } = req.params as { id: string };
    const r = await memberRow(ctx, id);
    if (!r) throw new DomainError("NOT_FOUND");
    const people = await liteMap(ctx, [r.manager_id]);
    const roles: string[] = r.roles ?? [];
    const sessions = await sessionsOf(ctx, r.user_id, ctx.session.id);
    const cases = await ctx.q<any>("SELECT id, status, effective_at, created_at FROM offboarding_cases WHERE member_id = $1 ORDER BY created_at DESC LIMIT 3", [id]);
    const guestConvs = r.kind === "guest" ? await ctx.q<{ id: string; name: string | null }>("SELECT c.id, c.name FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.member_id = $1 AND cm.left_at IS NULL", [id]) : [];
    const history = await ctx.q<any>("SELECT id, action, summary, reason, actor_name, occurred_at FROM audit_events WHERE object_type = 'member' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 10", [id]);
    return sendOk(reply, {
      ...listItem(r, new Map()),
      phone_ext: r.phone_ext,
      work_location: r.work_location,
      work_hours: r.work_hours,
      timezone: r.timezone,
      joined_at: r.joined_at ? String(r.joined_at instanceof Date ? r.joined_at.toISOString() : r.joined_at).slice(0, 10) : null,
      offboarded_at: isoOrNull(r.offboarded_at),
      manager: lite(people, r.manager_id),
      valid_from: r.valid_from,
      valid_to: r.valid_to,
      permission_matrix: matrixFor(roles),
      permissions: [...permissionsForRoles(roles)],
      sessions,
      offboarding: cases.map((c) => ({ id: c.id, status: c.status, effective_at: iso(c.effective_at), created_at: iso(c.created_at) })),
      guest_conversations: guestConvs,
      history: history.map((h) => ({ id: h.id, action: h.action, summary: h.summary, reason: h.reason, actor_name: h.actor_name, at: iso(h.occurred_at) })),
      is_self: id === ctx.member.id
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/admin/roles", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...MEMBER_PERMS);
    const counts = await ctx.q<{ role: string; n: number }>("SELECT unnest(roles) AS role, count(*)::int AS n FROM memberships WHERE tenant_id = $1 AND status = 'active' GROUP BY 1", [ctx.tenant.id]);
    return sendOk(reply, ROLE_KEYS.map((k) => ({ ...roleView(k), privileged: PRIVILEGED_ROLES.has(k), member_count: counts.find((c) => c.role === k)?.n ?? 0, permissions: ROLES[k].permissions, matrix: matrixFor([k]) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Nhóm cho phép khách (chọn nhóm chỉ định khi mời khách). Chỉ tên nhóm, không có nội dung. */
  app.get("/api/v1/admin/guest-conversations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("admin.members");
    const rows = await ctx.q<{ id: string; name: string | null; kind: string }>("SELECT id, name, kind FROM conversations WHERE allow_guests AND status = 'active' AND kind <> 'dm' ORDER BY name");
    return sendOk(reply, rows, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ---------------------------------------------------------------- Lời mời
  app.get("/api/v1/admin/invitations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.members", "admin.roles");
    const rows = await ctx.q<any>("SELECT i.*, d.name AS department_name FROM invitations i LEFT JOIN departments d ON d.id = i.department_id ORDER BY i.created_at DESC LIMIT 200");
    const people = await liteMap(ctx, rows.map((r) => r.invited_by));
    const now = ctx.nowIso();
    return sendOk(reply, rows.map((r) => ({ id: r.id, email: r.email, full_name: r.full_name, roles: r.roles.map(roleView), kind: r.kind, department_id: r.department_id, department_name: r.department_name, title: r.title, conversation_ids: r.conversation_ids, guest_expires_at: isoOrNull(r.guest_expires_at), status: r.status === "pending" && iso(r.expires_at)! <= now ? "expired" : r.status, invited_by: lite(people, r.invited_by), expires_at: iso(r.expires_at), created_at: iso(r.created_at) })), ctx.meta({ as_of: now }));
  });

  app.post("/api/v1/admin/invitations", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/invitations", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const body = zInvite.parse(req.body ?? {});
      const privileged = body.roles.filter((r) => PRIVILEGED_ROLES.has(r));
      if (privileged.length) {
        ctx.require("admin.roles");
        ctx.requireStepUp();
      }
      const fe: Record<string, string> = {};
      if (body.kind === "guest") {
        if (body.roles.length !== 1 || body.roles[0] !== "guest") fe.roles = "Khách chỉ có vai trò Khách";
        if (!body.guest_expires_at) fe.guest_expires_at = "Khách bắt buộc có ngày hết hạn";
        else {
          const ms = Date.parse(body.guest_expires_at) - ctx.now().getTime();
          if (ms <= 0) fe.guest_expires_at = "Ngày hết hạn phải ở tương lai";
          else if (ms > 90 * 86_400_000) fe.guest_expires_at = "Tối đa 90 ngày kể từ hôm nay";
        }
        if (!body.conversation_ids?.length) fe.conversation_ids = "Khách chỉ vào nhóm được chỉ định: chọn ít nhất một nhóm";
      } else {
        if (body.roles.includes("guest")) fe.roles = "Nhân viên không mang vai trò Khách";
        if (!body.department_id) fe.department_id = "Chọn phòng ban";
      }
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", Object.values(fe)[0], { fieldErrors: fe });
      if (body.department_id && !(await ctx.q("SELECT 1 FROM departments WHERE id = $1", [body.department_id])).length) throw new DomainError("VALIDATION_FAILED", "Phòng ban không tồn tại", { fieldErrors: { department_id: "Không hợp lệ" } });
      if (body.conversation_ids?.length) {
        const convs = await ctx.q<{ id: string; allow_guests: boolean; kind: string }>("SELECT id, allow_guests, kind FROM conversations WHERE id = ANY($1)", [body.conversation_ids]);
        if (convs.length !== body.conversation_ids.length) throw new DomainError("VALIDATION_FAILED", "Có nhóm không tồn tại", { fieldErrors: { conversation_ids: "Không hợp lệ" } });
        if (body.kind === "guest" && convs.some((c) => !c.allow_guests)) throw new DomainError("VALIDATION_FAILED", "Có nhóm chưa cho phép khách tham gia", { fieldErrors: { conversation_ids: "Nhóm chưa bật cho phép khách" } });
      }
      if ((await ctx.q("SELECT 1 FROM members WHERE lower(email) = $1 AND status <> 'offboarded'", [body.email])).length) throw new DomainError("CONFLICT", "Email này đã là thành viên của doanh nghiệp");
      if ((await ctx.q("SELECT 1 FROM invitations WHERE lower(email) = $1 AND status = 'pending' AND expires_at > $2", [body.email, ctx.nowIso()])).length) throw new DomainError("CONFLICT", "Đã có lời mời đang chờ cho email này");
      const id = newId("inv");
      const now = ctx.nowIso();
      const expires = new Date(ctx.now().getTime() + 7 * 86_400_000).toISOString();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO invitations (id, tenant_id, email, full_name, roles, kind, department_id, title, conversation_ids, guest_expires_at, token_hash, status, invited_by, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12,$13,$14)", [id, ctx.tenant.id, body.email, body.full_name, body.roles, body.kind, body.department_id ?? null, body.title ?? null, body.conversation_ids ?? [], body.guest_expires_at ?? null, sha256(randomBytes(24).toString("hex")), ctx.member.id, expires, now]);
        await ctx.audit(q, { action: "invitation.created", object_type: "invitation", object_id: id, summary: `Mời ${body.full_name} (${body.kind === "guest" ? "khách" : "nhân viên"}; ${body.roles.map((r) => ROLES[r]?.label ?? r).join(", ")})`, after: { roles: body.roles, kind: body.kind, department_id: body.department_id ?? null, guest_expires_at: body.guest_expires_at ?? null } });
      });
      return { status: 201, body: { data: { id, email: body.email, full_name: body.full_name, roles: body.roles.map(roleView), kind: body.kind, status: "pending", expires_at: expires, delivery_note: ctx.config.appMode === "demo" ? "Bản demo không gửi email; lời mời có hạn dùng 7 ngày" : "Đã gửi email mời; hạn dùng 7 ngày" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.delete("/api/v1/admin/invitations/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /admin/invitations/:id", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const { id } = req.params as { id: string };
      const inv = (await ctx.q<any>("SELECT * FROM invitations WHERE id = $1", [id]))[0];
      if (!inv) throw new DomainError("NOT_FOUND");
      if (inv.status !== "pending") return { status: 200, body: { data: { id, status: inv.status, already: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE invitations SET status = 'revoked' WHERE id = $1", [id]);
        await ctx.audit(q, { action: "invitation.revoked", object_type: "invitation", object_id: id, summary: `Thu hồi lời mời ${inv.full_name ?? inv.email}` });
      });
      return { status: 200, body: { data: { id, status: "revoked", already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Vai trò
  app.patch("/api/v1/admin/members/:id/roles", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /admin/members/:id/roles", async () => {
      const ctx = req.ctx;
      ctx.require("admin.roles");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ roles: zRoles, reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), expected_version: z.number().int() }).parse(req.body ?? {});
      const t = await memberRow(ctx, id);
      if (!t || !t.membership_id) throw new DomainError("NOT_FOUND");
      if (t.status === "offboarded") throw new DomainError("MEMBER_INACTIVE", "Thành viên đã nghỉ việc");
      assertVersion(t.membership_version, body.expected_version, "Vai trò");
      const roles = [...new Set(body.roles)];
      await assertRoleChange(ctx, t, roles);
      const version = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE memberships SET roles = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND tenant_id = $2 AND version = $5 RETURNING version", [t.membership_id, ctx.tenant.id, roles, ctx.nowIso(), body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Vai trò vừa được người khác sửa", { currentVersion: t.membership_version });
        await ctx.audit(q, { action: "member.roles_changed", object_type: "member", object_id: id, summary: `Đổi vai trò ${t.full_name}: ${(t.roles ?? []).map((r: string) => ROLES[r]?.label ?? r).join(", ")} → ${roles.map((r) => ROLES[r]?.label ?? r).join(", ")}`, reason: body.reason, before: { roles: t.roles }, after: { roles } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [id], category: "system", kind: "member.roles_changed", title: "Vai trò của bạn trong doanh nghiệp đã thay đổi", body: roles.map((r) => ROLES[r]?.label ?? r).join(", "), link: "/me", object_type: "member", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `roles:${id}:${ctx.nowIso()}`, at: ctx.nowIso() });
        return u.rows[0].version;
      });
      return { status: 200, body: { data: { id, roles: roles.map(roleView), membership_version: version, permission_matrix: matrixFor(roles) }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/members/bulk", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/bulk", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ member_ids: z.array(z.string().max(80)).min(1).max(100), action: z.enum(["change_role", "move_department", "suspend"]), roles: zRoles.optional(), department_id: z.string().max(60).optional(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      if (body.action === "change_role") { ctx.require("admin.roles"); ctx.requireStepUp(); if (!body.roles) throw new DomainError("VALIDATION_FAILED", "Chọn vai trò", { fieldErrors: { roles: "Bắt buộc" } }); }
      else ctx.require("admin.members");
      if (body.action === "move_department") {
        if (!body.department_id || !(await ctx.q("SELECT 1 FROM departments WHERE id = $1", [body.department_id])).length) throw new DomainError("VALIDATION_FAILED", "Chọn phòng ban hợp lệ", { fieldErrors: { department_id: "Không hợp lệ" } });
      }
      const results: { id: string; ok: boolean; error: string | null }[] = [];
      for (const id of [...new Set(body.member_ids)]) {
        try {
          const t = await memberRow(ctx, id);
          if (!t || !t.membership_id) throw new DomainError("NOT_FOUND", "Không có thành viên");
          if (t.status === "offboarded") throw new DomainError("MEMBER_INACTIVE", "Đã nghỉ việc");
          if (body.action === "change_role") {
            const roles = [...new Set(body.roles!)];
            await assertRoleChange(ctx, t, roles);
            await ctx.tx(async (q) => {
              await q.query("UPDATE memberships SET roles = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND tenant_id = $2", [t.membership_id, ctx.tenant.id, roles, ctx.nowIso()]);
              await ctx.audit(q, { action: "member.roles_changed", object_type: "member", object_id: id, summary: `Đổi vai trò hàng loạt ${t.full_name} → ${roles.map((r) => ROLES[r]?.label ?? r).join(", ")}`, reason: body.reason, before: { roles: t.roles }, after: { roles } });
            });
          } else if (body.action === "move_department") {
            if (t.kind === "guest") throw new DomainError("VALIDATION_FAILED", "Khách không thuộc phòng ban");
            await ctx.tx(async (q) => {
              await q.query("UPDATE members SET department_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, body.department_id, ctx.nowIso()]);
              await ctx.audit(q, { action: "member.moved", object_type: "member", object_id: id, summary: `Chuyển ${t.full_name} sang phòng ban ${body.department_id}`, reason: body.reason, before: { department_id: t.department_id }, after: { department_id: body.department_id } });
            });
          } else {
            await suspend(ctx, t, body.reason);
          }
          results.push({ id, ok: true, error: null });
        } catch (e) {
          results.push({ id, ok: false, error: e instanceof DomainError ? e.message : "Lỗi hệ thống" });
        }
      }
      return { status: 200, body: { data: { results, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }, meta: ctx.meta() } };
    }, { required: true })
  );

  async function suspend(ctx: Ctx, t: any, reason: string) {
    if (t.id === ctx.member.id) throw new DomainError("CONFLICT", "Không tự khoá tài khoản của mình");
    if (t.status !== "active") throw new DomainError("CONFLICT", `Thành viên đang ở trạng thái ${stateLabel(t.status)}`);
    if ((t.roles ?? []).includes("it_admin") && (await activeItAdmins(ctx, [t.id])) === 0) throw new DomainError("CONFLICT", "Không thể khoá quản trị kỹ thuật cuối cùng");
    await ctx.tx(async (q) => {
      await q.query("UPDATE memberships SET status = 'suspended', updated_at = $3, version = version + 1 WHERE member_id = $1 AND tenant_id = $2", [t.id, ctx.tenant.id, ctx.nowIso()]);
      await q.query("UPDATE members SET status = 'suspended', presence = 'offline', updated_at = $2, version = version + 1 WHERE id = $1", [t.id, ctx.nowIso()]);
      const s = t.user_id ? (await q.query("UPDATE sessions SET revoked_at = $3, revoked_reason = 'suspended' WHERE user_id = $1 AND (tenant_id = $2 OR tenant_id IS NULL) AND revoked_at IS NULL RETURNING id", [t.user_id, ctx.tenant.id, ctx.nowIso()])).rows.length : 0;
      await ctx.audit(q, { action: "member.suspended", object_type: "member", object_id: t.id, summary: `Tạm khoá ${t.full_name}; thu hồi ${s} phiên`, reason });
    });
  }

  app.post("/api/v1/admin/members/:id/suspend", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/:id/suspend", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const t = await memberRow(ctx, id);
      if (!t || !t.membership_id) throw new DomainError("NOT_FOUND");
      await suspend(ctx, t, body.reason);
      return { status: 200, body: { data: { id, status: "suspended" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/members/:id/reactivate", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/:id/reactivate", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const t = await memberRow(ctx, id);
      if (!t || !t.membership_id) throw new DomainError("NOT_FOUND");
      if (t.status !== "suspended") throw new DomainError("CONFLICT", t.status === "offboarded" ? "Thành viên đã nghỉ việc: mời lại bằng lời mời mới" : "Thành viên không ở trạng thái tạm khoá");
      await ctx.tx(async (q) => {
        await q.query("UPDATE memberships SET status = 'active', updated_at = $3, version = version + 1 WHERE member_id = $1 AND tenant_id = $2", [id, ctx.tenant.id, ctx.nowIso()]);
        await q.query("UPDATE members SET status = 'active', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "member.reactivated", object_type: "member", object_id: id, summary: `Mở khoá ${t.full_name}`, reason: body.reason });
      });
      return { status: 200, body: { data: { id, status: "active" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/members/:id/guest-expiry", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/:id/guest-expiry", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ guest_expires_at: z.string().datetime({ offset: true }), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const t = await memberRow(ctx, id);
      if (!t || t.kind !== "guest") throw new DomainError("NOT_FOUND");
      const ms = Date.parse(body.guest_expires_at) - ctx.now().getTime();
      if (ms <= 0 || ms > 90 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Hạn khách từ hôm nay đến tối đa 90 ngày", { fieldErrors: { guest_expires_at: "Không hợp lệ" } });
      const validTo = new Date(Date.parse(body.guest_expires_at) + 86_400_000).toISOString().slice(0, 10);
      await ctx.tx(async (q) => {
        await q.query("UPDATE members SET guest_expires_at = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, body.guest_expires_at, ctx.nowIso()]);
        await q.query("UPDATE memberships SET valid_to = $3, updated_at = $4, version = version + 1 WHERE member_id = $1 AND tenant_id = $2", [id, ctx.tenant.id, validTo, ctx.nowIso()]);
        await ctx.audit(q, { action: "member.guest_extended", object_type: "member", object_id: id, summary: `Đổi hạn khách ${t.full_name} thành ${body.guest_expires_at.slice(0, 10)}`, reason: body.reason, before: { guest_expires_at: isoOrNull(t.guest_expires_at) }, after: { guest_expires_at: body.guest_expires_at } });
      });
      return { status: 200, body: { data: { id, guest_expires_at: body.guest_expires_at }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Nghỉ việc và bàn giao (AC15)
  app.post("/api/v1/admin/members/:id/offboard", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/members/:id/offboard", async () => {
      const ctx = req.ctx;
      ctx.require("member.offboard");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ effective_at: z.string().datetime({ offset: true }).optional(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), default_handover_member_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      const t = await memberRow(ctx, id);
      if (!t || !t.membership_id) throw new DomainError("NOT_FOUND");
      if (id === ctx.member.id) throw new DomainError("CONFLICT", "Không tự làm thủ tục nghỉ việc cho chính mình");
      if (t.status === "offboarded") throw new DomainError("CONFLICT", "Thành viên đã nghỉ việc");
      if ((await ctx.q("SELECT 1 FROM offboarding_cases WHERE member_id = $1 AND status = 'in_progress'", [id])).length) throw new DomainError("CONFLICT", "Đã có hồ sơ nghỉ việc đang xử lý cho thành viên này");
      if ((t.roles ?? []).includes("it_admin") && (await activeItAdmins(ctx, [id])) === 0) throw new DomainError("CONFLICT", "Không thể cho nghỉ quản trị kỹ thuật cuối cùng; cấp vai trò cho người khác trước");
      if (body.default_handover_member_id) {
        const h = (await ctx.q<{ status: string; kind: string }>("SELECT status, kind FROM members WHERE id = $1", [body.default_handover_member_id]))[0];
        if (!h || h.status !== "active" || h.kind !== "employee" || body.default_handover_member_id === id) throw new DomainError("MEMBER_INACTIVE", "Người nhận bàn giao phải là nhân viên đang làm việc");
      }
      const effective = body.effective_at ?? ctx.nowIso();
      const immediate = Date.parse(effective) <= ctx.now().getTime();
      const caseId = newId("off");
      const result = await ctx.tx(async (q) => {
        await q.query("INSERT INTO offboarding_cases (id, tenant_id, member_id, initiated_by, effective_at, reason, default_handover_member_id, status, steps, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'in_progress','[]'::jsonb,$8,1)", [caseId, ctx.tenant.id, id, ctx.member.id, effective, body.reason, body.default_handover_member_id ?? null, ctx.nowIso()]);
        if (!immediate) {
          await ctx.audit(q, { action: "member.offboard_scheduled", object_type: "member", object_id: id, summary: `Lên lịch nghỉ việc ${t.full_name} từ ${effective.slice(0, 10)}`, reason: body.reason });
          return null;
        }
        const r = await executeOffboard(q, { tenantId: ctx.tenant.id, caseId, memberId: id, actorId: ctx.member.id, actorName: ctx.member.full_name, defaultTo: body.default_handover_member_id ?? null, reason: body.reason, now: ctx.nowIso(), traceId: ctx.traceId });
        await ctx.outbox(q, { aggregate_type: "member", aggregate_id: id, type: "member.offboarded", payload: { member_id: id, case_id: caseId } });
        return r;
      });
      return { status: 201, body: { data: { case_id: caseId, deferred: !immediate, effective_at: effective, ...(result ?? { status: "in_progress", steps: [], items: 0, sessions: 0, scheduled_stopped: 0 }) }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/admin/offboarding", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...MEMBER_PERMS);
    const rows = await ctx.q<any>("SELECT c.*, (SELECT count(*)::int FROM handover_items h WHERE h.case_id = c.id AND h.status = 'pending') AS pending FROM offboarding_cases c ORDER BY c.created_at DESC LIMIT 50");
    const people = await liteMap(ctx, rows.flatMap((r) => [r.member_id, r.initiated_by]));
    return sendOk(reply, rows.map((r) => ({ id: r.id, member: lite(people, r.member_id), initiated_by: lite(people, r.initiated_by), status: r.status, effective_at: iso(r.effective_at), pending_items: r.pending, created_at: iso(r.created_at), completed_at: isoOrNull(r.completed_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/admin/offboarding/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...MEMBER_PERMS);
    const { id } = req.params as { id: string };
    const c = (await ctx.q<any>("SELECT * FROM offboarding_cases WHERE id = $1", [id]))[0];
    if (!c) throw new DomainError("NOT_FOUND");
    const items = await ctx.q<any>("SELECT * FROM handover_items WHERE case_id = $1 ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, object_type, title", [id]);
    const people = await liteMap(ctx, [c.member_id, c.initiated_by, c.default_handover_member_id, ...items.map((i) => i.to_member_id), ...items.map((i) => i.done_by)]);
    const exists = async (type: string, oid: string) => {
      const table = ({ task: "tasks", conversation: "conversations", document: "documents", project: "projects", scheduled_message: "scheduled_messages", approval: "approval_requests", meeting: "meetings" } as Record<string, string>)[type];
      return table ? (await ctx.q(`SELECT 1 FROM ${table} WHERE id = $1`, [oid])).length > 0 : false;
    };
    const views = [];
    for (const i of items) {
      const ok = await exists(i.object_type, i.object_id);
      const link = ok ? ({ task: `/tasks/${i.object_id}`, conversation: `/chat/${i.object_id}`, document: `/documents/${i.object_id}`, project: `/projects/${i.object_id}`, approval: `/approvals?id=${i.object_id}` } as Record<string, string>)[i.object_type] ?? null : null;
      views.push({ id: i.id, object_type: i.object_type, object_id: i.object_id, title: i.title, role: i.role, to_member: lite(people, i.to_member_id), status: i.status, status_label: { pending: "Chờ bàn giao", transferred: "Đã chuyển", stopped: "Đã dừng", kept: "Giữ nguyên" }[i.status as string] ?? i.status, done_at: isoOrNull(i.done_at), done_by: lite(people, i.done_by), note: i.note, object_exists: ok, link, can_transfer: i.status === "pending" && i.object_type !== "scheduled_message" });
    }
    return sendOk(reply, { id: c.id, member: lite(people, c.member_id), initiated_by: lite(people, c.initiated_by), default_handover: lite(people, c.default_handover_member_id), reason: c.reason, status: c.status, effective_at: iso(c.effective_at), steps: c.steps, items: views, created_at: iso(c.created_at), completed_at: isoOrNull(c.completed_at), version: c.version }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/admin/handover/:id", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/handover/:id", async () => {
      const ctx = req.ctx;
      ctx.require("member.offboard");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ to_member_id: z.string().max(80).nullable().optional(), action: z.enum(["transfer", "stop", "keep"]).optional(), note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const action = body.action ?? (body.to_member_id ? "transfer" : null);
      if (!action) throw new DomainError("VALIDATION_FAILED", "Chọn người nhận hoặc hành động", { fieldErrors: { to_member_id: "Bắt buộc khi chuyển giao" } });
      const it = (await ctx.q<any>("SELECT h.*, c.member_id AS leaver_id FROM handover_items h JOIN offboarding_cases c ON c.id = h.case_id WHERE h.id = $1", [id]))[0];
      if (!it) throw new DomainError("NOT_FOUND");
      if (it.status !== "pending") return { status: 200, body: { data: { id, status: it.status, already: true }, meta: ctx.meta() } };
      let to: string | null = null;
      if (action === "transfer") {
        to = body.to_member_id ?? it.to_member_id;
        if (!to) throw new DomainError("VALIDATION_FAILED", "Chọn người nhận bàn giao", { fieldErrors: { to_member_id: "Bắt buộc" } });
        const m = (await ctx.q<{ status: string; kind: string }>("SELECT status, kind FROM members WHERE id = $1", [to]))[0];
        if (!m || m.status !== "active" || m.kind !== "employee") throw new DomainError("MEMBER_INACTIVE", "Người nhận bàn giao phải là nhân viên đang làm việc");
        if (it.object_type === "scheduled_message") throw new DomainError("VALIDATION_FAILED", "Tin hẹn giờ không chuyển người gửi; chọn Dừng hoặc Giữ nguyên");
      }
      const conv = it.object_type === "conversation" && action === "transfer" ? (await ctx.q<any>("SELECT id, history_policy, last_seq::int AS last_seq FROM conversations WHERE id = $1", [it.object_id]))[0] : null;
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        if (action === "transfer") {
          switch (it.object_type) {
            case "task":
              if (it.role === "reviewer") await q.query("UPDATE tasks SET reviewer_member_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [it.object_id, to, now]);
              else await q.query("UPDATE tasks SET assignee_member_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [it.object_id, to, now]);
              await q.query("INSERT INTO task_events (id, tenant_id, task_id, actor_member_id, action, from_status, to_status, reason, data, created_at) VALUES ($1,$2,$3,$4,'handover',NULL,NULL,$5,$6,$7)", [newId("tev"), ctx.tenant.id, it.object_id, ctx.member.id, "Bàn giao do nghỉ việc", JSON.stringify({ from: it.leaver_id, to, role: it.role ?? "assignee" }), now]);
              await notify(q, { tenant_id: ctx.tenant.id, member_ids: [to!], category: "task", kind: "task.handover", title: "Bạn nhận bàn giao một công việc", body: it.title, link: `/tasks/${it.object_id}`, object_type: "task", object_id: it.object_id, actor_member_id: ctx.member.id, dedupe_key: `handover:${it.id}`, at: now });
              break;
            case "conversation": {
              await q.query("UPDATE conversations SET owner_member_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [it.object_id, to, now]);
              const r = await q.query("UPDATE conversation_members SET role = 'owner' WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL RETURNING id", [it.object_id, to]);
              if (!r.rows.length) await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,'owner',$5,$6) ON CONFLICT (conversation_id, member_id) DO UPDATE SET role = 'owner', left_at = NULL, joined_at = $5", [newId("cm"), ctx.tenant.id, it.object_id, to, now, conv?.history_policy === "full" ? 1 : (conv?.last_seq ?? 0) + 1]);
              await q.query("UPDATE conversation_members SET role = 'member', left_at = COALESCE(left_at, $3) WHERE conversation_id = $1 AND member_id = $2", [it.object_id, it.leaver_id, now]);
              await notify(q, { tenant_id: ctx.tenant.id, member_ids: [to!], category: "system", kind: "conversation.handover", title: "Bạn trở thành chủ sở hữu một nhóm", body: it.title, link: `/chat/${it.object_id}`, object_type: "conversation", object_id: it.object_id, actor_member_id: ctx.member.id, dedupe_key: `handover:${it.id}`, at: now });
              break;
            }
            case "document":
              await q.query("UPDATE documents SET owner_member_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [it.object_id, to, now]);
              break;
            case "project":
              await q.query("UPDATE projects SET owner_member_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [it.object_id, to, now]);
              await q.query("INSERT INTO project_members (tenant_id, project_id, member_id, role, added_at) VALUES ($1,$2,$3,'manager',$4) ON CONFLICT (project_id, member_id) DO UPDATE SET role = 'manager'", [ctx.tenant.id, it.object_id, to, now]);
              break;
            case "approval":
              await q.query("UPDATE approval_requests SET approver_member_ids = array_replace(approver_member_ids, $2, $3), updated_at = $4 WHERE id = $1", [it.object_id, it.leaver_id, to, now]);
              break;
          }
        } else if (action === "stop") {
          switch (it.object_type) {
            case "task":
              if (it.role !== "reviewer") {
                await q.query("UPDATE tasks SET status = 'cancelled', cancelled_at = $2, updated_at = $2, version = version + 1 WHERE id = $1 AND status NOT IN ('done','cancelled')", [it.object_id, now]);
                await q.query("INSERT INTO task_events (id, tenant_id, task_id, actor_member_id, action, from_status, to_status, reason, data, created_at) VALUES ($1,$2,$3,$4,'cancel',NULL,'cancelled',$5,NULL,$6)", [newId("tev"), ctx.tenant.id, it.object_id, ctx.member.id, "Dừng khi bàn giao nghỉ việc", now]);
              }
              break;
            case "conversation":
              await q.query("UPDATE conversations SET status = 'archived', archived_at = $2, updated_at = $2, version = version + 1 WHERE id = $1", [it.object_id, now]);
              break;
            case "document":
              await q.query("UPDATE documents SET status = 'archived', updated_at = $2, version = version + 1 WHERE id = $1", [it.object_id, now]);
              break;
            case "project":
              await q.query("UPDATE projects SET status = 'archived', updated_at = $2, version = version + 1 WHERE id = $1", [it.object_id, now]);
              break;
            case "scheduled_message":
              await q.query("UPDATE scheduled_messages SET status = 'stopped', stop_reason = COALESCE(stop_reason, 'Dừng khi bàn giao nghỉ việc'), updated_at = $2 WHERE id = $1 AND status = 'scheduled'", [it.object_id, now]);
              break;
            case "approval":
              await q.query("UPDATE approval_requests SET approver_member_ids = array_remove(approver_member_ids, $2), updated_at = $3 WHERE id = $1 AND array_length(approver_member_ids, 1) > 1", [it.object_id, it.leaver_id, now]);
              break;
          }
        }
        const status = action === "transfer" ? "transferred" : action === "stop" ? "stopped" : "kept";
        await q.query("UPDATE handover_items SET status = $2, to_member_id = $3, done_at = $4, done_by = $5, note = COALESCE($6, note) WHERE id = $1", [id, status, to, now, ctx.member.id, body.note ?? null]);
        const left = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM handover_items WHERE case_id = $1 AND status = 'pending'", [it.case_id])).rows[0].n;
        if (!left) await q.query("UPDATE offboarding_cases SET status = 'completed', completed_at = $2, steps = (SELECT jsonb_agg(CASE WHEN s->>'key' = 'handover' THEN jsonb_set(s, '{status}', '\"done\"') ELSE s END) FROM jsonb_array_elements(steps) s), version = version + 1 WHERE id = $1", [it.case_id, now]);
        await ctx.audit(q, { action: "handover.resolved", object_type: it.object_type, object_id: it.object_id, summary: `${{ transfer: "Chuyển giao", stop: "Dừng", keep: "Giữ nguyên" }[action]}: ${it.title}`, reason: body.note ?? null, after: { to_member_id: to, case_id: it.case_id } });
      });
      return { status: 200, body: { data: { id, status: action === "transfer" ? "transferred" : action === "stop" ? "stopped" : "kept", to_member_id: to }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Phiên đăng nhập
  app.get("/api/v1/admin/members/:id/sessions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("admin.members");
    const { id } = req.params as { id: string };
    const t = await memberRow(ctx, id);
    if (!t) throw new DomainError("NOT_FOUND");
    return sendOk(reply, await sessionsOf(ctx, t.user_id, ctx.session.id), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/admin/sessions/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/sessions/:id/revoke", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const s = (await ctx.q<{ id: string; user_id: string; tenant_id: string | null; revoked_at: Date | null; device_label: string | null }>("SELECT id, user_id, tenant_id, revoked_at, device_label FROM sessions WHERE id = $1", [id]))[0];
      const owner = s ? (await ctx.q<{ member_id: string }>("SELECT member_id FROM memberships WHERE tenant_id = $1 AND user_id = $2", [ctx.tenant.id, s.user_id]))[0] : null;
      if (!s || !owner || (s.tenant_id && s.tenant_id !== ctx.tenant.id)) throw new DomainError("NOT_FOUND");
      if (s.revoked_at) return { status: 200, body: { data: { id, revoked: true, already: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE sessions SET revoked_at = $2, revoked_reason = 'admin' WHERE id = $1 AND revoked_at IS NULL", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "session.revoked", object_type: "member", object_id: owner.member_id, summary: `Thu hồi phiên ${s.device_label ?? id}`, reason: body.reason ?? null });
      });
      return { status: 200, body: { data: { id, revoked: true, already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Phòng ban
  app.get("/api/v1/admin/departments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...MEMBER_PERMS, "directory.manage");
    const rows = await ctx.q<any>("SELECT d.*, (SELECT count(*)::int FROM members m WHERE m.department_id = d.id AND m.status = 'active') AS member_count FROM departments d ORDER BY d.code");
    const people = await liteMap(ctx, rows.map((r) => r.head_member_id));
    const names = new Map(rows.map((r) => [r.id, r.name]));
    return sendOk(reply, rows.map((r) => ({ id: r.id, code: r.code, name: r.name, color: r.color, parent_id: r.parent_id, parent_name: r.parent_id ? names.get(r.parent_id) ?? null : null, head: lite(people, r.head_member_id), member_count: r.member_count, version: r.version ?? 1 })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  const zDep = z.strictObject({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, "Mã 2-10 chữ in hoa hoặc số"), name: z.string().trim().min(2).max(120), parent_id: z.string().max(60).nullable().optional(), head_member_id: z.string().max(80).nullable().optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() });

  app.post("/api/v1/admin/departments", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/departments", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const body = zDep.parse(req.body ?? {});
      if ((await ctx.q("SELECT 1 FROM departments WHERE code = $1", [body.code])).length) throw new DomainError("CONFLICT", "Mã phòng ban đã tồn tại", { fieldErrors: { code: "Đã tồn tại" } });
      if (body.head_member_id && !(await ctx.q("SELECT 1 FROM members WHERE id = $1 AND status = 'active' AND kind = 'employee'", [body.head_member_id])).length) throw new DomainError("MEMBER_INACTIVE", "Trưởng phòng phải là nhân viên đang làm việc");
      const id = newId("dep");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO departments (id, tenant_id, code, name, parent_id, head_member_id, color, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1)", [id, ctx.tenant.id, body.code, body.name, body.parent_id ?? null, body.head_member_id ?? null, body.color ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: "department.created", object_type: "department", object_id: id, summary: `Tạo phòng ban ${body.name} (${body.code})` });
      });
      return { status: 201, body: { data: { id, ...body, version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/admin/departments/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /admin/departments/:id", async () => {
      const ctx = req.ctx;
      ctx.require("admin.members");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ name: z.string().trim().min(2).max(120).optional(), parent_id: z.string().max(60).nullable().optional(), head_member_id: z.string().max(80).nullable().optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const d = (await ctx.q<any>("SELECT * FROM departments WHERE id = $1", [id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      assertVersion(d.version ?? 1, body.expected_version, "Phòng ban");
      if (body.parent_id === id) throw new DomainError("VALIDATION_FAILED", "Phòng ban không là cấp trên của chính nó");
      if (body.head_member_id && !(await ctx.q("SELECT 1 FROM members WHERE id = $1 AND status = 'active' AND kind = 'employee'", [body.head_member_id])).length) throw new DomainError("MEMBER_INACTIVE", "Trưởng phòng phải là nhân viên đang làm việc");
      const after = { name: body.name ?? d.name, parent_id: body.parent_id === undefined ? d.parent_id : body.parent_id, head_member_id: body.head_member_id === undefined ? d.head_member_id : body.head_member_id, color: body.color === undefined ? d.color : body.color };
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE departments SET name = $2, parent_id = $3, head_member_id = $4, color = $5, version = COALESCE(version,1) + 1 WHERE id = $1 AND COALESCE(version,1) = $6 RETURNING id", [id, after.name, after.parent_id, after.head_member_id, after.color, body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phòng ban vừa được người khác sửa");
        await ctx.audit(q, { action: "department.updated", object_type: "department", object_id: id, summary: `Sửa phòng ban ${after.name}`, before: { name: d.name, head_member_id: d.head_member_id, parent_id: d.parent_id }, after });
      });
      return { status: 200, body: { data: { id, ...after, version: (d.version ?? 1) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );
}

/** Cập nhật chuỗi tìm kiếm hồ sơ (dùng bởi g7-me khi sửa hồ sơ). */
export function memberSearchText(m: { full_name: string; display_name: string; email: string; title: string | null; skills: string[] }): string {
  return searchText(`${m.full_name} ${m.display_name} ${m.email} ${m.title ?? ""} ${(m.skills ?? []).join(" ")}`);
}
