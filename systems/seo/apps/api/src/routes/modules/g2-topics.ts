/**
 * S10 Bản đồ chủ đề và thực thể: đồ thị node (pillar, supporting, product, persona, entity, question, url, evidence)
 * và cạnh có loại + lý do (supports, compares, solves, prerequisite, links_to). Coverage missing/planned/drafted/
 * published là kế hoạch nội bộ, tách khỏi chất lượng/hiệu suất; không phải điểm uy tín Google.
 * Mỗi locale/intent một primary URL: POST /url-mappings/validate báo trùng (không cấm URL hỗ trợ hợp lệ).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { INTENTS, urlInSite, type Intent } from "./g2-shared";
import { LOCALE_RE } from "./g2-keywords";

export const TOPIC_TYPES = ["pillar", "supporting", "product", "persona", "entity", "question", "url", "evidence"] as const;
export const RELATIONS = ["supports", "compares", "solves", "prerequisite", "links_to"] as const;
export const COVERAGE = ["missing", "planned", "drafted", "published"] as const;
const PRIMARY_TYPES = new Set(["pillar", "supporting"]);

interface TopicRow { id: string; site_id: string; locale: string; type: string; name: string; reader_goal: string | null; business_goal: string | null; intent: string | null; cluster_id: string | null; cluster_name: string | null; primary_url: string | null; coverage_state: string; quality_state: string | null; source: string | null; version: number; created_at: Date; updated_at: Date }

function normUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.toString();
  } catch {
    return u;
  }
}

export interface MappingIssue { severity: "error" | "warning"; code: string; message: string; topic_id?: string; topic_name?: string }

/** Kiểm tra URL chính cho một chủ đề: trùng primary cùng locale/intent là lỗi; khác intent là ứng viên review. */
export async function validateMapping(ctx: Ctx, site: SiteInfo, a: { locale: string; intent: string | null; url: string; topic_id?: string | null; type?: string | null; cluster_id?: string | null }) {
  const issues: MappingIssue[] = [];
  const url = normUrl(a.url);
  if (!urlInSite(site, url)) issues.push({ severity: "error", code: "OUT_OF_SITE", message: "URL không thuộc host đã xác minh của website" });
  const alt = url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
  const su = (await ctx.q<{ id: string; normalized_url: string; http_status: number | null; indexability: string; index_state: string; page_type: string; locale: string | null }>("SELECT id, normalized_url, http_status, indexability, index_state, page_type, locale FROM site_urls WHERE site_id = $1 AND normalized_url IN ($2, $3) LIMIT 1", [site.id, url, alt]))[0] ?? null;
  if (!su) issues.push({ severity: "warning", code: "NOT_IN_INVENTORY", message: "URL chưa có trong kho URL đã crawl; kiểm tra lại sau lần crawl tới" });
  else {
    if (su.http_status !== null && su.http_status >= 400) issues.push({ severity: "error", code: "HTTP_ERROR", message: `URL trả HTTP ${su.http_status}` });
    if (su.indexability !== "indexable" && su.indexability !== "unknown") issues.push({ severity: "warning", code: "NOT_INDEXABLE", message: `URL đang ${su.indexability}: không nên làm URL chính` });
    if (su.locale && su.locale !== a.locale) issues.push({ severity: "warning", code: "LOCALE_MISMATCH", message: `URL thuộc locale ${su.locale}, chủ đề thuộc ${a.locale}` });
  }
  if (!a.type || PRIMARY_TYPES.has(a.type)) {
    const others = await ctx.q<{ id: string; name: string; locale: string; intent: string | null; primary_url: string; cluster_id: string | null }>(
      "SELECT id, name, locale, intent, primary_url, cluster_id FROM topics WHERE site_id = $1 AND type IN ('pillar','supporting') AND primary_url IS NOT NULL AND id <> $2",
      [site.id, a.topic_id ?? ""]
    );
    for (const o of others) {
      const same = normUrl(o.primary_url) === url || normUrl(o.primary_url) === alt;
      if (same && o.locale === a.locale && (o.intent ?? null) === (a.intent ?? null)) issues.push({ severity: "error", code: "DUPLICATE_PRIMARY", message: `URL đã là URL chính của '${o.name}' cùng locale/intent`, topic_id: o.id, topic_name: o.name });
      else if (same && o.locale === a.locale) issues.push({ severity: "warning", code: "MULTI_INTENT_URL", message: `URL đang là URL chính của '${o.name}' với intent ${o.intent ?? "chưa rõ"}: ứng viên trùng intent, cần review (không tự gộp)`, topic_id: o.id, topic_name: o.name });
      else if (!same && a.cluster_id && o.cluster_id === a.cluster_id && o.locale === a.locale && (o.intent ?? null) === (a.intent ?? null)) issues.push({ severity: "warning", code: "CLUSTER_HAS_PRIMARY", message: `Cụm đã có URL chính khác (${o.primary_url}) cho cùng locale/intent ở '${o.name}'`, topic_id: o.id, topic_name: o.name });
    }
  }
  return { ok: !issues.some((i) => i.severity === "error"), url, issues, url_status: su ? { id: su.id, http_status: su.http_status, indexability: su.indexability, index_state: su.index_state, page_type: su.page_type, locale: su.locale } : null };
}

const zIntent = z.enum(INTENTS as [Intent, ...Intent[]]);

export async function registerTopics(app: FastifyInstance) {
  app.get("/api/v1/topic-graph", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("topic.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = z.object({ locale: z.string().max(10).optional() }).parse(req.query ?? {});
    const all = await ctx.q<TopicRow>("SELECT t.id, t.site_id, t.locale, t.type, t.name, t.reader_goal, t.business_goal, t.intent, t.cluster_id, c.name AS cluster_name, t.primary_url, t.coverage_state, t.quality_state, t.source, t.version, t.created_at, t.updated_at FROM topics t LEFT JOIN keyword_clusters c ON c.id = t.cluster_id WHERE t.project_id = $1 AND t.site_id = $2 ORDER BY t.type, t.name", [p.id, site.id]);
    const locales = [...new Set(all.map((t) => t.locale))].sort();
    const locale = qs.locale || (locales.includes(site.default_locale) ? site.default_locale : locales[0] ?? site.default_locale);
    const nodes = all.filter((t) => t.locale === locale);
    const ids = nodes.map((n) => n.id);
    const edges = ids.length ? await ctx.q<{ id: string; from_topic_id: string; to_topic_id: string; relation: string; reason: string | null; source: string; created_at: Date }>("SELECT id, from_topic_id, to_topic_id, relation, reason, source, created_at FROM topic_edges WHERE from_topic_id = ANY($1) OR to_topic_id = ANY($1) ORDER BY created_at, id", [ids]) : [];
    const urls = await ctx.q<{ normalized_url: string; http_status: number | null; indexability: string; index_state: string; page_type: string }>("SELECT normalized_url, http_status, indexability, index_state, page_type FROM site_urls WHERE site_id = $1", [site.id]);
    const kwCount = await ctx.q<{ cluster_id: string; n: number }>("SELECT cluster_id, count(*)::int AS n FROM cluster_members WHERE cluster_id = ANY($1) GROUP BY cluster_id", [nodes.map((n) => n.cluster_id).filter(Boolean)]);
    const nodeViews = nodes.map((t) => {
      const su = t.primary_url ? urls.find((u) => u.normalized_url === t.primary_url) ?? null : null;
      return { ...t, version: Number(t.version), created_at: iso(t.created_at), updated_at: iso(t.updated_at), keyword_count: t.cluster_id ? kwCount.find((k) => k.cluster_id === t.cluster_id)?.n ?? 0 : null, url_status: su ? { http_status: su.http_status, indexability: su.indexability, index_state: su.index_state, page_type: su.page_type } : null };
    });
    const by = (arr: { coverage_state: string }[]) => Object.fromEntries(COVERAGE.map((s) => [s, arr.filter((x) => x.coverage_state === s).length])) as Record<(typeof COVERAGE)[number], number>;
    const ratio = (c: Record<string, number>, total: number) => (total ? (c.published + c.drafted) / total : null);
    // Ma trận theo cụm hỗ trợ: chủ đề supporting + node trỏ tới nó (entity, question, url, evidence...)
    const matrix = nodes.filter((t) => t.type === "supporting").map((s) => {
      const childIds = new Set(edges.filter((e) => e.to_topic_id === s.id).map((e) => e.from_topic_id));
      const group = [s, ...nodes.filter((n) => childIds.has(n.id) && n.type !== "supporting" && n.type !== "pillar")];
      const c = by(group);
      return { topic_id: s.id, name: s.name, intent: s.intent, cluster_id: s.cluster_id, total: group.length, entities: group.filter((g) => g.type === "entity").length, urls_mapped: group.filter((g) => g.primary_url).length, ...c, coverage_plan: ratio(c, group.length), gaps: c.missing };
    });
    const cov = by(nodes);
    // Trùng URL chính (pillar/supporting) trong cùng locale/intent
    const prim = nodes.filter((n) => PRIMARY_TYPES.has(n.type) && n.primary_url);
    const conflicts: { url: string; topic_ids: string[]; names: string[]; severity: "error" | "warning"; message: string }[] = [];
    const byUrl = new Map<string, TopicRow[]>();
    for (const n of prim) byUrl.set(normUrl(n.primary_url!), [...(byUrl.get(normUrl(n.primary_url!)) ?? []), n]);
    for (const [u, ts] of byUrl) {
      if (ts.length < 2) continue;
      const sameIntent = new Set(ts.map((t) => t.intent ?? "")).size < ts.length;
      conflicts.push({ url: u, topic_ids: ts.map((t) => t.id), names: ts.map((t) => t.name), severity: sameIntent ? "error" : "warning", message: sameIntent ? "Nhiều chủ đề cùng locale/intent dùng chung URL chính" : "Một URL làm URL chính cho nhiều intent: ứng viên review" });
    }
    const missingPrimary = nodes.filter((n) => PRIMARY_TYPES.has(n.type) && !n.primary_url).map((n) => ({ id: n.id, name: n.name, type: n.type }));
    return sendOk(reply, {
      locale,
      locales,
      nodes: nodeViews,
      edges: edges.map((e) => ({ id: e.id, from: e.from_topic_id, to: e.to_topic_id, relation: e.relation, reason: e.reason, source: e.source, created_at: iso(e.created_at) })),
      coverage: { ...cov, total: nodes.length, coverage_plan: ratio(cov, nodes.length), definition: "(Đã đăng + đã có nháp) / tổng node theo kế hoạch nội bộ. Chất lượng và hiệu suất là chiều riêng; không phải điểm uy tín Google." },
      matrix,
      primary_conflicts: conflicts,
      missing_primary: missingPrimary,
      gaps: nodes.filter((n) => n.coverage_state === "missing").map((n) => ({ id: n.id, name: n.name, type: n.type, intent: n.intent })),
      summary: { topics: nodes.filter((n) => n.type === "pillar" || n.type === "supporting").length, pillars: nodes.filter((n) => n.type === "pillar").length, supporting: nodes.filter((n) => n.type === "supporting").length, entities: nodes.filter((n) => n.type === "entity").length, urls_mapped: nodes.filter((n) => n.primary_url).length, gaps: cov.missing }
    }, ctx.meta({ site_id: site.id, freshness: "unknown", completeness: "partial", definition_version: "topic_coverage_v1", warnings: ["Coverage nội bộ phản ánh kế hoạch, không phải điểm uy tín Google"] }));
  });

  app.post("/api/v1/url-mappings/validate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("topic.read");
    ctx.requireProject();
    const body = z.strictObject({ site_id: z.string().min(1), locale: z.string().regex(LOCALE_RE), intent: zIntent.nullable().optional(), url: z.string().url().max(500), topic_id: z.string().optional(), type: z.enum(TOPIC_TYPES).optional(), cluster_id: z.string().nullable().optional() }).parse(req.body ?? {});
    const site = await ctx.site(body.site_id);
    const r = await validateMapping(ctx, site, { locale: body.locale, intent: body.intent ?? null, url: body.url, topic_id: body.topic_id ?? null, type: body.type ?? null, cluster_id: body.cluster_id ?? null });
    return sendOk(reply, r, ctx.meta({ site_id: site.id }));
  });

  const zCreate = z.strictObject({
    site_id: z.string().min(1),
    locale: z.string().regex(LOCALE_RE),
    type: z.enum(TOPIC_TYPES),
    name: z.string().trim().min(2).max(200),
    intent: zIntent.nullable().optional(),
    reader_goal: z.string().trim().max(500).nullable().optional(),
    business_goal: z.string().trim().max(500).nullable().optional(),
    cluster_id: z.string().min(1).nullable().optional(),
    primary_url: z.string().url().max(500).nullable().optional(),
    coverage_state: z.enum(COVERAGE).optional(),
    quality_state: z.string().trim().max(200).nullable().optional(),
    source: z.string().trim().max(200).optional(),
    link: z.strictObject({ to_topic_id: z.string().min(1), relation: z.enum(RELATIONS), reason: z.string().trim().min(3).max(300) }).optional()
  });

  async function checkCluster(ctx: Ctx, clusterId: string | null | undefined, siteId: string, locale: string) {
    if (!clusterId) return;
    const c = (await ctx.q<{ site_id: string; locale: string }>("SELECT site_id, locale FROM keyword_clusters WHERE id = $1 AND project_id = $2", [clusterId, ctx.requireProject().id]))[0];
    if (!c) throw new DomainError("NOT_FOUND", "Không tìm thấy cụm trong dự án");
    if (c.site_id !== siteId || c.locale !== locale) throw new DomainError("VALIDATION_FAILED", "Cụm khác website hoặc locale", { fieldErrors: { cluster_id: "Khác locale/website" } });
  }

  app.post("/api/v1/topics", async (req, reply) =>
    withIdempotency(req, reply, "POST /topics", async () => {
      const ctx = req.ctx;
      ctx.require("topic.manage");
      const p = ctx.requireProject();
      const body = zCreate.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      await checkCluster(ctx, body.cluster_id, site.id, body.locale);
      let mapping: Awaited<ReturnType<typeof validateMapping>> | null = null;
      if (body.primary_url) {
        mapping = await validateMapping(ctx, site, { locale: body.locale, intent: body.intent ?? null, url: body.primary_url, type: body.type, cluster_id: body.cluster_id ?? null });
        if (!mapping.ok) throw new DomainError("CONFLICT", mapping.issues.filter((i) => i.severity === "error").map((i) => i.message).join("; "), { context: { issues: mapping.issues } });
      }
      if (body.link) {
        const to = (await ctx.q<{ id: string; site_id: string }>("SELECT id, site_id FROM topics WHERE id = $1 AND project_id = $2", [body.link.to_topic_id, p.id]))[0];
        if (!to) throw new DomainError("NOT_FOUND", "Không tìm thấy chủ đề đích của cạnh");
      }
      const id = newId("tp");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO topics (id, tenant_id, project_id, site_id, locale, type, name, reader_goal, business_goal, intent, cluster_id, primary_url, coverage_state, quality_state, source, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1,$16,$16)",
          [id, ctx.tenant.id, p.id, site.id, body.locale, body.type, body.name, body.reader_goal ?? null, body.business_goal ?? null, body.intent ?? null, body.cluster_id ?? null, mapping?.url ?? null, body.coverage_state ?? "missing", body.quality_state ?? null, body.source ?? `Nhập tay bởi ${ctx.user.name}`, now]
        );
        if (body.link) await q.query("INSERT INTO topic_edges (id, tenant_id, from_topic_id, to_topic_id, relation, source, reason, created_at) VALUES ($1,$2,$3,$4,$5,'user',$6,$7)", [newId("te"), ctx.tenant.id, id, body.link.to_topic_id, body.link.relation, body.link.reason, now]);
        await ctx.audit(q, { action: "topic.create", object_type: "topic", object_id: id, summary: `Thêm ${body.type} '${body.name}' (${body.locale})${body.primary_url ? ` với URL chính ${body.primary_url}` : ""}` });
      });
      return { status: 201, body: { data: { id, warnings: mapping?.issues.filter((i) => i.severity === "warning") ?? [] }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.patch("/api/v1/topics/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /topics/:id", async () => {
      const ctx = req.ctx;
      ctx.require("topic.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({
        expected_version: z.number().int().min(1),
        name: z.string().trim().min(2).max(200).optional(),
        intent: zIntent.nullable().optional(),
        reader_goal: z.string().trim().max(500).nullable().optional(),
        business_goal: z.string().trim().max(500).nullable().optional(),
        cluster_id: z.string().min(1).nullable().optional(),
        primary_url: z.string().url().max(500).nullable().optional(),
        coverage_state: z.enum(COVERAGE).optional(),
        quality_state: z.string().trim().max(200).nullable().optional()
      }).parse(req.body ?? {});
      const t = (await ctx.q<TopicRow>("SELECT t.*, NULL AS cluster_name FROM topics t WHERE t.id = $1 AND t.project_id = $2", [id, p.id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      assertVersion(t.version, body.expected_version, "Chủ đề");
      const site = await ctx.site(t.site_id);
      if (body.cluster_id !== undefined) await checkCluster(ctx, body.cluster_id, site.id, t.locale);
      const nextUrl = body.primary_url !== undefined ? body.primary_url : t.primary_url;
      const nextIntent = body.intent !== undefined ? body.intent : t.intent;
      let warnings: MappingIssue[] = [];
      if (nextUrl && (body.primary_url !== undefined || body.intent !== undefined)) {
        const m = await validateMapping(ctx, site, { locale: t.locale, intent: nextIntent, url: nextUrl, topic_id: id, type: t.type, cluster_id: body.cluster_id !== undefined ? body.cluster_id : t.cluster_id });
        if (!m.ok) throw new DomainError("CONFLICT", m.issues.filter((i) => i.severity === "error").map((i) => i.message).join("; "), { context: { issues: m.issues } });
        warnings = m.issues.filter((i) => i.severity === "warning");
      }
      await ctx.tx(async (q) => {
        await q.query(
          `UPDATE topics SET name = COALESCE($2, name), intent = CASE WHEN $3::boolean THEN $4 ELSE intent END, reader_goal = CASE WHEN $5::boolean THEN $6 ELSE reader_goal END,
             business_goal = CASE WHEN $7::boolean THEN $8 ELSE business_goal END, cluster_id = CASE WHEN $9::boolean THEN $10 ELSE cluster_id END,
             primary_url = CASE WHEN $11::boolean THEN $12 ELSE primary_url END, coverage_state = COALESCE($13, coverage_state), quality_state = CASE WHEN $14::boolean THEN $15 ELSE quality_state END,
             version = version + 1, updated_at = $16 WHERE id = $1`,
          [id, body.name ?? null, body.intent !== undefined, body.intent ?? null, body.reader_goal !== undefined, body.reader_goal ?? null, body.business_goal !== undefined, body.business_goal ?? null, body.cluster_id !== undefined, body.cluster_id ?? null, body.primary_url !== undefined, body.primary_url ? normUrl(body.primary_url) : null, body.coverage_state ?? null, body.quality_state !== undefined, body.quality_state ?? null, ctx.nowIso()]
        );
        await ctx.audit(q, { action: "topic.update", object_type: "topic", object_id: id, summary: `Sửa chủ đề '${t.name}'`, before: { name: t.name, intent: t.intent, primary_url: t.primary_url, coverage_state: t.coverage_state, quality_state: t.quality_state }, after: body });
      });
      return { status: 200, body: { data: { id, version: Number(t.version) + 1, warnings }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/topic-edges", async (req, reply) =>
    withIdempotency(req, reply, "POST /topic-edges", async () => {
      const ctx = req.ctx;
      ctx.require("topic.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ from_topic_id: z.string().min(1), to_topic_id: z.string().min(1), relation: z.enum(RELATIONS), reason: z.string().trim().min(3).max(300) }).parse(req.body ?? {});
      if (body.from_topic_id === body.to_topic_id) throw new DomainError("VALIDATION_FAILED", "Không nối một chủ đề với chính nó", { fieldErrors: { to_topic_id: "Trùng chủ đề nguồn" } });
      const ts = await ctx.q<{ id: string; name: string; site_id: string; locale: string }>("SELECT id, name, site_id, locale FROM topics WHERE id = ANY($1) AND project_id = $2", [[body.from_topic_id, body.to_topic_id], p.id]);
      if (ts.length !== 2) throw new DomainError("NOT_FOUND");
      if (ts[0].site_id !== ts[1].site_id) throw new DomainError("VALIDATION_FAILED", "Hai chủ đề thuộc hai website khác nhau");
      const dup = await ctx.q("SELECT id FROM topic_edges WHERE from_topic_id = $1 AND to_topic_id = $2 AND relation = $3", [body.from_topic_id, body.to_topic_id, body.relation]);
      if (dup.length) throw new DomainError("CONFLICT", "Cạnh cùng loại giữa hai chủ đề đã tồn tại");
      const id = newId("te");
      const from = ts.find((t) => t.id === body.from_topic_id)!;
      const to = ts.find((t) => t.id === body.to_topic_id)!;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO topic_edges (id, tenant_id, from_topic_id, to_topic_id, relation, source, reason, created_at) VALUES ($1,$2,$3,$4,$5,'user',$6,$7)", [id, ctx.tenant.id, body.from_topic_id, body.to_topic_id, body.relation, body.reason, ctx.nowIso()]);
        await ctx.audit(q, { action: "topic.edge_create", object_type: "topic_edge", object_id: id, summary: `Nối '${from.name}' ${body.relation} '${to.name}': ${body.reason}` });
      });
      return { status: 201, body: { data: { id, from: body.from_topic_id, to: body.to_topic_id, relation: body.relation, reason: body.reason, warnings: from.locale !== to.locale ? ["Hai chủ đề khác locale"] : [] }, meta: ctx.meta({ site_id: from.site_id }) } };
    }, { required: true })
  );

  app.delete("/api/v1/topic-edges/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /topic-edges/:id", async () => {
      const ctx = req.ctx;
      ctx.require("topic.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const e = (await ctx.q<{ id: string; relation: string; from_name: string; to_name: string }>("SELECT e.id, e.relation, f.name AS from_name, t.name AS to_name FROM topic_edges e JOIN topics f ON f.id = e.from_topic_id JOIN topics t ON t.id = e.to_topic_id WHERE e.id = $1 AND f.project_id = $2", [id, p.id]))[0];
      if (!e) throw new DomainError("NOT_FOUND");
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM topic_edges WHERE id = $1", [id]);
        await ctx.audit(q, { action: "topic.edge_delete", object_type: "topic_edge", object_id: id, summary: `Bỏ cạnh '${e.from_name}' ${e.relation} '${e.to_name}'` });
      });
      return { status: 200, body: { data: { id, deleted: true }, meta: ctx.meta() } };
    }, { required: true })
  );
}
