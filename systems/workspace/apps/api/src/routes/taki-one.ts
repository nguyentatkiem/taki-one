/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): SSO một lần + số liệu tóm tắt.
 * Chỉ bật khi TAKI_ONE_SECRET dài từ 32 ký tự; không có thì mọi route /api/taki/v1/* trả 404.
 * Đăng nhập dùng lại createSession của luồng mật khẩu (cùng bảng sessions, cookie, audit), bỏ bước mật khẩu/MFA.
 */
import type { FastifyInstance } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { buildWorkspaceNav, permissionsForRoles, ROLES, type Permission } from "@taki/contracts";
import { localParts } from "@taki/domain";
import { loadMembership, membershipActive } from "../context";
import { APPROVAL_KIND_LABELS } from "./modules/g3-shared";
import type { ServerDeps } from "../server";

/**
 * Mục 6 hợp đồng (v1.3): quyền thật của tài khoản SSO, suy từ permissionsForRoles (cùng nguồn với kiểm quyền API).
 * Ánh xạ: read = chat.use | task.use | feed.read; create = task.use | project.create | meeting.create | feed.post;
 * approve = approval.decide; export = luôn false (Workspace không có quyền xuất dữ liệu riêng); admin = admin.roles.
 */
export function accessOf(account: string, roles: string[], perms: Set<Permission>, mfa: boolean) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (perms.has("chat.use")) sensitive.push("Tin nhắn trong kênh tham gia");
  if (perms.has("review.read_all")) sensitive.push("Đánh giá hiệu suất toàn công ty");
  else if (perms.has("performance.team")) sensitive.push("Hiệu suất đội nhóm");
  if (perms.has("meeting.record")) sensitive.push("Ghi âm cuộc họp");
  if (perms.has("directory.manage")) sensitive.push("Danh bạ nhân sự");
  if (perms.has("audit.read")) sensitive.push("Nhật ký kiểm toán");
  return {
    account,
    roles: [...new Set(roles)].map((key) => ({ key, label: ROLES[key]?.label ?? key })),
    can: {
      read: any("chat.use", "task.use", "feed.read"),
      create: any("task.use", "project.create", "meeting.create", "feed.post"),
      approve: perms.has("approval.decide"),
      export: false,
      admin: perms.has("admin.roles")
    },
    mfa,
    sensitive: sensitive.slice(0, 6),
    adminPath: "/admin/members?tab=roles"
  };
}

const APP_ID = "workspace";
const SOURCE_LABEL = "TAKI ONE SSO";
const RATE_LIMIT = 30;

export interface AuthApi {
  createSession(req: any, reply: any, userId: string, userName: string, tenantId: string | null, remember: boolean, mfaVerified: boolean, source?: string): Promise<string>;
  workspacesOf(userId: string): Promise<{ tenant_id: string }[]>;
}

const secretOf = (): string | null => {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
};

function eq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const usedJti = new Map<string, number>();
const hits = new Map<string, { n: number; reset: number }>();

function rateLimited(ip: string, nowMs: number): boolean {
  const h = hits.get(ip);
  if (!h || h.reset <= nowMs) {
    if (hits.size > 2000) hits.clear();
    hits.set(ip, { n: 1, reset: nowMs + 60_000 });
    return false;
  }
  h.n += 1;
  return h.n > RATE_LIMIT;
}

export const LINKS = [
  { label: "Trò chuyện", path: "/chat" },
  { label: "Bảng tin", path: "/feed" },
  { label: "Công việc", path: "/tasks" },
  { label: "Dự án", path: "/projects" },
  { label: "Cuộc họp", path: "/meetings" },
  { label: "Lịch", path: "/calendar" },
  { label: "Hiệu suất KPI", path: "/performance" },
  { label: "Phê duyệt", path: "/approvals" }
];

export async function registerTakiOneRoutes(app: FastifyInstance, deps: ServerDeps, auth: AuthApi) {
  const { db, clock } = deps;
  const notFound = (reply: any) => reply.status(404).type("application/json").send({ error: "NOT_FOUND" });

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const nowMs = Date.now();
    if (rateLimited(req.ip, nowMs)) return reply.status(429).send({ error: "RATE_LIMITED" });
    const bad = () => reply.status(401).send({ error: "SSO_INVALID" });
    const assertion = (req.body as any)?.assertion;
    if (typeof assertion !== "string" || assertion.length > 4000) return bad();
    const parts = assertion.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return bad();
    const [p, s] = parts;
    const expected = createHmac("sha256", secret).update(p).digest("base64url");
    if (!eq(s, expected)) return bad();
    let payload: any;
    try {
      payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    } catch {
      return bad();
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (!payload || payload.v !== 1 || payload.aud !== APP_ID || typeof payload.email !== "string" || typeof payload.jti !== "string" || !payload.jti) return bad();
    if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) || payload.exp <= nowSec || payload.exp - payload.iat > 120) return bad();
    for (const [k, exp] of usedJti) if (exp <= nowSec) usedJti.delete(k);
    if (usedJti.has(payload.jti)) return bad();
    usedJti.set(payload.jti, payload.exp);

    const user = (await db.system.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [payload.email])).rows[0];
    const ws = user ? await auth.workspacesOf(user.id) : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    await auth.createSession(req, reply, user.id, user.name, tenantId, false, false, SOURCE_LABEL);
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""));
    const want = createHmac("sha256", secret).update(`summary:${APP_ID}`).digest("hex");
    if (!m || !eq(m[1], want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let tenantId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      if (u) tenantId = (await auth.workspacesOf(u.id)).map((w) => w.tenant_id).sort()[0] ?? null;
    }
    if (!tenantId) tenantId = (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
    if (!tenantId) return reply.status(404).send({ error: "NO_TENANT" });
    const tenant = (await db.system.query<{ id: string; name: string; timezone: string }>("SELECT id, name, timezone FROM tenants WHERE id = $1", [tenantId])).rows[0];

    const now = clock.nowIso();
    const today = localParts(clock.now(), tenant.timezone).date;
    const n = async (sql: string, params: unknown[] = []) => Number((await db.tq<{ n: string }>(tenantId!, sql, params))[0]?.n ?? 0);
    const OPEN = "status IN ('assigned','accepted','in_progress','blocked','review')";
    const [open, overdue, blocked, done7, total, meetToday, meetWeek, projects] = await Promise.all([
      n(`SELECT count(*)::text AS n FROM tasks WHERE ${OPEN}`),
      n(`SELECT count(*)::text AS n FROM tasks WHERE ${OPEN} AND due_at IS NOT NULL AND due_at < $1::timestamptz`, [now]),
      n("SELECT count(*)::text AS n FROM tasks WHERE status = 'blocked'"),
      n("SELECT count(*)::text AS n FROM tasks WHERE status = 'done' AND completed_at >= $1::timestamptz - interval '7 days'", [now]),
      n("SELECT count(*)::text AS n FROM tasks WHERE status NOT IN ('draft','cancelled','declined')"),
      n("SELECT count(*)::text AS n FROM meetings WHERE status IN ('scheduled','live') AND (start_at AT TIME ZONE $2)::date = $1::date", [today, tenant.timezone]),
      n("SELECT count(*)::text AS n FROM meetings WHERE status IN ('scheduled','live') AND (start_at AT TIME ZONE $2)::date BETWEEN $1::date AND ($1::date + 6)", [today, tenant.timezone]),
      n("SELECT count(*)::text AS n FROM projects WHERE status = 'active'")
    ]);
    const doneAll = await n("SELECT count(*)::text AS n FROM tasks WHERE status = 'done'");
    // Menu trái: cùng nguồn với web (packages/contracts/src/workspace-nav.ts), lọc theo quyền của tài khoản trong X-Taki-One-Email
    let nav = buildWorkspaceNav();
    let access: ReturnType<typeof accessOf> | undefined;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      const mem = u ? await loadMembership(db, tenantId, u.id) : null;
      if (membershipActive(mem, today)) {
        const perms = permissionsForRoles(mem.roles);
        nav = buildWorkspaceNav((p) => perms.has(p), mem.kind === "guest" || mem.roles.includes("guest"));
        const info = (await db.system.query<{ email: string; mfa_enabled: boolean }>("SELECT email, mfa_enabled FROM users WHERE id = $1", [u!.id])).rows[0];
        access = accessOf(info?.email ?? email, mem.roles, perms, Boolean(info?.mfa_enabled));
      }
    }
    const rate = total > 0 ? Math.round((doneAll / total) * 1000) / 10 : 0;
    return {
      schemaVersion: "1.0",
      moduleId: APP_ID,
      tenantId: tenant.id,
      tenantName: tenant.name,
      updatedAt: now,
      metrics: [
        { key: "open_tasks", label: "Công việc đang mở", value: open, unit: "count" },
        { key: "overdue_tasks", label: "Công việc quá hạn", value: overdue, unit: "count" },
        { key: "blocked_tasks", label: "Công việc đang bị chặn", value: blocked, unit: "count" },
        { key: "done_tasks_7d", label: "Công việc hoàn thành 7 ngày qua", value: done7, unit: "count" },
        { key: "task_completion_rate", label: "Tỷ lệ công việc đã hoàn thành", value: rate, unit: "percent" },
        { key: "meetings_today", label: "Cuộc họp hôm nay", value: meetToday, unit: "count" },
        { key: "meetings_week", label: "Cuộc họp trong 7 ngày tới", value: meetWeek, unit: "count" },
        { key: "active_projects", label: "Dự án đang chạy", value: projects, unit: "count" }
      ],
      nav,
      links: LINKS,
      ...(access ? { access } : {})
    };
  });

  // Yêu cầu chờ duyệt (BRIDGE_CONTRACT mục 5): chỉ đọc, không đưa nội dung chat. Quyền xem = logic của trang /approvals
  // (người gửi hoặc người duyệt của hồ sơ). Không có email: hàng chờ của cả doanh nghiệp.
  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""));
    const want = createHmac("sha256", secret).update(`approvals:${APP_ID}`).digest("hex");
    if (!m || !eq(m[1], want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let tenantId: string | null = null;
    let userId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      userId = u?.id ?? null;
      if (u) tenantId = (await auth.workspacesOf(u.id)).map((w) => w.tenant_id).sort()[0] ?? null;
    }
    if (!tenantId) tenantId = (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
    if (!tenantId) return reply.status(404).send({ error: "NO_TENANT" });
    const tenant = (await db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE id = $1", [tenantId])).rows[0];

    // Có email: chỉ hồ sơ người đó được phép xem; email lạ hoặc không còn hoạt động thì không có hồ sơ nào
    let memberId: string | null = null;
    let visible = true;
    if (email) {
      const mem = userId ? await loadMembership(db, tenantId, userId) : null;
      if (membershipActive(mem, localParts(clock.now(), tenant.timezone).date)) memberId = mem.member_id;
      else visible = false;
    }
    const scope = memberId ? " AND (requester_member_id = $1 OR $1 = ANY(approver_member_ids))" : "";
    const params = memberId ? [memberId] : [];
    type Row = { id: string; title: string; kind: string; requester: string | null; created_at: Date; due_at: Date | null };
    const total = visible ? Number((await db.tq<{ n: string }>(tenantId, `SELECT count(*)::text AS n FROM approval_requests WHERE state = 'pending'${scope}`, params))[0]?.n ?? 0) : 0;
    const rows = visible
      ? await db.tq<Row>(
          tenantId,
          `SELECT r.id, r.title, r.kind, COALESCE(m.display_name, m.full_name) AS requester, r.created_at, r.due_at FROM approval_requests r LEFT JOIN members m ON m.id = r.requester_member_id WHERE r.state = 'pending'${scope.replace(/requester_member_id/g, "r.requester_member_id").replace(/approver_member_ids/g, "r.approver_member_ids")} ORDER BY r.created_at DESC, r.id LIMIT 50`,
          params
        )
      : [];
    const nowMs = clock.now().getTime();
    return {
      schemaVersion: "1.0",
      moduleId: APP_ID,
      tenantId: tenant.id,
      total,
      items: rows.map((r) => ({
        id: r.id,
        title: r.title.slice(0, 200),
        kind: (APPROVAL_KIND_LABELS[r.kind] ?? r.kind).slice(0, 40),
        amountVnd: null,
        status: r.due_at && new Date(r.due_at).getTime() < nowMs ? "overdue" : "pending",
        priority: null,
        requester: r.requester ?? null,
        createdAt: new Date(r.created_at).toISOString(),
        dueAt: r.due_at ? new Date(r.due_at).toISOString() : null,
        path: `/approvals?id=${encodeURIComponent(r.id)}`
      }))
    };
  });
}
