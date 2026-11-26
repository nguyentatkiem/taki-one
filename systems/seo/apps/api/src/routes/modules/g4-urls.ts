/**
 * S23 Chẩn đoán URL chi tiết: identity raw/normalized/fetched/declared canonical/Google canonical lưu riêng,
 * HTTP + redirect chain, indexability, quan sát crawler (không phải trạng thái Google), index observation,
 * hiệu suất lab/field, link vào/ra, issue liên quan, dòng thời gian. Đề xuất sửa canonical/redirect chỉ tạo
 * changeset rủi ro cao qua gateway, không tự sửa trên máy chủ.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { requirementFor, validateStructuredData } from "@taki/domain";
import { createChangeset } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, gatewayCtx, siteFromQuery } from "../../lib/scope";
import { pathOf, rateCwv, requireAny, scopedUrl, userNames } from "./g4-common";

interface SiteUrlRow { id: string; site_id: string; raw_url: string; normalized_url: string; path: string; fetched_url: string | null; http_status: number | null; declared_canonical: string | null; google_canonical: string | null; indexability: string; index_state: string; inspected_at: Date | null; page_type: string; locale: string | null; template: string | null; title: string | null; h1: string | null; meta_description: string | null; word_count: number | null; content_id: string | null; in_sitemap: boolean; inlinks: number | null; outlinks: number | null; clicks_28d: number | null; impressions_28d: number | null; lineage_from_url_id: string | null; url_policy_version: string; last_crawled_at: Date | null }

const zProposal = z.strictObject({
  url_id: z.string().min(1),
  kind: z.enum(["canonical", "redirect"]),
  target_url: z.string().trim().min(1).max(2000),
  status_code: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)]).optional(),
  reason: z.string().trim().min(10).max(1000)
});

async function loadUrl(ctx: Parameters<typeof siteFromQuery>[0], id: string): Promise<SiteUrlRow> {
  const su = (await ctx.q<SiteUrlRow>("SELECT * FROM site_urls WHERE id = $1", [id]))[0];
  if (!su) throw new DomainError("NOT_FOUND");
  await ctx.site(su.site_id); // ngoài dự án → 404, không lộ tên
  return su;
}

export async function registerUrls(app: FastifyInstance) {
  /** Danh sách URL inventory (bộ chọn URL ở S23/S24/S25/S27). */
  app.get("/api/v1/technical/urls", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "technical.read", "index.read");
    ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const q = String((req.query as { q?: string }).q ?? "").trim().toLowerCase();
    const rows = await ctx.q<Pick<SiteUrlRow, "id" | "normalized_url" | "path" | "title" | "http_status" | "indexability" | "index_state" | "page_type" | "template" | "in_sitemap">>(
      "SELECT id, normalized_url, path, title, http_status, indexability, index_state, page_type, template, in_sitemap FROM site_urls WHERE site_id = $1 AND ($2 = '' OR lower(normalized_url) LIKE $3 OR lower(coalesce(title, '')) LIKE $3) ORDER BY path LIMIT 300",
      [site.id, q, `%${q}%`]
    );
    return sendOk(reply, rows, ctx.meta({ site_id: site.id }));
  });

  app.get("/api/v1/technical/urls/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    const p = ctx.requireProject();
    const su = await loadUrl(ctx, (req.params as { id: string }).id);
    const obs = await ctx.q<{ id: string; crawl_run_id: string; url: string; depth: number; status: number | null; blocked_reason: string | null; redirect_chain: { url: string; status: number }[]; headers: Record<string, string | null>; timing_ms: number | null; bytes: number | null; content_hash: string | null; title: string | null; h1: string | null; meta_robots: string | null; canonical: string | null; hreflang: { hreflang: string; href: string }[]; links: string[]; structured_data: string[]; word_count: number | null; injection_flags: string[]; fetched_at: Date; run_state: string; run_mode: string; fetcher: string; render_budget: number; max_urls: number }>(
      "SELECT o.*, r.state AS run_state, r.mode AS run_mode, r.fetcher, r.render_budget, r.max_urls FROM crawl_observations o JOIN crawl_runs r ON r.id = o.crawl_run_id WHERE r.project_id = $1 AND r.site_id = $2 AND o.url = $3 ORDER BY o.fetched_at DESC LIMIT 10",
      [p.id, su.site_id, su.normalized_url]
    );
    const latest = obs[0] ?? null;
    const drafts = await ctx.q<{ visible_facts: Record<string, string | number | null> }>("SELECT visible_facts FROM schema_drafts WHERE site_id = $1 AND url = $2 ORDER BY updated_at DESC LIMIT 1", [su.site_id, su.normalized_url]);
    const visible = drafts[0]?.visible_facts ?? null;
    const sd = (latest?.structured_data ?? []).map((raw) => {
      const v = validateStructuredData(raw, visible ?? {});
      return { raw, type: v.type, syntax: v.syntax, semantic: visible ? v.semantic : { ok: null, mismatches: [], note: "Chưa có dữ kiện hiển thị đã xác nhận để đối chiếu (tạo bản nháp ở màn Schema)" }, eligibility: v.eligibility };
    });
    const inspections = await ctx.q<{ id: string; method: string; coverage_state: string; indexing_state: string | null; google_canonical: string | null; user_canonical: string | null; last_crawl_time: Date | null; robots_txt_state: string | null; page_fetch_state: string | null; inspected_at: Date; raw_ref: string | null }>(
      "SELECT id, method, coverage_state, indexing_state, google_canonical, user_canonical, last_crawl_time, robots_txt_state, page_fetch_state, inspected_at, raw_ref FROM index_observations WHERE site_id = $1 AND url = $2 ORDER BY inspected_at DESC LIMIT 10",
      [su.site_id, su.normalized_url]
    );
    const perf = await ctx.q<{ id: string; scope: string; device: string; kind: string; source: string; lcp_ms: number | null; inp_ms: number | null; cls: string | null; ttfb_ms: number | null; perf_score: number | null; field_window: string | null; sample_available: boolean; threshold_version: string; environment: string | null; measured_at: Date }>(
      "SELECT id, scope, device, kind, source, lcp_ms, inp_ms, cls::text AS cls, ttfb_ms, perf_score, field_window, sample_available, threshold_version, environment, measured_at FROM performance_runs WHERE site_id = $1 AND url = $2 AND scope = 'url' ORDER BY measured_at DESC LIMIT 12",
      [su.site_id, su.normalized_url]
    );
    const inventory = await ctx.q<{ id: string; normalized_url: string; path: string; title: string | null; http_status: number | null; indexability: string }>("SELECT id, normalized_url, path, title, http_status, indexability FROM site_urls WHERE site_id = $1", [su.site_id]);
    const byUrl = new Map(inventory.map((u) => [u.normalized_url, u]));
    const lastFull = (await ctx.q<{ id: string; finished_at: Date | null }>("SELECT id, finished_at FROM crawl_runs WHERE project_id = $1 AND site_id = $2 AND state = 'completed' AND max_urls > 1 ORDER BY finished_at DESC NULLS LAST LIMIT 1", [p.id, su.site_id]))[0] ?? null;
    const inSources = lastFull ? await ctx.q<{ url: string }>("SELECT DISTINCT url FROM crawl_observations WHERE crawl_run_id = $1 AND links @> $2::jsonb", [lastFull.id, JSON.stringify([su.normalized_url])]) : [];
    const inlinks = inSources.map((r) => ({ url: r.url, path: pathOf(r.url), url_id: byUrl.get(r.url)?.id ?? null, title: byUrl.get(r.url)?.title ?? null }));
    const outlinks = [...new Set(latest?.links ?? [])].map((l) => {
      const t = byUrl.get(l);
      let host = "";
      try {
        host = new URL(l).hostname;
      } catch {
        host = "";
      }
      return { url: l, path: pathOf(l), internal: host === new URL(su.normalized_url).hostname, url_id: t?.id ?? null, http_status: t?.http_status ?? null, indexability: t?.indexability ?? null };
    });
    const issues = await ctx.q<{ id: string; category: string; issue_type: string; title: string; severity: string; status: string; confidence: string; evidence: unknown; remediation: string; verify_method: string; observed_at: Date; version: number }>(
      "SELECT id, category, issue_type, title, severity, status, confidence, evidence, remediation, verify_method, observed_at, version FROM technical_issues WHERE project_id = $1 AND site_id = $2 AND (url_id = $3 OR url = $4) ORDER BY observed_at DESC",
      [p.id, su.site_id, su.id, su.normalized_url]
    );
    const changesets = await ctx.q<{ id: string; operation: string; title: string; risk: string; status: string; created_at: Date; created_by: string }>(
      "SELECT id, operation, title, risk, status, created_at, created_by FROM changesets WHERE project_id = $1 AND site_id = $2 AND scope_urls @> $3::jsonb ORDER BY created_at DESC LIMIT 20",
      [p.id, su.site_id, JSON.stringify([su.normalized_url])]
    );
    const submissions = await ctx.q<{ id: string; method: string; status: string; note: string; submitted_at: Date }>("SELECT id, method, status, note, submitted_at FROM index_submissions WHERE site_id = $1 AND $2 = ANY(urls) ORDER BY submitted_at DESC LIMIT 10", [su.site_id, su.normalized_url]);
    const rechecks = await ctx.q<{ id: string; state: string; job_id: string | null; created_at: Date; finished_at: Date | null }>("SELECT id, state, job_id, created_at, finished_at FROM crawl_runs WHERE project_id = $1 AND site_id = $2 AND max_urls = 1 AND $3 = ANY(seeds) ORDER BY created_at DESC LIMIT 5", [p.id, su.site_id, su.normalized_url]);
    const names = await userNames(ctx, changesets.map((c) => c.created_by));
    const lineage = su.lineage_from_url_id ? (await ctx.q<{ id: string; normalized_url: string }>("SELECT id, normalized_url FROM site_urls WHERE id = $1", [su.lineage_from_url_id]))[0] ?? null : null;

    const latestInspection = inspections.find((i) => i.method === "url_inspection_api") ?? null;
    const declared = latest?.canonical ?? su.declared_canonical;
    const google = latestInspection?.google_canonical ?? su.google_canonical;
    const checks = [
      { key: "response", label: "Response", crawler: latest ? (latest.blocked_reason ? `Không fetch: ${latest.blocked_reason}` : latest.redirect_chain.length ? `Redirect ${latest.redirect_chain.length} bước → HTTP ${latest.status}` : `HTTP ${latest.status ?? "N/A"}`) : "Chưa có quan sát crawler", google: latestInspection?.page_fetch_state ?? null, status: !latest ? "unknown" : latest.blocked_reason || (latest.status ?? 0) >= 400 ? "fail" : latest.redirect_chain.length ? "warn" : "pass" },
      { key: "robots", label: "Robots / meta robots", crawler: latest ? (latest.blocked_reason === "robots.txt Disallow" ? "robots.txt Disallow" : latest.meta_robots ?? "Không có meta robots (mặc định cho phép)") : "Chưa có quan sát", google: latestInspection?.robots_txt_state ?? null, status: !latest ? "unknown" : latest.meta_robots?.includes("noindex") || latest.blocked_reason ? "warn" : "pass" },
      { key: "canonical", label: "Canonical", crawler: declared ?? "Không khai báo", google: google ?? null, status: !declared ? "warn" : google && google !== declared ? "fail" : declared !== su.normalized_url ? "warn" : "pass" },
      { key: "indexability", label: "Indexability (theo crawler)", crawler: su.indexability, google: latestInspection ? latestInspection.coverage_state : null, status: su.indexability === "indexable" ? "pass" : su.indexability === "unknown" ? "unknown" : "warn" }
    ];
    const timeline = [
      ...obs.map((o) => ({ at: iso(o.fetched_at)!, kind: "crawl", title: o.blocked_reason ? `Crawler bỏ qua: ${o.blocked_reason}` : `Crawler quan sát HTTP ${o.status ?? "N/A"}${o.redirect_chain.length ? ` sau ${o.redirect_chain.length} redirect` : ""}`, detail: `Lần crawl ${o.crawl_run_id} (${o.run_state}${o.max_urls === 1 ? ", kiểm tra lại 1 URL" : ""})`, ref: o.crawl_run_id })),
      ...inspections.map((i) => ({ at: iso(i.inspected_at)!, kind: "index", title: `${i.method === "url_inspection_api" ? "URL Inspection" : i.method}: ${i.coverage_state}`, detail: i.google_canonical ? `Google chọn canonical ${i.google_canonical}` : "Không có canonical do Google chọn", ref: i.id })),
      ...issues.map((i) => ({ at: iso(i.observed_at)!, kind: "issue", title: `Issue: ${i.title}`, detail: `${i.severity} · ${i.status}`, ref: i.id })),
      ...changesets.map((c) => ({ at: iso(c.created_at)!, kind: "changeset", title: `Changeset ${c.operation}: ${c.title}`, detail: `${c.status} · rủi ro ${c.risk} · ${names.get(c.created_by) ?? c.created_by}`, ref: c.id })),
      ...submissions.map((s) => ({ at: iso(s.submitted_at)!, kind: "submission", title: `Gửi ${s.method}: ${s.status}`, detail: s.note, ref: s.id }))
    ].sort((a, b) => b.at.localeCompare(a.at));
    const field = perf.filter((x) => x.kind === "field");
    const lab = perf.filter((x) => x.kind === "lab");
    const fmtPerf = (x: (typeof perf)[number]) => ({ ...x, cls: x.cls === null ? null : Number(x.cls), measured_at: iso(x.measured_at), ratings: { lcp: rateCwv("lcp_ms", x.lcp_ms), inp: rateCwv("inp_ms", x.inp_ms), cls: rateCwv("cls", x.cls === null ? null : Number(x.cls)) }, reason_null: x.sample_available ? null : "Không đủ mẫu CrUX trong cửa sổ 28 ngày (N/A, không phải 0)" });
    const live = ctx.config.appMode === "live" && ctx.config.live.crawl;
    const site = await ctx.site(su.site_id);
    return sendOk(reply, {
      url: { ...su, inspected_at: iso(su.inspected_at), last_crawled_at: iso(su.last_crawled_at) },
      site: { id: site.id, domain: site.domain, allowed_hosts: site.allowed_hosts },
      identity: {
        raw_url: su.raw_url,
        normalized_url: su.normalized_url,
        fetched_url: su.fetched_url,
        declared_canonical: declared,
        google_canonical: google,
        google_canonical_source: latestInspection ? `URL Inspection ${iso(latestInspection.inspected_at)}` : su.google_canonical ? "Bản ghi inventory (không rõ lần kiểm tra)" : null,
        canonical_match: declared && google ? declared === google : null,
        url_policy_version: su.url_policy_version,
        lineage_from: lineage
      },
      latest_observation: latest ? { ...latest, fetched_at: iso(latest.fetched_at), structured_data: sd, render: { available: false, reason: latest.render_budget > 0 ? "Render budget đã cấp nhưng sandbox render chưa bật: chỉ có HTML thô" : "Lần crawl không dùng render budget: chỉ có HTML thô" } } : null,
      observations: obs.map((o) => ({ id: o.id, crawl_run_id: o.crawl_run_id, run_state: o.run_state, status: o.status, blocked_reason: o.blocked_reason, redirect_hops: o.redirect_chain.length, title: o.title, canonical: o.canonical, meta_robots: o.meta_robots, content_hash: o.content_hash, fetched_at: iso(o.fetched_at), recheck: o.max_urls === 1 })),
      inspections: inspections.map((i) => ({ ...i, last_crawl_time: iso(i.last_crawl_time), inspected_at: iso(i.inspected_at), note: i.method === "url_inspection_api" ? "Dữ liệu bản trong index của Google tại thời điểm kiểm tra; không phải kiểm tra trực tiếp (live test)" : null })),
      performance: { field: field.map(fmtPerf), lab: lab.map(fmtPerf) },
      links: { inlinks, outlinks, source_run_id: lastFull?.id ?? null, inventory_inlinks: su.inlinks, inventory_outlinks: su.outlinks },
      issues: issues.map((i) => ({ ...i, observed_at: iso(i.observed_at) })),
      changesets: changesets.map((c) => ({ ...c, created_at: iso(c.created_at), created_by_name: names.get(c.created_by) ?? c.created_by })),
      submissions: submissions.map((s) => ({ ...s, submitted_at: iso(s.submitted_at) })),
      rechecks: rechecks.map((r) => ({ ...r, created_at: iso(r.created_at), finished_at: iso(r.finished_at) })),
      checks,
      timeline,
      approval_hint: { canonical: requirementFor("high", { twoPersonForCritical: ctx.tenant.two_person_rule }), redirect: requirementFor("high", { twoPersonForCritical: ctx.tenant.two_person_rule }) },
      capabilities: { recheck: ctx.has("technical.run"), propose: ctx.has("publish.request"), fetcher: live ? "http" : "fixture", live_http_reason: live ? null : "Chưa bật LIVE_CRAWL_ENABLED: kiểm tra lại dùng site minh hoạ" }
    }, ctx.meta({ site_id: su.site_id, data_through: latest ? iso(latest.fetched_at)!.slice(0, 10) : null, freshness: latest ? "fresh" : "unknown", completeness: latest ? "complete" : "unknown", warnings: ["Quan sát crawler là kết quả kỹ thuật tại thời điểm fetch, khác trạng thái Google đã lập chỉ mục"] }));
  });

  /** Đề xuất sửa canonical/redirect từ S23: tạo changeset rủi ro cao, không tự áp dụng. */
  app.post("/api/v1/technical-proposals", async (req, reply) =>
    withIdempotency(req, reply, "POST /technical-proposals", async () => {
      const ctx = req.ctx;
      ctx.require("technical.read", "publish.request");
      const body = zProposal.parse(req.body ?? {});
      const su = await loadUrl(ctx, body.url_id);
      const site = await ctx.site(su.site_id);
      const target = scopedUrl(site, body.target_url);
      if (target === su.normalized_url) throw new DomainError("VALIDATION_FAILED", "Đích trùng chính URL này", { fieldErrors: { target_url: "Chọn URL khác URL đang chẩn đoán" } });
      const known = (await ctx.q<{ id: string; http_status: number | null; indexability: string; declared_canonical: string | null }>("SELECT id, http_status, indexability, declared_canonical FROM site_urls WHERE site_id = $1 AND normalized_url = $2", [site.id, target]))[0];
      const warnings: string[] = [];
      if (known) {
        if ((known.http_status ?? 0) >= 400 || known.indexability === "error") throw new DomainError("HARD_BLOCKER", `Đích ${pathOf(target)} đang trả lỗi HTTP ${known.http_status ?? "?"}`, { context: { target } });
        if (["noindex", "redirect", "blocked_robots"].includes(known.indexability)) throw new DomainError("HARD_BLOCKER", `Đích ${pathOf(target)} đang ${known.indexability}: không phải URL chuẩn hợp lệ`, { context: { target } });
        if (known.declared_canonical && known.declared_canonical !== target) warnings.push(`Đích tự khai báo canonical sang ${known.declared_canonical}`);
      } else warnings.push("Đích chưa có trong inventory: cần crawl xác minh trước khi duyệt");
      const operation = body.kind === "canonical" ? "canonical.patch" : "redirect.patch";
      const after = body.kind === "canonical"
        ? { url: su.normalized_url, canonical: target, reason: body.reason, warnings }
        : { rules: [{ source: su.normalized_url, target, status_code: body.status_code ?? 301 }], reason: body.reason, warnings };
      const c = await ctx.tx(async (q) => {
        const cs = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: site.id,
          operation,
          title: body.kind === "canonical" ? `Sửa canonical ${su.path} → ${pathOf(target)}` : `Redirect ${body.status_code ?? 301} ${su.path} → ${pathOf(target)}`,
          target_ids: [su.id],
          scope_urls: [su.normalized_url],
          before_snapshot: { declared_canonical: su.declared_canonical, google_canonical: su.google_canonical, http_status: su.http_status, indexability: su.indexability },
          after_payload: after,
          mode: "execute"
        });
        await ctx.audit(q, { action: "technical.proposal", object_type: "site_url", object_id: su.id, summary: `Đề xuất ${operation} cho ${su.path} (changeset ${cs.id}, rủi ro ${cs.risk}); chưa áp dụng`, after });
        return cs;
      });
      return { status: 201, body: { data: { changeset_id: c.id, operation, risk: c.risk, status: c.status, approval_requirement: requirementFor(c.risk, { twoPersonForCritical: ctx.tenant.two_person_rule }), warnings, href: `/publishing/${c.id}`, note: "Chỉ tạo changeset; thay đổi chưa áp dụng lên website cho tới khi preflight, duyệt và thực thi qua gateway" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
