/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): SSO một lần + số liệu tóm tắt. Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự),
 * không có thì mọi route /api/taki/v1/* trả 404. Route nằm ngoài /api/v1 nên không đi qua hook phiên của server.ts.
 * SSO tái dùng đúng createSession của đăng nhập mật khẩu (cùng bảng sessions, cookie, thời hạn, audit), bỏ bước mật khẩu/MFA.
 */
import type { FastifyInstance } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { navGroups, permissionsForRoles, ROLES, type Permission } from "@taki/contracts";
import { localParts } from "@taki/domain";
import type { ServerDeps } from "../server";
import type { registerAuthRoutes } from "./auth";
import { registerTakiOneLinkRoutes } from "./taki-one-link";

const MODULE_ID = "crm";
const SSO_LABEL = "TAKI ONE SSO";
const LINKS = [
  { label: "Tổng quan", path: "/dashboard" },
  { label: "Lead", path: "/leads" },
  { label: "Khách hàng", path: "/customers" },
  { label: "Pipeline", path: "/pipeline" },
  { label: "Báo giá", path: "/quotes" },
  { label: "Đơn hàng", path: "/orders" },
  { label: "Thanh toán", path: "/payments" },
  { label: "Dự báo", path: "/forecast" }
];

const APPROVAL_KIND: Record<string, string> = { quote_version: "Giảm giá báo giá", price_change: "Đề xuất giá", sequence: "Chuỗi chăm sóc", pipeline_config: "Cấu hình pipeline", won_evidence: "Chốt thắng", agent: "AI Agent" };


/**
 * Mục 6 hợp đồng (v1.3): quyền thật của tài khoản SSO, suy từ permissionsForRoles (cùng nguồn với kiểm quyền API).
 * Ánh xạ: read = customer.read | lead.read | opportunity.read; create = lead.create | customer.edit | opportunity.edit;
 * approve = quote.approve | price.approve | sequence.approve | agent.approve; export = data.export; admin = admin.roles.
 */
export function accessOf(account: string, roles: string[], perms: Set<Permission>, mfa: boolean) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (perms.has("customer.read")) sensitive.push("Hồ sơ và liên hệ khách hàng");
  if (perms.has("inbox.read")) sensitive.push("Hội thoại với khách");
  if (perms.has("payment.read")) sensitive.push("Thanh toán của khách");
  if (perms.has("report.org")) sensitive.push("Báo cáo toàn doanh nghiệp");
  if (perms.has("audit.read")) sensitive.push("Nhật ký kiểm toán");
  return {
    account,
    roles: [...new Set(roles)].map((key) => ({ key, label: ROLES[key]?.label ?? key })),
    can: {
      read: any("customer.read", "lead.read", "opportunity.read"),
      create: any("lead.create", "customer.edit", "opportunity.edit"),
      approve: any("quote.approve", "price.approve", "sequence.approve", "agent.approve"),
      export: perms.has("data.export"),
      admin: perms.has("admin.roles")
    },
    mfa,
    sensitive: sensitive.slice(0, 6),
    adminPath: "/admin/roles"
  };
}

type AuthApi = Awaited<ReturnType<typeof registerAuthRoutes>>;

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function registerTakiOneRoutes(app: FastifyInstance, deps: ServerDeps, auth: AuthApi) {
  const { db, clock } = deps;
  const usedJti = new Map<string, number>(); // jti -> exp (giây)
  const hits = new Map<string, { n: number; reset: number }>();

  const rateLimited = (ip: string) => {
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || h.reset < now) {
      if (hits.size > 2000) hits.clear();
      hits.set(ip, { n: 1, reset: now + 60_000 });
      return false;
    }
    return ++h.n > 30;
  };

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    if (rateLimited(req.ip)) return reply.status(429).send({ error: "RATE_LIMITED" });
    const assertion = (req.body as any)?.assertion;
    const bad = (code = "SSO_INVALID") => reply.status(401).send({ error: code });
    if (typeof assertion !== "string" || assertion.length > 4096) return bad();
    const parts = assertion.split(".");
    if (parts.length !== 2) return bad();
    const [p, s] = parts;
    const expected = b64u(createHmac("sha256", key).update(p).digest());
    if (!safeEq(s, expected)) return bad();
    let payload: any;
    try {
      payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    } catch {
      return bad();
    }
    const nowSec = Math.floor(Date.now() / 1000); // giờ thật, không theo đồng hồ demo
    if (!payload || payload.v !== 1 || payload.aud !== MODULE_ID || typeof payload.email !== "string" || typeof payload.jti !== "string" || !payload.jti) return bad();
    if (!Number.isFinite(payload.exp) || !Number.isFinite(payload.iat) || payload.exp <= nowSec || payload.exp - payload.iat > 120) return bad();
    for (const [j, e] of usedJti) if (e <= nowSec) usedJti.delete(j);
    if (usedJti.has(payload.jti)) return bad();
    usedJti.set(payload.jti, payload.exp);

    const user = (await db.system.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [payload.email])).rows[0];
    const ws = user ? await auth.workspacesOf(user.id) : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    await auth.createSession(req, reply, user.id, user.name, tenantId, false, false, SSO_LABEL);
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    const given = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const want = createHmac("sha256", key).update(`summary:${MODULE_ID}`).digest("hex");
    if (!given || !safeEq(given, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    let tenantId: string | null = null;
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let userId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      if (u) {
        userId = u.id;
        tenantId = (await auth.workspacesOf(u.id)).map((w) => w.tenant_id).sort()[0] ?? null;
      }
    }
    if (!tenantId) tenantId = (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
    if (!tenantId) return reply.status(404).send({ error: "NO_TENANT" });
    const tenant = (await db.system.query<{ name: string }>("SELECT name FROM tenants WHERE id = $1", [tenantId])).rows[0];

    // Menu trái đầy đủ cho vỏ: cùng nguồn NAV_CONFIG với web; có email hợp lệ thì lọc theo quyền như visibleNav, không thì trả đầy đủ
    let can: ((p: import("@taki/contracts").Permission) => boolean) | undefined;
    let access: ReturnType<typeof accessOf> | undefined;
    if (userId) {
      const m = await db.userTx(userId, (q) => q.query<{ roles: string[] }>("SELECT roles FROM memberships WHERE user_id = $1 AND tenant_id = $2 AND status = 'active'", [userId, tenantId]));
      if (m.rows.length) {
        const roles = m.rows.flatMap((r) => r.roles);
        const perms = permissionsForRoles(roles);
        can = (p) => perms.has(p);
        const u = (await db.system.query<{ email: string; mfa_enabled: boolean }>("SELECT email, mfa_enabled FROM users WHERE id = $1", [userId])).rows[0];
        access = accessOf(u?.email ?? email, roles, perms, Boolean(u?.mfa_enabled));
      }
    }
    const nav = navGroups(can);

    const one = async (sql: string): Promise<number> => {
      const r = (await db.tq<{ v: string | number | null }>(tenantId!, sql))[0];
      const n = Number(r?.v ?? 0);
      return Number.isFinite(n) ? n : 0;
    };
    const openLeads = await one("SELECT count(*)::text AS v FROM leads WHERE status IN ('needs_info','new','assigned','verifying','qualified','nurturing')");
    const customers = await one("SELECT count(*)::text AS v FROM customers WHERE lifecycle = 'customer' AND merged_into_id IS NULL AND is_test = false");
    const openOpps = await one("SELECT count(*)::text AS v FROM opportunities WHERE status = 'open' AND is_test = false");
    const pipelineValue = await one("SELECT coalesce(sum(amount),0)::text AS v FROM opportunities WHERE status = 'open' AND is_test = false AND currency = 'VND'");
    const wonValue = await one("SELECT coalesce(sum(coalesce(agreed_amount, amount)),0)::text AS v FROM opportunities WHERE status = 'won' AND is_test = false AND currency = 'VND'");
    const won = await one("SELECT count(*)::text AS v FROM opportunities WHERE status = 'won' AND is_test = false");
    const lost = await one("SELECT count(*)::text AS v FROM opportunities WHERE status = 'lost' AND is_test = false");
    const received = await one("SELECT coalesce(sum(net_received),0)::text AS v FROM payment_snapshots");
    const winRate = won + lost > 0 ? Math.round((won / (won + lost)) * 1000) / 10 : 0;

    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId,
      tenantName: tenant?.name ?? tenantId,
      updatedAt: clock.nowIso(),
      metrics: [
        { key: "open_leads", label: "Lead đang mở", value: openLeads, unit: "count" },
        { key: "customers", label: "Khách hàng đang hoạt động", value: customers, unit: "count" },
        { key: "open_opportunities", label: "Cơ hội đang mở", value: openOpps, unit: "count" },
        { key: "pipeline_value", label: "Giá trị pipeline đang mở", value: Math.round(pipelineValue), unit: "VND" },
        { key: "won_value", label: "Doanh số đã chốt", value: Math.round(wonValue), unit: "VND" },
        { key: "win_rate", label: "Tỷ lệ thắng cơ hội", value: winRate, unit: "percent" },
        { key: "payments_received", label: "Tiền đã thu thực (ròng)", value: Math.round(received), unit: "VND" }
      ],
      links: LINKS,
      nav,
      ...(access ? { access } : {})
    };
  });

  /** Mục 5 hợp đồng (v1.2): yêu cầu chờ duyệt thật từ approval_requests. Có email hợp lệ: chỉ các yêu cầu đang chờ người đó duyệt
   *  (nằm trong approver_member_ids và không phải người đề nghị, đúng "chờ tôi duyệt" của /approvals); không có: hàng chờ của tenant. */
  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    const given = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const want = createHmac("sha256", key).update(`approvals:${MODULE_ID}`).digest("hex");
    if (!given || !safeEq(given, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    let tenantId: string | null = null;
    let userId: string | null = null;
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      if (u) {
        userId = u.id;
        tenantId = (await auth.workspacesOf(u.id)).map((w) => w.tenant_id).sort()[0] ?? null;
      }
    }
    if (!tenantId) tenantId = (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
    if (!tenantId) return reply.status(404).send({ error: "NO_TENANT" });

    let memberId: string | null = null;
    if (userId) {
      const uid = userId;
      const tid = tenantId;
      const m = await db.userTx(uid, (q) => q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE user_id = $1 AND tenant_id = $2 AND status = 'active'", [uid, tid]));
      memberId = m.rows[0]?.member_id ?? null;
    }
    const params: unknown[] = [];
    let where = "ar.status = 'pending'";
    if (memberId) {
      params.push(memberId);
      where += " AND $1 = ANY(ar.approver_member_ids) AND ar.requested_by <> $1";
    }
    const total = Number((await db.tq<{ n: string | number }>(tenantId, `SELECT count(*)::text AS n FROM approval_requests ar WHERE ${where}`, params))[0]?.n ?? 0);
    const rows = await db.tq<Record<string, any>>(
      tenantId,
      `SELECT ar.id, ar.title, ar.object_type, ar.tier, ar.summary, ar.requested_at, ar.due_at, m.display_name AS requester
         FROM approval_requests ar LEFT JOIN members m ON m.id = ar.requested_by
        WHERE ${where} ORDER BY ar.requested_at DESC, ar.id LIMIT 50`,
      params
    );
    const nowMs = Date.now(); // giờ thật, không theo đồng hồ demo
    const toIso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);
    const items = rows.map((r) => {
      const due = toIso(r.due_at);
      const raw = r.object_type === "quote_version" ? Number((r.summary ?? {}).discount) : NaN;
      return {
        id: String(r.id),
        title: String(r.title).slice(0, 200),
        kind: (APPROVAL_KIND[r.object_type] ?? "Phê duyệt").slice(0, 40),
        amountVnd: Number.isFinite(raw) && (r.summary ?? {}).currency !== "USD" ? Math.round(raw) : null,
        status: due && Date.parse(due) < nowMs ? "overdue" : "pending",
        priority: r.tier === "sales_director" ? "high" : r.tier === "team_lead" ? "medium" : null,
        requester: r.requester ?? null,
        createdAt: toIso(r.requested_at),
        dueAt: due,
        path: `/approvals?view=all&id=${encodeURIComponent(String(r.id))}`
      };
    });
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId, total, items };
  });

  /**
   * Mục 8 hợp đồng (v1.5): danh mục sản phẩm đang bán cho trợ lý AI của TAKI ONE. Bắt buộc có tài khoản (X-Taki-One-Email) có
   * membership đang hoạt động và quyền product.read (cùng quyền của GET /api/v1/products); không xác định được người xem → 403.
   * Giá = phiên bản giá đang hiệu lực tại "hôm nay" theo múi giờ doanh nghiệp (cùng activePrices của bảng giá). Đơn giá trong CRM
   * là giá trước thuế (báo giá cộng thuế sau), nên text ghi rõ "chưa gồm VAT".
   */
  app.get("/api/taki/v1/brain", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    const given = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const want = createHmac("sha256", key).update(`brain:${MODULE_ID}`).digest("hex");
    if (!given || !safeEq(given, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    const forbidden = () => reply.status(403).send({ error: "FORBIDDEN" });
    if (!email) return forbidden();
    const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
    if (!u) return forbidden();
    const tenantId = (await auth.workspacesOf(u.id)).map((w) => w.tenant_id).sort()[0] ?? null;
    if (!tenantId) return forbidden();
    const m = await db.userTx(u.id, (q) => q.query<{ roles: string[] }>("SELECT roles FROM memberships WHERE user_id = $1 AND tenant_id = $2 AND status = 'active'", [u.id, tenantId]));
    if (!m.rows.length || !permissionsForRoles(m.rows.flatMap((r) => r.roles)).has("product.read")) return forbidden();

    const tenant = (await db.system.query<{ timezone: string; is_demo: boolean }>("SELECT timezone, is_demo FROM tenants WHERE id = $1", [tenantId])).rows[0];
    const today = localParts(clock.now(), tenant?.timezone ?? "Asia/Ho_Chi_Minh").date;
    const products = await db.tq<Record<string, any>>(tenantId, "SELECT id, sku, name, kind, segment, description, benefits, unit, duration_months, sale_conditions, catalog_source, catalog_synced_at FROM products WHERE active ORDER BY name LIMIT 300");
    const prices = await db.tq<Record<string, any>>(
      tenantId,
      "SELECT product_id, price_version, price::text AS price, currency, tax_state, tax_rate::text AS tax_rate FROM product_prices WHERE status = 'active' AND effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1) ORDER BY product_id, price_version DESC",
      [today]
    );
    const current = new Map<string, Record<string, any>>();
    for (const p of prices) if (!current.has(p.product_id)) current.set(p.product_id, p);

    const KIND: Record<string, string> = { course: "Khoá học", coaching: "Coaching", service: "Dịch vụ", membership: "Thành viên", product: "Sản phẩm" };
    const SEG: Record<string, string> = { b2b: "Doanh nghiệp (B2B)", b2c: "Cá nhân (B2C)", both: "Doanh nghiệp và cá nhân" };
    const nf = new Intl.NumberFormat("vi-VN");
    const items = products.map((p) => {
      const pr = current.get(p.id);
      const benefits: string[] = Array.isArray(p.benefits) ? p.benefits.map(String) : [];
      const priceText = pr
        ? `${nf.format(Number(pr.price))} ${pr.currency}/${p.unit ?? "đơn vị"}, chưa gồm VAT; ${pr.tax_state === "configured" && pr.tax_rate !== null ? `thuế suất cấu hình ${Number(pr.tax_rate)}%` : "chưa cấu hình thuế"} (bảng giá phiên bản ${pr.price_version})`
        : "Chưa có giá đang hiệu lực";
      const lines = [
        `Sản phẩm: ${p.name}`,
        `SKU: ${p.sku}`,
        `Loại: ${KIND[p.kind] ?? p.kind}`,
        `Phân khúc: ${SEG[p.segment] ?? p.segment}`,
        `Đơn vị: ${p.unit ?? "Chưa có"}`,
        `Thời hạn: ${p.duration_months ? `${p.duration_months} tháng` : "Chưa có"}`,
        `Quyền lợi: ${benefits.length ? benefits.join("; ") : "Chưa có"}`,
        `Điều kiện bán: ${p.sale_conditions ?? "Chưa có"}`,
        `Giá niêm yết hiện hành: ${priceText}`
      ];
      const demo = Boolean(tenant?.is_demo) || /demo/i.test(String(p.catalog_source ?? ""));
      return {
        id: String(p.id),
        kind: "product",
        title: `${p.name} (${p.sku})`.slice(0, 200),
        text: lines.join("\n").slice(0, 2000),
        status: "active",
        source: `Danh mục CRM${p.catalog_source ? ` · nguồn ${p.catalog_source}` : ""}${pr ? ` · giá v${pr.price_version}` : ""}`.slice(0, 200),
        path: `/products?product=${encodeURIComponent(String(p.id))}`,
        demo
      };
    });
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId, updatedAt: clock.nowIso(), items };
  });

  // v1.6–v1.7: tìm kiếm xuyên hệ, sự kiện liên thông (taki-one-link.ts)
  await registerTakiOneLinkRoutes(app, deps);
}
