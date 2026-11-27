/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): SSO một lần + số liệu tóm tắt.
 * Chỉ bật khi TAKI_ONE_SECRET dài từ 32 ký tự; không có thì mọi route /api/taki/v1/* trả 404.
 * Đăng nhập dùng lại createSession của luồng mật khẩu (cùng bảng sessions, cookie, audit), bỏ bước mật khẩu/MFA.
 */
import type { FastifyInstance } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { buildWorkspaceNav, permissionsForRoles, ROLES, type Permission } from "@taki/contracts";
import { fold, localParts, newId } from "@taki/domain";
import { SESSION_COOKIE, buildCtx, loadMembership, membershipActive, signSession } from "../context";
import { readableProjectIds, taskVisibilitySql } from "../lib/access";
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

  /** Người dùng + doanh nghiệp + membership còn hiệu lực theo X-Taki-One-Email (dùng chung cho search/actions). */
  async function resolveViewer(emailRaw: unknown) {
    const email = String(emailRaw ?? "").trim();
    if (!email) return null;
    const u = (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
    if (!u) return null;
    const tenantId = (await auth.workspacesOf(u.id)).map((w) => w.tenant_id).sort()[0] ?? null;
    if (!tenantId) return null;
    const tenant = (await db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE id = $1 AND status = 'active'", [tenantId])).rows[0];
    if (!tenant) return null;
    const mem = await loadMembership(db, tenantId, u.id);
    if (!membershipActive(mem, localParts(clock.now(), tenant.timezone).date)) return null;
    return { user: u, tenant, mem };
  }
  const bearerOk = (header: unknown, scope: string, secret: string) => {
    const m = /^Bearer (.+)$/.exec(String(header ?? ""));
    return Boolean(m && eq(m[1], createHmac("sha256", secret).update(`${scope}:${APP_ID}`).digest("hex")));
  };

  /**
   * Tìm kiếm xuyên hệ (BRIDGE_CONTRACT mục 9): công việc (taskVisibilitySql như trang /tasks), dự án (readableProjectIds),
   * cuộc họp người xem được mời. Không trả nội dung chat, mô tả việc hay biên bản họp.
   */
  app.get("/api/taki/v1/search", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    if (!bearerOk(req.headers.authorization, "search", secret)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const v = await resolveViewer(req.headers["x-taki-one-email"]);
    if (!v) return reply.status(403).send({ error: "FORBIDDEN" });
    const qs = (req.query ?? {}) as { q?: unknown; limit?: unknown };
    const q = String(qs.q ?? "").trim().slice(0, 100);
    const limit = Math.min(20, Math.max(1, Number(qs.limit) || 8));
    const needle = fold(q);
    if (needle.length < 2) return { schemaVersion: "1.0", moduleId: APP_ID, items: [] };
    const session = { id: "taki-one-bridge", user_id: v.user.id, tenant_id: v.tenant.id, mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
    let ctx;
    try { ctx = await buildCtx({ id: "taki-one-search" } as any, deps, session); } catch { return reply.status(403).send({ error: "FORBIDDEN" }); }
    type Item = { type: string; title: string; subtitle: string; path: string; score: number };
    const out: Item[] = [];
    const like = `%${needle}%`;
    const rank = (title: string, code = "") => (fold(code) === needle ? 0 : fold(title).startsWith(needle) || fold(code).startsWith(needle) ? 1 : 2);
    if (ctx.has("task.use")) {
      const params: unknown[] = [ctx.member.id];
      let where = "WHERE (t.status <> 'draft' OR t.created_by = $1) AND t.status <> 'cancelled'";
      where += await taskVisibilitySql(ctx, "t", params);
      where += ` AND t.search_text LIKE $${params.push(like)}`;
      const rows = await ctx.q<{ id: string; code: string; title: string; status: string; due_at: Date | null }>(`SELECT t.id, t.code, t.title, t.status, t.due_at FROM tasks t ${where} ORDER BY t.due_at ASC NULLS LAST, t.code LIMIT 40`, params);
      const ST: Record<string, string> = { draft: "Nháp", assigned: "Đã giao", accepted: "Đã nhận", in_progress: "Đang làm", blocked: "Bị chặn", review: "Chờ nghiệm thu", done: "Hoàn thành", declined: "Từ chối" };
      for (const t of rows) out.push({ type: "Công việc", title: t.title, subtitle: [t.code, ST[t.status] ?? t.status, t.due_at ? `hạn ${new Date(t.due_at).toISOString().slice(0, 10).split("-").reverse().join("/")}` : null].filter(Boolean).join(" · "), path: `/tasks/${t.id}`, score: rank(t.title, t.code) });
    }
    const pids = (await readableProjectIds(ctx)).map((p) => p.id);
    if (pids.length) {
      const rows = await ctx.q<{ id: string; code: string; name: string; status: string }>("SELECT id, code, name, status FROM projects WHERE id = ANY($1) ORDER BY name", [pids]);
      for (const p of rows) if (`${fold(p.code)} ${fold(p.name)}`.includes(needle)) out.push({ type: "Dự án", title: p.name, subtitle: `${p.code} · ${p.status === "active" ? "Đang chạy" : p.status}`, path: `/projects/${p.id}`, score: rank(p.name, p.code) });
    }
    if (ctx.has("calendar.use")) {
      const rows = await ctx.q<{ id: string; title: string; start_at: Date; status: string }>("SELECT m.id, m.title, m.start_at, m.status FROM meetings m JOIN meeting_attendees a ON a.meeting_id = m.id AND a.member_id = $1 ORDER BY m.start_at DESC LIMIT 300", [ctx.member.id]);
      for (const m of rows) if (fold(m.title).includes(needle)) out.push({ type: "Cuộc họp", title: m.title, subtitle: `${new Date(m.start_at).toLocaleString("vi-VN", { timeZone: v.tenant.timezone, dateStyle: "short", timeStyle: "short" })}${m.status === "cancelled" ? " · Đã huỷ" : ""}`, path: `/meetings/${m.id}`, score: rank(m.title) + 0.5 });
    }
    out.sort((a, b) => a.score - b.score || a.title.localeCompare(b.title, "vi"));
    return { schemaVersion: "1.0", moduleId: APP_ID, items: out.slice(0, limit).map(({ score: _s, ...i }) => i) };
  });

  /**
   * Tạo công việc khi người dùng duyệt bản nháp của trợ lý TAKI ONE (BRIDGE_CONTRACT mục 11).
   * Gọi lại đúng POST /api/v1/tasks bằng một phiên ngắn của chính người đó: cùng kiểm quyền, nhật ký kiểm toán, thông báo, Idempotency-Key.
   */
  app.post("/api/taki/v1/actions/task", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    if (!bearerOk(req.headers.authorization, "actions", secret)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const key = String(req.headers["idempotency-key"] ?? "").trim();
    if (!key || key.length > 120) return reply.status(400).send({ ok: false, message: "Thiếu Idempotency-Key" });
    const v = await resolveViewer(req.headers["x-taki-one-email"]);
    if (!v) return reply.status(403).send({ ok: false, message: "Tài khoản không có quyền trong Workspace" });
    const b = (req.body ?? {}) as { title?: unknown; description?: unknown; dueDate?: unknown; assigneeEmail?: unknown; source?: unknown };
    const title = String(b.title ?? "").trim().slice(0, 200);
    if (title.length < 3) return reply.status(422).send({ ok: false, message: "Tên việc tối thiểu 3 ký tự" });
    const source = String(b.source ?? "TAKI ONE · Trợ lý").trim().slice(0, 80) || "TAKI ONE · Trợ lý";
    const desc = [String(b.description ?? "").trim().slice(0, 7000), `Nguồn: ${source}`].filter(Boolean).join("\n\n");
    const dueDate = typeof b.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.dueDate) ? b.dueDate : null;
    // Người thực hiện: email trong cùng doanh nghiệp, mặc định chính người duyệt bản nháp
    let assignee = v.mem.member_id;
    if (typeof b.assigneeEmail === "string" && b.assigneeEmail.trim()) {
      const a = (await db.tq<{ id: string }>(v.tenant.id, "SELECT id FROM members WHERE lower(email) = lower($1) AND status = 'active'", [b.assigneeEmail.trim()]))[0];
      if (!a) return reply.status(422).send({ ok: false, message: "Không tìm thấy người thực hiện trong Workspace" });
      assignee = a.id;
    }
    // Hạn 18:00 giờ địa phương của doanh nghiệp. Không có hạn → lưu nháp để người dùng bổ sung hạn trong Workspace.
    let dueAt: string | null = null;
    if (dueDate) {
      const probe = new Date(`${dueDate}T12:00:00Z`);
      const local = new Date(probe.toLocaleString("en-US", { timeZone: v.tenant.timezone }));
      const offsetMs = local.getTime() - new Date(probe.toLocaleString("en-US", { timeZone: "UTC" })).getTime();
      dueAt = new Date(Date.parse(`${dueDate}T18:00:00Z`) - offsetMs).toISOString();
    }
    const body = dueAt
      ? { title, description: desc, assignee_member_id: assignee, due_at: dueAt, acceptance_criteria: [`Hoàn thành: ${title}`.slice(0, 500)], tags: ["TAKI ONE"], status: "assigned" }
      : { title, description: desc, assignee_member_id: assignee, tags: ["TAKI ONE"], status: "draft" };
    // Phiên ngắn 2 phút của chính người dùng, thu hồi ngay sau khi gọi
    const sid = newId("ses");
    const now = clock.nowIso();
    await db.system.query("INSERT INTO sessions (id, user_id, tenant_id, mfa_verified_at, device_label, user_agent, ip, platform, remember, created_at, last_seen_at, expires_at) VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,false,$8,$8,$9)", [sid, v.user.id, v.tenant.id, "TAKI ONE · Trợ lý", "taki-one-bridge", req.ip, "server", now, new Date(clock.now().getTime() + 120_000).toISOString()]);
    try {
      const r = await app.inject({ method: "POST", url: "/api/v1/tasks", headers: { cookie: `${SESSION_COOKIE}=${signSession(sid, deps.config.sessionSecret)}`, "content-type": "application/json", "idempotency-key": `taki-one:${key}` }, payload: body });
      const j = r.json() as any;
      if (r.statusCode >= 200 && r.statusCode < 300) {
        const id = j?.data?.id as string;
        return { ok: true, id, code: j?.data?.code ?? null, status: body.status, path: `/tasks/${id}`, message: body.status === "draft" ? "Đã tạo việc nháp (chưa có hạn): mở việc để đặt hạn và giao." : "Đã tạo và giao việc." };
      }
      const status = r.statusCode === 401 || r.statusCode === 403 ? 403 : 422;
      return reply.status(status).send({ ok: false, message: String(j?.detail ?? j?.title ?? "Không tạo được việc").slice(0, 300) });
    } finally {
      await db.system.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1", [sid, clock.nowIso()]);
    }
  });
}
