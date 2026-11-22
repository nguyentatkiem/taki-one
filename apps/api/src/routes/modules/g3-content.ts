/**
 * S15 Trình biên tập AI + S20 Kho nội dung và vòng đời URL.
 * - Revision bất biến; autosave gửi base_revision_id (lệch → 409 VERSION_CONFLICT kèm bản hiện tại).
 * - Patch theo block: chấp nhận một patch chỉ sửa đúng block đó (applyPatch); hoàn tác = revision mới (restore).
 * - Kho nội dung: vòng đời URL, archived là nội bộ (không xoá remote), chuyển trạng thái bằng assertTransition,
 *   batch phải xem trước (preview_hash) rồi mới áp dụng; không xoá vì 0 clicks.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONTENT_STATES, DomainError } from "@taki/contracts";
import { applyPatch, assertTransition, canTransition, CONTENT_TRANSITIONS, diffBodies, newId, toCsv, type ContentBody } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { PERIOD } from "../../lib/metrics";
import { computeGates, createRevision, editBlockedReason, loadApprovalState, loadContent, loadRevision, projectMembers, requireAny, revisionView, rows, todayIn, userNames, zContentBody, type ContentRow } from "./g3-shared";

export const BUCKETS: Record<string, string[]> = {
  draft: ["idea", "brief_draft", "brief_approved", "drafting"],
  needs_review: ["factual_review", "editorial_review", "changes_requested"],
  approved: ["approved", "scheduled", "publishing"],
  published: ["published_verified", "monitoring"],
  decaying: ["refresh_candidate"],
  archived: ["archived"]
};

const LIST_SORT = ["title", "updated_at", "clicks", "quality_score", "state", "last_verified_at"] as const;

interface ListFilters { site_id: string | null; state: string | null; bucket: string | null; locale: string | null; type: string | null; q: string | null }

function filtersOf(qs: Record<string, string | undefined>): ListFilters {
  const state = qs.state && (CONTENT_STATES as readonly string[]).includes(qs.state) ? qs.state : null;
  const bucket = qs.bucket && BUCKETS[qs.bucket] ? qs.bucket : null;
  return { site_id: qs.site_id || null, state, bucket, locale: qs.locale || null, type: qs.type || null, q: qs.q?.trim() || null };
}

async function listContent(ctx: Ctx, f: ListFilters) {
  const p = ctx.requireProject();
  if (f.site_id) await ctx.site(f.site_id);
  const items = await ctx.q(
    `SELECT i.id, i.site_id, i.title, i.slug, i.locale, i.target_url, i.content_type, i.state, i.author_display, i.author_user_id, i.expert_user_id, i.quality_score, i.last_published_at, i.last_verified_at, i.refresh_reason, i.updated_at, i.version, i.brief_id,
       cr.revision_no AS current_no, ar.revision_no AS approved_no, pr.revision_no AS published_no, kc.name AS cluster_name, k.text AS keyword, coalesce(b.intent, k.intent) AS intent,
       u.id AS url_id, u.http_status, u.indexability, u.index_state, u.declared_canonical, u.google_canonical, u.lineage_from_url_id, lu.normalized_url AS lineage_from_url
     FROM content_items i
     LEFT JOIN content_revisions cr ON cr.id = i.current_revision_id
     LEFT JOIN content_revisions ar ON ar.id = i.approved_revision_id
     LEFT JOIN content_revisions pr ON pr.id = i.published_revision_id
     LEFT JOIN keyword_clusters kc ON kc.id = i.cluster_id
     LEFT JOIN keywords k ON k.id = i.primary_keyword_id
     LEFT JOIN briefs b ON b.id = i.brief_id
     LEFT JOIN LATERAL (SELECT * FROM site_urls su WHERE su.site_id = i.site_id AND (su.content_id = i.id OR su.normalized_url = i.target_url) ORDER BY (su.content_id = i.id) DESC NULLS LAST LIMIT 1) u ON true
     LEFT JOIN site_urls lu ON lu.id = u.lineage_from_url_id
     WHERE i.project_id = $1 AND ($2::text IS NULL OR i.site_id = $2) AND ($3::text IS NULL OR i.state = $3) AND ($4::text[] IS NULL OR i.state = ANY($4)) AND ($5::text IS NULL OR i.locale = $5) AND ($6::text IS NULL OR i.content_type = $6)
       AND ($7::text IS NULL OR i.title ILIKE '%' || $7 || '%' OR i.slug ILIKE '%' || $7 || '%')`,
    [p.id, f.site_id, f.state, f.bucket ? BUCKETS[f.bucket] : null, f.locale, f.type, f.q]
  );
  const siteIds = [...new Set(items.map((i: any) => i.site_id as string))];
  const clicks = siteIds.length
    ? await ctx.q<{ page: string; cur: number; prev: number; cur_days: number }>(
        "SELECT page, sum(clicks) FILTER (WHERE date BETWEEN $2 AND $3)::int AS cur, sum(clicks) FILTER (WHERE date BETWEEN $4 AND $5)::int AS prev, count(DISTINCT date) FILTER (WHERE date BETWEEN $2 AND $3)::int AS cur_days FROM gsc_facts WHERE site_id = ANY($1) AND aggregation_type = 'page' GROUP BY page",
        [siteIds, PERIOD.start, PERIOD.end, PERIOD.prevStart, PERIOD.prevEnd]
      )
    : [];
  const names = await userNames(ctx, items.map((i: any) => i.expert_user_id));
  const out = items.map((i: any) => {
    const c = clicks.find((x) => x.page === i.target_url);
    return {
      ...i,
      expert_name: i.expert_user_id ? names.get(i.expert_user_id) ?? null : null,
      clicks: c?.cur ?? null,
      clicks_prev: c?.prev ?? null,
      clicks_days: c?.cur_days ?? null,
      clicks_reason_null: c ? null : "Chưa có dữ liệu GSC cấp trang cho URL này (không phải 0)",
      last_published_at: iso(i.last_published_at),
      last_verified_at: iso(i.last_verified_at),
      updated_at: iso(i.updated_at),
      bucket: Object.entries(BUCKETS).find(([, v]) => v.includes(i.state))?.[0] ?? "draft"
    };
  });
  return out;
}

const zRevisionInput = z.strictObject({
  base_revision_id: z.string().min(1).nullable(),
  expected_version: z.number().int().min(1).optional(),
  body: zContentBody,
  title: z.string().trim().min(3).max(300).optional(),
  slug: z.string().max(120).optional(),
  meta_title: z.string().trim().max(300).nullable().optional(),
  meta_description: z.string().trim().max(500).nullable().optional(),
  cta: z.string().trim().max(300).nullable().optional(),
  source: z.enum(["user", "autosave"]).default("user"),
  rationale: z.string().trim().max(300).optional()
});

const zCitation = z.strictObject({ chunk_id: z.string().min(1).max(80), claim_id: z.string().min(1).max(80).optional() });

async function resolveCitations(q: Queryable, projectId: string, cites: { chunk_id: string; claim_id?: string }[]) {
  if (!cites.length) return [];
  const chunks = await rows<{ id: string; document_id: string; locator: string; text: string; effective: boolean; rights: string; state: string; title: string }>(q, "SELECT c.id, c.document_id, c.locator, c.text, c.effective, d.rights, d.state, d.title FROM source_chunks c JOIN source_documents d ON d.id = c.document_id WHERE c.id = ANY($1) AND d.project_id = $2", [cites.map((c) => c.chunk_id), projectId]);
  return cites.map((c) => {
    const ch = chunks.find((x) => x.id === c.chunk_id);
    if (!ch) throw new DomainError("VALIDATION_FAILED", `Nguồn ${c.chunk_id} không tồn tại trong dự án`, { fieldErrors: { citations: "Nguồn không tồn tại" } });
    if (ch.rights !== "public" || ch.state !== "active" || !ch.effective) throw new DomainError("VALIDATION_FAILED", `Đoạn nguồn ${c.chunk_id} không được trích cho bài công khai (${ch.rights}, ${ch.state}${ch.effective ? "" : ", hết hiệu lực"})`, { fieldErrors: { citations: "Chỉ trích nguồn công khai còn hiệu lực" } });
    return { chunk_id: ch.id, document_id: ch.document_id, locator: ch.locator, title: ch.title, claim_id: c.claim_id ?? null };
  });
}

/** Patch ở dạng view: citation kèm đoạn nguồn để người duyệt đối chiếu. */
async function patchesView(ctx: Ctx, contentId: string) {
  const list = await ctx.q("SELECT * FROM content_patches WHERE content_id = $1 ORDER BY CASE status WHEN 'proposed' THEN 0 WHEN 'stale' THEN 1 ELSE 2 END, created_at DESC LIMIT 40", [contentId]);
  const chunkIds = [...new Set(list.flatMap((p: any) => (p.citations ?? []).map((c: any) => c.chunk_id).filter(Boolean)))];
  const chunks = chunkIds.length ? await ctx.q("SELECT c.id, c.locator, c.text, d.title, d.id AS document_id, d.rights FROM source_chunks c JOIN source_documents d ON d.id = c.document_id WHERE c.id = ANY($1)", [chunkIds]) : [];
  const names = await userNames(ctx, list.flatMap((p: any) => [p.created_by, p.decided_by]));
  return list.map((p: any) => ({
    ...p,
    created_at: iso(p.created_at),
    decided_at: iso(p.decided_at),
    created_by_name: names.get(p.created_by) ?? p.created_by,
    decided_by_name: p.decided_by ? names.get(p.decided_by) ?? p.decided_by : null,
    citations: (p.citations ?? []).map((c: any) => ({ ...c, chunk: chunks.find((x: any) => x.id === c.chunk_id) ?? null }))
  }));
}

export async function registerContent(app: FastifyInstance) {
  // ---------- S20 danh sách ----------
  app.get("/api/v1/content", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("content.read");
    const p = ctx.requireProject();
    const qs = req.query as Record<string, string | undefined>;
    const f = filtersOf(qs);
    const all = await listContent(ctx, f);
    const s = pickSort(qs.sort, LIST_SORT, "updated_at", "desc");
    const sorted = sortRows(all, s.key, s.dir);
    const pg = pageOf(sorted, qs.cursor, Number(qs.limit) || 25, `${p.id}:content:${JSON.stringify(f)}:${s.key}:${s.dir}`);
    // Đếm theo nhóm vòng đời trên cùng bộ lọc (trừ bucket) để thẻ tổng đúng phạm vi
    const base = f.bucket ? await listContent(ctx, { ...f, bucket: null }) : all;
    const counts = Object.fromEntries(Object.keys(BUCKETS).map((k) => [k, base.filter((x) => x.bucket === k).length]));
    const sites = await ctx.sites();
    return sendOk(reply, { items: pg.items, counts, total: all.length, sites: sites.map((x) => ({ id: x.id, domain: x.domain })), period: { start: PERIOD.start, end: PERIOD.end, prev_start: PERIOD.prevStart, prev_end: PERIOD.prevEnd } }, ctx.meta({ site_id: f.site_id, data_through: PERIOD.end, definition_version: "content_inventory_v1", warnings: ["Clicks là GSC cấp trang (Domain property) 28 ngày hoàn chỉnh; URL chưa có dữ liệu hiển thị N/A, không phải 0", "Archived là lưu trữ nội bộ: không xoá trang trên website"] }), { page: pg.page });
  });

  app.get("/api/v1/content/export.csv", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("content.read");
    const f = filtersOf(req.query as Record<string, string | undefined>);
    const all = await listContent(ctx, f);
    const csv = toCsv(all.map((r: any) => ({ id: r.id, title: r.title, url: r.target_url, type: r.content_type, intent: r.intent ?? "", state: r.state, author: r.author_display ?? "", current_revision: r.current_no ?? "", approved_revision: r.approved_no ?? "", published_revision: r.published_no ?? "", verified_at: r.last_verified_at ?? "", clicks_28d: r.clicks ?? "N/A", quality_score: r.quality_score ?? "", http_status: r.http_status ?? "", indexability: r.indexability ?? "" })), ["id", "title", "url", "type", "intent", "state", "author", "current_revision", "approved_revision", "published_revision", "verified_at", "clicks_28d", "quality_score", "http_status", "indexability"]);
    await ctx.tx((q) => ctx.audit(q, { action: "export.content_csv", object_type: "project", object_id: ctx.requireProject().id, summary: `Xuất CSV kho nội dung (${all.length} dòng, bộ lọc ${JSON.stringify(f)})` }));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="kho-noi-dung.csv"').send(`﻿${csv}`);
  });

  // ---------- S15 chi tiết cho trình biên tập ----------
  app.get("/api/v1/content/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("content.read");
    const p = ctx.requireProject();
    const id = (req.params as { id: string }).id;
    // PGlite một kết nối: nạp cache site TRƯỚC transaction (ctx.site trong tx không mở truy vấn lồng)
    await ctx.sites();
    const data = await ctx.tx(async (q) => {
      const item = await loadContent(q, p.id, id);
      const site = await ctx.site(item.site_id);
      const rev = await loadRevision(q, item.id, item.current_revision_id);
      const brief = item.brief_id ? (await rows(q, "SELECT id, title, status, intent, audience, unique_value, questions, outline, cta, evidence_refs, internal_links, acceptance, target_url, approved_hash, revision, expert_user_id FROM briefs WHERE id = $1", [item.brief_id]))[0] ?? null : null;
      const revisions = await rows(q, "SELECT id, revision_no, base_revision_id, body_hash, title, author_id, source, rationale, created_at FROM content_revisions WHERE content_id = $1 ORDER BY revision_no DESC", [item.id]);
      const gates = rev ? await computeGates(q, { item, rev, today: todayIn(ctx, site.timezone), domain: site.domain }) : null;
      const sources = await rows(q, "SELECT c.id, c.document_id, c.locator, c.text, d.title FROM source_chunks c JOIN source_documents d ON d.id = c.document_id WHERE d.project_id = $1 AND d.state = 'active' AND d.rights = 'public' AND c.effective ORDER BY d.title, c.locator LIMIT 60", [p.id]);
      const url = (await rows(q, "SELECT id, normalized_url, http_status, indexability, index_state, declared_canonical, google_canonical, in_sitemap, last_crawled_at FROM site_urls WHERE site_id = $1 AND (content_id = $2 OR normalized_url = $3) LIMIT 1", [item.site_id, item.id, item.target_url]))[0] ?? null;
      const schedule = (await rows(q, "SELECT id, local_datetime, timezone, utc_at, state FROM schedules WHERE content_id = $1 AND state NOT IN ('cancelled','failed') ORDER BY created_at DESC LIMIT 1", [item.id]))[0] ?? null;
      const ap = await loadApprovalState(q, item, rev, ctx.nowIso());
      const kw = item.primary_keyword_id ? (await rows(q, "SELECT text, intent, volume_point FROM keywords WHERE id = $1", [item.primary_keyword_id]))[0] ?? null : null;
      const cluster = item.cluster_id ? (await rows(q, "SELECT name FROM keyword_clusters WHERE id = $1", [item.cluster_id]))[0]?.name ?? null : null;
      return { item, site, rev, brief, revisions, gates, sources, url, schedule, ap, kw, cluster };
    });
    const names = await userNames(ctx, [...data.revisions.map((r: any) => r.author_id), data.item.author_user_id, data.item.expert_user_id, data.item.reviewer_user_id]);
    const patches = await patchesView(ctx, id);
    const editReason = !ctx.has("content.edit") ? "Cần quyền sửa nội dung (Writer/Editor)" : editBlockedReason(data.item.state);
    const { item } = data;
    return sendOk(reply, {
      content: { ...item, last_published_at: iso(item.last_published_at), last_verified_at: iso(item.last_verified_at), created_at: iso(item.created_at), updated_at: iso(item.updated_at), expert_name: item.expert_user_id ? names.get(item.expert_user_id) : null, reviewer_name: item.reviewer_user_id ? names.get(item.reviewer_user_id) : null },
      site: { id: data.site.id, domain: data.site.domain, timezone: data.site.timezone, cms_type: data.site.cms_type },
      revision: revisionView(data.rev),
      revisions: data.revisions.map((r: any) => ({ ...r, created_at: iso(r.created_at), author_name: names.get(r.author_id) ?? r.author_id, is_current: r.id === item.current_revision_id, is_approved: r.id === item.approved_revision_id, is_published: r.id === item.published_revision_id })),
      brief: data.brief,
      keyword: data.kw,
      cluster: data.cluster,
      patches,
      quality: data.gates ? { gates: data.gates.gates, summary: data.gates.summary, note: "Điểm kiểm tra nội bộ, không phải điểm Google; blocker không bị che bởi điểm" } : null,
      claims: data.gates?.claims ?? [],
      assets: data.gates?.assets ?? [],
      sources: data.sources,
      url: data.url ? { ...data.url, last_crawled_at: iso(data.url.last_crawled_at) } : null,
      schedule: data.schedule ? { ...data.schedule, utc_at: iso(data.schedule.utc_at) } : null,
      approvals: { required: data.ap.required, next: data.ap.next, valid_stages: Object.keys(data.ap.valid) },
      can: {
        edit: editReason === null,
        edit_reason: editReason,
        submit: ctx.has("content.submit") && ["drafting", "changes_requested"].includes(item.state) && Boolean(data.rev),
        submit_reason: !ctx.has("content.submit") ? "Cần quyền gửi duyệt" : !["drafting", "changes_requested"].includes(item.state) ? `Bài đang ở trạng thái ${item.state}` : null,
        ai_rewrite: ctx.has("agent.run"),
        ai_rewrite_reason: ctx.has("agent.run") ? null : "Cần quyền chạy agent (SEO Lead hoặc Content Strategist); writer nhận đề xuất ở panel AI",
        decide_patch: ctx.has("content.edit") && editBlockedReason(item.state) === null,
        propose_patch: (ctx.has("content.edit") || ctx.has("agent.run")) && editBlockedReason(item.state) === null
      }
    }, ctx.meta({ site_id: item.site_id }));
  });

  app.get("/api/v1/content/:id/revisions/:revId", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("content.read");
    const p = ctx.requireProject();
    const { id, revId } = req.params as { id: string; revId: string };
    const out = await ctx.tx(async (q) => {
      const item = await loadContent(q, p.id, id);
      const rev = await loadRevision(q, item.id, revId);
      if (!rev) throw new DomainError("NOT_FOUND");
      const cur = await loadRevision(q, item.id, item.current_revision_id);
      return { revision: revisionView(rev), current_revision_id: item.current_revision_id, diff_to_current: cur ? diffBodies(rev.body, cur.body) : [] };
    });
    const names = await userNames(ctx, [out.revision?.author_id]);
    return sendOk(reply, { ...out, author_name: out.revision ? names.get(out.revision.author_id) : null }, ctx.meta());
  });

  /** Lưu/autosave: base_revision_id phải là revision hiện tại; lệch → 409 kèm bản hiện tại để mở so sánh. */
  app.post("/api/v1/content/:id/revisions", { bodyLimit: 1024 * 1024 }, async (req, reply) =>
    withIdempotency(req, reply, "POST /content/:id/revisions", async () => {
      const ctx = req.ctx;
      ctx.require("content.edit");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = zRevisionInput.parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, id, true);
        if (body.expected_version !== undefined && item.current_revision_id === body.base_revision_id) assertVersion(item.version, body.expected_version, "Nội dung");
        const cur = await loadRevision(q, item.id, item.current_revision_id);
        if (cur && item.current_revision_id === body.base_revision_id) {
          const same = hashPayload(cur.body) === hashPayload(body.body) && (body.title ?? cur.title) === cur.title && (body.slug ?? cur.slug) === cur.slug && (body.meta_title === undefined || body.meta_title === item.meta_title) && (body.meta_description === undefined || body.meta_description === item.meta_description) && (body.cta === undefined || body.cta === item.cta);
          if (same) return { unchanged: true, revision_id: cur.id, revision_no: cur.revision_no, version: item.version, state: item.state };
        }
        const r = await createRevision(ctx, q, item, { body: body.body as ContentBody, title: body.title, slug: body.slug, meta_title: body.meta_title, meta_description: body.meta_description, cta: body.cta, source: body.source, rationale: body.rationale ?? null, base_revision_id: body.base_revision_id });
        return { unchanged: false, revision_id: r.revision.id, revision_no: r.revision.revision_no, body_hash: r.revision.body_hash, version: item.version + 1, state: r.state, invalidated_approvals: r.invalidated_approvals, stale_patches: r.stale_patches, invalidated_changesets: r.invalidated_changesets };
      });
      return { status: out.unchanged ? 200 : 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Hoàn tác: khôi phục nội dung của revision cũ bằng MỘT revision mới (source restore); lịch sử giữ nguyên. */
  app.post("/api/v1/content/:id/restore", async (req, reply) =>
    withIdempotency(req, reply, "POST /content/:id/restore", async () => {
      const ctx = req.ctx;
      ctx.require("content.edit");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ revision_id: z.string().min(1), base_revision_id: z.string().min(1), rationale: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, id, true);
        const old = await loadRevision(q, item.id, body.revision_id);
        if (!old) throw new DomainError("NOT_FOUND");
        if (old.id === item.current_revision_id) throw new DomainError("CONFLICT", "Đây đã là revision hiện tại");
        const r = await createRevision(ctx, q, item, { body: old.body, title: old.title, slug: item.published_revision_id ? item.slug : old.slug, meta_title: old.meta_title, meta_description: old.meta_description, source: "restore", rationale: body.rationale ?? `Khôi phục nội dung revision ${old.revision_no}`, base_revision_id: body.base_revision_id });
        return { revision_id: r.revision.id, revision_no: r.revision.revision_no, restored_from: old.revision_no, state: r.state, invalidated_approvals: r.invalidated_approvals };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/content/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /content/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("content.submit");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, id, true);
        assertVersion(item.version, body.expected_version, "Nội dung");
        const rev = await loadRevision(q, item.id, item.current_revision_id);
        if (!rev || !rev.body.blocks.some((b) => b.type !== "heading" && b.text.trim())) throw new DomainError("VALIDATION_FAILED", "Bài chưa có nội dung để gửi duyệt");
        assertTransition("content", CONTENT_TRANSITIONS, item.state, "factual_review");
        await q.query("UPDATE content_items SET state = 'factual_review', version = version + 1, updated_at = $2 WHERE id = $1", [item.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "content.submit", object_type: "content", object_id: item.id, summary: `Gửi duyệt revision ${rev.revision_no}${body.note ? `: ${body.note}` : ""}`, after: { revision_id: rev.id, body_hash: rev.body_hash } });
        await ctx.outbox(q, { aggregate_type: "content", aggregate_id: item.id, type: "ContentSubmitted", payload: { revision_id: rev.id } });
        return { id: item.id, state: "factual_review", version: item.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Vòng đời (S20/S21): chỉ các chuyển trạng thái quản trị; xuất bản/duyệt đi qua luồng riêng. */
  app.patch("/api/v1/content/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /content/:id", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "content.edit", "brief.manage", "review.decide");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), state: z.enum(["archived", "refresh_candidate", "monitoring"]).optional(), reason: z.string().trim().min(5).max(500).optional(), expert_user_id: z.string().min(1).nullable().optional(), reviewer_user_id: z.string().min(1).nullable().optional() }).parse(req.body ?? {});
      if (body.expert_user_id || body.reviewer_user_id) {
        const members = await projectMembers(ctx);
        for (const k of ["expert_user_id", "reviewer_user_id"] as const) if (body[k] && !members.some((m) => m.id === body[k])) throw new DomainError("VALIDATION_FAILED", "Người được giao không thuộc dự án", { fieldErrors: { [k]: "Không thuộc dự án" } });
      }
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, id, true);
        assertVersion(item.version, body.expected_version, "Nội dung");
        const sets: string[] = [];
        const params: unknown[] = [item.id];
        const add = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
        if (body.state) {
          if (!body.reason) throw new DomainError("VALIDATION_FAILED", "Cần lý do khi đổi trạng thái vòng đời", { fieldErrors: { reason: "Bắt buộc" } });
          assertTransition("content", CONTENT_TRANSITIONS, item.state, body.state);
          add("state", body.state);
          if (body.state === "refresh_candidate") add("refresh_reason", body.reason);
        }
        if (body.expert_user_id !== undefined) add("expert_user_id", body.expert_user_id);
        if (body.reviewer_user_id !== undefined) add("reviewer_user_id", body.reviewer_user_id);
        if (!sets.length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi");
        add("updated_at", ctx.nowIso());
        await q.query(`UPDATE content_items SET ${sets.join(", ")}, version = version + 1 WHERE id = $1`, params);
        await ctx.audit(q, { action: body.state ? `content.lifecycle_${body.state}` : "content.assign", object_type: "content", object_id: item.id, summary: body.state ? `${item.state} → ${body.state}: ${body.reason}${body.state === "archived" ? " (lưu trữ nội bộ, không gỡ trang trên website)" : ""}` : "Đổi người duyệt/chuyên gia", before: { state: item.state }, after: { state: body.state ?? item.state } });
        return { id: item.id, state: body.state ?? item.state, version: item.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Batch: xem trước rồi mới áp dụng (AC-S20-01) ----------
  const zBatch = z.strictObject({ action: z.enum(["refresh_candidate", "archived"]), content_ids: z.array(z.string().min(1)).min(1).max(200) });
  async function previewBatch(q: Queryable, projectId: string, action: "refresh_candidate" | "archived", ids: string[]) {
    const items = await rows<ContentRow>(q, "SELECT * FROM content_items WHERE project_id = $1 AND id = ANY($2) ORDER BY title", [projectId, ids]);
    if (items.length !== new Set(ids).size) throw new DomainError("NOT_FOUND", "Có nội dung không thuộc dự án hiện tại");
    const list = items.map((i) => {
      const ok = canTransition(CONTENT_TRANSITIONS, i.state, action);
      return { id: i.id, title: i.title, url: i.target_url, state: i.state, version: i.version, allowed: ok, reason: ok ? null : `Không chuyển được từ ${i.state} sang ${action}`, impact: action === "archived" ? "Lưu trữ nội bộ; trang trên website giữ nguyên (gỡ remote là quy trình khác cần quyền)" : "Đưa vào danh sách làm mới; không tự viết lại hay xuất bản" };
    });
    const hash = `sha256:${hashPayload({ action, items: list.map((x) => [x.id, x.state, x.version, x.allowed]) })}`;
    return { action, items: list, allowed: list.filter((x) => x.allowed).length, blocked: list.filter((x) => !x.allowed).length, preview_hash: hash };
  }

  app.post("/api/v1/content-batch-previews", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "content.edit", "brief.manage", "review.decide");
    const body = zBatch.parse(req.body ?? {});
    const out = await ctx.tx((q) => previewBatch(q, ctx.requireProject().id, body.action, body.content_ids));
    return sendOk(reply, out, ctx.meta());
  });

  app.post("/api/v1/content-batch", async (req, reply) =>
    withIdempotency(req, reply, "POST /content-batch", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "content.edit", "brief.manage", "review.decide");
      const body = z.strictObject({ ...zBatch.shape, preview_hash: z.string().min(10), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const pv = await previewBatch(q, ctx.requireProject().id, body.action, body.content_ids);
        if (pv.preview_hash !== body.preview_hash) throw new DomainError("PREVIEW_STALE", "Trạng thái nội dung đã đổi sau khi xem trước; xem trước lại");
        const results: { id: string; ok: boolean; reason: string | null }[] = [];
        for (const it of pv.items) {
          if (!it.allowed) { results.push({ id: it.id, ok: false, reason: it.reason }); continue; }
          await q.query(`UPDATE content_items SET state = $2, ${body.action === "refresh_candidate" ? "refresh_reason = $4," : ""} updated_at = $3, version = version + 1 WHERE id = $1`, body.action === "refresh_candidate" ? [it.id, body.action, ctx.nowIso(), body.reason] : [it.id, body.action, ctx.nowIso()]);
          await ctx.audit(q, { action: `content.lifecycle_${body.action}`, object_type: "content", object_id: it.id, summary: `Batch ${it.state} → ${body.action}: ${body.reason}` });
          results.push({ id: it.id, ok: true, reason: null });
        }
        return { action: body.action, applied: results.filter((r) => r.ok).length, skipped: results.filter((r) => !r.ok).length, results, status: results.every((r) => r.ok) ? "succeeded" : results.some((r) => r.ok) ? "partial" : "failed" };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Patch AI/người theo block ----------
  app.post("/api/v1/content-patches", async (req, reply) =>
    withIdempotency(req, reply, "POST /content-patches", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "content.edit", "agent.run");
      const p = ctx.requireProject();
      const body = z.strictObject({ content_id: z.string().min(1), block_id: z.string().min(1).max(40), base_revision_id: z.string().min(1), after_text: z.string().trim().min(1).max(20_000).optional(), rationale: z.string().trim().min(3).max(500).optional(), agent_run_id: z.string().min(1).optional(), citations: z.array(zCitation).max(10).optional() }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, body.content_id);
        const blocked = editBlockedReason(item.state);
        if (blocked) throw new DomainError("CONFLICT", blocked);
        if (item.current_revision_id !== body.base_revision_id) throw new DomainError("VERSION_CONFLICT", "Đề xuất dựa trên bản cũ; tải lại bản hiện tại rồi đề xuất lại", { context: { current_revision_id: item.current_revision_id } });
        const rev = (await loadRevision(q, item.id, item.current_revision_id))!;
        const block = rev.body.blocks.find((b) => b.id === body.block_id);
        if (!block) throw new DomainError("NOT_FOUND", `Không có block ${body.block_id}`);
        let cites = body.citations ?? [];
        let after = body.after_text;
        let rationale = body.rationale ?? null;
        if (body.agent_run_id) {
          const run = (await rows<{ id: string; agent_code: string; status: string; output: { summary?: string; evidence_refs?: { snapshot_id: string; locator?: string }[] } | null }>(q, "SELECT id, agent_code, status, output FROM agent_runs WHERE id = $1 AND project_id = $2", [body.agent_run_id, p.id]))[0];
          if (!run) throw new DomainError("NOT_FOUND", "Không có lượt chạy agent này trong dự án");
          if (run.agent_code !== "A07") throw new DomainError("VALIDATION_FAILED", "Chỉ tạo patch từ lượt chạy A07 Writer & Refresher");
          if (run.status !== "completed") throw new DomainError("CONFLICT", `Lượt chạy A07 đang ${run.status}: ${run.output?.summary ?? "chưa có đề xuất dùng được"}`);
          const refs = run.output?.evidence_refs ?? [];
          for (const r of refs) {
            const ch = (await rows<{ id: string; text: string }>(q, "SELECT c.id, c.text FROM source_chunks c JOIN source_documents d ON d.id = c.document_id WHERE c.document_id = $1 AND ($2::text IS NULL OR c.locator = $2 OR c.locator LIKE $2 || '%') AND d.project_id = $3 AND d.rights = 'public' AND d.state = 'active' AND c.effective ORDER BY c.id LIMIT 1", [r.snapshot_id, r.locator ?? null, p.id]))[0];
            if (!ch) continue;
            const claim = (await rows<{ claim_id: string }>(q, "SELECT claim_id FROM claim_evidence WHERE chunk_id = $1 LIMIT 1", [ch.id]))[0];
            if (!cites.some((c) => c.chunk_id === ch.id)) cites = [...cites, { chunk_id: ch.id, ...(claim ? { claim_id: claim.claim_id } : {}) }];
            if (!after) after = ch.text;
          }
          if (!cites.length) throw new DomainError("VALIDATION_FAILED", "Lượt chạy không có nguồn công khai còn hiệu lực để trích: không tạo patch không nguồn");
          rationale = rationale ?? run.output?.summary ?? "Đề xuất của A07";
        }
        if (!after) throw new DomainError("VALIDATION_FAILED", "Thiếu nội dung đề xuất", { fieldErrors: { after_text: "Bắt buộc" } });
        if (after === block.text) throw new DomainError("VALIDATION_FAILED", "Nội dung đề xuất giống hệt đoạn hiện tại");
        const resolved = await resolveCitations(q, p.id, cites);
        const pid = newId("pt");
        await q.query(
          "INSERT INTO content_patches (id, tenant_id, content_id, block_id, base_revision_id, before_text, after_text, rationale, citations, source, agent_run_id, status, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'proposed',$12,$13)",
          [pid, ctx.tenant.id, item.id, block.id, rev.id, block.text, after, rationale ?? "Đề xuất chỉnh sửa", JSON.stringify(resolved.map((c) => (c.claim_id ? { chunk_id: c.chunk_id, claim_id: c.claim_id } : { chunk_id: c.chunk_id }))), body.agent_run_id ? "ai" : "user", body.agent_run_id ?? null, ctx.user.id, ctx.nowIso()]
        );
        await ctx.audit(q, { action: "content.patch_propose", object_type: "content", object_id: item.id, summary: `Đề xuất sửa block ${block.id}${body.agent_run_id ? ` từ ${body.agent_run_id}` : ""} (${resolved.length} nguồn)`, actor_type: "user" });
        return { id: pid, status: "proposed", block_id: block.id, base_revision_id: rev.id, citations: resolved };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/content-patches/:id/accept", async (req, reply) =>
    withIdempotency(req, reply, "POST /content-patches/:id/accept", async () => {
      const ctx = req.ctx;
      ctx.require("content.edit");
      const p = ctx.requireProject();
      const pid = (req.params as { id: string }).id;
      z.strictObject({ expected_revision_id: z.string().min(1).optional() }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const patch = (await rows<{ id: string; content_id: string; block_id: string; base_revision_id: string; before_text: string; after_text: string; rationale: string; source: "ai" | "user"; status: string; citations: { chunk_id?: string; claim_id?: string }[]; agent_run_id: string | null }>(q, "SELECT * FROM content_patches WHERE id = $1", [pid]))[0];
        if (!patch) throw new DomainError("NOT_FOUND");
        const item = await loadContent(q, p.id, patch.content_id, true);
        if (patch.status !== "proposed") throw new DomainError("CONFLICT", `Patch đang ${patch.status}: không chấp nhận lại`);
        const rev = await loadRevision(q, item.id, item.current_revision_id);
        if (!rev) throw new DomainError("CONFLICT", "Bài chưa có revision");
        const res = applyPatch(rev.body, rev.id, { id: patch.id, block_id: patch.block_id, base_revision_id: patch.base_revision_id, before: patch.before_text, after: patch.after_text, rationale: patch.rationale, source: patch.source });
        if (!res.ok) {
          if (res.code === "VERSION_CONFLICT") await q.query("UPDATE content_patches SET status = 'stale' WHERE id = $1", [patch.id]);
          throw new DomainError(res.code, res.reason, { context: { current_revision_id: rev.id, patch_base_revision_id: patch.base_revision_id } });
        }
        const claimIds = (patch.citations ?? []).map((c) => c.claim_id).filter((c): c is string => Boolean(c));
        const body: ContentBody = { blocks: res.body.blocks.map((b) => (b.id === patch.block_id && claimIds.length ? { ...b, claim_ids: [...new Set([...(b.claim_ids ?? []), ...claimIds])] } : b)) };
        const r = await createRevision(ctx, q, item, { body, source: patch.source === "ai" ? "ai_patch" : "user", rationale: `Chấp nhận patch ${patch.id} cho block ${patch.block_id}: ${patch.rationale}`, base_revision_id: rev.id });
        await q.query("UPDATE content_patches SET status = 'accepted', decided_by = $2, decided_at = $3, resulting_revision_id = $4 WHERE id = $1", [patch.id, ctx.user.id, ctx.nowIso(), r.revision.id]);
        await ctx.audit(q, { action: "content.patch_accept", object_type: "content", object_id: item.id, summary: `Chấp nhận patch ${patch.id} (chỉ block ${patch.block_id}) → revision ${r.revision.revision_no}` });
        return { patch_id: patch.id, revision_id: r.revision.id, revision_no: r.revision.revision_no, state: r.state, stale_patches: r.stale_patches, invalidated_approvals: r.invalidated_approvals };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/content-patches/:id/reject", async (req, reply) =>
    withIdempotency(req, reply, "POST /content-patches/:id/reject", async () => {
      const ctx = req.ctx;
      ctx.require("content.edit");
      const p = ctx.requireProject();
      const pid = (req.params as { id: string }).id;
      const body = z.strictObject({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const patch = (await rows<{ id: string; content_id: string; status: string; block_id: string }>(q, "SELECT id, content_id, status, block_id FROM content_patches WHERE id = $1", [pid]))[0];
        if (!patch) throw new DomainError("NOT_FOUND");
        await loadContent(q, p.id, patch.content_id);
        if (!["proposed", "stale"].includes(patch.status)) throw new DomainError("CONFLICT", `Patch đang ${patch.status}`);
        await q.query("UPDATE content_patches SET status = 'rejected', decided_by = $2, decided_at = $3 WHERE id = $1", [patch.id, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "content.patch_reject", object_type: "content", object_id: patch.content_id, summary: `Từ chối patch ${patch.id} (block ${patch.block_id})${body.reason ? `: ${body.reason}` : ""}` });
        return { patch_id: patch.id, status: "rejected" };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Patch stale: áp lại trên bản hiện tại CHỈ khi đoạn gốc không đổi (tạo patch mới, giữ lịch sử). */
  app.post("/api/v1/content-patches/:id/rebase", async (req, reply) =>
    withIdempotency(req, reply, "POST /content-patches/:id/rebase", async () => {
      const ctx = req.ctx;
      ctx.require("content.edit");
      const p = ctx.requireProject();
      const pid = (req.params as { id: string }).id;
      const out = await ctx.tx(async (q) => {
        const patch = (await rows<any>(q, "SELECT * FROM content_patches WHERE id = $1", [pid]))[0];
        if (!patch) throw new DomainError("NOT_FOUND");
        const item = await loadContent(q, p.id, patch.content_id);
        if (!["stale", "proposed"].includes(patch.status)) throw new DomainError("CONFLICT", `Patch đang ${patch.status}`);
        if (patch.base_revision_id === item.current_revision_id) throw new DomainError("CONFLICT", "Patch đã dựa trên bản hiện tại");
        const rev = (await loadRevision(q, item.id, item.current_revision_id))!;
        const block = rev.body.blocks.find((b) => b.id === patch.block_id);
        if (!block || block.text !== patch.before_text) throw new DomainError("VERSION_CONFLICT", "Đoạn này đã đổi sau khi có đề xuất: cần viết lại đề xuất mới");
        const nid = newId("pt");
        await q.query("INSERT INTO content_patches (id, tenant_id, content_id, block_id, base_revision_id, before_text, after_text, rationale, citations, source, agent_run_id, status, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'proposed',$12,$13)", [nid, ctx.tenant.id, item.id, patch.block_id, rev.id, patch.before_text, patch.after_text, patch.rationale, JSON.stringify(patch.citations ?? []), patch.source, patch.agent_run_id, ctx.user.id, ctx.nowIso()]);
        await q.query("UPDATE content_patches SET status = 'stale' WHERE id = $1", [patch.id]);
        await ctx.audit(q, { action: "content.patch_rebase", object_type: "content", object_id: item.id, summary: `Áp lại patch ${patch.id} trên revision ${rev.revision_no} (đoạn gốc không đổi) → ${nid}` });
        return { id: nid, status: "proposed", base_revision_id: rev.id };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
