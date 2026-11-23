/**
 * M23 Đơn hàng và bàn giao (đặc tả mục 12, AC13, AC16).
 * - Consumer OpportunityWon: tạo order_links (business_key = won:<closure_id>) qua hệ thống đơn hàng MÔ PHỎNG; timeout → needs_reconcile,
 *   thử lại/đối soát luôn tra theo business key trước nên chỉ liên kết MỘT đơn. Tạo handoffs (not_sent; khoá học enrollment_state
 *   waiting_payment). Một lần chốt (closure) → một yêu cầu bàn giao. Không ghi đã thu, không cấp quyền học.
 * - Bàn giao: gửi (sales) → nhận / cần bổ sung / hoàn tất (CSKH handoff.receive). Gói bàn giao chỉ chứa dữ liệu cần thiết.
 * - Webhook "orders" (có chữ ký) xác nhận/cập nhật/huỷ đơn theo business key hoặc mã đơn trong namespace nguồn.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, HANDOFF_STATUS_LABELS, zId, zReason, zVersion } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { assertTransition, fold, newId } from "@taki/domain";
import { registerConsumer, registerJobHandler, writeAudit, writeOutbox, type OutboxEvent } from "@taki/runtime";
import { opportunityAccess, opportunityVisibilitySql, requireOpportunity } from "../../lib/access";
import { assertVersion, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { processReceipt, receiveWebhook, registerWebhookProcessor } from "../../lib/webhook";
import type { Ctx } from "../../context";
import { dateStr, iso, money, pageOf, sendOk } from "../../http";
import { realtime } from "../../realtime";
import type { ServerDeps } from "../../server";
import { ENROLLMENT_LABELS, ctxQ, handoffLabel, integration, paymentDto, placeOrReconcileOrder } from "./g5-shared";

const TARGET_LABELS: Record<string, string> = { cskh: "Chăm sóc khách hàng", lms: "Đào tạo (LMS)", ops: "Đội triển khai" };
const ORDER_STATUS_LABELS: Record<string, string> = { requested: "Đang yêu cầu", linked: "Đã liên kết", failed: "Lỗi tạo đơn", needs_reconcile: "Cần đối soát", cancelled: "Đã huỷ" };
/** Mục checklist do hệ thống cập nhật (thanh toán, ghi danh), không bắt buộc tick tay khi hoàn tất bàn giao. */
const SYSTEM_CHECKLIST = ["payment_condition", "enrollment"];

// ---------------------------------------------------------------- Sau khi thắng

async function buildPackage(q: Queryable, opp: Record<string, any>, quoteVersion: Record<string, any> | null) {
  const productId = (quoteVersion ? (await q.query<{ product_id: string; product_version: number }>("SELECT product_id, product_version FROM quote_lines WHERE quote_version_id = $1 ORDER BY line_no LIMIT 1", [quoteVersion.id])).rows[0]?.product_id : null) ?? opp.product_interest ?? null;
  const productVersion = quoteVersion ? Number((await q.query<{ product_version: number }>("SELECT product_version FROM quote_lines WHERE quote_version_id = $1 ORDER BY line_no LIMIT 1", [quoteVersion.id])).rows[0]?.product_version ?? 0) || null : null;
  const product = productId ? (await q.query("SELECT id, sku, name, kind, benefits FROM products WHERE id = $1", [productId])).rows[0] ?? null : null;
  const customer = (await q.query("SELECT display_name FROM customers WHERE id = $1", [opp.customer_id])).rows[0];
  const contact = opp.contact_id ? (await q.query("SELECT display_name, verified_at FROM contacts WHERE id = $1", [opp.contact_id])).rows[0] : null;
  const quote = quoteVersion ? (await q.query("SELECT code FROM quotes WHERE id = $1", [quoteVersion.quote_id])).rows[0] : null;
  const course = product?.kind === "course";
  const benefits: string[] = product?.benefits ?? [];
  const checklist = [
    { key: "buyer_verified", label: "Thông tin người mua đã xác minh", done: Boolean(contact?.verified_at) },
    { key: "scope", label: "Phạm vi dịch vụ và cam kết", done: Boolean(benefits.length || quoteVersion?.terms) },
    { key: "schedule", label: course ? "Lịch học dự kiến" : "Lịch triển khai dự kiến", done: false },
    { key: "payment_condition", label: "Điều kiện thanh toán theo hệ thống tài chính", done: false },
    ...(course ? [{ key: "enrollment", label: "Yêu cầu ghi danh gửi đào tạo (LMS)", done: false }] : [])
  ];
  return {
    kind: product?.kind ?? null,
    pkg: {
      buyer_verified: { customer_name: customer?.display_name ?? null, contact_name: contact?.display_name ?? null, verified: Boolean(contact?.verified_at) },
      product: product ? { id: product.id, name: product.name, sku: product.sku, kind: product.kind } : null,
      product_version: productVersion,
      quote: quote ? { code: `${quote.code} / v${quoteVersion!.version_no}` } : null,
      commitments: benefits,
      payment_terms: quoteVersion?.payment_terms ?? null,
      scope: quoteVersion?.terms ?? (benefits.length ? benefits.join(", ") : null),
      schedule: null,
      checklist
    }
  };
}

/** Xử lý OpportunityWon (idempotent theo business key và closure): liên kết đơn + yêu cầu bàn giao. */
export async function handleOpportunityWon(q: Queryable, e: OutboxEvent, now: string): Promise<void> {
  const closureId = String(e.payload?.closure_id ?? "");
  if (!closureId) return;
  const closure = (await q.query("SELECT id, opportunity_id, outcome, amount::text AS amount, currency, closed_by FROM opportunity_closures WHERE id = $1", [closureId])).rows[0];
  if (!closure || closure.outcome !== "won") return;
  const opp = (await q.query("SELECT * FROM opportunities WHERE id = $1", [closure.opportunity_id])).rows[0];
  // Kiểm tra lại trạng thái trước tác dụng phụ: cơ hội đã mở lại thì không tạo đơn cho lần chốt cũ
  if (!opp || opp.status !== "won") {
    await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:orders", actor_name: "Liên kết đơn hàng", actor_type: "system", action: "order.skip", object_type: "opportunity_closure", object_id: closureId, summary: "Bỏ qua tạo đơn: cơ hội không còn ở trạng thái thắng", trace_id: e.correlation_id, at: now });
    return;
  }
  const businessKey = `won:${closureId}`;
  const qv = (await q.query("SELECT qv.* FROM quote_versions qv JOIN quotes qu ON qu.id = qv.quote_id WHERE qu.opportunity_id = $1 AND qv.status = 'accepted' ORDER BY qv.accepted_at DESC NULLS LAST LIMIT 1", [opp.id])).rows[0] ?? null;
  const orderTotal = qv?.total ? String(qv.total) : closure.amount;
  let link = (await q.query("SELECT id, status FROM order_links WHERE business_key = $1", [businessKey])).rows[0];
  if (!link) {
    const ins = await q.query("INSERT INTO order_links (id, tenant_id, opportunity_id, closure_id, customer_id, business_key, source_system, status, order_total, currency, attempts, requested_at, version) VALUES ($1,$2,$3,$4,$5,$6,'order_system','requested',$7,$8,0,$9,1) ON CONFLICT (tenant_id, business_key) DO NOTHING RETURNING id, status", [newId("ord"), e.tenant_id, opp.id, closureId, opp.customer_id, businessKey, orderTotal, closure.currency ?? opp.currency ?? "VND", now]);
    link = ins.rows[0] ?? (await q.query("SELECT id, status FROM order_links WHERE business_key = $1", [businessKey])).rows[0];
  }
  const placed = await placeOrReconcileOrder(q, { tenant_id: e.tenant_id, now, trace_id: e.correlation_id, actor_id: "system:orders" }, link.id);
  const { kind, pkg } = await buildPackage(q, opp, qv);
  const course = kind === "course";
  const target = course ? "lms" : kind === "membership" ? "cskh" : "ops";
  const h = await q.query(
    "INSERT INTO handoffs (id, tenant_id, opportunity_id, closure_id, customer_id, order_link_id, status, target_system, receiver_member_id, package, enrollment_state, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,'not_sent',$7,NULL,$8,$9,$10,$11,1) ON CONFLICT (tenant_id, closure_id) DO NOTHING RETURNING id",
    [newId("hof"), e.tenant_id, opp.id, closureId, opp.customer_id, link.id, target, JSON.stringify(pkg), course ? "waiting_payment" : "not_applicable", closure.closed_by ?? opp.owner_id, now]
  );
  await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:orders", actor_name: "Liên kết đơn hàng", actor_type: "system", action: "order.requested", object_type: "order_link", object_id: link.id, summary: `Sau chốt thắng ${opp.code}: đơn ${placed.status === "linked" ? `đã liên kết ${placed.external_order_id}` : "chờ đối soát"}; ${h.rows.length ? "tạo yêu cầu bàn giao (chưa gửi)" : "yêu cầu bàn giao đã có"}${course ? "; ghi danh chờ thanh toán đạt điều kiện" : ""}`, trace_id: e.correlation_id, at: now });
  await notify(q, { tenant_id: e.tenant_id, member_ids: [opp.owner_id], kind: "order.linked", title: placed.status === "linked" ? `Đơn hàng của ${opp.code} đã liên kết` : `Đơn hàng của ${opp.code} cần đối soát`, body: placed.message, link: "/orders", object_type: "order_link", object_id: link.id, dedupe_key: `order.linked:${link.id}:${placed.status}`, at: now });
  realtime.publish(e.tenant_id, [opp.owner_id], { type: "handoff.updated", data: { opportunity_id: opp.id }, at: now });
}

registerConsumer({ name: "g5.order_on_won", types: ["OpportunityWon"], handle: (q, e, now) => handleOpportunityWon(q, e, now) });

registerJobHandler("integration", "g5.order_reconcile", async (deps, job) => {
  const r = await deps.db.tenantTx(job.tenant_id, (q) => placeOrReconcileOrder(q, { tenant_id: job.tenant_id, now: deps.clock.nowIso(), trace_id: job.correlation_id, actor_id: "system:orders" }, String(job.payload.order_link_id)));
  return { state: "done", result: r };
});

/** Webhook đơn hàng: xác nhận/cập nhật/huỷ. Mã đơn khác với mã đã liên kết → không ghi đè, chuyển cần đối soát. */
registerWebhookProcessor("orders", async (q, c, payload) => {
  const p = z.object({ type: z.enum(["order.confirmed", "order.updated", "order.cancelled"]), business_key: z.string().max(120).optional(), external_order_id: z.string().max(80).optional(), order_total: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).optional(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(payload ?? {});
  if (!p.business_key && !p.external_order_id) throw new Error("Thiếu business_key hoặc external_order_id");
  const link = p.business_key
    ? (await q.query("SELECT * FROM order_links WHERE business_key = $1", [p.business_key])).rows[0]
    : (await q.query("SELECT * FROM order_links WHERE source_system = 'order_system' AND external_order_id = $1", [p.external_order_id])).rows[0];
  if (!link) throw new Error("Không tìm thấy liên kết đơn hàng cho sự kiện (chờ phát lại có kiểm soát)");
  if (p.external_order_id && link.external_order_id && link.external_order_id !== p.external_order_id) {
    await q.query("UPDATE order_links SET status = 'needs_reconcile', last_error = $2, version = version + 1 WHERE id = $1", [link.id, `Nguồn báo mã đơn ${p.external_order_id} khác mã đã liên kết ${link.external_order_id}; không ghi đè`]);
    return { order_link_id: link.id, status: "needs_reconcile" };
  }
  const status = p.type === "order.cancelled" ? "cancelled" : "linked";
  await q.query("UPDATE order_links SET status = $2, external_order_id = COALESCE(external_order_id, $3), order_total = COALESCE($4::numeric, order_total), due_date = COALESCE($5::date, due_date), linked_at = COALESCE(linked_at, $6), last_error = NULL, version = version + 1 WHERE id = $1", [link.id, status, p.external_order_id ?? null, p.order_total ?? null, p.due_date ?? null, c.now]);
  await writeOutbox(q, { tenant_id: c.tenant_id, aggregate_type: "order_link", aggregate_id: link.id, aggregate_version: Number(link.version) + 1, type: p.type === "order.cancelled" ? "OrderCancelled" : "OrderLinked", payload: { order_link_id: link.id, external_order_id: p.external_order_id ?? link.external_order_id }, correlation_id: c.correlation_id, actor_ref: "system:orders", at: c.now });
  return { order_link_id: link.id, status, owner_member_id: (await q.query("SELECT owner_id FROM opportunities WHERE id = $1", [link.opportunity_id])).rows[0]?.owner_id ?? null };
});

// ---------------------------------------------------------------- Đọc

function handoffDto(h: Record<string, any>) {
  return {
    id: h.id as string, status: h.status as string, status_label: handoffLabel(h.status), target_system: h.target_system as string, target_label: TARGET_LABELS[h.target_system] ?? h.target_system, target_ref: h.target_ref ?? null,
    receiver_member_id: h.receiver_member_id ?? null, enrollment_state: h.enrollment_state as string, enrollment_label: ENROLLMENT_LABELS[h.enrollment_state] ?? h.enrollment_state, needs_info_note: h.needs_info_note ?? null,
    package: h.package ?? {}, created_by: h.created_by, created_at: iso(h.created_at), sent_at: iso(h.sent_at), received_at: iso(h.received_at), completed_at: iso(h.completed_at), version: Number(h.version)
  };
}

function orderDto(o: Record<string, any>) {
  return { id: o.id as string, business_key: o.business_key as string, source_system: o.source_system as string, external_order_id: o.external_order_id ?? null, status: o.status as string, status_label: ORDER_STATUS_LABELS[o.status] ?? o.status, order_total: money(o.order_total), currency: o.currency as string, due_date: dateStr(o.due_date), attempts: Number(o.attempts), last_error: o.last_error ?? null, requested_at: iso(o.requested_at), linked_at: iso(o.linked_at), version: Number(o.version) };
}

/** Handoff đọc được: theo cơ hội (access.ts: chủ sở hữu, đội, GĐ, tài chính, CSKH đã được bàn giao). */
async function loadHandoff(ctx: Ctx, id: string) {
  const h = (await ctx.q("SELECT * FROM handoffs WHERE id = $1", [id]))[0];
  if (!h) throw new DomainError("NOT_FOUND");
  const a = await opportunityAccess(ctx, h.opportunity_id);
  if (a.access === "none") throw new DomainError("NOT_FOUND");
  return { h, opp: a.row, access: a.access };
}

async function connectors(ctx: Ctx) {
  const q = ctxQ(ctx);
  return { orders: await integration(q, "orders"), lms: await integration(q, "lms"), finance: await integration(q, "finance") };
}

export async function registerOrders(app: FastifyInstance, deps: ServerDeps) {
  /** Danh sách lần chốt thắng có đơn/bàn giao (lọc theo quyền cơ hội). */
  app.get("/api/v1/orders", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("payment.read", "handoff.create", "handoff.receive");
    const f = z.object({ status: z.string().max(40).optional(), handoff: z.string().max(40).optional(), q: z.string().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const vis = opportunityVisibilitySql(ctx, "o", params);
    const rows = await ctx.q(
      `SELECT cl.id AS closure_id, cl.closed_at, cl.amount AS agreed_amount, cl.currency AS cl_currency, o.id AS opp_id, o.code AS opp_code, o.name AS opp_name, o.owner_id AS opp_owner, o.status AS opp_status,
              c.id AS cus_id, c.display_name AS cus_name, c.search_text AS cus_search,
              ol.id, ol.business_key, ol.source_system, ol.external_order_id, ol.status, ol.order_total, ol.currency, ol.due_date, ol.attempts, ol.last_error, ol.requested_at, ol.linked_at, ol.version,
              h.id AS h_id, h.status AS h_status, h.target_system AS h_target, h.receiver_member_id AS h_receiver, h.enrollment_state AS h_enroll, h.version AS h_version, h.package AS h_package,
              ps.order_link_id AS ps_id, ps.aggregate_version AS ps_version, ps.order_total AS ps_total, ps.gross_received, ps.refunded, ps.net_received, ps.outstanding, ps.cancelled AS ps_cancelled, ps.gaps, ps.as_of
         FROM opportunity_closures cl JOIN opportunities o ON o.id = cl.opportunity_id JOIN customers c ON c.id = o.customer_id
         LEFT JOIN order_links ol ON ol.closure_id = cl.id LEFT JOIN handoffs h ON h.closure_id = cl.id LEFT JOIN payment_snapshots ps ON ps.order_link_id = ol.id
        WHERE cl.outcome = 'won' AND (ol.id IS NOT NULL OR h.id IS NOT NULL) AND ${vis}
        ORDER BY cl.closed_at DESC`,
      params
    );
    const today = ctx.today();
    let list = rows.map((r) => {
      const snap = r.ps_id ? { order_total: r.ps_total, gross_received: r.gross_received, refunded: r.refunded, net_received: r.net_received, outstanding: r.outstanding, cancelled: r.ps_cancelled, gaps: r.gaps, aggregate_version: r.ps_version, as_of: r.as_of } : null;
      return {
        key: r.closure_id as string,
        closure: { id: r.closure_id, closed_at: iso(r.closed_at), agreed_amount: money(r.agreed_amount), currency: r.cl_currency },
        opportunity: { id: r.opp_id, code: r.opp_code, name: r.opp_name, owner_id: r.opp_owner, status: r.opp_status },
        customer: { id: r.cus_id, name: r.cus_name },
        order: r.id ? orderDto(r) : null,
        handoff: r.h_id ? { id: r.h_id, status: r.h_status, status_label: handoffLabel(r.h_status), target_system: r.h_target, target_label: TARGET_LABELS[r.h_target] ?? r.h_target, receiver_member_id: r.h_receiver, enrollment_state: r.h_enroll, enrollment_label: ENROLLMENT_LABELS[r.h_enroll] ?? r.h_enroll, product_name: r.h_package?.product?.name ?? null, version: Number(r.h_version) } : null,
        payment: r.id ? paymentDto(r, snap, today) : null,
        _search: `${String(r.opp_code).toLowerCase()} ${r.cus_search ?? ""} ${String(r.external_order_id ?? "").toLowerCase()}`
      };
    });
    if (f.status) list = list.filter((x) => x.order?.status === f.status);
    if (f.handoff) list = list.filter((x) => x.handoff?.status === f.handoff);
    if (f.q?.trim()) {
      const needle = fold(f.q);
      list = list.filter((x) => x._search.includes(needle));
    }
    const members = await membersLite(ctx, list.flatMap((x) => [x.opportunity.owner_id, x.handoff?.receiver_member_id]));
    const summary = {
      total: list.length,
      handoff: Object.fromEntries(Object.keys(HANDOFF_STATUS_LABELS).map((k) => [k, list.filter((x) => x.handoff?.status === k).length])),
      needs_reconcile: list.filter((x) => x.order?.status === "needs_reconcile" || x.order?.status === "failed").length,
      waiting_payment: list.filter((x) => x.handoff?.enrollment_state === "waiting_payment").length
    };
    const { items, page } = pageOf(list, f.cursor, f.limit ?? 50, `orders:${ctx.member.id}:${f.status ?? ""}:${f.handoff ?? ""}:${f.q ?? ""}`);
    return sendOk(reply, { items: items.map(({ _search, ...x }) => ({ ...x, opportunity: { ...x.opportunity, owner: members.get(x.opportunity.owner_id) ?? null }, handoff: x.handoff ? { ...x.handoff, receiver: x.handoff.receiver_member_id ? members.get(x.handoff.receiver_member_id) ?? null : null } : null })), summary, connectors: await connectors(ctx), can_create_handoff: ctx.has("handoff.create"), can_receive: ctx.has("handoff.receive") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  /** Chi tiết đơn liên kết. */
  app.get("/api/v1/orders/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("payment.read", "handoff.create", "handoff.receive");
    const { id } = req.params as { id: string };
    const o = (await ctx.q("SELECT * FROM order_links WHERE id = $1", [id]))[0];
    if (!o) throw new DomainError("NOT_FOUND");
    const a = await opportunityAccess(ctx, o.opportunity_id);
    if (a.access === "none") throw new DomainError("NOT_FOUND");
    const snap = (await ctx.q("SELECT * FROM payment_snapshots WHERE order_link_id = $1", [id]))[0] ?? null;
    const h = (await ctx.q("SELECT * FROM handoffs WHERE order_link_id = $1", [id]))[0] ?? null;
    const audit = await ctx.q("SELECT action, actor_name, summary, outcome, occurred_at FROM audit_events WHERE object_type = 'order_link' AND object_id = $1 ORDER BY occurred_at", [id]);
    return sendOk(reply, { order: orderDto(o), payment: paymentDto(o, snap, ctx.today()), handoff: h ? handoffDto(h) : null, opportunity: { id: a.row.id, code: a.row.code, name: a.row.name }, audit: audit.map((x) => ({ ...x, occurred_at: iso(x.occurred_at) })), connectors: await connectors(ctx), can_reconcile: (a.access === "edit" && ctx.has("handoff.create")) || ctx.has("payment.reconcile") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Đối soát đơn theo business key (tra trước, chỉ tạo khi nguồn chưa có): dùng khi tạo đơn bị timeout (AC16). */
  app.post("/api/v1/orders/:id/reconcile", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/reconcile", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      z.strictObject({}).parse(req.body ?? {});
      const o = (await ctx.q("SELECT * FROM order_links WHERE id = $1", [id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      const a = await opportunityAccess(ctx, o.opportunity_id);
      if (a.access === "none") throw new DomainError("NOT_FOUND");
      if (!((a.access === "edit" && ctx.has("handoff.create")) || ctx.has("payment.reconcile"))) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền đối soát đơn này");
      const r = await ctx.tx((q) => placeOrReconcileOrder(q, { tenant_id: ctx.tenant.id, now: ctx.nowIso(), trace_id: ctx.traceId, actor_id: ctx.member.id }, id));
      ctx.emit({ to: [ctx.member.id, a.row.owner_id], type: "handoff.updated", data: { order_link_id: id } });
      return { status: 200, body: { data: { order_link_id: id, ...r }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Bàn giao

  app.get("/api/v1/handoffs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("handoff.create", "handoff.receive", "payment.read");
    const f = z.object({ status: z.string().max(40).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const vis = opportunityVisibilitySql(ctx, "o", params);
    const rows = await ctx.q(`SELECT h.*, o.code AS opp_code, o.name AS opp_name, o.owner_id AS opp_owner, c.display_name AS cus_name FROM handoffs h JOIN opportunities o ON o.id = h.opportunity_id JOIN customers c ON c.id = h.customer_id WHERE ${vis} ORDER BY h.created_at DESC`, params);
    const list = rows.filter((r) => !f.status || r.status === f.status);
    const members = await membersLite(ctx, list.flatMap((r) => [r.receiver_member_id, r.opp_owner]));
    return sendOk(reply, list.map((r) => ({ ...handoffDto(r), opportunity: { id: r.opportunity_id, code: r.opp_code, name: r.opp_name, owner: members.get(r.opp_owner) ?? null }, customer: { id: r.customer_id, name: r.cus_name }, receiver: r.receiver_member_id ? members.get(r.receiver_member_id) ?? null : null })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/handoffs/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { h, opp, access } = await loadHandoff(ctx, id);
    const o = h.order_link_id ? (await ctx.q("SELECT * FROM order_links WHERE id = $1", [h.order_link_id]))[0] ?? null : null;
    const snap = o ? (await ctx.q("SELECT * FROM payment_snapshots WHERE order_link_id = $1", [o.id]))[0] ?? null : null;
    const customer = (await ctx.q("SELECT id, code, display_name FROM customers WHERE id = $1", [h.customer_id]))[0] ?? null;
    const audit = await ctx.q("SELECT action, actor_name, summary, reason, outcome, occurred_at FROM audit_events WHERE (object_type = 'handoff' AND object_id = $1) OR (object_type = 'order_link' AND object_id = $2) ORDER BY occurred_at", [id, h.order_link_id ?? ""]);
    const members = await membersLite(ctx, [h.receiver_member_id, h.created_by, opp.owner_id]);
    const owner = access === "edit" && ctx.has("handoff.create");
    const receiver = ctx.has("handoff.receive") && (!h.receiver_member_id || h.receiver_member_id === ctx.member.id);
    const missing = (h.package?.checklist ?? []).filter((c: any) => !c.done && !SYSTEM_CHECKLIST.includes(c.key));
    const actions = {
      send_reason: !owner ? "Chỉ người phụ trách cơ hội gửi bàn giao" : h.status === "not_sent" || h.status === "needs_info" ? null : "Bàn giao đã được gửi",
      receive_reason: !receiver ? "Chỉ CSKH được chỉ định nhận bàn giao" : h.status === "sent" ? null : "Chỉ nhận bàn giao đang ở trạng thái Đã gửi",
      needs_info_reason: !receiver ? "Chỉ CSKH được chỉ định" : h.status === "sent" || h.status === "received" ? null : "Chỉ yêu cầu bổ sung khi đã gửi hoặc đã nhận",
      complete_reason: !receiver ? "Chỉ CSKH được chỉ định" : h.status !== "received" ? "Chỉ hoàn tất bàn giao đã nhận" : missing.length ? `Còn ${missing.length} mục checklist chưa xong` : null,
      checklist_editable: (owner && ["not_sent", "needs_info"].includes(h.status)) || (receiver && h.status === "received")
    };
    return sendOk(reply, {
      ...handoffDto(h), customer, opportunity: { id: opp.id, code: opp.code, name: opp.name, owner: members.get(opp.owner_id) ?? null, status: opp.status },
      receiver: h.receiver_member_id ? members.get(h.receiver_member_id) ?? null : null, created_by_member: members.get(h.created_by) ?? null,
      order: o ? orderDto(o) : null, payment: o ? paymentDto(o, snap, ctx.today()) : null, audit: audit.map((x) => ({ ...x, occurred_at: iso(x.occurred_at) })), actions, connectors: await connectors(ctx)
    }, ctx.meta({ as_of: ctx.nowIso(), version: Number(h.version) }));
  });

  /** Gửi yêu cầu bàn giao (CTA M23): sales phụ trách cơ hội; chọn người nhận CSKH; bổ sung lịch/phạm vi. */
  app.post("/api/v1/handoffs/:id/send", async (req, reply) =>
    withIdempotency(req, reply, "POST /handoffs/:id/send", async () => {
      const ctx = req.ctx;
      ctx.require("handoff.create");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion, receiver_member_id: zId.nullable().optional(), schedule: z.string().trim().max(500).nullable().optional(), scope: z.string().trim().max(2000).nullable().optional(), commitments: z.array(z.string().trim().min(1).max(300)).max(20).optional() }).parse(req.body ?? {});
      const h = (await ctx.q("SELECT * FROM handoffs WHERE id = $1", [id]))[0];
      if (!h) throw new DomainError("NOT_FOUND");
      const { row: opp } = await requireOpportunity(ctx, h.opportunity_id, "edit");
      assertTransition("handoff", h.status, "sent");
      assertVersion(h.version, body.expected_version, "Bàn giao");
      if (body.receiver_member_id) {
        const ok = (await ctx.q("SELECT 1 FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.member_id = $1 AND ms.status = 'active' AND m.status IN ('active','on_leave') AND 'cskh' = ANY(ms.roles)", [body.receiver_member_id])).length;
        if (!ok) throw new DomainError("VALIDATION_FAILED", "Người nhận phải là CSKH đang hoạt động", { fieldErrors: { receiver_member_id: "Chọn nhân viên CSKH" } });
      }
      const pkg = { ...(h.package ?? {}) };
      if (body.schedule !== undefined) pkg.schedule = body.schedule;
      if (body.scope !== undefined) pkg.scope = body.scope;
      if (body.commitments) pkg.commitments = body.commitments;
      pkg.checklist = (pkg.checklist ?? []).map((c: any) => (c.key === "schedule" && pkg.schedule ? { ...c, done: true } : c.key === "scope" && pkg.scope ? { ...c, done: true } : c));
      const receiverId = body.receiver_member_id === undefined ? h.receiver_member_id : body.receiver_member_id;
      const cskh = receiverId ? [receiverId] : (await ctx.q<{ member_id: string }>("SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status = 'active' AND 'cskh' = ANY(ms.roles)")).map((r) => r.member_id);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE handoffs SET status = 'sent', receiver_member_id = $2, package = $3, sent_at = $4, needs_info_note = NULL, version = version + 1 WHERE id = $1 AND version = $5 RETURNING version", [id, receiverId, JSON.stringify(pkg), now, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bàn giao vừa thay đổi; tải lại", { currentVersion: Number(h.version) });
        await ctx.audit(q, { action: "handoff.send", object_type: "handoff", object_id: id, summary: `Gửi bàn giao ${opp.code} tới ${TARGET_LABELS[h.target_system] ?? h.target_system}`, before: { status: h.status }, after: { status: "sent", receiver_member_id: receiverId } });
        await ctx.outbox(q, { aggregate_type: "handoff", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "HandoffSent", payload: { handoff_id: id, opportunity_id: opp.id, closure_id: h.closure_id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: cskh, kind: "handoff.sent", title: `Bàn giao mới: ${opp.code}`, body: h.package?.product?.name ?? null, link: `/orders?handoff=${id}`, object_type: "handoff", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `handoff.sent:${id}:${Number(h.version) + 1}`, at: now });
      });
      ctx.emit({ to: [ctx.member.id, ...cskh], type: "handoff.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "sent" }, meta: ctx.meta() } };
    }, { required: true })
  );

  async function receiverGuard(ctx: Ctx, id: string) {
    ctx.require("handoff.receive");
    const h = (await ctx.q("SELECT * FROM handoffs WHERE id = $1", [id]))[0];
    // CSKH chỉ thấy bàn giao đã gửi cho mình hoặc cho đội chưa chỉ định người
    if (!h || h.status === "not_sent" || (h.receiver_member_id && h.receiver_member_id !== ctx.member.id)) throw new DomainError("NOT_FOUND");
    const opp = (await ctx.q("SELECT id, code, owner_id FROM opportunities WHERE id = $1", [h.opportunity_id]))[0];
    return { h, opp };
  }

  app.post("/api/v1/handoffs/:id/receive", async (req, reply) =>
    withIdempotency(req, reply, "POST /handoffs/:id/receive", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const { h, opp } = await receiverGuard(ctx, id);
      assertTransition("handoff", h.status, "received");
      assertVersion(h.version, body.expected_version, "Bàn giao");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE handoffs SET status = 'received', receiver_member_id = COALESCE(receiver_member_id, $2), received_at = $3, version = version + 1 WHERE id = $1 AND version = $4 AND status = 'sent' RETURNING version", [id, ctx.member.id, now, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bàn giao vừa thay đổi; tải lại", { currentVersion: Number(h.version) });
        await ctx.audit(q, { action: "handoff.receive", object_type: "handoff", object_id: id, summary: `Nhận bàn giao ${opp.code}`, before: { status: "sent" }, after: { status: "received" } });
        await ctx.outbox(q, { aggregate_type: "handoff", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "HandoffAccepted", payload: { handoff_id: id, opportunity_id: opp.id, closure_id: h.closure_id, receiver_member_id: h.receiver_member_id ?? ctx.member.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [opp.owner_id, h.created_by], kind: "handoff.received", title: `CSKH đã nhận bàn giao ${opp.code}`, link: `/orders?handoff=${id}`, object_type: "handoff", object_id: id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "handoff.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "received" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/handoffs/:id/needs-info", async (req, reply) =>
    withIdempotency(req, reply, "POST /handoffs/:id/needs-info", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ note: zReason, expected_version: zVersion }).parse(req.body ?? {});
      const { h, opp } = await receiverGuard(ctx, id);
      assertTransition("handoff", h.status, "needs_info");
      assertVersion(h.version, body.expected_version, "Bàn giao");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE handoffs SET status = 'needs_info', needs_info_note = $2, receiver_member_id = COALESCE(receiver_member_id, $3), version = version + 1 WHERE id = $1 AND version = $4 RETURNING version", [id, body.note, ctx.member.id, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bàn giao vừa thay đổi; tải lại", { currentVersion: Number(h.version) });
        await ctx.audit(q, { action: "handoff.needs_info", object_type: "handoff", object_id: id, summary: `Yêu cầu bổ sung bàn giao ${opp.code}`, reason: body.note });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [opp.owner_id, h.created_by], kind: "handoff.needs_info", title: `Bàn giao ${opp.code} cần bổ sung`, body: body.note, link: `/orders?handoff=${id}`, object_type: "handoff", object_id: id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `handoff.needs_info:${id}:${Number(h.version) + 1}`, at: now });
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "handoff.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "needs_info" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đánh dấu mục checklist (người gửi khi chuẩn bị; người nhận khi xử lý). Mục do hệ thống cập nhật không sửa tay. */
  app.post("/api/v1/handoffs/:id/checklist", async (req, reply) =>
    withIdempotency(req, reply, "POST /handoffs/:id/checklist", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ key: z.string().min(1).max(40), done: z.boolean(), expected_version: zVersion }).parse(req.body ?? {});
      if (SYSTEM_CHECKLIST.includes(body.key)) throw new DomainError("VALIDATION_FAILED", "Mục này do hệ thống tài chính/đào tạo cập nhật, không đánh dấu tay", { fieldErrors: { key: "Không sửa tay" } });
      const { h, opp, access } = await loadHandoff(ctx, id);
      const owner = access === "edit" && ctx.has("handoff.create") && ["not_sent", "needs_info"].includes(h.status);
      const receiver = ctx.has("handoff.receive") && h.status === "received" && (!h.receiver_member_id || h.receiver_member_id === ctx.member.id);
      if (!owner && !receiver) throw new DomainError("SCOPE_DENIED", "Bạn không cập nhật được checklist ở trạng thái này");
      assertVersion(h.version, body.expected_version, "Bàn giao");
      const list = (h.package?.checklist ?? []) as { key: string; label: string; done: boolean }[];
      if (!list.some((c) => c.key === body.key)) throw new DomainError("VALIDATION_FAILED", "Không có mục checklist này", { fieldErrors: { key: "Không hợp lệ" } });
      const pkg = { ...h.package, checklist: list.map((c) => (c.key === body.key ? { ...c, done: body.done } : c)) };
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE handoffs SET package = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING version", [id, JSON.stringify(pkg), body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bàn giao vừa thay đổi; tải lại", { currentVersion: Number(h.version) });
        await ctx.audit(q, { action: "handoff.checklist", object_type: "handoff", object_id: id, summary: `${body.done ? "Hoàn thành" : "Bỏ đánh dấu"} mục "${list.find((c) => c.key === body.key)?.label}" (${opp.code})` });
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "handoff.updated", data: { id } });
      return { status: 200, body: { data: { id, checklist: pkg.checklist }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/handoffs/:id/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /handoffs/:id/complete", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion, note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const { h, opp } = await receiverGuard(ctx, id);
      assertTransition("handoff", h.status, "completed");
      assertVersion(h.version, body.expected_version, "Bàn giao");
      const missing = ((h.package?.checklist ?? []) as { key: string; label: string; done: boolean }[]).filter((c) => !c.done && !SYSTEM_CHECKLIST.includes(c.key));
      if (missing.length) throw new DomainError("VALIDATION_FAILED", "Còn mục checklist chưa hoàn thành", { context: { missing: missing.map((m) => ({ key: m.key, label: m.label })) } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE handoffs SET status = 'completed', completed_at = $2, version = version + 1 WHERE id = $1 AND version = $3 AND status = 'received' RETURNING version", [id, now, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bàn giao vừa thay đổi; tải lại", { currentVersion: Number(h.version) });
        await ctx.audit(q, { action: "handoff.complete", object_type: "handoff", object_id: id, summary: `Hoàn tất bàn giao ${opp.code}${h.enrollment_state !== "not_applicable" ? ` (ghi danh: ${ENROLLMENT_LABELS[h.enrollment_state]})` : ""}`, reason: body.note ?? null });
        await ctx.outbox(q, { aggregate_type: "handoff", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "HandoffCompleted", payload: { handoff_id: id, opportunity_id: opp.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [opp.owner_id], kind: "handoff.completed", title: `Bàn giao ${opp.code} đã hoàn tất`, link: `/orders?handoff=${id}`, object_type: "handoff", object_id: id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "handoff.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "completed" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Webhook đơn hàng
  app.post("/api/v1/webhooks/orders", async (req, reply) => {
    const r = await receiveWebhook(req, deps, "orders");
    const now = deps.clock.nowIso();
    const meta = { request_id: String(req.id), trace_id: r.correlation_id, mode: deps.config.appMode, as_of: now, freshness: "fresh", completeness: "complete", definition_version: null, warnings: [], scope: { tenant_id: r.tenant_id, member_id: null, roles: [] } };
    if (r.duplicate) {
      const st = (await deps.db.tq<{ status: string }>(r.tenant_id, "SELECT status FROM webhook_receipts WHERE id = $1", [r.receipt_id]))[0]?.status;
      if (st !== "failed") return reply.status(200).send({ data: { receipt_id: r.receipt_id, duplicate: true, processed: false }, meta });
    }
    const out = await processReceipt(deps.db, deps.clock, "orders", r);
    const res = (out.result ?? {}) as Record<string, unknown>;
    if (out.ok && res.owner_member_id) realtime.publish(r.tenant_id, [String(res.owner_member_id)], { type: "handoff.updated", data: { order_link_id: res.order_link_id }, at: now });
    return reply.status(out.ok ? 200 : 202).send({ data: { receipt_id: r.receipt_id, duplicate: false, processed: out.ok, error: out.ok ? null : out.error, result: res }, meta });
  });
}
