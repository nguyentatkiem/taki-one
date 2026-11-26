/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): SSO một lần + số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404.
 * Biến môi trường được đọc mỗi request để launcher/test đặt sau khi dựng server.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { localDate } from "@taki/domain";
import { navForShell, permissionsForRoles } from "@taki/contracts";
import { errorBody, minor } from "../http";
import { issueSession, workspacesOfUser } from "./auth";
import type { ServerDeps } from "../server";

const MODULE_ID = "ads";
const MAX_TTL_S = 120;

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}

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
    hits.set(ip, { n: 1, reset: nowMs + 60_000 });
    return false;
  }
  h.n += 1;
  return h.n > 30;
}

function addDays(date: string, d: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
}

export async function register(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock } = deps;
  const notFound = (req: { id: string }, reply: any) => reply.status(404).send(errorBody("NOT_FOUND", `corr_${req.id}`, "Không có API này"));

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(req, reply);
    if (rateLimited(req.ip, Date.now())) return reply.status(429).send({ error: "RATE_LIMITED" });
    const bad = () => reply.status(401).send({ error: "SSO_INVALID" });
    const assertion = (req.body as { assertion?: unknown } | null)?.assertion;
    if (typeof assertion !== "string") return bad();
    const parts = assertion.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return bad();
    const [p, s] = parts as [string, string];
    const expected = createHmac("sha256", key).update(p).digest("base64url");
    if (!eq(s, expected)) return bad();
    let payload: { v?: unknown; aud?: unknown; email?: unknown; iat?: unknown; exp?: unknown; jti?: unknown };
    try {
      payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    } catch {
      return bad();
    }
    const nowS = Math.floor(Date.now() / 1000);
    if (payload.v !== 1 || payload.aud !== MODULE_ID) return bad();
    if (typeof payload.email !== "string" || typeof payload.jti !== "string" || !payload.jti) return bad();
    if (typeof payload.iat !== "number" || typeof payload.exp !== "number") return bad();
    if (payload.exp <= nowS || payload.exp - payload.iat > MAX_TTL_S) return bad();
    for (const [j, exp] of usedJti) if (exp <= nowS) usedJti.delete(j);
    if (usedJti.has(payload.jti)) return bad();
    usedJti.set(payload.jti, payload.exp);

    const user = (await db.system.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE lower(email) = lower($1)", [payload.email])).rows[0];
    const ws = user ? await workspacesOfUser(db, user.id) : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const tenantId = await issueSession(deps, req, reply, user, ws as { tenant_id: string }[], "Đăng nhập qua TAKI ONE SSO");
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(req, reply);
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const want = createHmac("sha256", key).update(`summary:${MODULE_ID}`).digest("hex");
    if (!token || !eq(token, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    // Chọn doanh nghiệp: membership hoạt động đầu tiên (theo tenant id) của email, không có thì tenant active đầu tiên
    const emailHdr = req.headers["x-taki-one-email"];
    const email = typeof emailHdr === "string" ? emailHdr.trim() : "";
    let tenantId: string | undefined;
    let userId: string | undefined;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email])).rows[0];
      userId = u?.id;
      if (u) tenantId = (await workspacesOfUser(db, u.id)).map((w) => w!.tenant_id).sort()[0];
    }
    if (!tenantId) tenantId = (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0]?.id;
    if (!tenantId) return reply.status(404).send({ error: "NO_TENANT" });
    const tenant = (await db.system.query<{ id: string; name: string; timezone: string }>("SELECT id, name, timezone FROM tenants WHERE id = $1", [tenantId])).rows[0]!;

    // Menu trái cho vỏ: cùng nguồn với web (packages/contracts/src/nav.ts), lọc theo quyền của email trong doanh nghiệp đã chọn
    let perms: Set<import("@taki/contracts").Permission> | undefined;
    if (userId) {
      const mem = (await db.tenantTx(tenantId, (q) => q.query<{ roles: string[]; status: string }>("SELECT roles, status FROM memberships WHERE user_id = $1", [userId]), { userId })).rows[0];
      if (mem && mem.status === "active") perms = permissionsForRoles(mem.roles);
    }

    const today = localDate(clock.now(), tenant.timezone);
    const d7 = addDays(today, -6);
    const d30 = addDays(today, -29);
    const tq = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => db.tq<T>(tenantId!, sql, params);

    const spendSql = "SELECT coalesce(sum(f.value),0)::text AS v FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id WHERE e.entity_type = 'campaign' AND f.metric_key = 'spend' AND f.date BETWEEN $1 AND $2";
    const [s7, s30, camp, leads, rev, recs, cre, alerts] = await Promise.all([
      tq<{ v: string }>(spendSql, [d7, today]),
      tq<{ v: string }>(spendSql, [d30, today]),
      tq<{ n: string }>("SELECT count(*)::text AS n FROM ad_entities WHERE entity_type = 'campaign' AND delivery_status = 'active'"),
      tq<{ n: string }>("SELECT count(*) FILTER (WHERE status IN ('qualified','converted'))::text AS n FROM leads WHERE (created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2", [d30, today, tenant.timezone]),
      tq<{ v: string }>(
        `SELECT coalesce(sum(round(o.net_minor * a.weight)),0)::text AS v FROM attribution_assignments a JOIN orders o ON o.id = a.order_id AND o.tenant_id = a.tenant_id
         WHERE a.model_version = 'internal_v1' AND (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2`,
        [d30, today, tenant.timezone]
      ),
      tq<{ n: string }>("SELECT count(*)::text AS n FROM recommendations WHERE state = 'awaiting_approval'"),
      tq<{ n: string }>("SELECT count(*)::text AS n FROM creatives WHERE status = 'in_review'"),
      tq<{ n: string }>("SELECT count(*)::text AS n FROM alerts WHERE state <> 'resolved'")
    ]);

    const spend7 = Number(minor(s7[0]!.v));
    const spend30 = Number(minor(s30[0]!.v));
    const qualified = Number(leads[0]!.n);
    const internalRev = Number(minor(rev[0]!.v));
    const metrics: { key: string; label: string; value: number; unit: "VND" | "count" | "percent" }[] = [
      { key: "spend_7d", label: "Chi tiêu quảng cáo 7 ngày (số nền tảng báo cáo)", value: spend7, unit: "VND" },
      { key: "spend_30d", label: "Chi tiêu quảng cáo 30 ngày (số nền tảng báo cáo)", value: spend30, unit: "VND" },
      { key: "active_campaigns", label: "Chiến dịch đang chạy", value: Number(camp[0]!.n), unit: "count" }
    ];
    if (qualified > 0) metrics.push({ key: "cost_per_qualified_lead_30d", label: "Chi phí mỗi lead đạt 30 ngày (chi tiêu nền tảng / lead CRM)", value: Math.round(spend30 / qualified), unit: "VND" });
    if (spend30 > 0) metrics.push({ key: "roas_internal_30d", label: "ROAS nội bộ 30 ngày (doanh thu CRM phân bổ / chi tiêu, 320 = 3,2 lần)", value: Math.round((internalRev / spend30) * 1000) / 10, unit: "percent" });
    metrics.push(
      { key: "recommendations_awaiting_approval", label: "Đề xuất tối ưu chờ duyệt", value: Number(recs[0]!.n), unit: "count" },
      { key: "creatives_in_review", label: "Mẫu quảng cáo chờ kiểm duyệt", value: Number(cre[0]!.n), unit: "count" },
      { key: "open_alerts", label: "Cảnh báo chưa xử lý xong (gồm ngân sách, dữ liệu, kết nối)", value: Number(alerts[0]!.n), unit: "count" }
    );

    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId: tenant.id,
      tenantName: tenant.name,
      updatedAt: clock.nowIso(),
      metrics,
      nav: navForShell(perms),
      links: [
        { label: "Tổng quan điều hành", path: "/overview" },
        { label: "Chiến dịch", path: "/campaigns" },
        { label: "Đề xuất tối ưu", path: "/recommendations" },
        { label: "Mẫu quảng cáo", path: "/creatives" },
        { label: "Cảnh báo", path: "/alerts" },
        { label: "Mục tiêu và ngân sách", path: "/goals" },
        { label: "Doanh thu", path: "/revenue" }
      ]
    };
  });
}
