/**
 * G3 · Đơn hàng từ đối tác (M17) và chi tiết đơn. Số tiền từ receipt/refund allocations và line_balances (không tính lại).
 *  GET /orders       lọc chương trình / kỳ / trạng thái (có Earn, chưa thu, huỷ, không nguồn, đang kiểm tra...); đếm và tổng TRONG quyền
 *  GET /orders/:id   dòng hàng, ghi nhận, thu, hoàn, bút toán (cần commission.read), lý do giữ / chặn
 * Route /orders/:id/calculation (M18) thuộc G4.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, LEDGER_TYPE } from "@taki/contracts";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { canSeePartner, partnerFilter, requireLine } from "../../lib/access";
import { blockingReason, maturityOf } from "../../lib/ledger";
import { CATEGORY_LABEL, ORDER_CATEGORIES, groupOrders, lineViews, type OrderCategory } from "../../lib/g3-orders";
import type { ServerDeps } from "../../server";
import { partnersLite, plite, queryableOf, readCtx } from "./g3-common";

const zOrderQuery = z.object({
  program: z.string().max(40).optional(),
  period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  status: z.enum(["all", ...ORDER_CATEGORIES]).optional(),
  partner: z.string().max(40).optional(),
  q: z.string().max(80).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

const sumStr = (vals: string[]) => vals.reduce((s, v) => s + BigInt(v), 0n).toString();

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/orders", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("order.read");
    const qp = zOrderQuery.parse(req.query ?? {});
    const pf = await partnerFilter(ctx, "ol.partner_id", 1);
    const params: unknown[] = [...pf.params];
    let where = pf.sql;
    if (qp.program) {
      params.push(qp.program);
      where += ` AND pr.code = $${params.length}`;
    }
    if (qp.period) {
      params.push(qp.period);
      where += ` AND ol.period_code = $${params.length}`;
    }
    if (qp.partner) {
      params.push(qp.partner);
      where += ` AND ol.partner_id = (SELECT id FROM partners WHERE id = $${params.length} OR code = $${params.length})`;
    }
    if (qp.q?.trim()) {
      params.push(`%${qp.q.trim().toUpperCase()}%`);
      where += ` AND upper(ol.order_id) LIKE $${params.length}`;
    }
    const lines = await lineViews(readCtx(ctx), where, params);
    const orders = groupOrders(lines);
    const counts: Record<string, number> = { all: orders.length };
    for (const c of ORDER_CATEGORIES) counts[c] = orders.filter((o) => o.category === c).length;
    const status = qp.status ?? "earn";
    const filtered = status === "all" ? orders : orders.filter((o) => o.category === (status as OrderCategory));
    const pl = await partnersLite(ctx, filtered.map((o) => o.partner_id));
    const rows = filtered.map((o) => ({
      order_id: o.order_id,
      partner: plite(pl, o.partner_id),
      program_code: o.program_code,
      period_code: o.period_code,
      confirmed_at: o.confirmed_at,
      customer_code: o.customer_code,
      order_status: o.order_status,
      eligible: o.eligible,
      collected: o.collected,
      refunded: o.refunded,
      commission: o.commission,
      category: o.category,
      category_label: CATEGORY_LABEL[o.category],
      attribution_state: o.attribution_state,
      attribution_label: o.lines.length === 1 ? o.lines[0].attribution.state_label : "Theo từng dòng",
      lines_count: o.lines.length,
      line_ids: o.lines.map((l) => l.line_id)
    }));
    const sort = pickSort(qp.sort, ["order_id", "confirmed_at", "collected", "earned_net"] as const, "order_id", "asc");
    const keyed = rows.map((r) => ({ ...r, id: r.order_id, earned_net: BigInt(r.commission.earned_net), collected_n: BigInt(r.collected) }));
    const sorted = sortRows(keyed, sort.key === "collected" ? "collected_n" : sort.key, sort.dir).map(({ id: _i, earned_net: _e, collected_n: _c, ...r }) => r);
    const pg = pageOf(sorted, qp.cursor, qp.limit ?? 50, `orders:${ctx.member.id}:${qp.program ?? ""}:${qp.period ?? ""}:${status}:${qp.partner ?? ""}:${qp.q ?? ""}:${qp.sort ?? ""}`);
    const totals = { collected: sumStr(rows.map((r) => r.collected)), refunded: sumStr(rows.map((r) => r.refunded)), earned_net: sumStr(rows.map((r) => r.commission.earned_net)), holding: sumStr(rows.map((r) => r.commission.holding)), currency: "VND", denominator: rows.length };
    return sendOk(reply, {
      items: pg.items,
      counts,
      totals,
      filter: { program: qp.program ?? null, period: qp.period ?? null, status, partner: qp.partner ?? null },
      category_labels: CATEGORY_LABEL
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "Thu và hoàn theo phân bổ dòng đã đối soát; hoa hồng ròng theo sổ (Earn trừ Reverse/Recover) của người hưởng hiện hành", warnings: ["App 05 chưa kết nối: đơn, thu và hoàn là dữ liệu mô phỏng nhận qua sự kiện nguồn"] }), { page: pg.page });
  });

  app.get("/api/v1/orders/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("order.read");
    const { id } = req.params as { id: string };
    const first = await requireLine(ctx, id);
    const all = await lineViews(readCtx(ctx), "ol.order_id = $1", [first.order_id]);
    const lines = [];
    for (const l of all) if (!l.partner_id || (await canSeePartner(ctx, l.partner_id))) lines.push(l);
    if (!lines.length) throw new DomainError("NOT_FOUND");
    const [order] = groupOrders(lines);
    const ids = lines.map((l) => l.line_id);
    const raw = await ctx.q("SELECT * FROM order_lines WHERE id = ANY($1::text[])", [ids]);
    const qy = queryableOf(ctx);
    const now = ctx.nowIso();
    const status: { line_id: string; blocking: { code: string; label: string } | null; maturity: { matured: boolean; reason: string } }[] = [];
    for (const r of raw) {
      const b = await blockingReason(qy, r);
      const m = maturityOf(r, now);
      status.push({ line_id: r.id, blocking: b, maturity: m });
    }
    const receipts = await ctx.q<{ payment_ref: string; order_line_id: string; amount: string; reconciled_at: Date; source_version: number }>("SELECT payment_ref, order_line_id, amount_minor::text AS amount, reconciled_at, source_version FROM receipt_allocations WHERE order_line_id = ANY($1::text[]) ORDER BY reconciled_at", [ids]);
    const refunds = await ctx.q<{ refund_ref: string; order_line_id: string; amount: string; confirmed_at: Date; source_version: number }>("SELECT refund_ref, order_line_id, amount_minor::text AS amount, confirmed_at, source_version FROM refund_allocations WHERE order_line_id = ANY($1::text[]) ORDER BY confirmed_at", [ids]);
    const canLedger = ctx.has("commission.read") || ctx.has("ledger.read");
    const entries = canLedger ? await ctx.q<{ code: string; partner_id: string; order_line_id: string; type: string; amount: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null; period_code: string; period_of_origin: string | null; occurred_at: Date; reason: string | null }>("SELECT code, partner_id, order_line_id, type, amount_minor::text AS amount, from_bucket, to_bucket, source_ref, period_code, period_of_origin, occurred_at, reason FROM commission_entries WHERE order_line_id = ANY($1::text[]) ORDER BY occurred_at, code", [ids]) : [];
    const reviews = await ctx.q<{ code: string; state: string; order_line_id: string }>("SELECT code, state, order_line_id FROM attribution_reviews WHERE order_line_id = ANY($1::text[]) ORDER BY created_at", [ids]);
    const cases = await ctx.q<{ code: string; state: string; order_line_id: string }>("SELECT code, state, order_line_id FROM lead_cases WHERE order_line_id = ANY($1::text[]) ORDER BY created_at", [ids]);
    const risks = ctx.has("risk.read") ? await ctx.q<{ code: string; state: string }>("SELECT code, state FROM risk_cases WHERE order_line_ids && $1::text[]", [ids]) : [];
    const disputes = ctx.has("dispute.read") ? await ctx.q<{ code: string; state: string }>("SELECT code, state FROM disputes WHERE order_line_id = ANY($1::text[])", [ids]) : [];
    const pl = await partnersLite(ctx, [...lines.map((l) => l.partner_id), ...entries.map((e) => e.partner_id)]);
    return sendOk(reply, {
      order_id: order.order_id,
      customer_code: order.customer_code,
      confirmed_at: order.confirmed_at,
      order_status: order.order_status,
      program_code: order.program_code,
      period_code: order.period_code,
      partner: plite(pl, order.partner_id),
      eligible: order.eligible,
      collected: order.collected,
      refunded: order.refunded,
      commission: canLedger ? order.commission : null,
      category: order.category,
      category_label: CATEGORY_LABEL[order.category],
      lines: lines.map(({ customer_ref: _c, ...l }: any) => ({ ...l, partner: plite(pl, l.partner_id), commission: canLedger ? l.commission : null, status: status.find((s) => s.line_id === l.line_id) ?? null })),
      receipts: receipts.map((r) => ({ ...r, reconciled_at: iso(r.reconciled_at), source_version: Number(r.source_version) })),
      refunds: refunds.map((r) => ({ ...r, confirmed_at: iso(r.confirmed_at), source_version: Number(r.source_version) })),
      entries: entries.map((e) => ({ ...e, partner: plite(pl, e.partner_id), type_label: LEDGER_TYPE[e.type]?.label ?? e.type, occurred_at: iso(e.occurred_at) })),
      reviews,
      lead_cases: cases,
      risk_cases: risks,
      disputes
    }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", redacted_fields: canLedger ? [] : ["commission", "entries"], warnings: ["App 05 chưa kết nối: đơn, thu và hoàn là dữ liệu mô phỏng"] }));
  });
}
