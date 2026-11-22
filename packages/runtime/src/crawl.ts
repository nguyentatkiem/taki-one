/**
 * Crawler (docs/01_product.md mục 14): seed sitemap/URL, allowlist host, exclude, robots.txt, giới hạn URL/byte/thời gian,
 * độ sâu, tạm dừng/huỷ giữa chừng (huỷ không xoá observation đã thu, T068), SSRF guard qua fetcher.
 * Sau khi crawl: phát hiện issue có bằng chứng, severity theo impact/scope/confidence, upsert theo fingerprint.
 */
import { demoAcademySite, FixtureSiteFetcher, GuardedHttpFetcher, type Fetcher, type FetchResult } from "@taki/connectors";
import { detectPromptInjection, newId, normalizeUrl, validateHreflang, validateStructuredData } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { assertJobScope, writeAudit, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "./common";

export interface ParsedPage { title: string | null; h1: string | null; description: string | null; robots: string | null; canonical: string | null; hreflang: { hreflang: string; href: string }[]; links: string[]; jsonld: string[]; text: string; wordCount: number }

const attr = (tag: string, name: string) => tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1] ?? tag.match(new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i"))?.[1] ?? null;

export function parseHtml(html: string, base: string): ParsedPage {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? null;
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() ?? null;
  let description: string | null = null;
  let robots: string | null = null;
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const n = (attr(m[0], "name") ?? "").toLowerCase();
    if (n === "description") description = attr(m[0], "content");
    if (n === "robots") robots = attr(m[0], "content");
  }
  let canonical: string | null = null;
  const hreflang: { hreflang: string; href: string }[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attr(m[0], "rel") ?? "").toLowerCase();
    const href = attr(m[0], "href");
    if (!href) continue;
    if (rel === "canonical") canonical = new URL(href, base).toString();
    if (rel === "alternate" && attr(m[0], "hreflang")) hreflang.push({ hreflang: attr(m[0], "hreflang")!, href: new URL(href, base).toString() });
  }
  const links = [...html.matchAll(/<a\b[^>]*href\s*=\s*"([^"#]+)"/gi)].map((m) => {
    try {
      return new URL(m[1], base).toString();
    } catch {
      return null;
    }
  }).filter((x): x is string => Boolean(x));
  const jsonld = [...html.matchAll(/<script[^>]*type\s*=\s*"application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim());
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { title, h1, description, robots, canonical, hreflang, links, jsonld, text, wordCount: text ? text.split(" ").length : 0 };
}

/** robots.txt nhóm User-agent: * (đủ cho kiểm toán; không thay thế thư viện đầy đủ). */
export function parseRobots(txt: string): { disallow: string[]; sitemaps: string[] } {
  const disallow: string[] = [];
  const sitemaps: string[] = [];
  let applies = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const [k, ...rest] = line.split(":");
    const v = rest.join(":").trim();
    const key = k.trim().toLowerCase();
    if (key === "user-agent") applies = v === "*";
    else if (key === "disallow" && applies && v) disallow.push(v);
    else if (key === "sitemap") sitemaps.push(v);
  }
  return { disallow, sitemaps };
}

function fetcherFor(deps: RuntimeDeps, kind: string, domain: string): Fetcher | null {
  if (kind === "http") return deps.appMode === "live" && deps.live.crawl ? new GuardedHttpFetcher() : null;
  return new FixtureSiteFetcher(domain === "demo.taki.vn" ? demoAcademySite(domain) : {
    [`https://${domain}/robots.txt`]: { status: 200, html: "User-agent: *\nDisallow:\n" },
    [`https://${domain}/`]: { status: 200, html: `<html><head><title>${domain}</title><link rel="canonical" href="https://${domain}/"></head><body><h1>${domain}</h1></body></html>` }
  });
}

interface RunRow { id: string; project_id: string; site_id: string; mode: string; fetcher: string; seeds: string[]; allowed_hosts: string[]; excluded_paths: string[]; max_urls: number; max_depth: number; requests_per_second: number; byte_budget: string | number; time_budget_s: number; state: string; frontier: { url: string; depth: number }[] }

export async function handleCrawlJob(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const runId = String(job.payload.crawl_run_id ?? "");
  if (!(await assertJobScope(deps, job, "crawl_runs", runId))) return { state: "invalid_scope", error: "Job không khớp tenant với crawl run" };
  const tq = <T extends Record<string, any>>(sql: string, p?: unknown[]) => deps.db.tq<T>(job.tenant_id, sql, p);
  const run = (await tq<RunRow>("SELECT id, project_id, site_id, mode, fetcher, seeds, allowed_hosts, excluded_paths, max_urls, max_depth, requests_per_second::float AS requests_per_second, byte_budget, time_budget_s, state, frontier FROM crawl_runs WHERE id = $1", [runId]))[0];
  if (!["planned", "running"].includes(run.state)) return { state: "done", result: { skipped: run.state } };
  const site = (await tq<{ domain: string }>("SELECT domain FROM sites WHERE id = $1", [run.site_id]))[0];
  const fetcher = fetcherFor(deps, run.fetcher, site.domain);
  const startedAt = deps.clock.nowIso();
  if (!fetcher) {
    await tq("UPDATE crawl_runs SET state = 'failed', finished_at = $2 WHERE id = $1", [run.id, startedAt]);
    return { state: "failed", error: "CAPABILITY_UNAVAILABLE: crawl HTTP live chưa bật (LIVE_CRAWL_ENABLED)" };
  }
  await tq("UPDATE crawl_runs SET state = 'running', started_at = coalesce(started_at, $2) WHERE id = $1", [run.id, startedAt]);
  const opts = { maxBytes: 5 * 1024 * 1024, timeoutMs: 15_000, allowedHosts: run.allowed_hosts };
  const byteBudget = Number(run.byte_budget);
  const t0 = Date.now();

  // robots.txt
  const robotsRes = await fetcher.fetch(`https://${site.domain}/robots.txt`, opts);
  const robots = robotsRes.status === 200 ? parseRobots(robotsRes.body) : { disallow: [], sitemaps: [] };
  const queue: { url: string; depth: number }[] = run.frontier?.length ? [...run.frontier] : [];
  const seen = new Set<string>();
  if (!queue.length) {
    for (const s of run.seeds) {
      if (s.endsWith(".xml")) {
        const sm = await fetcher.fetch(s, opts);
        for (const m of sm.body.matchAll(/<loc>([^<]+)<\/loc>/g)) queue.push({ url: m[1].trim(), depth: 1 });
      } else queue.push({ url: s, depth: 0 });
    }
  }
  const sitemapUrls = new Set<string>();
  for (const s of [...run.seeds.filter((x) => x.endsWith(".xml")), ...robots.sitemaps]) {
    const sm = await fetcher.fetch(s, opts);
    for (const m of sm.body.matchAll(/<loc>([^<]+)<\/loc>/g)) sitemapUrls.add(m[1].trim());
  }
  let fetched = 0;
  let blocked = 0;
  let bytes = 0;
  let partial = false;
  const pages: { url: string; res: FetchResult; parsed: ParsedPage | null; depth: number }[] = [];

  while (queue.length) {
    if (fetched >= run.max_urls || bytes >= byteBudget || (Date.now() - t0) / 1000 > run.time_budget_s) {
      partial = true;
      break;
    }
    if (fetched % 5 === 0) {
      const st = (await tq<{ state: string }>("SELECT state FROM crawl_runs WHERE id = $1", [run.id]))[0].state;
      if (st === "pausing" || st === "cancelled") {
        await tq("UPDATE crawl_runs SET state = $2, frontier = $3, partial = true, urls_fetched = urls_fetched + $4, urls_blocked = urls_blocked + $5, bytes_fetched = bytes_fetched + $6 WHERE id = $1", [run.id, st === "pausing" ? "paused" : "cancelled", JSON.stringify(st === "pausing" ? queue : []), fetched, blocked, bytes]);
        await persistPages(deps, job, run, pages, sitemapUrls, false);
        return { state: "done", result: { stopped: st } };
      }
    }
    const next = queue.shift()!;
    let norm: string;
    try {
      norm = normalizeUrl(next.url).normalized;
    } catch {
      continue;
    }
    if (seen.has(norm)) continue;
    seen.add(norm);
    const path = new URL(norm).pathname;
    if (robots.disallow.some((d) => path.startsWith(d)) || run.excluded_paths.some((e) => path.startsWith(e))) {
      blocked++;
      pages.push({ url: norm, res: { url: norm, final_url: norm, status: null, headers: {}, body: "", bytes: 0, timing_ms: 0, redirect_chain: [], blocked_reason: robots.disallow.some((d) => path.startsWith(d)) ? "robots.txt Disallow" : "Nằm trong exclude của lần crawl" }, parsed: null, depth: next.depth });
      continue;
    }
    const res = await fetcher.fetch(norm, opts);
    if (res.blocked_reason) {
      blocked++;
      pages.push({ url: norm, res, parsed: null, depth: next.depth });
      continue;
    }
    fetched++;
    bytes += res.bytes;
    const parsed = res.status === 200 && (res.headers["content-type"] ?? "").includes("html") ? parseHtml(res.body, res.final_url) : null;
    pages.push({ url: norm, res, parsed, depth: next.depth });
    if (parsed && next.depth < run.max_depth) for (const l of parsed.links) {
      try {
        if (run.allowed_hosts.includes(new URL(l).hostname)) queue.push({ url: l, depth: next.depth + 1 });
      } catch {
        /* bỏ link lỗi */
      }
    }
  }
  // Chỉ crawl đầy đủ (không chạm giới hạn, nhiều hơn 1 URL) mới đủ căn cứ cập nhật inlinks và phát hiện trang mồ côi
  const complete = !partial && run.max_urls > 1 && fetched > 1;
  const issues = await persistPages(deps, job, run, pages, sitemapUrls, complete);
  const now = deps.clock.nowIso();
  await deps.db.tenantTx(job.tenant_id, async (q) => {
    await q.query("UPDATE crawl_runs SET state = 'completed', partial = $2, urls_discovered = $3, urls_fetched = urls_fetched + $4, urls_blocked = urls_blocked + $5, bytes_fetched = bytes_fetched + $6, issues_found = $7, frontier = '[]'::jsonb, finished_at = $8, version = version + 1 WHERE id = $1", [run.id, partial, seen.size + queue.length, fetched, blocked, bytes, issues, now]);
    await writeAudit(q, { tenant_id: job.tenant_id, project_id: run.project_id, actor_id: "worker-crawl", actor_type: "system", action: "crawl.completed", object_type: "crawl_run", object_id: run.id, summary: `Crawl xong ${fetched} URL, chặn ${blocked}, ${issues} issue${partial ? " (một phần: chạm giới hạn)" : ""}`, trace_id: job.correlation_id, at: now });
  });
  return { state: "done", result: { fetched, blocked, issues, partial } };
}

async function persistPages(deps: RuntimeDeps, job: ClaimedJob, run: RunRow, pages: { url: string; res: FetchResult; parsed: ParsedPage | null; depth: number }[], sitemapUrls: Set<string>, complete: boolean): Promise<number> {
  const now = deps.clock.nowIso();
  return deps.db.tenantTx(job.tenant_id, async (q) => {
    const inlinks = new Map<string, number>();
    for (const p of pages) for (const l of p.parsed?.links ?? []) inlinks.set(l, (inlinks.get(l) ?? 0) + 1);
    for (const p of pages) {
      const inj = p.parsed ? detectPromptInjection(p.parsed.text) : [];
      await q.query(
        `INSERT INTO crawl_observations (id, tenant_id, crawl_run_id, url, depth, status, blocked_reason, redirect_chain, headers, timing_ms, bytes, content_hash, title, h1, meta_robots, canonical, hreflang, links, structured_data, word_count, injection_flags, fetched_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
        [newId("obs"), job.tenant_id, run.id, p.url, p.depth, p.res.status, p.res.blocked_reason, JSON.stringify(p.res.redirect_chain), JSON.stringify({ "content-type": p.res.headers["content-type"] ?? null }), p.res.timing_ms, p.res.bytes, p.res.body ? `sha256:${sha256(p.res.body)}` : null, p.parsed?.title ?? null, p.parsed?.h1 ?? null, p.parsed?.robots ?? null, p.parsed?.canonical ?? null, JSON.stringify(p.parsed?.hreflang ?? []), JSON.stringify((p.parsed?.links ?? []).slice(0, 200)), JSON.stringify(p.parsed?.jsonld ?? []), p.parsed?.wordCount ?? null, inj, now]
      );
      if (p.res.status !== null) {
        const path = new URL(p.url).pathname + new URL(p.url).search;
        const indexability = p.res.redirect_chain.length ? "redirect" : p.res.status >= 400 ? "error" : p.parsed?.robots?.includes("noindex") ? "noindex" : "indexable";
        await q.query(
          `INSERT INTO site_urls (id, tenant_id, site_id, raw_url, normalized_url, path, fetched_url, http_status, declared_canonical, indexability, title, h1, meta_description, word_count, in_sitemap, inlinks, outlinks, last_crawled_at)
           VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
           ON CONFLICT (tenant_id, site_id, normalized_url) DO UPDATE SET fetched_url = EXCLUDED.fetched_url, http_status = EXCLUDED.http_status, declared_canonical = EXCLUDED.declared_canonical, indexability = EXCLUDED.indexability, title = coalesce(EXCLUDED.title, site_urls.title), h1 = EXCLUDED.h1, meta_description = EXCLUDED.meta_description, word_count = EXCLUDED.word_count, in_sitemap = CASE WHEN $18 THEN EXCLUDED.in_sitemap ELSE site_urls.in_sitemap END, inlinks = CASE WHEN $18 THEN EXCLUDED.inlinks ELSE site_urls.inlinks END, outlinks = EXCLUDED.outlinks, last_crawled_at = EXCLUDED.last_crawled_at`,
          [newId("url"), job.tenant_id, run.site_id, p.url, path, p.res.final_url, p.res.redirect_chain.length ? p.res.redirect_chain[0].status : p.res.status, p.parsed?.canonical ?? null, indexability, p.parsed?.title ?? null, p.parsed?.h1 ?? null, p.parsed?.description ?? null, p.parsed?.wordCount ?? null, sitemapUrls.has(p.url), complete ? inlinks.get(p.url) ?? 0 : null, p.parsed?.links.length ?? 0, now, complete]
        );
      }
    }
    // Phát hiện issue
    type Found = { category: string; issue_type: string; title: string; severity: string; url: string | null; evidence: Record<string, unknown>; remediation: string; verify: string; confidence?: string; scope?: number };
    const found: Found[] = [];
    const titles = new Map<string, string[]>();
    for (const p of pages) {
      const r = p.res;
      if (r.blocked_reason?.startsWith("SCOPE_UNSAFE") || (r.blocked_reason && r.blocked_reason.includes("allowlist"))) continue;
      if (r.status !== null && r.status >= 400 && sitemapUrls.has(p.url)) found.push({ category: "status", issue_type: "sitemap_url_404", title: `URL trong sitemap trả ${r.status}`, severity: "high", url: p.url, evidence: { http_status: r.status, in_sitemap: true }, remediation: "Bỏ khỏi sitemap hoặc redirect tới trang phù hợp (cần duyệt redirect).", verify: "Crawl lại URL và sitemap" });
      if (r.redirect_chain.length > 1) found.push({ category: "redirect", issue_type: "redirect_chain", title: `Chuỗi redirect ${r.redirect_chain.length} bước`, severity: "medium", url: p.url, evidence: { chain: r.redirect_chain.map((x) => `${x.status} ${x.url}`), final: r.final_url }, remediation: "Trỏ thẳng tới đích cuối.", verify: "Kiểm tra chain = 1 bước" });
      if (!p.parsed) continue;
      if (p.parsed.robots?.includes("noindex") && sitemapUrls.has(p.url)) found.push({ category: "robots", issue_type: "noindex_in_sitemap", title: "Trang noindex vẫn nằm trong sitemap", severity: "low", url: p.url, evidence: { meta_robots: p.parsed.robots }, remediation: "Bỏ trang khỏi sitemap.", verify: "Kiểm tra sitemap mới" });
      if (p.parsed.canonical && p.parsed.canonical !== p.url && !p.parsed.robots?.includes("noindex")) found.push({ category: "canonical", issue_type: "canonical_points_elsewhere", title: "Canonical trỏ sang URL khác", severity: "medium", url: p.url, evidence: { canonical: p.parsed.canonical }, remediation: "Xác nhận đây là chủ ý; nếu không, sửa canonical tự tham chiếu.", verify: "URL Inspection sau khi Google crawl lại", confidence: "medium" });
      if (!p.parsed.title) found.push({ category: "title", issue_type: "missing_title", title: "Thiếu thẻ title", severity: "medium", url: p.url, evidence: {}, remediation: "Thêm tiêu đề mô tả đúng nội dung.", verify: "Crawl lại" });
      else titles.set(p.parsed.title, [...(titles.get(p.parsed.title) ?? []), p.url]);
      for (const j of p.parsed.jsonld) {
        const v = validateStructuredData(j, {});
        if (!v.syntax.ok) found.push({ category: "structured_data", issue_type: "missing_required_property", title: `Schema ${v.type ?? "?"} chưa hợp lệ`, severity: "medium", url: p.url, evidence: { errors: v.syntax.errors }, remediation: "Bổ sung thuộc tính bắt buộc từ dữ kiện hiển thị trên trang.", verify: "Validate syntax + semantic; eligibility không bảo đảm rich result" });
      }
      const inj = detectPromptInjection(p.parsed.text);
      if (inj.length) found.push({ category: "content_duplicate", issue_type: "untrusted_instruction_in_content", title: "Trang chứa câu lệnh nhắm vào AI", severity: "info", url: p.url, evidence: { patterns: inj }, remediation: "Giữ như dữ liệu, không thực thi.", verify: "Không áp dụng" });
      if (complete && sitemapUrls.has(p.url) && (inlinks.get(p.url) ?? 0) === 0 && new URL(p.url).pathname !== "/") found.push({ category: "internal_links", issue_type: "orphan_page", title: "Trang mồ côi trong sitemap", severity: "medium", url: p.url, evidence: { inlinks: 0, in_sitemap: true }, remediation: "Thêm link ngữ cảnh từ trang liên quan.", verify: "Crawl lại: inlinks > 0" });
    }
    for (const [title, urls] of titles) if (urls.length > 1) found.push({ category: "title", issue_type: "duplicate_title", title: `Tiêu đề trùng: "${title}"`, severity: "medium", url: urls[0], evidence: { urls }, remediation: "Viết lại tiêu đề hoặc gộp nội dung.", verify: "Crawl lại tiêu đề", scope: urls.length });
    const hreflangPages = pages.filter((p) => p.parsed?.hreflang.length).map((p) => ({ url: p.url, locale: "", status: p.res.status ?? 0, canonical: p.parsed!.canonical, alternates: p.parsed!.hreflang }));
    const allForHreflang = [...hreflangPages, ...pages.filter((p) => p.parsed && !p.parsed.hreflang.length).map((p) => ({ url: p.url, locale: "", status: p.res.status ?? 0, canonical: p.parsed!.canonical, alternates: [] as { hreflang: string; href: string }[] }))];
    for (const h of validateHreflang(allForHreflang).filter((x) => x.severity !== "low")) found.push({ category: "hreflang", issue_type: "hreflang_issue", title: h.issue, severity: h.severity, url: h.url, evidence: {}, remediation: "Bảo đảm cặp locale trỏ qua lại và tự tham chiếu.", verify: "Crawl lại cặp locale" });

    let n = 0;
    for (const f of found) {
      const fingerprint = sha256(`${f.issue_type}:${f.url ?? ""}`).slice(0, 40);
      const r = await q.query<{ status: string }>(
        `INSERT INTO technical_issues (id, tenant_id, project_id, site_id, crawl_run_id, url, category, issue_type, title, severity, scope_count, confidence, fingerprint, evidence, remediation, verify_method, status, observed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'open',$17)
         ON CONFLICT (tenant_id, site_id, fingerprint) DO UPDATE SET crawl_run_id = EXCLUDED.crawl_run_id, evidence = EXCLUDED.evidence, observed_at = EXCLUDED.observed_at, status = CASE WHEN technical_issues.status = 'resolved' THEN 'reopened' ELSE technical_issues.status END
         RETURNING status`,
        [newId("iss"), job.tenant_id, run.project_id, run.site_id, run.id, f.url, f.category, f.issue_type, f.title, f.severity, f.scope ?? 1, f.confidence ?? "high", fingerprint, JSON.stringify(f.evidence), f.remediation, f.verify, now]
      );
      if (r.rows[0]) n++;
    }
    return n;
  });
}
