/**
 * Cầu nối TAKI ONE v1 (docs/BRIDGE_CONTRACT.md của monorepo taki-one):
 * - POST /api/taki/v1/sso: đăng nhập một lần bằng assertion HMAC, chỉ cho nhân viên nội bộ (không phải cổng khách).
 * - GET  /api/taki/v1/summary: vài chỉ số thật của miền Đơn hàng · Hợp đồng · Thanh toán (+ `access` v1.3: quyền thật của tài khoản).
 * - GET  /api/taki/v1/finance (v1.4): tổng tiền, theo tháng, tuổi nợ và các đợt còn phải thu cho màn A02 của vỏ.
 * Chỉ bật khi TAKI_ONE_SECRET có ≥ 32 ký tự; không có thì mọi route trả 404 như chưa từng tồn tại.
 * Route nằm ngoài /api/v1 nên không đi qua hook phiên của server.ts; mọi kiểm tra tự làm ở đây.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { AGING_BUCKETS, NAV_ENTRIES, NAV_GROUP_LABEL, ROLES, filterNavEntries, permissionsForRoles, scopeForRoles, type Permission } from "@taki/contracts";
import { agingTotals } from "@taki/domain";
import { loadBookTotals, loadOrderMoney } from "../lib/ledger";
import { orderVisibilitySql } from "../lib/access";
import type { Ctx } from "../context";
import { dueLabel } from "./modules/g4-ar";
import { BUCKET_LABEL } from "./modules/g4-shared";
import { approvalTypes } from "../lib/approvals";
import { visibleSql, type ApprovalViewer } from "./approvals";
import type { ServerDeps } from "../server";
import { registerTakiOneLinkRoutes } from "./taki-one-link";

export const MODULE_ID = "orders";
const MAX_TTL_S = 120;
const RATE_LIMIT = 30;

type AuthHelpers = {
  createSession: (req: FastifyRequest, reply: FastifyReply, userId: string, userName: string, tenantId: string | null, remember: boolean, mfaVerified: boolean, via?: string) => Promise<string>;
  workspacesOf: (userId: string) => Promise<{ tenant_id: string; kind: string }[]>;
};

const LINKS = [
  { label: "Tổng quan", path: "/dashboard" },
  { label: "Đơn hàng", path: "/orders" },
  { label: "Hợp đồng", path: "/contracts" },
  { label: "Khoản thu", path: "/payments" },
  { label: "Công nợ phải thu", path: "/receivables" },
  { label: "Phê duyệt", path: "/approvals" },
  { label: "Đối soát", path: "/reconciliation" },
  { label: "Báo cáo", path: "/reports" }
];

/**
 * Menu trái cho vỏ TAKI ONE: lấy từ NAV_ENTRIES (@taki/contracts), cùng nguồn với menu web.
 * Lọc theo quyền của email trong X-Taki-One-Email ở doanh nghiệp đang chọn; không xác định được thì trả đầy đủ.
 */
export function buildNav(roles: string[] | null) {
  const entries = roles ? filterNavEntries((p) => permissionsForRoles(roles).has(p)) : NAV_ENTRIES;
  return [{ group: NAV_GROUP_LABEL, items: entries.map((e) => ({ label: e.label, path: e.href })) }];
}


/**
 * Quyền thật của tài khoản cho Ma trận phân quyền (BRIDGE_CONTRACT mục 6). Ánh xạ quyền của app → ô:
 * - read    ← order.read và phạm vi bản ghi khác "none"
 * - create  ← order.create
 * - approve ← approval.decide
 * - export  ← report.export
 * - admin   ← admin.roles hoặc admin.policies
 * sensitive: nhóm dữ liệu nhạy cảm đọc được theo quyền (order.read, ar.read, receipt.read, contract.read, bank_account.read_full, audit.read).
 */
export function buildAccess(email: string, roles: string[], mfaEnabled: boolean) {
  const perms = permissionsForRoles(roles);
  const has = (p: Permission) => perms.has(p);
  const sensitive: string[] = [];
  if (has("order.read")) sensitive.push("Đơn hàng và giá trị đơn");
  if (has("ar.read")) sensitive.push("Công nợ khách hàng");
  if (has("receipt.read")) sensitive.push("Khoản thu và thanh toán");
  if (has("contract.read")) sensitive.push("Hợp đồng khách hàng");
  if (has("bank_account.read_full")) sensitive.push("Số tài khoản ngân hàng đầy đủ");
  if (has("audit.read")) sensitive.push("Nhật ký kiểm toán");
  return {
    account: email,
    roles: roles.map((r) => ({ key: r, label: ROLES[r]?.label ?? r })),
    can: {
      read: has("order.read") && scopeForRoles(roles) !== "none",
      create: has("order.create"),
      approve: has("approval.decide"),
      export: has("report.export"),
      admin: has("admin.roles") || has("admin.policies")
    },
    mfa: mfaEnabled,
    sensitive: sensitive.slice(0, 6),
    adminPath: has("admin.roles") || has("admin.policies") ? "/admin/policies" : null
  };
}

const TONE_OF = (r: { overdue: boolean; dispute: boolean; partial: boolean }) => (r.dispute ? "warning" : r.overdue ? "danger" : r.partial ? "info" : "neutral");
const monthEnd = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const prevMonth = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const num = (v: unknown) => {
  const n = Math.round(Number(v ?? 0));
  return Number.isFinite(n) ? n : 0;
};

export async function registerTakiOneRoutes(app: FastifyInstance, deps: ServerDeps, auth: AuthHelpers) {
  const { db, clock, config } = deps;
  const usedJti = new Map<string, number>();
  const hits = new Map<string, { n: number; reset: number }>();

  function rateLimited(ip: string): boolean {
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || h.reset <= now) {
      hits.set(ip, { n: 1, reset: now + 60_000 });
      if (hits.size > 1000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      return false;
    }
    return ++h.n > RATE_LIMIT;
  }

  /** Trả payload hợp lệ hoặc null (mọi lý do sai đều cùng một phản hồi 401). */
  function verifyAssertion(assertion: unknown): { email: string; jti: string; exp: number } | null {
    const key = secret();
    if (!key || typeof assertion !== "string" || assertion.length > 2000) return null;
    const parts = assertion.split(".");
    if (parts.length !== 2) return null;
    const [p, s] = parts;
    const expected = createHmac("sha256", key).update(p).digest("base64url");
    if (!safeEq(s, expected)) return null;
    let pl: any;
    try {
      pl = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    const nowS = Math.floor(Date.now() / 1000);
    if (!pl || pl.v !== 1 || pl.aud !== MODULE_ID || typeof pl.email !== "string" || typeof pl.jti !== "string" || !pl.jti) return null;
    if (!Number.isFinite(pl.iat) || !Number.isFinite(pl.exp) || pl.exp <= nowS || pl.exp - pl.iat > MAX_TTL_S) return null;
    for (const [k, e] of usedJti) if (e <= nowS) usedJti.delete(k);
    if (usedJti.has(pl.jti)) return null;
    usedJti.set(pl.jti, pl.exp);
    return { email: pl.email, jti: pl.jti, exp: pl.exp };
  }

  app.post("/api/taki/v1/sso", async (req, reply) => {
    if (!secret()) return reply.status(404).send({ error: "NOT_FOUND" });
    if (rateLimited(req.ip)) return reply.status(429).send({ error: "RATE_LIMITED" });
    const a = verifyAssertion((req.body as any)?.assertion);
    if (!a) return reply.status(401).send({ error: "SSO_INVALID_ASSERTION" });
    const user = (await db.system.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [a.email])).rows[0];
    // Chỉ người dùng nội bộ (membership employee); khách/cổng khách không đi đường này
    const ws = user ? (await auth.workspacesOf(user.id)).filter((w) => w.kind === "employee") : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    await auth.createSession(req, reply, user.id, user.name, tenantId, false, false, "TAKI ONE SSO");
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  /** Chọn doanh nghiệp: membership đang hoạt động đầu tiên (theo tenant id) của email; không có thì doanh nghiệp đầu tiên. */
  async function resolveTenant(req: FastifyRequest): Promise<{ tenantId: string; roles: string[] | null; memberId: string | null; email: string | null; mfa: boolean } | null> {
    const email = String(req.headers["x-taki-one-email"] ?? "").trim();
    let tenantId: string | null = null;
    let roles: string[] | null = null;
    let memberId: string | null = null;
    let userEmail: string | null = null;
    let mfa = false;
    if (email) {
      const u = (await db.system.query<{ id: string; email: string; mfa_enabled: boolean }>("SELECT id, email, mfa_enabled FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
      if (u) {
        userEmail = u.email;
        mfa = Boolean(u.mfa_enabled);
        // memberships có RLS theo user: đọc qua userTx
        const ms = await db.userTx(u.id, (q) => q.query<{ tenant_id: string; roles: string[]; member_id: string }>("SELECT tenant_id, roles, member_id FROM memberships WHERE user_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY tenant_id", [u.id]));
        for (const m of ms.rows) {
          if ((await db.system.query("SELECT 1 FROM tenants WHERE id = $1 AND status = 'active'", [m.tenant_id])).rows.length) {
            tenantId = m.tenant_id;
            roles = m.roles;
            memberId = m.member_id;
            break;
          }
        }
      }
    }
    if (!tenantId) tenantId = (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
    return tenantId ? { tenantId, roles, memberId, email: roles ? userEmail : null, mfa } : null;
  }

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""));
    const want = createHmac("sha256", key).update(`summary:${MODULE_ID}`).digest("hex");
    if (!m || !safeEq(m[1], want)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const sel = await resolveTenant(req);
    if (!sel) return reply.status(404).send({ error: "NO_TENANT" });
    const { tenantId, roles } = sel;
    const tenant = (await db.system.query<{ id: string; name: string; timezone: string }>("SELECT id, name, timezone FROM tenants WHERE id = $1", [tenantId])).rows[0];

    const dataset = config.appMode === "demo" ? "DEMO-A" : "LIVE";
    const asOf = new Date(clock.now().getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
    const out = await db.tenantTx(tenantId, async (q) => {
      const les = (await q.query<{ id: string }>("SELECT id FROM legal_entities WHERE status = 'active'")).rows.map((r) => r.id);
      const book = await loadBookTotals(q, { legalEntityIds: les, datasets: [dataset], asOf });
      const pendingContracts = (await q.query<{ n: string }>("SELECT count(*)::text AS n FROM contracts c JOIN contract_versions v ON v.id = c.current_version_id WHERE c.dataset = $1 AND c.kind = 'contract' AND c.effective_status <> 'terminated' AND v.status IN ('pending_approval','approved','signing')", [dataset])).rows[0].n;
      const pendingApprovals = (await q.query<{ n: string }>("SELECT count(*)::text AS n FROM approval_requests WHERE dataset = $1 AND state = 'pending'", [dataset])).rows[0].n;
      return { book, pendingContracts, pendingApprovals };
    });
    const T = out.book.totals;
    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId: tenant.id,
      tenantName: tenant.name,
      updatedAt: clock.nowIso(),
      metrics: [
        { key: "confirmed_orders", label: "Đơn hàng đã xác nhận", value: num(T.order_count), unit: "count" },
        { key: "order_obligation_vnd", label: "Giá trị đơn hiện hành (nghĩa vụ thanh toán)", value: num(T.obligation), unit: "VND" },
        { key: "net_collected_vnd", label: "Đã thu ròng đã phân bổ vào đơn", value: num(T.net_allocated), unit: "VND" },
        { key: "receivable_vnd", label: "Công nợ còn phải thu", value: num(T.receivable), unit: "VND" },
        { key: "overdue_vnd", label: "Nợ quá hạn", value: num(T.overdue), unit: "VND" },
        { key: "unallocated_vnd", label: "Tiền đã thu chưa phân bổ vào đơn", value: num(T.unallocated), unit: "VND" },
        { key: "contracts_awaiting_signature", label: "Hợp đồng đang chờ duyệt hoặc chờ ký", value: num(out.pendingContracts), unit: "count" },
        { key: "approvals_pending", label: "Yêu cầu phê duyệt đang chờ", value: num(out.pendingApprovals), unit: "count" }
      ],
      nav: buildNav(roles),
      links: LINKS,
      ...(roles && sel.email ? { access: buildAccess(sel.email, roles, sel.mfa) } : {})
    };
  });


  /** v1.4: số tài chính cho màn A02 của vỏ. Dùng đúng phạm vi đơn và các hàm tính tiền của /api/v1/receivables (loadOrderMoney, agingTotals, loadBookTotals). */
  app.get("/api/taki/v1/finance", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""));
    const want = createHmac("sha256", key).update(`finance:${MODULE_ID}`).digest("hex");
    if (!m || !safeEq(m[1], want)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const sel = await resolveTenant(req);
    if (!sel) return reply.status(404).send({ error: "NO_TENANT" });
    const { tenantId, roles, memberId } = sel;
    // Không xác định được người xem, hoặc không có quyền xem công nợ → 403 (không trả số của cả doanh nghiệp)
    if (!roles || !memberId) return reply.status(403).send({ error: "FORBIDDEN" });
    const perms = permissionsForRoles(roles);
    const scope = scopeForRoles(roles);
    if (!perms.has("ar.read") || scope === "none") return reply.status(403).send({ error: "FORBIDDEN" });

    const tenant = (await db.system.query<{ id: string; timezone: string; settings: Record<string, any> }>("SELECT id, timezone, settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
    const tz = String(tenant.settings?.business_timezone || tenant.timezone || "Asia/Ho_Chi_Minh");
    const dataset = config.appMode === "demo" ? "DEMO-A" : "LIVE";
    const asOf = new Date(clock.now().getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

    const out = await db.tenantTx(tenantId, async (q) => {
      const allLe = (await q.query<{ id: string }>("SELECT id FROM legal_entities WHERE status = 'active' ORDER BY code")).rows.map((r) => r.id);
      const me = (await q.query<{ team_id: string | null; legal_entity_ids: string[] | null }>("SELECT team_id, legal_entity_ids FROM members WHERE id = $1", [memberId])).rows[0];
      const led = (await q.query<{ id: string }>("SELECT id FROM teams WHERE lead_member_id = $1", [memberId])).rows.map((r) => r.id);
      const legalEntityIds = me?.legal_entity_ids?.length ? allLe.filter((x) => me.legal_entity_ids!.includes(x)) : allLe;
      // Người xem tối thiểu cho orderVisibilitySql (cùng trường mà buildCtx dựng cho phiên web)
      const viewer = { scope, has: (p: Permission) => perms.has(p), legalEntityIds, teamIds: [...new Set([...(me?.team_id ? [me.team_id] : []), ...led])], member: { id: memberId } } as unknown as Ctx;
      const params: unknown[] = [];
      let where = orderVisibilitySql(viewer, "o", params);
      params.push(dataset);
      where += ` AND o.status IN ('confirmed','closed') AND o.dataset = $${params.length}`;
      params.push(tz);
      const tzP = params.length;
      params.push(asOf);
      where += ` AND (o.confirmed_at AT TIME ZONE $${tzP})::date <= $${params.length}::date`;
      const orders = (await q.query<{ id: string; code: string; customer: string; owner_member_id: string | null; month: string }>(`SELECT o.id, o.code, c.display_name AS customer, o.owner_member_id, to_char(o.confirmed_at AT TIME ZONE $${tzP}, 'YYYY-MM') AS month FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${where} ORDER BY o.code`, params)).rows;
      const ids = orders.map((o) => o.id);
      const money_ = await loadOrderMoney(q, ids, asOf);
      const book = await loadBookTotals(q, { legalEntityIds, datasets: [dataset], asOf, orderIds: ids });
      // Theo tháng: hiệu số giữa các lần chốt sổ cuối tháng (cùng hàm loadBookTotals), tối đa 12 tháng gần nhất
      const months: { month: string; obligationVnd: number; collectedVnd: number }[] = [];
      if (ids.length) {
        const first = orders.map((o) => o.month).sort()[0];
        const list: string[] = [];
        for (let ym = asOf.slice(0, 7); ym >= first && list.length < 12; ym = prevMonth(ym)) list.unshift(ym);
        let prev = list[0] === first ? { obligation: 0, net: 0 } : null;
        if (!prev) {
          const b = await loadBookTotals(q, { legalEntityIds, datasets: [dataset], asOf: monthEnd(prevMonth(list[0])), orderIds: ids });
          prev = { obligation: num(b.totals.obligation), net: num(b.totals.net_allocated) };
        }
        for (const ym of list) {
          const end = ym === asOf.slice(0, 7) ? asOf : monthEnd(ym);
          const b = await loadBookTotals(q, { legalEntityIds, datasets: [dataset], asOf: end, orderIds: ids });
          const cur = { obligation: num(b.totals.obligation), net: num(b.totals.net_allocated) };
          const row = { month: ym, obligationVnd: cur.obligation - prev.obligation, collectedVnd: cur.net - prev.net };
          if (row.obligationVnd !== 0 || row.collectedVnd !== 0) months.push(row);
          prev = cur;
        }
      }
      const ownerIds = [...new Set(orders.map((o) => o.owner_member_id).filter(Boolean))] as string[];
      const owners = ownerIds.length ? (await q.query<{ id: string; display_name: string }>("SELECT id, display_name FROM members WHERE id = ANY($1::text[])", [ownerIds])).rows : [];
      const asOfEnd = new Date(Date.parse(`${asOf}T23:59:59.999+07:00`)).toISOString();
      const disputes = ids.length ? (await q.query<{ order_id: string }>("SELECT order_id FROM disputes WHERE order_id = ANY($1) AND created_at <= $2 AND (resolved_at IS NULL OR resolved_at > $2) AND status NOT IN ('closed')", [ids, asOfEnd])).rows : [];
      return { orders, money_, book, months, owners: new Map(owners.map((o) => [o.id, o.display_name])), disputed: new Set(disputes.map((d) => d.order_id)) };
    });

    const rows = out.orders.flatMap((o) => {
      const mo = out.money_.get(o.id)!;
      return mo.installments.filter((i) => num(i.remaining) > 0).map((i) => {
        const overdue = ["d1_7", "d8_30", "d31_60", "d60p"].includes(i.bucket);
        const dispute = out.disputed.has(o.id);
        const partial = num(i.allocated_net) > 0;
        return {
          orderCode: o.code,
          customer: o.customer,
          installment: i.label,
          dueDate: i.due_date,
          amountVnd: num(i.amount),
          paidVnd: num(i.allocated_net),
          remainingVnd: num(i.remaining),
          bucket: BUCKET_LABEL[i.bucket] ?? i.bucket,
          owner: o.owner_member_id ? out.owners.get(o.owner_member_id) ?? null : null,
          status: dispute ? `Đang tranh chấp · ${dueLabel(i.due_date, asOf, i.remaining)}` : dueLabel(i.due_date, asOf, i.remaining),
          tone: TONE_OF({ overdue, dispute, partial }),
          path: `/orders/${o.id}`,
          _overdue: overdue,
          _days: i.days_overdue ?? -1
        };
      });
    });
    // Quá hạn lâu nhất lên trước, rồi theo hạn
    rows.sort((a, b) => Number(b._overdue) - Number(a._overdue) || b._days - a._days || String(a.dueDate ?? "9").localeCompare(String(b.dueDate ?? "9")));
    const aging = agingTotals(out.orders.flatMap((o) => out.money_.get(o.id)!.installments));
    const T = out.book.totals;
    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId,
      asOf,
      dataset,
      totals: {
        obligationVnd: num(T.obligation),
        collectedVnd: num(T.net_allocated),
        receivableVnd: num(T.receivable),
        overdueVnd: num(T.overdue),
        // Tiền chưa phân bổ là số dư khoản thu của pháp nhân: chỉ trả khi được xem khoản thu
        unallocatedVnd: perms.has("receipt.read") ? num(T.unallocated) : null
      },
      months: out.months,
      aging: AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amountVnd: num(aging[b.key]), count: rows.filter((r) => r.bucket === (BUCKET_LABEL[b.key] ?? b.key)).length })),
      receivables: rows.slice(0, 50).map(({ _overdue, _days, ...r }) => r)
    };
  });

  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const key = secret();
    if (!key) return reply.status(404).send({ error: "NOT_FOUND" });
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""));
    const want = createHmac("sha256", key).update(`approvals:${MODULE_ID}`).digest("hex");
    if (!m || !safeEq(m[1], want)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const sel = await resolveTenant(req);
    if (!sel) return reply.status(404).send({ error: "NO_TENANT" });
    const { tenantId, roles, memberId } = sel;
    const dataset = config.appMode === "demo" ? "DEMO-A" : "LIVE";
    const now = clock.now();
    const labels = new Map(approvalTypes().map((t) => [t.type, t.label]));
    const out = await db.tenantTx(tenantId, async (q) => {
      const params: unknown[] = [dataset];
      let where = "a.dataset = $1 AND a.state = 'pending'";
      // Có email xác định được: chỉ các yêu cầu người đó thấy trong app (người yêu cầu, vai trò duyệt, phạm vi pháp nhân, uỷ quyền còn hiệu lực)
      if (roles && memberId) {
        const les = (await q.query<{ id: string }>("SELECT id FROM legal_entities WHERE status = 'active' ORDER BY code")).rows.map((r) => r.id);
        const own = (await q.query<{ legal_entity_ids: string[] | null }>("SELECT legal_entity_ids FROM members WHERE id = $1", [memberId])).rows[0]?.legal_entity_ids;
        const viewer: ApprovalViewer = {
          member: { id: memberId },
          roles,
          scope: scopeForRoles(roles),
          legalEntityIds: own?.length ? les.filter((x) => own.includes(x)) : les,
          has: (p) => permissionsForRoles(roles).has(p),
          nowIso: () => now.toISOString()
        };
        where += ` AND ${visibleSql(viewer, params)}`;
      }
      const total = Number((await q.query<{ n: string }>(`SELECT count(*)::text AS n FROM approval_requests a WHERE ${where}`, params)).rows[0].n);
      const rows = (await q.query<{ id: string; code: string; object_type: string; object_code: string | null; title: string; amount: string | null; requested_by: string; due_at: Date | null; created_at: Date }>(`SELECT a.id, a.code, a.object_type, a.object_code, a.title, a.amount, a.requested_by, a.due_at, a.created_at FROM approval_requests a WHERE ${where} ORDER BY a.created_at DESC, a.id LIMIT 50`, params)).rows;
      const ids = [...new Set(rows.map((r) => r.requested_by))];
      const names = ids.length ? (await q.query<{ id: string; display_name: string }>("SELECT id, display_name FROM members WHERE id = ANY($1::text[])", [ids])).rows : [];
      return { total, rows, names: new Map(names.map((n) => [n.id, n.display_name])) };
    });
    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId,
      total: out.total,
      items: out.rows.map((r) => {
        const due = r.due_at ? new Date(r.due_at) : null;
        return {
          id: r.id,
          title: String(r.title).slice(0, 200),
          kind: (labels.get(r.object_type) ?? r.object_type).slice(0, 40),
          amountVnd: r.amount === null ? null : Math.round(Number(r.amount)),
          status: due && due.getTime() < now.getTime() ? "overdue" : "pending",
          priority: null,
          requester: out.names.get(r.requested_by) ?? null,
          createdAt: new Date(r.created_at).toISOString(),
          dueAt: due ? due.toISOString() : null,
          path: `/approvals/${r.id}`
        };
      })
    };
  });

  // v1.6–v1.7: tìm kiếm xuyên hệ, sự kiện liên thông (taki-one-link.ts)
  await registerTakiOneLinkRoutes(app, deps);
}
