/**
 * S27 Schema và dữ liệu có cấu trúc: bản nháp theo URL/type sinh từ dữ kiện hiển thị; validate tách syntax,
 * semantic alignment (so với visible_facts) và eligibility. Không thêm rating/review không có trên trang;
 * valid không đảm bảo rich result. Sửa JSON-LD có expected_version; tạo changeset schema.patch (không tự áp dụng).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, requirementFor, validateStructuredData } from "@taki/domain";
import { createChangeset } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion, gatewayCtx, siteFromQuery } from "../../lib/scope";
import type { Ctx } from "../../context";
import { pathOf, requireAny, userNames } from "./g4-common";

export const SCHEMA_TYPES = ["Article", "BlogPosting", "BreadcrumbList", "Course", "FAQPage", "LocalBusiness", "Organization", "Person", "Product"] as const;
const GENERATABLE = ["Article", "BlogPosting", "BreadcrumbList", "Course", "Organization", "Product"];
const zFacts = z.record(z.string().trim().min(1).max(60), z.union([z.string().max(1000), z.number(), z.null()])).refine((r) => Object.keys(r).length <= 30, "Tối đa 30 dữ kiện");
type Facts = Record<string, string | number | null>;

interface DraftRow { id: string; site_id: string; url: string; url_id: string | null; schema_type: string; json_ld: string; visible_facts: Facts; status: string; template_version: string | null; created_by: string; created_at: Date; updated_at: Date; version: number; changeset_id: string | null }

const str = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === "object" ? (typeof (v as { name?: unknown }).name === "string" ? (v as { name: string }).name : null) : String(v));

/** Validate đầy đủ: domain validator (syntax, semantic cấp 1, eligibility) + đối chiếu thuộc tính lồng (offers, provider, author). */
export function validateDraft(jsonText: string, visible: Facts) {
  const v = validateStructuredData(jsonText, visible);
  const mismatches = [...v.semantic.mismatches];
  const compared: { property: string; markup: string | null; visible: string | null; ok: boolean | null }[] = [];
  let obj: Record<string, unknown> | null = null;
  try {
    obj = JSON.parse(jsonText) as Record<string, unknown>;
  } catch {
    obj = null;
  }
  if (obj) {
    const offers = (Array.isArray(obj.offers) ? obj.offers[0] : obj.offers) as Record<string, unknown> | undefined;
    const nested: [string, unknown][] = [
      ["provider", obj.provider],
      ["author", obj.author],
      ["price", offers?.price],
      ["priceCurrency", offers?.priceCurrency],
      ["availability", offers?.availability]
    ];
    for (const [k, raw] of nested) {
      if (raw === undefined) continue;
      const m = str(raw);
      const vis = visible[k];
      if (vis === undefined || vis === null) {
        if (["price", "priceCurrency", "availability"].includes(k)) mismatches.push(`${k} trong markup ("${m}") không có trên trang`);
        compared.push({ property: k, markup: m, visible: null, ok: ["price", "priceCurrency", "availability"].includes(k) ? false : null });
        continue;
      }
      const ok = k === "price" ? Number(m) === Number(vis) : String(m).trim() === String(vis).trim();
      if (!ok) mismatches.push(k === "price" ? `Giá không khớp: ${m} (schema) và ${vis} (hiển thị)` : `${k} trong markup ("${m}") khác nội dung hiển thị ("${vis}")`);
      compared.push({ property: k, markup: m, visible: String(vis), ok });
    }
    for (const [k, val] of Object.entries(obj)) {
      if (k.startsWith("@") || ["provider", "author", "offers"].includes(k)) continue;
      if (k === "aggregateRating" || k === "review") {
        compared.push({ property: k, markup: "có trong markup", visible: visible[k] === undefined || visible[k] === null ? null : String(visible[k]), ok: visible[k] !== undefined && visible[k] !== null });
        continue;
      }
      if (typeof val === "string" || typeof val === "number") compared.push({ property: k, markup: String(val), visible: visible[k] === undefined || visible[k] === null ? null : String(visible[k]), ok: visible[k] === undefined || visible[k] === null ? null : String(visible[k]) === String(val) });
    }
  }
  const semantic = obj ? { ok: mismatches.length === 0, mismatches: [...new Set(mismatches)] } : { ok: false, mismatches: ["Chưa đọc được JSON nên chưa đối chiếu được với nội dung hiển thị"] };
  const blockers = [...v.syntax.errors.map((e) => `Cú pháp: ${e}`), ...semantic.mismatches.map((m) => `Nội dung: ${m}`)];
  return { type: v.type, syntax: v.syntax, semantic, eligibility: { ...v.eligibility, note: `${v.eligibility.note}. Markup hợp lệ không bảo đảm kết quả nâng cao.` }, compared, blockers, publishable: v.syntax.ok && semantic.ok };
}

/** Sinh JSON-LD chỉ từ dữ kiện hiển thị; không bao giờ thêm rating/review. */
function generate(type: string, url: string, facts: Facts): Record<string, unknown> {
  const f = (k: string) => (facts[k] === undefined || facts[k] === null || facts[k] === "" ? undefined : facts[k]);
  const base: Record<string, unknown> = { "@context": "https://schema.org", "@type": type };
  if (type === "Course") Object.assign(base, { name: f("name"), description: f("description"), provider: f("provider") ? { "@type": "Organization", name: f("provider") } : undefined });
  if (type === "Article" || type === "BlogPosting") Object.assign(base, { headline: f("headline") ?? f("name"), author: f("author") ? { "@type": "Person", name: f("author") } : undefined, datePublished: f("datePublished"), dateModified: f("dateModified") });
  if (type === "Organization") Object.assign(base, { name: f("name"), url: f("url") ?? new URL(url).origin + "/" });
  if (type === "Product") Object.assign(base, { name: f("name"), description: f("description"), offers: f("price") !== undefined ? { "@type": "Offer", price: f("price"), priceCurrency: f("priceCurrency"), availability: f("availability") } : undefined });
  if (type === "BreadcrumbList") {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const origin = new URL(url).origin;
    base.itemListElement = [{ "@type": "ListItem", position: 1, name: String(f("home") ?? "Trang chủ"), item: `${origin}/` }, ...parts.map((p, i) => ({ "@type": "ListItem", position: i + 2, name: i === parts.length - 1 ? String(f("name") ?? p) : p, item: `${origin}/${parts.slice(0, i + 1).join("/")}/` }))];
  }
  return JSON.parse(JSON.stringify(base));
}

function view(d: DraftRow, names: Map<string, string>) {
  const v = validateDraft(d.json_ld, d.visible_facts ?? {});
  return { ...d, path: pathOf(d.url), created_at: iso(d.created_at), updated_at: iso(d.updated_at), created_by_name: names.get(d.created_by) ?? d.created_by, validation: v };
}

async function loadDraft(ctx: Ctx, id: string): Promise<DraftRow> {
  const d = (await ctx.q<DraftRow>("SELECT id, site_id, url, url_id, schema_type, json_ld, visible_facts, status, template_version, created_by, created_at, updated_at, version, changeset_id FROM schema_drafts WHERE id = $1", [id]))[0];
  if (!d) throw new DomainError("NOT_FOUND");
  await ctx.site(d.site_id);
  return d;
}

export async function registerSchema(app: FastifyInstance) {
  app.get("/api/v1/schema-drafts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = req.query as { type?: string; status?: string; url_id?: string };
    const rows = await ctx.q<DraftRow>("SELECT id, site_id, url, url_id, schema_type, json_ld, visible_facts, status, template_version, created_by, created_at, updated_at, version, changeset_id FROM schema_drafts WHERE site_id = $1 ORDER BY url, updated_at DESC", [site.id]);
    const names = await userNames(ctx, rows.map((r) => r.created_by));
    const all = rows.map((r) => view(r, names));
    const items = all.filter((r) => (!qs.type || r.schema_type === qs.type) && (!qs.status || r.status === qs.status) && (!qs.url_id || r.url_id === qs.url_id));
    const urls = await ctx.q<{ id: string; normalized_url: string; path: string; title: string | null; h1: string | null; meta_description: string | null; page_type: string }>("SELECT id, normalized_url, path, title, h1, meta_description, page_type FROM site_urls WHERE site_id = $1 AND indexability = 'indexable' ORDER BY path", [site.id]);
    const cs = all.filter((d) => d.changeset_id).map((d) => d.changeset_id!);
    const changesets = cs.length ? await ctx.q<{ id: string; status: string; risk: string }>("SELECT id, status, risk FROM changesets WHERE id = ANY($1)", [cs]) : [];
    return sendOk(reply, {
      items: items.map((d) => ({ ...d, changeset: changesets.find((c) => c.id === d.changeset_id) ?? null })),
      summary: {
        drafts: all.length,
        syntax_ok: all.filter((d) => d.validation.syntax.ok).length,
        semantic_blocked: all.filter((d) => d.validation.syntax.ok && !d.validation.semantic.ok).length,
        publishable: all.filter((d) => d.validation.publishable).length,
        types: [...new Set(all.map((d) => d.schema_type))]
      },
      types: SCHEMA_TYPES.map((t) => ({ type: t, generatable: GENERATABLE.includes(t), reason: GENERATABLE.includes(t) ? null : "Cần dữ kiện có cấu trúc (hỏi đáp, địa chỉ) do người nhập: chưa sinh tự động" })),
      urls: urls.map((u) => ({ id: u.id, url: u.normalized_url, path: u.path, title: u.title, h1: u.h1, page_type: u.page_type, suggested_facts: { name: u.h1 ?? u.title, description: u.meta_description } })),
      rules: ["Chỉ dùng dữ kiện hiển thị trên trang", "Không thêm rating/review nếu trang không hiển thị", "Validate tách cú pháp, nội dung và điều kiện hiển thị", "Markup hợp lệ không bảo đảm kết quả nâng cao trên Google"],
      can: { edit: ctx.has("technical.change") || ctx.has("publish.request"), changeset: ctx.has("publish.request") }
    }, ctx.meta({ site_id: site.id }));
  });

  app.post("/api/v1/schema-validations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    ctx.requireProject();
    const body = z.strictObject({ json_ld: z.string().min(2).max(20_000), visible_facts: zFacts }).parse(req.body ?? {});
    return sendOk(reply, validateDraft(body.json_ld, body.visible_facts), ctx.meta());
  });

  app.post("/api/v1/schema-drafts", async (req, reply) =>
    withIdempotency(req, reply, "POST /schema-drafts", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "technical.change", "publish.request");
      ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), url_id: z.string().min(1), schema_type: z.enum(SCHEMA_TYPES), visible_facts: zFacts }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const u = (await ctx.q<{ id: string; normalized_url: string; template: string | null }>("SELECT id, normalized_url, template FROM site_urls WHERE id = $1 AND site_id = $2", [body.url_id, site.id]))[0];
      if (!u) throw new DomainError("NOT_FOUND");
      if (!GENERATABLE.includes(body.schema_type)) throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa sinh tự động ${body.schema_type}: cần dữ kiện có cấu trúc do người nhập`);
      const facts = Object.fromEntries(Object.entries(body.visible_facts).filter(([k]) => k !== "aggregateRating" && k !== "review"));
      const json = JSON.stringify(generate(body.schema_type, u.normalized_url, facts), null, 2);
      const v = validateDraft(json, facts);
      const id = newId("sd");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO schema_drafts (id, tenant_id, site_id, url, url_id, schema_type, json_ld, visible_facts, syntax, semantic, eligibility, status, template_version, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,1)", [id, ctx.tenant.id, site.id, u.normalized_url, u.id, body.schema_type, json, JSON.stringify(facts), JSON.stringify(v.syntax), JSON.stringify(v.semantic), JSON.stringify(v.eligibility), v.publishable ? "valid" : "invalid", u.template, ctx.user.id, now]);
        await ctx.audit(q, { action: "schema_draft.generate", object_type: "schema_draft", object_id: id, summary: `Sinh bản nháp ${body.schema_type} cho ${pathOf(u.normalized_url)} từ ${Object.keys(facts).length} dữ kiện hiển thị` });
      });
      return { status: 201, body: { data: { id, json_ld: json, status: v.publishable ? "valid" : "invalid", validation: v, version: 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.put("/api/v1/schema-drafts/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /schema-drafts/:id", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "technical.change", "publish.request");
      ctx.requireProject();
      const body = z.strictObject({ json_ld: z.string().min(2).max(20_000), visible_facts: zFacts.optional(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const d = await loadDraft(ctx, (req.params as { id: string }).id);
      assertVersion(d.version, body.expected_version, "Bản nháp schema");
      const facts = body.visible_facts ?? d.visible_facts;
      const v = validateDraft(body.json_ld, facts);
      const status = v.publishable ? "valid" : "invalid";
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE schema_drafts SET json_ld = $3, visible_facts = $4, syntax = $5, semantic = $6, eligibility = $7, status = $8, changeset_id = NULL, updated_at = $9, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [d.id, body.expected_version, body.json_ld, JSON.stringify(facts), JSON.stringify(v.syntax), JSON.stringify(v.semantic), JSON.stringify(v.eligibility), status, ctx.nowIso()]);
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa được người khác sửa");
        await ctx.audit(q, { action: "schema_draft.edit", object_type: "schema_draft", object_id: d.id, summary: `Sửa JSON-LD ${d.schema_type} ${pathOf(d.url)}: ${status}${d.changeset_id ? ` (changeset ${d.changeset_id} cũ không tự cập nhật)` : ""}`, before: { json_ld: d.json_ld }, after: { json_ld: body.json_ld } });
      });
      return { status: 200, body: { data: { id: d.id, status, version: d.version + 1, validation: v, previous_changeset_id: d.changeset_id }, meta: ctx.meta({ site_id: d.site_id }) } };
    }, { required: true })
  );

  app.post("/api/v1/schema-drafts/:id/changeset", async (req, reply) =>
    withIdempotency(req, reply, "POST /schema-drafts/:id/changeset", async () => {
      const ctx = req.ctx;
      ctx.require("publish.request");
      ctx.requireProject();
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const d = await loadDraft(ctx, (req.params as { id: string }).id);
      assertVersion(d.version, body.expected_version, "Bản nháp schema");
      const v = validateDraft(d.json_ld, d.visible_facts ?? {});
      if (!v.publishable) throw new DomainError("HARD_BLOCKER", `Schema còn lỗi chặn: ${v.blockers.join("; ")}`, { context: { syntax: v.syntax, semantic: v.semantic } });
      if (d.changeset_id) {
        const ex = (await ctx.q<{ status: string }>("SELECT status FROM changesets WHERE id = $1", [d.changeset_id]))[0];
        if (ex && !["cancelled", "failed", "invalidated"].includes(ex.status)) throw new DomainError("CONFLICT", `Bản nháp đã có changeset ${d.changeset_id} (${ex.status})`);
      }
      const site = await ctx.site(d.site_id);
      const lastObs = (await ctx.q<{ structured_data: string[]; fetched_at: Date }>("SELECT o.structured_data, o.fetched_at FROM crawl_observations o JOIN crawl_runs r ON r.id = o.crawl_run_id WHERE r.site_id = $1 AND o.url = $2 ORDER BY o.fetched_at DESC LIMIT 1", [site.id, d.url]))[0] ?? null;
      const cs = await ctx.tx(async (q) => {
        const c = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: site.id,
          operation: "schema.patch",
          title: `Cập nhật schema ${d.schema_type} ${pathOf(d.url)}`,
          target_ids: [d.url_id ?? d.id],
          scope_urls: [d.url],
          before_snapshot: { structured_data: lastObs?.structured_data ?? [], observed_at: lastObs ? iso(lastObs.fetched_at) : null },
          after_payload: { draft_id: d.id, draft_version: d.version, schema_type: d.schema_type, json_ld: d.json_ld, visible_facts: d.visible_facts, validation: { syntax: v.syntax.ok, semantic: v.semantic.ok, eligibility: v.eligibility.status } },
          mode: "execute"
        });
        await q.query("UPDATE schema_drafts SET changeset_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, c.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "schema_draft.changeset", object_type: "schema_draft", object_id: d.id, summary: `Tạo changeset ${c.id} (schema.patch, rủi ro ${c.risk}); chưa áp dụng` });
        return c;
      });
      return { status: 201, body: { data: { changeset_id: cs.id, risk: cs.risk, status: cs.status, approval_requirement: requirementFor(cs.risk, { twoPersonForCritical: ctx.tenant.two_person_rule }), href: `/publishing/${cs.id}`, version: d.version + 1, note: "Changeset chưa áp dụng. Markup hợp lệ không bảo đảm kết quả nâng cao." }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
