/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): SSO một lần + số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404.
 * Biến môi trường được đọc mỗi request để launcher/test đặt sau khi dựng server.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { localDate } from "@taki/domain";
import { ACTION_KIND_LABEL, navForShell, permissionsForRoles, type Permission } from "@taki/contracts";
import { errorBody, minor } from "../http";
import { roleLabel } from "./settings";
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
    let access: ReturnType<typeof accessOf> | undefined;
    if (userId) {
      const mem = (await db.tenantTx(tenantId, (q) => q.query<{ roles: string[]; status: string }>("SELECT roles, status FROM memberships WHERE user_id = $1", [userId]), { userId })).rows[0];
      if (mem && mem.status === "active") {
        perms = permissionsForRoles(mem.roles);
        const u = (await db.system.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [userId])).rows[0];
        access = accessOf(mem.roles, perms, u?.email ?? email);
      }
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
      ...(access ? { access } : {}),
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

  // ---- Yêu cầu chờ duyệt (BRIDGE_CONTRACT mục 5): chỉ đọc, lọc theo quyền duyệt của email trong app ----
  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(req, reply);
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const want = createHmac("sha256", key).update(`approvals:${MODULE_ID}`).digest("hex");
    if (!token || !eq(token, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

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
    const tid = tenantId;
    const tq = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => db.tq<T>(tid, sql, params);

    // Quyền và phạm vi: không email = hàng chờ cả doanh nghiệp; có email = chỉ mục người đó có quyền duyệt trong phạm vi của họ
    let can = (_p: Permission) => true;
    let brands: string[] | null = null;
    let accounts: string[] | null = null;
    let unscoped = true;
    if (email) {
      const mem = userId
        ? (await db.tenantTx(tid, (q) => q.query<{ roles: string[]; status: string; scope_json: { brand_ids: string[] | null; account_ids: string[] | null } | null }>("SELECT roles, status, scope_json FROM memberships WHERE user_id = $1", [userId]), { userId })).rows[0]
        : undefined;
      const perms = mem && mem.status === "active" ? permissionsForRoles(mem.roles) : new Set<Permission>();
      can = (p) => perms.has(p);
      const sc = mem?.scope_json ?? { brand_ids: null, account_ids: null };
      if (sc.brand_ids || sc.account_ids) {
        unscoped = false;
        if (sc.brand_ids) brands = (await tq<{ id: string }>("WITH RECURSIVE t AS (SELECT id FROM brands WHERE id = ANY($1) UNION SELECT b.id FROM brands b JOIN t ON b.parent_brand_id = t.id) SELECT id FROM t", [sc.brand_ids])).map((r) => r.id);
        accounts = (await tq<{ id: string }>("SELECT id FROM ad_accounts WHERE ($1::text[] IS NULL OR brand_id = ANY($1)) AND ($2::text[] IS NULL OR id = ANY($2))", [brands, sc.account_ids])).map((r) => r.id);
      }
    }

    const nowMs = clock.now().getTime();
    type Item = { id: string; title: string; kind: string; amountVnd: number | null; status: "pending" | "overdue"; priority: "high" | "medium" | "low" | null; requester: string | null; createdAt: string; dueAt: string | null; path: string };
    const items: Item[] = [];
    let total = 0;
    const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    const mk = (id: string, title: string, kind: string, amount: unknown, priority: Item["priority"], requester: string | null, created: unknown, due: unknown, path: string): Item => {
      const dueAt = iso(due);
      const n = amount === null || amount === undefined ? null : Number(minor(amount));
      return { id, title: title.slice(0, 200), kind: kind.slice(0, 40), amountVnd: n !== null && Number.isFinite(n) ? n : null, status: dueAt && Date.parse(dueAt) < nowMs ? "overdue" : "pending", priority, requester, createdAt: iso(created)!, dueAt, path };
    };
    const count = async (sql: string, params: unknown[]) => Number((await tq<{ n: string }>(sql, params))[0]!.n);

    if (can("recommendation.approve")) {
      const w = "state = 'awaiting_approval' AND ($1::text[] IS NULL OR account_id = ANY($1))";
      total += await count(`SELECT count(*)::text AS n FROM recommendations WHERE ${w}`, [accounts]);
      const rows = await tq<any>(`SELECT r.id, r.kind, r.title, r.priority, r.estimated_budget_delta_minor, r.created_by, r.created_at, r.expires_at, u.name AS creator FROM recommendations r LEFT JOIN users u ON u.id = r.created_by WHERE ${w.replace(/\b(state|account_id)\b/g, "r.$1")} ORDER BY r.created_at DESC, r.id LIMIT 50`, [accounts]);
      for (const r of rows) items.push(mk(r.id, r.title, ACTION_KIND_LABEL[r.kind as keyof typeof ACTION_KIND_LABEL] ?? r.kind, r.estimated_budget_delta_minor, r.priority, String(r.created_by).startsWith("agent:") ? null : (r.creator ?? null), r.created_at, r.expires_at, `/recommendations/${r.id}`));
    }
    if (can("creative.approve")) {
      const w = "status = 'in_review' AND ($1::text[] IS NULL OR brand_id = ANY($1))";
      total += await count(`SELECT count(*)::text AS n FROM creatives WHERE ${w}`, [brands]);
      const rows = await tq<any>(`SELECT c.id, c.name, c.created_at, c.updated_at, u.name AS creator FROM creatives c LEFT JOIN users u ON u.id = c.created_by WHERE ${w.replace(/\b(status|brand_id)\b/g, "c.$1")} ORDER BY c.updated_at DESC, c.id LIMIT 50`, [brands]);
      for (const r of rows) items.push(mk(r.id, `Kiểm duyệt mẫu quảng cáo: ${r.name}`, "Mẫu quảng cáo", null, null, r.creator ?? null, r.updated_at ?? r.created_at, null, `/creatives/${r.id}`));
    }
    if (unscoped && can("allocation.manage") && (can("recommendation.approve") || can("goal.approve"))) {
      total += await count("SELECT count(*)::text AS n FROM allocation_scenarios WHERE state = 'awaiting_approval'", []);
      const rows = await tq<any>("SELECT s.id, s.name, s.vector, s.updated_at, u.name AS creator FROM allocation_scenarios s LEFT JOIN users u ON u.id = s.created_by WHERE s.state = 'awaiting_approval' ORDER BY s.updated_at DESC, s.id LIMIT 50");
      for (const r of rows) {
        const sum = Object.values((r.vector ?? {}) as Record<string, unknown>).reduce<number>((a, v) => a + Number(minor(v)), 0);
        items.push(mk(r.id, `Duyệt phân bổ ngân sách: ${r.name}`, "Phân bổ ngân sách", Number.isFinite(sum) && sum > 0 ? sum : null, null, r.creator ?? null, r.updated_at, null, `/allocation/scenarios/${r.id}`));
      }
    }
    if (can("goal.approve")) {
      const w = "state = 'validated' AND ($1::text[] IS NULL OR scope_brand_id = ANY($1))";
      total += await count(`SELECT count(*)::text AS n FROM goal_plans WHERE ${w}`, [brands]);
      const rows = await tq<any>(`SELECT g.id, g.name, g.assumptions, g.updated_at, u.name AS creator FROM goal_plans g LEFT JOIN users u ON u.id = g.owner_id WHERE ${w.replace(/\b(state|scope_brand_id)\b/g, "g.$1")} ORDER BY g.updated_at DESC, g.id LIMIT 50`, [brands]);
      for (const r of rows) items.push(mk(r.id, `Duyệt KPI và ngân sách: ${r.name}`, "Mục tiêu và ngân sách", r.assumptions?.budget_ceiling_minor ?? null, null, r.creator ?? null, r.updated_at, null, "/goals"));
    }
    items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id.localeCompare(b.id)));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tid, total, items: items.slice(0, 50) };
  });

  // ---- Tìm kiếm xuyên hệ (BRIDGE_CONTRACT mục 9): chiến dịch, tài khoản quảng cáo, đề xuất; lọc quyền + phạm vi như trang danh sách ----
  app.get("/api/taki/v1/search", async (req, reply) => {
    const key = secret();
    if (!key) return notFound(req, reply);
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const want = createHmac("sha256", key).update(`search:${MODULE_ID}`).digest("hex");
    if (!token || !eq(token, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const emailHdr = req.headers["x-taki-one-email"];
    const email = typeof emailHdr === "string" ? emailHdr.trim() : "";
    const u = email ? (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email])).rows[0] : undefined;
    const tenantId = u ? (await workspacesOfUser(db, u.id)).map((w) => w!.tenant_id).sort()[0] : undefined;
    const mem = u && tenantId
      ? (await db.tenantTx(tenantId, (q) => q.query<{ roles: string[]; status: string; scope_json: { brand_ids: string[] | null; account_ids: string[] | null } | null }>("SELECT roles, status, scope_json FROM memberships WHERE user_id = $1", [u.id]), { userId: u.id })).rows[0]
      : undefined;
    if (!u || !tenantId || !mem || mem.status !== "active") return reply.status(403).send({ error: "FORBIDDEN" });
    const perms = permissionsForRoles(mem.roles);
    const query = req.query as { q?: string; limit?: string };
    const words = foldText(String(query.q ?? "")).split(/\s+/).filter(Boolean);
    const limit = Math.min(20, Math.max(1, Number(query.limit) || 8));
    if (words.join("").length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };

    const tq = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => db.tq<T>(tenantId, sql, params);
    // Phạm vi tài khoản giống ctx.scopedAccountIds(): null = toàn tenant
    const sc = mem.scope_json ?? { brand_ids: null, account_ids: null };
    let scope: string[] | null = null;
    if (sc.brand_ids || sc.account_ids) {
      const brands = sc.brand_ids
        ? (await tq<{ id: string }>("WITH RECURSIVE t AS (SELECT id FROM brands WHERE id = ANY($1) UNION SELECT b.id FROM brands b JOIN t ON b.parent_brand_id = t.id) SELECT id FROM t", [sc.brand_ids])).map((r) => r.id)
        : null;
      scope = (await tq<{ id: string }>("SELECT id FROM ad_accounts WHERE ($1::text[] IS NULL OR brand_id = ANY($1)) AND ($2::text[] IS NULL OR id = ANY($2))", [brands, sc.account_ids])).map((r) => r.id);
    }
    const PROVIDER: Record<string, string> = { meta: "Meta", google: "Google", tiktok: "TikTok" };
    type Hit = { type: string; title: string; subtitle: string; path: string; score: number };
    const hits: Hit[] = [];
    const score = (...fields: (string | null | undefined)[]) => {
      const hay = foldText(fields.filter(Boolean).join(" "));
      if (!words.every((w) => hay.includes(w))) return 0;
      const title = foldText(fields[0] ?? "");
      return title.startsWith(words.join(" ")) ? 3 : title.includes(words.join(" ")) ? 2 : 1;
    };
    if (perms.has("campaign.read")) {
      const rows = await tq<any>(
        `SELECT e.id, e.name, e.external_id, e.delivery_status, a.provider, a.name AS account_name FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id
         WHERE e.entity_type = 'campaign' AND ($1::text[] IS NULL OR e.account_id = ANY($1))`, [scope]);
      for (const r of rows) {
        const s = score(r.name, r.external_id, r.account_name);
        if (s) hits.push({ type: "Chiến dịch", title: r.name, subtitle: `${PROVIDER[r.provider] ?? r.provider} · ${r.account_name} · ${r.delivery_status}`, path: `/campaigns/${encodeURIComponent(r.id)}`, score: s + 0.3 });
      }
    }
    if (perms.has("account.read")) {
      const rows = await tq<any>("SELECT id, name, provider, external_id FROM ad_accounts WHERE ($1::text[] IS NULL OR id = ANY($1))", [scope]);
      for (const r of rows) {
        const s = score(r.name, r.external_id);
        if (s) hits.push({ type: "Tài khoản quảng cáo", title: r.name, subtitle: `${PROVIDER[r.provider] ?? r.provider} · ${r.external_id}`, path: `/ad-accounts?account=${encodeURIComponent(r.id)}`, score: s + 0.2 });
      }
    }
    if (perms.has("recommendation.read")) {
      const rows = await tq<any>(
        `SELECT r.id, r.title, r.kind, r.state, e.name AS target_name FROM recommendations r LEFT JOIN ad_entities e ON e.id = r.target_id AND e.tenant_id = r.tenant_id
         WHERE ($1::text[] IS NULL OR r.account_id = ANY($1)) ORDER BY r.created_at DESC LIMIT 500`, [scope]);
      for (const r of rows) {
        const s = score(r.title, r.target_name);
        if (s) hits.push({ type: "Đề xuất tối ưu", title: String(r.title), subtitle: `${ACTION_KIND_LABEL[r.kind as keyof typeof ACTION_KIND_LABEL] ?? r.kind}${r.target_name ? ` · ${r.target_name}` : ""} · ${r.state}`, path: `/recommendations/${encodeURIComponent(r.id)}`, score: s });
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
 * v1.3 mục 6: quyền thật của tài khoản SSO theo bảng ROLES (permissionsForRoles), cùng nguồn server dùng để kiểm mọi request. Ánh xạ:
 * - read: overview.read | campaign.read
 * - create: campaign.plan | campaign_draft.manage | creative.edit | recommendation.create | goal.manage
 * - approve: recommendation.approve | creative.approve | goal.approve | policy.approve
 * - export: report.export | pii.export | audit.export
 * - admin: member.manage
 * Hệ Ads không có MFA → mfa: null.
 */
export function accessOf(roles: string[], perms: Set<Permission>, email: string) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (any("revenue.read")) sensitive.push("Doanh thu CRM gán cho quảng cáo");
  if (any("allocation.manage")) sensitive.push("Phân bổ ngân sách quảng cáo");
  if (any("pii.export")) sensitive.push("Dữ liệu cá nhân của lead");
  if (any("account.connect", "account.manage")) sensitive.push("Kết nối tài khoản quảng cáo");
  if (any("audit.read")) sensitive.push("Nhật ký kiểm toán");
  if (any("member.read")) sensitive.push("Thành viên và vai trò");
  return {
    account: email,
    roles: roles.map((r) => ({ key: r, label: roleLabel(r) })),
    can: {
      read: any("overview.read", "campaign.read"),
      create: any("campaign.plan", "campaign_draft.manage", "creative.edit", "recommendation.create", "goal.manage"),
      approve: any("recommendation.approve", "creative.approve", "goal.approve", "policy.approve"),
      export: any("report.export", "pii.export", "audit.export"),
      admin: any("member.manage")
    },
    mfa: null,
    sensitive: sensitive.slice(0, 6),
    adminPath: "/settings?tab=roles"
  };
}
