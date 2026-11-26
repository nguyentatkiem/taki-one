/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): đăng nhập một lần và số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (≥ 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404 như chưa từng tồn tại.
 * Nằm ngoài /api/v1 nên không qua hook phiên; tự xác thực bằng HMAC dùng chung.
 */
import type { FastifyInstance } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { buildTakiOneNav, permissionsForRoles, type Permission } from "@taki/contracts";
import { localParts } from "@taki/domain";
import { loadMembership, membershipActive } from "../context";
import type { ServerDeps } from "../server";

const MODULE_ID = "knowledge";

export interface AuthHelpers {
  createSession(req: any, reply: any, userId: string, userName: string, tenantId: string | null, remember: boolean, mfaVerified: boolean, via?: string): Promise<string>;
  workspacesOf(userId: string): Promise<{ tenant_id: string; name: string }[]>;
}

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}
function safeEq(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
const hmacB64 = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

export async function registerTakiOneRoutes(app: FastifyInstance, deps: ServerDeps, auth: AuthHelpers) {
  const { db, clock } = deps;
  const usedJti = new Map<string, number>();
  const hits = new Map<string, number[]>();

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const key = secret();
    if (!key) return reply.callNotFound();
    const nowMs = clock.now().getTime();
    const recent = (hits.get(req.ip) ?? []).filter((t) => nowMs - t < 60_000);
    recent.push(nowMs);
    hits.set(req.ip, recent);
    if (recent.length > 30) return reply.status(429).send({ error: "RATE_LIMITED" });
    const bad = () => reply.status(401).send({ error: "SSO_INVALID" });
    const assertion = (req.body as any)?.assertion;
    if (typeof assertion !== "string") return bad();
    const parts = assertion.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return bad();
    if (!safeEq(hmacB64(key, parts[0]), parts[1])) return bad();
    let p: any;
    try { p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { return bad(); }
    const nowS = Math.floor(Date.now() / 1000);
    if (!p || p.v !== 1 || p.aud !== MODULE_ID || typeof p.email !== "string" || !Number.isFinite(p.iat) || !Number.isFinite(p.exp) || typeof p.jti !== "string" || !p.jti) return bad();
    if (p.exp <= nowS || p.exp - p.iat > 120) return bad();
    for (const [j, e] of usedJti) if (e <= nowS) usedJti.delete(j);
    if (usedJti.has(p.jti)) return bad();
    usedJti.set(p.jti, p.exp);
    const user = (await db.system.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [p.email])).rows[0];
    const ws = user ? await auth.workspacesOf(user.id) : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    await auth.createSession(req, reply, user.id, user.name, tenantId, false, false, "TAKI ONE SSO");
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const key = secret();
    if (!key) return reply.callNotFound();
    const h = String(req.headers.authorization ?? "");
    const expected = createHmac("sha256", key).update(`summary:${MODULE_ID}`).digest("hex");
    if (!h.startsWith("Bearer ") || !safeEq(h.slice(7).trim(), expected)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let tenant: { id: string; name: string; timezone: string } | undefined;
    let navUserId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      if (u) {
        navUserId = u.id;
        const ws = await auth.workspacesOf(u.id);
        const ids = ws.map((w) => w.tenant_id).sort();
        if (ids[0]) tenant = (await db.system.query<{ id: string; name: string; timezone: string }>("SELECT id, name, timezone FROM tenants WHERE id = $1", [ids[0]])).rows[0];
      }
    }
    tenant ??= (await db.system.query<{ id: string; name: string; timezone: string }>("SELECT id, name, timezone FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0];
    if (!tenant) return reply.status(404).send({ error: "NO_TENANT" });

    const now = clock.now();
    const today = localParts(now, tenant.timezone).date;
    // Menu trái: dùng chung NAV_ENTRIES với web; lọc theo quyền của email nếu có vai trò hiện hành, không thì trả đầy đủ
    let can: ((p: Permission) => boolean) | undefined;
    if (navUserId) {
      const m = await loadMembership(db, tenant.id, navUserId);
      if (membershipActive(m, today)) { const perms = permissionsForRoles(m.roles); can = (p) => perms.has(p); }
    }
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    const n = async (sql: string, params: unknown[] = []) => Number((await db.tq<{ n: number }>(tenant!.id, sql, params))[0]?.n ?? 0);
    const metrics = [
      { key: "published_documents", label: "Tài liệu đã phát hành (đang phục vụ)", value: await n("SELECT count(*)::int AS n FROM documents WHERE lifecycle = 'active' AND current_version_id IS NOT NULL"), unit: "count" },
      { key: "pending_review_versions", label: "Bản chờ duyệt", value: await n("SELECT count(*)::int AS n FROM document_versions WHERE content_state = 'in_review'"), unit: "count" },
      { key: "draft_versions", label: "Bản nháp đang soạn", value: await n("SELECT count(*)::int AS n FROM document_versions WHERE content_state = 'draft'"), unit: "count" },
      { key: "review_overdue_documents", label: "Tài liệu quá hạn rà soát", value: await n("SELECT count(*)::int AS n FROM documents WHERE lifecycle = 'active' AND current_version_id IS NOT NULL AND review_due_at < $1::date", [today]), unit: "count" },
      { key: "active_sops", label: "SOP đang hiệu lực", value: await n("SELECT count(*)::int AS n FROM sop_definitions WHERE state = 'current'"), unit: "count" },
      { key: "verified_dna_statements", label: "Tuyên bố DNA đã xác nhận", value: await n("SELECT count(*)::int AS n FROM dna_statements WHERE status = 'verified'"), unit: "count" },
      { key: "open_knowledge_gaps", label: "Khoảng trống tri thức chưa đóng", value: await n("SELECT count(*)::int AS n FROM knowledge_gaps WHERE status NOT IN ('resolved','rejected')"), unit: "count" },
      { key: "ai_questions_7d", label: "Câu hỏi AI trong 7 ngày qua", value: await n("SELECT count(*)::int AS n FROM answers WHERE created_at >= $1", [weekAgo]), unit: "count" }
    ];
    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId: tenant.id,
      tenantName: tenant.name,
      updatedAt: clock.nowIso(),
      metrics,
      nav: buildTakiOneNav(can),
      links: [
        { label: "Tổng quan", path: "/dashboard" },
        { label: "Thư viện tài liệu", path: "/library" },
        { label: "DNA doanh nghiệp", path: "/dna" },
        { label: "SOP", path: "/sops" },
        { label: "Đọc bắt buộc", path: "/reading" },
        { label: "Hỏi AI", path: "/ask" },
        { label: "Duyệt tài liệu", path: "/approvals" },
        { label: "Sức khoẻ kho", path: "/health" }
      ]
    };
  });
}
