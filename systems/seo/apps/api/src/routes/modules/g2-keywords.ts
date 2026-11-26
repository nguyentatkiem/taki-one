/**
 * S08 Kho từ khoá và nhu cầu: danh sách theo site + locale (lọc, sort, cursor), xuất CSV chống formula injection,
 * nhập CSV có preview schema + dedupe theo keywordIdentity(locale) + giữ/gộp khi trùng, nghiên cứu mở rộng qua
 * provider mock có giữ chỗ ngân sách 'keyword', sửa intent/business_fit/mapped_url/nhãn/cụm với expected_version.
 * Volume/difficulty là ước tính của provider; thiếu volume là N/A, không phải 0 nhu cầu (T038).
 * Cùng chữ khác locale là hai từ khoá (T037).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { DEFAULT_PRIORITY_MODEL, keywordIdentity, newId, priorityScore, toCsv, volumeLabel } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { applyMapping, type MappingUpdate } from "./g2-mapping";
import { INTENTS, UNIT_COST, assertBudget, budgetView, insertFinishedJob, loadBudget, mockKeywordSuggestions, normHeader, parseCsv, reserve, settleReservation, urlInSite, type Intent } from "./g2-shared";

export const LOCALE_RE = /^[a-z]{2,3}-[A-Z]{2}$/;
const zLabel = z.string().trim().min(1).max(40);

interface KwRow {
  id: string; site_id: string; locale: string; text: string; normalized_text: string; is_brand: boolean; intent: string | null; job_to_be_done: string | null;
  volume_point: number | null; volume_low: number | null; volume_high: number | null; volume_source: string | null; volume_period: string | null; volume_geo: string | null;
  difficulty: number | null; difficulty_source: string | null; business_fit: number | null; current_position: number | null; mapped_url: string | null;
  cluster_id: string | null; cluster_name: string | null; status: string; labels: string[]; provenance: { source: string; at?: string; [k: string]: unknown }[];
  created_at: Date; updated_at: Date; version: number;
}

const KW_SELECT = `SELECT k.id, k.site_id, k.locale, k.text, k.normalized_text, k.is_brand, k.intent, k.job_to_be_done, k.volume_point, k.volume_low, k.volume_high,
  k.volume_source, k.volume_period, k.volume_geo, k.difficulty::float AS difficulty, k.difficulty_source, k.business_fit::float AS business_fit,
  k.current_position::float AS current_position, k.mapped_url, k.cluster_id, c.name AS cluster_name, k.status, k.labels, k.provenance, k.created_at, k.updated_at, k.version
  FROM keywords k LEFT JOIN keyword_clusters c ON c.id = k.cluster_id`;

/** Demand chuẩn hoá theo log volume; thiếu volume → null (không thành 0). */
function demandOf(v: number | null): number | null {
  if (v === null || v === undefined) return null;
  return Math.max(0, Math.min(1, Math.log10(Math.max(1, v)) / 5));
}
function opportunityOf(pos: number | null): number | null {
  if (pos === null || pos === undefined) return null;
  return pos <= 3 ? 0.3 : pos <= 10 ? 0.8 : pos <= 20 ? 0.6 : 0.4;
}

export function keywordView(k: KwRow) {
  const vol = { point: k.volume_point, low: k.volume_low, high: k.volume_high };
  const hasVol = k.volume_point !== null || k.volume_low !== null || k.volume_high !== null;
  const pr = priorityScore({ business_fit: k.business_fit, demand: demandOf(k.volume_point ?? k.volume_low), opportunity: opportunityOf(k.current_position), evidence: null, effort: null }, DEFAULT_PRIORITY_MODEL);
  const prov = Array.isArray(k.provenance) ? k.provenance : [];
  const lastObs = prov.map((p) => p.at).filter((x): x is string => typeof x === "string").sort().at(-1) ?? null;
  return {
    id: k.id,
    site_id: k.site_id,
    locale: k.locale,
    text: k.text,
    normalized_text: k.normalized_text,
    is_brand: k.is_brand,
    intent: k.intent,
    job_to_be_done: k.job_to_be_done,
    volume: { point: k.volume_point, low: k.volume_low, high: k.volume_high, available: hasVol, label: volumeLabel(hasVol ? vol : null), source: k.volume_source, period: k.volume_period, geo: k.volume_geo, estimate: true },
    volume_point: k.volume_point,
    difficulty: { value: k.difficulty, source: k.difficulty_source },
    business_fit: k.business_fit,
    current_position: k.current_position,
    mapped_url: k.mapped_url,
    cluster: k.cluster_id ? { id: k.cluster_id, name: k.cluster_name } : null,
    status: k.status,
    labels: k.labels ?? [],
    provenance: prov,
    last_observed_at: lastObs,
    priority: { score: pr.score, confidence: pr.confidence, missing: pr.missing, model_version: pr.model_version, note: pr.note },
    priority_score: pr.score,
    version: Number(k.version),
    created_at: iso(k.created_at),
    updated_at: iso(k.updated_at)
  };
}

const zListQuery = z.object({
  site_id: z.string().optional(),
  locale: z.string().max(10).optional(),
  intent: z.string().max(20).optional(),
  brand: z.enum(["brand", "non_brand", ""]).optional(),
  cluster_id: z.string().max(80).optional(),
  status: z.string().max(20).optional(),
  volume: z.enum(["has", "none", ""]).optional(),
  label: z.string().max(40).optional(),
  q: z.string().max(120).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

async function loadFiltered(ctx: Ctx, site: SiteInfo, qs: z.infer<typeof zListQuery>) {
  const p = ctx.requireProject();
  const all = await ctx.q<KwRow>(`${KW_SELECT} WHERE k.project_id = $1 AND k.site_id = $2`, [p.id, site.id]);
  const needle = qs.q ? keywordIdentity(qs.q, "x").normalized_text : "";
  const rows = all.filter((k) =>
    (!qs.locale || k.locale === qs.locale) &&
    (!qs.intent || (qs.intent === "none" ? k.intent === null : k.intent === qs.intent)) &&
    (!qs.brand || (qs.brand === "brand" ? k.is_brand : !k.is_brand)) &&
    (!qs.cluster_id || (qs.cluster_id === "none" ? !k.cluster_id : k.cluster_id === qs.cluster_id)) &&
    (!qs.status || k.status === qs.status) &&
    (!qs.volume || (qs.volume === "has" ? k.volume_point !== null || k.volume_low !== null : k.volume_point === null && k.volume_low === null)) &&
    (!qs.label || (k.labels ?? []).includes(qs.label)) &&
    (!needle || k.normalized_text.includes(needle) || (k.mapped_url ?? "").toLowerCase().includes(needle))
  );
  return { all, rows };
}

export async function registerKeywords(app: FastifyInstance) {
  app.get("/api/v1/keywords", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("keyword.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = zListQuery.parse(req.query ?? {});
    const { all, rows } = await loadFiltered(ctx, site, qs);
    const sort = pickSort(qs.sort, ["text", "volume_point", "business_fit", "current_position", "priority_score", "updated_at"] as const, "volume_point", "desc");
    const views = sortRows(rows.map(keywordView), sort.key, sort.dir);
    const filters = { site: site.id, locale: qs.locale ?? "", intent: qs.intent ?? "", brand: qs.brand ?? "", cluster_id: qs.cluster_id ?? "", status: qs.status ?? "", volume: qs.volume ?? "", label: qs.label ?? "", q: qs.q ?? "", sort: `${sort.dir === "desc" ? "-" : ""}${sort.key}` };
    const { items, page } = pageOf(views, qs.cursor, qs.limit ?? 25, `${p.id}:kw:${JSON.stringify(filters)}`);
    const clusters = await ctx.q<{ id: string; name: string; locale: string; status: string }>("SELECT id, name, locale, status FROM keyword_clusters WHERE project_id = $1 AND site_id = $2 AND status = 'active' ORDER BY name", [p.id, site.id]);
    const byIntent: Record<string, { count: number; volume: number; na: number }> = {};
    for (const k of rows) {
      const key = k.intent ?? "none";
      byIntent[key] ??= { count: 0, volume: 0, na: 0 };
      byIntent[key].count++;
      if (k.volume_point === null) byIntent[key].na++;
      else byIntent[key].volume += k.volume_point;
    }
    const runs = await ctx.q<{ id: string; state: string; params: unknown; result: unknown; error: string | null; created_at: Date; finished_at: Date | null; estimated_minor: string; actual_minor: string | null; created_by: string }>(
      "SELECT id, state, params, result, error, created_at, finished_at, estimated_minor::text AS estimated_minor, actual_minor::text AS actual_minor, created_by FROM research_runs WHERE project_id = $1 AND site_id = $2 AND kind = 'keyword_research' ORDER BY created_at DESC LIMIT 5",
      [p.id, site.id]
    );
    const canCost = ctx.has("cost.read");
    const lastUpdate = all.map((k) => iso(k.updated_at)!).sort().at(-1) ?? null;
    return sendOk(reply, {
      items,
      summary: {
        total_in_site: all.length,
        filtered: rows.length,
        with_volume: rows.filter((k) => k.volume_point !== null || k.volume_low !== null).length,
        without_volume: rows.filter((k) => k.volume_point === null && k.volume_low === null).length,
        clusters: clusters.length,
        unclustered: rows.filter((k) => !k.cluster_id).length,
        labels: [...new Set(all.flatMap((k) => k.labels ?? []))].length,
        brand: rows.filter((k) => k.is_brand).length,
        by_intent: byIntent,
        volume_note: "Volume và difficulty là ước tính theo nhà cung cấp, không là số Google xác nhận. Tổng chỉ cộng các từ khoá có volume; từ khoá N/A tính riêng."
      },
      facets: {
        locales: [...new Set(all.map((k) => k.locale))].sort(),
        clusters,
        labels: [...new Set(all.flatMap((k) => k.labels ?? []))].sort(),
        statuses: ["active", "review", "excluded"],
        intents: INTENTS
      },
      research: {
        unit_cost_minor: canCost ? UNIT_COST.keyword.toString() : null,
        budget: budgetView(ctx, await loadBudget(ctx, p.id, "keyword"), "keyword"),
        runs: runs.map((r) => ({ ...r, estimated_minor: canCost ? r.estimated_minor : null, actual_minor: canCost ? r.actual_minor : null, created_at: iso(r.created_at), finished_at: iso(r.finished_at) }))
      },
      site: { id: site.id, domain: site.domain, default_locale: site.default_locale }
    }, ctx.meta({ site_id: site.id, data_through: lastUpdate ? lastUpdate.slice(0, 10) : null, freshness: "unknown", completeness: "partial", definition_version: "keywords_v1", warnings: ["Volume, difficulty là ước tính theo nhà cung cấp (minh hoạ), không là số Google xác nhận"] }), { page });
  });

  app.get("/api/v1/keywords/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("keyword.read");
    const p = ctx.requireProject();
    const k = (await ctx.q<KwRow>(`${KW_SELECT} WHERE k.id = $1 AND k.project_id = $2`, [(req.params as { id: string }).id, p.id]))[0];
    if (!k) throw new DomainError("NOT_FOUND");
    await ctx.site(k.site_id);
    return sendOk(reply, keywordView(k), ctx.meta({ site_id: k.site_id }));
  });

  /** Xuất CSV theo bộ lọc; ô bắt đầu bằng = + - @ được vô hiệu hoá (formula injection), có audit. */
  app.get("/api/v1/keywords/export.csv", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("keyword.read");
    if (!ctx.has("keyword.manage") && !ctx.has("report.manage")) throw new DomainError("FORBIDDEN_SCOPE", "Cần quyền quản lý từ khoá hoặc báo cáo để xuất dữ liệu", { context: { missing_permission: "keyword.manage" } });
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = zListQuery.parse(req.query ?? {});
    const { rows } = await loadFiltered(ctx, site, qs);
    const out = rows.map(keywordView).map((k) => ({
      keyword: k.text, locale: k.locale, intent: k.intent ?? "", volume: k.volume.point ?? "", volume_low: k.volume.low ?? "", volume_high: k.volume.high ?? "",
      volume_label: k.volume.label, volume_source: k.volume.source ?? "", volume_period: k.volume.period ?? "", volume_geo: k.volume.geo ?? "", is_brand: k.is_brand ? "true" : "false",
      business_fit: k.business_fit ?? "", cluster: k.cluster?.name ?? "", mapped_url: k.mapped_url ?? "", status: k.status, labels: k.labels.join("|")
    }));
    await ctx.tx((q) => ctx.audit(q, { action: "export.keywords_csv", object_type: "project", object_id: p.id, summary: `Xuất CSV ${out.length} từ khoá của ${site.domain}` }));
    reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="tu-khoa-${site.domain}-${ctx.nowIso().slice(0, 10)}.csv"`);
    return reply.send(`﻿${toCsv(out, ["keyword", "locale", "intent", "volume", "volume_low", "volume_high", "volume_label", "volume_source", "volume_period", "volume_geo", "is_brand", "business_fit", "cluster", "mapped_url", "status", "labels"])}`);
  });

  // ---------- Nhập CSV ----------
  const zImport = z.strictObject({
    site_id: z.string().min(1),
    csv: z.string().min(1).max(500_000),
    default_locale: z.string().regex(LOCALE_RE).optional(),
    mode: z.enum(["preview", "commit"]),
    on_conflict: z.enum(["keep", "merge"]).optional(),
    source_label: z.string().trim().min(2).max(80).optional()
  });
  const ALIASES: Record<string, string[]> = {
    keyword: ["keyword", "tu_khoa", "query", "truy_van", "search_term"],
    locale: ["locale", "ngon_ngu", "language"],
    intent: ["intent", "y_dinh"],
    volume: ["volume", "search_volume", "luong_tim_kiem", "volume_point"],
    is_brand: ["is_brand", "brand", "thuong_hieu"],
    mapped_url: ["mapped_url", "url", "url_dich", "target_url"],
    business_fit: ["business_fit", "phu_hop_kinh_doanh"],
    labels: ["labels", "label", "nhan"]
  };
  const INTENT_ALIAS: Record<string, Intent> = {
    informational: "informational", thong_tin: "informational", tim_hieu: "informational", hoc_tap: "informational",
    commercial: "commercial", thuong_mai: "commercial", so_sanh: "commercial",
    transactional: "transactional", giao_dich: "transactional", mua: "transactional",
    navigational: "navigational", dieu_huong: "navigational", thuong_hieu: "navigational",
    mixed: "mixed", hon_hop: "mixed"
  };

  app.post("/api/v1/keyword-imports", async (req, reply) =>
    withIdempotency(req, reply, "POST /keyword-imports", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const body = zImport.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const onConflict = body.on_conflict ?? "keep";
      const { rows, delimiter } = parseCsv(body.csv);
      if (!rows.length) throw new DomainError("VALIDATION_FAILED", "CSV trống", { fieldErrors: { csv: "CSV trống" } });
      if (rows.length - 1 > 5000) throw new DomainError("VALIDATION_FAILED", "Tối đa 5.000 dòng mỗi lần nhập", { fieldErrors: { csv: "Quá 5.000 dòng" } });
      const header = rows[0].map(normHeader);
      const col: Record<string, number> = {};
      for (const [field, names] of Object.entries(ALIASES)) col[field] = header.findIndex((h) => names.includes(h));
      const known = new Set(Object.values(ALIASES).flat());
      const schema = { delimiter, columns: rows[0], mapped: Object.fromEntries(Object.entries(col).filter(([, i]) => i >= 0).map(([f, i]) => [f, rows[0][i]])), unknown_columns: rows[0].filter((_, i) => !known.has(header[i])), required: ["keyword"] };
      if (col.keyword < 0) throw new DomainError("VALIDATION_FAILED", "Thiếu cột bắt buộc 'keyword' (hoặc 'tu_khoa')", { fieldErrors: { csv: "Thiếu cột keyword" }, context: { schema } });

      type Parsed = { row: number; text: string; locale: string; key: string; normalized_text: string; intent: Intent | null; volume: number | null; is_brand: boolean; mapped_url: string | null; business_fit: number | null; labels: string[] };
      const errors: { row: number; field: string; message: string }[] = [];
      const warnings: { row: number; field: string; message: string }[] = [];
      const duplicates: { row: number; duplicate_of_row: number; text: string; locale: string }[] = [];
      const seen = new Map<string, Parsed>();
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const rowNo = i + 1;
        const raw = (f: string) => (col[f] >= 0 ? (r[col[f]] ?? "").trim() : "");
        const text = raw("keyword").normalize("NFC");
        let bad = false;
        const err = (field: string, message: string) => { errors.push({ row: rowNo, field, message }); bad = true; };
        if (!text) { err("keyword", "Thiếu từ khoá"); continue; }
        if (text.length > 200) err("keyword", "Từ khoá dài quá 200 ký tự");
        const locale = raw("locale") || body.default_locale || site.default_locale;
        if (!LOCALE_RE.test(locale)) err("locale", `Locale '${locale}' không hợp lệ (dạng vi-VN)`);
        const intentRaw = normHeader(raw("intent"));
        const intent = intentRaw ? INTENT_ALIAS[intentRaw] ?? null : null;
        if (intentRaw && !intent) err("intent", `Intent '${raw("intent")}' không hợp lệ`);
        const volRaw = raw("volume").replace(/[\s.,]/g, "");
        let volume: number | null = null;
        if (volRaw && !/^n\/?a$/i.test(raw("volume").trim())) {
          if (!/^\d+$/.test(volRaw)) err("volume", "Volume phải là số nguyên không âm hoặc để trống (N/A)");
          else volume = Number(volRaw);
        }
        const fitRaw = raw("business_fit").replace(",", ".");
        let business_fit: number | null = null;
        if (fitRaw) {
          const f = Number(fitRaw);
          if (!Number.isFinite(f) || f < 0 || f > 1) err("business_fit", "business_fit phải trong 0..1");
          else business_fit = f;
        }
        const brandRaw = normHeader(raw("is_brand"));
        const is_brand = ["1", "true", "co", "yes", "brand"].includes(brandRaw);
        const urlRaw = raw("mapped_url");
        const mapped_url = urlRaw || null;
        if (mapped_url && !urlInSite(site, mapped_url)) err("mapped_url", "URL ngoài phạm vi website đã xác minh");
        const labels = raw("labels").split(/[|;]/).map((x) => x.trim()).filter(Boolean).slice(0, 10).map((x) => x.slice(0, 40));
        if (/^[=+\-@\t\r]/.test(text)) warnings.push({ row: rowNo, field: "keyword", message: "Bắt đầu bằng ký tự công thức: lưu như dữ liệu, tự vô hiệu hoá khi xuất CSV" });
        if (bad) continue;
        const id = keywordIdentity(text, locale);
        const prev = seen.get(id.key);
        if (prev) {
          duplicates.push({ row: rowNo, duplicate_of_row: prev.row, text, locale });
          prev.intent ??= intent;
          prev.volume ??= volume;
          prev.business_fit ??= business_fit;
          prev.mapped_url ??= mapped_url;
          prev.labels = [...new Set([...prev.labels, ...labels])].slice(0, 10);
          continue;
        }
        seen.set(id.key, { row: rowNo, text, locale, key: id.key, normalized_text: id.normalized_text, intent, volume, is_brand, mapped_url, business_fit, labels });
      }
      const parsed = [...seen.values()];
      const existing = parsed.length
        ? await ctx.q<{ id: string; locale: string; normalized_text: string; text: string; version: number; volume_point: number | null; intent: string | null; business_fit: number | null; mapped_url: string | null; labels: string[] }>(
            "SELECT id, locale, normalized_text, text, version, volume_point, intent, business_fit::float AS business_fit, mapped_url, labels FROM keywords WHERE project_id = $1 AND site_id = $2 AND normalized_text = ANY($3)",
            [p.id, site.id, [...new Set(parsed.map((x) => x.normalized_text))]]
          )
        : [];
      const exKey = new Map(existing.map((e) => [keywordIdentity(e.normalized_text, e.locale).key, e]));
      const conflicts = parsed.filter((x) => exKey.has(x.key)).map((x) => ({ row: x.row, text: x.text, locale: x.locale, keyword_id: exKey.get(x.key)!.id, existing_text: exKey.get(x.key)!.text, resolution: onConflict }));
      const crossLocale = parsed.filter((x) => !exKey.has(x.key)).flatMap((x) => existing.filter((e) => e.normalized_text === x.normalized_text && e.locale !== x.locale).map((e) => ({ row: x.row, text: x.text, locale: x.locale, other_locale: e.locale, other_keyword_id: e.id, note: "Cùng chữ nhưng khác locale: tạo từ khoá riêng (identity có locale)" })));
      const toCreate = parsed.filter((x) => !exKey.has(x.key));
      const summary = {
        mode: body.mode,
        on_conflict: onConflict,
        schema,
        total_rows: rows.length - 1,
        valid_rows: parsed.length + duplicates.length,
        to_create: toCreate.length,
        conflicts_existing: conflicts,
        duplicates_in_file: duplicates,
        cross_locale: crossLocale,
        errors,
        warnings,
        rows_preview: parsed.slice(0, 50).map((x) => ({ row: x.row, text: x.text, locale: x.locale, intent: x.intent, volume: x.volume, volume_label: volumeLabel(x.volume === null ? null : { point: x.volume, low: null, high: null }), mapped_url: x.mapped_url, is_brand: x.is_brand, labels: x.labels, status: exKey.has(x.key) ? (onConflict === "merge" ? "merge" : "keep_existing") : "new" }))
      };
      if (body.mode === "preview") return { status: 200, body: { data: summary, meta: ctx.meta({ site_id: site.id }) } };

      const importId = newId("kwi");
      const now = ctx.nowIso();
      const source = body.source_label ?? "CSV nhập tay";
      const createdIds: string[] = [];
      let merged = 0;
      await ctx.tx(async (q) => {
        for (const x of toCreate) {
          const id = newId("kw");
          createdIds.push(id);
          await q.query(
            `INSERT INTO keywords (id, tenant_id, project_id, site_id, locale, text, normalized_text, is_brand, intent, volume_point, volume_source, volume_geo, business_fit, mapped_url, status, provenance, labels, created_at, updated_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'active',$15,$16,$17,$17,1)`,
            [id, ctx.tenant.id, p.id, site.id, x.locale, x.text, x.normalized_text, x.is_brand, x.intent, x.volume, x.volume === null ? `${source}: không có volume` : source, x.locale.split("-")[1] ?? null, x.business_fit, x.mapped_url, JSON.stringify([{ source: "csv_import", import_id: importId, at: now, by: ctx.user.id, label: source }]), x.labels, now]
          );
        }
        if (onConflict === "merge") {
          for (const x of parsed.filter((y) => exKey.has(y.key))) {
            const e = exKey.get(x.key)!;
            // Gộp: chỉ điền trường đang trống + thêm provenance; không ghi đè dữ liệu đã có (kể cả từ GSC).
            await q.query(
              `UPDATE keywords SET intent = COALESCE(intent, $2), volume_point = COALESCE(volume_point, $3), volume_source = CASE WHEN volume_point IS NULL AND $3::int IS NOT NULL THEN $4 ELSE volume_source END,
                 business_fit = COALESCE(business_fit, $5), mapped_url = COALESCE(mapped_url, $6), labels = (SELECT ARRAY(SELECT DISTINCT unnest(labels || $7::text[]))),
                 provenance = provenance || $8::jsonb, version = version + 1, updated_at = $9 WHERE id = $1`,
              [e.id, x.intent, x.volume, source, x.business_fit, x.mapped_url, x.labels, JSON.stringify([{ source: "csv_import", import_id: importId, at: now, by: ctx.user.id, mode: "merge" }]), now]
            );
            merged++;
          }
        }
        await ctx.audit(q, { action: "keyword.import", object_type: "site", object_id: site.id, summary: `Nhập CSV: ${createdIds.length} mới, ${merged} gộp, ${onConflict === "keep" ? conflicts.length : 0} giữ bản cũ, ${duplicates.length} trùng trong file, ${errors.length} dòng lỗi`, after: { import_id: importId, created: createdIds.length, merged, errors: errors.length } });
        await ctx.outbox(q, { aggregate_type: "keyword_import", aggregate_id: importId, type: "KeywordsImported", payload: { site_id: site.id, created: createdIds.length, merged } });
      });
      return { status: 201, body: { data: { ...summary, import_id: importId, created: createdIds.length, created_ids: createdIds, merged, kept_existing: onConflict === "keep" ? conflicts.length : 0, skipped_errors: errors.length }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  // ---------- Nghiên cứu mở rộng qua provider (mock) ----------
  const zResearch = z.strictObject({
    site_id: z.string().min(1),
    locale: z.string().regex(LOCALE_RE),
    seeds: z.array(z.string().trim().min(2).max(80)).min(1).max(10),
    max_results: z.number().int().min(1).max(12).optional(),
    simulate: z.enum(["provider_error", "quota_exceeded"]).optional()
  });

  app.post("/api/v1/keyword-research", async (req, reply) =>
    withIdempotency(req, reply, "POST /keyword-research", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const body = zResearch.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      if (body.simulate && ctx.config.appMode !== "demo") throw new DomainError("VALIDATION_FAILED", "Giả lập lỗi provider chỉ dùng ở chế độ minh hoạ");
      const max = body.max_results ?? 10;
      const estimate = BigInt(body.seeds.length * max) * UNIT_COST.keyword;
      const purpose = `Nghiên cứu từ khoá ${body.seeds.length} seed × ${max} gợi ý (${body.locale})`;
      const budget = await assertBudget(ctx, p.id, "keyword", estimate, purpose, p.id);
      const runId = newId("rr");
      const jobId = newId("job");
      const provider = "keyword_provider (mock)";
      const out = await ctx.tx(async (q) => {
        const reservationId = await reserve(ctx, q, budget.id, estimate, purpose, jobId);
        const now = ctx.nowIso();
        let state: "done" | "error" | "quota_exceeded" = "done";
        let error: string | null = null;
        const createdIds: string[] = [];
        const existingIds: string[] = [];
        let suggestions = 0;
        if (body.simulate === "provider_error") { state = "error"; error = "Provider trả 503 (giả lập); không ghi kết quả giả"; }
        else if (body.simulate === "quota_exceeded") { state = "quota_exceeded"; error = "Provider báo hết quota ngày (giả lập); thử lại sau khi quota hồi"; }
        else {
          const seen = new Set<string>();
          for (const seed of body.seeds) {
            for (const s of mockKeywordSuggestions(seed, body.locale, max)) {
              const ident = keywordIdentity(s.text, body.locale);
              if (seen.has(ident.key)) continue;
              seen.add(ident.key);
              suggestions++;
              const obs = { source: provider, run_id: runId, at: now, volume_point: s.volume_point, intent: s.intent };
              const ex = (await q.query<{ id: string }>("SELECT id FROM keywords WHERE site_id = $1 AND locale = $2 AND normalized_text = $3", [site.id, body.locale, ident.normalized_text])).rows[0];
              if (ex) {
                // Không ghi đè dữ liệu đã có (GSC/nhập tay): chỉ lưu thêm quan sát của provider.
                await q.query("UPDATE keywords SET provenance = provenance || $2::jsonb, updated_at = $3 WHERE id = $1", [ex.id, JSON.stringify([obs]), now]);
                existingIds.push(ex.id);
              } else {
                const id = newId("kw");
                createdIds.push(id);
                await q.query(
                  `INSERT INTO keywords (id, tenant_id, project_id, site_id, locale, text, normalized_text, is_brand, intent, volume_point, volume_low, volume_high, volume_source, volume_period, volume_geo, difficulty, difficulty_source, status, provenance, created_at, updated_at, version)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,false,$8,$9,$10,$11,$12,'2026-08..2026-10',$13,$14,$15,'review',$16,$17,$17,1)`,
                  [id, ctx.tenant.id, p.id, site.id, body.locale, s.text, ident.normalized_text, s.intent, s.volume_point, s.volume_low, s.volume_high, s.volume_point === null ? `${provider}: không có dữ liệu` : provider, body.locale.split("-")[1] ?? null, s.difficulty, s.difficulty === null ? null : provider, JSON.stringify([obs]), now]
                );
              }
            }
          }
        }
        const actual = BigInt(suggestions) * UNIT_COST.keyword;
        const settled = await settleReservation(ctx, q, { budget_id: budget.id, reservation_id: reservationId, project_id: p.id, estimate, actual, category: "keyword", units: suggestions, unit: "suggestion", source: provider, job_id: jobId, note: state === "done" ? undefined : "Lỗi provider: hoàn toàn bộ phần giữ chỗ" });
        const result = { suggestions, created: createdIds.length, existing: existingIds.length, created_ids: createdIds, existing_ids: existingIds, released_minor: ctx.has("cost.read") ? settled.released : null };
        await q.query(
          "INSERT INTO research_runs (id, tenant_id, project_id, site_id, kind, provider, params, state, estimated_minor, actual_minor, budget_reservation_id, job_id, result, error, created_by, created_at, finished_at) VALUES ($1,$2,$3,$4,'keyword_research',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)",
          [runId, ctx.tenant.id, p.id, site.id, provider, JSON.stringify({ seeds: body.seeds, locale: body.locale, max_results: max }), state, estimate.toString(), actual.toString(), reservationId, jobId, JSON.stringify(result), error, ctx.user.id, now]
        );
        await insertFinishedJob(ctx, q, { id: jobId, project_id: p.id, kind: "research.keyword", payload: { research_run_id: runId }, state: state === "done" ? "done" : "failed", result: { research_run_id: runId, state, ...result }, error });
        await ctx.audit(q, { action: "keyword.research", object_type: "research_run", object_id: runId, summary: state === "done" ? `${purpose}: ${suggestions} gợi ý, ${createdIds.length} từ khoá mới (chờ review), ${existingIds.length} đã có (chỉ thêm provenance)` : `${purpose}: ${error}` });
        return { state, error, result };
      });
      const canCost = ctx.has("cost.read");
      return { status: 202, body: { data: { run_id: runId, job_id: jobId, status_url: `/api/v1/jobs/${jobId}`, state: out.state, error: out.error, result: out.result, estimated_minor: canCost ? estimate.toString() : null, provider, note: "Provider mock xử lý ngắn ngay khi nhận; job đã ở trạng thái cuối" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  // ---------- Sửa một từ khoá ----------
  const zPatch = z.strictObject({
    expected_version: z.number().int().min(1),
    intent: z.enum(INTENTS as [Intent, ...Intent[]]).nullable().optional(),
    business_fit: z.number().min(0).max(1).nullable().optional(),
    mapped_url: z.string().url().max(500).nullable().optional(),
    status: z.enum(["active", "excluded", "review"]).optional(),
    is_brand: z.boolean().optional(),
    labels: z.array(zLabel).max(10).optional(),
    cluster_id: z.string().min(1).nullable().optional(),
    reason: z.string().trim().max(300).optional()
  });

  app.patch("/api/v1/keywords/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /keywords/:id", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = zPatch.parse(req.body ?? {});
      const k = (await ctx.q<KwRow>(`${KW_SELECT} WHERE k.id = $1 AND k.project_id = $2`, [id, p.id]))[0];
      if (!k) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(k.site_id);
      assertVersion(k.version, body.expected_version, "Từ khoá");
      if (body.mapped_url && !urlInSite(site, body.mapped_url)) throw new DomainError("VALIDATION_FAILED", "URL đích phải thuộc website đã xác minh", { fieldErrors: { mapped_url: "URL ngoài phạm vi website" } });
      const changed: Record<string, { from: unknown; to: unknown }> = {};
      const set = (f: keyof KwRow, v: unknown) => { if (v !== undefined && JSON.stringify(k[f]) !== JSON.stringify(v)) changed[f] = { from: k[f], to: v }; };
      set("intent", body.intent);
      set("business_fit", body.business_fit);
      set("mapped_url", body.mapped_url);
      set("status", body.status);
      set("is_brand", body.is_brand);
      if (body.labels) set("labels", [...new Set(body.labels)]);
      const clusterChange = body.cluster_id !== undefined && body.cluster_id !== k.cluster_id;
      let target: { id: string; locale: string; site_id: string; status: string; name: string } | null = null;
      if (clusterChange && body.cluster_id) {
        target = (await ctx.q<{ id: string; locale: string; site_id: string; status: string; name: string }>("SELECT id, locale, site_id, status, name FROM keyword_clusters WHERE id = $1 AND project_id = $2", [body.cluster_id, p.id]))[0] ?? null;
        if (!target) throw new DomainError("NOT_FOUND", "Không tìm thấy cụm trong dự án");
        if (target.status !== "active") throw new DomainError("CONFLICT", "Cụm không còn hoạt động");
        if (target.site_id !== k.site_id || target.locale !== k.locale) throw new DomainError("VALIDATION_FAILED", `Cụm thuộc locale ${target.locale}, từ khoá thuộc ${k.locale}: không gộp khác locale`, { fieldErrors: { cluster_id: "Khác locale hoặc website" } });
      }
      if (!Object.keys(changed).length && !clusterChange) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào");
      const now = ctx.nowIso();
      const saved = await ctx.tx(async (q) => {
        await q.query(
          `UPDATE keywords SET intent = CASE WHEN $2::boolean THEN $3 ELSE intent END, business_fit = CASE WHEN $4::boolean THEN $5::numeric ELSE business_fit END,
             mapped_url = CASE WHEN $6::boolean THEN $7 ELSE mapped_url END, status = COALESCE($8, status), is_brand = COALESCE($9, is_brand), labels = COALESCE($10, labels),
             provenance = provenance || $11::jsonb, version = version + 1, updated_at = $12 WHERE id = $1`,
          [id, body.intent !== undefined, body.intent ?? null, body.business_fit !== undefined, body.business_fit ?? null, body.mapped_url !== undefined, body.mapped_url ?? null, body.status ?? null, body.is_brand ?? null, body.labels ? [...new Set(body.labels)] : null, JSON.stringify([{ source: "manual_edit", by: ctx.user.id, at: now, fields: [...Object.keys(changed), ...(clusterChange ? ["cluster_id"] : [])] }]), now]
        );
        if (clusterChange) {
          const updates: MappingUpdate[] = [];
          const oldIds = (await q.query<{ cluster_id: string }>("SELECT cluster_id FROM cluster_members WHERE keyword_id = $1", [id])).rows.map((r) => r.cluster_id);
          if (k.cluster_id && !oldIds.includes(k.cluster_id)) oldIds.push(k.cluster_id);
          for (const oid of oldIds) {
            const ms = (await q.query<{ keyword_id: string }>("SELECT keyword_id FROM cluster_members WHERE cluster_id = $1", [oid])).rows.map((r) => r.keyword_id).filter((x) => x !== id);
            updates.push({ id: oid, members: ms });
          }
          if (target) {
            const ms = (await q.query<{ keyword_id: string }>("SELECT keyword_id FROM cluster_members WHERE cluster_id = $1", [target.id])).rows.map((r) => r.keyword_id);
            updates.push({ id: target.id, members: [...new Set([...ms, id])] });
          }
          await applyMapping(ctx, q, { project_id: p.id, site_id: k.site_id, locale: k.locale, operation: "assign", reason: body.reason || (target ? `Đưa '${k.text}' vào cụm '${target.name}'` : `Bỏ '${k.text}' khỏi cụm`), updates, bumpKeywords: false, summary: target ? `Đưa từ khoá vào cụm ${target.name}` : "Bỏ từ khoá khỏi cụm" });
        }
        await ctx.audit(q, { action: "keyword.update", object_type: "keyword", object_id: id, summary: `Sửa từ khoá '${k.text}' (${k.locale}): ${[...Object.keys(changed), ...(clusterChange ? ["cluster_id"] : [])].join(", ")}`, before: Object.fromEntries(Object.entries(changed).map(([f, v]) => [f, v.from])), after: Object.fromEntries(Object.entries(changed).map(([f, v]) => [f, v.to])) });
        return (await q.query<KwRow>(`${KW_SELECT} WHERE k.id = $1`, [id])).rows[0];
      });
      return { status: 200, body: { data: keywordView(saved), meta: ctx.meta({ site_id: k.site_id }) } };
    }, { required: true })
  );

  // ---------- Thao tác hàng loạt: gắn nhãn, đưa vào cụm ----------
  const zBulk = z.strictObject({
    items: z.array(z.strictObject({ id: z.string().min(1), expected_version: z.number().int().min(1) })).min(1).max(200),
    add_labels: z.array(zLabel).max(10).optional(),
    remove_labels: z.array(zLabel).max(10).optional(),
    cluster_id: z.string().min(1).nullable().optional(),
    reason: z.string().trim().max(300).optional()
  });

  app.post("/api/v1/keywords/bulk", async (req, reply) =>
    withIdempotency(req, reply, "POST /keywords/bulk", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const body = zBulk.parse(req.body ?? {});
      if (!body.add_labels?.length && !body.remove_labels?.length && body.cluster_id === undefined) throw new DomainError("VALIDATION_FAILED", "Chọn nhãn hoặc cụm cần áp dụng");
      const ids = [...new Set(body.items.map((i) => i.id))];
      const rows = await ctx.q<{ id: string; site_id: string; locale: string; version: number; cluster_id: string | null; text: string }>("SELECT id, site_id, locale, version, cluster_id, text FROM keywords WHERE id = ANY($1) AND project_id = $2", [ids, p.id]);
      if (rows.length !== ids.length) throw new DomainError("NOT_FOUND", "Có từ khoá không thuộc dự án đang chọn");
      const conflicts = body.items.filter((i) => rows.find((r) => r.id === i.id)!.version !== i.expected_version);
      if (conflicts.length) throw new DomainError("VERSION_CONFLICT", `${conflicts.length} từ khoá đã thay đổi sau khi bạn mở; tải lại trước khi áp dụng`, { context: { ids: conflicts.map((c) => c.id) } });
      let target: { id: string; site_id: string; locale: string; status: string; name: string } | null = null;
      if (body.cluster_id) {
        target = (await ctx.q<{ id: string; site_id: string; locale: string; status: string; name: string }>("SELECT id, site_id, locale, status, name FROM keyword_clusters WHERE id = $1 AND project_id = $2", [body.cluster_id, p.id]))[0] ?? null;
        if (!target) throw new DomainError("NOT_FOUND", "Không tìm thấy cụm trong dự án");
        if (target.status !== "active") throw new DomainError("CONFLICT", "Cụm không còn hoạt động");
        const wrong = rows.filter((r) => r.site_id !== target!.site_id || r.locale !== target!.locale);
        if (wrong.length) throw new DomainError("VALIDATION_FAILED", `${wrong.length} từ khoá khác locale/website với cụm: không gộp khác locale`, { context: { ids: wrong.map((w) => w.id) } });
      } else if (body.cluster_id === null && new Set(rows.map((r) => `${r.site_id}|${r.locale}`)).size > 1) {
        throw new DomainError("VALIDATION_FAILED", "Bỏ khỏi cụm hàng loạt chỉ áp dụng trong cùng website và locale");
      }
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        if (body.add_labels?.length || body.remove_labels?.length) {
          await q.query(
            "UPDATE keywords SET labels = (SELECT ARRAY(SELECT DISTINCT x FROM unnest(labels || $2::text[]) AS x WHERE NOT (x = ANY($3::text[])))), version = version + 1, updated_at = $4 WHERE id = ANY($1)",
            [ids, body.add_labels ?? [], body.remove_labels ?? [], now]
          );
        }
        let mapping: string | null = null;
        if (body.cluster_id !== undefined) {
          const moving = rows.filter((r) => r.cluster_id !== (body.cluster_id ?? null)).map((r) => r.id);
          if (moving.length) {
            const oldIds = (await q.query<{ cluster_id: string }>("SELECT DISTINCT cluster_id FROM cluster_members WHERE keyword_id = ANY($1)", [moving])).rows.map((r) => r.cluster_id);
            for (const r of rows) if (r.cluster_id && moving.includes(r.id) && !oldIds.includes(r.cluster_id)) oldIds.push(r.cluster_id);
            const updates: MappingUpdate[] = [];
            for (const oid of oldIds.filter((x) => x !== target?.id)) {
              const ms = (await q.query<{ keyword_id: string }>("SELECT keyword_id FROM cluster_members WHERE cluster_id = $1", [oid])).rows.map((r) => r.keyword_id).filter((x) => !moving.includes(x));
              updates.push({ id: oid, members: ms });
            }
            if (target) {
              const ms = (await q.query<{ keyword_id: string }>("SELECT keyword_id FROM cluster_members WHERE cluster_id = $1", [target.id])).rows.map((r) => r.keyword_id);
              updates.push({ id: target.id, members: [...new Set([...ms, ...moving])] });
            }
            const first = rows[0];
            const m = await applyMapping(ctx, q, { project_id: p.id, site_id: first.site_id, locale: first.locale, operation: "assign", reason: body.reason || (target ? `Đưa ${moving.length} từ khoá vào cụm '${target.name}'` : `Bỏ ${moving.length} từ khoá khỏi cụm`), updates, bumpKeywords: !(body.add_labels?.length || body.remove_labels?.length), summary: target ? `Đưa ${moving.length} từ khoá vào cụm ${target.name}` : `Bỏ ${moving.length} từ khoá khỏi cụm` });
            mapping = m.mapping_version_id;
          }
        }
        await ctx.audit(q, { action: "keyword.bulk_update", object_type: "keyword", object_id: ids[0], summary: `Cập nhật hàng loạt ${ids.length} từ khoá${body.add_labels?.length ? `; thêm nhãn ${body.add_labels.join(", ")}` : ""}${body.remove_labels?.length ? `; bỏ nhãn ${body.remove_labels.join(", ")}` : ""}${body.cluster_id !== undefined ? `; cụm: ${target?.name ?? "không thuộc cụm"}` : ""}`, after: { ids } });
        return { updated: ids.length, mapping_version_id: mapping };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
