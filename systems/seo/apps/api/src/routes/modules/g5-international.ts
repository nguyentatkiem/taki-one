/**
 * S29 SEO đa ngôn ngữ và thị trường: locale của site, cặp hreflang theo nhóm trang (validateHreflang:
 * reciprocal, self-reference, x-default, canonical, HTTP status), duyệt bản địa hoá có người duyệt
 * thuật ngữ, tiền tệ, ví dụ, CTA. Không canonical mọi ngôn ngữ về bản gốc; không tạo bản dịch hàng loạt.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, validateHreflang, type HreflangPage } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { assertModule, moduleDisabled, projectMembers, requireAny, siteRef, userNames } from "./g5-common";

interface PairRow {
  id: string; group_key: string; group_label: string | null; locale: string; url: string; http_status: number | null; canonical: string | null;
  alternates: { hreflang: string; href: string }[]; translation_status: string; reviewer_user_id: string | null; glossary_ok: boolean | null;
  currency_ok: boolean | null; cta_localized: boolean | null; examples_ok: boolean | null; review_note: string | null; reviewed_at: Date | null; updated_at: Date; version: number;
}

const REVIEW_ROLES = ["owner", "seo_lead", "content_strategist", "subject_expert", "writer"];

function toPage(p: PairRow): HreflangPage {
  return { url: p.url, locale: p.locale, status: p.http_status ?? 0, canonical: p.canonical, alternates: Array.isArray(p.alternates) ? p.alternates : [] };
}

export function validatePairs(rows: PairRow[]) {
  const issues = validateHreflang(rows.map(toPage));
  // Bổ sung: URL locale trả lỗi HTTP (kể cả khi không có alternate) và trang thiếu thẻ hreflang
  for (const p of rows) {
    if (p.http_status !== null && p.http_status !== 200 && !issues.some((i) => i.url === p.url && i.issue.includes("HTTP"))) issues.push({ url: p.url, issue: `URL ${p.locale} trả HTTP ${p.http_status}`, severity: "high" });
    if (!(Array.isArray(p.alternates) && p.alternates.length)) issues.push({ url: p.url, issue: "Trang không khai báo hreflang", severity: "medium" });
  }
  return issues;
}

function groupView(rows: PairRow[], issues: { url: string; issue: string; severity: string }[], names: Record<string, string>) {
  const groups = new Map<string, PairRow[]>();
  for (const r of rows) (groups.get(r.group_key) ?? groups.set(r.group_key, []).get(r.group_key)!).push(r);
  return [...groups.entries()].map(([key, pages]) => {
    const urls = new Set(pages.map((p) => p.url));
    const gi = issues.filter((i) => urls.has(i.url) || pages.some((p) => i.issue.includes(p.url)));
    const affected = new Set<string>();
    for (const i of gi) {
      affected.add(i.url);
      for (const p of pages) if (i.issue.includes(p.url)) affected.add(p.url);
    }
    const blocking = gi.filter((i) => i.severity !== "low");
    return {
      group_key: key,
      label: pages[0].group_label ?? key,
      status: blocking.length ? "issues" : gi.length ? "warnings" : "ok",
      tag_count: Math.max(...pages.map((p) => (Array.isArray(p.alternates) ? p.alternates.length : 0))),
      issues: gi.map((i) => ({ ...i, affected_pair: pages.map((p) => ({ locale: p.locale, url: p.url })) })),
      affected_urls: [...affected],
      pages: pages.map((p) => ({
        id: p.id, locale: p.locale, url: p.url, http_status: p.http_status, canonical: p.canonical, canonical_self: p.canonical === null ? null : p.canonical === p.url,
        alternates: p.alternates, translation_status: p.translation_status, reviewer: p.reviewer_user_id ? { id: p.reviewer_user_id, name: names[p.reviewer_user_id] ?? null } : null,
        checks: { glossary_ok: p.glossary_ok, currency_ok: p.currency_ok, cta_localized: p.cta_localized, examples_ok: p.examples_ok },
        review_note: p.review_note, reviewed_at: iso(p.reviewed_at), updated_at: iso(p.updated_at), version: p.version,
        returns_from: pages.filter((o) => o.url !== p.url && (Array.isArray(o.alternates) ? o.alternates : []).some((a) => a.href === p.url && a.hreflang !== "x-default")).map((o) => o.locale)
      }))
    };
  });
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/locales", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("specialty.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const off = moduleDisabled(site, "international");
    if (off) return sendOk(reply, off, ctx.meta({ site_id: site.id, completeness: "unknown" }));
    const locales = await ctx.q<{ id: string; locale: string; market: string | null; path_prefix: string; currency: string; is_default: boolean; status: string }>("SELECT id, locale, market, path_prefix, currency, is_default, status FROM site_locales WHERE site_id = $1 ORDER BY is_default DESC, locale", [site.id]);
    const rows = await ctx.q<PairRow>("SELECT id, group_key, group_label, locale, url, http_status, canonical, alternates, translation_status, reviewer_user_id, glossary_ok, currency_ok, cta_localized, examples_ok, review_note, reviewed_at, updated_at, version FROM locale_pairs WHERE site_id = $1 ORDER BY group_key, locale", [site.id]);
    const issues = validatePairs(rows);
    const names = await userNames(ctx, rows.map((r) => r.reviewer_user_id));
    const groups = groupView(rows, issues, names);
    const last = (await ctx.q<{ id: string; pairs_checked: number; issues: unknown[]; basis: string; checked_by: string; checked_at: Date }>("SELECT id, pairs_checked, issues, basis, checked_by, checked_at FROM locale_validations WHERE site_id = $1 ORDER BY checked_at DESC LIMIT 1", [site.id]))[0];
    const lastBy = last ? await userNames(ctx, [last.checked_by]) : {};
    const related = await ctx.q<{ id: string; title: string; url: string | null; status: string; severity: string }>("SELECT id, title, url, status, severity FROM technical_issues WHERE site_id = $1 AND category = 'hreflang' ORDER BY observed_at DESC", [site.id]);
    const reviewers = ctx.has("specialty.manage") ? await projectMembers(ctx, p.id, REVIEW_ROLES) : [];
    const reviews = groups.flatMap((g) => g.pages.filter((x) => x.translation_status !== "source").map((x) => ({ ...x, group_key: g.group_key, group_label: g.label, source_url: g.pages.find((s) => s.translation_status === "source")?.url ?? null })));
    const markets = locales.map((l) => ({ ...l, pages: rows.filter((r) => r.locale === l.locale).length }));
    const crawlBasis = (await ctx.q<{ id: string; finished_at: Date | null }>("SELECT id, finished_at FROM crawl_runs WHERE site_id = $1 AND state = 'completed' ORDER BY finished_at DESC NULLS LAST LIMIT 1", [site.id]))[0];
    const warnings: string[] = [];
    if (issues.some((i) => i.severity === "high")) warnings.push("Có cặp locale thiếu return link hoặc URL lỗi: xem cột Tương hỗ");
    warnings.push("Không sửa thiếu hreflang bằng cách canonical về ngôn ngữ gốc; mỗi locale giữ canonical tự trỏ");
    return sendOk(reply, {
      module_enabled: true,
      site: siteRef(site),
      locales: markets,
      summary: {
        locales: locales.length,
        groups: groups.length,
        groups_ok: groups.filter((g) => g.status === "ok").length,
        groups_with_issues: groups.filter((g) => g.status === "issues").length,
        pages: rows.length,
        approved: rows.filter((r) => r.translation_status === "approved").length,
        needs_review: rows.filter((r) => ["machine_draft", "in_review", "outdated"].includes(r.translation_status)).length,
        high_issues: issues.filter((i) => i.severity === "high").length
      },
      groups,
      reviews,
      reviewers,
      related_issues: related,
      last_validation: last ? { id: last.id, pairs_checked: last.pairs_checked, issues: last.issues, basis: last.basis, checked_by: lastBy[last.checked_by] ?? null, checked_at: iso(last.checked_at) } : null,
      basis: crawlBasis ? { crawl_run_id: crawlBasis.id, finished_at: iso(crawlBasis.finished_at) } : null,
      rules: ["Không canonical mọi ngôn ngữ về bản gốc", "Không tự tạo bản dịch hàng loạt", "Không tạo trang doorway trùng nội dung giữa thị trường", "Hreflang phải tương hỗ giữa các locale, có self-reference"]
    }, ctx.meta({ site_id: site.id, data_through: crawlBasis?.finished_at ? iso(crawlBasis.finished_at)!.slice(0, 10) : null, freshness: "fresh", completeness: "complete", definition_version: "hreflang_check_v1", warnings }));
  });

  /** Kiểm tra lại tương hỗ trên quan sát mới nhất; ghi nhật ký kiểm tra (không sửa website). */
  app.post("/api/v1/locale-validations", async (req, reply) =>
    withIdempotency(req, reply, "POST /locale-validations", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "specialty.manage", "technical.run");
      ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), group_key: z.string().max(80).optional() }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      assertModule(site, "international");
      const rows = await ctx.q<PairRow>("SELECT id, group_key, group_label, locale, url, http_status, canonical, alternates, translation_status, reviewer_user_id, glossary_ok, currency_ok, cta_localized, examples_ok, review_note, reviewed_at, updated_at, version FROM locale_pairs WHERE site_id = $1 AND ($2::text IS NULL OR group_key = $2) ORDER BY group_key, locale", [site.id, body.group_key ?? null]);
      if (!rows.length) throw new DomainError("NOT_FOUND", "Không có cặp locale trong phạm vi kiểm tra");
      const issues = validatePairs(rows);
      const id = newId("lv");
      const basis = "Quan sát crawl gần nhất (HTTP status, canonical, thẻ hreflang); crawl lại để cập nhật trước khi kết luận đã sửa";
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO locale_validations (id, tenant_id, site_id, pairs_checked, issues, basis, checked_by, checked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [id, ctx.tenant.id, site.id, rows.length, JSON.stringify(issues), basis, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "locale.validate", object_type: "site", object_id: site.id, summary: `Kiểm tra tương hỗ hreflang ${rows.length} trang: ${issues.filter((i) => i.severity === "high").length} lỗi cao, ${issues.length} vấn đề` });
      });
      const names = await userNames(ctx, rows.map((r) => r.reviewer_user_id));
      return { status: 201, body: { data: { id, pairs_checked: rows.length, issues, groups: groupView(rows, issues, names), checked_at: ctx.nowIso(), basis }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  /** Giao người duyệt bản địa hoá, duyệt hoặc yêu cầu sửa. Duyệt cần đủ 4 tiêu chí; không chỉ dịch máy. */
  app.post("/api/v1/localization-reviews", async (req, reply) =>
    withIdempotency(req, reply, "POST /localization-reviews", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({
        pair_id: z.string().min(1),
        action: z.enum(["assign", "approve", "request_changes"]),
        expected_version: z.number().int().min(1),
        reviewer_user_id: z.string().min(1).optional(),
        checks: z.strictObject({ glossary_ok: z.boolean(), currency_ok: z.boolean(), cta_localized: z.boolean(), examples_ok: z.boolean() }).optional(),
        note: z.string().trim().max(1000).optional()
      }).parse(req.body ?? {});
      const row = (await ctx.q<PairRow & { site_id: string }>("SELECT * FROM locale_pairs WHERE id = $1", [body.pair_id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(row.site_id);
      assertModule(site, "international");
      assertVersion(row.version, body.expected_version, "Bản địa hoá");
      if (row.translation_status === "source") throw new DomainError("VALIDATION_FAILED", "Trang ngôn ngữ gốc không cần duyệt bản địa hoá");
      let next = row.translation_status;
      let reviewer = row.reviewer_user_id;
      const checks = body.checks ?? { glossary_ok: row.glossary_ok ?? false, currency_ok: row.currency_ok ?? false, cta_localized: row.cta_localized ?? false, examples_ok: row.examples_ok ?? false };
      if (body.action === "assign") {
        if (!body.reviewer_user_id) throw new DomainError("VALIDATION_FAILED", "Chọn người duyệt địa phương", { fieldErrors: { reviewer_user_id: "Bắt buộc" } });
        const members = await projectMembers(ctx, p.id, REVIEW_ROLES);
        if (!members.some((m) => m.id === body.reviewer_user_id)) throw new DomainError("VALIDATION_FAILED", "Người duyệt không thuộc dự án hoặc không có vai trò nội dung", { fieldErrors: { reviewer_user_id: "Không hợp lệ" } });
        if (row.translation_status === "approved") throw new DomainError("CONFLICT", "Bản đã duyệt; đánh dấu cần cập nhật trước khi giao lại");
        reviewer = body.reviewer_user_id;
        next = "in_review";
      } else if (body.action === "approve") {
        if (row.translation_status !== "in_review") throw new DomainError("CONFLICT", "Chỉ duyệt bản đang ở bước người duyệt địa phương (giao bản địa hoá trước)");
        if (!row.reviewer_user_id) throw new DomainError("HARD_BLOCKER", "Chưa có người duyệt địa phương");
        const missing = Object.entries({ glossary_ok: "thuật ngữ", currency_ok: "tiền tệ", cta_localized: "CTA bản địa", examples_ok: "ví dụ phù hợp thị trường" }).filter(([k]) => !checks[k as keyof typeof checks]).map(([, v]) => v);
        if (missing.length) throw new DomainError("HARD_BLOCKER", `Chưa đạt: ${missing.join(", ")}. Không duyệt bản chỉ dịch máy`, { context: { missing } });
        if (row.http_status !== 200) throw new DomainError("HARD_BLOCKER", `URL bản địa hoá đang trả HTTP ${row.http_status ?? "chưa rõ"}`);
        next = "approved";
      } else {
        if (!body.note || body.note.length < 5) throw new DomainError("VALIDATION_FAILED", "Ghi rõ điểm cần sửa", { fieldErrors: { note: "Tối thiểu 5 ký tự" } });
        next = "in_review";
      }
      const updated = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>(
          "UPDATE locale_pairs SET translation_status = $2, reviewer_user_id = $3, glossary_ok = $4, currency_ok = $5, cta_localized = $6, examples_ok = $7, review_note = COALESCE($8, review_note), reviewed_at = CASE WHEN $9::boolean THEN $10::timestamptz ELSE reviewed_at END, updated_at = $10, version = version + 1 WHERE id = $1 AND version = $11 RETURNING version",
          [row.id, next, reviewer, checks.glossary_ok, checks.currency_ok, checks.cta_localized, checks.examples_ok, body.note ?? null, body.action === "approve", ctx.nowIso(), row.version]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản địa hoá vừa được người khác cập nhật", { context: { current_version: row.version + 1 } });
        await ctx.audit(q, { action: `localization.${body.action}`, object_type: "locale_pair", object_id: row.id, summary: `${body.action === "assign" ? "Giao duyệt" : body.action === "approve" ? "Duyệt" : "Yêu cầu sửa"} bản ${row.locale} ${row.url}`, before: { status: row.translation_status, reviewer: row.reviewer_user_id }, after: { status: next, reviewer, checks } });
        return r.rows[0].version;
      });
      return { status: 200, body: { data: { id: row.id, translation_status: next, reviewer_user_id: reviewer, checks, version: updated }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
