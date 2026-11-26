/**
 * S26 Liên kết nội bộ và trang mồ côi (P06): graph từ site_urls + crawl, trang mồ côi, đề xuất link có đoạn trước/sau,
 * anchor, đích indexable, relevance, revision nguồn. Loại trừ menu/footer/checkout/policy; giới hạn số link theo trang
 * và số URL thay đổi theo policy (max_changed_urls_per_day). Duyệt batch tạo changeset links.patch qua gateway;
 * risk do server tính theo số URL.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { computeRisk, evaluatePolicy, newId, ratio, requirementFor } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { activePolicy, changedToday, createChangeset, isFrozenScope } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion, gatewayCtx, siteFromQuery } from "../../lib/scope";
import type { Ctx, SiteInfo } from "../../context";
import { LINK_EXCLUDED_BLOCKS, LINK_EXCLUDED_PATHS, LINK_GENERIC_ANCHORS, LINK_MAX_PER_PAGE_CAP, excludedZone, pathOf, readQ, requireAny, scopedUrl, userNames } from "./g4-common";

interface ProposalRow { id: string; project_id: string; site_id: string; source_url: string; source_content_id: string | null; source_revision_id: string | null; block_id: string | null; paragraph_before: string; paragraph_after: string; anchor: string; target_url: string; target_indexable: boolean; relevance: string; reason: string; status: string; batch_id: string | null; changeset_id: string | null; created_by: string; created_at: Date; version: number; decided_by: string | null; decision_reason: string | null }
interface UrlRow { id: string; normalized_url: string; path: string; title: string | null; http_status: number | null; indexability: string; in_sitemap: boolean; inlinks: number | null; outlinks: number | null; page_type: string; template: string | null }
interface Check { key: string; label: string; status: "pass" | "warn" | "block"; detail?: string }

const DEFAULT_PER_PAGE = 3;

async function loadContext(ctx: Ctx, site: SiteInfo) {
  const urls = await ctx.q<UrlRow>("SELECT id, normalized_url, path, title, http_status, indexability, in_sitemap, inlinks, outlinks, page_type, template FROM site_urls WHERE site_id = $1 ORDER BY path", [site.id]);
  const proposals = await ctx.q<ProposalRow>("SELECT * FROM link_proposals WHERE project_id = $1 AND site_id = $2 ORDER BY relevance DESC, created_at DESC", [ctx.requireProject().id, site.id]);
  const contentIds = [...new Set(proposals.map((x) => x.source_content_id).filter((x): x is string => Boolean(x)))];
  const revs = contentIds.length ? await ctx.q<{ id: string; current_revision_id: string | null }>("SELECT id, current_revision_id FROM content_items WHERE id = ANY($1)", [contentIds]) : [];
  return { urls, byUrl: new Map(urls.map((u) => [u.normalized_url, u])), proposals, currentRev: new Map(revs.map((r) => [r.id, r.current_revision_id])) };
}

function checksFor(p: ProposalRow, site: SiteInfo, c: Awaited<ReturnType<typeof loadContext>>, policyBlocked: string[]): Check[] {
  const out: Check[] = [];
  let host = "";
  try {
    host = new URL(p.target_url).hostname;
  } catch {
    host = "";
  }
  if (!site.allowed_hosts.includes(host)) out.push({ key: "scope", label: "Đích trong phạm vi website", status: "block", detail: `Host ${host || "không hợp lệ"} ngoài phạm vi` });
  const t = c.byUrl.get(p.target_url);
  if (!t) out.push({ key: "target", label: "Đích indexable", status: "block", detail: "Đích chưa có trong inventory: cần crawl xác minh" });
  else if ((t.http_status ?? 0) >= 400 || t.indexability === "error") out.push({ key: "target", label: "Đích indexable", status: "block", detail: `Đích trả HTTP ${t.http_status}` });
  else if (t.indexability !== "indexable" || !p.target_indexable) out.push({ key: "target", label: "Đích indexable", status: "block", detail: `Đích đang ${t.indexability === "indexable" ? "được đánh dấu không indexable" : t.indexability}` });
  else if (t.http_status === null) out.push({ key: "target", label: "Đích indexable", status: "block", detail: "Đích chưa được crawl xác minh HTTP" });
  else out.push({ key: "target", label: "Đích indexable", status: "pass", detail: `HTTP ${t.http_status}, ${t.indexability}` });
  const zone = excludedZone(p.source_url, p.block_id);
  const srcPath = pathOf(p.source_url);
  if (zone) out.push({ key: "zone", label: "Vùng chèn được phép", status: "block", detail: zone });
  else if (policyBlocked.some((b) => (b.endsWith("*") ? srcPath.startsWith(b.slice(0, -1)) : srcPath === b))) out.push({ key: "zone", label: "Vùng chèn được phép", status: "block", detail: `Trang nguồn ${srcPath} nằm trong blocklist của policy` });
  else out.push({ key: "zone", label: "Vùng chèn được phép", status: "pass", detail: `Đoạn ${p.block_id ?? "nội dung"}` });
  if (p.source_content_id && p.source_revision_id) {
    const cur = c.currentRev.get(p.source_content_id);
    if (cur && cur !== p.source_revision_id) out.push({ key: "revision", label: "Revision nguồn còn hiệu lực", status: "block", detail: `Đề xuất dựa trên ${p.source_revision_id}, bài hiện ở ${cur}: tạo lại đề xuất` });
    else out.push({ key: "revision", label: "Revision nguồn còn hiệu lực", status: "pass", detail: p.source_revision_id });
  } else out.push({ key: "revision", label: "Revision nguồn còn hiệu lực", status: "warn", detail: "Trang nguồn không gắn revision nội dung: kiểm tra lại đoạn văn trước khi duyệt" });
  if (!p.paragraph_after.includes(p.anchor)) out.push({ key: "anchor_context", label: "Anchor nằm trong đoạn sau", status: "block", detail: "Đoạn sau khi chèn không chứa anchor" });
  const sameAnchor = c.proposals.filter((x) => x.id !== p.id && x.status !== "rejected" && x.target_url === p.target_url && x.anchor.trim().toLowerCase() === p.anchor.trim().toLowerCase());
  if (sameAnchor.length) out.push({ key: "anchor_repeat", label: "Anchor tự nhiên, không lặp", status: "warn", detail: `Anchor exact-match "${p.anchor}" lặp ở ${sameAnchor.length + 1} trang cùng trỏ một đích: nên đa dạng hoá` });
  else if (LINK_GENERIC_ANCHORS.includes(p.anchor.trim().toLowerCase())) out.push({ key: "anchor_repeat", label: "Anchor tự nhiên, không lặp", status: "warn", detail: "Anchor chung chung, không mô tả đích" });
  else out.push({ key: "anchor_repeat", label: "Anchor tự nhiên, không lặp", status: "pass" });
  if (p.source_url === p.target_url) out.push({ key: "self", label: "Không tự trỏ", status: "block", detail: "Nguồn và đích trùng nhau" });
  return out;
}

function proposalView(p: ProposalRow, checks: Check[], names: Map<string, string>) {
  return {
    ...p,
    relevance: Number(p.relevance),
    source_path: pathOf(p.source_url),
    target_path: pathOf(p.target_url),
    created_at: iso(p.created_at),
    created_by_name: names.get(p.created_by) ?? p.created_by,
    decided_by_name: p.decided_by ? names.get(p.decided_by) ?? p.decided_by : null,
    checks,
    blocked: checks.some((x) => x.status === "block"),
    warnings: checks.filter((x) => x.status === "warn").length
  };
}

async function preview(ctx: Ctx, site: SiteInfo, ids: string[], maxPerPage: number) {
  const c = await loadContext(ctx, site);
  const policy = await activePolicy(readQ(ctx), site.id);
  const wanted = c.proposals.filter((p) => ids.includes(p.id));
  if (wanted.length !== new Set(ids).size) throw new DomainError("NOT_FOUND", "Có đề xuất không thuộc website đang chọn");
  const included: ProposalRow[] = [];
  const excluded: { id: string; source_path: string; target_path: string; anchor: string; reasons: string[] }[] = [];
  const perPage = new Map<string, number>();
  for (const p of [...wanted].sort((a, b) => Number(b.relevance) - Number(a.relevance))) {
    const reasons: string[] = [];
    if (p.status !== "approved") reasons.push(p.status === "proposed" ? "Chưa duyệt từng link" : `Đang ở trạng thái ${p.status}`);
    if (p.changeset_id) reasons.push(`Đã nằm trong changeset ${p.changeset_id}`);
    for (const ch of checksFor(p, site, c, policy?.blocked_paths ?? [])) if (ch.status === "block") reasons.push(`${ch.label}: ${ch.detail ?? "bị chặn"}`);
    const used = perPage.get(p.source_url) ?? 0;
    if (!reasons.length && used >= maxPerPage) reasons.push(`Vượt giới hạn ${maxPerPage} link mới/trang`);
    if (reasons.length) excluded.push({ id: p.id, source_path: pathOf(p.source_url), target_path: pathOf(p.target_url), anchor: p.anchor, reasons });
    else {
      perPage.set(p.source_url, used + 1);
      included.push(p);
    }
  }
  const sources = [...new Set(included.map((p) => p.source_url))];
  const today = await changedToday(readQ(ctx), site.id, ctx.nowIso());
  const frozen = await isFrozenScope(readQ(ctx), ctx.requireProject().id, site.id);
  const decision = evaluatePolicy(policy, { operation: "links.patch", paths: sources.map(pathOf), changed_today: today, frozen: Boolean(frozen) });
  const risk = computeRisk("links.patch", { url_count: Math.max(1, sources.length) });
  const blockers = [...decision.blockers];
  if (!included.length) blockers.push("Không có link nào đủ điều kiện trong batch");
  const previewHash = `sha256:${sha256(JSON.stringify({ ids: included.map((p) => `${p.id}@${p.version}`).sort(), maxPerPage, today }))}`;
  return {
    included: included.map((p) => ({ id: p.id, source_url: p.source_url, source_path: pathOf(p.source_url), target_url: p.target_url, target_path: pathOf(p.target_url), anchor: p.anchor, paragraph_before: p.paragraph_before, paragraph_after: p.paragraph_after, block_id: p.block_id, source_revision_id: p.source_revision_id, version: p.version })),
    excluded,
    pages: sources.map((s) => ({ source_url: s, source_path: pathOf(s), links: perPage.get(s) ?? 0 })),
    policy: policy ? { id: policy.id, version: policy.version, max_changed_urls_per_day: policy.max_changed_urls_per_day, changed_today: today, remaining_today: Math.max(0, policy.max_changed_urls_per_day - today) } : null,
    decision,
    risk,
    approval_requirement: requirementFor(risk, { twoPersonForCritical: ctx.tenant.two_person_rule }),
    blockers,
    ok: blockers.length === 0,
    max_per_page: maxPerPage,
    preview_hash: previewHash
  };
}

const zBatch = z.strictObject({ site_id: z.string().min(1), proposal_ids: z.array(z.string().min(1)).min(1).max(200), max_per_page: z.number().int().min(1).max(LINK_MAX_PER_PAGE_CAP).optional() });

export async function registerLinks(app: FastifyInstance) {
  app.get("/api/v1/link-graph", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const c = await loadContext(ctx, site);
    const run = (await ctx.q<{ id: string; finished_at: Date | null; partial: boolean; urls_fetched: number }>("SELECT id, finished_at, partial, urls_fetched FROM crawl_runs WHERE project_id = $1 AND site_id = $2 AND state = 'completed' AND max_urls > 1 ORDER BY finished_at DESC NULLS LAST LIMIT 1", [p.id, site.id]))[0] ?? null;
    const obs = run ? await ctx.q<{ url: string; links: string[] }>("SELECT url, links FROM crawl_observations WHERE crawl_run_id = $1 AND status IS NOT NULL", [run.id]) : [];
    const edges: { from: string; to: string }[] = [];
    const seen = new Set<string>();
    for (const o of obs) {
      const from = c.byUrl.get(o.url);
      if (!from) continue;
      for (const l of o.links) {
        const to = c.byUrl.get(l);
        if (!to || to.id === from.id) continue;
        const k = `${from.id}>${to.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        edges.push({ from: from.id, to: to.id });
      }
    }
    const inCount = new Map<string, number>();
    for (const e of edges) inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
    const nodes = c.urls.map((u) => {
      const zone = excludedZone(u.normalized_url, null);
      return { id: u.id, url: u.normalized_url, path: u.path, title: u.title, http_status: u.http_status, indexability: u.indexability, in_sitemap: u.in_sitemap, page_type: u.page_type, template: u.template, inlinks_inventory: u.inlinks, inlinks_crawl: run ? inCount.get(u.id) ?? 0 : null, outlinks: u.outlinks, orphan: u.indexability === "indexable" && u.path !== "/" && (u.inlinks ?? 0) === 0 && u.in_sitemap, excluded_zone: zone };
    });
    const indexable = nodes.filter((n) => n.indexability === "indexable" && n.path !== "/");
    const linked = indexable.filter((n) => (n.inlinks_inventory ?? 0) > 0).length;
    const policy = await activePolicy(readQ(ctx), site.id);
    const today = await changedToday(readQ(ctx), site.id, ctx.nowIso());
    const orphanIssues = await ctx.q<{ id: string; url: string | null; status: string }>("SELECT id, url, status FROM technical_issues WHERE site_id = $1 AND issue_type = 'orphan_page' AND status IN ('open','in_progress','reopened')", [site.id]);
    return sendOk(reply, {
      nodes,
      edges,
      orphans: nodes.filter((n) => n.orphan).map((n) => ({ ...n, issue_id: orphanIssues.find((i) => i.url === n.url)?.id ?? null, proposals: c.proposals.filter((x) => x.target_url === n.url && x.status !== "rejected").length })),
      stats: {
        linked_ratio: ratio(linked, indexable.length, { zero: "Chưa có trang indexable" }),
        opportunities: c.proposals.filter((x) => ["proposed", "approved"].includes(x.status) && !x.changeset_id).length,
        ready: c.proposals.filter((x) => x.status === "approved" && !x.changeset_id).length,
        orphans: nodes.filter((n) => n.orphan).length,
        definition: "Tỷ lệ trang indexable (trừ trang chủ) có ít nhất 1 link nội bộ trỏ vào, theo inventory"
      },
      source_run: run ? { id: run.id, finished_at: iso(run.finished_at), partial: run.partial, urls_fetched: run.urls_fetched } : null,
      rules: { excluded_blocks: LINK_EXCLUDED_BLOCKS, excluded_paths: LINK_EXCLUDED_PATHS, max_per_page_default: DEFAULT_PER_PAGE, max_per_page_cap: LINK_MAX_PER_PAGE_CAP, note: "Không chèn link vào menu, footer, checkout, chính sách hoặc template ngoài allowlist; không lặp exact-match anchor để đạt quota" },
      policy: policy ? { id: policy.id, version: policy.version, max_changed_urls_per_day: policy.max_changed_urls_per_day, changed_today: today, remaining_today: Math.max(0, policy.max_changed_urls_per_day - today), allowed_paths: policy.allowed_paths, blocked_paths: policy.blocked_paths, allows_links: policy.allow_operations.includes("links.patch") } : null
    }, ctx.meta({ site_id: site.id, data_through: run?.finished_at ? iso(run.finished_at)!.slice(0, 10) : null, freshness: run ? "fresh" : "unknown", completeness: run?.partial ? "partial" : run ? "complete" : "unknown", warnings: run?.partial ? ["Graph từ lần crawl một phần: thiếu cạnh của URL chưa quét"] : [] }));
  });

  app.get("/api/v1/link-proposals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const status = (req.query as { status?: string }).status;
    const c = await loadContext(ctx, site);
    const policy = await activePolicy(readQ(ctx), site.id);
    const names = await userNames(ctx, c.proposals.flatMap((x) => [x.created_by, x.decided_by]));
    const rows = c.proposals.filter((x) => !status || status === "all" || x.status === status).map((x) => proposalView(x, checksFor(x, site, c, policy?.blocked_paths ?? []), names));
    return sendOk(reply, {
      items: rows,
      counts: c.proposals.reduce<Record<string, number>>((acc, x) => ({ ...acc, [x.status]: (acc[x.status] ?? 0) + 1 }), {}),
      can: { decide: ctx.has("publish.request") || ctx.has("technical.change"), batch: ctx.has("publish.request") }
    }, ctx.meta({ site_id: site.id }));
  });

  app.post("/api/v1/link-proposals", async (req, reply) =>
    withIdempotency(req, reply, "POST /link-proposals", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "technical.change", "publish.request");
      const p = ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), source_url_id: z.string().min(1), target_url: z.string().trim().min(1).max(2000), anchor: z.string().trim().min(2).max(120), paragraph_before: z.string().trim().min(10).max(3000), paragraph_after: z.string().trim().min(10).max(3200), reason: z.string().trim().min(10).max(500), block_id: z.string().trim().max(60).optional() }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const c = await loadContext(ctx, site);
      const src = c.urls.find((u) => u.id === body.source_url_id);
      if (!src) throw new DomainError("NOT_FOUND", "Trang nguồn không thuộc website");
      const target = scopedUrl(site, body.target_url);
      const content = (await ctx.q<{ id: string; current_revision_id: string | null }>("SELECT i.id, i.current_revision_id FROM site_urls s JOIN content_items i ON i.id = s.content_id WHERE s.id = $1", [src.id]))[0] ?? null;
      const row: ProposalRow = { id: newId("lp"), project_id: p.id, site_id: site.id, source_url: src.normalized_url, source_content_id: content?.id ?? null, source_revision_id: content?.current_revision_id ?? null, block_id: body.block_id ?? null, paragraph_before: body.paragraph_before, paragraph_after: body.paragraph_after, anchor: body.anchor, target_url: target, target_indexable: c.byUrl.get(target)?.indexability === "indexable", relevance: "0.5", reason: body.reason, status: "proposed", batch_id: null, changeset_id: null, created_by: ctx.user.id, created_at: ctx.now(), version: 1, decided_by: null, decision_reason: null };
      const policy = await activePolicy(readQ(ctx), site.id);
      const checks = checksFor(row, site, c, policy?.blocked_paths ?? []);
      const blocks = checks.filter((x) => x.status === "block");
      if (blocks.length) throw new DomainError("HARD_BLOCKER", blocks.map((b) => `${b.label}: ${b.detail}`).join("; "), { context: { checks } });
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO link_proposals (id, tenant_id, project_id, site_id, source_url, source_content_id, source_revision_id, block_id, paragraph_before, paragraph_after, anchor, target_url, target_indexable, relevance, reason, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'proposed',$16,$17,1)", [row.id, ctx.tenant.id, p.id, site.id, row.source_url, row.source_content_id, row.source_revision_id, row.block_id, row.paragraph_before, row.paragraph_after, row.anchor, row.target_url, row.target_indexable, 0.5, row.reason, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "link_proposal.create", object_type: "link_proposal", object_id: row.id, summary: `Đề xuất link ${pathOf(row.source_url)} → ${pathOf(target)} (anchor "${row.anchor}")` });
      });
      return { status: 201, body: { data: { id: row.id, status: "proposed", checks }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.patch("/api/v1/link-proposals/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /link-proposals/:id", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "publish.request", "technical.change");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ decision: z.enum(["approve", "reject"]), expected_version: z.number().int().min(1), reason: z.string().trim().min(5).max(500).optional() }).parse(req.body ?? {});
      const row = (await ctx.q<ProposalRow>("SELECT * FROM link_proposals WHERE id = $1", [id]))[0];
      if (!row || row.project_id !== p.id) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(row.site_id);
      assertVersion(row.version, body.expected_version, "Đề xuất link");
      if (row.changeset_id) throw new DomainError("CONFLICT", `Đề xuất đã nằm trong changeset ${row.changeset_id}`);
      if (body.decision === "approve" && row.status !== "proposed") throw new DomainError("CONFLICT", `Chỉ duyệt được đề xuất đang ở trạng thái proposed (hiện ${row.status})`);
      if (body.decision === "reject" && !["proposed", "approved"].includes(row.status)) throw new DomainError("CONFLICT", `Không từ chối được đề xuất đang ${row.status}`);
      if (body.decision === "reject" && !body.reason) throw new DomainError("VALIDATION_FAILED", "Từ chối cần lý do", { fieldErrors: { reason: "Bắt buộc khi từ chối" } });
      if (body.decision === "approve") {
        const c = await loadContext(ctx, site);
        const policy = await activePolicy(readQ(ctx), site.id);
        const blocks = checksFor(row, site, c, policy?.blocked_paths ?? []).filter((x) => x.status === "block");
        if (blocks.length) throw new DomainError("HARD_BLOCKER", blocks.map((b) => `${b.label}: ${b.detail}`).join("; "), { context: { blockers: blocks } });
      }
      const next = body.decision === "approve" ? "approved" : "rejected";
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE link_proposals SET status = $3, decided_by = $4, decision_reason = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, body.expected_version, next, ctx.user.id, body.reason ?? null]);
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Đề xuất vừa được người khác cập nhật");
        await ctx.audit(q, { action: `link_proposal.${body.decision}`, object_type: "link_proposal", object_id: id, summary: `${body.decision === "approve" ? "Duyệt" : "Từ chối"} link ${pathOf(row.source_url)} → ${pathOf(row.target_url)}${body.reason ? `: ${body.reason}` : ""}` });
      });
      return { status: 200, body: { data: { id, status: next, version: row.version + 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  /** Xem trước batch: không ghi gì; server tính lại hạn mức policy và risk. */
  app.post("/api/v1/link-batches/preview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    ctx.requireProject();
    const body = zBatch.parse(req.body ?? {});
    const site = await ctx.site(body.site_id);
    const out = await preview(ctx, site, body.proposal_ids, body.max_per_page ?? DEFAULT_PER_PAGE);
    return sendOk(reply, out, ctx.meta({ site_id: site.id }));
  });

  app.post("/api/v1/link-batches", async (req, reply) =>
    withIdempotency(req, reply, "POST /link-batches", async () => {
      const ctx = req.ctx;
      ctx.require("publish.request");
      ctx.requireProject();
      const body = zBatch.extend({ preview_hash: z.string().min(10).max(100), title: z.string().trim().min(3).max(200).optional() }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const pv = await preview(ctx, site, body.proposal_ids, body.max_per_page ?? DEFAULT_PER_PAGE);
      if (pv.preview_hash !== body.preview_hash) throw new DomainError("PREVIEW_STALE", "Đề xuất, hạn mức hoặc giới hạn đã đổi sau khi xem trước: xem trước lại", { context: { preview_hash: pv.preview_hash } });
      if (!pv.ok) throw new DomainError("POLICY_REJECTED", `Preflight batch bị chặn: ${pv.blockers.join("; ")}`, { context: { blockers: pv.blockers } });
      const batchId = newId("lbatch");
      const cs = await ctx.tx(async (q) => {
        const c = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: site.id,
          operation: "links.patch",
          title: body.title ?? `Chèn ${pv.included.length} link nội bộ trên ${pv.pages.length} trang`,
          target_ids: pv.included.map((x) => x.id),
          scope_urls: pv.pages.map((x) => x.source_url),
          before_snapshot: { paragraphs: pv.included.map((x) => ({ proposal_id: x.id, source_url: x.source_url, block_id: x.block_id, text: x.paragraph_before, source_revision_id: x.source_revision_id })) },
          after_payload: { batch_id: batchId, max_per_page: pv.max_per_page, links: pv.included.map((x) => ({ proposal_id: x.id, source_url: x.source_url, block_id: x.block_id, anchor: x.anchor, target_url: x.target_url, paragraph_after: x.paragraph_after, source_revision_id: x.source_revision_id })), verify: "Sau khi CMS render: kiểm tra anchor và href trong HTML" },
          mode: "execute"
        });
        for (const x of pv.included) await q.query("UPDATE link_proposals SET batch_id = $2, changeset_id = $3, version = version + 1 WHERE id = $1 AND version = $4", [x.id, batchId, c.id, x.version]);
        await ctx.audit(q, { action: "link_batch.create", object_type: "changeset", object_id: c.id, summary: `Batch ${batchId}: ${pv.included.length} link trên ${pv.pages.length} trang, rủi ro ${c.risk}; chưa áp dụng` });
        return c;
      });
      return { status: 201, body: { data: { batch_id: batchId, changeset_id: cs.id, risk: cs.risk, status: cs.status, links: pv.included.length, pages: pv.pages.length, approval_requirement: requirementFor(cs.risk, { twoPersonForCritical: ctx.tenant.two_person_rule }), href: `/publishing/${cs.id}`, note: "Changeset chưa áp dụng: cần preflight, duyệt và thực thi qua gateway; sau khi đăng kiểm tra anchor/href trên bản render" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
