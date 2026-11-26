/**
 * S21 Phát hiện suy giảm và làm mới (/refresh). So clicks/impressions theo trang giữa hai kỳ 28 ngày hoàn chỉnh
 * từ gsc_facts aggregation_type 'page' (comparePeriods): kỳ thiếu ngày → incomplete, không kết luận tụt (T022).
 * Lý do là giả thuyết có bằng chứng (dữ kiện cũ, claim thu hồi, sai intent/CTR, kỹ thuật, nhu cầu giảm).
 * Không có hành động xoá: 0 clicks không phải lý do xoá trang. Chọn làm mới tạo brief/việc kế thừa URL và baseline,
 * không tự xuất bản.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, comparePeriods, CONTENT_TRANSITIONS, newId, ratio } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Ctx, SiteInfo } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { siteFromQuery } from "../../lib/scope";
import { periodFor } from "../../lib/metrics";
import { requireAny } from "./g3-shared";

const DECLINE_THRESHOLD = -0.15;

interface Agg { clicks: number; impressions: number; pos_sum: number; pos_impr: number; days: Set<string>; daily: Map<string, number> }
const emptyAgg = (): Agg => ({ clicks: 0, impressions: 0, pos_sum: 0, pos_impr: 0, days: new Set(), daily: new Map() });

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface Hypothesis { key: string; label: string; status: "supported" | "not_supported" | "unknown"; evidence: { label: string; value: string; source: string }[] }

async function analyze(ctx: Ctx, site: SiteInfo, onlyUrl?: string) {
  const per = periodFor(undefined);
  const facts = await ctx.q<{ page: string; date: string; clicks: number; impressions: number; position_sum: number | null }>(
    "SELECT page, date::text AS date, clicks, impressions, position_sum::float AS position_sum FROM gsc_facts WHERE site_id = $1 AND aggregation_type = 'page' AND date BETWEEN $2 AND $3 AND ($4::text IS NULL OR page = $4)",
    [site.id, per.prevStart, per.end, onlyUrl ?? null]
  );
  const minDate = (await ctx.q<{ d: string | null }>("SELECT min(date)::text AS d FROM gsc_facts WHERE site_id = $1", [site.id]))[0]?.d ?? null;
  const pages = new Map<string, { cur: Agg; prev: Agg }>();
  for (const f of facts) {
    const e = pages.get(f.page) ?? { cur: emptyAgg(), prev: emptyAgg() };
    pages.set(f.page, e);
    const a = f.date >= per.start ? e.cur : e.prev;
    a.clicks += f.clicks;
    a.impressions += f.impressions;
    if (f.position_sum !== null) { a.pos_sum += Number(f.position_sum); a.pos_impr += f.impressions; }
    a.days.add(f.date);
    a.daily.set(f.date, (a.daily.get(f.date) ?? 0) + f.clicks);
  }
  const urls = await ctx.q<any>("SELECT id, normalized_url, path, http_status, indexability, index_state, declared_canonical, google_canonical, content_id, title, last_crawled_at FROM site_urls WHERE site_id = $1", [site.id]);
  const contents = await ctx.q<any>("SELECT id, title, state, target_url, last_published_at, last_verified_at, brief_id, version, refresh_reason, primary_keyword_id FROM content_items WHERE site_id = $1", [site.id]);
  const claims = contents.length ? await ctx.q<{ content_id: string; id: string; status: string; assertion: string }>("SELECT l.content_id, c.id, c.status, c.assertion FROM content_claim_links l JOIN claims c ON c.id = l.claim_id WHERE l.content_id = ANY($1)", [contents.map((c: any) => c.id)]) : [];
  const decisions = await ctx.q<any>("SELECT id, url, action, reason, defer_until::text AS defer_until, result_ref, created_by, created_at FROM refresh_decisions WHERE site_id = $1 ORDER BY created_at DESC", [site.id]);
  const curDays = daysBetween(per.start, per.end);
  const prevDays = daysBetween(per.prevStart, per.prevEnd);
  const seasonalityKnown = minDate !== null && minDate <= new Date(Date.parse(`${per.start}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
  const nowMs = ctx.now().getTime();
  const out = [];
  for (const [page, { cur, prev }] of pages) {
    const clicks = comparePeriods({ value: cur.clicks, completeDays: cur.days.size, days: per.days }, { value: prev.clicks, completeDays: prev.days.size, days: per.days });
    const impressions = comparePeriods({ value: cur.impressions, completeDays: cur.days.size, days: per.days }, { value: prev.impressions, completeDays: prev.days.size, days: per.days });
    const ctrCur = ratio(cur.clicks, cur.impressions);
    const ctrPrev = ratio(prev.clicks, prev.impressions);
    const posCur = cur.pos_impr ? Math.round((cur.pos_sum / cur.pos_impr) * 10) / 10 : null;
    const posPrev = prev.pos_impr ? Math.round((prev.pos_sum / prev.pos_impr) * 10) / 10 : null;
    const incomplete = clicks.incomplete || cur.days.size < per.days || prev.days.size < per.days;
    const declining = !incomplete && clicks.change !== null && clicks.change <= DECLINE_THRESHOLD;
    const url = urls.find((u: any) => u.normalized_url === page) ?? null;
    const content = contents.find((c: any) => c.id === url?.content_id || c.target_url === page) ?? null;
    const missingCur = curDays.filter((d) => !cur.days.has(d));
    const missingPrev = prevDays.filter((d) => !prev.days.has(d));
    const hyps: Hypothesis[] = [];
    hyps.push({ key: "completeness", label: "Độ đầy đủ dữ liệu hai kỳ", status: incomplete ? "supported" : "not_supported", evidence: [{ label: "Ngày có dữ liệu kỳ này", value: `${cur.days.size}/${per.days}${missingCur.length ? ` (thiếu ${missingCur.slice(0, 3).join(", ")}${missingCur.length > 3 ? "…" : ""})` : ""}`, source: "GSC page" }, { label: "Ngày có dữ liệu kỳ trước", value: `${prev.days.size}/${per.days}${missingPrev.length ? ` (thiếu ${missingPrev.slice(0, 3).join(", ")})` : ""}`, source: "GSC page" }] });
    hyps.push({ key: "seasonality", label: "Mùa vụ", status: "unknown", evidence: [{ label: "Dữ liệu cùng kỳ năm trước", value: seasonalityKnown ? "Có" : "Chưa đủ 13 tháng dữ liệu để kiểm tra mùa vụ", source: "GSC" }] });
    const techIssues: { label: string; value: string; source: string }[] = [];
    if (url) {
      if (url.http_status !== null && url.http_status !== 200) techIssues.push({ label: "HTTP", value: String(url.http_status), source: "Crawl" });
      if (url.http_status === null) techIssues.push({ label: "HTTP", value: "Chưa kiểm tra được", source: "Crawl" });
      if (url.indexability !== "indexable") techIssues.push({ label: "Indexability", value: url.indexability, source: "Crawl" });
      if (url.google_canonical && url.declared_canonical && url.google_canonical !== url.declared_canonical) techIssues.push({ label: "Canonical Google chọn khác", value: url.google_canonical, source: "URL Inspection" });
      if (url.index_state === "excluded" || url.index_state === "not_indexed") techIssues.push({ label: "Trạng thái index", value: url.index_state, source: "URL Inspection" });
    }
    hyps.push({ key: "technical", label: "Kỹ thuật (HTTP, index, canonical)", status: !url ? "unknown" : techIssues.length ? "supported" : "not_supported", evidence: url ? (techIssues.length ? techIssues : [{ label: "HTTP / index", value: `${url.http_status ?? "N/A"} · ${url.indexability} · ${url.index_state}`, source: "Crawl + URL Inspection" }]) : [{ label: "URL", value: "Chưa có trong kho URL", source: "Crawl" }] });
    const cClaims = content ? claims.filter((c) => c.content_id === content.id) : [];
    const revoked = cClaims.filter((c) => c.status === "revoked");
    const staleClaims = cClaims.filter((c) => ["expired", "disputed", "needs_evidence"].includes(c.status));
    hyps.push({ key: "claim_revoked", label: "Claim bị thu hồi", status: !content ? "unknown" : revoked.length ? "supported" : "not_supported", evidence: revoked.length ? revoked.map((c) => ({ label: c.id, value: c.assertion, source: "Claim registry" })) : [{ label: "Claim thu hồi", value: content ? "Không có" : "Chưa gắn nội dung", source: "Claim registry" }] });
    const ageDays = content?.last_published_at ? Math.floor((nowMs - Date.parse(String(iso(content.last_published_at)))) / 86_400_000) : null;
    hyps.push({ key: "stale_facts", label: "Dữ kiện cũ", status: !content ? "unknown" : (ageDays !== null && ageDays > 180) || staleClaims.length ? "supported" : "not_supported", evidence: [{ label: "Cập nhật lần cuối", value: ageDays === null ? "Chưa rõ" : `${ageDays} ngày trước`, source: "Kho nội dung" }, ...staleClaims.map((c) => ({ label: c.id, value: `${c.status}: ${c.assertion}`, source: "Claim registry" }))] });
    const ctrChange = ctrCur.value !== null && ctrPrev.value !== null && ctrPrev.value > 0 ? (ctrCur.value - ctrPrev.value) / ctrPrev.value : null;
    const demandDown = impressions.change !== null && impressions.change <= DECLINE_THRESHOLD && (ctrChange === null || Math.abs(ctrChange) < 0.1);
    hyps.push({ key: "demand_down", label: "Nhu cầu giảm", status: incomplete ? "unknown" : demandDown ? "supported" : "not_supported", evidence: [{ label: "Impressions", value: impressions.change === null ? impressions.reason_null ?? "N/A" : `${Math.round(impressions.change * 1000) / 10}%`, source: "GSC page" }, { label: "CTR", value: ctrChange === null ? "N/A" : `${Math.round(ctrChange * 1000) / 10}%`, source: "GSC page" }] });
    const intentMismatch = impressions.change !== null && impressions.change > -0.1 && ctrChange !== null && ctrChange <= -0.15;
    hyps.push({ key: "intent_mismatch", label: "Sai intent / snippet (CTR giảm khi impressions giữ)", status: incomplete ? "unknown" : intentMismatch ? "supported" : "not_supported", evidence: [{ label: "CTR kỳ này / kỳ trước", value: `${ctrCur.value === null ? "N/A" : `${(ctrCur.value * 100).toFixed(2)}%`} / ${ctrPrev.value === null ? "N/A" : `${(ctrPrev.value * 100).toFixed(2)}%`}`, source: "GSC page" }] });
    const posDrop = posCur !== null && posPrev !== null && posCur - posPrev >= 1;
    hyps.push({ key: "position_drop", label: "Vị trí trung bình giảm", status: incomplete ? "unknown" : posDrop ? "supported" : "not_supported", evidence: [{ label: "Vị trí kỳ này / kỳ trước", value: `${posCur ?? "N/A"} / ${posPrev ?? "N/A"}`, source: "GSC page (có trọng số impressions)" }] });
    const supported = hyps.filter((h) => h.key !== "completeness" && h.status === "supported");
    const confidence = incomplete ? "low" : supported.length >= 2 ? "high" : supported.length === 1 ? "medium" : "low";
    const lastDecision = decisions.find((d: any) => d.url === page) ?? null;
    const deferred = lastDecision?.action === "defer" && lastDecision.defer_until && lastDecision.defer_until >= per.end ? lastDecision : null;
    out.push({
      url: page, path: url?.path ?? page.replace(/^https?:\/\/[^/]+/, ""), url_id: url?.id ?? null, title: content?.title ?? url?.title ?? null,
      content: content ? { id: content.id, title: content.title, state: content.state, version: content.version, refresh_reason: content.refresh_reason, brief_id: content.brief_id, can_mark: CONTENT_TRANSITIONS[content.state]?.includes("refresh_candidate") ?? false } : null,
      clicks: { current: cur.clicks, previous: prev.clicks, change: clicks.change, reason_null: clicks.reason_null },
      impressions: { current: cur.impressions, previous: prev.impressions, change: impressions.change, reason_null: impressions.reason_null },
      ctr: { current: ctrCur.value, previous: ctrPrev.value },
      position: { current: posCur, previous: posPrev },
      complete_days: { current: cur.days.size, previous: prev.days.size, expected: per.days },
      incomplete, declining, zero_clicks: cur.clicks === 0,
      hypotheses: hyps, supported: supported.map((h) => h.key), confidence,
      daily: { current: curDays.map((d) => cur.daily.get(d) ?? null), previous: prevDays.map((d) => prev.daily.get(d) ?? null) },
      last_decision: lastDecision ? { ...lastDecision, created_at: iso(lastDecision.created_at) } : null,
      deferred_until: deferred?.defer_until ?? null
    });
  }
  return { period: per, pages: out, seasonality_known: seasonalityKnown };
}

export async function registerRefresh(app: FastifyInstance) {
  app.get("/api/v1/refresh-candidates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("content.read");
    const site = await siteFromQuery(ctx, req.query);
    const a = await analyze(ctx, site);
    const declining = a.pages.filter((p) => p.declining).sort((x, y) => (x.clicks.current - x.clicks.previous) - (y.clicks.current - y.clicks.previous));
    const incomplete = a.pages.filter((p) => p.incomplete);
    const annotations = await ctx.q<any>("SELECT id, date::text AS date, kind, title FROM annotations WHERE project_id = $1 AND (site_id = $2 OR site_id IS NULL) AND date BETWEEN $3 AND $4 ORDER BY date", [ctx.requireProject().id, site.id, a.period.prevStart, a.period.end]);
    const gsc = (await ctx.q<{ data_through: string | null; status: string }>("SELECT data_through::text, status FROM connections WHERE site_id = $1 AND provider = 'gsc' ORDER BY created_at LIMIT 1", [site.id]))[0] ?? null;
    return sendOk(reply, {
      site: { id: site.id, domain: site.domain },
      period: { current: { start: a.period.start, end: a.period.end }, previous: { start: a.period.prevStart, end: a.period.prevEnd }, days: a.period.days },
      threshold: DECLINE_THRESHOLD,
      candidates: declining,
      incomplete,
      stable_count: a.pages.filter((p) => !p.declining && !p.incomplete).length,
      zero_click_pages: a.pages.filter((p) => p.zero_clicks).length,
      pages_total: a.pages.length,
      annotations,
      seasonality_known: a.seasonality_known,
      can: { mark: ctx.has("content.edit") || ctx.has("brief.manage") || ctx.has("review.decide"), brief: ctx.has("brief.manage"), work_item: ctx.has("roadmap.manage") || ctx.has("brief.manage"), defer: ctx.has("brief.manage") || ctx.has("review.decide") || ctx.has("roadmap.manage") }
    }, ctx.meta({ site_id: site.id, data_through: gsc?.data_through ?? null, completeness: incomplete.length ? "partial" : "complete", definition_version: "refresh_decay_v1", warnings: ["Giả thuyết cần kiểm chứng: biểu đồ trước/sau không chứng minh nhân quả", "Trang có kỳ thiếu ngày được đánh dấu chưa đủ dữ liệu, không kết luận tụt", "Không xoá trang chỉ vì 0 clicks trong một kỳ ngắn"] }));
  });

  app.post("/api/v1/refresh-decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /refresh-decisions", async () => {
      const ctx = req.ctx;
      const p = ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), url: z.string().url().max(500), action: z.enum(["mark_candidate", "create_brief", "create_work_item", "defer"]), reason: z.string().trim().min(5).max(500), defer_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), expected_version: z.number().int().min(1).optional() }).parse(req.body ?? {});
      if (body.action === "create_brief") ctx.require("brief.manage");
      else if (body.action === "create_work_item") requireAny(ctx, "roadmap.manage", "brief.manage");
      else if (body.action === "mark_candidate") requireAny(ctx, "content.edit", "brief.manage", "review.decide");
      else requireAny(ctx, "brief.manage", "review.decide", "roadmap.manage");
      const site = await ctx.site(body.site_id);
      const a = await analyze(ctx, site, body.url);
      const pg = a.pages[0];
      if (!pg) throw new DomainError("NOT_FOUND", "URL chưa có dữ liệu GSC cấp trang trong hai kỳ so sánh");
      if (pg.incomplete && body.action !== "defer") throw new DomainError("DATA_STALE", "Dữ liệu hai kỳ chưa đầy đủ: chưa kết luận suy giảm, chỉ có thể hoãn");
      if (body.action === "defer" && !body.defer_until) throw new DomainError("VALIDATION_FAILED", "Cần ngày xem lại", { fieldErrors: { defer_until: "Bắt buộc khi hoãn" } });
      const evidence = { clicks: pg.clicks, impressions: pg.impressions, ctr: pg.ctr, position: pg.position, complete_days: pg.complete_days, supported: pg.supported, confidence: pg.confidence, period: { current: [a.period.start, a.period.end], previous: [a.period.prevStart, a.period.prevEnd] } };
      const baseline = `Baseline GSC cấp trang: ${pg.clicks.previous} clicks (${a.period.prevStart}..${a.period.prevEnd}) → ${pg.clicks.current} clicks (${a.period.start}..${a.period.end})`;
      const out = await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        let resultRef: string | null = null;
        const content = pg.content ? (await q.query<any>("SELECT * FROM content_items WHERE id = $1 AND project_id = $2 FOR UPDATE", [pg.content.id, p.id])).rows[0] : null;
        if (body.action === "mark_candidate") {
          if (!content) throw new DomainError("CONFLICT", "URL chưa gắn nội dung trong kho: tạo brief hoặc việc thay vì đánh dấu");
          if (body.expected_version !== undefined && content.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", "Nội dung đã thay đổi", { context: { current_version: content.version } });
          assertTransition("content", CONTENT_TRANSITIONS, content.state, "refresh_candidate");
          await q.query("UPDATE content_items SET state = 'refresh_candidate', refresh_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1", [content.id, `${body.reason} (${baseline})`, now]);
          resultRef = content.id;
        } else if (body.action === "create_brief") {
          const orig = content?.brief_id ? (await q.query<any>("SELECT * FROM briefs WHERE id = $1", [content.brief_id])).rows[0] : null;
          const kw = content?.primary_keyword_id ? (await q.query<any>("SELECT intent FROM keywords WHERE id = $1", [content.primary_keyword_id])).rows[0] : null;
          const id = newId("br");
          const row = {
            title: `Làm mới: ${content?.title ?? pg.path}`, locale: orig?.locale ?? site.default_locale, audience: orig?.audience ?? "", intent: orig?.intent ?? kw?.intent ?? "informational", target_url: body.url,
            unique_value: "", questions: orig?.questions ?? [], outline: orig?.outline ?? [], cta: orig?.cta ?? null, evidence_refs: orig?.evidence_refs ?? [], internal_links: orig?.internal_links ?? [],
            acceptance: [baseline, `Giả thuyết đang có bằng chứng: ${pg.supported.join(", ") || "chưa rõ"}`, "Giữ URL hiện tại; không tự xuất bản", body.reason],
            owner_user_id: ctx.user.id, expert_user_id: orig?.expert_user_id ?? null, primary_keyword_id: orig?.primary_keyword_id ?? content?.primary_keyword_id ?? null, cluster_id: orig?.cluster_id ?? null
          };
          const hash = `sha256:${hashPayload(row)}`;
          await q.query(
            `INSERT INTO briefs (id, tenant_id, project_id, site_id, title, locale, audience, intent, primary_keyword_id, cluster_id, target_url, unique_value, questions, outline, cta, evidence_refs, internal_links, acceptance, owner_user_id, expert_user_id, status, revision, version, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'draft',1,1,$21,$21)`,
            [id, ctx.tenant.id, p.id, site.id, row.title, row.locale, row.audience, row.intent, row.primary_keyword_id, row.cluster_id, row.target_url, row.unique_value, JSON.stringify(row.questions), JSON.stringify(row.outline), row.cta, JSON.stringify(row.evidence_refs), JSON.stringify(row.internal_links), JSON.stringify(row.acceptance), row.owner_user_id, row.expert_user_id, now]
          );
          await q.query("INSERT INTO brief_revisions (id, tenant_id, brief_id, revision, snapshot, hash, author_id, created_at) VALUES ($1,$2,$3,1,$4,$5,$6,$7)", [newId("brv"), ctx.tenant.id, id, JSON.stringify(row), hash, ctx.user.id, now]);
          await ctx.audit(q, { action: "brief.create_refresh", object_type: "brief", object_id: id, summary: `Brief làm mới cho ${pg.path} (kế thừa URL và baseline)` });
          resultRef = id;
        } else if (body.action === "create_work_item") {
          const id = newId("wi");
          await q.query(
            "INSERT INTO work_items (id, tenant_id, project_id, site_id, title, kind, role, estimate_hours, state, priority, acceptance, outcome_metric, content_id, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'refresh','writer',4,'backlog',2,$6,$7,$8,1,$9,$9)",
            [id, ctx.tenant.id, p.id, site.id, `Làm mới: ${content?.title ?? pg.path}`, `${baseline}. ${body.reason}`, "Clicks GSC cấp trang 28 ngày hoàn chỉnh (so cùng độ dài)", content?.id ?? null, now]
          );
          resultRef = id;
        }
        const did = newId("rfd");
        await q.query("INSERT INTO refresh_decisions (id, tenant_id, project_id, site_id, url, content_id, action, reason, defer_until, evidence, result_ref, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)", [did, ctx.tenant.id, p.id, site.id, body.url, content?.id ?? null, body.action, body.reason, body.defer_until ?? null, JSON.stringify(evidence), resultRef, ctx.user.id, now]);
        await ctx.audit(q, { action: `refresh.${body.action}`, object_type: content ? "content" : "site_url", object_id: content?.id ?? pg.url_id ?? body.url, summary: `${body.action} cho ${pg.path}: ${body.reason}`, after: { decision_id: did, result_ref: resultRef } });
        return { id: did, action: body.action, result_ref: resultRef };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
