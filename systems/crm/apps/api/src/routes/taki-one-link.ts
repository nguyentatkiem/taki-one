/**
 * Cầu nối TAKI ONE v1.6–v1.7 (docs/BRIDGE_CONTRACT.md mục 9, 10) cho CRM:
 * - GET  /api/taki/v1/search : khách, lead, cơ hội (runCrmSearch, cùng lọc quyền với /api/v1/search) và báo giá (theo quyền đọc cơ hội).
 * - GET  /api/taki/v1/events : phát opportunity.won (mỗi lần chốt thắng còn hiệu lực = một sự kiện), kèm báo giá đã được khách chấp nhận.
 * - POST /api/taki/v1/inbox  : nhận payment.confirmed từ hệ Đơn hàng → ghi một hoạt động "ghi chú" đã xong vào khách (activities.event_id
 *   duy nhất theo doanh nghiệp nên nhận lại cùng sự kiện không ghi trùng). CRM KHÔNG sửa số tiền: tiền vẫn chỉ đến từ webhook tài chính có chữ ký.
 * Người xem dựng bằng buildCtx từ X-Taki-One-Email (phiên tổng hợp, không ghi bảng sessions).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { fold, newId, normalizeEmail, normalizePhone } from "@taki/domain";
import { buildCtx, type Ctx, type SessionInfo } from "../context";
import { customerVisibilitySql, opportunityVisibilitySql } from "../lib/access";
import { runCrmSearch } from "./modules/g2-search";
import type { ServerDeps } from "../server";

const MODULE_ID = "crm";

function secret(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}
function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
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

async function viewerCtx(req: FastifyRequest, deps: ServerDeps): Promise<Ctx | null> {
  const email = String(req.headers["x-taki-one-email"] ?? "").trim();
  if (!email) return null;
  const { db, clock } = deps;
  const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND is_service = false", [email])).rows[0];
  if (!u) return null;
  const ms = await db.userTx(u.id, (q) => q.query<{ tenant_id: string }>("SELECT tenant_id FROM memberships WHERE user_id = $1 AND status = 'active' ORDER BY tenant_id", [u.id]));
  for (const m of ms.rows) {
    if (!(await db.system.query("SELECT 1 FROM tenants WHERE id = $1 AND status = 'active'", [m.tenant_id])).rows.length) continue;
    const session: SessionInfo = { id: `taki-one:${u.id}`, user_id: u.id, tenant_id: m.tenant_id, mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
    try {
      return await buildCtx(req, deps, session);
    } catch {
      continue;
    }
  }
  return null;
}

const iso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);
const vnd = (v: unknown) => Math.round(Number(v ?? 0));
interface Cursor {
  at: string;
  k: string;
}
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(s: unknown): Cursor | null {
  if (typeof s !== "string" || !s || s.length > 400) return null;
  try {
    const c = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    return typeof c?.at === "string" && !Number.isNaN(Date.parse(c.at)) && typeof c?.k === "string" ? { at: new Date(c.at).toISOString(), k: c.k } : null;
  } catch {
    return null;
  }
}
/** Mã số thuế chuẩn hoá: bỏ khoảng trắng, dấu gạch, chấm; viết hoa (MST thật 10/13 số; dữ liệu mẫu có dạng DEMO-MST-101). */
const taxKey = (s: string | null | undefined) => String(s ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
const normName = (s: string | null | undefined) => fold(String(s ?? "")).replace(/\b(cong ty|cty|tnhh|co phan|cp|jsc|ltd|mtv)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

const zEvent = z.object({ id: z.string().min(1).max(200), type: z.string().min(1).max(60), occurredAt: z.string().max(40).optional(), source: z.string().max(40).optional(), data: z.record(z.string(), z.unknown()) });
const zPay = z.object({
  receiptId: z.string().min(1).max(80),
  code: z.string().min(1).max(60),
  amountVnd: z.number().finite().min(0).max(1e15),
  orderCode: z.string().max(60).nullable().optional(),
  crmRef: z.string().max(80).nullable().optional(),
  customer: z.object({ crmCustomerId: z.string().max(80).nullable().optional(), name: z.string().max(300).nullable().optional(), taxCode: z.string().max(40).nullable().optional(), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional() }).nullable().optional(),
  confirmedAt: z.string().max(40).nullable().optional()
});

/**
 * Ghép khách CRM theo khoá chung, chỉ trong phạm vi người xem: cơ hội nguồn (crmRef) → mã khách CRM → MST (tài khoản pháp nhân)
 * → email → điện thoại (chuẩn hoá) → tên chuẩn hoá (chỉ khi duy nhất). Không ghép được → null (không tự tạo khách từ một khoản thu).
 */
export async function matchCrmCustomer(ctx: Ctx, d: z.infer<typeof zPay>): Promise<{ id: string; opportunityId: string | null; by: string } | null> {
  const vp: unknown[] = [];
  const vis = customerVisibilitySql(ctx, "c", vp);
  const visible = async (id: string) => (await ctx.q(`SELECT 1 FROM customers c WHERE c.id = $${vp.length + 1} AND c.merged_into_id IS NULL AND ${vis}`, [...vp, id])).length > 0;
  if (d.crmRef) {
    const op: unknown[] = [d.crmRef];
    const ov = opportunityVisibilitySql(ctx, "o", op);
    const o = (await ctx.q<{ id: string; customer_id: string }>(`SELECT o.id, o.customer_id FROM opportunities o WHERE (o.code = $1 OR o.id = $1) AND ${ov}`, op))[0];
    if (o) return { id: o.customer_id, opportunityId: o.id, by: "crm_ref" };
  }
  const c = d.customer;
  if (!c) return null;
  if (c.crmCustomerId && (await visible(c.crmCustomerId))) return { id: c.crmCustomerId, opportunityId: null, by: "crm_id" };
  const tax = taxKey(c.taxCode);
  if (tax.length >= 6) {
    const rows = await ctx.q<{ customer_id: string; tax_code: string }>("SELECT customer_id, tax_code FROM accounts WHERE customer_id IS NOT NULL AND tax_code IS NOT NULL");
    for (const r of rows) if (taxKey(r.tax_code) === tax && (await visible(r.customer_id))) return { id: r.customer_id, opportunityId: null, by: "tax_code" };
  }
  const em = normalizeEmail(c.email ?? null);
  if (em.ok) {
    const rows = await ctx.q<{ cid: string }>("SELECT DISTINCT coalesce(ct.customer_id, cu.id, aa.customer_id) AS cid FROM contacts ct LEFT JOIN customers cu ON cu.contact_id = ct.id LEFT JOIN account_contacts ac ON ac.contact_id = ct.id LEFT JOIN accounts aa ON aa.id = ac.account_id WHERE lower(ct.email_norm) = lower($1) AND ct.merged_into_id IS NULL", [em.normalized]);
    for (const r of rows) if (r.cid && (await visible(r.cid))) return { id: r.cid, opportunityId: null, by: "email" };
  }
  const ph = normalizePhone(c.phone ?? null);
  if (ph.ok) {
    const rows = await ctx.q<{ cid: string }>("SELECT DISTINCT coalesce(ct.customer_id, cu.id, aa.customer_id) AS cid FROM contacts ct LEFT JOIN customers cu ON cu.contact_id = ct.id LEFT JOIN account_contacts ac ON ac.contact_id = ct.id LEFT JOIN accounts aa ON aa.id = ac.account_id WHERE ct.phone_norm = $1 AND ct.phone_shared = false AND ct.merged_into_id IS NULL", [ph.e164]);
    for (const r of rows) if (r.cid && (await visible(r.cid))) return { id: r.cid, opportunityId: null, by: "phone" };
  }
  const nm = normName(c.name);
  if (nm.length >= 4) {
    const rows = await ctx.q<{ id: string; display_name: string }>(`SELECT c.id, c.display_name FROM customers c WHERE c.merged_into_id IS NULL AND ${vis}`, vp);
    const hits = rows.filter((r) => normName(r.display_name) === nm);
    if (hits.length === 1) return { id: hits[0].id, opportunityId: null, by: "name" };
  }
  return null;
}

export async function registerTakiOneLinkRoutes(app: FastifyInstance, deps: ServerDeps) {
  /* ---------------- mục 9: tìm kiếm */
  app.get("/api/taki/v1/search", async (req, reply) => {
    if (!guard(req, reply, "search")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const qs = z.object({ q: z.string().trim().max(120).optional(), limit: z.coerce.number().int().min(1).max(20).optional() }).safeParse(req.query ?? {});
    const term = qs.success ? qs.data.q ?? "" : "";
    const limit = qs.success ? qs.data.limit ?? 8 : 8;
    if (term.length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };
    const r = await runCrmSearch(ctx, { q: term, limit });
    const TYPE: Record<string, string> = { customer: "Khách hàng", lead: "Lead", opportunity: "Cơ hội" };
    const items: { type: string; title: string; subtitle: string | null; path: string }[] = [];
    for (const key of ["customer", "opportunity", "lead"]) {
      const g = (r.groups as Record<string, { items: any[] }>)[key];
      for (const it of g?.items ?? []) items.push({ type: TYPE[key], title: `${it.code ? `${it.code} · ` : ""}${it.title}`.slice(0, 200), subtitle: [it.subtitle, it.status_label].filter(Boolean).join(" · ") || null, path: it.link });
    }
    // Báo giá: đọc được khi đọc được cơ hội của báo giá (cùng điều kiện danh sách /quotes)
    if (ctx.has("quote.create") || ctx.has("quote.approve") || ctx.has("opportunity.read") || ctx.has("payment.read")) {
      const p: unknown[] = [term.toUpperCase(), `%${fold(term)}%`];
      const vis = opportunityVisibilitySql(ctx, "o", p);
      const rows = await ctx.q<{ id: string; code: string; customer: string; opp: string }>(`SELECT qu.id, qu.code, c.display_name AS customer, o.code AS opp FROM quotes qu JOIN opportunities o ON o.id = qu.opportunity_id JOIN customers c ON c.id = qu.customer_id WHERE (upper(qu.code) LIKE '%' || $1 || '%' OR c.search_text LIKE $2) AND ${vis} ORDER BY (upper(qu.code) = $1) DESC, qu.updated_at DESC LIMIT ${limit}`, p);
      for (const q of rows) items.push({ type: "Báo giá", title: `${q.code} · ${q.customer}`, subtitle: `Cơ hội ${q.opp}`, path: `/quotes/${q.id}` });
    }
    const up = term.toUpperCase();
    items.sort((a, b) => Number(b.title.toUpperCase().startsWith(up)) - Number(a.title.toUpperCase().startsWith(up)));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, items: items.slice(0, limit) };
  });

  /* ---------------- mục 10: phát opportunity.won */
  async function wonEvents(ctx: Ctx, after: Cursor | null, limit: number) {
    if (!ctx.has("opportunity.read")) return [];
    const cur = after ?? { at: "1970-01-01T00:00:00.000Z", k: "" };
    const p: unknown[] = [cur.at, cur.k];
    const vis = opportunityVisibilitySql(ctx, "o", p);
    // Lần chốt thắng còn hiệu lực: đóng 'won' mà sau đó không có lần đóng/mở lại nào khác của cùng cơ hội
    const rows = await ctx.q<Record<string, any>>(
      `SELECT cl.id AS closure_id, cl.closed_at, cl.amount::text AS cl_amount, o.id, o.code, o.name, o.amount::text AS amount, o.agreed_amount::text AS agreed, o.currency, o.customer_id, o.owner_id,
              c.display_name, c.kind, c.contact_id, c.account_id, m.email AS owner_email
         FROM opportunity_closures cl JOIN opportunities o ON o.id = cl.opportunity_id JOIN customers c ON c.id = o.customer_id LEFT JOIN members m ON m.id = o.owner_id
        WHERE cl.outcome = 'won' AND o.status = 'won' AND o.is_test = false
          AND NOT EXISTS (SELECT 1 FROM opportunity_closures x WHERE x.opportunity_id = cl.opportunity_id AND x.closed_at > cl.closed_at)
          AND (cl.closed_at > $1::timestamptz OR (cl.closed_at = $1::timestamptz AND ('crm:opportunity.won:' || cl.id) > $2))
          AND ${vis}
        ORDER BY cl.closed_at, cl.id LIMIT ${limit}`,
      p
    );
    const out = [];
    for (const r of rows) {
      // Liên hệ: khách cá nhân → contact_id; doanh nghiệp → liên hệ chính của tài khoản pháp nhân (account_contacts)
      const contact = r.contact_id
        ? (await ctx.q<{ email: string | null; phone_norm: string | null }>("SELECT email, phone_norm FROM contacts WHERE id = $1", [r.contact_id]))[0]
        : (await ctx.q<{ email: string | null; phone_norm: string | null }>("SELECT ct.email, ct.phone_norm FROM accounts a JOIN account_contacts ac ON ac.account_id = a.id JOIN contacts ct ON ct.id = ac.contact_id WHERE (a.customer_id = $1 OR a.id = $2) AND ct.merged_into_id IS NULL ORDER BY (a.id = $2) DESC, ac.is_primary DESC, ac.created_at NULLS LAST LIMIT 1", [r.customer_id, r.account_id]))[0];
      const account = (await ctx.q<{ tax_code: string | null }>("SELECT tax_code FROM accounts WHERE (id = $1 OR customer_id = $2) AND tax_code IS NOT NULL ORDER BY (id = $1) DESC LIMIT 1", [r.account_id, r.customer_id]))[0];
      const qv = (await ctx.q<Record<string, any>>("SELECT qu.code, qv.id, qv.version_no, qv.status, qv.valid_until, qv.currency, qv.order_discount_amount::text AS odisc FROM quotes qu JOIN quote_versions qv ON qv.quote_id = qu.id WHERE qu.opportunity_id = $1 AND qv.status = 'accepted' ORDER BY qv.accepted_at DESC NULLS LAST, qv.version_no DESC LIMIT 1", [r.id]))[0];
      const lines = qv ? await ctx.q<Record<string, any>>("SELECT ql.line_no, p.sku, ql.product_name, ql.unit, ql.quantity::text AS qty, ql.unit_price::text AS price, ql.line_discount::text AS disc, ql.order_discount_alloc::text AS alloc, ql.tax_state, ql.tax_rate::text AS rate FROM quote_lines ql JOIN products p ON p.id = ql.product_id WHERE ql.quote_version_id = $1 ORDER BY ql.line_no", [qv.id]) : [];
      out.push({
        id: `crm:opportunity.won:${r.closure_id}`,
        type: "opportunity.won",
        occurredAt: iso(r.closed_at)!,
        data: {
          opportunityId: r.id,
          code: r.code,
          title: r.name,
          wonOccurrenceId: r.closure_id,
          customer: { crmCustomerId: r.customer_id, name: r.display_name, kind: r.kind, taxCode: account?.tax_code ?? null, email: contact?.email ?? null, phone: contact?.phone_norm ?? null },
          amountVnd: r.currency === "VND" ? vnd(r.agreed ?? r.cl_amount ?? r.amount) : null,
          items: lines.map((l) => ({ sku: l.sku, name: l.product_name, qty: Number(l.qty), unitPriceVnd: vnd(l.price) })),
          quote: qv ? { code: qv.code, version: Number(qv.version_no), status: qv.status, validUntil: qv.valid_until ? String(iso(qv.valid_until)).slice(0, 10) : null, currency: qv.currency, orderDiscountVnd: lines.reduce((s, l) => s + vnd(l.alloc), 0), lines: lines.map((l) => ({ sku: l.sku, name: l.product_name, qty: Number(l.qty), unit: l.unit, unitPriceVnd: vnd(l.price), lineDiscountVnd: vnd(l.disc), taxState: l.tax_state, taxRatePct: l.rate === null ? null : Number(l.rate) })) } : null,
          ownerEmail: r.owner_email ?? null,
          closedAt: iso(r.closed_at),
          path: `/opportunities/${r.id}`
        }
      });
    }
    return out;
  }

  app.get("/api/taki/v1/events", async (req, reply) => {
    if (!guard(req, reply, "events")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const q = req.query as { after?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    const after = decodeCursor(q.after);
    if (!after) {
      const all = await wonEvents(ctx, null, 100000);
      const last = all.at(-1);
      return { schemaVersion: "1.0", moduleId: MODULE_ID, events: [], cursor: encodeCursor(last ? { at: last.occurredAt, k: last.id } : { at: ctx.nowIso(), k: "" }) };
    }
    const events = await wonEvents(ctx, after, limit);
    const last = events.at(-1);
    return { schemaVersion: "1.0", moduleId: MODULE_ID, events, cursor: encodeCursor(last ? { at: last.occurredAt, k: last.id } : after) };
  });

  /* ---------------- mục 10: nhận payment.confirmed → hoạt động trên khách */
  app.post("/api/taki/v1/inbox", async (req, reply) => {
    if (!guard(req, reply, "inbox")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const parsed = zEvent.safeParse((req.body as any)?.event);
    if (!parsed.success) return reply.status(422).send({ ok: false, message: "Sự kiện không đúng hợp đồng (thiếu id, type hoặc data)" });
    const ev = parsed.data;
    if (ev.type !== "payment.confirmed") return { ok: true, result: "skipped", message: `CRM không xử lý loại sự kiện ${ev.type}` };
    if (!ctx.has("activity.use") || !ctx.has("customer.read")) return reply.status(403).send({ ok: false, message: "Tài khoản không có quyền ghi hoạt động khách hàng trong CRM" });
    const d = zPay.safeParse(ev.data);
    if (!d.success) return reply.status(422).send({ ok: false, message: `Dữ liệu payment.confirmed không hợp lệ: ${d.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` });
    const pay = d.data;
    const prev = (await ctx.q<{ id: string; customer_id: string }>("SELECT id, customer_id FROM activities WHERE event_id = $1", [ev.id]))[0];
    if (prev) return { ok: true, result: "skipped", message: "Sự kiện đã được ghi trước đó; không ghi trùng", path: `/customers/${prev.customer_id}` };
    const hit = await matchCrmCustomer(ctx, pay);
    if (!hit) return { ok: true, result: "skipped", message: `Không ghép được khách CRM cho khoản thu ${pay.code} (theo cơ hội nguồn, mã khách, MST, email, điện thoại, tên); không tự tạo khách từ một khoản thu` };
    const cus = (await ctx.q<{ owner_id: string | null }>("SELECT owner_id FROM customers WHERE id = $1", [hit.id]))[0];
    const nf = new Intl.NumberFormat("vi-VN");
    const at = pay.confirmedAt && !Number.isNaN(Date.parse(pay.confirmedAt)) ? new Date(pay.confirmedAt).toISOString() : ctx.nowIso();
    const now = ctx.nowIso();
    const id = newId("act");
    const subject = `Đã thu ${nf.format(pay.amountVnd)} đ · ${pay.code}${pay.orderCode ? ` · đơn ${pay.orderCode}` : ""}`.slice(0, 300);
    const body = `Hệ Đơn hàng xác nhận khoản thu ${pay.code} (${nf.format(pay.amountVnd)} đ)${pay.orderCode ? ` cho đơn ${pay.orderCode}` : ""}. Ghi nhận tự động qua TAKI ONE; số tiền chính thức theo hệ Đơn hàng, CRM không sửa tiền.`;
    const inserted = await ctx.tx(async (q) => {
      const r = await q.query(
        `INSERT INTO activities (id, tenant_id, kind, subject, body, customer_id, opportunity_id, owner_id, status, done_at, timezone, source, source_ref, event_id, created_by, created_at, updated_at)
         VALUES ($1,$2,'note',$3,$4,$5,$6,$7,'done',$8,$9,'taki_one',$10,$11,$12,$13,$13)
         ON CONFLICT (tenant_id, event_id) WHERE event_id IS NOT NULL DO NOTHING RETURNING id`,
        [id, ctx.tenant.id, subject, body, hit.id, hit.opportunityId, cus?.owner_id ?? ctx.member.id, at, ctx.tenant.timezone || "Asia/Ho_Chi_Minh", pay.code, ev.id, ctx.member.id, now]
      );
      if (r.rows.length) await ctx.audit(q, { action: "activity.created_from_taki_one", object_type: "customer", object_id: hit.id, summary: `${subject} (ghép khách theo ${hit.by})` });
      return r.rows.length > 0;
    });
    return { ok: true, result: inserted ? "created" : "skipped", message: inserted ? `Đã ghi hoạt động "${subject}" vào khách (ghép theo ${hit.by})` : "Sự kiện đã được ghi trước đó; không ghi trùng", path: `/customers/${hit.id}` };
  });
}
