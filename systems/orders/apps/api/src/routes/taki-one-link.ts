/**
 * Cầu nối TAKI ONE v1.6–v1.7 (docs/BRIDGE_CONTRACT.md mục 9, 10) cho hệ Đơn hàng:
 * - GET  /api/taki/v1/search  : tìm đơn, hợp đồng, khoản thu trong đúng phạm vi người xem (orderVisibilitySql, contractVisibilitySql, receiptVisibilitySql).
 * - GET  /api/taki/v1/events  : phát payment.confirmed (khoản thu đã xác nhận) và order.confirmed (đơn đã xác nhận), suy ra từ dữ liệu có sẵn.
 * - POST /api/taki/v1/inbox   : nhận opportunity.won từ CRM → tạo ĐƠN NHÁP qua đúng createOrderFromOpportunity (không xác nhận).
 * Người xem dựng bằng buildCtx từ tài khoản trong X-Taki-One-Email (phiên tổng hợp, không ghi bảng sessions) nên mọi quy tắc phạm vi giữ nguyên.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { buildCtx, type Ctx, type SessionInfo } from "../context";
import { contractVisibilitySql, orderVisibilitySql, receiptVisibilitySql } from "../lib/access";
import { nextCode } from "../lib/ledger";
import { createOrderFromOpportunity } from "./modules/g1";
import type { ServerDeps } from "../server";

const MODULE_ID = "orders";

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}
function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
/** 404 khi chưa bật cầu nối, 401 khi sai token; trả true nếu được đi tiếp. */
function guard(req: FastifyRequest, reply: FastifyReply, purpose: string): boolean {
  const key = secret();
  if (!key) {
    reply.status(404).send({ error: "NOT_FOUND" });
    return false;
  }
  const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""));
  const want = createHmac("sha256", key).update(`${purpose}:${MODULE_ID}`).digest("hex");
  if (!m || !safeEq(m[1], want)) {
    reply.status(401).send({ error: "UNAUTHORIZED" });
    return false;
  }
  return true;
}

/** Ngữ cảnh người xem từ X-Taki-One-Email: membership nhân viên đang hoạt động đầu tiên; không xác định được → null (403). */
async function viewerCtx(req: FastifyRequest, deps: ServerDeps): Promise<Ctx | null> {
  const email = String(req.headers["x-taki-one-email"] ?? "").trim();
  if (!email) return null;
  const { db, clock } = deps;
  const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
  if (!u) return null;
  const ms = await db.userTx(u.id, (q) => q.query<{ tenant_id: string }>("SELECT tenant_id FROM memberships WHERE user_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY tenant_id", [u.id]));
  for (const m of ms.rows) {
    if (!(await db.system.query("SELECT 1 FROM tenants WHERE id = $1 AND status = 'active'", [m.tenant_id])).rows.length) continue;
    const session: SessionInfo = { id: `taki-one:${u.id}`, user_id: u.id, tenant_id: m.tenant_id, mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
    try {
      return await buildCtx(req, deps, session);
    } catch {
      return null;
    }
  }
  return null;
}

const iso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);
const vnd = (v: unknown) => Math.round(Number(v ?? 0));

/* ---------------------------------------------------------------- con trỏ sự kiện (chuỗi mờ) */
export interface Cursor {
  at: string;
  k: string;
}
export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
export function decodeCursor(s: unknown): Cursor | null {
  if (typeof s !== "string" || !s || s.length > 400) return null;
  try {
    const c = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    return typeof c?.at === "string" && !Number.isNaN(Date.parse(c.at)) && typeof c?.k === "string" ? { at: new Date(c.at).toISOString(), k: c.k } : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- ghép khách theo khoá chung */
/** Mã số thuế chuẩn hoá: bỏ khoảng trắng, dấu gạch, chấm; viết hoa (MST thật 10/13 số; dữ liệu mẫu có dạng DEMO-MST-101). */
const taxKey = (s: string | null | undefined) => String(s ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
const normEmail = (s: string | null | undefined) => (s ? String(s).trim().toLowerCase() : "");
const normName = (s: string | null | undefined) => fold(String(s ?? "")).replace(/\b(cong ty|cty|tnhh|co phan|cp|jsc|ltd|mtv)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

interface CustomerIn {
  crmCustomerId?: string | null;
  name: string;
  kind?: string | null;
  taxCode?: string | null;
  email?: string | null;
  phone?: string | null;
}

/**
 * Thứ tự: mã CRM (đã đồng bộ) → mã số thuế → email (hoá đơn/hợp đồng/người liên hệ) → tên chuẩn hoá. Không ghép được → tạo khách mới
 * với crm_customer_id = mã CRM (external ref). Không tự gộp khách đã có.
 */
export async function matchOrCreateCustomer(ctx: Ctx, c: CustomerIn, legalEntityId: string): Promise<{ id: string; matchedBy: string; created: boolean }> {
  const rows = await ctx.q<{ id: string; crm_customer_id: string; tax_code: string | null; billing_email: string | null; contract_email: string | null; display_name: string; legal_name: string }>("SELECT id, crm_customer_id, tax_code, billing_email, contract_email, display_name, legal_name FROM customers");
  if (c.crmCustomerId) {
    const hit = rows.find((r) => r.crm_customer_id === c.crmCustomerId);
    if (hit) return { id: hit.id, matchedBy: "crm_id", created: false };
  }
  const tax = taxKey(c.taxCode);
  if (tax.length >= 6) {
    const hit = rows.find((r) => taxKey(r.tax_code) === tax);
    if (hit) return { id: hit.id, matchedBy: "tax_code", created: false };
  }
  const em = normEmail(c.email);
  if (em) {
    const hit = rows.find((r) => normEmail(r.billing_email) === em || normEmail(r.contract_email) === em);
    if (hit) return { id: hit.id, matchedBy: "email", created: false };
    const viaContact = (await ctx.q<{ customer_id: string }>("SELECT customer_id FROM customer_contacts WHERE lower(email) = $1 LIMIT 1", [em]))[0];
    if (viaContact) return { id: viaContact.customer_id, matchedBy: "email", created: false };
  }
  // Điện thoại: hệ Đơn hàng chỉ lưu số đã che (phone_masked) nên không dùng để ghép
  const nm = normName(c.name);
  if (nm.length >= 4) {
    const hits = rows.filter((r) => normName(r.display_name) === nm || normName(r.legal_name) === nm);
    if (hits.length === 1) return { id: hits[0].id, matchedBy: "name", created: false };
  }
  const id = newId("cus");
  const external = c.crmCustomerId ?? `taki-one:${contentHash({ n: nm, t: tax, e: em }).slice(7, 23)}`;
  await ctx.tx(async (q) => {
    const code = await nextCode(q, ctx.tenant.id, legalEntityId, "customer_taki_one", "KH-ONE-");
    await q.query(
      "INSERT INTO customers (id, tenant_id, crm_customer_id, code, kind, legal_name, display_name, tax_code, address, billing_email, contract_email, crm_version, synced_at, search_text, is_demo) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,NULL,$8,$8,1,$9,$10,$11)",
      [id, ctx.tenant.id, external, code, c.kind === "person" ? "b2c" : "b2b", c.name.slice(0, 300), c.taxCode ?? null, em || null, ctx.nowIso(), fold(`${code} ${c.name} ${c.taxCode ?? ""} ${em}`), ctx.isDemoTenant]
    );
    if (em) await q.query("INSERT INTO customer_contacts (id, tenant_id, customer_id, full_name, email, roles) VALUES ($1,$2,$3,$4,$5,$6)", [newId("cc"), ctx.tenant.id, id, c.name.slice(0, 300), em, ["buyer"]]);
    await ctx.audit(q, { action: "customer.created_from_taki_one", object_type: "customer", object_id: id, summary: `Tạo khách ${code} · ${c.name} từ sự kiện CRM qua TAKI ONE (không ghép được theo mã CRM, MST, email, tên)` });
  });
  return { id, matchedBy: "created", created: true };
}

/* ---------------------------------------------------------------- schema sự kiện nhận */
const zMoneyNum = z.number().finite().min(0).max(1e15);
const zWon = z.object({
  opportunityId: z.string().min(1).max(80),
  code: z.string().min(1).max(60),
  title: z.string().max(300).optional().default(""),
  wonOccurrenceId: z.string().min(1).max(60).optional(),
  customer: z.object({ crmCustomerId: z.string().max(80).nullable().optional(), name: z.string().min(1).max(300), kind: z.string().max(20).nullable().optional(), taxCode: z.string().max(40).nullable().optional(), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional() }),
  amountVnd: zMoneyNum.nullable().optional(),
  ownerEmail: z.string().max(200).nullable().optional(),
  closedAt: z.string().max(40).optional(),
  partnerRef: z.string().max(60).nullable().optional(),
  quote: z
    .object({
      code: z.string().min(1).max(60),
      version: z.number().int().min(1),
      status: z.string().max(30),
      validUntil: z.string().max(10).nullable().optional(),
      currency: z.string().max(3).default("VND"),
      orderDiscountVnd: zMoneyNum.optional().default(0),
      lines: z.array(z.object({ sku: z.string().min(1).max(60), name: z.string().min(1).max(300), qty: z.number().positive().max(1e6), unit: z.string().max(40).nullable().optional(), unitPriceVnd: zMoneyNum, lineDiscountVnd: zMoneyNum.optional().default(0), taxState: z.string().max(20).optional(), taxRatePct: z.number().min(0).max(100).nullable().optional() })).min(1).max(50)
    })
    .nullable()
    .optional()
});
const zEvent = z.object({ id: z.string().min(1).max(200), type: z.string().min(1).max(60), occurredAt: z.string().max(40).optional(), source: z.string().max(40).optional(), data: z.record(z.string(), z.unknown()) });

export async function registerTakiOneLinkRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { config } = deps;
  const dataset = () => (config.appMode === "demo" ? "DEMO-A" : "LIVE");

  /* ---------------- mục 9: tìm kiếm */
  app.get("/api/taki/v1/search", async (req, reply) => {
    if (!guard(req, reply, "search")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const qs = z.object({ q: z.string().trim().max(120).optional(), limit: z.coerce.number().int().min(1).max(20).optional() }).safeParse(req.query ?? {});
    const term = qs.success ? qs.data.q ?? "" : "";
    const limit = qs.success ? qs.data.limit ?? 8 : 8;
    if (term.length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };
    const like = `%${fold(term).replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    const code = term.toUpperCase();
    const items: { type: string; title: string; subtitle: string | null; path: string; _rank: number }[] = [];
    if (ctx.has("order.read")) {
      const p: unknown[] = [like, code];
      const vis = orderVisibilitySql(ctx, "o", p);
      const rows = await ctx.q<{ id: string; code: string; status: string; name: string }>(`SELECT o.id, o.code, o.status, c.display_name AS name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE (o.search_text LIKE $1 OR upper(o.code) = $2) AND ${vis} ORDER BY (upper(o.code) = $2) DESC, o.created_at DESC LIMIT ${limit}`, p);
      const ST: Record<string, string> = { draft: "Nháp", pending_approval: "Chờ duyệt", confirmed: "Đã xác nhận", closed: "Đã đóng", cancelled: "Đã huỷ" };
      for (const r of rows) items.push({ type: "Đơn hàng", title: `${r.code} · ${r.name}`, subtitle: ST[r.status] ?? r.status, path: `/orders/${r.id}`, _rank: r.code.toUpperCase() === code ? 0 : 1 });
    }
    if (ctx.has("contract.read")) {
      const p: unknown[] = [like, code];
      const vis = contractVisibilitySql(ctx, "k", p);
      const rows = await ctx.q<{ id: string; code: string; title: string | null }>(`SELECT k.id, k.code, k.title FROM contracts k WHERE (k.search_text LIKE $1 OR upper(k.code) = $2) AND ${vis} ORDER BY (upper(k.code) = $2) DESC, k.created_at DESC LIMIT ${limit}`, p);
      for (const r of rows) items.push({ type: "Hợp đồng", title: `${r.code}${r.title ? ` · ${r.title}` : ""}`, subtitle: null, path: `/contracts/${r.id}`, _rank: r.code.toUpperCase() === code ? 0 : 2 });
    }
    if (ctx.has("receipt.read")) {
      const p: unknown[] = [code, like];
      const vis = receiptVisibilitySql(ctx, "r", p);
      const rows = await ctx.q<{ id: string; code: string; amount: string; status: string; name: string | null }>(`SELECT r.id, r.code, r.amount::text AS amount, r.status, c.display_name AS name FROM receipts r LEFT JOIN customers c ON c.id = r.customer_id WHERE (upper(r.code) = $1 OR upper(r.code) LIKE '%' || $1 || '%' OR (c.search_text IS NOT NULL AND c.search_text LIKE $2)) AND ${vis} ORDER BY (upper(r.code) = $1) DESC, r.created_at DESC LIMIT ${limit}`, p);
      for (const r of rows) items.push({ type: "Khoản thu", title: `${r.code}${r.name ? ` · ${r.name}` : ""}`, subtitle: `${new Intl.NumberFormat("vi-VN").format(vnd(r.amount))} đ`, path: `/payments/${r.id}`, _rank: r.code.toUpperCase() === code ? 0 : 3 });
    }
    items.sort((a, b) => a._rank - b._rank);
    return { schemaVersion: "1.0", moduleId: MODULE_ID, items: items.slice(0, limit).map(({ _rank, ...x }) => x) };
  });

  /* ---------------- mục 10: phát sự kiện */
  async function eventRows(ctx: Ctx, after: Cursor | null, limit: number) {
    const ds = dataset();
    const out: { id: string; type: string; occurredAt: string; data: Record<string, unknown> }[] = [];
    const cur = after ?? { at: "1970-01-01T00:00:00.000Z", k: "" };
    // payment.confirmed: khoản thu đã xác nhận (người xem đọc được), kèm đơn được phân bổ đầu tiên nếu có
    if (ctx.has("receipt.read")) {
      const p: unknown[] = [ds, cur.at, cur.k];
      const vis = receiptVisibilitySql(ctx, "r", p);
      const rows = await ctx.q<Record<string, any>>(
        `SELECT r.id, r.code, r.amount::text AS amount, r.currency, r.confirmed_at, c.crm_customer_id, c.display_name, c.kind, c.tax_code, coalesce(c.billing_email, c.contract_email) AS email,
                (SELECT o.code FROM allocations a JOIN orders o ON o.id = a.order_id WHERE a.receipt_id = r.id AND a.status = 'posted' ORDER BY a.created_at LIMIT 1) AS order_code,
                (SELECT o.opportunity_ref FROM allocations a JOIN orders o ON o.id = a.order_id WHERE a.receipt_id = r.id AND a.status = 'posted' AND o.source_system = 'crm' ORDER BY a.created_at LIMIT 1) AS crm_ref
           FROM receipts r LEFT JOIN customers c ON c.id = r.customer_id
          WHERE r.dataset = $1 AND r.status = 'confirmed' AND r.confirmed_at IS NOT NULL
            AND (r.confirmed_at > $2::timestamptz OR (r.confirmed_at = $2::timestamptz AND ('orders:payment.confirmed:' || r.id) > $3))
            AND ${vis}
          ORDER BY r.confirmed_at, r.id LIMIT ${limit}`,
        p
      );
      for (const r of rows)
        out.push({
          id: `orders:payment.confirmed:${r.id}`,
          type: "payment.confirmed",
          occurredAt: iso(r.confirmed_at)!,
          data: { receiptId: r.id, code: r.code, amountVnd: vnd(r.amount), currency: r.currency, orderCode: r.order_code ?? null, crmRef: r.crm_ref ?? null, customer: r.display_name ? { crmCustomerId: r.crm_customer_id, name: r.display_name, kind: r.kind === "b2c" ? "person" : "organization", taxCode: r.tax_code, email: r.email, phone: null } : null, confirmedAt: iso(r.confirmed_at), path: `/payments/${r.id}` }
        });
    }
    // order.confirmed: đơn đã xác nhận (kể cả đã đóng) mà người xem đọc được; dòng hàng mang giá trị trước thuế (net)
    if (ctx.has("order.read")) {
      const p: unknown[] = [ds, cur.at, cur.k];
      const vis = orderVisibilitySql(ctx, "o", p);
      const rows = await ctx.q<Record<string, any>>(
        `SELECT o.id, o.code, o.confirmed_at, o.partner_ref, o.opportunity_ref, o.source_system, c.crm_customer_id, c.display_name, c.kind, c.tax_code, coalesce(c.billing_email, c.contract_email) AS email
           FROM orders o JOIN customers c ON c.id = o.customer_id
          WHERE o.dataset = $1 AND o.status IN ('confirmed','closed') AND o.confirmed_at IS NOT NULL
            AND (o.confirmed_at > $2::timestamptz OR (o.confirmed_at = $2::timestamptz AND ('orders:order.confirmed:' || o.id) > $3))
            AND ${vis}
          ORDER BY o.confirmed_at, o.id LIMIT ${limit}`,
        p
      );
      const ids = rows.map((r) => r.id);
      const lines = ids.length ? await ctx.q<{ id: string; order_id: string; sku: string; name: string; quantity: string; net: string }>("SELECT id, order_id, sku, name, quantity::text AS quantity, net::text AS net FROM order_lines WHERE order_id = ANY($1) ORDER BY order_id, seq", [ids]) : [];
      for (const r of rows) {
        const ls = lines.filter((l) => l.order_id === r.id);
        out.push({
          id: `orders:order.confirmed:${r.id}`,
          type: "order.confirmed",
          occurredAt: iso(r.confirmed_at)!,
          data: {
            orderId: r.id,
            code: r.code,
            customer: { crmCustomerId: r.crm_customer_id, name: r.display_name, kind: r.kind === "b2c" ? "person" : "organization", taxCode: r.tax_code, email: r.email, phone: null },
            netAmountVnd: ls.reduce((s, l) => s + vnd(l.net), 0),
            partnerRef: r.partner_ref ?? null,
            crmRef: r.source_system === "crm" ? r.opportunity_ref : null,
            items: ls.map((l) => ({ lineId: l.id, sku: l.sku, name: l.name, qty: Number(l.quantity), netVnd: vnd(l.net) })),
            confirmedAt: iso(r.confirmed_at),
            path: `/orders/${r.id}`
          }
        });
      }
    }
    out.sort((a, b) => (a.occurredAt === b.occurredAt ? a.id.localeCompare(b.id) : a.occurredAt.localeCompare(b.occurredAt)));
    return out.slice(0, limit);
  }

  app.get("/api/taki/v1/events", async (req, reply) => {
    if (!guard(req, reply, "events")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const q = req.query as { after?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    const after = decodeCursor(q.after);
    if (!after) {
      // Lần đầu: KHÔNG phát lại lịch sử; trả con trỏ ở mốc sự kiện mới nhất hiện có
      const all = await eventRows(ctx, null, 100000);
      const last = all.at(-1);
      return { schemaVersion: "1.0", moduleId: MODULE_ID, events: [], cursor: encodeCursor(last ? { at: last.occurredAt, k: last.id } : { at: ctx.nowIso(), k: "" }) };
    }
    const events = await eventRows(ctx, after, limit);
    const last = events.at(-1);
    return { schemaVersion: "1.0", moduleId: MODULE_ID, events, cursor: encodeCursor(last ? { at: last.occurredAt, k: last.id } : after) };
  });

  /* ---------------- mục 10: nhận sự kiện (opportunity.won → đơn nháp) */
  app.post("/api/taki/v1/inbox", async (req, reply) => {
    if (!guard(req, reply, "inbox")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const parsed = zEvent.safeParse((req.body as any)?.event);
    if (!parsed.success) return reply.status(422).send({ ok: false, message: "Sự kiện không đúng hợp đồng (thiếu id, type hoặc data)" });
    const ev = parsed.data;
    if (ev.type !== "opportunity.won") return { ok: true, result: "skipped", message: `Hệ Đơn hàng không xử lý loại sự kiện ${ev.type}` };
    if (!ctx.has("order.create")) return reply.status(403).send({ ok: false, message: "Tài khoản không có quyền tạo đơn trong hệ Đơn hàng" });
    const d = zWon.safeParse(ev.data);
    if (!d.success) return reply.status(422).send({ ok: false, message: `Dữ liệu opportunity.won không hợp lệ: ${d.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` });
    const w = d.data;
    if (!w.quote || w.quote.status !== "accepted") return reply.status(422).send({ ok: false, message: `Cơ hội ${w.code} chưa có báo giá được khách chấp nhận; hệ Đơn hàng chỉ tạo đơn từ báo giá đã chấp nhận` });
    try {
      const le = (await ctx.q<{ id: string }>("SELECT id FROM legal_entities WHERE id = ANY($1) AND status = 'active' ORDER BY code LIMIT 1", [ctx.legalEntityIds]))[0];
      if (!le) return reply.status(403).send({ ok: false, message: "Tài khoản không thuộc pháp nhân nào đang hoạt động" });
      const cus = await matchOrCreateCustomer(ctx, w.customer, le.id);
      const occurrence = (w.wonOccurrenceId ?? ev.id.split(":").pop() ?? "w1").slice(0, 40);
      const skus = w.quote.lines.map((l) => l.sku);
      const prods = await ctx.q<{ id: string; sku: string; version: number }>("SELECT id, sku, version FROM products WHERE sku = ANY($1)", [skus]);
      const snap = {
        currency: w.quote.currency || "VND",
        legal_entity_id: le.id,
        order_discount: String(Math.round(w.quote.orderDiscountVnd ?? 0)),
        valid_until: w.quote.validUntil ?? null,
        lines: w.quote.lines.map((l, i) => {
          const p = prods.find((x) => x.sku === l.sku);
          const taxed = l.taxState === "configured" && l.taxRatePct !== null && l.taxRatePct !== undefined;
          return { seq: i + 1, product_id: p?.id ?? null, product_version: p ? Number(p.version) : null, sku: l.sku, name: l.name, quantity: String(l.qty), unit: l.unit ?? "gói", unit_price: String(Math.round(l.unitPriceVnd)), line_discount: String(Math.round(l.lineDiscountVnd ?? 0)), tax_state: taxed ? "configured" : "unknown", tax_rate: taxed ? String(Number(l.taxRatePct) / 100) : null, entitlement: {} };
        })
      };
      const owner = w.ownerEmail ? (await ctx.q<{ id: string }>("SELECT id FROM members WHERE lower(email) = lower($1) LIMIT 1", [w.ownerEmail]))[0] : undefined;
      // Phản chiếu cơ hội CRM (cùng bảng mà luồng "Tạo đơn từ cơ hội" đọc); trùng lần thắng thì giữ bản đã có
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO crm_opportunities (id, tenant_id, source_system, opportunity_id, customer_id, owner_member_id, title, stage, won_at, won_occurrence_id, legal_entity_id, quote_code, quote_version, quote_status, quote_valid_until, quote_snapshot, quote_hash, crm_version, received_at)
           VALUES ($1,$2,'crm',$3,$4,$5,$6,'won',$7,$8,$9,$10,$11,'accepted',$12,$13,$14,1,$15)
           ON CONFLICT (tenant_id, source_system, opportunity_id, won_occurrence_id) DO NOTHING`,
          [newId("co"), ctx.tenant.id, w.code, cus.id, owner?.id ?? null, (w.title || w.code).slice(0, 300), w.closedAt ?? ev.occurredAt ?? ctx.nowIso(), occurrence, le.id, w.quote!.code, w.quote!.version, w.quote!.validUntil ?? null, JSON.stringify(snap), contentHash(snap), ctx.nowIso()]
        );
      });
      const opp = (await ctx.q<{ id: string; customer_id: string; quote_version: number }>("SELECT id, customer_id, quote_version FROM crm_opportunities WHERE source_system = 'crm' AND opportunity_id = $1 AND won_occurrence_id = $2", [w.code, occurrence]))[0];
      const r = await createOrderFromOpportunity(ctx, { opportunity_id: opp.id, accepted_quote_version: Number(opp.quote_version), customer_id: opp.customer_id, won_occurrence_id: occurrence, partner_ref: w.partnerRef && /^[A-Za-z0-9._-]{2,60}$/.test(w.partnerRef) ? w.partnerRef : null });
      const o = r.body.data;
      return {
        ok: true,
        result: o.replayed ? "skipped" : "created",
        message: o.replayed ? `Cơ hội ${w.code} đã có đơn ${o.code}; không tạo trùng` : `Đã tạo đơn nháp ${o.code} từ ${w.code} (khách ${cus.created ? "mới tạo" : `ghép theo ${cus.matchedBy}`})${o.tax_complete === false ? "; thuế chờ kế toán xác định" : ""}`,
        path: `/orders/${o.order_id}`
      };
    } catch (e) {
      if (e instanceof DomainError) return reply.status(e.code === "SCOPE_DENIED" ? 403 : 422).send({ ok: false, message: e.message });
      throw e;
    }
  });
}
