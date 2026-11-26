/**
 * Route lõi: S01 Tổng quan điều hành, tìm kiếm toàn cục, trạng thái job, tóm tắt cảnh báo, xuất CSV.
 * S01: số liệu các nguồn đặt cạnh nhau, mỗi KPI có nguồn + định nghĩa + data_through; KHÔNG chia lead CRM
 * cho clicks GSC để tuyên bố tỷ lệ chuyển đổi người dùng.
 */
import type { FastifyInstance } from "fastify";
import { DomainError } from "@taki/contracts";
import { revenueToCost, toCsv } from "@taki/domain";
import { writeAudit } from "@taki/runtime";
import type { ServerDeps } from "../server";
import { iso, sendOk } from "../http";
import { attributed, crmCohort, ga4Organic, gscDaily, gscTotals, periodFor, seoCost, DEFINITION_VERSION, PERIOD } from "../lib/metrics";
import { siteFromQuery } from "../lib/scope";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/overview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("overview.read");
    const project = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const p = periodFor((req.query as { period?: string }).period);
    const [gsc, ga4, crm, rev, cost] = await Promise.all([gscTotals(ctx, site, p), ga4Organic(ctx, site, p), crmCohort(ctx, project.id, p.start.slice(0, 7)), attributed(ctx, project.id, p), seoCost(ctx, project.id, p.start.slice(0, 7))]);
    const daily = gsc.available ? await gscDaily(ctx, site, gsc.property_id, p) : [];
    const canCost = ctx.has("cost.read");
    const vnd = rev.by_currency.VND && cost.by_currency.VND ? revenueToCost({ minor: BigInt(rev.by_currency.VND), currency: "VND" }, { minor: BigInt(cost.by_currency.VND), currency: "VND" }) : null;
    const opportunities = await ctx.q("SELECT id, type, title, score::float AS score, confidence, missing, explanation, target_url, status FROM opportunities WHERE site_id = $1 AND status = 'open' ORDER BY score DESC NULLS LAST, id LIMIT 5", [site.id]);
    const alerts = await ctx.q("SELECT id, kind, severity, title, detail, link, first_seen, last_seen, site_id FROM alerts WHERE project_id = $1 AND status = 'open' ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, last_seen DESC LIMIT 6", [project.id]);
    const issues = (await ctx.q<{ severity: string; n: number }>("SELECT severity, count(*)::int AS n FROM technical_issues WHERE site_id = $1 AND status IN ('open','reopened','in_progress') GROUP BY severity", [site.id]));
    const pipeline = await ctx.q<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM content_items WHERE site_id = $1 GROUP BY state", [site.id]);
    const ai = (await ctx.q<{ id: string; surface: string; requested: number; ok: number; errors: number; cited: number; prompt_set_version: string; finished_at: Date | null; method_version: string }>(
      "SELECT r.id, r.surface, r.requested, r.prompt_set_version, r.method_version, r.finished_at, count(a.*) FILTER (WHERE a.status = 'ok')::int AS ok, count(a.*) FILTER (WHERE a.status = 'error')::int AS errors, count(a.*) FILTER (WHERE a.status = 'ok' AND a.site_cited)::int AS cited FROM visibility_runs r LEFT JOIN ai_responses a ON a.run_id = r.id WHERE r.site_id = $1 AND r.status IN ('completed','partial') GROUP BY r.id ORDER BY r.finished_at DESC NULLS LAST LIMIT 1",
      [site.id]
    ))[0];
    const runs = await ctx.q("SELECT id, agent_code, mission, status, created_at FROM agent_runs WHERE project_id = $1 ORDER BY created_at DESC LIMIT 4", [project.id]);
    const warnings: string[] = [];
    if (gsc.available && gsc.freshness.freshness !== "fresh") warnings.push(`GSC dữ liệu tới ${gsc.freshness.data_through ?? "chưa rõ"} (${gsc.freshness.freshness})`);
    if (!gsc.available) warnings.push("Chưa có dữ liệu GSC cho website này");
    if (rev.conflicts.length) warnings.push(`${rev.conflicts.length} đơn có tổng credit attribution > 1 đã bị loại khỏi doanh thu phân bổ`);
    warnings.push("Identity giữa GSC, GA4 và CRM chỉ nối một phần: không suy ra tỷ lệ chuyển đổi xuyên nguồn");
    const freshest = [gsc.freshness, ga4.freshness].map((f) => f.freshness);
    return sendOk(reply, {
      period: { ...p, timezone: ctx.tenant.timezone },
      site: { id: site.id, domain: site.domain },
      kpis: {
        gsc_clicks: gsc.available ? { value: gsc.clicks, change: gsc.change.clicks, source: `GSC ${gsc.property_type === "domain" ? "Domain property" : "URL-prefix"} ${gsc.property_id}`, definition: "Tổng clicks của property trong kỳ (aggregate property, không cộng query rows)", data_through: gsc.freshness.data_through, freshness: gsc.freshness.freshness, property_note: gsc.property_note } : null,
        gsc_impressions: gsc.available ? { value: gsc.impressions, change: gsc.change.impressions, source: `GSC ${gsc.property_id}`, definition: "Tổng impressions của property trong kỳ", data_through: gsc.freshness.data_through, freshness: gsc.freshness.freshness } : null,
        gsc_ctr: gsc.available ? { ...gsc.ctr, source: "GSC", definition: "Tổng clicks / tổng impressions cùng scope (không lấy trung bình CTR các hàng)", data_through: gsc.freshness.data_through } : null,
        gsc_position: gsc.available ? { value: gsc.avg_position, source: "GSC", definition: "Vị trí trung bình có trọng số impressions từ aggregate nguồn; không so với rank SERP một địa điểm" } : null,
        organic_sessions: ga4.available ? { value: ga4.sessions, change: ga4.change, source: "GA4 Data API", definition: `Session channel Organic Search (${ga4.definition_version})`, data_through: ga4.freshness.data_through, freshness: ga4.freshness.freshness } : null,
        qualified_leads: { value: crm.qualified_leads, valid_leads: crm.valid_leads, rate: crm.qualified_rate, source: "CRM", definition: `Lead đủ chuẩn / lead hợp lệ organic, cohort ${crm.cohort_month}`, excluded: crm.excluded_leads },
        confirmed_orders: { value: crm.confirmed_orders, rate: crm.close_rate, unit: crm.close_rate_unit, refunded: crm.refunded_orders, source: "CRM" },
        attributed_revenue: canCost || ctx.has("revenue.read") ? { by_currency: rev.by_currency, model_version: rev.model_version, note: rev.note, conflicts: rev.conflicts.length, source: "CRM + attribution" } : null,
        seo_cost: canCost ? { by_currency: cost.by_currency, note: cost.note, source: "Bảng chi phí SEO phân bổ" } : null,
        revenue_to_cost: canCost && vnd ? { value: vnd.value, label: vnd.label, reason_null: vnd.reason_null } : null,
        ai_sample: ai ? { run_id: ai.id, surface: ai.surface, requested: ai.requested, eligible: ai.ok, errors: ai.errors, cited: ai.cited, rate: ai.ok ? ai.cited / ai.ok : null, prompt_set_version: ai.prompt_set_version, method_version: ai.method_version, collected_at: iso(ai.finished_at), definition: "Response hợp lệ có citation site / response hợp lệ trong bộ mẫu; lỗi không vào mẫu số; không phải thị phần AI" } : null
      },
      trend: daily,
      opportunities,
      alerts: alerts.map((a) => ({ ...a, first_seen: iso(a.first_seen), last_seen: iso(a.last_seen) })),
      technical: Object.fromEntries(issues.map((i) => [i.severity, i.n])),
      pipeline: Object.fromEntries(pipeline.map((i) => [i.state, i.n])),
      agent_runs: runs.map((r) => ({ ...r, created_at: iso(r.created_at) })),
      sources: { gsc: gsc.freshness, ga4: ga4.freshness }
    }, ctx.meta({ site_id: site.id, data_through: gsc.available ? gsc.freshness.data_through : null, freshness: freshest.includes("stale") ? "stale" : freshest.includes("delayed") ? "delayed" : freshest.every((f) => f === "fresh") ? "fresh" : "unknown", completeness: gsc.available && gsc.complete_days.current === p.days ? "complete" : "partial", definition_version: DEFINITION_VERSION, warnings }));
  });

  /** Xuất CSV Tổng quan: chặn server-side theo scope, chống formula injection, có audit (T003). */
  app.get("/api/v1/overview/export.csv", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("overview.read", "report.manage");
    const project = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const p = periodFor(undefined);
    const gsc = await gscTotals(ctx, site, p);
    const crm = await crmCohort(ctx, project.id, p.start.slice(0, 7));
    const rows = [
      { metric: "Clicks GSC", value: gsc.available ? gsc.clicks : "", source: gsc.available ? gsc.property_id : "Chưa có", period: `${p.start}..${p.end}` },
      { metric: "Impressions GSC", value: gsc.available ? gsc.impressions : "", source: gsc.available ? gsc.property_id : "Chưa có", period: `${p.start}..${p.end}` },
      { metric: "CTR GSC", value: gsc.available && gsc.ctr.value !== null ? gsc.ctr.value : "N/A", source: "GSC", period: `${p.start}..${p.end}` },
      { metric: "Lead đủ chuẩn (CRM)", value: crm.qualified_leads, source: "CRM", period: crm.cohort_month },
      { metric: "Đơn xác nhận (CRM)", value: crm.confirmed_orders, source: "CRM", period: crm.cohort_month }
    ];
    await ctx.tx((q) => ctx.audit(q, { action: "export.overview_csv", object_type: "project", object_id: project.id, summary: `Xuất CSV tổng quan ${site.domain}` }));
    reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="tong-quan-${site.domain}-${PERIOD.end}.csv"`);
    return reply.send(`﻿${toCsv(rows, ["metric", "value", "source", "period"])}`);
  });

  app.get("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    const project = ctx.requireProject();
    const q = String((req.query as { q?: string }).q ?? "").trim().toLowerCase();
    if (q.length < 2) return sendOk(reply, { items: [] }, ctx.meta());
    const like = `%${q}%`;
    const items: { type: string; id: string; title: string; href: string }[] = [];
    if (ctx.has("content.read")) for (const r of await ctx.q<{ id: string; title: string }>("SELECT id, title FROM content_items WHERE project_id = $1 AND lower(title) LIKE $2 LIMIT 5", [project.id, like])) items.push({ type: "Nội dung", id: r.id, title: r.title, href: `/content/${r.id}/edit` });
    if (ctx.has("keyword.read")) for (const r of await ctx.q<{ id: string; text: string }>("SELECT id, text FROM keywords WHERE project_id = $1 AND normalized_text LIKE $2 LIMIT 5", [project.id, like])) items.push({ type: "Từ khoá", id: r.id, title: r.text, href: `/keywords?q=${encodeURIComponent(r.text)}` });
    if (ctx.has("technical.read")) for (const r of await ctx.q<{ id: string; title: string; url_id: string | null }>("SELECT id, title, url_id FROM technical_issues WHERE project_id = $1 AND lower(title) LIKE $2 LIMIT 5", [project.id, like])) items.push({ type: "Lỗi kỹ thuật", id: r.id, title: r.title, href: r.url_id ? `/technical/urls/${r.url_id}` : "/technical/crawls" });
    if (ctx.has("opportunity.read")) for (const r of await ctx.q<{ id: string; title: string }>("SELECT id, title FROM opportunities WHERE project_id = $1 AND lower(title) LIKE $2 LIMIT 5", [project.id, like])) items.push({ type: "Cơ hội", id: r.id, title: r.title, href: `/opportunities?id=${r.id}` });
    if (ctx.has("publish.read")) for (const r of await ctx.q<{ id: string; title: string }>("SELECT id, title FROM changesets WHERE project_id = $1 AND lower(title) LIKE $2 LIMIT 5", [project.id, like])) items.push({ type: "Changeset", id: r.id, title: r.title, href: `/publishing/${r.id}` });
    return sendOk(reply, { items }, ctx.meta());
  });

  app.get("/api/v1/jobs/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const j = (await ctx.db.system.query<{ id: string; tenant_id: string; queue: string; kind: string; state: string; attempts: number; last_error: string | null; result: unknown; run_after: Date; updated_at: Date }>("SELECT id, tenant_id, queue, kind, state, attempts, last_error, result, run_after, updated_at FROM jobs WHERE id = $1", [id])).rows[0];
    if (!j || j.tenant_id !== ctx.tenant.id) throw new DomainError("NOT_FOUND");
    return sendOk(reply, { id: j.id, queue: j.queue, kind: j.kind, state: j.state, attempts: j.attempts, last_error: j.last_error, result: j.result, run_after: iso(j.run_after), updated_at: iso(j.updated_at) }, ctx.meta());
  });

  app.get("/api/v1/alerts/summary", async (req, reply) => {
    const ctx = req.ctx;
    const project = ctx.project;
    const rows = project ? await ctx.q<{ severity: string; n: number }>("SELECT severity, count(*)::int AS n FROM alerts WHERE project_id = $1 AND status = 'open' GROUP BY severity", [project.id]) : [];
    return sendOk(reply, { counts: Object.fromEntries(rows.map((r) => [r.severity, r.n])) }, ctx.meta());
  });
}
