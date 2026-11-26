/**
 * S24 Lập chỉ mục và sitemap: tách URL discovery, sitemap membership, thông báo đã gửi, kết quả inspection và
 * trạng thái index quan sát. Gửi IndexNow/sitemap chỉ được ghi "received" (đã nhận), không bao giờ là "indexed".
 * URL Inspection là dữ liệu bản trong index tại inspected_at (không phải live test), có quota theo ngày.
 * Google Indexing API chỉ cho JobPosting/BroadcastEvent: trang khác hiện not_eligible kèm lý do.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, ratio } from "@taki/domain";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { siteFromQuery } from "../../lib/scope";
import type { Ctx, SiteInfo } from "../../context";
import { INDEXNOW_DAILY_URL_QUOTA, INSPECTION_DAILY_QUOTA, indexingApiEligibility, localDate, pathOf } from "./g4-common";

interface UrlRow { id: string; normalized_url: string; path: string; title: string | null; page_type: string; http_status: number | null; indexability: string; index_state: string; inspected_at: Date | null; in_sitemap: boolean; last_crawled_at: Date | null; declared_canonical: string | null; google_canonical: string | null; content_id: string | null }
interface InspRow { id: string; url: string; method: string; coverage_state: string; indexing_state: string | null; google_canonical: string | null; user_canonical: string | null; last_crawl_time: Date | null; robots_txt_state: string | null; page_fetch_state: string | null; inspected_at: Date; raw_ref: string | null }
interface SubRow { id: string; method: string; urls: string[]; status: string; response_code: number | null; note: string; submitted_by: string; submitted_at: Date }

async function capability(ctx: Ctx, siteId: string, provider: string, cap: string): Promise<{ ok: boolean; reason: string | null; connection_id: string | null }> {
  const conn = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM connections WHERE site_id = $1 AND provider = $2 ORDER BY created_at, id LIMIT 1", [siteId, provider]))[0];
  if (!conn) return { ok: false, reason: `Website chưa kết nối ${provider === "gsc" ? "Search Console" : provider === "indexnow" ? "IndexNow" : provider}`, connection_id: null };
  if (conn.status !== "connected") return { ok: false, reason: `Kết nối ${provider} đang ${conn.status}`, connection_id: conn.id };
  const c = (await ctx.q<{ status: string }>("SELECT status FROM capability_checks WHERE connection_id = $1 AND capability = $2", [conn.id, cap]))[0];
  if (!c || c.status !== "supported") return { ok: false, reason: `${cap} = ${c?.status ?? "unknown"}: chưa xác minh hỗ trợ`, connection_id: conn.id };
  return { ok: true, reason: null, connection_id: conn.id };
}

async function quotaUsage(ctx: Ctx, siteId: string) {
  const since = new Date(ctx.now().getTime() - 2 * 86_400_000).toISOString();
  const today = localDate(ctx.now(), ctx.tenant.timezone);
  const insp = await ctx.q<{ inspected_at: Date }>("SELECT inspected_at FROM index_observations WHERE site_id = $1 AND method = 'url_inspection_api' AND inspected_at >= $2", [siteId, since]);
  const subs = await ctx.q<{ urls: string[]; submitted_at: Date }>("SELECT urls, submitted_at FROM index_submissions WHERE site_id = $1 AND method = 'indexnow' AND status IN ('queued','received') AND submitted_at >= $2", [siteId, since]);
  const inspectionsUsed = insp.filter((r) => localDate(new Date(r.inspected_at), ctx.tenant.timezone) === today).length;
  const indexnowUsed = subs.filter((r) => localDate(new Date(r.submitted_at), ctx.tenant.timezone) === today).reduce((s, r) => s + r.urls.length, 0);
  return {
    date: today,
    timezone: ctx.tenant.timezone,
    inspection: { used: inspectionsUsed, limit: INSPECTION_DAILY_QUOTA, remaining: Math.max(0, INSPECTION_DAILY_QUOTA - inspectionsUsed), unit: "lần kiểm tra URL/ngày/website (hạn mức minh hoạ)" },
    indexnow: { used: indexnowUsed, limit: INDEXNOW_DAILY_URL_QUOTA, remaining: Math.max(0, INDEXNOW_DAILY_URL_QUOTA - indexnowUsed), unit: "URL/ngày/website (hạn mức nội bộ)" }
  };
}

/** Kết quả URL Inspection minh hoạ, tất định theo trạng thái inventory (live gọi Search Console API). */
function demoInspection(u: UrlRow): { coverage_state: string; indexing_state: string; google_canonical: string | null; robots_txt_state: string; page_fetch_state: string | null; index_state: "indexed" | "not_indexed" | "excluded"; last_crawl_days: number | null } {
  if (u.indexability === "blocked_robots") return { coverage_state: "Blocked by robots.txt", indexing_state: "INDEXING_ALLOWED", google_canonical: null, robots_txt_state: "DISALLOWED", page_fetch_state: null, index_state: "excluded", last_crawl_days: null };
  if ((u.http_status ?? 0) >= 400 || u.indexability === "error") return { coverage_state: `Not found (${u.http_status ?? 404})`, indexing_state: "INDEXING_ALLOWED", google_canonical: null, robots_txt_state: "ALLOWED", page_fetch_state: "NOT_FOUND", index_state: "not_indexed", last_crawl_days: 5 };
  if (u.indexability === "noindex") return { coverage_state: "Excluded by 'noindex' tag", indexing_state: "BLOCKED_BY_META_TAG", google_canonical: null, robots_txt_state: "ALLOWED", page_fetch_state: "SUCCESSFUL", index_state: "excluded", last_crawl_days: 5 };
  if (u.google_canonical && u.declared_canonical && u.google_canonical !== u.declared_canonical) return { coverage_state: "Duplicate, Google chose different canonical than user", indexing_state: "INDEXING_ALLOWED", google_canonical: u.google_canonical, robots_txt_state: "ALLOWED", page_fetch_state: "SUCCESSFUL", index_state: "excluded", last_crawl_days: 6 };
  if (u.http_status === null || !u.last_crawled_at) return { coverage_state: "URL is unknown to Google", indexing_state: "INDEXING_ALLOWED", google_canonical: null, robots_txt_state: "ALLOWED", page_fetch_state: null, index_state: "not_indexed", last_crawl_days: null };
  if (u.index_state === "indexed") return { coverage_state: "Submitted and indexed", indexing_state: "INDEXING_ALLOWED", google_canonical: u.google_canonical ?? u.normalized_url, robots_txt_state: "ALLOWED", page_fetch_state: "SUCCESSFUL", index_state: "indexed", last_crawl_days: 4 };
  return { coverage_state: "Discovered - currently not indexed", indexing_state: "INDEXING_ALLOWED", google_canonical: null, robots_txt_state: "ALLOWED", page_fetch_state: null, index_state: "not_indexed", last_crawl_days: null };
}

const STATUS_LABEL: Record<string, string> = {
  indexed: "Đã quan sát trong index",
  excluded: "Quan sát: bị loại khỏi index",
  not_indexed: "Quan sát: chưa trong index",
  submitted_pending: "Đã gửi, chờ kiểm tra",
  not_inspected: "Chưa kiểm tra"
};

async function loadSiteUrl(ctx: Ctx, site: SiteInfo, urlId: string): Promise<UrlRow> {
  const u = (await ctx.q<UrlRow>("SELECT id, normalized_url, path, title, page_type, http_status, indexability, index_state, inspected_at, in_sitemap, last_crawled_at, declared_canonical, google_canonical, content_id FROM site_urls WHERE id = $1 AND site_id = $2", [urlId, site.id]))[0];
  if (!u) throw new DomainError("NOT_FOUND");
  return u;
}

export async function registerIndexing(app: FastifyInstance) {
  app.get("/api/v1/indexing", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("index.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = req.query as { state?: string; q?: string; cursor?: string; limit?: string };
    const urls = await ctx.q<UrlRow>("SELECT id, normalized_url, path, title, page_type, http_status, indexability, index_state, inspected_at, in_sitemap, last_crawled_at, declared_canonical, google_canonical, content_id FROM site_urls WHERE site_id = $1 ORDER BY path", [site.id]);
    const insp = await ctx.q<InspRow>("SELECT DISTINCT ON (url) id, url, method, coverage_state, indexing_state, google_canonical, user_canonical, last_crawl_time, robots_txt_state, page_fetch_state, inspected_at, raw_ref FROM index_observations WHERE site_id = $1 AND method = 'url_inspection_api' ORDER BY url, inspected_at DESC", [site.id]);
    const subs = await ctx.q<SubRow>("SELECT id, method, urls, status, response_code, note, submitted_by, submitted_at FROM index_submissions WHERE site_id = $1 ORDER BY submitted_at DESC LIMIT 200", [site.id]);
    const sitemaps = await ctx.q<{ id: string; url: string; kind: string; url_count: number; last_generated_at: Date | null; last_submitted_at: Date | null; errors: number; warnings: number; status: string }>("SELECT id, url, kind, url_count, last_generated_at, last_submitted_at, errors, warnings, status FROM sitemaps WHERE site_id = $1 ORDER BY url", [site.id]);
    const sitemapReports = await ctx.q<InspRow>("SELECT id, url, method, coverage_state, indexing_state, google_canonical, user_canonical, last_crawl_time, robots_txt_state, page_fetch_state, inspected_at, raw_ref FROM index_observations WHERE site_id = $1 AND method = 'sitemap_report' ORDER BY inspected_at DESC LIMIT 10", [site.id]);
    const inspByUrl = new Map(insp.map((i) => [i.url, i]));
    const urlSubs = (u: string) => subs.filter((s) => s.method !== "gsc_sitemap_submit" && s.method !== "sitemap_ping" && s.urls.includes(u));
    const rows = urls.map((u) => {
      const i = inspByUrl.get(u.normalized_url) ?? null;
      const last = urlSubs(u.normalized_url)[0] ?? null;
      const submittedAfterInspection = last && last.status === "received" && (!i || new Date(last.submitted_at) > new Date(i.inspected_at));
      const state = submittedAfterInspection ? "submitted_pending" : !i && u.index_state === "unknown" ? "not_inspected" : u.index_state === "unknown" ? "not_inspected" : u.index_state;
      return {
        id: u.id,
        url: u.normalized_url,
        path: u.path,
        title: u.title,
        page_type: u.page_type,
        discovery: { discovered: true, source: u.last_crawled_at ? "crawl" : u.content_id ? "nội dung nội bộ" : "inventory", last_crawled_at: iso(u.last_crawled_at), http_status: u.http_status, indexability: u.indexability },
        in_sitemap: u.in_sitemap,
        last_submission: last ? { id: last.id, method: last.method, status: last.status, submitted_at: iso(last.submitted_at), note: last.note } : null,
        inspection: i ? { id: i.id, method: i.method, coverage_state: i.coverage_state, indexing_state: i.indexing_state, google_canonical: i.google_canonical, user_canonical: i.user_canonical, last_crawl_time: iso(i.last_crawl_time), inspected_at: iso(i.inspected_at), note: "Bản trong index tại thời điểm kiểm tra, không phải live test" } : null,
        index_state: u.index_state,
        observed_at: iso(u.inspected_at),
        state,
        state_label: STATUS_LABEL[state] ?? state,
        indexing_api: indexingApiEligibility(u.page_type)
      };
    });
    const needle = (qs.q ?? "").trim().toLowerCase();
    const filtered = rows.filter((r) => (!qs.state || qs.state === "all" || r.state === qs.state || (qs.state === "in_sitemap" && r.in_sitemap)) && (!needle || r.url.toLowerCase().includes(needle) || (r.title ?? "").toLowerCase().includes(needle)));
    const pg = pageOf(filtered, qs.cursor, Number(qs.limit) || 50, `${p.id}:${JSON.stringify({ site: site.id, state: qs.state ?? "all", q: needle })}`);
    const notified = new Set(subs.filter((s) => s.status === "received" && (s.method === "indexnow" || s.method === "indexing_api")).flatMap((s) => s.urls));
    const indexed = urls.filter((u) => u.index_state === "indexed").length;
    const users = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set(subs.map((s) => s.submitted_by))]]);
    const name = (id: string) => users.rows.find((x) => x.id === id)?.name ?? id;
    const [inspCap, smCap, inCap] = await Promise.all([capability(ctx, site.id, "gsc", "url_inspection.read"), capability(ctx, site.id, "gsc", "sitemaps.submit"), capability(ctx, site.id, "indexnow", "indexnow.submit")]);
    const live = ctx.config.appMode === "live";
    const liveReason = "Chế độ live chưa có adapter gọi API thật cho thao tác này";
    const quota = await quotaUsage(ctx, site.id);
    const lastInspection = insp.reduce<Date | null>((m, i) => (!m || new Date(i.inspected_at) > m ? new Date(i.inspected_at) : m), null);
    const eligibleApi = urls.filter((u) => indexingApiEligibility(u.page_type).eligible).length;
    return sendOk(reply, {
      summary: {
        discovered: urls.length,
        in_sitemap: urls.filter((u) => u.in_sitemap).length,
        notified: urls.filter((u) => notified.has(u.normalized_url)).length,
        inspected: insp.length,
        observed_indexed: indexed,
        observed_excluded: urls.filter((u) => u.index_state === "excluded").length,
        observed_not_indexed: urls.filter((u) => u.index_state === "not_indexed").length,
        unknown: urls.filter((u) => u.index_state === "unknown").length,
        indexed_ratio: ratio(indexed, urls.length, { zero: "Chưa có URL trong inventory" }),
        note: "Mỗi cột là một nguồn độc lập. Đã gửi không có nghĩa đã lập chỉ mục; trạng thái index chỉ đến từ URL Inspection hoặc báo cáo của công cụ tìm kiếm."
      },
      items: pg.items,
      state_counts: rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.state]: (acc[r.state] ?? 0) + 1 }), {}),
      sitemaps: sitemaps.map((s) => {
        const last = subs.find((x) => x.method === "gsc_sitemap_submit" && x.urls.includes(s.url)) ?? null;
        return { ...s, last_generated_at: iso(s.last_generated_at), last_submitted_at: iso(s.last_submitted_at), last_submission: last ? { id: last.id, status: last.status, response_code: last.response_code, submitted_at: iso(last.submitted_at), note: last.note } : null };
      }),
      sitemap_reports: sitemapReports.map((r) => ({ id: r.id, url: r.url, summary: r.coverage_state, observed_at: iso(r.inspected_at) })),
      submissions: subs.slice(0, 50).map((s) => ({ ...s, submitted_at: iso(s.submitted_at), submitted_by_name: name(s.submitted_by), paths: s.urls.map(pathOf), meaning: s.status === "received" ? "Đã nhận, chưa phải đã lập chỉ mục" : s.status === "not_eligible" ? "Không đủ điều kiện, không gửi" : s.status })),
      quota,
      capabilities: {
        inspection: { available: inspCap.ok && !live, reason: live ? liveReason : inspCap.reason },
        sitemap_submit: { available: smCap.ok && !live, reason: live ? liveReason : smCap.reason },
        indexnow: { available: inCap.ok && !live, reason: live ? liveReason : inCap.reason },
        indexing_api: { available: false, eligible_urls: eligibleApi, reason: eligibleApi ? "Có trang đủ điều kiện nhưng chưa nối Indexing API" : "Không có trang JobPosting/BroadcastEvent: Google Indexing API không áp dụng cho website này" }
      },
      can: { submit: ctx.has("index.submit") }
    }, ctx.meta({ site_id: site.id, data_through: lastInspection ? iso(lastInspection)!.slice(0, 10) : null, freshness: lastInspection ? "fresh" : "unknown", completeness: insp.length < urls.length ? "partial" : "complete", warnings: insp.length < urls.length ? [`Mới kiểm tra ${insp.length}/${urls.length} URL bằng URL Inspection; URL chưa kiểm tra không được coi là đã hay chưa index`] : [] }), { page: pg.page });
  });

  app.post("/api/v1/inspections", async (req, reply) =>
    withIdempotency(req, reply, "POST /inspections", async () => {
      const ctx = req.ctx;
      ctx.require("index.submit");
      ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), url_id: z.string().min(1) }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const u = await loadSiteUrl(ctx, site, body.url_id);
      if (ctx.config.appMode === "live") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa nối URL Inspection API thật ở chế độ live");
      const cap = await capability(ctx, site.id, "gsc", "url_inspection.read");
      if (!cap.ok) throw new DomainError("CAPABILITY_UNAVAILABLE", cap.reason ?? "Không kiểm tra được URL");
      const quota = await quotaUsage(ctx, site.id);
      if (quota.inspection.remaining <= 0) throw new DomainError("RATE_LIMITED", `Đã dùng hết ${quota.inspection.limit} lần kiểm tra URL hôm nay (${quota.date}); thử lại sau 0 giờ theo giờ ${ctx.tenant.timezone}`, { context: { limit: quota.inspection.limit, used: quota.inspection.used, date: quota.date } });
      const r = demoInspection(u);
      const id = newId("iob");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO index_observations (id, tenant_id, site_id, url, method, coverage_state, indexing_state, google_canonical, user_canonical, last_crawl_time, robots_txt_state, page_fetch_state, inspected_at, raw_ref) VALUES ($1,$2,$3,$4,'url_inspection_api',$5,$6,$7,$8,$9,$10,$11,$12,$13)",
          [id, ctx.tenant.id, site.id, u.normalized_url, r.coverage_state, r.indexing_state, r.google_canonical, u.declared_canonical, r.last_crawl_days === null ? null : new Date(ctx.now().getTime() - r.last_crawl_days * 86_400_000).toISOString(), r.robots_txt_state, r.page_fetch_state, now, `demo:url_inspection:${id}`]
        );
        await q.query("UPDATE site_urls SET index_state = $2, inspected_at = $3, google_canonical = coalesce($4, google_canonical) WHERE id = $1", [u.id, r.index_state, now, r.google_canonical]);
        await ctx.audit(q, { action: "index.inspection", object_type: "site_url", object_id: u.id, summary: `URL Inspection ${u.path}: ${r.coverage_state} (dữ liệu bản trong index, không phải live test)` });
      });
      return { status: 201, body: { data: { id, url_id: u.id, url: u.normalized_url, method: "url_inspection_api", coverage_state: r.coverage_state, indexing_state: r.indexing_state, google_canonical: r.google_canonical, index_state: r.index_state, inspected_at: now, quota: { ...quota.inspection, used: quota.inspection.used + 1, remaining: quota.inspection.remaining - 1 }, note: "Dữ liệu bản trong index của Google tại thời điểm kiểm tra (minh hoạ); không phải live test và không bảo đảm lập chỉ mục" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/indexnow-submissions", async (req, reply) =>
    withIdempotency(req, reply, "POST /indexnow-submissions", async () => {
      const ctx = req.ctx;
      ctx.require("index.submit");
      ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), url_ids: z.array(z.string().min(1)).min(1).max(100) }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const urls = await ctx.q<UrlRow>("SELECT id, normalized_url, path, title, page_type, http_status, indexability, index_state, inspected_at, in_sitemap, last_crawled_at, declared_canonical, google_canonical, content_id FROM site_urls WHERE site_id = $1 AND id = ANY($2)", [site.id, [...new Set(body.url_ids)]]);
      if (urls.length !== new Set(body.url_ids).size) throw new DomainError("NOT_FOUND", "Có URL không thuộc website đang chọn");
      if (ctx.config.appMode === "live") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa nối IndexNow thật ở chế độ live");
      const cap = await capability(ctx, site.id, "indexnow", "indexnow.submit");
      if (!cap.ok) throw new DomainError("CAPABILITY_UNAVAILABLE", cap.reason ?? "IndexNow chưa sẵn sàng");
      const quota = await quotaUsage(ctx, site.id);
      if (urls.length > quota.indexnow.remaining) throw new DomainError("RATE_LIMITED", `Vượt hạn mức IndexNow hôm nay: còn ${quota.indexnow.remaining}/${quota.indexnow.limit} URL`, { context: { limit: quota.indexnow.limit, used: quota.indexnow.used } });
      const warnings = urls.filter((u) => u.indexability !== "indexable").map((u) => `${u.path}: ${u.indexability} (thông báo thay đổi, không yêu cầu lập chỉ mục)`);
      const id = newId("isub");
      const note = "Minh hoạ: IndexNow trả 202 (đã nhận). Chỉ xác nhận đã nhận thông báo; không có nghĩa công cụ tìm kiếm đã crawl hay lập chỉ mục.";
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO index_submissions (id, tenant_id, site_id, method, urls, status, response_code, note, submitted_by, submitted_at) VALUES ($1,$2,$3,'indexnow',$4,'received',202,$5,$6,$7)", [id, ctx.tenant.id, site.id, urls.map((u) => u.normalized_url), note, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "index.indexnow_submit", object_type: "site", object_id: site.id, summary: `Gửi IndexNow ${urls.length} URL: received (không phải indexed)`, after: { urls: urls.map((u) => u.path) } });
      });
      return { status: 201, body: { data: { id, method: "indexnow", status: "received", response_code: 202, urls: urls.map((u) => u.normalized_url), note, warnings, index_state_changed: false }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/sitemap-submissions", async (req, reply) =>
    withIdempotency(req, reply, "POST /sitemap-submissions", async () => {
      const ctx = req.ctx;
      ctx.require("index.submit");
      ctx.requireProject();
      const body = z.strictObject({ sitemap_id: z.string().min(1) }).parse(req.body ?? {});
      const sm = (await ctx.q<{ id: string; site_id: string; url: string; errors: number }>("SELECT id, site_id, url, errors FROM sitemaps WHERE id = $1", [body.sitemap_id]))[0];
      if (!sm) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(sm.site_id);
      if (ctx.config.appMode === "live") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa nối Search Console sitemaps API thật ở chế độ live");
      const cap = await capability(ctx, site.id, "gsc", "sitemaps.submit");
      if (!cap.ok) throw new DomainError("CAPABILITY_UNAVAILABLE", cap.reason ?? "Không gửi được sitemap");
      const id = newId("isub");
      const now = ctx.nowIso();
      const note = `Minh hoạ: Search Console đã nhận sitemap${sm.errors ? ` (sitemap còn ${sm.errors} lỗi)` : ""}. Đây là xác nhận đã nhận, không phải đã lập chỉ mục.`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO index_submissions (id, tenant_id, site_id, method, urls, status, response_code, note, submitted_by, submitted_at) VALUES ($1,$2,$3,'gsc_sitemap_submit',$4,'received',200,$5,$6,$7)", [id, ctx.tenant.id, site.id, [sm.url], note, ctx.user.id, now]);
        await q.query("UPDATE sitemaps SET last_submitted_at = $2 WHERE id = $1", [sm.id, now]);
        await ctx.audit(q, { action: "index.sitemap_submit", object_type: "sitemap", object_id: sm.id, summary: `Gửi sitemap ${sm.url}: received` });
      });
      return { status: 201, body: { data: { id, method: "gsc_sitemap_submit", status: "received", sitemap_url: sm.url, note }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
