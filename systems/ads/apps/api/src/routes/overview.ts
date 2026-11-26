/**
 * S01 Tổng quan điều hành + S32 di động. GET /api/v1/overview?period=YYYY-MM&basis=business|internal|platform
 * Tiêu chí: fixture 120 triệu ads, 600 triệu doanh thu → 100 khách và 120 triệu đóng góp sau ads.
 * Không cộng platform revenue vào doanh thu thuần; tổng tiền cùng currency.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { METRICS, delta } from "@taki/domain";
import type { ServerDeps } from "../server";
import { sendOk } from "../http";
import { attributedByChannel, businessTotals, dailySeries, divMinor, leadTotals, pctChange, platformTotals, ratioMinor, resolvePeriod, sumMinor } from "../lib/metrics";

const zQuery = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), basis: z.enum(["business", "internal", "platform"]).optional() });

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // Tìm kiếm toàn cục trong phạm vi tenant + quyền của người hỏi
  app.get("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    const q = z.object({ q: z.string().min(2).max(80) }).parse(req.query ?? {});
    const like = `%${q.q.replace(/[%_]/g, "")}%`;
    const scope = await ctx.scopedAccountIds();
    const items: { type: string; id: string; title: string; href: string }[] = [];
    if (ctx.has("campaign.read")) for (const r of await ctx.q<{ id: string; name: string }>("SELECT id, name FROM ad_entities WHERE entity_type = 'campaign' AND name ILIKE $1 AND ($2::text[] IS NULL OR account_id = ANY($2)) LIMIT 6", [like, scope])) items.push({ type: "Chiến dịch", id: r.id, title: r.name, href: `/campaigns/${r.id}` });
    if (ctx.has("recommendation.read")) for (const r of await ctx.q<{ id: string; title: string }>("SELECT id, title FROM recommendations WHERE title ILIKE $1 AND ($2::text[] IS NULL OR account_id = ANY($2)) LIMIT 5", [like, scope])) items.push({ type: "Đề xuất", id: r.id, title: r.title, href: `/recommendations/${r.id}` });
    if (ctx.has("alert.read")) for (const r of await ctx.q<{ id: string; title: string }>("SELECT id, title FROM alerts WHERE title ILIKE $1 LIMIT 5", [like])) items.push({ type: "Cảnh báo", id: r.id, title: r.title, href: `/alerts?id=${r.id}` });
    if (ctx.has("creative.read")) for (const r of await ctx.q<{ id: string; name: string }>("SELECT id, name FROM creatives WHERE name ILIKE $1 LIMIT 5", [like])) items.push({ type: "Mẫu quảng cáo", id: r.id, title: r.name, href: `/creatives/${r.id}` });
    if (ctx.has("knowledge.read")) for (const r of await ctx.q<{ id: string; title: string }>("SELECT id, title FROM documents WHERE title ILIKE $1 LIMIT 5", [like])) items.push({ type: "Tài liệu", id: r.id, title: r.title, href: `/knowledge?doc=${r.id}` });
    return sendOk(reply, { items }, await ctx.meta());
  });

  // Đếm cảnh báo đang mở cho chuông thông báo (gộp theo fingerprint nên không đếm trùng)
  app.get("/api/v1/alerts/summary", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("alert.read");
    const rows = await ctx.q<{ severity: string; n: string }>("SELECT severity, count(*)::text AS n FROM alerts WHERE state IN ('open','acknowledged','investigating') GROUP BY severity");
    return sendOk(reply, { counts: Object.fromEntries(rows.map((r) => [r.severity, Number(r.n)])) }, await ctx.meta());
  });

  app.get("/api/v1/overview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("overview.read");
    const q = zQuery.parse(req.query ?? {});
    const basis = q.basis ?? "business";
    const p = resolvePeriod(ctx, q.period);
    const canRevenue = ctx.has("revenue.read") || ctx.has("goal.read");

    const [plat, platPrev, biz, bizPrev, attr, attrPrev, leads, series] = await Promise.all([
      platformTotals(ctx, p.start, p.end),
      platformTotals(ctx, p.prev.start, p.prev.end),
      businessTotals(ctx, p.start, p.end),
      businessTotals(ctx, p.prev.start, p.prev.end),
      attributedByChannel(ctx, p.start, p.end),
      attributedByChannel(ctx, p.prev.start, p.prev.end),
      leadTotals(ctx, p.start, p.end),
      dailySeries(ctx, p.start, p.end)
    ]);
    const spend = sumMinor(plat.map((x) => x.spend_minor));
    const spendPrev = sumMinor(platPrev.map((x) => x.spend_minor));
    const contribAfter = (BigInt(biz.contribution_before_ads_minor) - BigInt(spend)).toString();
    const contribAfterPrev = (BigInt(bizPrev.contribution_before_ads_minor) - BigInt(spendPrev)).toString();

    const kpi = (key: string, value: string | number | null, prev: string | number | null, extra: Record<string, unknown> = {}) => {
      const def = METRICS[key];
      const cur = value === null ? null : Number(value);
      const pr = prev === null ? null : Number(prev);
      const d = delta(cur, pr, def?.good_direction ?? "neutral");
      return { key, name: def?.name ?? key, unit: def?.unit ?? "count", value, previous: prev, change: d.change, tone: d.tone, formula_vi: def?.formula_vi, source_vi: def?.source_vi, na_condition_vi: def?.na_condition_vi, ...extra };
    };

    const goal = (await ctx.q<{ id: string; name: string; assumptions: Record<string, any>; decomposition: Record<string, any>; state: string }>("SELECT id, name, assumptions, decomposition, state FROM goal_plans WHERE state = 'active' AND period_start <= $1 AND period_end >= $1 ORDER BY plan_version DESC LIMIT 1", [p.start]))[0];
    let goalProgress = null;
    if (goal && canRevenue) {
      const target = String(goal.assumptions.revenue_target_minor);
      const remaining = BigInt(target) - BigInt(biz.revenue_net_minor);
      const daysLeft = Math.max(0, p.days_total - p.days_elapsed);
      goalProgress = {
        plan_id: goal.id,
        plan_name: goal.name,
        revenue_target_minor: target,
        revenue_current_minor: biz.revenue_net_minor,
        progress: ratioMinor(biz.revenue_net_minor, target),
        remaining_minor: (remaining > 0n ? remaining : 0n).toString(),
        days_left: daysLeft,
        required_daily_revenue_minor: daysLeft > 0 && remaining > 0n ? divMinor(remaining.toString(), daysLeft) : null,
        customers_target: goal.decomposition.required_new_customers ?? null,
        customers_current: biz.new_customers,
        budget_ceiling_minor: String(goal.assumptions.budget_ceiling_minor),
        spend_current_minor: spend,
        spend_pacing_daily_minor: divMinor(spend, p.days_elapsed),
        budget_daily_remaining_minor: daysLeft > 0 ? divMinor((BigInt(goal.assumptions.budget_ceiling_minor) - BigInt(spend) > 0n ? BigInt(goal.assumptions.budget_ceiling_minor) - BigInt(spend) : 0n).toString(), daysLeft) : null
      };
    }

    const channels = plat.map((x) => {
      const prev = platPrev.find((y) => y.provider === x.provider)!;
      const a = attr[x.provider];
      const ap = attrPrev[x.provider];
      return {
        provider: x.provider,
        spend_minor: x.spend_minor,
        spend_change: pctChange(Number(x.spend_minor), Number(prev.spend_minor)),
        revenue_internal_minor: canRevenue ? a.revenue_minor : null,
        revenue_change: canRevenue ? pctChange(Number(a.revenue_minor), Number(ap.revenue_minor)) : null,
        new_customers: canRevenue ? a.customers : null,
        qualified_leads: leads.by_channel[x.provider]?.qualified ?? 0,
        cost_per_qualified_lead_minor: divMinor(x.spend_minor, leads.by_channel[x.provider]?.qualified ?? 0),
        roas_internal: canRevenue ? ratioMinor(a.revenue_minor, x.spend_minor) : null,
        platform_claimed_value_minor: x.platform_conversion_value_minor,
        roas_platform: ratioMinor(x.platform_conversion_value_minor, x.spend_minor),
        ctr_link: x.impressions ? x.link_clicks / x.impressions : null
      };
    });

    const recs = await ctx.q<{ id: string; title: string; reason: string; priority: string; state: string; provider: string; kind: string; blocked_reason: string | null; account_id: string }>(
      `SELECT id, title, reason, priority, state, provider, kind, blocked_reason, account_id FROM recommendations WHERE state IN ('awaiting_approval','blocked')
       ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, created_at DESC LIMIT 6`
    );
    const scope = await ctx.scopedAccountIds();
    const priorities = recs.filter((r) => !scope || scope.includes(r.account_id)).slice(0, 3);
    const alertCounts = await ctx.q<{ severity: string; n: string }>("SELECT severity, count(*)::text AS n FROM alerts WHERE state <> 'resolved' GROUP BY severity");
    const pending = await ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM recommendations WHERE state = 'awaiting_approval'");

    const totalPlatformClaimed = sumMinor(plat.map((x) => x.platform_conversion_value_minor));
    const meta = await ctx.meta({
      warnings: [
        ...((await ctx.meta()).warnings ?? []),
        ...(basis === "platform" ? ["Cơ sở nền tảng: giá trị nền tảng tự nhận có thể trùng giữa các kênh, không phải doanh thu thật"] : [])
      ]
    });
    return sendOk(reply, {
      period: p,
      basis,
      currency: ctx.tenant.currency,
      can_view_revenue: canRevenue,
      kpis: [
        kpi("spend", spend, spendPrev, { period_label: p.label }),
        kpi("revenue_net", canRevenue ? biz.revenue_net_minor : null, canRevenue ? bizPrev.revenue_net_minor : null, { hidden_reason: canRevenue ? null : "Bạn không có quyền xem doanh thu" }),
        kpi("new_customers", canRevenue ? biz.new_customers : null, canRevenue ? bizPrev.new_customers : null),
        kpi("contribution_after_ads", canRevenue ? contribAfter : null, canRevenue ? contribAfterPrev : null)
      ],
      secondary: {
        qualified_leads: leads.qualified,
        leads_raw: leads.raw,
        cost_per_qualified_lead_minor: divMinor(spend, leads.qualified),
        cost_per_new_customer_minor: canRevenue ? divMinor(spend, biz.new_customers) : null,
        mer: canRevenue ? ratioMinor(biz.revenue_net_minor, spend) : null,
        contribution_before_ads_minor: canRevenue ? biz.contribution_before_ads_minor : null,
        refunded_minor: canRevenue ? biz.refunded_minor : null,
        cac_full_minor: null,
        cac_full_reason_na: "Chưa khai báo chi phí thu hút ngoài quảng cáo",
        platform_claimed_total_minor: totalPlatformClaimed,
        platform_claimed_note: "Tổng giá trị các nền tảng tự ghi nhận, có trùng lặp giữa kênh; không cộng vào doanh thu thuần"
      },
      trend: canRevenue ? series : series.map((s) => ({ ...s, revenue_net_minor: null })),
      goal: goalProgress,
      channels,
      priorities,
      alerts: { open_by_severity: Object.fromEntries(alertCounts.map((a) => [a.severity, Number(a.n)])), pending_approvals: Number(pending[0]?.n ?? 0) }
    }, meta);
  });
}
