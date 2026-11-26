/**
 * Cầu nối TAKI ONE (docs BRIDGE_CONTRACT v1): SSO một lần + số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404.
 * Nằm ngoài /api/v1 nên không qua hook phiên; SSO dùng chung createAuthKit với đăng nhập thường.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { NAV_GROUPS, permissionsForRoles, type Permission } from "@taki/contracts";
import type { ServerDeps } from "../server";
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

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const expect = Buffer.from(createHmac("sha256", key).update(`summary:${MODULE_ID}`).digest("hex"));
    if (!eq(Buffer.from(token), expect)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    // Chọn doanh nghiệp: membership hoạt động đầu tiên (theo tenant id) của email, không có thì tenant hoạt động đầu tiên
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let tenant: { id: string; name: string } | undefined;
    let perms: Set<Permission> | undefined;
    if (email) {
      const u = (await db.system.query<{ id: string; status: string }>("SELECT id, status FROM users WHERE lower(email) = lower($1)", [email])).rows[0];
      if (u && u.status === "active") {
        const w = (await kit.workspacesOf(u.id)).sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1))[0];
        if (w) {
          tenant = { id: w.tenant_id, name: w.name };
          const m = await kit.membership(w.tenant_id, u.id);
          if (m) perms = permissionsForRoles(m.roles);
        }
      }
    }
    if (!tenant) tenant = (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0];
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
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, tenantName: tenant.name, updatedAt: clock.nowIso(), metrics, links, nav: buildNav(perms) };
  });
}
