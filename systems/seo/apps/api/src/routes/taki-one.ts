/**
 * Cầu nối TAKI ONE (docs BRIDGE_CONTRACT v1): SSO một lần + số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404.
 * Nằm ngoài /api/v1 nên không qua hook phiên; SSO dùng chung createAuthKit với đăng nhập thường.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { NAV_GROUPS, ROLES, permissionsForRoles, type Permission } from "@taki/contracts";
import type { ServerDeps } from "../server";
import { projectAllowed, rolesFor, type MembershipRow } from "../context";
import { createAuthKit } from "./auth";

const MODULE_ID = "seo";

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

function b64urlDecode(s: string): Buffer { return Buffer.from(s, "base64url"); }

function eq(a: Buffer, b: Buffer): boolean { return a.length === b.length && timingSafeEqual(a, b); }

/** Menu trái cho vỏ TAKI ONE: cùng nguồn NAV_GROUPS với web; có `perms` (người dùng đã xác định) thì lọc mục theo quyền như sidebar. */
export function buildNav(perms?: Set<Permission>): { group: string; items: { label: string; path: string }[] }[] {
  return NAV_GROUPS
    .map((g) => ({ group: g.label, items: g.items.filter((i) => !i.perm || !perms || perms.has(i.perm)).map((i) => ({ label: i.label, path: i.href })) }))
    .filter((g) => g.items.length);
}

export async function registerTakiOneRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock } = deps;
  const kit = createAuthKit(deps);
  const usedJti = new Map<string, number>(); // jti -> exp (giây)
  const hits = new Map<string, number[]>();

  const notFound = (reply: any) => reply.status(404).send({ error: "NOT_FOUND" });

  function limited(ip: string): boolean {
    const now = Date.now();
    const arr = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k);
    return arr.length > 30;
  }

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    if (limited(req.ip)) return reply.status(429).send({ error: "RATE_LIMITED" });
    const bad = () => reply.status(401).send({ error: "SSO_INVALID" });
    const assertion = (req.body as { assertion?: unknown } | null)?.assertion;
    if (typeof assertion !== "string" || assertion.length > 4096) return bad();
    const parts = assertion.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return bad();
    const [p, sig] = parts;
    const expect = createHmac("sha256", key).update(p).digest();
    if (!eq(b64urlDecode(sig), expect)) return bad();
    let pl: any;
    try { pl = JSON.parse(b64urlDecode(p).toString("utf8")); } catch { return bad(); }
    // Hạn assertion theo giờ thật: đồng hồ demo của app neo vào ngày giả nên không dùng được ở đây
    const now = Math.floor(Date.now() / 1000);
    if (!pl || pl.v !== 1 || pl.aud !== MODULE_ID || typeof pl.email !== "string" || typeof pl.jti !== "string" || !pl.jti) return bad();
    if (!Number.isFinite(pl.exp) || !Number.isFinite(pl.iat) || pl.exp <= now || pl.exp - pl.iat > 120) return bad();
    for (const [j, e] of usedJti) if (e <= now) usedJti.delete(j);
    if (usedJti.has(pl.jti)) return bad();
    usedJti.set(pl.jti, pl.exp);

    const notUser = () => reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const user = (await db.system.query<{ id: string; name: string; email: string; status: string }>("SELECT id, name, email, status FROM users WHERE lower(email) = lower($1)", [pl.email])).rows[0];
    if (!user || user.status !== "active" || user.id === "usr_ai_service") return notUser();
    const ws = await kit.workspacesOf(user.id);
    if (!ws.length) return notUser();
    const { tenantId } = await kit.openSession(req, reply, user, ws, "Đăng nhập (TAKI ONE SSO)");
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  /** Chọn doanh nghiệp: membership hoạt động đầu tiên (theo tenant id) của email, không có thì tenant hoạt động đầu tiên. */
  async function pickTenant(req: { headers: Record<string, unknown> }) {
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let tenant: { id: string; name: string } | undefined;
    let perms: Set<Permission> | undefined;
    let mem: MembershipRow | null = null;
    let userId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string; status: string }>("SELECT id, status FROM users WHERE lower(email) = lower($1)", [email])).rows[0];
      if (u && u.status === "active") {
        const w = (await kit.workspacesOf(u.id)).sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1))[0];
        if (w) {
          tenant = { id: w.tenant_id, name: w.name };
          mem = await kit.membership(w.tenant_id, u.id);
          userId = u.id;
          if (mem) perms = permissionsForRoles(mem.roles);
        }
      }
    }
    if (!tenant) tenant = (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0];
    return { tenant, perms, mem, userId };
  }

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const expect = Buffer.from(createHmac("sha256", key).update(`summary:${MODULE_ID}`).digest("hex"));
    if (!eq(Buffer.from(token), expect)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const { tenant, perms, mem, userId } = await pickTenant(req);
    let access: ReturnType<typeof accessOf> | undefined;
    if (mem && perms && userId) {
      const u = (await db.system.query<{ email: string; mfa_enabled: boolean }>("SELECT email, mfa_enabled FROM users WHERE id = $1", [userId])).rows[0];
      access = accessOf(mem.roles, perms, u?.email ?? "", u ? Boolean(u.mfa_enabled) : null);
    }
    if (!tenant) return reply.status(404).send({ error: "NO_TENANT" });

    const one = async (sql: string): Promise<number> => Number((await db.tq<{ n: string | number | null }>(tenant!.id, sql))[0]?.n ?? 0);
    const metrics = [
      { key: "active_sites", label: "Website đang quản lý", value: await one("SELECT count(*) AS n FROM sites WHERE status = 'active'"), unit: "count" },
      { key: "tracked_keywords", label: "Từ khoá đang theo dõi", value: await one("SELECT count(*) AS n FROM keywords WHERE status = 'active'"), unit: "count" },
      { key: "top10_keywords", label: "Từ khoá đang trong top 10", value: await one("SELECT count(*) AS n FROM keywords WHERE status = 'active' AND current_position IS NOT NULL AND current_position <= 10"), unit: "count" },
      { key: "content_in_progress", label: "Bài đang viết hoặc đang chỉnh", value: await one("SELECT count(*) AS n FROM content_items WHERE state IN ('drafting','changes_requested','brief_approved')"), unit: "count" },
      { key: "content_pending_review", label: "Bài chờ duyệt", value: await one("SELECT count(*) AS n FROM content_items WHERE state IN ('factual_review','editorial_review','approved','scheduled')"), unit: "count" },
      { key: "content_published", label: "Bài đã xuất bản", value: await one("SELECT count(*) AS n FROM content_items WHERE state IN ('published_verified','monitoring','refresh_candidate')"), unit: "count" },
      { key: "open_technical_issues", label: "Lỗi kỹ thuật đang mở", value: await one("SELECT count(*) AS n FROM technical_issues WHERE status IN ('open','in_progress','reopened')"), unit: "count" },
      { key: "gsc_clicks_28d", label: "Lượt nhấp từ Google 28 ngày gần nhất có dữ liệu", value: await one("SELECT COALESCE(sum(clicks),0) AS n FROM gsc_facts WHERE aggregation_type = 'property' AND date > (SELECT max(date) FROM gsc_facts WHERE aggregation_type = 'property') - 28"), unit: "count" }
    ];
    const links = [
      { label: "Tổng quan", path: "/overview" },
      { label: "Từ khoá", path: "/keywords" },
      { label: "Nội dung", path: "/content" },
      { label: "Kỹ thuật", path: "/technical/crawls" },
      { label: "Xếp hạng", path: "/rankings" },
      { label: "Xuất bản", path: "/publishing" },
      { label: "Cơ hội", path: "/opportunities" },
      { label: "Mục tiêu", path: "/goals" }
    ];
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, tenantName: tenant.name, updatedAt: clock.nowIso(), metrics, links, nav: buildNav(perms), ...(access ? { access } : {}) };
  });

  /** Yêu cầu chờ duyệt cho Trung tâm phê duyệt của vỏ (BRIDGE_CONTRACT mục 5): brief chờ duyệt, bài chờ kiểm duyệt, thay đổi chờ duyệt xuất bản. Chỉ đọc. */
  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const expect = Buffer.from(createHmac("sha256", key).update(`approvals:${MODULE_ID}`).digest("hex"));
    if (!eq(Buffer.from(token), expect)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const { tenant, mem } = await pickTenant(req);
    if (!tenant) return reply.status(404).send({ error: "NO_TENANT" });
    const tid = tenant.id;
    const hasEmail = Boolean(String(req.headers["x-taki-one-email"] ?? "").trim());
    // Có email hợp lệ: lọc theo phạm vi dự án và quyền xem theo vai trò (đúng dự án). Không có email: hàng chờ của tenant.
    const allowed = (projectId: string, perm: Permission): boolean => {
      if (!hasEmail) return true;
      if (!mem) return false;
      return projectAllowed(mem, projectId) && permissionsForRoles(rolesFor(mem, projectId)).has(perm);
    };

    interface Raw { id: string; title: string; kind: string; amountVnd: number | null; priority: "high" | "medium" | "low" | null; requesterId: string | null; requesterText: string | null; createdAt: Date | string; dueAt: Date | string | null; path: string; projectId: string; perm: Permission }
    const toIso = (v: Date | string | null): string | null => (v ? new Date(v).toISOString() : null);
    const all: Raw[] = [];

    const briefs = await db.tq<{ id: string; project_id: string; title: string; owner_user_id: string | null; updated_at: Date | string }>(tid, "SELECT id, project_id, title, owner_user_id, updated_at FROM briefs WHERE status = 'in_review'");
    for (const b of briefs) all.push({ id: `brief:${b.id}`, title: `Duyệt brief: ${b.title}`, kind: "Duyệt brief", amountVnd: null, priority: null, requesterId: b.owner_user_id, requesterText: null, createdAt: b.updated_at, dueAt: null, path: `/briefs/${b.id}`, projectId: b.project_id, perm: "brief.read" });

    const contents = await db.tq<{ id: string; project_id: string; title: string; state: string; author_user_id: string | null; author_display: string | null; updated_at: Date | string }>(tid, "SELECT id, project_id, title, state, author_user_id, author_display, updated_at FROM content_items WHERE state IN ('factual_review','editorial_review')");
    for (const c of contents) all.push({ id: `content:${c.id}`, title: `${c.state === "factual_review" ? "Kiểm chứng dữ kiện" : "Biên tập duyệt"}: ${c.title}`, kind: c.state === "factual_review" ? "Kiểm chứng bài" : "Biên tập bài", amountVnd: null, priority: null, requesterId: c.author_user_id, requesterText: c.author_display, createdAt: c.updated_at, dueAt: null, path: `/reviews/${c.id}`, projectId: c.project_id, perm: "review.read" });

    const sets = await db.tq<{ id: string; project_id: string; title: string; risk: string; created_by: string; created_by_type: string; created_at: Date | string; expires_at: Date | string | null }>(tid, "SELECT id, project_id, title, risk, created_by, created_by_type, created_at, expires_at FROM changesets WHERE status = 'awaiting_approval'");
    for (const c of sets) all.push({ id: `changeset:${c.id}`, title: `Duyệt xuất bản: ${c.title}`, kind: "Duyệt xuất bản", amountVnd: null, priority: c.risk === "critical" || c.risk === "high" ? "high" : c.risk === "medium" ? "medium" : "low", requesterId: c.created_by_type === "user" ? c.created_by : null, requesterText: c.created_by_type === "agent" ? "AI Agent" : null, createdAt: c.created_at, dueAt: c.expires_at, path: `/publishing/${c.id}`, projectId: c.project_id, perm: "publish.read" });

    const visible = all.filter((x) => allowed(x.projectId, x.perm)).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || (a.id < b.id ? -1 : 1));
    const top = visible.slice(0, 50);
    const ids = [...new Set(top.map((x) => x.requesterId).filter((x): x is string => Boolean(x)))];
    const names = new Map<string, string>();
    if (ids.length) for (const u of (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [ids])).rows) names.set(u.id, u.name);
    const now = Date.now(); // giờ thật: đồng hồ demo neo ngày giả nên không dùng cho hạn xử lý
    const items = top.map((x) => {
      const dueAt = toIso(x.dueAt);
      const requester = (x.requesterId && x.requesterId !== "usr_ai_service" ? names.get(x.requesterId) : null) ?? x.requesterText ?? (x.requesterId === "usr_ai_service" ? "AI Agent" : null);
      return { id: x.id, title: x.title.slice(0, 200), kind: x.kind, amountVnd: x.amountVnd, status: dueAt && Date.parse(dueAt) < now ? "overdue" : "pending", priority: x.priority, requester, createdAt: toIso(x.createdAt)!, dueAt, path: x.path };
    });
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tid, total: visible.length, items };
  });

  /**
   * Tìm kiếm xuyên hệ (BRIDGE_CONTRACT mục 9): từ khoá, cụm, bài viết, brief, website.
   * Duyệt mọi dự án người xem được giao (projectAllowed), quyền đọc theo vai trò của đúng dự án (rolesFor) như trang danh sách.
   */
  app.get("/api/taki/v1/search", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const expect = Buffer.from(createHmac("sha256", key).update(`search:${MODULE_ID}`).digest("hex"));
    if (!eq(Buffer.from(token), expect)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const { tenant, mem, userId } = await pickTenant(req);
    if (!tenant || !mem || !userId || mem.status !== "active") return reply.status(403).send({ error: "FORBIDDEN" });
    const query = req.query as { q?: string; limit?: string };
    const words = foldText(String(query.q ?? "")).split(/\s+/).filter(Boolean);
    const limit = Math.min(20, Math.max(1, Number(query.limit) || 8));
    if (words.join("").length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };

    const tid = tenant.id;
    const projects = (await db.tq<{ id: string; name: string }>(tid, "SELECT id, name FROM projects WHERE status <> 'archived' ORDER BY id")).filter((p) => projectAllowed(mem, p.id));
    const can = new Map(projects.map((p) => [p.id, permissionsForRoles(rolesFor(mem, p.id))]));
    const pname = new Map(projects.map((p) => [p.id, p.name]));
    const ids = projects.map((p) => p.id);
    const allowed = (projectId: string, perm: Permission) => Boolean(can.get(projectId)?.has(perm));
    type Hit = { type: string; title: string; subtitle: string; path: string; score: number };
    const hits: Hit[] = [];
    const score = (...fields: (string | null | undefined)[]) => {
      const hay = foldText(fields.filter(Boolean).join(" "));
      if (!words.every((w) => hay.includes(w))) return 0;
      const title = foldText(fields[0] ?? ""), phrase = words.join(" ");
      return title === phrase ? 4 : title.startsWith(phrase) ? 3 : title.includes(phrase) ? 2 : 1;
    };
    if (ids.length) {
      const sites = await db.tq<{ id: string; project_id: string; domain: string; status: string }>(tid, "SELECT id, project_id, domain, status FROM sites WHERE project_id = ANY($1)", [ids]);
      const domain = new Map(sites.map((x) => [x.id, x.domain]));
      for (const x of sites) {
        if (!allowed(x.project_id, "project.read")) continue;
        const sc = score(x.domain, pname.get(x.project_id));
        if (sc) hits.push({ type: "Website", title: x.domain, subtitle: `Dự án ${pname.get(x.project_id)} · ${x.status}`, path: "/projects", score: sc + 0.1 });
      }
      const kws = await db.tq<{ id: string; project_id: string; site_id: string; text: string; locale: string; status: string; mapped_url: string | null }>(tid, "SELECT id, project_id, site_id, text, locale, status, mapped_url FROM keywords WHERE project_id = ANY($1) AND status <> 'excluded'", [ids]);
      for (const k of kws) {
        if (!allowed(k.project_id, "keyword.read")) continue;
        const sc = score(k.text);
        if (sc) hits.push({ type: "Từ khoá", title: k.text, subtitle: `${domain.get(k.site_id) ?? ""} · ${k.locale}${k.mapped_url ? ` · ${k.mapped_url}` : ""}`, path: `/keywords?site_id=${encodeURIComponent(k.site_id)}&q=${encodeURIComponent(k.text)}`, score: sc + 0.3 });
      }
      const cls = await db.tq<{ id: string; project_id: string; site_id: string; name: string; locale: string; status: string }>(tid, "SELECT id, project_id, site_id, name, locale, status FROM keyword_clusters WHERE project_id = ANY($1) AND status = 'active'", [ids]);
      for (const c of cls) {
        if (!allowed(c.project_id, "keyword.read")) continue;
        const sc = score(c.name);
        if (sc) hits.push({ type: "Cụm từ khoá", title: c.name, subtitle: `${domain.get(c.site_id) ?? ""} · ${c.locale}`, path: `/keywords?site_id=${encodeURIComponent(c.site_id)}&cluster_id=${encodeURIComponent(c.id)}`, score: sc + 0.2 });
      }
      const contents = await db.tq<{ id: string; project_id: string; site_id: string; title: string; slug: string; target_url: string; state: string }>(tid, "SELECT id, project_id, site_id, title, slug, target_url, state FROM content_items WHERE project_id = ANY($1) AND state <> 'archived'", [ids]);
      for (const c of contents) {
        if (!allowed(c.project_id, "content.read")) continue;
        const sc = score(c.title, c.slug, c.target_url);
        if (sc) hits.push({ type: "Bài viết", title: c.title, subtitle: `${domain.get(c.site_id) ?? ""} · ${c.target_url} · ${c.state}`, path: `/content/${encodeURIComponent(c.id)}`, score: sc + 0.2 });
      }
      const briefs = await db.tq<{ id: string; project_id: string; site_id: string; title: string; status: string; target_url: string | null }>(tid, "SELECT id, project_id, site_id, title, status, target_url FROM briefs WHERE project_id = ANY($1) AND status <> 'archived'", [ids]);
      for (const b of briefs) {
        if (!allowed(b.project_id, "brief.read")) continue;
        const sc = score(b.title, b.target_url);
        if (sc) hits.push({ type: "Brief nội dung", title: b.title, subtitle: `${domain.get(b.site_id) ?? ""} · ${b.status}`, path: `/briefs/${encodeURIComponent(b.id)}`, score: sc });
      }
    }
    hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "vi"));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, items: hits.slice(0, limit).map(({ score: _s, ...h }) => ({ ...h, title: h.title.slice(0, 200), subtitle: h.subtitle.slice(0, 200) })) };
  });
}

/** Thường hoá để so khớp không dấu, không phân biệt hoa thường. */
export function foldText(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase().trim();
}

/**
 * v1.3 mục 6: quyền thật của tài khoản SSO ở cấp doanh nghiệp (membership.roles qua permissionsForRoles, cùng nguồn server kiểm request).
 * Vai trò theo từng dự án (project_roles) có thể khác; trang trong app tự áp khi chọn dự án. Ánh xạ:
 * - read: overview.read | keyword.read | content.read
 * - create: keyword.manage | topic.manage | brief.manage | content.edit | roadmap.manage
 * - approve: brief.approve | review.decide | publish.approve | goal.approve | policy.approve | migration.approve
 * - export: report.manage | keyword.manage (route xuất CSV từ khoá/tổng quan kiểm đúng các quyền này)
 * - admin: member.manage (hệ chưa có trang quản trị thành viên trên web → adminPath null)
 */
export function accessOf(roles: string[], perms: Set<Permission>, email: string, mfa: boolean | null) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (any("revenue.read")) sensitive.push("Doanh thu gán cho SEO");
  if (any("pii.read")) sensitive.push("Dữ liệu cá nhân của lead");
  if (any("cost.read")) sensitive.push("Chi phí công cụ và AI");
  if (any("connection.manage")) sensitive.push("Kết nối Search Console, Analytics");
  if (any("audit.read")) sensitive.push("Nhật ký kiểm toán");
  return {
    account: email,
    roles: roles.map((r) => ({ key: r, label: ROLES[r]?.label ?? r })),
    can: {
      read: any("overview.read", "keyword.read", "content.read"),
      create: any("keyword.manage", "topic.manage", "brief.manage", "content.edit", "roadmap.manage"),
      approve: any("brief.approve", "review.decide", "publish.approve", "goal.approve", "policy.approve", "migration.approve"),
      export: any("report.manage", "keyword.manage"),
      admin: any("member.manage")
    },
    mfa,
    sensitive: sensitive.slice(0, 6),
    adminPath: null
  };
}
