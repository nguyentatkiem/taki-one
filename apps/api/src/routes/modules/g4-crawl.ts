/**
 * S22 Thu thập và kiểm toán kỹ thuật: danh sách crawl run (ngân sách, trạng thái, partial, URL fetch/blocked),
 * chi tiết observation, bảng issue có lọc và đổi trạng thái (resolved cần bằng chứng, accepted_risk cần lý do).
 * Tạo/tạm dừng/tiếp tục/huỷ crawl dùng API có sẵn ở routes/runtime.ts.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { AUDIT_FORMULA, AUDIT_SCORE_VERSION, auditScore, pathOf, projectMembers, requireAny, userNames } from "./g4-common";

const ISSUE_STATUS = ["open", "in_progress", "resolved", "reopened", "accepted_risk"] as const;
const TRANSITIONS: Record<string, string[]> = {
  open: ["in_progress", "resolved", "accepted_risk"],
  in_progress: ["open", "resolved", "accepted_risk"],
  reopened: ["in_progress", "resolved", "accepted_risk"],
  resolved: ["reopened"],
  accepted_risk: ["open"]
};
const SEV_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

const zIssuePatch = z.strictObject({
  expected_version: z.number().int().min(1),
  status: z.enum(ISSUE_STATUS).optional(),
  resolution_proof: z.strictObject({
    method: z.enum(["crawl_run", "url_inspection", "manual_check", "changeset"]),
    ref: z.string().trim().max(120).optional(),
    note: z.string().trim().min(5).max(1000)
  }).optional(),
  reason: z.string().trim().min(5).max(1000).optional(),
  assignee_user_id: z.string().min(1).max(80).nullable().optional()
});

interface RunRow { id: string; mode: string; fetcher: string; seeds: string[]; allowed_hosts: string[]; excluded_paths: string[]; max_urls: number; max_depth: number; requests_per_second: number; render_budget: number; byte_budget: string; time_budget_s: number; state: string; partial: boolean; urls_discovered: number; urls_fetched: number; urls_blocked: number; bytes_fetched: string; issues_found: number; job_id: string | null; created_by: string; started_at: Date | null; finished_at: Date | null; created_at: Date; version: number; frontier_size: number }

const RUN_COLS = "id, mode, fetcher, seeds, allowed_hosts, excluded_paths, max_urls, max_depth, requests_per_second::float AS requests_per_second, render_budget, byte_budget::text AS byte_budget, time_budget_s, state, partial, urls_discovered, urls_fetched, urls_blocked, bytes_fetched::text AS bytes_fetched, issues_found, job_id, created_by, started_at, finished_at, created_at, version, jsonb_array_length(frontier)::int AS frontier_size";

function runView(r: RunRow, names: Map<string, string>) {
  return {
    ...r,
    created_by_name: names.get(r.created_by) ?? r.created_by,
    started_at: iso(r.started_at),
    finished_at: iso(r.finished_at),
    created_at: iso(r.created_at),
    is_recheck: r.max_urls === 1 && r.seeds.length === 1,
    budget_used: { urls: r.max_urls ? r.urls_fetched / r.max_urls : null, bytes: Number(r.byte_budget) ? Number(r.bytes_fetched) / Number(r.byte_budget) : null }
  };
}

export async function registerCrawl(app: FastifyInstance) {
  app.get("/api/v1/crawl-runs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const runs = await ctx.q<RunRow>(`SELECT ${RUN_COLS} FROM crawl_runs WHERE project_id = $1 AND site_id = $2 ORDER BY created_at DESC LIMIT 50`, [p.id, site.id]);
    const names = await userNames(ctx, runs.map((r) => r.created_by));
    const ids = runs.map((r) => r.id);
    const blocked = ids.length ? await ctx.q<{ crawl_run_id: string; blocked_reason: string; n: number }>("SELECT crawl_run_id, blocked_reason, count(*)::int AS n FROM crawl_observations WHERE crawl_run_id = ANY($1) AND blocked_reason IS NOT NULL GROUP BY crawl_run_id, blocked_reason", [ids]) : [];
    const latest = runs.find((r) => r.state === "completed" && r.max_urls > 1) ?? null;
    const statusDist = latest ? await ctx.q<{ bucket: string; n: number }>("SELECT CASE WHEN blocked_reason IS NOT NULL THEN 'blocked' WHEN status IS NULL THEN 'error' WHEN jsonb_array_length(redirect_chain) > 0 THEN 'redirect' WHEN status >= 500 THEN '5xx' WHEN status >= 400 THEN '4xx' ELSE '2xx' END AS bucket, count(*)::int AS n FROM crawl_observations WHERE crawl_run_id = $1 GROUP BY 1", [latest.id]) : [];
    const robotsBlocked = latest ? await ctx.q<{ url: string; blocked_reason: string }>("SELECT url, blocked_reason FROM crawl_observations WHERE crawl_run_id = $1 AND blocked_reason IS NOT NULL ORDER BY url LIMIT 20", [latest.id]) : [];
    const inventory = await ctx.q<{ path: string; indexability: string; http_status: number | null }>("SELECT path, indexability, http_status FROM site_urls WHERE site_id = $1", [site.id]);
    const tree = new Map<string, { segment: string; urls: number; indexable: number; errors: number }>();
    for (const u of inventory) {
      const seg = u.path === "/" ? "/" : `/${u.path.split("/").filter(Boolean)[0] ?? ""}/`;
      const node = tree.get(seg) ?? { segment: seg, urls: 0, indexable: 0, errors: 0 };
      node.urls++;
      if (u.indexability === "indexable") node.indexable++;
      if ((u.http_status ?? 0) >= 400) node.errors++;
      tree.set(seg, node);
    }
    const live = ctx.config.appMode === "live" && ctx.config.live.crawl;
    const finished = runs.find((r) => r.finished_at)?.finished_at ?? null;
    return sendOk(reply, {
      site: { id: site.id, domain: site.domain, allowed_hosts: site.allowed_hosts, verified: site.verified },
      runs: runs.map((r) => ({ ...runView(r, names), blocked_reasons: blocked.filter((b) => b.crawl_run_id === r.id).map((b) => ({ reason: b.blocked_reason, count: b.n })) })),
      latest_full_run_id: latest?.id ?? null,
      status_distribution: Object.fromEntries(statusDist.map((s) => [s.bucket, s.n])),
      blocked_samples: robotsBlocked,
      architecture: { total_urls: inventory.length, segments: [...tree.values()].sort((a, b) => b.urls - a.urls) },
      defaults: { seeds: [`https://${site.domain}/sitemap.xml`, `https://${site.domain}/`], excluded_paths: ["/wp-admin", "/tai-khoan", "/gio-hang"], max_urls: 500, requests_per_second: 2, render_budget: 0, max_rps: 10 },
      policy: {
        ssrf_guard: "Chặn localhost, IP nội bộ, metadata, userinfo, scheme lạ và redirect ra host ngoài phạm vi; kiểm lại sau mỗi redirect",
        robots: "Luôn tôn trọng robots.txt (respect_robots bắt buộc = true); URL bị Disallow không được fetch nội dung và ghi lý do",
        user_agent: "User-agent nhận diện đúng hệ thống, không giả Googlebot"
      },
      capabilities: {
        fetcher: live ? "http" : "fixture",
        live_http: live,
        live_http_reason: live ? null : "Chưa bật LIVE_CRAWL_ENABLED: crawl chạy trên site minh hoạ (fetcher fixture)",
        render: false,
        render_reason: "Chưa có sandbox render JavaScript: render budget được ghi nhận nhưng chưa thực thi"
      }
    }, ctx.meta({ site_id: site.id, data_through: finished ? iso(finished)!.slice(0, 10) : null, freshness: finished ? "fresh" : "unknown", completeness: latest?.partial ? "partial" : latest ? "complete" : "unknown", definition_version: AUDIT_SCORE_VERSION }));
  });

  app.get("/api/v1/crawl-runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    const p = ctx.requireProject();
    const id = (req.params as { id: string }).id;
    const run = (await ctx.q<RunRow & { site_id: string; project_id: string }>(`SELECT ${RUN_COLS}, site_id, project_id FROM crawl_runs WHERE id = $1`, [id]))[0];
    if (!run || run.project_id !== p.id) throw new DomainError("NOT_FOUND");
    await ctx.site(run.site_id);
    const names = await userNames(ctx, [run.created_by]);
    const obs = await ctx.q<{ id: string; url: string; depth: number; status: number | null; blocked_reason: string | null; redirect_chain: { url: string; status: number }[]; timing_ms: number | null; bytes: number | null; title: string | null; meta_robots: string | null; canonical: string | null; injection_flags: string[]; fetched_at: Date }>(
      "SELECT id, url, depth, status, blocked_reason, redirect_chain, timing_ms, bytes, title, meta_robots, canonical, injection_flags, fetched_at FROM crawl_observations WHERE crawl_run_id = $1 ORDER BY fetched_at, url LIMIT 1000",
      [id]
    );
    const urlIds = new Map((await ctx.q<{ id: string; normalized_url: string }>("SELECT id, normalized_url FROM site_urls WHERE site_id = $1", [run.site_id])).map((u) => [u.normalized_url, u.id]));
    return sendOk(reply, {
      run: runView(run, names),
      observations: obs.map((o) => ({ ...o, url_id: urlIds.get(o.url) ?? null, fetched_at: iso(o.fetched_at), redirect_hops: o.redirect_chain.length }))
    }, ctx.meta({ site_id: run.site_id, completeness: run.partial ? "partial" : run.state === "completed" ? "complete" : "unknown" }));
  });

  app.get("/api/v1/technical-issues", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = req.query as { category?: string; severity?: string; status?: string; q?: string; crawl_run_id?: string; sort?: string; cursor?: string; limit?: string; url_id?: string };
    const all = await ctx.q<{ id: string; crawl_run_id: string | null; url_id: string | null; url: string | null; category: string; issue_type: string; title: string; severity: string; scope_count: number; confidence: string; evidence: Record<string, unknown>; remediation: string; verify_method: string; status: string; observed_at: Date; resolved_at: Date | null; resolution_proof: unknown; version: number; assignee_user_id: string | null; status_reason: string | null; status_changed_by: string | null; status_changed_at: Date | null }>(
      "SELECT id, crawl_run_id, url_id, url, category, issue_type, title, severity, scope_count, confidence, evidence, remediation, verify_method, status, observed_at, resolved_at, resolution_proof, version, assignee_user_id, status_reason, status_changed_by, status_changed_at FROM technical_issues WHERE project_id = $1 AND site_id = $2",
      [p.id, site.id]
    );
    const urlIds = new Map((await ctx.q<{ id: string; normalized_url: string }>("SELECT id, normalized_url FROM site_urls WHERE site_id = $1", [site.id])).map((u) => [u.normalized_url, u.id]));
    const names = await userNames(ctx, all.flatMap((i) => [i.assignee_user_id, i.status_changed_by]));
    const statusFilter = qs.status ?? "active";
    const needle = (qs.q ?? "").trim().toLowerCase();
    let rows = all.filter((i) =>
      (!qs.category || i.category === qs.category) &&
      (!qs.severity || i.severity === qs.severity) &&
      (statusFilter === "all" ? true : statusFilter === "active" ? ["open", "in_progress", "reopened"].includes(i.status) : i.status === statusFilter) &&
      (!qs.crawl_run_id || i.crawl_run_id === qs.crawl_run_id) &&
      (!qs.url_id || i.url_id === qs.url_id || (i.url !== null && urlIds.get(i.url) === qs.url_id)) &&
      (!needle || i.title.toLowerCase().includes(needle) || (i.url ?? "").toLowerCase().includes(needle) || i.issue_type.includes(needle))
    ).map((i) => ({
      ...i,
      url_id: i.url_id ?? (i.url ? urlIds.get(i.url) ?? null : null),
      path: i.url ? pathOf(i.url) : null,
      severity_rank: SEV_ORDER[i.severity] ?? 9,
      observed_at: iso(i.observed_at),
      resolved_at: iso(i.resolved_at),
      status_changed_at: iso(i.status_changed_at),
      assignee: i.assignee_user_id ? { id: i.assignee_user_id, name: names.get(i.assignee_user_id) ?? i.assignee_user_id } : null,
      status_changed_by_name: i.status_changed_by ? names.get(i.status_changed_by) ?? i.status_changed_by : null,
      allowed_transitions: TRANSITIONS[i.status] ?? []
    }));
    const s = pickSort(qs.sort, ["severity_rank", "scope_count", "observed_at", "category", "status"] as const, "severity_rank", "asc");
    rows = sortRows(rows, s.key, s.dir);
    const filters = { site: site.id, category: qs.category ?? null, severity: qs.severity ?? null, status: statusFilter, q: needle || null, run: qs.crawl_run_id ?? null, url: qs.url_id ?? null, sort: qs.sort ?? null };
    const pg = pageOf(rows, qs.cursor, Number(qs.limit) || 50, `${p.id}:${JSON.stringify(filters)}`);
    const active = all.filter((i) => ["open", "in_progress", "reopened"].includes(i.status));
    const count = (key: "category" | "severity" | "status", src: typeof all) => src.reduce<Record<string, number>>((acc, i) => ({ ...acc, [i[key]]: (acc[i[key]] ?? 0) + 1 }), {});
    const latestRun = (await ctx.q<{ id: string; state: string; partial: boolean; urls_fetched: number; urls_blocked: number; urls_discovered: number; max_urls: number; finished_at: Date | null }>(
      "SELECT id, state, partial, urls_fetched, urls_blocked, urls_discovered, max_urls, finished_at FROM crawl_runs WHERE project_id = $1 AND site_id = $2 AND state IN ('completed','cancelled') AND max_urls > 1 ORDER BY coalesce(finished_at, created_at) DESC LIMIT 1",
      [p.id, site.id]
    ))[0] ?? null;
    const inventory = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM site_urls WHERE site_id = $1", [site.id]))[0].n;
    const score = auditScore(all);
    const partial = !latestRun || latestRun.partial || latestRun.state !== "completed";
    const warnings: string[] = [];
    if (partial) warnings.push(latestRun ? `Lần crawl gần nhất ${latestRun.state === "cancelled" ? "bị huỷ" : "chạm giới hạn"} sau ${latestRun.urls_fetched} URL: số issue không đại diện toàn site` : "Chưa có lần crawl hoàn tất: số issue chưa đại diện toàn site");
    return sendOk(reply, {
      items: pg.items,
      facets: { category: count("category", active), severity: count("severity", active), status: count("status", all) },
      totals: { all: all.length, active: active.length },
      audit_score: { version: AUDIT_SCORE_VERSION, formula: AUDIT_FORMULA, value: score.value, penalty: score.penalty, counted_issues: score.counted, partial, note: "Chỉ số nội bộ để theo dõi xu hướng sửa lỗi; không phải điểm của Google và không dự báo thứ hạng" },
      coverage: { crawl_run_id: latestRun?.id ?? null, state: latestRun?.state ?? null, partial, urls_fetched: latestRun?.urls_fetched ?? null, urls_blocked: latestRun?.urls_blocked ?? null, urls_discovered: latestRun?.urls_discovered ?? null, inventory_urls: inventory, finished_at: iso(latestRun?.finished_at ?? null), note: `Issue được phát hiện trên ${latestRun?.urls_fetched ?? 0} URL đã quét (inventory hiện có ${inventory} URL).` },
      assignees: ctx.has("technical.read") ? await projectMembers(ctx, ["technical_seo", "developer", "seo_lead", "owner"]) : [],
      can: { change: ctx.has("technical.change") || ctx.has("technical.run"), accept_risk: ctx.has("technical.change") || ctx.has("publish.approve") }
    }, ctx.meta({ site_id: site.id, data_through: latestRun?.finished_at ? iso(latestRun.finished_at)!.slice(0, 10) : null, freshness: latestRun ? "fresh" : "unknown", completeness: partial ? "partial" : "complete", definition_version: AUDIT_SCORE_VERSION, warnings }), { page: pg.page });
  });

  app.patch("/api/v1/technical-issues/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /technical-issues/:id", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "technical.change", "technical.run");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = zIssuePatch.parse(req.body ?? {});
      const issue = (await ctx.q<{ id: string; project_id: string; site_id: string; status: string; version: number; title: string; observed_at: Date; assignee_user_id: string | null; resolution_proof: unknown }>("SELECT id, project_id, site_id, status, version, title, observed_at, assignee_user_id, resolution_proof FROM technical_issues WHERE id = $1", [id]))[0];
      if (!issue || issue.project_id !== p.id) throw new DomainError("NOT_FOUND");
      await ctx.site(issue.site_id);
      assertVersion(issue.version, body.expected_version, "Issue");
      if (!body.status && body.assignee_user_id === undefined) throw new DomainError("VALIDATION_FAILED", "Cần đổi trạng thái hoặc người được giao", { fieldErrors: { status: "Chọn trạng thái mới hoặc người xử lý" } });
      const next = body.status ?? issue.status;
      if (body.status && body.status !== issue.status) {
        if (!(TRANSITIONS[issue.status] ?? []).includes(body.status)) throw new DomainError("CONFLICT", `Không chuyển được từ ${issue.status} sang ${body.status}`, { context: { from: issue.status, to: body.status, allowed: TRANSITIONS[issue.status] ?? [] } });
        if (body.status === "resolved") {
          if (!body.resolution_proof) throw new DomainError("VALIDATION_FAILED", "Đánh dấu đã sửa cần bằng chứng kiểm chứng (crawl lại, URL Inspection, changeset hoặc kiểm tra tay có ghi chú)", { fieldErrors: { resolution_proof: "Bắt buộc khi chuyển sang resolved" } });
          const proof = body.resolution_proof;
          if (proof.method === "crawl_run") {
            const run = (await ctx.q<{ state: string; project_id: string }>("SELECT state, project_id FROM crawl_runs WHERE id = $1", [proof.ref ?? ""]))[0];
            if (!run || run.project_id !== p.id) throw new DomainError("VALIDATION_FAILED", "Lần crawl làm bằng chứng không tồn tại trong dự án", { fieldErrors: { "resolution_proof.ref": "Mã crawl run không hợp lệ" } });
            if (run.state !== "completed") throw new DomainError("VALIDATION_FAILED", `Lần crawl làm bằng chứng đang ${run.state}, chưa hoàn tất`, { fieldErrors: { "resolution_proof.ref": "Crawl chưa hoàn tất" } });
          }
          if (proof.method === "changeset") {
            const cs = (await ctx.q<{ project_id: string }>("SELECT project_id FROM changesets WHERE id = $1", [proof.ref ?? ""]))[0];
            if (!cs || cs.project_id !== p.id) throw new DomainError("VALIDATION_FAILED", "Changeset làm bằng chứng không tồn tại trong dự án", { fieldErrors: { "resolution_proof.ref": "Mã changeset không hợp lệ" } });
          }
        }
        if (body.status === "accepted_risk") {
          if (!ctx.has("technical.change") && !ctx.has("publish.approve")) throw new DomainError("FORBIDDEN_SCOPE", "Chấp nhận rủi ro cần vai trò Technical SEO, SEO Lead hoặc Owner");
          if (!body.reason) throw new DomainError("VALIDATION_FAILED", "Chấp nhận rủi ro cần lý do", { fieldErrors: { reason: "Bắt buộc khi chuyển sang accepted_risk" } });
        }
        if (body.status === "reopened" && !body.reason) throw new DomainError("VALIDATION_FAILED", "Mở lại issue cần lý do", { fieldErrors: { reason: "Bắt buộc khi mở lại" } });
      }
      let assignee = issue.assignee_user_id;
      if (body.assignee_user_id !== undefined) {
        if (body.assignee_user_id === null) assignee = null;
        else {
          const members = await projectMembers(ctx);
          if (!members.some((m) => m.id === body.assignee_user_id)) throw new DomainError("VALIDATION_FAILED", "Người được giao không thuộc dự án", { fieldErrors: { assignee_user_id: "Chọn thành viên đang hoạt động của dự án" } });
          assignee = body.assignee_user_id;
        }
      }
      const now = ctx.nowIso();
      const changedStatus = next !== issue.status;
      const row = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>(
          `UPDATE technical_issues SET status = $3, assignee_user_id = $4,
             resolved_at = CASE WHEN $3 = 'resolved' THEN $5::timestamptz WHEN $3 = 'reopened' THEN NULL ELSE resolved_at END,
             resolution_proof = CASE WHEN $3 = 'resolved' THEN $6::jsonb ELSE resolution_proof END,
             status_reason = CASE WHEN $7 THEN $8 ELSE status_reason END,
             status_changed_by = CASE WHEN $7 THEN $9 ELSE status_changed_by END,
             status_changed_at = CASE WHEN $7 THEN $5::timestamptz ELSE status_changed_at END,
             version = version + 1
           WHERE id = $1 AND version = $2 RETURNING version`,
          [id, body.expected_version, next, assignee, now, body.resolution_proof ? JSON.stringify({ ...body.resolution_proof, recorded_by: ctx.user.id, recorded_at: now }) : null, changedStatus, body.reason ?? (body.resolution_proof?.note ?? null), ctx.user.id]
        );
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Issue vừa được người khác cập nhật");
        await ctx.audit(q, {
          action: changedStatus ? `technical_issue.${next}` : "technical_issue.assign",
          object_type: "technical_issue",
          object_id: id,
          summary: changedStatus ? `Issue "${issue.title}": ${issue.status} → ${next}${body.reason ? ` (${body.reason})` : ""}` : `Giao issue "${issue.title}" cho ${assignee ?? "không ai"}`,
          before: { status: issue.status, assignee_user_id: issue.assignee_user_id },
          after: { status: next, assignee_user_id: assignee, resolution_proof: body.resolution_proof ?? null }
        });
        return r.rows[0];
      });
      return { status: 200, body: { data: { id, status: next, version: row.version, assignee_user_id: assignee }, meta: ctx.meta({ site_id: issue.site_id }) } };
    }, { required: true })
  );
}
