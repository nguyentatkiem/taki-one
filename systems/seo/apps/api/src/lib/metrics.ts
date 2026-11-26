/**
 * Truy vấn chỉ số dùng chung (Tổng quan, Doanh thu, Trợ lý). Mỗi nguồn giữ định nghĩa riêng; không nối
 * GSC → GA4 → CRM thành một funnel người dùng (identity linkage một phần).
 */
import { attributedRevenue, comparePeriods, ctr, freshnessOf, pickPropertyTotal, qualifiedLeadRate, closeRate, ratio, validateCredits, weightedPosition, type Credit, type OrderSnapshot } from "@taki/domain";
import { ATTRIBUTION_MODEL, DEFINITION_VERSION, PERIOD } from "@taki/fixtures";
import type { Ctx, SiteInfo } from "../context";

export { ATTRIBUTION_MODEL, DEFINITION_VERSION, PERIOD };

export interface Period { start: string; end: string; prevStart: string; prevEnd: string; days: number }

/** Kỳ 28 ngày kết thúc tại ngày dữ liệu đầy đủ gần nhất. */
export function periodFor(kind: string | undefined): Period {
  if (kind === "prev") return { start: PERIOD.prevStart, end: PERIOD.prevEnd, prevStart: "2026-09-06", prevEnd: "2026-10-03", days: 28 };
  return { start: PERIOD.start, end: PERIOD.end, prevStart: PERIOD.prevStart, prevEnd: PERIOD.prevEnd, days: 28 };
}

export function todayLocal(ctx: Ctx): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ctx.tenant.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ctx.now());
}

export async function connectionFreshness(ctx: Ctx, siteId: string, provider: string) {
  const c = (await ctx.q<{ id: string; status: string; data_through: string | null; expected_lag_days: number; completeness: string; last_sync_at: Date | null; limitations: string[]; label: string }>("SELECT id, status, data_through::text, expected_lag_days, completeness, last_sync_at, limitations, label FROM connections WHERE site_id = $1 AND provider = $2 ORDER BY created_at LIMIT 1", [siteId, provider]))[0];
  if (!c) return { connection_id: null, status: "not_connected", data_through: null, freshness: "unknown" as const, completeness: "unknown", last_sync_at: null, limitations: [], label: null };
  const freshness = c.status === "expired" || c.status === "revoked" ? ("stale" as const) : freshnessOf(c.data_through, todayLocal(ctx), c.expected_lag_days);
  return { connection_id: c.id, status: c.status, data_through: c.data_through, freshness, completeness: c.completeness, last_sync_at: c.last_sync_at ? new Date(c.last_sync_at).toISOString() : null, limitations: c.limitations, label: c.label };
}

/** GSC: dùng aggregate property (Domain property ưu tiên); không cộng property chồng lấn (T020). */
export async function gscTotals(ctx: Ctx, site: SiteInfo, p: Period) {
  const props = await ctx.q<{ property_id: string; property_type: "domain" | "url_prefix"; cur_c: number; cur_i: number; prev_c: number; prev_i: number; cur_days: number; prev_days: number; pos_num: number | null; pos_den: number | null }>(
    `SELECT property_id, property_type,
       coalesce(sum(clicks) FILTER (WHERE date BETWEEN $2 AND $3),0)::int AS cur_c, coalesce(sum(impressions) FILTER (WHERE date BETWEEN $2 AND $3),0)::int AS cur_i,
       coalesce(sum(clicks) FILTER (WHERE date BETWEEN $4 AND $5),0)::int AS prev_c, coalesce(sum(impressions) FILTER (WHERE date BETWEEN $4 AND $5),0)::int AS prev_i,
       count(DISTINCT date) FILTER (WHERE date BETWEEN $2 AND $3)::int AS cur_days, count(DISTINCT date) FILTER (WHERE date BETWEEN $4 AND $5)::int AS prev_days,
       sum(position_sum) FILTER (WHERE date BETWEEN $2 AND $3)::float AS pos_num, sum(impressions) FILTER (WHERE date BETWEEN $2 AND $3 AND position_sum IS NOT NULL)::float AS pos_den
     FROM gsc_facts WHERE site_id = $1 AND aggregation_type = 'property' GROUP BY property_id, property_type`,
    [site.id, p.start, p.end, p.prevStart, p.prevEnd]
  );
  const chosen = pickPropertyTotal(props.map((x) => ({ id: x.property_id, type: x.property_type, clicks: x.cur_c, impressions: x.cur_i })));
  const row = props.find((x) => x.property_id === chosen.property_id);
  const fr = await connectionFreshness(ctx, site.id, "gsc");
  if (!row) return { available: false as const, note: chosen.note, freshness: fr };
  const ctrNow = ctr([{ clicks: row.cur_c, impressions: row.cur_i }]);
  const ctrPrev = ctr([{ clicks: row.prev_c, impressions: row.prev_i }]);
  const change = comparePeriods({ value: row.cur_c, completeDays: row.cur_days, days: p.days }, { value: row.prev_c, completeDays: row.prev_days, days: p.days });
  const changeImpr = comparePeriods({ value: row.cur_i, completeDays: row.cur_days, days: p.days }, { value: row.prev_i, completeDays: row.prev_days, days: p.days });
  return {
    available: true as const,
    property_id: row.property_id,
    property_type: row.property_type,
    property_note: chosen.note,
    clicks: row.cur_c,
    impressions: row.cur_i,
    ctr: ctrNow,
    prev: { clicks: row.prev_c, impressions: row.prev_i, ctr: ctrPrev },
    change: { clicks: change, impressions: changeImpr },
    avg_position: row.pos_den ? Math.round((row.pos_num! / row.pos_den) * 10) / 10 : null,
    complete_days: { current: row.cur_days, previous: row.prev_days, expected: p.days },
    freshness: fr
  };
}

export async function gscDaily(ctx: Ctx, site: SiteInfo, propertyId: string, p: Period) {
  return ctx.q<{ date: string; clicks: number; impressions: number }>("SELECT date::text, clicks, impressions FROM gsc_facts WHERE site_id = $1 AND property_id = $2 AND aggregation_type = 'property' AND date BETWEEN $3 AND $4 ORDER BY date", [site.id, propertyId, p.start, p.end]);
}

export async function ga4Organic(ctx: Ctx, site: SiteInfo, p: Period) {
  const r = (await ctx.q<{ cur: number | null; prev: number | null; cur_days: number; prev_days: number; def: string | null }>(
    "SELECT sum(sessions) FILTER (WHERE date BETWEEN $2 AND $3)::int AS cur, sum(sessions) FILTER (WHERE date BETWEEN $4 AND $5)::int AS prev, count(DISTINCT date) FILTER (WHERE date BETWEEN $2 AND $3)::int AS cur_days, count(DISTINCT date) FILTER (WHERE date BETWEEN $4 AND $5)::int AS prev_days, max(definition_version) AS def FROM ga4_facts WHERE site_id = $1 AND channel_group = 'Organic Search' AND landing_page IS NULL",
    [site.id, p.start, p.end, p.prevStart, p.prevEnd]
  ))[0];
  const fr = await connectionFreshness(ctx, site.id, "ga4");
  if (!r || r.cur === null) return { available: false as const, freshness: fr };
  return { available: true as const, sessions: r.cur, prev: r.prev, change: comparePeriods({ value: r.cur, completeDays: r.cur_days, days: p.days }, { value: r.prev ?? 0, completeDays: r.prev_days, days: p.days }), definition_version: r.def, freshness: fr };
}

/** CRM theo cohort tháng: lead hợp lệ, đủ chuẩn, đơn xác nhận; organic theo source_channel của CRM. */
export async function crmCohort(ctx: Ctx, projectId: string, cohortMonth: string) {
  const l = (await ctx.q<{ valid: number; qualified: number; excluded: number }>(
    "SELECT count(*) FILTER (WHERE status IN ('valid','qualified'))::int AS valid, count(*) FILTER (WHERE status = 'qualified')::int AS qualified, count(*) FILTER (WHERE status IN ('duplicate','spam'))::int AS excluded FROM crm_leads WHERE project_id = $1 AND cohort_month = $2 AND source_channel = 'organic_search'",
    [projectId, cohortMonth]
  ))[0];
  const orders = await ctx.q<OrderSnapshot & { external_id: string; lead_external_id: string | null; gross_minor: string; discount_minor: string; refunded_minor: string; is_new_customer: boolean }>(
    "SELECT o.external_id AS order_id, o.external_id, o.lead_external_id, o.currency, o.gross_minor, o.discount_minor, o.refunded_minor, o.status, o.is_new_customer FROM crm_orders o JOIN crm_leads l ON l.external_id = o.lead_external_id AND l.project_id = o.project_id WHERE o.project_id = $1 AND o.is_current AND l.cohort_month = $2 AND l.source_channel = 'organic_search'",
    [projectId, cohortMonth]
  );
  const confirmed = orders.filter((o) => o.status === "confirmed").length;
  const refunded = orders.filter((o) => o.status === "refunded" || o.status === "partially_refunded").length;
  return { cohort_month: cohortMonth, valid_leads: l?.valid ?? 0, qualified_leads: l?.qualified ?? 0, excluded_leads: l?.excluded ?? 0, confirmed_orders: confirmed, refunded_orders: refunded, qualified_rate: qualifiedLeadRate(l?.qualified ?? null, l?.valid ?? null), close_rate: closeRate(confirmed, l?.qualified ?? null), close_rate_unit: "đơn xác nhận / lead đủ chuẩn cùng cohort" };
}

/** Doanh thu thuần phân bổ cho organic theo model; credit xung đột (>1) bị loại và báo (T024). */
export async function attributed(ctx: Ctx, projectId: string, p: Period, model = ATTRIBUTION_MODEL) {
  const orders = (await ctx.q<{ order_id: string; currency: string; gross_minor: string; discount_minor: string; refunded_minor: string; status: string; order_date: string }>("SELECT external_id AS order_id, currency, gross_minor, discount_minor, refunded_minor, status, order_date::text FROM crm_orders WHERE project_id = $1 AND is_current AND order_date BETWEEN $2 AND $3", [projectId, p.start, p.end])).map((o) => ({ order_id: o.order_id, currency: o.currency, gross_minor: BigInt(o.gross_minor), discount_minor: BigInt(o.discount_minor), refunded_minor: BigInt(o.refunded_minor), status: o.status as OrderSnapshot["status"] }));
  const credits = (await ctx.q<{ order_external_id: string; model_version: string; touch_id: string; channel: string; credit: string }>("SELECT order_external_id, model_version, touch_id, channel, credit FROM attribution_credits WHERE project_id = $1 AND model_version = $2", [projectId, model])).map((c) => ({ order_id: c.order_external_id, model_version: c.model_version, touch_id: c.touch_id, channel: c.channel, credit: Number(c.credit) })) as Credit[];
  const v = validateCredits(credits);
  const bad = new Set(v.conflicts.map((c) => c.order_id));
  const clean = credits.filter((c) => !bad.has(c.order_id));
  const byCurrency = attributedRevenue(orders, clean, "organic_search", model);
  return { model_version: model, by_currency: Object.fromEntries(Object.entries(byCurrency).map(([k, v2]) => [k, v2.toString()])), conflicts: v.conflicts, excluded_orders: [...bad], note: "Doanh thu phân bổ theo mô hình, không phải doanh thu gia tăng" };
}

export async function seoCost(ctx: Ctx, projectId: string, month: string) {
  const rows = await ctx.q<{ currency: string; total: string; n: number }>("SELECT currency, sum(amount_minor)::text AS total, count(*)::int AS n FROM seo_costs WHERE project_id = $1 AND period_month = $2 GROUP BY currency ORDER BY currency", [projectId, month]);
  return { by_currency: Object.fromEntries(rows.map((r) => [r.currency, r.total])), note: rows.length > 1 ? "Có chi phí nhiều loại tiền: không cộng trực tiếp" : null };
}

export { ratio, weightedPosition };
