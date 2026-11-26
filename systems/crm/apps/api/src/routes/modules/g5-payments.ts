/**
 * M24 Thanh toán và công nợ liên kết (đặc tả mục 12, 13; AC13, AC14, AC15).
 * - CRM KHÔNG sửa tiền: không có endpoint ghi/sửa số tiền cho bất kỳ vai trò nào. Tiền chỉ đến từ webhook "finance" có chữ ký.
 * - Webhook ghi payment_events (unique theo nguồn + event_id) rồi tính lại payment_snapshots bằng foldPaymentLedger: event trùng không cộng,
 *   event cũ/sai thứ tự không ghi đè version mới, hoàn tiền ghi riêng (thu ròng = thu − hoàn), outbox PaymentUpdated.
 * - Điều kiện thanh toán đạt → yêu cầu ghi danh (requested); LMS đang đánh giá nên dừng ở chờ, không cấp quyền học.
 * - "Mở đối soát": sổ sự kiện vs bản đọc đã lưu vs tính lại; tài chính có thể tính lại bản đọc từ sổ (không đổi sổ).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, fold, newId } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";
import { opportunityAccess, opportunityVisibilitySql } from "../../lib/access";
import { membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { processReceipt, receiveWebhook, registerWebhookProcessor } from "../../lib/webhook";
import type { Ctx } from "../../context";
import { iso, money, pageOf, sendOk } from "../../http";
import { realtime } from "../../realtime";
import type { ServerDeps } from "../../server";
import { ENROLLMENT_LABELS, ctxQ, evaluateEnrollment, foldLedger, integration, ledgerOf, paymentDto, recomputeSnapshot } from "./g5-shared";

const KIND_LABELS: Record<string, string> = { received: "Thu tiền", refunded: "Hoàn tiền", snapshot: "Số dư đối soát", order_total: "Tổng đơn", cancelled: "Huỷ đơn" };

const zFinanceEvent = z.object({
  type: z.string().max(60).optional(),
  kind: z.enum(["received", "refunded", "snapshot", "order_total", "cancelled"]),
  external_order_id: z.string().max(80).optional(),
  business_key: z.string().max(120).optional(),
  aggregate_version: z.number().int().min(1).max(1_000_000),
  amount: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).nullable().optional(),
  gross_received: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).nullable().optional(),
  refunded: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).nullable().optional(),
  order_total: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).nullable().optional(),
  occurred_at: z.string().datetime({ offset: true })
});

/** Bộ xử lý sự kiện thanh toán (dùng cho lần nhận đầu và phát lại có kiểm soát ở G7). */
registerWebhookProcessor("finance", async (q, c, payload) => {
  const p = zFinanceEvent.parse(payload ?? {});
  if (!p.external_order_id && !p.business_key) throw new Error("Thiếu external_order_id hoặc business_key");
  if ((p.kind === "received" || p.kind === "refunded" || p.kind === "order_total") && !p.amount) throw new Error(`Sự kiện ${p.kind} cần amount`);
  const link = p.business_key
    ? (await q.query("SELECT * FROM order_links WHERE business_key = $1", [p.business_key])).rows[0]
    : (await q.query("SELECT * FROM order_links WHERE source_system = 'order_system' AND external_order_id = $1", [p.external_order_id])).rows[0];
  if (!link) throw new Error("Không tìm thấy đơn liên kết cho sự kiện thanh toán (chờ đối soát/phát lại)");
  const ins = await q.query(
    "INSERT INTO payment_events (id, tenant_id, order_link_id, source_system, event_id, aggregate_version, kind, amount, gross_received, refunded, order_total, occurred_at, received_at, correlation_id) VALUES ($1,$2,$3,'finance',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (tenant_id, source_system, event_id) DO NOTHING RETURNING id",
    [newId("pev"), c.tenant_id, link.id, c.event_id, p.aggregate_version, p.kind, p.amount ?? null, p.gross_received ?? null, p.refunded ?? null, p.order_total ?? null, p.occurred_at, c.now, c.correlation_id]
  );
  const owner = (await q.query<{ owner_id: string }>("SELECT owner_id FROM opportunities WHERE id = $1", [link.opportunity_id])).rows[0]?.owner_id ?? null;
  if (!ins.rows.length) return { order_link_id: link.id, applied: false, duplicate: true, owner_member_id: owner };
  const before = (await q.query("SELECT aggregate_version FROM payment_snapshots WHERE order_link_id = $1", [link.id])).rows[0];
  const s = await recomputeSnapshot(q, c.tenant_id, link.id, c.now);
  const enrollment = await evaluateEnrollment(q, { tenant_id: c.tenant_id, now: c.now, trace_id: c.correlation_id }, link.id, s, link.order_total === null ? null : String(link.order_total));
  await writeOutbox(q, { tenant_id: c.tenant_id, aggregate_type: "order_link", aggregate_id: link.id, aggregate_version: s.aggregate_version, type: "PaymentUpdated", payload: { order_link_id: link.id, opportunity_id: link.opportunity_id, aggregate_version: s.aggregate_version, late_event: Boolean(before && Number(before.aggregate_version) > p.aggregate_version) }, correlation_id: c.correlation_id, actor_ref: "system:finance", at: c.now });
  return { order_link_id: link.id, applied: true, duplicate: false, aggregate_version: s.aggregate_version, late_event: Boolean(before && Number(before.aggregate_version) > p.aggregate_version), gaps: s.gaps, enrollment_requested: enrollment.requested, owner_member_id: owner };
});

async function visibleLink(ctx: Ctx, id: string) {
  const o = (await ctx.q("SELECT * FROM order_links WHERE id = $1", [id]))[0];
  if (!o) throw new DomainError("NOT_FOUND");
  const a = await opportunityAccess(ctx, o.opportunity_id);
  if (a.access === "none") throw new DomainError("NOT_FOUND");
  return { o, opp: a.row };
}

export async function registerPayments(app: FastifyInstance, deps: ServerDeps) {
  /** Bản đọc thanh toán theo đơn liên kết (lọc quyền cơ hội). Tổng chỉ tính trên dòng đã lọc. */
  app.get("/api/v1/payments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payment.read");
    const f = z.object({ collection: z.string().max(40).optional(), q: z.string().max(100).optional(), overdue: z.enum(["0", "1"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const vis = opportunityVisibilitySql(ctx, "o", params);
    const rows = await ctx.q(
      `SELECT ol.*, o.code AS opp_code, o.name AS opp_name, o.owner_id AS opp_owner, c.id AS cus_id, c.display_name AS cus_name, c.search_text AS cus_search, h.enrollment_state AS h_enroll,
              ps.order_link_id AS ps_id, ps.aggregate_version AS ps_version, ps.order_total AS ps_total, ps.gross_received, ps.refunded, ps.net_received, ps.outstanding, ps.cancelled AS ps_cancelled, ps.gaps, ps.as_of
         FROM order_links ol JOIN opportunities o ON o.id = ol.opportunity_id JOIN customers c ON c.id = ol.customer_id
         LEFT JOIN payment_snapshots ps ON ps.order_link_id = ol.id LEFT JOIN handoffs h ON h.order_link_id = ol.id
        WHERE ${vis} ORDER BY ol.requested_at DESC`,
      params
    );
    const today = ctx.today();
    let list = rows.map((r) => {
      const snap = r.ps_id ? { order_total: r.ps_total, gross_received: r.gross_received, refunded: r.refunded, net_received: r.net_received, outstanding: r.outstanding, cancelled: r.ps_cancelled, gaps: r.gaps, aggregate_version: r.ps_version, as_of: r.as_of } : null;
      return {
        ...paymentDto(r, snap, today),
        external_order_id: r.external_order_id ?? null, order_status: r.status as string,
        opportunity: { id: r.opportunity_id, code: r.opp_code, name: r.opp_name, owner_id: r.opp_owner as string }, customer: { id: r.cus_id, name: r.cus_name },
        enrollment_state: r.h_enroll ?? null, enrollment_label: r.h_enroll ? ENROLLMENT_LABELS[r.h_enroll] : null,
        _search: `${String(r.opp_code).toLowerCase()} ${r.cus_search ?? ""} ${String(r.external_order_id ?? "").toLowerCase()}`
      };
    });
    if (f.collection) list = list.filter((x) => x.collection === f.collection);
    if (f.overdue === "1") list = list.filter((x) => x.overdue);
    if (f.q?.trim()) {
      const needle = fold(f.q);
      list = list.filter((x) => x._search.includes(needle));
    }
    // Tổng theo tiền tệ trên các dòng đã lọc; dòng chưa có xác nhận tài chính không cộng 0 giả mà đếm riêng
    const totals: Record<string, { order_total: string; gross_received: string; refunded: string; net_received: string; outstanding: string; rows: number }> = {};
    let missing = 0;
    for (const x of list) {
      if (x.completeness === "no_data") { missing++; continue; }
      const t = (totals[x.currency] ??= { order_total: "0", gross_received: "0", refunded: "0", net_received: "0", outstanding: "0", rows: 0 });
      t.order_total = D(t.order_total).plus(D(x.order_total ?? "0")).toFixed();
      t.gross_received = D(t.gross_received).plus(D(x.gross_received ?? "0")).toFixed();
      t.refunded = D(t.refunded).plus(D(x.refunded ?? "0")).toFixed();
      t.net_received = D(t.net_received).plus(D(x.net_received ?? "0")).toFixed();
      t.outstanding = D(t.outstanding).plus(D(x.outstanding ?? "0")).toFixed();
      t.rows++;
    }
    const finance = await integration(ctxQ(ctx), "finance");
    const asOf = list.map((x) => x.as_of).filter(Boolean).sort().at(-1) ?? null;
    const partial = missing > 0 || list.some((x) => x.completeness === "partial");
    const members = await membersLite(ctx, list.map((x) => x.opportunity.owner_id));
    const { items, page } = pageOf(list, f.cursor, f.limit ?? 50, `payments:${ctx.member.id}:${f.collection ?? ""}:${f.overdue ?? ""}:${f.q ?? ""}`);
    const connected = finance?.status === "connected";
    return sendOk(
      reply,
      { items: items.map(({ _search, ...x }) => ({ ...x, opportunity: { ...x.opportunity, owner: members.get(x.opportunity.owner_id) ?? null } })), totals, rows_without_finance_data: missing, connector: finance, definitions: { net_received: "Tiền thu ròng = thu đã xác nhận − hoàn đã xác nhận (nguồn tài chính)", outstanding: "Còn phải thu = tổng đơn − tiền thu ròng, theo hệ thống tài chính" }, can_reconcile: ctx.has("payment.reconcile") },
      ctx.meta({ as_of: asOf, freshness: connected ? "fresh" : "unknown", completeness: partial ? "partial" : "complete", warnings: connected ? [] : ["Kết nối tài chính chưa sẵn sàng: số liệu là bản đọc cuối cùng đã nhận"], missing_reasons: missing ? { totals: `${missing} đơn chưa có xác nhận từ tài chính, không cộng vào tổng` } : undefined })
    );
  });

  /** Bản đọc một đơn: tổng đơn, đã thu, hoàn (giữ riêng), thu ròng, còn phải thu, hạn, nguồn, thời điểm, khoảng trống phiên bản. */
  app.get("/api/v1/payments/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payment.read");
    const { id } = req.params as { id: string };
    const { o, opp } = await visibleLink(ctx, id);
    const snap = (await ctx.q("SELECT * FROM payment_snapshots WHERE order_link_id = $1", [id]))[0] ?? null;
    const ledger = await ledgerOf(ctxQ(ctx), id);
    const h = (await ctx.q("SELECT id, status, enrollment_state FROM handoffs WHERE order_link_id = $1", [id]))[0] ?? null;
    const customer = (await ctx.q("SELECT id, display_name FROM customers WHERE id = $1", [o.customer_id]))[0] ?? null;
    const dto = paymentDto(o, snap, ctx.today());
    const ev = ledger.map((e) => ({ ...e, kind_label: KIND_LABELS[e.kind] ?? e.kind }));
    return sendOk(
      reply,
      { ...dto, external_order_id: o.external_order_id, order_status: o.status, opportunity: { id: opp.id, code: opp.code, name: opp.name, status: opp.status }, customer, handoff: h ? { id: h.id, status: h.status, enrollment_state: h.enrollment_state, enrollment_label: ENROLLMENT_LABELS[h.enrollment_state] } : null, receipts: ev.filter((e) => e.kind === "received"), refunds: ev.filter((e) => e.kind === "refunded"), ledger: ev, connector: await integration(ctxQ(ctx), "finance"), can_reconcile: ctx.has("payment.reconcile") },
      ctx.meta({ as_of: dto.as_of, freshness: snap ? "fresh" : "unknown", completeness: dto.completeness === "complete" ? "complete" : "partial", version: dto.aggregate_version, missing_reasons: dto.missing_reason ? { payment: dto.missing_reason } : undefined })
    );
  });

  /** Mở đối soát (chỉ đọc): sổ sự kiện vs bản đọc đã lưu vs tính lại từ sổ. */
  app.get("/api/v1/payments/:id/reconcile", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payment.read");
    const { id } = req.params as { id: string };
    const { o } = await visibleLink(ctx, id);
    const snap = (await ctx.q("SELECT * FROM payment_snapshots WHERE order_link_id = $1", [id]))[0] ?? null;
    const ledger = await ledgerOf(ctxQ(ctx), id);
    const re = foldLedger(ledger);
    const stored = snap ? { aggregate_version: Number(snap.aggregate_version), order_total: money(snap.order_total), gross_received: money(snap.gross_received), refunded: money(snap.refunded), net_received: money(snap.net_received), outstanding: money(snap.outstanding), cancelled: Boolean(snap.cancelled), gaps: (snap.gaps ?? []) as number[], as_of: iso(snap.as_of), updated_at: iso(snap.updated_at) } : null;
    const fields = ["aggregate_version", "order_total", "gross_received", "refunded", "net_received", "outstanding"] as const;
    const eq = (a: unknown, b: unknown) => (a === null || a === undefined ? b === null || b === undefined : b !== null && b !== undefined && D(String(a)).eq(D(String(b))));
    const matches = Object.fromEntries(fields.map((k) => [k, stored ? eq(stored[k], (re as any)[k]) : false]));
    return sendOk(
      reply,
      { order_link_id: id, external_order_id: o.external_order_id, ledger: ledger.map((e) => ({ ...e, kind_label: KIND_LABELS[e.kind] ?? e.kind })), stored, recomputed: { aggregate_version: re.aggregate_version, order_total: re.order_total, gross_received: re.gross_received, refunded: re.refunded, net_received: re.net_received, outstanding: re.outstanding, cancelled: re.cancelled, gaps: re.gaps }, matches, all_match: Boolean(stored) && Object.values(matches).every(Boolean), gaps: re.gaps, can_recompute: ctx.has("payment.reconcile"), note: "Chỉ đọc. Sửa tiền thực hiện ở hệ thống tài chính (nguồn chuẩn), CRM nhận lại qua sự kiện có chữ ký." },
      ctx.meta({ as_of: stored?.as_of ?? null, completeness: re.gaps.length ? "partial" : "complete" })
    );
  });

  /** Tài chính: tính lại bản đọc từ sổ sự kiện (không thêm/sửa sự kiện, không nhận số tiền từ người dùng). */
  app.post("/api/v1/payments/:id/recompute", async (req, reply) =>
    withIdempotency(req, reply, "POST /payments/:id/recompute", async () => {
      const ctx = req.ctx;
      ctx.require("payment.reconcile");
      const { id } = req.params as { id: string };
      z.strictObject({}).parse(req.body ?? {});
      const { o, opp } = await visibleLink(ctx, id);
      const s = await ctx.tx(async (q) => {
        const st = await recomputeSnapshot(q, ctx.tenant.id, id, ctx.nowIso());
        await ctx.audit(q, { action: "payment.recompute", object_type: "order_link", object_id: id, summary: `Tính lại bản đọc thanh toán từ sổ sự kiện (phiên bản ${st.aggregate_version})`, after: { net_received: st.net_received, outstanding: st.outstanding } });
        return st;
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "payment.updated", data: { order_link_id: id, opportunity_id: o.opportunity_id } });
      return { status: 200, body: { data: { order_link_id: id, aggregate_version: s.aggregate_version, net_received: s.net_received, outstanding: s.outstanding, gaps: s.gaps }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Webhook tài chính
  app.post("/api/v1/webhooks/finance", async (req, reply) => {
    const r = await receiveWebhook(req, deps, "finance");
    const now = deps.clock.nowIso();
    const meta = { request_id: String(req.id), trace_id: r.correlation_id, mode: deps.config.appMode, as_of: now, freshness: "fresh", completeness: "complete", definition_version: null, warnings: [], scope: { tenant_id: r.tenant_id, member_id: null, roles: [] } };
    if (r.duplicate) {
      // Sự kiện đã nhận: không cộng thêm. Chỉ xử lý lại nếu lần trước thất bại (an toàn vì sổ chống trùng theo event_id).
      const st = (await deps.db.tq<{ status: string }>(r.tenant_id, "SELECT status FROM webhook_receipts WHERE id = $1", [r.receipt_id]))[0]?.status;
      if (st !== "failed") return reply.status(200).send({ data: { receipt_id: r.receipt_id, duplicate: true, processed: false }, meta });
    }
    const out = await processReceipt(deps.db, deps.clock, "finance", r);
    const res = (out.result ?? {}) as Record<string, unknown>;
    if (out.ok && res.owner_member_id) realtime.publish(r.tenant_id, [String(res.owner_member_id)], { type: "payment.updated", data: { order_link_id: res.order_link_id }, at: now });
    return reply.status(out.ok ? 200 : 202).send({ data: { receipt_id: r.receipt_id, duplicate: false, processed: out.ok, error: out.ok ? null : out.error, result: res }, meta });
  });
}
