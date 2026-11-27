/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): đăng nhập một lần và số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (≥ 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404 như chưa từng tồn tại.
 * Nằm ngoài /api/v1 nên không qua hook phiên; tự xác thực bằng HMAC dùng chung.
 */
import type { FastifyInstance } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { ROLES, buildTakiOneNav, permissionsForRoles, type Permission } from "@taki/contracts";
import { fold, localParts } from "@taki/domain";
import { buildCtx, loadMembership, membershipActive, type Ctx, type SessionInfo } from "../context";
import { approvalHandler } from "../lib/approvals";
import { membersLite } from "../lib/common";
import { visibleApprovals } from "./modules/g2-approvals";
import { canSeeStatement, loadRefs, loadStatements, statementViews } from "../lib/g3-dna";
import type { ServerDeps } from "../server";
import { visibleDocuments } from "../lib/access";
import { visibleSops } from "../lib/g4-sop";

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

  type TenantRow = { id: string; name: string; timezone: string };
  /** Chọn doanh nghiệp theo email (membership đầu tiên theo id), không có thì doanh nghiệp hoạt động đầu tiên. */
  async function pickTenant(email: string): Promise<{ tenant: TenantRow; userId: string | null } | null> {
    let tenant: TenantRow | undefined;
    let userId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      if (u) {
        userId = u.id;
        const ws = await auth.workspacesOf(u.id);
        const ids = ws.map((w) => w.tenant_id).sort();
        if (ids[0]) tenant = (await db.system.query<TenantRow>("SELECT id, name, timezone FROM tenants WHERE id = $1", [ids[0]])).rows[0];
      }
    }
    tenant ??= (await db.system.query<TenantRow>("SELECT id, name, timezone FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0];
    return tenant ? { tenant, userId } : null;
  }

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

    const picked = await pickTenant(String(req.headers["x-taki-one-email"] ?? "").trim());
    if (!picked) return reply.status(404).send({ error: "NO_TENANT" });
    const { tenant, userId: navUserId } = picked;

    const now = clock.now();
    const today = localParts(now, tenant.timezone).date;
    // Menu trái: dùng chung NAV_ENTRIES với web; lọc theo quyền của email nếu có vai trò hiện hành, không thì trả đầy đủ
    let can: ((p: Permission) => boolean) | undefined;
    let access: Record<string, unknown> | undefined;
    if (navUserId) {
      const m = await loadMembership(db, tenant.id, navUserId);
      if (membershipActive(m, today)) {
        const perms = permissionsForRoles(m.roles);
        can = (p) => perms.has(p);
        const u = (await db.system.query<{ email: string; mfa_enabled: boolean }>("SELECT email, mfa_enabled FROM users WHERE id = $1", [navUserId])).rows[0];
        access = accessOf(m.roles, perms, u?.email ?? "", u ? Boolean(u.mfa_enabled) : null);
      }
    }
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    const n = async (sql: string, params: unknown[] = []) => Number((await db.tq<{ n: number }>(tenant.id, sql, params))[0]?.n ?? 0);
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
      ...(access ? { access } : {}),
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

  /** v1.2 mục 5: yêu cầu chờ duyệt. Có email: đúng tập người đó thấy trong app (visibleApprovals); không email: hàng chờ cả tenant. */
  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const key = secret();
    if (!key) return reply.callNotFound();
    const h = String(req.headers.authorization ?? "");
    const expected = createHmac("sha256", key).update(`approvals:${MODULE_ID}`).digest("hex");
    if (!h.startsWith("Bearer ") || !safeEq(h.slice(7).trim(), expected)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const picked = await pickTenant(String(req.headers["x-taki-one-email"] ?? "").trim());
    if (!picked) return reply.status(404).send({ error: "NO_TENANT" });
    const { tenant, userId } = picked;
    const nowMs = clock.now().getTime();

    type Item = { id: string; title: string; kind: string; amountVnd: number | null; status: "pending" | "overdue"; priority: "high" | "medium" | "low" | null; requester: string | null; createdAt: string; dueAt: string | null; path: string };
    const toIso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    const build = (id: string, title: string, kind: string, requester: string | null, createdAt: string, dueAt: string | null, path: string): Item => {
      const overdue = dueAt !== null && Date.parse(dueAt) < nowMs;
      // Ưu tiên suy ra từ hạn thật: quá hạn = cao, còn ≤ 2 ngày = trung bình, còn lại = thấp; không có hạn = null
      const priority = dueAt === null ? null : overdue ? "high" : Date.parse(dueAt) - nowMs <= 2 * 86_400_000 ? "medium" : "low";
      return { id, title: title.slice(0, 200), kind: kind.slice(0, 40), amountVnd: null, status: overdue ? "overdue" : "pending", priority, requester, createdAt, dueAt, path };
    };
    const KIND: Record<string, string> = { document_version: "Duyệt tài liệu", release: "Phát hành", bundle: "Gói agent", run_migration: "Chuyển phiên bản SOP", dna_statement: "Xác minh DNA", dna_exception: "Ngoại lệ DNA", sop_exception: "Ngoại lệ SOP", restore_release: "Khôi phục bản", acl_change: "Đổi phân quyền" };

    let items: Item[] = [];
    if (userId) {
      const m = await loadMembership(db, tenant.id, userId);
      const today = localParts(clock.now(), tenant.timezone).date;
      if (!membershipActive(m, today)) return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, total: 0, items: [] };
      const session: SessionInfo = { id: "taki-one", user_id: userId, tenant_id: tenant.id, mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
      const ctx: Ctx = await buildCtx(req, deps, session);
      // Người duyệt/phát hành thấy hàng chờ trong quyền; người khác chỉ thấy yêu cầu do chính mình gửi/soạn (logic sẵn có của app)
      const { rows } = await visibleApprovals(ctx);
      const pending = rows.filter((a) => a.state === "pending" && !(a.version_id && a.current_hash && a.current_hash !== a.content_hash));
      const people = await membersLite(ctx, pending.map((a) => a.requested_by));
      for (const a of pending) {
        items.push(build(a.id, a.title, KIND[a.object_type] ?? approvalHandler(a.object_type)?.label ?? "Phê duyệt", people.get(a.requested_by)?.display_name ?? null, toIso(a.created_at)!, toIso(a.due_at), `/approvals?open=${a.id}`));
      }
      if (ctx.has("dna.verify")) {
        const sts = await ctx.q<{ id: string; code: string; claim: string; created_by: string; created_at: string }>("SELECT id, code, claim, created_by, created_at FROM dna_statements WHERE status = 'pending_verification'");
        const ppl = await membersLite(ctx, sts.map((x) => x.created_by));
        for (const x of sts) items.push(build(x.id, `Xác minh ${x.code}: ${x.claim}`, KIND.dna_statement, ppl.get(x.created_by)?.display_name ?? null, toIso(x.created_at)!, null, `/dna/statements/${x.id}`));
      }
    } else {
      const q = <T extends Record<string, unknown>>(sql: string) => db.tq<T>(tenant.id, sql, []);
      const rows = await q<{ id: string; title: string; object_type: string; requested_by: string; created_at: string; due_at: string | null }>("SELECT id, title, object_type, requested_by, created_at, due_at FROM approvals WHERE state = 'pending' AND NOT (version_id IS NOT NULL AND EXISTS (SELECT 1 FROM document_versions v WHERE v.id = approvals.version_id AND v.content_hash <> approvals.content_hash))");
      const sts = await q<{ id: string; code: string; claim: string; created_by: string; created_at: string }>("SELECT id, code, claim, created_by, created_at FROM dna_statements WHERE status = 'pending_verification'");
      const ids = [...new Set([...rows.map((r) => r.requested_by), ...sts.map((r) => r.created_by)])];
      const names = new Map((ids.length ? await db.tq<{ id: string; display_name: string }>(tenant.id, "SELECT id, display_name FROM members WHERE id = ANY($1)", [ids]) : []).map((r) => [r.id, r.display_name]));
      for (const a of rows) items.push(build(a.id, a.title, KIND[a.object_type] ?? "Phê duyệt", names.get(a.requested_by) ?? null, toIso(a.created_at)!, toIso(a.due_at), `/approvals?open=${a.id}`));
      for (const x of sts) items.push(build(x.id, `Xác minh ${x.code}: ${x.claim}`, KIND.dna_statement, names.get(x.created_by) ?? null, toIso(x.created_at)!, null, `/dna/statements/${x.id}`));
    }
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, total: items.length, items: items.slice(0, 50) };
  });

  /**
   * v1.5 mục 8: tri thức cho trợ lý AI của TAKI ONE. Chỉ tuyên bố DNA đã xác nhận (status = verified) mà tài khoản đọc được
   * (dna.read + canSeeStatement, nguồn bị che nếu không đọc được tài liệu nguồn — dùng statementViews như trang /dna).
   * Không có email, tài khoản lạ, membership hết hiệu lực hoặc thiếu dna.read → 403.
   */
  app.get("/api/taki/v1/brain", async (req, reply) => {
    const key = secret();
    if (!key) return reply.callNotFound();
    const h = String(req.headers.authorization ?? "");
    const expected = createHmac("sha256", key).update(`brain:${MODULE_ID}`).digest("hex");
    if (!h.startsWith("Bearer ") || !safeEq(h.slice(7).trim(), expected)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    if (!email) return reply.status(403).send({ error: "FORBIDDEN" });
    const picked = await pickTenant(email);
    if (!picked?.userId) return reply.status(403).send({ error: "FORBIDDEN" });
    const { tenant, userId } = picked;
    const m = await loadMembership(db, tenant.id, userId);
    if (!membershipActive(m, localParts(clock.now(), tenant.timezone).date)) return reply.status(403).send({ error: "FORBIDDEN" });
    const session: SessionInfo = { id: "taki-one", user_id: userId, tenant_id: tenant.id, mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
    const ctx: Ctx = await buildCtx(req, deps, session);
    if (!ctx.has("dna.read") && !ctx.has("sop.read")) return reply.status(403).send({ error: "FORBIDDEN" });
    const demo = Boolean((await db.system.query<{ is_demo: boolean }>("SELECT is_demo FROM tenants WHERE id = $1", [tenant.id])).rows[0]?.is_demo);
    const refs = ctx.has("dna.read") ? await loadRefs(ctx) : null;
    const rows = ctx.has("dna.read") ? (await loadStatements(ctx, "s.status = 'verified'")).filter((x) => canSeeStatement(ctx, x)) : [];
    const views = refs ? await statementViews(ctx, rows, refs) : [];
    const ddmm = (v: string | null) => (v ? v.slice(0, 10).split("-").reverse().join("/") : null);
    const items = views
      .filter((v) => v.status.key === "verified")
      .slice(0, 300)
      .map((v) => {
        const topic = v.question ?? v.field_label ?? v.code;
        const text = `${v.claim}${v.scope_label ? ` (Phạm vi: ${v.scope_label})` : ""}`.replace(/\s+/g, " ").trim().slice(0, 2000);
        const src = [v.code, v.source ? (v.source.visible ? `nguồn ${v.source.label}` : v.source.label) : null, v.verified_by ? `xác nhận bởi ${v.verified_by.display_name}${v.verified_at ? ` ${ddmm(v.verified_at)}` : ""}` : null].filter(Boolean).join(" · ");
        return { id: v.id, kind: "dna", title: `${v.pillar_name ?? v.pillar} · ${topic}`.slice(0, 200), text, status: "verified", source: src.slice(0, 300), path: `/dna?pillar=${encodeURIComponent(v.pillar)}`, demo };
      });
    // v1.8 mục 12: SOP đang hiện hành mà người xem đọc được (visibleSops = quyền tài liệu + trạng thái như trang /sops).
    // Chỉ đưa mục đích, phạm vi, điểm kích hoạt và tên các bước; không chép nội dung tài liệu.
    const sops = ctx.has("sop.read") ? (await visibleSops(ctx)).filter((v) => v.state === "current") : [];
    const sopItems = sops.map((v) => {
      const steps = (v.sop.definition?.steps ?? []).map((st, i) => `${i + 1}. ${st.title ?? st.id}${st.role ? ` (${st.role})` : ""}`).join("; ");
      const text = [`Mục đích: ${v.sop.purpose}`, `Phạm vi: ${v.sop.scope_label}`, v.sop.trigger ? `Kích hoạt: ${v.sop.trigger}` : null, steps ? `Các bước: ${steps}` : null].filter(Boolean).join("\n").replace(/[ \t]+/g, " ").slice(0, 2000);
      return { id: `sop_${v.sop.id}`, kind: "sop", title: `${v.sop.code} · ${v.sop.title}`.slice(0, 200), text, status: "published", source: `${v.sop.code} · bản ${v.sop.version_label} · tài liệu ${v.doc.code}`.slice(0, 300), path: `/sops/${v.sop.id}`, demo: demo || Boolean(v.sop.is_demo) };
    });
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, updatedAt: clock.nowIso(), items: [...items, ...sopItems].slice(0, 300) };
  });

  /**
   * v1.6 mục 9: tìm kiếm xuyên hệ. Tài liệu (visibleDocuments = ACL), SOP (visibleSops), tuyên bố DNA hiện hành (canSeeStatement).
   * So khớp mã, tiêu đề, câu hỏi; không trả nội dung tài liệu.
   */
  app.get("/api/taki/v1/search", async (req, reply) => {
    const key = secret();
    if (!key) return reply.callNotFound();
    const h = String(req.headers.authorization ?? "");
    const expected = createHmac("sha256", key).update(`search:${MODULE_ID}`).digest("hex");
    if (!h.startsWith("Bearer ") || !safeEq(h.slice(7).trim(), expected)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    const picked = email ? await pickTenant(email) : null;
    if (!picked?.userId) return reply.status(403).send({ error: "FORBIDDEN" });
    const { tenant, userId } = picked;
    const m = await loadMembership(db, tenant.id, userId);
    if (!membershipActive(m, localParts(clock.now(), tenant.timezone).date)) return reply.status(403).send({ error: "FORBIDDEN" });
    const qs = (req.query ?? {}) as { q?: unknown; limit?: unknown };
    const needle = fold(String(qs.q ?? "").trim().slice(0, 100));
    const limit = Math.min(20, Math.max(1, Number(qs.limit) || 8));
    if (needle.length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };
    const session: SessionInfo = { id: "taki-one", user_id: userId, tenant_id: tenant.id, mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
    const ctx: Ctx = await buildCtx(req, deps, session);
    type Item = { type: string; title: string; subtitle: string; path: string; score: number };
    const out: Item[] = [];
    const rank = (code: string, title: string) => (fold(code) === needle ? 0 : fold(title).startsWith(needle) || fold(code).startsWith(needle) ? 1 : 2);
    const TYPE: Record<string, string> = { knowledge: "Tài liệu", policy: "Chính sách", dna: "Tài liệu DNA", sop: "Tài liệu SOP", checklist: "Checklist", faq: "Hỏi đáp" };
    const sopDocs = new Set<string>();
    if (ctx.has("sop.read")) {
      for (const v of await visibleSops(ctx)) {
        if (v.state !== "current") continue;
        sopDocs.add(v.doc.id);
        if (!`${fold(v.sop.code)} ${fold(v.sop.title)} ${fold(v.doc.code)}`.includes(needle)) continue;
        out.push({ type: "SOP", title: v.sop.title, subtitle: `${v.sop.code} · ${v.sop.scope_label}`, path: `/sops/${v.sop.id}`, score: rank(v.sop.code, v.sop.title) });
      }
    }
    if (ctx.has("doc.read")) {
      for (const d of await visibleDocuments(ctx)) {
        if (sopDocs.has(d.id) || ["soft_deleted", "purged"].includes(d.lifecycle)) continue;
        if (!`${fold(d.code)} ${fold(d.title)}`.includes(needle)) continue;
        out.push({ type: TYPE[d.type] ?? "Tài liệu", title: d.title, subtitle: `${d.code}${d.lifecycle === "archived" ? " · Lưu trữ" : ""}`, path: `/documents/${d.id}`, score: rank(d.code, d.title) });
      }
    }
    if (ctx.has("dna.read")) {
      const refs = await loadRefs(ctx);
      const rows = (await loadStatements(ctx, "s.status = 'verified'")).filter((x) => canSeeStatement(ctx, x));
      for (const v of await statementViews(ctx, rows, refs)) {
        const topic = v.question ?? v.field_label ?? v.code;
        if (!`${fold(v.code)} ${fold(topic)} ${fold(v.pillar_name ?? v.pillar)}`.includes(needle)) continue;
        out.push({ type: "DNA doanh nghiệp", title: topic, subtitle: `${v.code} · ${v.pillar_name ?? v.pillar}`, path: `/dna?pillar=${encodeURIComponent(v.pillar)}`, score: rank(v.code, topic) + 0.5 });
      }
    }
    out.sort((a, b) => a.score - b.score || a.title.localeCompare(b.title, "vi"));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, items: out.slice(0, limit).map(({ score: _s, ...i }) => i) };
  });
}

/**
 * v1.3 mục 6: quyền thật của tài khoản SSO, từ bảng ROLES (permissionsForRoles). Thao tác trên tài liệu cụ thể còn cần grant bản ghi (ACL);
 * đây là quyền theo vai trò. Ánh xạ:
 * - read: doc.read | dna.read | sop.read
 * - create: doc.create | doc.edit | doc.contribute | dna.contribute | sop.design
 * - approve: approval.decide | dna.verify | release.publish
 * - export: doc.export
 * - admin: admin.roles | acl.manage
 */
export function accessOf(roles: string[], perms: Set<Permission>, email: string, mfa: boolean | null) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (any("dna.read")) sensitive.push("DNA doanh nghiệp (tuyên bố nội bộ)");
  if (any("audit.read")) sensitive.push("Nhật ký kiểm toán");
  if (any("acl.inspect")) sensitive.push("Quyền hiệu lực trên tài liệu");
  if (any("learning.report")) sensitive.push("Báo cáo đọc và đào tạo theo người");
  if (any("retention.manage")) sensitive.push("Lưu giữ và giữ pháp lý");
  return {
    account: email,
    roles: roles.map((r) => ({ key: r, label: ROLES[r]?.label ?? r })),
    can: {
      read: any("doc.read", "dna.read", "sop.read"),
      create: any("doc.create", "doc.edit", "doc.contribute", "dna.contribute", "sop.design"),
      approve: any("approval.decide", "dna.verify", "release.publish"),
      export: any("doc.export"),
      admin: any("admin.roles", "acl.manage")
    },
    mfa,
    sensitive: sensitive.slice(0, 6),
    adminPath: "/admin/permissions"
  };
}
