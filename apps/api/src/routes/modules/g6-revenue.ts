/**
 * S35 Chuyển đổi và doanh thu SEO. Cohort CRM có mẫu số rõ (T026, T027), net revenue theo chính sách
 * (trừ huỷ/hoàn/chiết khấu), doanh thu phân bổ theo mô hình có version: credit ≤ 1/đơn, đơn xung đột bị loại và
 * liệt kê (T024), tách currency (T025), hoàn tiền tạo revision mà không sửa lịch sử (T023). "Doanh thu phân bổ / chi phí"
 * đặt đúng tên, không gọi ROI; contribution chỉ khi có COGS. PII che khi thiếu pii.read; chi phí chỉ khi cost.read.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { divideMoney, netRevenue, ratio, revenueToCost, validateCredits, newId, type OrderSnapshot } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk, sortRows, pickSort } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { ATTRIBUTION_MODEL, DEFINITION_VERSION, crmCohort, ga4Organic, periodFor, seoCost, type Period } from "../../lib/metrics";
import { siteFromQuery } from "../../lib/scope";
import { maskId, qint, qstr, recordInlineJob, userNames } from "./g6-common";

export const MODEL_LABELS: Record<string, string> = {
  demo_last_non_direct_v1: "Last non-direct (minh hoạ)",
  demo_linear_v1: "Tuyến tính, tách organic assisted (minh hoạ)"
};

interface OrderRow { external_id: string; lead_external_id: string | null; customer_external_id: string; order_date: string; currency: string; gross_minor: string; discount_minor: string; refunded_minor: string; status: OrderSnapshot["status"]; is_new_customer: boolean; revision: number; updated_at: Date }
interface CreditRow { order_external_id: string; model_version: string; touch_id: string; channel: string; landing_page: string | null; credit: number }

export interface OrderView {
  order_id: string;
  order_date: string;
  currency: string;
  gross_minor: string;
  discount_minor: string;
  refunded_minor: string;
  net_minor: string;
  status: string;
  revision: number;
  is_new_customer: boolean;
  customer: string | null;
  lead: string | null;
  channels: { channel: string; credit: number; landing_page: string | null }[];
  credit_total: number;
  organic_credit: number;
  attributed_minor: string;
  conflict: boolean;
  unmatched: boolean;
}

function landingGroup(u: string | null): string {
  if (!u) return "Không rõ landing page";
  const path = u.replace(/^https?:\/\/[^/]+/, "");
  if (path.startsWith("/khoa-hoc/")) return "Trang khoá học";
  if (path.startsWith("/blog/")) return "Bài blog";
  if (path.startsWith("/en/")) return "Trang tiếng Anh";
  return "Trang chủ và trang khác";
}

export async function availableModels(ctx: Ctx, projectId: string) {
  const rows = await ctx.q<{ model_version: string; n: number }>("SELECT model_version, count(*)::int AS n FROM attribution_credits WHERE project_id = $1 GROUP BY model_version ORDER BY model_version", [projectId]);
  return rows.map((r) => ({ model_version: r.model_version, label: MODEL_LABELS[r.model_version] ?? r.model_version, credits: r.n, default: r.model_version === ATTRIBUTION_MODEL }));
}

/** Tính phân bổ theo từng đơn hiện hành trong kỳ (không sửa raw order). */
export async function computeAttribution(ctx: Ctx, projectId: string, p: { start: string; end: string }, model: string) {
  const canPii = ctx.has("pii.read");
  const orders = await ctx.q<OrderRow>("SELECT external_id, lead_external_id, customer_external_id, order_date::text AS order_date, currency, gross_minor::text AS gross_minor, discount_minor::text AS discount_minor, refunded_minor::text AS refunded_minor, status, is_new_customer, revision, updated_at FROM crm_orders WHERE project_id = $1 AND is_current AND order_date BETWEEN $2 AND $3 ORDER BY order_date, external_id", [projectId, p.start, p.end]);
  const credits = await ctx.q<CreditRow>("SELECT order_external_id, model_version, touch_id, channel, landing_page, credit::float8 AS credit FROM attribution_credits WHERE project_id = $1 AND model_version = $2 ORDER BY order_external_id, channel", [projectId, model]);
  const v = validateCredits(credits.map((c) => ({ order_id: c.order_external_id, model_version: c.model_version, touch_id: c.touch_id, channel: c.channel, credit: Number(c.credit) })));
  const conflicts = new Set(v.conflicts.map((c) => c.order_id));
  const byOrder = new Map<string, CreditRow[]>();
  for (const c of credits) (byOrder.get(c.order_external_id) ?? byOrder.set(c.order_external_id, []).get(c.order_external_id)!).push(c);
  const orderIds = new Set(orders.map((o) => o.external_id));
  const views: OrderView[] = orders.map((o) => {
    const snap: OrderSnapshot = { order_id: o.external_id, currency: o.currency, gross_minor: BigInt(o.gross_minor), discount_minor: BigInt(o.discount_minor), refunded_minor: BigInt(o.refunded_minor), status: o.status };
    const net = netRevenue(snap);
    const cs = byOrder.get(o.external_id) ?? [];
    const conflict = conflicts.has(o.external_id);
    let attributed = 0n;
    let organic = 0;
    if (!conflict) {
      for (const c of cs) {
        if (c.channel !== "organic_search") continue;
        organic += Number(c.credit);
        attributed += (net * BigInt(Math.round(Number(c.credit) * 10_000))) / 10_000n;
      }
    }
    return {
      order_id: o.external_id,
      order_date: o.order_date,
      currency: o.currency,
      gross_minor: o.gross_minor,
      discount_minor: o.discount_minor,
      refunded_minor: o.refunded_minor,
      net_minor: net.toString(),
      status: o.status,
      revision: o.revision,
      is_new_customer: o.is_new_customer,
      customer: maskId(o.customer_external_id, canPii),
      lead: maskId(o.lead_external_id, canPii),
      channels: cs.map((c) => ({ channel: c.channel, credit: Number(c.credit), landing_page: c.landing_page })),
      credit_total: Math.round(cs.reduce((a, c) => a + Number(c.credit), 0) * 10_000) / 10_000,
      organic_credit: Math.round(organic * 10_000) / 10_000,
      attributed_minor: attributed.toString(),
      conflict,
      unmatched: cs.length === 0
    };
  });
  const byCurrency: Record<string, bigint> = {};
  for (const o of views) byCurrency[o.currency] = (byCurrency[o.currency] ?? 0n) + BigInt(o.attributed_minor);
  const orphanCredits = [...byOrder.keys()].filter((id) => !orderIds.has(id));
  return {
    model_version: model,
    orders: views,
    attributed_by_currency: Object.fromEntries(Object.entries(byCurrency).map(([k, x]) => [k, x.toString()])),
    conflicts: v.conflicts.map((c) => ({ ...c, total: Math.round(c.total * 10_000) / 10_000, channels: (byOrder.get(c.order_id) ?? []).map((x) => ({ channel: x.channel, credit: Number(x.credit) })) })),
    orphan_credit_orders: orphanCredits
  };
}

function monthRange(m: string): Period {
  const [y, mo] = m.split("-").map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { start: `${m}-01`, end: `${m}-${String(last).padStart(2, "0")}`, prevStart: `${m}-01`, prevEnd: `${m}-01`, days: last };
}

function moneyByCurrency(rows: { currency: string; v: bigint }[]) {
  const out: Record<string, bigint> = {};
  for (const r of rows) out[r.currency] = (out[r.currency] ?? 0n) + r.v;
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.toString()]));
}

async function pickModel(ctx: Ctx, projectId: string, requested: string | null) {
  const models = await availableModels(ctx, projectId);
  if (!requested) return { model: models.some((m) => m.model_version === ATTRIBUTION_MODEL) ? ATTRIBUTION_MODEL : models[0]?.model_version ?? ATTRIBUTION_MODEL, models };
  if (!models.some((m) => m.model_version === requested)) throw new DomainError("VALIDATION_FAILED", "Mô hình attribution chưa có credit trong dự án này", { fieldErrors: { model: "Mô hình không tồn tại" } });
  return { model: requested, models };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/revenue", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const period = periodFor(undefined);
    const month = period.start.slice(0, 7);
    const { model, models } = await pickModel(ctx, p.id, qstr(req.query, "model"));
    const canCost = ctx.has("cost.read");
    const [ga4, crm, att, cost] = await Promise.all([ga4Organic(ctx, site, period), crmCohort(ctx, p.id, month), computeAttribution(ctx, p.id, period, model), seoCost(ctx, p.id, month)]);

    // Cohort: khách mới tách khỏi đơn (T027: không gọi customer rate khi đếm đơn)
    const cust = (await ctx.q<{ orders: number; customers: number; new_customers: number }>(
      "SELECT count(*)::int AS orders, count(DISTINCT o.customer_external_id)::int AS customers, count(DISTINCT o.customer_external_id) FILTER (WHERE o.is_new_customer)::int AS new_customers FROM crm_orders o JOIN crm_leads l ON l.external_id = o.lead_external_id AND l.project_id = o.project_id WHERE o.project_id = $1 AND o.is_current AND o.status = 'confirmed' AND l.cohort_month = $2 AND l.source_channel = 'organic_search'",
      [p.id, month]
    ))[0];

    // Net revenue theo chính sách: gộp theo currency, không cộng khác tiền tệ (T025)
    const policyRows = att.orders;
    const sumBy = (k: "gross_minor" | "discount_minor" | "refunded_minor" | "net_minor", filter: (o: OrderView) => boolean = () => true) => moneyByCurrency(policyRows.filter(filter).map((o) => ({ currency: o.currency, v: BigInt(o[k]) })));
    const netPolicy = {
      definition: "Doanh thu thuần = gộp − chiết khấu − hoàn tiền; đơn huỷ = 0. Thuế, doanh thu ghi nhận và tiền thu có định nghĩa riêng.",
      orders: policyRows.length,
      gross: sumBy("gross_minor"),
      discount: sumBy("discount_minor"),
      refunded: sumBy("refunded_minor"),
      cancelled_gross: sumBy("gross_minor", (o) => o.status === "cancelled"),
      net: sumBy("net_minor")
    };

    // Identity linkage một phần
    const idl = (await ctx.q<{ valid: number; with_landing: number; linked: number }>(
      `SELECT count(*) FILTER (WHERE l.status IN ('valid','qualified'))::int AS valid,
              count(*) FILTER (WHERE l.status IN ('valid','qualified') AND l.landing_page IS NOT NULL)::int AS with_landing,
              count(*) FILTER (WHERE l.status IN ('valid','qualified') AND EXISTS (SELECT 1 FROM identity_links i WHERE i.project_id = l.project_id AND i.lead_external_id = l.external_id))::int AS linked
       FROM crm_leads l WHERE l.project_id = $1 AND l.cohort_month = $2 AND l.source_channel = 'organic_search'`,
      [p.id, month]
    ))[0];
    const methods = await ctx.q<{ match_method: string; confidence: string; n: number }>("SELECT match_method, confidence, count(*)::int AS n FROM identity_links WHERE project_id = $1 GROUP BY match_method, confidence ORDER BY n DESC", [p.id]);

    // Doanh thu phân bổ theo nhóm landing page (credit organic sạch)
    const groups = new Map<string, Map<string, bigint>>();
    for (const o of att.orders) {
      if (o.conflict) continue;
      for (const c of o.channels) {
        if (c.channel !== "organic_search") continue;
        const g = landingGroup(c.landing_page);
        const v = (BigInt(o.net_minor) * BigInt(Math.round(c.credit * 10_000))) / 10_000n;
        const m = groups.get(g) ?? groups.set(g, new Map()).get(g)!;
        m.set(o.currency, (m.get(o.currency) ?? 0n) + v);
      }
    }
    const totalVnd = BigInt(att.attributed_by_currency.VND ?? "0");
    const landing = [...groups.entries()].map(([group, m]) => ({ group, by_currency: Object.fromEntries([...m.entries()].map(([k, v]) => [k, v.toString()])), share_vnd: totalVnd > 0n && m.get("VND") !== undefined ? Number((m.get("VND")! * 10_000n) / totalVnd) / 10_000 : null })).sort((a, b) => (b.share_vnd ?? 0) - (a.share_vnd ?? 0));
    const assisted = att.orders.filter((o) => !o.conflict && o.organic_credit > 0 && o.organic_credit < 1);
    const lastTouch = att.orders.filter((o) => !o.conflict && o.organic_credit >= 1);

    // Xu hướng theo ngày: phiên organic GA4 (nguồn riêng) cạnh đơn và doanh thu phân bổ (CRM)
    const sessions = await ctx.q<{ date: string; sessions: number }>("SELECT date::text AS date, sum(sessions)::int AS sessions FROM ga4_facts WHERE site_id = $1 AND channel_group = 'Organic Search' AND landing_page IS NULL AND date BETWEEN $2 AND $3 GROUP BY date ORDER BY date", [site.id, period.start, period.end]);
    const dayMap = new Map<string, { orders: number; attributed: bigint }>();
    for (const o of att.orders) {
      if (o.conflict || o.organic_credit <= 0 || o.status !== "confirmed") continue;
      const d = dayMap.get(o.order_date) ?? { orders: 0, attributed: 0n };
      d.orders++;
      if (o.currency === "VND") d.attributed += BigInt(o.attributed_minor);
      dayMap.set(o.order_date, d);
    }
    const trend = sessions.map((s) => ({ date: s.date, sessions: s.sessions, orders: dayMap.get(s.date)?.orders ?? 0, attributed_vnd: (dayMap.get(s.date)?.attributed ?? 0n).toString() }));

    // Cohort theo tháng có lead CRM organic (chỉ tháng có dữ liệu, không bịa tháng trước)
    const months = (await ctx.q<{ cohort_month: string }>("SELECT DISTINCT cohort_month FROM crm_leads WHERE project_id = $1 AND source_channel = 'organic_search' ORDER BY cohort_month DESC LIMIT 6", [p.id])).map((x) => x.cohort_month);
    const cohorts = [];
    for (const m of months) {
      const range = monthRange(m);
      const [c, a, k, s] = await Promise.all([
        crmCohort(ctx, p.id, m),
        m === month ? Promise.resolve(att) : computeAttribution(ctx, p.id, range, model),
        seoCost(ctx, p.id, m),
        ctx.q<{ s: number | null; d: number }>("SELECT sum(sessions)::int AS s, count(DISTINCT date)::int AS d FROM ga4_facts WHERE site_id = $1 AND channel_group = 'Organic Search' AND landing_page IS NULL AND date BETWEEN $2 AND $3", [site.id, range.start, range.end])
      ]);
      const rev = a.attributed_by_currency.VND ?? null;
      const cv = k.by_currency.VND ?? null;
      cohorts.push({
        cohort_month: m,
        sessions: s[0]?.s ?? null,
        session_days: s[0]?.d ?? 0,
        valid_leads: c.valid_leads,
        qualified_leads: c.qualified_leads,
        qualified_rate: c.qualified_rate,
        confirmed_orders: c.confirmed_orders,
        refunded_orders: c.refunded_orders,
        attributed_by_currency: a.attributed_by_currency,
        seo_cost_by_currency: canCost ? k.by_currency : null,
        revenue_to_cost: canCost && rev && cv ? revenueToCost({ minor: BigInt(rev), currency: "VND" }, { minor: BigInt(cv), currency: "VND" }) : null
      });
    }

    // Điều chỉnh hoàn tiền: revision mới, lịch sử giữ nguyên (T023)
    const adjustments = await ctx.q<{ external_id: string; revision: number; status: string; refunded_minor: string; currency: string; updated_at: Date; prev_status: string; prev_revision: number }>(
      "SELECT o.external_id, o.revision, o.status, o.refunded_minor::text AS refunded_minor, o.currency, o.updated_at, prev.status AS prev_status, prev.revision AS prev_revision FROM crm_orders o JOIN crm_orders prev ON prev.project_id = o.project_id AND prev.external_id = o.external_id AND prev.revision = o.revision - 1 WHERE o.project_id = $1 AND o.is_current AND o.revision > 1 ORDER BY o.updated_at DESC",
      [p.id]
    );

    const costRows = canCost ? await ctx.q<{ id: string; category: string; amount_minor: string; currency: string; allocation_basis: string; note: string | null }>("SELECT id, category, amount_minor::text AS amount_minor, currency, allocation_basis, note FROM seo_costs WHERE project_id = $1 AND period_month = $2 ORDER BY currency DESC, amount_minor DESC", [p.id, month]) : [];
    const vndCost = cost.by_currency.VND ? BigInt(cost.by_currency.VND) : null;
    const revVnd = att.attributed_by_currency.VND ? BigInt(att.attributed_by_currency.VND) : null;
    const runs = await ctx.q<{ id: string; model_version: string; status: string; result: Record<string, unknown> | null; created_by: string; created_at: Date; finished_at: Date | null; job_id: string | null }>("SELECT id, model_version, status, result, created_by, created_at, finished_at, job_id FROM attribution_runs WHERE project_id = $1 ORDER BY created_at DESC LIMIT 6", [p.id]);
    const names = await userNames(ctx, runs.map((r) => r.created_by));

    const warnings: string[] = [];
    if (att.conflicts.length) warnings.push(`${att.conflicts.length} đơn có tổng credit > 1 bị loại khỏi doanh thu phân bổ (xem đối soát)`);
    if (idl && idl.valid && idl.with_landing < idl.valid) warnings.push(`Identity nối một phần: ${idl.with_landing}/${idl.valid} lead có landing page; không suy tỷ lệ chuyển đổi từ phiên sang lead`);
    if (Object.keys(cost.by_currency).length > 1 && canCost) warnings.push("Chi phí có nhiều loại tiền: tách riêng, không cộng trực tiếp");

    return sendOk(reply, {
      period: { ...period, timezone: ctx.tenant.timezone, cohort_month: month },
      site: { id: site.id, domain: site.domain },
      model: { version: model, label: MODEL_LABELS[model] ?? model, options: models },
      sessions: ga4.available ? { value: ga4.sessions, change: ga4.change, source: "GA4 Data API", definition: `Phiên channel Organic Search (${ga4.definition_version})`, data_through: ga4.freshness.data_through, freshness: ga4.freshness.freshness } : { value: null, reason_null: "Chưa có dữ liệu GA4 cho website này", source: "GA4", data_through: null, freshness: ga4.freshness.freshness },
      cohort: {
        cohort_month: crm.cohort_month,
        source: "CRM nội bộ (source_channel = organic_search)",
        valid_leads: crm.valid_leads,
        excluded_leads: crm.excluded_leads,
        qualified_leads: crm.qualified_leads,
        qualified_rate: { ...crm.qualified_rate, label: "Lead đủ chuẩn / lead hợp lệ cùng cohort" },
        confirmed_orders: crm.confirmed_orders,
        refunded_orders: crm.refunded_orders,
        close_rate: { ...crm.close_rate, label: "Đơn xác nhận / lead đủ chuẩn cùng cohort (tính theo đơn)" },
        customers: cust?.customers ?? 0,
        new_customers: cust?.new_customers ?? 0,
        new_customer_rate: { ...ratio(cust?.new_customers ?? null, crm.qualified_leads, { zero: "Chưa có lead đủ chuẩn trong cohort" }), label: "Khách mới / lead đủ chuẩn cùng cohort (tính theo khách, khác tỷ lệ theo đơn)" }
      },
      net_policy: netPolicy,
      attribution: {
        model_version: model,
        attributed_by_currency: att.attributed_by_currency,
        definition: "Tổng doanh thu thuần × credit organic theo mô hình; credit mỗi đơn ≤ 1; không phải doanh thu gia tăng",
        conflicts: att.conflicts,
        organic_last_touch: { orders: lastTouch.length, by_currency: moneyByCurrency(lastTouch.map((o) => ({ currency: o.currency, v: BigInt(o.attributed_minor) }))) },
        organic_assisted: { orders: assisted.length, by_currency: moneyByCurrency(assisted.map((o) => ({ currency: o.currency, v: BigInt(o.attributed_minor) }))), note: "Organic có góp phần nhưng không phải điểm chạm duy nhất; tách riêng, không cộng thành doanh thu toàn site" },
        landing_groups: landing,
        unmatched_orders: att.orders.filter((o) => o.unmatched).length
      },
      identity: {
        valid_leads: idl?.valid ?? 0,
        with_landing_page: idl?.with_landing ?? 0,
        linked: idl?.linked ?? 0,
        unmatched: (idl?.valid ?? 0) - (idl?.linked ?? 0),
        linkage_rate: { ...ratio(idl?.with_landing ?? null, idl?.valid ?? null, { zero: "Chưa có lead hợp lệ" }), label: "Lead có landing page / lead hợp lệ organic cùng cohort" },
        methods,
        note: "GSC, GA4 và CRM chỉ nối một phần qua landing page của form; lead không nối được ghi unmatched, không suy diễn"
      },
      trend,
      cohorts,
      refund_adjustments: adjustments.map((a) => ({ order_id: a.external_id, revision: a.revision, previous_revision: a.prev_revision, previous_status: a.prev_status, status: a.status, refunded_minor: a.refunded_minor, currency: a.currency, updated_at: iso(a.updated_at) })),
      cost: canCost
        ? {
            by_currency: cost.by_currency,
            note: cost.note,
            rows: costRows,
            revenue_to_cost: revVnd !== null && vndCost !== null ? revenueToCost({ minor: revVnd, currency: "VND" }, { minor: vndCost, currency: "VND" }) : { value: null, numerator: null, denominator: null, reason_null: "Thiếu doanh thu hoặc chi phí VND", label: "Doanh thu phân bổ / chi phí SEO phân bổ (không phải ROI)" },
            cost_per_qualified_lead: vndCost !== null && crm.qualified_leads > 0 ? { minor: divideMoney({ minor: vndCost, currency: "VND" }, crm.qualified_leads)!.minor.toString(), currency: "VND", label: "Chi phí SEO phân bổ VND / lead đủ chuẩn (không phải CAC)", reason_null: null } : { minor: null, currency: "VND", label: "Chi phí SEO phân bổ VND / lead đủ chuẩn (không phải CAC)", reason_null: "Thiếu chi phí VND hoặc chưa có lead đủ chuẩn" },
            seo_cac: vndCost !== null && (cust?.new_customers ?? 0) > 0 ? { minor: divideMoney({ minor: vndCost, currency: "VND" }, cust!.new_customers)!.minor.toString(), currency: "VND", label: "SEO CAC = chi phí VND / khách mới phân bổ (không tính đơn mua lại)", reason_null: null } : { minor: null, currency: "VND", label: "SEO CAC", reason_null: "Chưa có khách mới trong cohort" },
            usd_excluded: cost.by_currency.USD ? { minor: cost.by_currency.USD, currency: "USD", note: "Chi phí USD không cộng vào VND; cần tỷ giá có nguồn và ngày để quy đổi" } : null
          }
        : null,
      contribution: { value: null, reason_null: "Chưa đủ dữ liệu: thiếu giá vốn/chi phí biến đổi (COGS) của đơn hàng nên không tính contribution sau chi phí SEO" },
      runs: runs.map((r) => ({ id: r.id, model_version: r.model_version, model_label: MODEL_LABELS[r.model_version] ?? r.model_version, status: r.status, result: r.result, created_by_name: names[r.created_by] ?? r.created_by, created_at: iso(r.created_at), finished_at: iso(r.finished_at), job_id: r.job_id })),
      can: { run_attribution: ctx.has("revenue.manage"), view_cost: canCost, view_pii: ctx.has("pii.read") },
      footnote: "Dữ liệu minh hoạ. Kết quả mang tính quan sát theo mô hình phân bổ, không phải lợi nhuận gia tăng; không đảm bảo hiệu quả."
    }, ctx.meta({
      site_id: site.id,
      data_through: ga4.freshness.data_through,
      freshness: ga4.freshness.freshness,
      completeness: idl && idl.with_landing < idl.valid ? "partial" : "complete",
      definition_version: DEFINITION_VERSION,
      warnings
    }));
  });

  app.get("/api/v1/revenue/orders", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const p = ctx.requireProject();
    const period = periodFor(undefined);
    const { model } = await pickModel(ctx, p.id, qstr(req.query, "model"));
    const filter = qstr(req.query, "filter") ?? "all";
    const status = qstr(req.query, "status");
    const q = (qstr(req.query, "q") ?? "").toLowerCase();
    const att = await computeAttribution(ctx, p.id, period, model);
    let rows = att.orders;
    if (filter === "organic") rows = rows.filter((o) => !o.conflict && o.organic_credit >= 1);
    else if (filter === "assisted") rows = rows.filter((o) => !o.conflict && o.organic_credit > 0 && o.organic_credit < 1);
    else if (filter === "conflict") rows = rows.filter((o) => o.conflict);
    else if (filter === "unmatched") rows = rows.filter((o) => o.unmatched);
    else if (filter === "adjusted") rows = rows.filter((o) => o.revision > 1 || o.status !== "confirmed");
    if (status) rows = rows.filter((o) => o.status === status);
    if (q) rows = rows.filter((o) => o.order_id.toLowerCase().includes(q));
    const sort = pickSort(qstr(req.query, "sort") ?? undefined, ["order_date", "net_minor", "attributed_minor", "order_id"] as const, "order_date", "desc");
    const sorted = sortRows(rows.map((r) => ({ ...r, id: r.order_id, net_num: Number(r.net_minor), attr_num: Number(r.attributed_minor) })), sort.key === "net_minor" ? "net_num" : sort.key === "attributed_minor" ? "attr_num" : sort.key, sort.dir);
    const pg = pageOf(sorted.map(({ net_num: _n, attr_num: _a, id: _i, ...r }) => r), qstr(req.query, "cursor", 400) ?? undefined, qint(req.query, "limit", 25), `${p.id}:orders:${JSON.stringify({ model, filter, status, q, sort })}`);
    return sendOk(reply, { items: pg.items, model_version: model }, ctx.meta({ definition_version: DEFINITION_VERSION, warnings: ctx.has("pii.read") ? [] : ["Mã khách hàng và lead đã được che (cần quyền pii.read)"] }), { page: pg.page });
  });

  app.get("/api/v1/revenue/orders/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const p = ctx.requireProject();
    const ext = (req.params as { id: string }).id;
    const canPii = ctx.has("pii.read");
    const revs = await ctx.q<OrderRow & { id: string; is_current: boolean }>("SELECT id, external_id, lead_external_id, customer_external_id, order_date::text AS order_date, currency, gross_minor::text AS gross_minor, discount_minor::text AS discount_minor, refunded_minor::text AS refunded_minor, status, is_new_customer, revision, is_current, updated_at FROM crm_orders WHERE project_id = $1 AND external_id = $2 ORDER BY revision", [p.id, ext]);
    if (!revs.length) throw new DomainError("NOT_FOUND");
    const credits = await ctx.q<CreditRow & { created_at: Date }>("SELECT order_external_id, model_version, touch_id, channel, landing_page, credit::float8 AS credit, created_at FROM attribution_credits WHERE project_id = $1 AND order_external_id = $2 ORDER BY model_version, channel", [p.id, ext]);
    const cur = revs.find((r) => r.is_current) ?? revs[revs.length - 1];
    const lead = cur.lead_external_id ? (await ctx.q<{ external_id: string; status: string; cohort_month: string; source_channel: string; landing_page: string | null; email_hash: string | null; created_date: string }>("SELECT external_id, status, cohort_month, source_channel, landing_page, email_hash, created_date::text AS created_date FROM crm_leads WHERE project_id = $1 AND external_id = $2 ORDER BY revision DESC LIMIT 1", [p.id, cur.lead_external_id]))[0] : null;
    const link = cur.lead_external_id ? (await ctx.q<{ match_method: string; confidence: string; landing_page: string | null }>("SELECT match_method, confidence, landing_page FROM identity_links WHERE project_id = $1 AND lead_external_id = $2 LIMIT 1", [p.id, cur.lead_external_id]))[0] ?? null : null;
    const models = [...new Set(credits.map((c) => c.model_version))].map((m) => {
      const cs = credits.filter((c) => c.model_version === m);
      const total = Math.round(cs.reduce((a, c) => a + Number(c.credit), 0) * 10_000) / 10_000;
      return { model_version: m, label: MODEL_LABELS[m] ?? m, total, conflict: total > 1 + 1e-9, credits: cs.map((c) => ({ channel: c.channel, credit: Number(c.credit), landing_page: c.landing_page, touch_id: c.touch_id })) };
    });
    const snap = (r: OrderRow) => netRevenue({ order_id: r.external_id, currency: r.currency, gross_minor: BigInt(r.gross_minor), discount_minor: BigInt(r.discount_minor), refunded_minor: BigInt(r.refunded_minor), status: r.status }).toString();
    return sendOk(reply, {
      order_id: ext,
      current_revision: cur.revision,
      revisions: revs.map((r) => ({ revision: r.revision, is_current: r.is_current, status: r.status, order_date: r.order_date, currency: r.currency, gross_minor: r.gross_minor, discount_minor: r.discount_minor, refunded_minor: r.refunded_minor, net_minor: snap(r), updated_at: iso(r.updated_at) })),
      customer: maskId(cur.customer_external_id, canPii),
      is_new_customer: cur.is_new_customer,
      lead: lead ? { id: maskId(lead.external_id, canPii), status: lead.status, cohort_month: lead.cohort_month, source_channel: lead.source_channel, landing_page: lead.landing_page, created_date: lead.created_date, email_hash: canPii ? lead.email_hash : null } : null,
      identity: link ?? { match_method: "none", confidence: null, landing_page: null, note: "Lead chưa nối được với phiên organic (unmatched)" },
      models,
      note: "Hoàn tiền/huỷ sau kỳ tạo revision mới; revision cũ giữ nguyên để đối soát, doanh thu dùng revision hiện hành"
    }, ctx.meta({ warnings: canPii ? [] : ["Mã khách hàng, lead và email hash được che (cần quyền pii.read)"] }));
  });

  app.get("/api/v1/attribution-reconciliation", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("revenue.read");
    const p = ctx.requireProject();
    const period = periodFor(undefined);
    const { model } = await pickModel(ctx, p.id, qstr(req.query, "model"));
    const att = await computeAttribution(ctx, p.id, period, model);
    const byChannel: Record<string, number> = {};
    for (const o of att.orders) for (const c of o.channels) byChannel[c.channel] = Math.round(((byChannel[c.channel] ?? 0) + c.credit) * 10_000) / 10_000;
    const credited = att.orders.filter((o) => !o.unmatched);
    const clean = credited.filter((o) => !o.conflict);
    const net = moneyByCurrency(att.orders.map((o) => ({ currency: o.currency, v: BigInt(o.net_minor) })));
    const excludedNet = moneyByCurrency(att.orders.filter((o) => o.conflict).map((o) => ({ currency: o.currency, v: BigInt(o.net_minor) })));
    const checks = [
      { key: "credit_le_one", label: "Tổng credit mỗi đơn ≤ 1 theo mô hình", ok: att.conflicts.length === 0, detail: att.conflicts.length ? `${att.conflicts.length} đơn vượt 1: đã loại khỏi tổng` : "Không có đơn vượt" },
      { key: "currency_separate", label: "Không cộng khác loại tiền", ok: true, detail: `Tiền tệ: ${Object.keys(net).join(", ") || "không có"}` },
      { key: "orphan_credit", label: "Credit trỏ tới đơn có trong CRM kỳ này", ok: att.orphan_credit_orders.length === 0, detail: att.orphan_credit_orders.length ? `${att.orphan_credit_orders.length} đơn có credit nhưng ngoài kỳ hoặc không còn hiện hành` : "Khớp" },
      { key: "unmatched", label: "Đơn CRM có credit", ok: att.orders.every((o) => !o.unmatched), detail: `${att.orders.filter((o) => o.unmatched).length} đơn chưa có credit (unmatched)` }
    ];
    return sendOk(reply, {
      model_version: model,
      model_label: MODEL_LABELS[model] ?? model,
      period: { start: period.start, end: period.end },
      crm: { orders: att.orders.length, net_by_currency: net, confirmed: att.orders.filter((o) => o.status === "confirmed").length, refunded: att.orders.filter((o) => o.status === "refunded" || o.status === "partially_refunded").length, cancelled: att.orders.filter((o) => o.status === "cancelled").length },
      credits: { orders_with_credit: credited.length, credit_sum: Math.round(credited.reduce((a, o) => a + o.credit_total, 0) * 10_000) / 10_000, by_channel: byChannel, clean_orders: clean.length },
      excluded: { conflicts: att.conflicts, net_by_currency: excludedNet },
      unmatched_orders: att.orders.filter((o) => o.unmatched).map((o) => ({ order_id: o.order_id, net_minor: o.net_minor, currency: o.currency })),
      orphan_credit_orders: att.orphan_credit_orders,
      attributed_by_currency: att.attributed_by_currency,
      checks,
      ok: checks.every((c) => c.ok)
    }, ctx.meta({ definition_version: DEFINITION_VERSION, warnings: att.conflicts.length ? [`Loại ${att.conflicts.length} đơn có credit xung đột khỏi doanh thu phân bổ`] : [] }));
  });

  /** Chạy lại attribution: tạo version run mới (không sửa raw order). Demo tính lại tất định và so với lần trước. */
  app.post("/api/v1/attribution-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /attribution-runs", async () => {
      const ctx = req.ctx;
      ctx.require("revenue.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ model_version: z.string().min(3).max(80) }).parse(req.body ?? {});
      const { model } = await pickModel(ctx, p.id, body.model_version);
      const period = periodFor(undefined);
      const att = await computeAttribution(ctx, p.id, period, model);
      const prev = (await ctx.q<{ id: string; result: { attributed_by_currency?: Record<string, string>; orders_in_period?: number; excluded_conflicts?: { order_id: string }[] } | null }>("SELECT id, result FROM attribution_runs WHERE project_id = $1 AND model_version = $2 AND status = 'completed' ORDER BY created_at DESC LIMIT 1", [p.id, model]))[0];
      const snapshot = {
        model_version: model,
        period: { start: period.start, end: period.end },
        orders_in_period: att.orders.length,
        orders_with_credit: att.orders.filter((o) => !o.unmatched).length,
        excluded_conflicts: att.conflicts.map((c) => ({ order_id: c.order_id, total: c.total })),
        attributed_by_currency: att.attributed_by_currency
      };
      const same = prev?.result ? JSON.stringify(prev.result.attributed_by_currency ?? {}) === JSON.stringify(snapshot.attributed_by_currency) && prev.result.orders_in_period === snapshot.orders_in_period && JSON.stringify((prev.result.excluded_conflicts ?? []).map((x) => x.order_id)) === JSON.stringify(snapshot.excluded_conflicts.map((x) => x.order_id)) : false;
      const result = { ...snapshot, changed: prev ? !same : true, compared_with: prev?.id ?? null, note: prev ? (same ? "Tính lại tất định từ cùng dữ liệu: không thay đổi so với lần chạy trước" : "Kết quả khác lần chạy trước (dữ liệu CRM hoặc credit đã đổi)") : "Lần chạy đầu tiên cho mô hình này" };
      const id = newId("atr");
      const job = await ctx.tx(async (q) => {
        const j = await recordInlineJob(q, ctx, { queue: "evaluator", kind: "attribution.run", payload: { attribution_run_id: id, model_version: model }, dedupe_key: `attribution:${id}`, result });
        await q.query("INSERT INTO attribution_runs (id, tenant_id, project_id, model_version, period_start, period_end, status, result, job_id, created_by, created_at, finished_at) VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,$8,$9,$10,$10)", [id, ctx.tenant.id, p.id, model, period.start, period.end, JSON.stringify(result), j.id, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "attribution.run", object_type: "attribution_run", object_id: id, summary: `Chạy lại attribution ${model} kỳ ${period.start}..${period.end}: ${result.note}`, after: { attributed_by_currency: result.attributed_by_currency, excluded: result.excluded_conflicts.length } });
        return j;
      });
      return { status: 202, body: { data: { run_id: id, job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "done", result }, meta: ctx.meta() } };
    }, { required: true })
  );
}
