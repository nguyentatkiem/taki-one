/**
 * Cầu nối TAKI ONE v1.6–v1.7 (docs/BRIDGE_CONTRACT.md mục 9, 10) cho hệ Đối tác:
 * - GET  /api/taki/v1/search : đối tác, đơn được gán, bảng kê, đợt chi… theo đúng phạm vi đối tác của người xem (runPartnerSearch).
 * - GET  /api/taki/v1/events : hệ Đối tác chưa phát sự kiện cho hệ khác; trả rỗng kèm con trỏ.
 * - POST /api/taki/v1/inbox  : nhận order.confirmed từ hệ Đơn hàng. Có partnerRef khớp coupon → chuyển thành sự kiện nguồn OrderConfirmed
 *   và đi qua ĐÚNG inbox nguồn sẵn có (acceptSourceEvent + processInbox): attribution và hoa hồng chạy theo chính sách của hệ, không có
 *   công thức mới. Idempotent theo event.id (inbox nguồn unique theo event_id). Không có partnerRef → skipped.
 * Giống cổng /api/v1/source-events (chỉ xác thực chữ ký nhà sản xuất), inbox xác thực bằng HMAC của cầu nối; X-Taki-One-Email chỉ để chọn
 * doanh nghiệp (người đó phải là thành viên đang hoạt động).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { buildCtx, type Ctx, type SessionInfo } from "../context";
import { acceptSourceEvent, processInbox } from "../lib/source-events";
import { contactHash, normalizeContact } from "../lib/g3-lead";
import { runPartnerSearch } from "./modules/g6";
import type { ServerDeps } from "../server";

const MODULE_ID = "partners";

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
  const ms = await db.userTx(u.id, (q) => q.query<{ tenant_id: string }>("SELECT tenant_id FROM memberships WHERE user_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY tenant_id", [u.id]));
  for (const m of ms.rows) {
    if (!(await db.system.query("SELECT 1 FROM tenants WHERE id = $1 AND status = 'active'", [m.tenant_id])).rows.length) continue;
    const session: SessionInfo = { id: `taki-one:${u.id}`, user_id: u.id, tenant_id: m.tenant_id, kind: "staff", mfa_verified_at: null, last_seen_at: null, created_at: clock.nowIso() };
    try {
      return await buildCtx(req, deps, session);
    } catch {
      continue;
    }
  }
  return null;
}

const zEvent = z.object({ id: z.string().min(1).max(120), type: z.string().min(1).max(60), occurredAt: z.string().max(40).optional(), source: z.string().max(40).optional(), data: z.record(z.string(), z.unknown()) });
const zConfirmed = z.object({
  orderId: z.string().min(1).max(80),
  code: z.string().min(1).max(60),
  customer: z.object({ crmCustomerId: z.string().max(80).nullable().optional(), name: z.string().max(300).nullable().optional(), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional() }),
  netAmountVnd: z.number().finite().min(0).max(1e15),
  partnerRef: z.string().max(60).nullable().optional(),
  items: z.array(z.object({ lineId: z.string().min(1).max(80), sku: z.string().min(1).max(60), name: z.string().max(300).optional(), qty: z.number().optional(), netVnd: z.number().finite().min(0).max(1e15) })).min(1).max(50),
  confirmedAt: z.string().max(40).nullable().optional()
});

/** customer_ref của hệ Đối tác: mã khách CRM đã có → khớp hash email/điện thoại (cùng cách băm với crm_customers) → mã CRM / mã ngoài. */
async function customerRefOf(ctx: Ctx, c: z.infer<typeof zConfirmed>["customer"], orderCode: string): Promise<string> {
  if (c.crmCustomerId) {
    const hit = (await ctx.q<{ customer_ref: string }>("SELECT customer_ref FROM crm_customers WHERE customer_ref = $1", [c.crmCustomerId]))[0];
    if (hit) return hit.customer_ref;
  }
  for (const raw of [c.email, c.phone]) {
    const n = normalizeContact(raw ?? null);
    if (!n) continue;
    const h = contactHash(n);
    const hit = (await ctx.q<{ customer_ref: string }>(`SELECT customer_ref FROM crm_customers WHERE ${n.kind === "phone" ? "phone_hash" : "email_hash"} = $1 LIMIT 1`, [h]))[0];
    if (hit) return hit.customer_ref;
  }
  return c.crmCustomerId ?? `ONE-${orderCode}`;
}

export async function registerTakiOneLinkRoutes(app: FastifyInstance, deps: ServerDeps) {
  /* ---------------- mục 9: tìm kiếm */
  app.get("/api/taki/v1/search", async (req, reply) => {
    if (!guard(req, reply, "search")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const qs = z.object({ q: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(20).optional() }).safeParse(req.query ?? {});
    const term = qs.success ? qs.data.q ?? "" : "";
    const limit = qs.success ? qs.data.limit ?? 8 : 8;
    if (term.length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };
    const groups = await runPartnerSearch(ctx, term);
    const items = groups.flatMap((g) => g.items.map((it) => ({ type: g.label, title: it.title, subtitle: it.subtitle, path: it.href })));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, items: items.slice(0, limit) };
  });

  /* ---------------- mục 10: hệ Đối tác chưa phát sự kiện ra ngoài */
  app.get("/api/taki/v1/events", async (req, reply) => {
    if (!guard(req, reply, "events")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const after = String((req.query as any)?.after ?? "");
    return { schemaVersion: "1.0", moduleId: MODULE_ID, events: [], cursor: after || Buffer.from(JSON.stringify({ at: ctx.nowIso(), k: "" })).toString("base64url") };
  });

  /* ---------------- mục 10: nhận order.confirmed */
  app.post("/api/taki/v1/inbox", async (req, reply) => {
    if (!guard(req, reply, "inbox")) return;
    const ctx = await viewerCtx(req, deps);
    if (!ctx) return reply.status(403).send({ error: "FORBIDDEN" });
    const parsed = zEvent.safeParse((req.body as any)?.event);
    if (!parsed.success) return reply.status(422).send({ ok: false, message: "Sự kiện không đúng hợp đồng (thiếu id, type hoặc data)" });
    const ev = parsed.data;
    if (ev.type !== "order.confirmed") return { ok: true, result: "skipped", message: `Hệ Đối tác không xử lý loại sự kiện ${ev.type}` };
    const d = zConfirmed.safeParse(ev.data);
    if (!d.success) return reply.status(422).send({ ok: false, message: `Dữ liệu order.confirmed không hợp lệ: ${d.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` });
    const o = d.data;
    const ref = (o.partnerRef ?? "").trim();
    if (!ref) return { ok: true, result: "skipped", message: `Đơn ${o.code} không có mã giới thiệu đối tác` };
    const coupon = (await ctx.q<{ code: string }>("SELECT code FROM coupons WHERE upper(code) = upper($1) LIMIT 1", [ref]))[0];
    if (!coupon) return { ok: true, result: "skipped", message: `Mã giới thiệu "${ref}" của đơn ${o.code} không khớp coupon nào trong hệ Đối tác` };
    const confirmedAt = o.confirmedAt && !Number.isNaN(Date.parse(o.confirmedAt)) ? new Date(o.confirmedAt).toISOString() : ev.occurredAt && !Number.isNaN(Date.parse(ev.occurredAt)) ? new Date(ev.occurredAt).toISOString() : ctx.nowIso();
    const customerRef = await customerRefOf(ctx, o.customer, o.code);
    const env = {
      event_id: ev.id,
      tenant_id: ctx.tenant.id,
      aggregate_id: o.code,
      aggregate_version: 1,
      occurred_at: confirmedAt,
      schema_version: "1",
      correlation_id: `taki-one:${ev.id}`.slice(0, 120),
      event_type: "OrderConfirmed" as const,
      payload: {
        order_id: o.code,
        customer_ref: customerRef,
        customer_code: o.customer.name ? `${o.customer.name}`.slice(0, 60) : "KH-***",
        confirmed_at: confirmedAt,
        coupon_code: coupon.code,
        lines: o.items.map((l) => ({ line_id: `${o.code}:${l.lineId}`.slice(0, 120), product_code: l.sku, product_name: l.name ?? l.sku, eligible_value_minor: Math.round(l.netVnd), service_eligible: false }))
      }
    };
    const acc = await acceptSourceEvent(deps.db, deps.clock, ctx.tenant.id, "app05", env);
    if (!acc.duplicate) await processInbox(deps.db, deps.clock, ctx.tenant.id, acc.inbox_id);
    const row = (await ctx.q<{ status: string; result: any; error: string | null }>("SELECT status, result, error FROM source_event_inbox WHERE id = $1", [acc.inbox_id]))[0];
    const r = row?.result ?? {};
    if (acc.duplicate) return { ok: true, result: "skipped", message: `Sự kiện đơn ${o.code} đã nhận trước đó (${row?.status ?? acc.status}); không ghi trùng`, path: `/attribution/${encodeURIComponent(o.code)}` };
    if (row?.status === "rejected") return reply.status(422).send({ ok: false, message: row.error ?? r.reason ?? "Hệ Đối tác từ chối sự kiện" });
    return { ok: true, result: "created", message: `Đã ghi nhận đơn ${o.code} (coupon ${coupon.code}): gán ${r.attribution ?? "chưa rõ"}${r.winner ? `, đối tác ${r.winner}` : ""}${r.policy ? `, chính sách ${r.policy}` : ""}`, path: `/attribution/${encodeURIComponent(o.code)}` };
  });
}
