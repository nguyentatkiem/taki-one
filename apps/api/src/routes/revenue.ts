/**
 * S11 Phễu và doanh thu.
 * GET  /api/v1/revenue/funnel?period=                         phễu hiển thị → click → lead → lead đạt → khách mới, doanh thu thuần
 * GET  /api/v1/revenue/reconciliation?period=&basis=          đối soát nền tảng tự nhận / CRM / phân bổ nội bộ
 * GET  /api/v1/revenue/orders?period=&view=&channel=&cursor=   đơn hàng có phân bổ; PII chỉ khi có pii.export
 * GET  /api/v1/revenue/unmatched?state=                        hàng đợi bản ghi chưa khớp (gồm đơn thiếu phân bổ)
 * POST /api/v1/revenue/unmatched/:id/resolve                   khớp hoặc bỏ qua (data.manage, audit)
 * Nguyên tắc: một đơn chỉ ghi một lần trong business view (T19); đơn thiếu phân bổ vào hàng đợi, không tự gán kênh thắng (T22);
 * tổng trọng số mỗi đơn trong một mô hình không vượt 1; hoàn tiền trừ vào net của đơn gốc (T20).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, PLATFORM_LABEL, REPORTING_BASIS_LABEL, type Platform, type ReportingBasis } from "@taki/contracts";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, num, pageOf, pickSort, sendOk, sortRows } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { attributedByChannel, leadTotals, pctChange, platformTotals, ratioMinor, resolvePeriod, sumMinor } from "../lib/metrics";

const MODEL = "internal_v1";
const LATE_REFUND_DAYS = 7;
const PROVIDERS: Platform[] = ["meta", "tiktok", "google"];
const RECORD_TYPE_LABEL: Record<string, string> = { payment: "Thanh toán", lead: "Lead", order: "Đơn thiếu phân bổ" };
const STATE_LABEL: Record<string, string> = { open: "Chưa xử lý", matched: "Đã khớp", dismissed: "Đã bỏ qua" };

function rate(a: number, b: number): number | null {
  return b > 0 ? a / b : null;
}

/** Doanh thu doanh nghiệp theo ngày đặt đơn (timezone doanh nghiệp), mỗi đơn một lần, hoàn tiền trừ vào net của đơn gốc. */
async function revenueSummary(ctx: Ctx, start: string, end: string) {
  const brands = await ctx.scopedBrandIds();
  const r = (
    await ctx.q<Record<string, string>>(
      `SELECT coalesce(sum(gross_minor),0)::text AS gross, coalesce(sum(discount_minor),0)::text AS discount, coalesce(sum(refunded_minor),0)::text AS refunded,
              coalesce(sum(net_minor),0)::text AS net, count(*)::text AS orders, count(*) FILTER (WHERE state = 'paid')::text AS paid,
              count(*) FILTER (WHERE is_new_customer AND state = 'paid')::text AS customers,
              count(*) FILTER (WHERE refunded_minor > 0)::text AS refunded_orders,
              count(*) FILTER (WHERE refunded_minor > 0 AND refunded_at IS NOT NULL AND refunded_at - ordered_at > ($5 || ' days')::interval)::text AS late_refunds,
              coalesce(sum(refunded_minor) FILTER (WHERE refunded_minor > 0 AND refunded_at IS NOT NULL AND refunded_at - ordered_at > ($5 || ' days')::interval),0)::text AS late_refunded
       FROM orders WHERE (ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR brand_id = ANY($4))`,
      [start, end, ctx.tenant.timezone, brands, String(LATE_REFUND_DAYS)]
    )
  )[0];
  const gross = BigInt(minor(r.gross));
  const discount = BigInt(minor(r.discount));
  const refunded = BigInt(minor(r.refunded));
  const net = BigInt(minor(r.net));
  return {
    gross_minor: gross.toString(),
    discount_minor: discount.toString(),
    refunded_minor: refunded.toString(),
    net_minor: net.toString(),
    net_check_ok: gross - discount - refunded === net,
    orders: num(r.orders),
    paid_orders: num(r.paid),
    new_customers: num(r.customers),
    refunded_orders: num(r.refunded_orders),
    late_refunds: num(r.late_refunds),
    late_refunded_minor: minor(r.late_refunded)
  };
}

/** Đơn đã thanh toán thiếu phân bổ internal_v1 được đưa vào hàng đợi chưa khớp (không tự gán kênh). Đơn đã có phân bổ thì đóng tự động. */
async function syncUnattributedOrders(ctx: Ctx) {
  await ctx.q(
    `INSERT INTO unmatched_records (id, tenant_id, record_type, source, external_ref, amount_minor, currency, reason, state, occurred_at, resolution)
     SELECT 'um_ord_' || o.id, o.tenant_id, 'order', 'attribution', o.external_id, o.net_minor, o.currency,
            'Đơn hàng chưa có điểm chạm hoặc phân bổ ${MODEL}; giữ ở phần chưa phân bổ, không tự gán kênh', 'open', o.ordered_at, NULL
     FROM orders o
     WHERE o.state = 'paid' AND o.net_minor > 0
       AND NOT EXISTS (SELECT 1 FROM attribution_assignments a WHERE a.order_id = o.id AND a.tenant_id = o.tenant_id AND a.model_version = '${MODEL}')
     ON CONFLICT DO NOTHING`
  );
  await ctx.q(
    `UPDATE unmatched_records u SET state = 'matched', resolution = jsonb_build_object('action','auto_attributed','reason','Đơn đã có phân bổ từ nguồn dữ liệu','at', $1::text)
     WHERE u.record_type = 'order' AND u.state = 'open'
       AND EXISTS (SELECT 1 FROM orders o JOIN attribution_assignments a ON a.order_id = o.id AND a.tenant_id = o.tenant_id AND a.model_version = '${MODEL}' WHERE o.external_id = u.external_ref)`,
    [ctx.nowIso()]
  );
}

/** Kiểm tra tổng trọng số mỗi đơn trong mô hình không vượt 1 và đếm đơn chưa phân bổ trong kỳ. */
async function weightCheck(ctx: Ctx, start: string, end: string) {
  const brands = await ctx.scopedBrandIds();
  const r = (
    await ctx.q<Record<string, string | null>>(
      `WITH o AS (SELECT id, net_minor, state FROM orders WHERE (ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR brand_id = ANY($4))),
            w AS (SELECT a.order_id, sum(a.weight) AS w FROM attribution_assignments a JOIN o ON o.id = a.order_id WHERE a.model_version = $5 GROUP BY a.order_id)
       SELECT (SELECT count(*) FROM w)::text AS checked, (SELECT max(w) FROM w)::text AS max_w, (SELECT count(*) FROM w WHERE w > 1.000001)::text AS violations,
              (SELECT count(*) FROM o WHERE o.state = 'paid' AND o.id NOT IN (SELECT order_id FROM w))::text AS unattributed,
              (SELECT coalesce(sum(o.net_minor),0) FROM o WHERE o.id NOT IN (SELECT order_id FROM w))::text AS unattributed_net`,
      [start, end, ctx.tenant.timezone, brands, MODEL]
    )
  )[0];
  return { model_version: MODEL, orders_checked: num(r.checked), max_weight_sum: r.max_w === null ? null : Number(r.max_w), violations: num(r.violations), ok: num(r.violations) === 0, unattributed_orders: num(r.unattributed), unattributed_net_minor: minor(r.unattributed_net) };
}

/** Claim của nền tảng theo đơn (đối chiếu mã đơn với CRM), giới hạn theo brand trong phạm vi. */
async function platformClaims(ctx: Ctx, start: string, end: string) {
  const brands = await ctx.scopedBrandIds();
  return ctx.q<{ provider: string; claims: string; value: string; overlap: string; matched: string; windows: string[] }>(
    `WITH c AS (
       SELECT pc.provider, pc.order_external_id, pc.value_minor, pc.attribution_window,
              EXISTS (SELECT 1 FROM orders o WHERE o.external_id = pc.order_external_id) AS matched,
              (SELECT o.brand_id FROM orders o WHERE o.external_id = pc.order_external_id LIMIT 1) AS brand_id
       FROM platform_conversion_claims pc WHERE (pc.claimed_at AT TIME ZONE $3)::date BETWEEN $1 AND $2),
     cs AS (SELECT * FROM c WHERE $4::text[] IS NULL OR brand_id = ANY($4)),
     m AS (SELECT order_external_id, count(DISTINCT provider) AS n FROM cs GROUP BY 1)
     SELECT cs.provider, count(*)::text AS claims, coalesce(sum(cs.value_minor),0)::text AS value,
            count(*) FILTER (WHERE m.n > 1)::text AS overlap, count(*) FILTER (WHERE cs.matched)::text AS matched,
            array_agg(DISTINCT cs.attribution_window) AS windows
     FROM cs JOIN m ON m.order_external_id = cs.order_external_id GROUP BY cs.provider`,
    [start, end, ctx.tenant.timezone, brands]
  );
}

const zPeriod = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional() });

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/revenue/funnel", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const q = zPeriod.parse(req.query ?? {});
    const p = resolvePeriod(ctx, q.period);
    await syncUnattributedOrders(ctx);
    const tz = ctx.tenant.timezone;
    const [plat, platPrev, leads, leadsPrev, rev, revPrev, prevLeadData, unmatched] = await Promise.all([
      platformTotals(ctx, p.start, p.end),
      platformTotals(ctx, p.prev.start, p.prev.end),
      leadTotals(ctx, p.start, p.end),
      leadTotals(ctx, p.prev.start, p.prev.end),
      revenueSummary(ctx, p.start, p.end),
      revenueSummary(ctx, p.prev.start, p.prev.end),
      ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM leads WHERE (created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2", [p.prev.start, p.prev.end, tz]),
      ctx.q<{ n: string; amount: string; record_type: string }>("SELECT record_type, count(*)::text AS n, coalesce(sum(amount_minor),0)::text AS amount FROM unmatched_records WHERE state = 'open' GROUP BY record_type")
    ]);
    const prevHasLeads = num(prevLeadData[0]?.n) > 0;
    const sum = (xs: { impressions: number; link_clicks: number }[], k: "impressions" | "link_clicks") => xs.reduce((a, x) => a + x[k], 0);
    const impr = sum(plat, "impressions");
    const clicks = sum(plat, "link_clicks");
    const imprP = sum(platPrev, "impressions");
    const clicksP = sum(platPrev, "link_clicks");
    const noLeadPrev = "Kỳ so sánh chưa có dữ liệu lead từ CRM";
    const stages = [
      { key: "impressions", label: "Lượt hiển thị", value: impr, previous: imprP || null, source: "Nền tảng quảng cáo", note: "Tổng lượt hiển thị cấp chiến dịch, không phải số người tiếp cận duy nhất", previous_na_reason: imprP ? null : "Kỳ so sánh chưa có số liệu" },
      { key: "link_clicks", label: "Click liên kết", value: clicks, previous: clicksP || null, source: "Nền tảng quảng cáo", note: "Chỉ click liên kết, không gồm click bất kỳ", previous_na_reason: clicksP ? null : "Kỳ so sánh chưa có số liệu" },
      { key: "leads_raw", label: "Lead (CRM)", value: leads.raw, previous: prevHasLeads ? leadsPrev.raw : null, source: "CRM", note: "Lead đã khử trùng theo mã sự kiện nguồn, theo ngày tạo", previous_na_reason: prevHasLeads ? null : noLeadPrev },
      { key: "qualified_leads", label: "Lead đạt", value: leads.qualified, previous: prevHasLeads ? leadsPrev.qualified : null, source: "CRM", note: "Sales xác nhận đạt chuẩn, theo cohort ngày tạo lead", previous_na_reason: prevHasLeads ? null : noLeadPrev },
      { key: "new_customers", label: "Khách mới", value: rev.new_customers, previous: revPrev.new_customers, source: "CRM / đơn hàng", note: "Khách có đơn hợp lệ đầu tiên trong kỳ", previous_na_reason: null }
    ].map((s) => ({ ...s, change: s.previous === null ? null : pctChange(s.value, s.previous) }));
    const rates = stages.slice(1).map((s, i) => {
      const from = stages[i];
      return { from: from.key, to: s.key, label: `${from.label} > ${s.label}`, value: rate(s.value, from.value), na_reason: from.value > 0 ? null : `Không có ${from.label.toLowerCase()} trong kỳ` };
    });
    const conv = rate(rev.new_customers, leads.qualified);
    const convPrev = prevHasLeads ? rate(revPrev.new_customers, leadsPrev.qualified) : null;
    const kpi = (key: string, label: string, value: number | string | null, previous: number | string | null, extra: Record<string, unknown> = {}) => ({
      key, label, value, previous, change: value === null || previous === null ? null : pctChange(Number(value), Number(previous)), ...extra
    });
    const unmatchedOpen = unmatched.reduce((a, r) => a + num(r.n), 0);
    const unmatchedAmount = sumMinor(unmatched.map((r) => minor(r.amount)));
    return sendOk(reply, {
      period: p,
      currency: ctx.tenant.currency,
      kpis: [
        kpi("qualified_leads", "Lead đạt (đủ tiêu chí)", leads.qualified, prevHasLeads ? leadsPrev.qualified : null, { unit: "count", previous_na_reason: prevHasLeads ? null : noLeadPrev, source: "CRM" }),
        kpi("new_customers", "Khách hàng mới", rev.new_customers, revPrev.new_customers, { unit: "count", source: "CRM / đơn hàng" }),
        kpi("revenue_net", "Doanh thu thuần", rev.net_minor, revPrev.net_minor, { unit: "money", source: "CRM / đơn hàng" }),
        { key: "conversion_rate", label: "Tỷ lệ chuyển đổi", value: conv, previous: convPrev, change_points: conv !== null && convPrev !== null ? conv - convPrev : null, unit: "ratio", numerator: rev.new_customers, denominator: leads.qualified, previous_na_reason: prevHasLeads ? null : noLeadPrev, note: "Khách mới trong kỳ / lead đạt trong kỳ (cùng kỳ, không theo dõi cohort từng lead)", source: "CRM" }
      ],
      stages,
      rates,
      revenue: {
        ...rev,
        basis: "business",
        accounting_basis_vi: "Ghi nhận theo ngày đặt đơn; hoàn tiền trừ vào doanh thu thuần của đơn gốc, kể cả khi hoàn đến muộn (kỳ đã báo cáo có thể được cập nhật)",
        late_refund_rule_vi: `Hoàn tiền muộn: ghi nhận sau hơn ${LATE_REFUND_DAYS} ngày kể từ ngày đặt đơn`,
        net_share: ratioMinor(rev.net_minor, rev.gross_minor)
      },
      platform_spend_minor: sumMinor(plat.map((x) => x.spend_minor)),
      unmatched: { open: unmatchedOpen, open_amount_minor: unmatchedAmount, by_type: Object.fromEntries(unmatched.map((r) => [r.record_type, num(r.n)])), note: "Bản ghi chưa khớp không cộng vào doanh thu thuần" }
    }, await ctx.meta());
  });

  app.get("/api/v1/revenue/reconciliation", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const q = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), basis: z.enum(["platform", "business", "internal"]).optional() }).parse(req.query ?? {});
    const basis: ReportingBasis = q.basis ?? "business";
    const p = resolvePeriod(ctx, q.period);
    await syncUnattributedOrders(ctx);
    const brands = await ctx.scopedBrandIds();
    const [plat, claims, internal, rev, weights] = await Promise.all([
      platformTotals(ctx, p.start, p.end),
      platformClaims(ctx, p.start, p.end),
      attributedByChannel(ctx, p.start, p.end),
      revenueSummary(ctx, p.start, p.end),
      weightCheck(ctx, p.start, p.end)
    ]);
    const internalTotal = sumMinor(PROVIDERS.map((pv) => internal[pv]?.revenue_minor ?? "0"));
    const platformTotal = sumMinor(plat.map((x) => x.platform_conversion_value_minor));
    const unallocated = (BigInt(rev.net_minor) - BigInt(internalTotal)).toString();
    const channels = PROVIDERS.map((pv) => {
      const pt = plat.find((x) => x.provider === pv)!;
      const c = claims.find((x) => x.provider === pv);
      const inn = internal[pv] ?? { revenue_minor: "0", customers: 0 };
      const diff = (BigInt(pt.platform_conversion_value_minor) - BigInt(inn.revenue_minor)).toString();
      return {
        provider: pv,
        label: PLATFORM_LABEL[pv],
        platform_claimed_minor: pt.platform_conversion_value_minor,
        platform_claimed_orders: num(c?.claims),
        platform_claims_matched_orders: num(c?.matched),
        overlap_orders: num(c?.overlap),
        attribution_windows: (c?.windows ?? []).filter(Boolean),
        internal_minor: inn.revenue_minor,
        internal_customers: inn.customers,
        diff_minor: diff,
        diff_ratio: ratioMinor(pt.platform_conversion_value_minor, inn.revenue_minor),
        spend_minor: pt.spend_minor
      };
    });
    let rows: Record<string, unknown>[] = [];
    if (basis === "platform") {
      rows = channels.map((c) => ({ key: c.provider, label: c.label, provider: c.provider, value_minor: c.platform_claimed_minor, orders: c.platform_claimed_orders, overlap_orders: c.overlap_orders, note: c.attribution_windows.length ? `Cửa sổ ${c.attribution_windows.join(", ")}` : null, roas: ratioMinor(c.platform_claimed_minor, c.spend_minor) }));
    } else if (basis === "business") {
      const prod = await ctx.q<any>(
        `SELECT o.product_id, coalesce(pr.name, o.product_id) AS product_name, b.name AS brand_name, count(*)::text AS orders, coalesce(sum(o.gross_minor),0)::text AS gross,
                coalesce(sum(o.discount_minor),0)::text AS discount, coalesce(sum(o.refunded_minor),0)::text AS refunded, coalesce(sum(o.net_minor),0)::text AS net,
                count(*) FILTER (WHERE o.is_new_customer AND o.state = 'paid')::text AS customers
         FROM orders o LEFT JOIN products pr ON pr.id = o.product_id AND pr.tenant_id = o.tenant_id LEFT JOIN brands b ON b.id = o.brand_id AND b.tenant_id = o.tenant_id
         WHERE (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR o.brand_id = ANY($4))
         GROUP BY o.product_id, pr.name, b.name ORDER BY sum(o.net_minor) DESC`,
        [p.start, p.end, ctx.tenant.timezone, brands]
      );
      rows = prod.map((r) => ({ key: r.product_id ?? "none", label: r.product_name ?? "Chưa gắn sản phẩm", brand: r.brand_name, value_minor: minor(r.net), orders: num(r.orders), gross_minor: minor(r.gross), discount_minor: minor(r.discount), refunded_minor: minor(r.refunded), new_customers: num(r.customers) }));
    } else {
      rows = [
        ...channels.map((c) => ({ key: c.provider, label: c.label, provider: c.provider, value_minor: c.internal_minor, new_customers: c.internal_customers, share: ratioMinor(c.internal_minor, rev.net_minor), roas: ratioMinor(c.internal_minor, c.spend_minor) })),
        { key: "unallocated", label: "Chưa phân bổ", provider: null, value_minor: unallocated, orders: weights.unattributed_orders, share: ratioMinor(unallocated, rev.net_minor), note: "Không tự gán kênh thắng; xử lý ở hàng đợi chưa khớp" }
      ];
    }
    const basisNote: Record<ReportingBasis, string> = {
      platform: "Giá trị mỗi nền tảng tự ghi nhận theo cửa sổ attribution riêng. Một đơn có thể được nhiều nền tảng cùng nhận nên tổng có trùng, không phải doanh thu.",
      business: "Doanh thu doanh nghiệp từ CRM/đơn hàng: mỗi đơn ghi một lần, đã trừ chiết khấu và hoàn huỷ.",
      internal: `Phân bổ nội bộ mô hình ${MODEL}: doanh thu thuần chia theo trọng số điểm chạm, tổng trọng số mỗi đơn không vượt 1; phần thiếu điểm chạm giữ ở Chưa phân bổ.`
    };
    return sendOk(reply, {
      period: p,
      basis,
      basis_label: REPORTING_BASIS_LABEL[basis],
      basis_note: basisNote[basis],
      currency: ctx.tenant.currency,
      rows,
      channels,
      totals: {
        platform_claimed_minor: platformTotal,
        platform_claimed_note: "Tổng nền tảng tự nhận (có trùng giữa kênh, không phải doanh thu)",
        internal_minor: internalTotal,
        unallocated_minor: unallocated,
        business_net_minor: rev.net_minor,
        over_claim_minor: BigInt(platformTotal) > BigInt(rev.net_minor) ? (BigInt(platformTotal) - BigInt(rev.net_minor)).toString() : "0",
        orders: rev.orders,
        overlap_orders: channels.reduce((a, c) => a + c.overlap_orders, 0),
        primary_minor: basis === "platform" ? platformTotal : rev.net_minor
      },
      weight_check: weights,
      sources: { platform: "Báo cáo chuyển đổi nền tảng (cấp chiến dịch) và mã đơn nền tảng gửi về", business: "CRM · đơn hàng", internal: `Phân bổ nội bộ ${MODEL}` }
    }, await ctx.meta({ warnings: [...((await ctx.meta()).warnings ?? []), ...(basis === "platform" ? ["Cơ sở nền tảng: giá trị nền tảng tự nhận có thể trùng giữa các kênh, không phải doanh thu thật"] : [])] }));
  });

  app.get("/api/v1/revenue/orders", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const q = z.object({
      period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
      view: z.enum(["all", "late_refund", "refunded", "multi_claimed", "unattributed"]).optional(),
      channel: z.enum(["meta", "tiktok", "google"]).optional(),
      sort: z.string().max(40).optional(),
      cursor: z.string().max(200).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {});
    const p = resolvePeriod(ctx, q.period);
    const brands = await ctx.scopedBrandIds();
    const view = q.view ?? "all";
    const rows = await ctx.q<any>(
      `SELECT o.id, o.source, o.external_id, o.customer_id, o.product_id, pr.name AS product_name, o.brand_id, b.name AS brand_name, o.gross_minor, o.discount_minor, o.refunded_minor,
              o.net_minor, o.currency, o.state, o.ordered_at, o.refunded_at, o.is_new_customer, c.crm_id AS customer_ref, c.identity_ref
       FROM orders o LEFT JOIN products pr ON pr.id = o.product_id AND pr.tenant_id = o.tenant_id LEFT JOIN brands b ON b.id = o.brand_id AND b.tenant_id = o.tenant_id
       LEFT JOIN customers c ON c.id = o.customer_id AND c.tenant_id = o.tenant_id
       WHERE (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR o.brand_id = ANY($4))
         AND ($5 <> 'late_refund' OR (o.refunded_minor > 0 AND o.refunded_at IS NOT NULL AND o.refunded_at - o.ordered_at > ($7 || ' days')::interval))
         AND ($5 <> 'refunded' OR o.refunded_minor > 0)
         AND ($5 <> 'unattributed' OR NOT EXISTS (SELECT 1 FROM attribution_assignments a WHERE a.order_id = o.id AND a.model_version = '${MODEL}'))
         AND ($5 <> 'multi_claimed' OR (SELECT count(DISTINCT pc.provider) FROM platform_conversion_claims pc WHERE pc.order_external_id = o.external_id) > 1)
         AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM attribution_assignments a WHERE a.order_id = o.id AND a.model_version = '${MODEL}' AND a.channel = $6))`,
      [p.start, p.end, ctx.tenant.timezone, brands, view, q.channel ?? null, String(LATE_REFUND_DAYS)]
    );
    const SORTS = ["ordered_at", "net_minor", "gross_minor"] as const;
    const s = pickSort(q.sort, SORTS, "ordered_at");
    const keyed = rows.map((r) => ({ id: r.id as string, ordered_at: new Date(r.ordered_at).getTime(), net_minor: Number(minor(r.net_minor)), gross_minor: Number(minor(r.gross_minor)) }));
    const order = sortRows(keyed, s.key, q.sort ? s.dir : "desc").map((k) => k.id);
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    const { items, page } = pageOf(order.map((id) => byId.get(id)!), q.cursor, q.limit ?? 25);
    const ids = items.map((r) => r.id);
    const exts = items.map((r) => r.external_id);
    const [assign, claims] = await Promise.all([
      ids.length ? ctx.q<any>("SELECT a.order_id, a.channel, a.campaign_entity_id, a.weight, a.amount_minor, a.confidence, e.name AS campaign_name FROM attribution_assignments a LEFT JOIN ad_entities e ON e.id = a.campaign_entity_id AND e.tenant_id = a.tenant_id WHERE a.order_id = ANY($1) AND a.model_version = $2", [ids, MODEL]) : Promise.resolve([]),
      exts.length ? ctx.q<any>("SELECT order_external_id, provider, value_minor, attribution_window FROM platform_conversion_claims WHERE order_external_id = ANY($1) ORDER BY provider", [exts]) : Promise.resolve([])
    ]);
    // PII chỉ khi có pii.export; mọi lần trả PII được ghi audit
    const canPii = ctx.has("pii.export");
    let pii = new Map<string, { name: string | null; email: string | null; phone: string | null }>();
    if (canPii) {
      const refs = items.map((r) => r.identity_ref).filter(Boolean);
      if (refs.length) {
        const pr = await ctx.q<any>("SELECT id, name, email, phone FROM customer_pii WHERE id = ANY($1)", [refs]);
        pii = new Map(pr.map((x) => [x.id, { name: x.name, email: x.email, phone: x.phone }]));
        await ctx.tx((tq) => audit(tq, ctx, { action: "pii.viewed", object_type: "order_list", object_id: `orders:${p.key}`, summary: `Xem thông tin liên hệ của ${refs.length} khách trong danh sách đơn hàng ${p.label}` }));
      }
    }
    const out = items.map((r) => {
      const as = assign.filter((a) => a.order_id === r.id);
      const cl = claims.filter((c) => c.order_external_id === r.external_id);
      const providers = [...new Set(cl.map((c) => c.provider as string))];
      const weightSum = as.reduce((a, x) => a + Number(x.weight), 0);
      const refunded = BigInt(minor(r.refunded_minor)) > 0n;
      const lagDays = r.refunded_at ? Math.floor((new Date(r.refunded_at).getTime() - new Date(r.ordered_at).getTime()) / 86_400_000) : null;
      const late = refunded && lagDays !== null && lagDays > LATE_REFUND_DAYS;
      const status = !as.length ? "unattributed" : refunded ? "refunded" : providers.length > 1 ? "multi_claimed" : "matched";
      const STATUS_LABEL: Record<string, string> = { unattributed: "Chưa gán nguồn", refunded: late ? "Hoàn tiền muộn" : "Đã hoàn tiền", multi_claimed: "Nhiều nền tảng cùng nhận", matched: "Đã đối soát" };
      return {
        id: r.id,
        external_id: r.external_id,
        source: r.source,
        ordered_at: iso(r.ordered_at),
        product_name: r.product_name,
        brand_name: r.brand_name,
        gross_minor: minor(r.gross_minor),
        discount_minor: minor(r.discount_minor),
        refunded_minor: minor(r.refunded_minor),
        net_minor: minor(r.net_minor),
        currency: r.currency,
        state: r.state,
        refunded_at: iso(r.refunded_at),
        refund_lag_days: lagDays,
        late_refund: late,
        is_new_customer: r.is_new_customer,
        customer_ref: r.customer_ref ?? null,
        customer: canPii && r.identity_ref ? pii.get(r.identity_ref) ?? null : null,
        attribution: as.map((a) => ({ channel: a.channel, channel_label: PLATFORM_LABEL[a.channel as Platform] ?? a.channel, campaign_id: a.campaign_entity_id, campaign_name: a.campaign_name, weight: Number(a.weight), amount_minor: minor(a.amount_minor), confidence: a.confidence === null ? null : Number(a.confidence) })),
        attribution_weight_sum: weightSum,
        platform_claims: cl.map((c) => ({ provider: c.provider, value_minor: minor(c.value_minor), attribution_window: c.attribution_window })),
        claimed_by: providers,
        reconciliation_status: status,
        reconciliation_label: STATUS_LABEL[status]
      };
    });
    const sumNet = rows.reduce((a, r) => a + BigInt(minor(r.net_minor)), 0n);
    const sumGross = rows.reduce((a, r) => a + BigInt(minor(r.gross_minor)), 0n);
    const sumRef = rows.reduce((a, r) => a + BigInt(minor(r.refunded_minor)), 0n);
    return sendOk(reply, {
      period: p,
      view,
      items: out,
      summary: { orders: rows.length, gross_minor: sumGross.toString(), refunded_minor: sumRef.toString(), net_minor: sumNet.toString(), currency: ctx.tenant.currency, note: "Tổng trên toàn bộ đơn thuộc bộ lọc (mỗi đơn một lần), không chỉ trang hiện tại" },
      pii_visible: canPii,
      pii_hidden_reason: canPii ? null : "Thông tin liên hệ khách hàng bị ẩn: cần quyền xuất dữ liệu cá nhân (pii.export)"
    }, await ctx.meta(), { page });
  });

  app.get("/api/v1/revenue/unmatched", async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx.has("revenue.read") && !ctx.has("data.manage")) ctx.require("revenue.read");
    const q = z.object({ state: z.enum(["open", "matched", "dismissed", "all"]).optional() }).parse(req.query ?? {});
    await syncUnattributedOrders(ctx);
    const brands = await ctx.scopedBrandIds();
    const state = q.state ?? "open";
    const rows = await ctx.q<any>(
      `SELECT u.*, o.brand_id AS order_brand FROM unmatched_records u LEFT JOIN orders o ON u.record_type = 'order' AND o.external_id = u.external_ref
       WHERE ($1::text IS NULL OR u.state = $1) ORDER BY u.occurred_at DESC, u.id`,
      [state === "all" ? null : state]
    );
    const visible = rows.filter((r) => r.record_type !== "order" || !brands || !r.order_brand || brands.includes(r.order_brand));
    const counts = await ctx.q<{ state: string; n: string; amount: string }>("SELECT state, count(*)::text AS n, coalesce(sum(amount_minor),0)::text AS amount FROM unmatched_records GROUP BY state");
    const canResolve = ctx.has("data.manage");
    // Gợi ý đơn khớp cho bản ghi thanh toán: cùng số tiền, cùng tiền tệ, trong 7 ngày, chưa được bản ghi khác khớp
    const matchedOrders = new Set((await ctx.q<{ o: string }>("SELECT resolution->>'order_id' AS o FROM unmatched_records WHERE state = 'matched' AND resolution ? 'order_id'")).map((r) => r.o));
    const out = [];
    for (const r of visible) {
      let candidates: { id: string; external_id: string; ordered_at: string | null; net_minor: string }[] = [];
      if (r.state === "open" && r.record_type === "payment" && BigInt(minor(r.amount_minor)) > 0n) {
        const c = await ctx.q<any>(
          "SELECT id, external_id, ordered_at, net_minor FROM orders WHERE state = 'paid' AND currency = $1 AND (net_minor = $2 OR gross_minor = $2) AND ordered_at BETWEEN ($3::timestamptz - interval '7 days') AND ($3::timestamptz + interval '1 day') ORDER BY abs(extract(epoch FROM (ordered_at - $3::timestamptz))), id LIMIT 8",
          [r.currency, minor(r.amount_minor), iso(r.occurred_at)]
        );
        candidates = c.filter((x) => !matchedOrders.has(x.id)).slice(0, 5).map((x) => ({ id: x.id, external_id: x.external_id, ordered_at: iso(x.ordered_at), net_minor: minor(x.net_minor) }));
      }
      const canMatch = r.record_type !== "order";
      out.push({
        id: r.id,
        record_type: r.record_type,
        record_type_label: RECORD_TYPE_LABEL[r.record_type] ?? r.record_type,
        source: r.source,
        external_ref: r.external_ref,
        amount_minor: minor(r.amount_minor),
        currency: r.currency,
        reason: r.reason,
        state: r.state,
        state_label: STATE_LABEL[r.state] ?? r.state,
        occurred_at: iso(r.occurred_at),
        resolution: r.resolution,
        candidates,
        actions: {
          match: !canResolve ? "Cần quyền quản lý dữ liệu (data.manage)" : r.state !== "open" ? "Bản ghi đã được xử lý" : !canMatch ? "Đơn thiếu phân bổ cần bổ sung điểm chạm từ nguồn dữ liệu; không gán kênh thủ công" : null,
          dismiss: !canResolve ? "Cần quyền quản lý dữ liệu (data.manage)" : r.state !== "open" ? "Bản ghi đã được xử lý" : null
        }
      });
    }
    const open = counts.find((c) => c.state === "open");
    return sendOk(reply, {
      items: out,
      counts: Object.fromEntries(counts.map((c) => [c.state, num(c.n)])),
      open_amount_minor: open ? minor(open.amount) : "0",
      can_resolve: canResolve,
      note: "Bản ghi chưa khớp không được cộng vào doanh thu thuần và không tự gán cho kênh nào"
    }, await ctx.meta());
  });

  app.post("/api/v1/revenue/unmatched/:id/resolve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /revenue/unmatched/:id/resolve", async () => {
      const b = z.object({ action: z.enum(["match", "dismiss"]), order_id: z.string().min(1).max(80).optional(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const r = (await ctx.q<any>("SELECT * FROM unmatched_records WHERE id = $1", [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      if (r.state !== "open") throw new DomainError("CONFLICT", "Bản ghi đã được xử lý trước đó");
      let order: any = null;
      if (b.action === "match") {
        if (r.record_type === "order") throw new DomainError("VALIDATION_FAILED", "Đơn thiếu phân bổ cần bổ sung điểm chạm từ nguồn dữ liệu; không gán kênh thủ công tại đây", { fieldErrors: { action: "Chỉ có thể bỏ qua (giữ ở phần chưa phân bổ)" } });
        if (!b.order_id) throw new DomainError("VALIDATION_FAILED", "Chọn đơn hàng để khớp", { fieldErrors: { order_id: "Bắt buộc khi khớp" } });
        const found = await ctx.q<any>("SELECT id, external_id, net_minor, gross_minor, currency, state FROM orders WHERE id = $1 OR external_id = $1 ORDER BY (id = $1) DESC, id LIMIT 2", [b.order_id]);
        if (!found.length) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy đơn hàng trong doanh nghiệp", { fieldErrors: { order_id: "Mã đơn không tồn tại" } });
        if (found.length > 1 && found[0].id !== b.order_id) throw new DomainError("VALIDATION_FAILED", "Mã đơn trùng giữa nhiều nguồn, hãy chọn từ danh sách gợi ý", { fieldErrors: { order_id: "Mã đơn không duy nhất" } });
        order = found[0];
        if (order.currency !== r.currency) throw new DomainError("VALIDATION_FAILED", "Đơn hàng khác đơn vị tiền tệ với bản ghi", { fieldErrors: { order_id: "Khác tiền tệ" } });
        const amt = BigInt(minor(r.amount_minor));
        if (amt > 0n && amt !== BigInt(minor(order.net_minor)) && amt !== BigInt(minor(order.gross_minor))) throw new DomainError("VALIDATION_FAILED", "Số tiền bản ghi không khớp giá trị đơn hàng", { fieldErrors: { order_id: "Số tiền không khớp" } });
        const dup = await ctx.q("SELECT id FROM unmatched_records WHERE state = 'matched' AND record_type = $1 AND resolution->>'order_id' = $2", [r.record_type, order.id]);
        if (dup.length) throw new DomainError("CONFLICT", "Đơn hàng này đã được khớp với một bản ghi khác");
      }
      const resolution = { action: b.action, order_id: order?.id ?? null, order_external_id: order?.external_id ?? null, reason: b.reason, by: ctx.user.id, by_name: ctx.user.name, at: ctx.nowIso(), revenue_changed: false };
      const newState = b.action === "match" ? "matched" : "dismissed";
      await ctx.tx(async (tq) => {
        const u = await tq.query("UPDATE unmatched_records SET state = $2, resolution = $3 WHERE id = $1 AND state = 'open' RETURNING id", [id, newState, JSON.stringify(resolution)]);
        if (!u.rows.length) throw new DomainError("CONFLICT", "Bản ghi vừa được người khác xử lý");
        await audit(tq, ctx, { action: `revenue.unmatched_${newState}`, object_type: "unmatched_record", object_id: id, summary: b.action === "match" ? `Khớp ${RECORD_TYPE_LABEL[r.record_type] ?? r.record_type} ${r.external_ref} với đơn ${order.external_id}: ${b.reason}` : `Bỏ qua ${RECORD_TYPE_LABEL[r.record_type] ?? r.record_type} ${r.external_ref}: ${b.reason}` });
        await outbox(tq, ctx, "revenue.unmatched_resolved", id, { id, action: b.action, order_id: order?.id ?? null });
      });
      return {
        status: 200,
        body: { data: { id, state: newState, state_label: STATE_LABEL[newState], resolution, note: "Khớp hoặc bỏ qua không tạo thêm doanh thu; đơn gốc vẫn ghi một lần" }, meta: await ctx.meta() }
      };
    }, { required: true });
  });
}

