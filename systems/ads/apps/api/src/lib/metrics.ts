/**
 * Truy vấn số liệu dùng chung (đặc tả mục 5). Mọi hàm tôn trọng phạm vi tài khoản/brand của người hỏi.
 * Ngày báo cáo theo timezone doanh nghiệp: đơn hàng lọc bằng (ordered_at AT TIME ZONE tz)::date.
 * Không cộng platform revenue vào doanh thu thuần.
 */
import { DomainError, type Platform } from "@taki/contracts";
import { localDate } from "@taki/domain";
import type { Ctx } from "../context";
import { minor, num } from "../http";

export interface Period {
  key: string; // 2026-11
  label: string; // Tháng 11, 2026
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD (đã cắt tới hôm nay nếu kỳ hiện tại)
  month_end: string;
  days_elapsed: number;
  days_total: number;
  prev: { key: string; start: string; end: string };
}

function monthEnd(y: number, m: number): string {
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function resolvePeriod(ctx: Ctx, key?: string): Period {
  const today = localDate(ctx.now(), ctx.tenant.timezone);
  const k = key && /^\d{4}-\d{2}$/.test(key) ? key : today.slice(0, 7);
  const [y, m] = k.split("-").map(Number);
  if (m < 1 || m > 12) throw new DomainError("VALIDATION_FAILED", "Kỳ báo cáo không hợp lệ", { fieldErrors: { period: "Dạng YYYY-MM" } });
  const start = `${k}-01`;
  const mEnd = monthEnd(y, m);
  if (start > today) throw new DomainError("VALIDATION_FAILED", "Kỳ báo cáo ở tương lai", { fieldErrors: { period: "Chọn kỳ đã có dữ liệu" } });
  const end = mEnd < today ? mEnd : today;
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const pk = `${py}-${String(pm).padStart(2, "0")}`;
  const daysTotal = Number(mEnd.slice(8, 10));
  return { key: k, label: `Tháng ${m}, ${y}`, start, end, month_end: mEnd, days_elapsed: Number(end.slice(8, 10)), days_total: daysTotal, prev: { key: pk, start: `${pk}-01`, end: monthEnd(py, pm) } };
}

export interface PlatformTotals {
  provider: Platform;
  spend_minor: string;
  impressions: number;
  link_clicks: number;
  platform_leads: number;
  platform_conversion_value_minor: string;
}

/** Tổng số liệu nền tảng theo kênh (chỉ cấp campaign, không cộng breakdown chồng lấn). */
export async function platformTotals(ctx: Ctx, start: string, end: string, accountIds?: string[] | null): Promise<PlatformTotals[]> {
  const scope = accountIds !== undefined ? accountIds : await ctx.scopedAccountIds();
  const rows = await ctx.q<{ provider: Platform; metric_key: string; v: string }>(
    `SELECT f.provider, f.metric_key, sum(f.value)::text AS v FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id
     WHERE e.entity_type = 'campaign' AND f.date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR f.account_id = ANY($3))
     GROUP BY f.provider, f.metric_key`,
    [start, end, scope]
  );
  const out: Record<string, PlatformTotals> = {};
  for (const p of ["meta", "tiktok", "google"] as Platform[]) out[p] = { provider: p, spend_minor: "0", impressions: 0, link_clicks: 0, platform_leads: 0, platform_conversion_value_minor: "0" };
  for (const r of rows) {
    const t = out[r.provider];
    if (!t) continue;
    if (r.metric_key === "spend") t.spend_minor = minor(r.v);
    if (r.metric_key === "impressions") t.impressions = num(r.v);
    if (r.metric_key === "link_clicks") t.link_clicks = num(r.v);
    if (r.metric_key === "platform_leads") t.platform_leads = num(r.v);
    if (r.metric_key === "platform_conversion_value") t.platform_conversion_value_minor = minor(r.v);
  }
  return Object.values(out);
}

export interface BusinessTotals {
  revenue_net_minor: string;
  gross_minor: string;
  refunded_minor: string;
  orders: number;
  new_customers: number;
  contribution_before_ads_minor: string;
  currency: string;
}

/** Doanh thu thuần doanh nghiệp từ đơn hàng (mỗi đơn một lần), lọc brand trong phạm vi. */
export async function businessTotals(ctx: Ctx, start: string, end: string): Promise<BusinessTotals> {
  const brands = await ctx.scopedBrandIds();
  const r = (
    await ctx.q<Record<string, string>>(
      `SELECT coalesce(sum(o.net_minor),0)::text AS net, coalesce(sum(o.gross_minor),0)::text AS gross, coalesce(sum(o.refunded_minor),0)::text AS refunded,
              count(*) FILTER (WHERE o.state = 'paid')::text AS orders, count(*) FILTER (WHERE o.is_new_customer AND o.state = 'paid')::text AS customers,
              coalesce(sum(CASE WHEN o.state = 'paid' THEN o.net_minor - coalesce(p.variable_cost_minor,0) ELSE 0 END),0)::text AS contribution
       FROM orders o LEFT JOIN products p ON p.id = o.product_id AND p.tenant_id = o.tenant_id
       WHERE (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR o.brand_id = ANY($4))`,
      [start, end, ctx.tenant.timezone, brands]
    )
  )[0];
  return { revenue_net_minor: minor(r.net), gross_minor: minor(r.gross), refunded_minor: minor(r.refunded), orders: num(r.orders), new_customers: num(r.customers), contribution_before_ads_minor: minor(r.contribution), currency: ctx.tenant.currency };
}

/** Doanh thu và khách mới phân bổ nội bộ theo kênh (mô hình internal_v1). Doanh thu = net hiện tại × trọng số, nên hoàn tiền muộn tự cập nhật. */
export async function attributedByChannel(ctx: Ctx, start: string, end: string): Promise<Record<string, { revenue_minor: string; customers: number }>> {
  const scope = await ctx.scopedAccountIds();
  const rows = await ctx.q<{ channel: string; revenue: string; customers: string }>(
    `SELECT a.channel, coalesce(sum(round(o.net_minor * a.weight)),0)::text AS revenue, count(DISTINCT o.customer_id) FILTER (WHERE o.is_new_customer AND o.state = 'paid')::text AS customers
     FROM attribution_assignments a JOIN orders o ON o.id = a.order_id AND o.tenant_id = a.tenant_id
     LEFT JOIN ad_entities e ON e.id = a.campaign_entity_id AND e.tenant_id = a.tenant_id
     WHERE a.model_version = 'internal_v1' AND (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR e.account_id = ANY($4))
     GROUP BY a.channel`,
    [start, end, ctx.tenant.timezone, scope]
  );
  const out: Record<string, { revenue_minor: string; customers: number }> = { meta: { revenue_minor: "0", customers: 0 }, tiktok: { revenue_minor: "0", customers: 0 }, google: { revenue_minor: "0", customers: 0 } };
  for (const r of rows) out[r.channel] = { revenue_minor: minor(r.revenue), customers: num(r.customers) };
  return out;
}

/** Lead thô và lead đạt theo cohort ngày tạo (giữ maturity, không dồn theo ngày qualify). */
export async function leadTotals(ctx: Ctx, start: string, end: string): Promise<{ raw: number; qualified: number; by_channel: Record<string, { raw: number; qualified: number }> }> {
  const scope = await ctx.scopedAccountIds();
  const rows = await ctx.q<{ channel: string; raw: string; qualified: string }>(
    `SELECT l.channel, count(*)::text AS raw, count(*) FILTER (WHERE l.status IN ('qualified','converted'))::text AS qualified
     FROM leads l LEFT JOIN ad_entities e ON e.id = l.campaign_entity_id AND e.tenant_id = l.tenant_id
     WHERE (l.created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR e.account_id = ANY($4))
     GROUP BY l.channel`,
    [start, end, ctx.tenant.timezone, scope]
  );
  const by: Record<string, { raw: number; qualified: number }> = {};
  let raw = 0;
  let q = 0;
  for (const r of rows) {
    by[r.channel] = { raw: num(r.raw), qualified: num(r.qualified) };
    raw += num(r.raw);
    q += num(r.qualified);
  }
  return { raw, qualified: q, by_channel: by };
}

/** Chuỗi ngày: chi tiêu (nền tảng) và doanh thu thuần (CRM). */
export async function dailySeries(ctx: Ctx, start: string, end: string): Promise<{ date: string; spend_minor: string; revenue_net_minor: string }[]> {
  const scope = await ctx.scopedAccountIds();
  const brands = await ctx.scopedBrandIds();
  const spend = await ctx.q<{ d: string; v: string }>(
    `SELECT f.date::text AS d, sum(f.value)::text AS v FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id
     WHERE e.entity_type = 'campaign' AND f.metric_key = 'spend' AND f.date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR f.account_id = ANY($3)) GROUP BY f.date`,
    [start, end, scope]
  );
  const rev = await ctx.q<{ d: string; v: string }>(
    `SELECT (o.ordered_at AT TIME ZONE $3)::date::text AS d, sum(o.net_minor)::text AS v FROM orders o
     WHERE (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR o.brand_id = ANY($4)) GROUP BY 1`,
    [start, end, ctx.tenant.timezone, brands]
  );
  const s = new Map(spend.map((r) => [r.d, minor(r.v)]));
  const v = new Map(rev.map((r) => [r.d, minor(r.v)]));
  const out: { date: string; spend_minor: string; revenue_net_minor: string }[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  while (d <= e) {
    const k = d.toISOString().slice(0, 10);
    out.push({ date: k, spend_minor: s.get(k) ?? "0", revenue_net_minor: v.get(k) ?? "0" });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function sumMinor(values: string[]): string {
  return values.reduce((a, b) => a + BigInt(b), 0n).toString();
}

export function ratioMinor(a: string, b: string): number | null {
  const bb = BigInt(b);
  if (bb === 0n) return null;
  return Number((BigInt(a) * 10000n) / bb) / 10000;
}

export function divMinor(a: string, count: number): string | null {
  if (count <= 0) return null;
  const A = BigInt(a);
  const d = BigInt(count);
  const q = A / d;
  return ((A % d) * 2n >= d ? q + 1n : q).toString();
}

export function pctChange(cur: number | null, prev: number | null): number | null {
  if (cur === null || prev === null || prev === 0) return null;
  return (cur - prev) / Math.abs(prev);
}
