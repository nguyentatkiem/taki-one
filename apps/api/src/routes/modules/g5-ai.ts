/**
 * S34 Hiện diện trên tìm kiếm AI. Ba lớp đo tách biệt: (1) báo cáo first-party của nền tảng,
 * (2) bộ prompt mẫu có phương pháp, (3) referral/on-site. Tỷ lệ citation = response hợp lệ có citation /
 * response hợp lệ (T028: 5/16, lỗi ngoài mẫu số). Mention khác citation (T086). So hai kỳ chỉ khi
 * prompt_set_version + method_version + surface tương thích (T087). Không gộp surface thành "độ phủ AI" (T088).
 * Báo cáo first-party chưa có API kiểm chứng → capability unknown, không bịa endpoint (T089).
 * Tất cả lỗi → rate null + chi tiết lỗi, không hiện 0% (T090).
 */
import type { FastifyInstance } from "fastify";
import { DomainError, zVisibilityInput } from "@taki/contracts";
import { available, canReserve, citationRate, newId, wilsonInterval } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";
import { iso, minor, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { siteFromQuery } from "../../lib/scope";
import { PERIOD } from "../../lib/metrics";
import { assertModule, moduleDisabled, siteRef, userNames } from "./g5-common";

/** Chi phí ước tính mỗi yêu cầu mẫu (VND minor) của provider demo. */
export const AI_UNIT_COST_MINOR = 25_000n;

const SURFACE_LABEL: Record<string, string> = { model_api: "Model API", consumer_ui: "Giao diện người dùng (consumer UI)", serp_provider: "SERP provider (AI Overview)", first_party_report: "Báo cáo first-party của nền tảng" };
const STAGE_LABEL: Record<string, string> = { discovery: "Khám phá", comparison: "So sánh", purchase: "Mua", support: "Hỗ trợ" };

interface RunRow { id: string; site_id: string; prompt_set_id: string; prompt_set_version: string; surface: string; provider: string; model: string | null; collection_method: string; method_version: string; locale: string; geography: string | null; repetitions: number; requested: number; status: string; budget_reservation_id: string | null; started_at: Date | null; finished_at: Date | null; created_by: string; created_at: Date }
interface RespRow { id: string; run_id: string; prompt_item_id: string; repetition: number; status: "ok" | "error" | "skipped" | "unsupported"; error: string | null; response_excerpt: string | null; brand_mentioned: boolean; site_cited: boolean; collected_at: Date; stage: string; exact_prompt: string }
interface CitRow { id: string; response_id: string; kind: string; url: string | null; domain: string | null; name: string | null; position: number | null; is_own: boolean }

/** Hai lần chạy chỉ so được khi cùng surface, cùng bộ mẫu + version, cùng phương pháp, cùng locale. */
export function compatibility(a: RunRow, b: RunRow) {
  const reasons: string[] = [];
  if (a.surface !== b.surface) reasons.push(`Surface khác nhau: ${SURFACE_LABEL[a.surface] ?? a.surface} ≠ ${SURFACE_LABEL[b.surface] ?? b.surface}`);
  if (a.prompt_set_id !== b.prompt_set_id) reasons.push("Bộ câu hỏi mẫu khác nhau");
  if (a.prompt_set_version !== b.prompt_set_version) reasons.push(`Phiên bản bộ mẫu khác nhau: ${a.prompt_set_version} ≠ ${b.prompt_set_version}`);
  if (a.method_version !== b.method_version) reasons.push(`Phương pháp thu thập khác nhau: ${a.method_version} ≠ ${b.method_version}`);
  if (a.locale !== b.locale) reasons.push(`Locale khác nhau: ${a.locale} ≠ ${b.locale}`);
  if ((a.model ?? "") !== (b.model ?? "")) reasons.push(`Model khác nhau: ${a.model ?? "không rõ"} ≠ ${b.model ?? "không rõ"} (ghi nhận thay đổi phương pháp)`);
  const blocking = reasons.filter((r) => !r.startsWith("Model"));
  return { comparable: blocking.length === 0, reasons, warnings: reasons.filter((r) => r.startsWith("Model")) };
}

function runSummary(run: RunRow, resp: RespRow[]) {
  const mine = resp.filter((r) => r.run_id === run.id);
  const c = citationRate(mine.map((r) => ({ status: r.status, cited: r.site_cited })));
  const eligible = mine.filter((r) => r.status === "ok");
  const mentions = eligible.filter((r) => r.brand_mentioned).length;
  const mentionOnly = eligible.filter((r) => r.brand_mentioned && !r.site_cited).length;
  const interval = c.rate.value === null ? null : wilsonInterval(c.cited, c.eligible);
  const unsupported = mine.filter((r) => r.status === "unsupported").length;
  return {
    requested: run.requested, collected: mine.length, eligible: c.eligible, errors: c.errors, skipped: mine.filter((r) => r.status === "skipped").length, unsupported,
    cited: c.cited, rate: c.rate, mentions, mention_only: mentionOnly,
    mention_rate: eligible.length ? { value: mentions / eligible.length, numerator: mentions, denominator: eligible.length, reason_null: null } : { value: null, numerator: mentions, denominator: 0, reason_null: "Không có response hợp lệ" },
    interval: interval ? { ...interval, method: "Wilson 95%", n: c.eligible } : null,
    interval_note: interval ? null : c.eligible < 10 ? "Mẫu hợp lệ dưới 10: không tính khoảng tin cậy" : null,
    definition: "Tỷ lệ trong mẫu = response hợp lệ có citation URL của site / response hợp lệ. Lỗi, bỏ qua, không hỗ trợ không vào mẫu số. Không phải thị phần AI."
  };
}

function runView(run: RunRow, resp: RespRow[], names: Record<string, string>) {
  return {
    id: run.id, surface: run.surface, surface_label: SURFACE_LABEL[run.surface] ?? run.surface, provider: run.provider, model: run.model, collection_method: run.collection_method,
    method_version: run.method_version, prompt_set_id: run.prompt_set_id, prompt_set_version: run.prompt_set_version, locale: run.locale, geography: run.geography,
    repetitions: run.repetitions, status: run.status, started_at: iso(run.started_at), finished_at: iso(run.finished_at), created_by: names[run.created_by] ?? null,
    budget_reservation_id: run.budget_reservation_id, counts: runSummary(run, resp)
  };
}

async function loadRuns(ctx: Ctx, site: SiteInfo) {
  const runs = await ctx.q<RunRow>("SELECT * FROM visibility_runs WHERE site_id = $1 ORDER BY COALESCE(finished_at, created_at) DESC, id", [site.id]);
  const ids = runs.map((r) => r.id);
  const resp = ids.length ? await ctx.q<RespRow>("SELECT a.id, a.run_id, a.prompt_item_id, a.repetition, a.status, a.error, a.response_excerpt, a.brand_mentioned, a.site_cited, a.collected_at, i.stage, i.exact_prompt FROM ai_responses a JOIN prompt_items i ON i.id = a.prompt_item_id WHERE a.run_id = ANY($1) ORDER BY a.id", [ids]) : [];
  return { runs, resp };
}

async function runDetail(ctx: Ctx, site: SiteInfo, runs: RunRow[], resp: RespRow[], run: RunRow) {
  const mine = resp.filter((r) => r.run_id === run.id);
  const cits = mine.length ? await ctx.q<CitRow>("SELECT id, response_id, kind, url, domain, name, position, is_own FROM citation_observations WHERE response_id = ANY($1) ORDER BY position NULLS LAST, id", [mine.map((r) => r.id)]) : [];
  const byResp = new Map<string, CitRow[]>();
  for (const c of cits) (byResp.get(c.response_id) ?? byResp.set(c.response_id, []).get(c.response_id)!).push(c);
  const ownPages = new Map<string, number>();
  const competitors = new Map<string, number>();
  for (const c of cits) {
    if (c.kind !== "citation" || !c.url) continue;
    const r = mine.find((x) => x.id === c.response_id);
    if (!r || r.status !== "ok") continue;
    if (c.is_own) ownPages.set(c.url, (ownPages.get(c.url) ?? 0) + 1);
    else competitors.set(c.domain ?? c.url, (competitors.get(c.domain ?? c.url) ?? 0) + 1);
  }
  const stages = ["discovery", "comparison", "purchase", "support"].map((s) => {
    const rs = mine.filter((r) => r.stage === s);
    const c = citationRate(rs.map((r) => ({ status: r.status, cited: r.site_cited })));
    return { stage: s, label: STAGE_LABEL[s], requested: rs.length, eligible: c.eligible, errors: c.errors, cited: c.cited, rate: c.rate };
  });
  // Kỳ trước cùng surface để so sánh (hiện lý do khi không tương thích)
  const prev = runs.filter((r) => r.id !== run.id && r.surface === run.surface && new Date(r.finished_at ?? r.created_at) < new Date(run.finished_at ?? run.created_at) && ["completed", "partial"].includes(r.status))[0];
  let comparison = null;
  if (prev) {
    const comp = compatibility(run, prev);
    const a = runSummary(run, resp);
    const b = runSummary(prev, resp);
    comparison = { previous_run_id: prev.id, previous: { prompt_set_version: prev.prompt_set_version, method_version: prev.method_version, model: prev.model, finished_at: iso(prev.finished_at), counts: b }, ...comp, delta: comp.comparable && a.rate.value !== null && b.rate.value !== null ? a.rate.value - b.rate.value : null, delta_reason_null: comp.comparable ? (a.rate.value === null || b.rate.value === null ? "Một kỳ không có response hợp lệ" : null) : "Không so sánh được: bộ mẫu hoặc phương pháp khác nhau" };
  }
  // Đề xuất là giả thuyết, dựa trên dữ liệu mẫu (không phải công thức chắc chắn)
  const hypotheses: { text: string; evidence: string }[] = [];
  const weakest = stages.filter((s) => s.eligible > 0).sort((x, y) => (x.rate.value ?? 0) - (y.rate.value ?? 0))[0];
  if (weakest && (weakest.rate.value ?? 0) < (runSummary(run, resp).rate.value ?? 0)) hypotheses.push({ text: `Nhóm câu hỏi "${weakest.label}" ít được dẫn nguồn hơn mức chung; có thể site thiếu trang trả lời trực tiếp, có dữ kiện riêng cho nhóm này.`, evidence: `${weakest.cited}/${weakest.eligible} response hợp lệ có citation` });
  const topComp = [...competitors.entries()].sort((x, y) => y[1] - x[1])[0];
  if (topComp) hypotheses.push({ text: `${topComp[0]} được dẫn ở các câu trả lời site không được dẫn; nên đối chiếu nội dung trang đó (độ rõ, dữ kiện, cập nhật) với trang tương ứng của site.`, evidence: `${topComp[1]} citation trong response hợp lệ` });
  if (mine.some((r) => r.brand_mentioned && !r.site_cited && r.status === "ok")) hypotheses.push({ text: "Có câu trả lời nhắc tên thương hiệu nhưng không dẫn URL; trang nguồn chính thức có thể chưa đủ dễ trích dẫn (dữ kiện rõ, crawl được).", evidence: "Mention không tính là citation" });
  return {
    run: runView(run, resp, await userNames(ctx, [run.created_by])),
    responses: mine.map((r) => ({
      id: r.id, prompt_item_id: r.prompt_item_id, stage: r.stage, stage_label: STAGE_LABEL[r.stage] ?? r.stage, exact_prompt: r.exact_prompt, repetition: r.repetition, status: r.status, error: r.error,
      excerpt: r.response_excerpt, brand_mentioned: r.brand_mentioned, site_cited: r.site_cited, collected_at: iso(r.collected_at),
      citations: (byResp.get(r.id) ?? []).map((c) => ({ kind: c.kind, url: c.url, domain: c.domain, name: c.name, position: c.position, is_own: c.is_own }))
    })),
    stages,
    cited_pages: [...ownPages.entries()].map(([url, n]) => ({ url, citations: n })).sort((x, y) => y.citations - x.citations),
    competitor_citations: [...competitors.entries()].map(([domain, n]) => ({ domain, citations: n })).sort((x, y) => y.citations - x.citations),
    comparison,
    hypotheses: hypotheses.map((h) => ({ ...h, hypothesis: true }))
  };
}

async function firstParty(ctx: Ctx, site: SiteInfo) {
  const rows = await ctx.q<{ provider: string; label: string; status: string; capability: string | null; cap_status: string | null; note: string | null }>(
    "SELECT n.provider, n.label, n.status, c.capability, c.status AS cap_status, c.note FROM connections n LEFT JOIN capability_checks c ON c.connection_id = n.id AND c.capability IN ('ai_features_report.read','ai_performance.read') WHERE n.site_id = $1 AND n.provider IN ('gsc','bing_wmt') ORDER BY n.provider, n.created_at",
    [site.id]
  );
  const gsc = rows.find((r) => r.provider === "gsc");
  const bing = rows.find((r) => r.provider === "bing_wmt");
  return [
    { platform: "Google Search Console · báo cáo tính năng AI", connection: gsc?.label ?? null, connection_status: gsc?.status ?? "not_connected", capability: "ai_features_report.read", status: gsc?.cap_status ?? "unknown", note: gsc?.note ?? "Chưa có contract test; giao diện có báo cáo không đồng nghĩa API đã có", data: null },
    { platform: "Bing Webmaster Tools · AI Performance", connection: bing?.label ?? null, connection_status: bing?.status ?? "not_connected", capability: "ai_performance.read", status: bing?.cap_status ?? "unknown", note: bing?.status === "not_connected" ? "Chưa kết nối Bing Webmaster Tools; API báo cáo citation AI chưa được kiểm chứng" : bing?.note ?? "API chưa được kiểm chứng", data: null }
  ];
}

async function referral(ctx: Ctx, site: SiteInfo) {
  const rows = await ctx.q<{ period_start: string; referrer: string; landing_page: string | null; sessions: number; engaged_sessions: number; key_events: number; source_system: string; definition: string; data_through: string | null }>("SELECT period_start::text, referrer, landing_page, sessions, engaged_sessions, key_events, source_system, definition, data_through::text FROM ai_referral_observations WHERE site_id = $1", [site.id]);
  if (!rows.length) return { available: false, reason: "Chưa có dữ liệu referral từ trợ lý AI (GA4 chưa tách session source)", by_referrer: [], landing_pages: [], totals: null };
  const cur = rows.filter((r) => r.period_start === PERIOD.start);
  const prev = rows.filter((r) => r.period_start === PERIOD.prevStart);
  const refs = [...new Set(rows.map((r) => r.referrer))];
  const sum = (xs: typeof rows, k: "sessions" | "engaged_sessions" | "key_events") => xs.reduce((a, r) => a + r[k], 0);
  const by = refs.map((ref) => {
    const c = cur.filter((r) => r.referrer === ref);
    const p = prev.filter((r) => r.referrer === ref);
    const cs = sum(c, "sessions");
    const ps = sum(p, "sessions");
    return { referrer: ref, sessions: cs, engaged_sessions: sum(c, "engaged_sessions"), key_events: sum(c, "key_events"), previous_sessions: p.length ? ps : null, change: p.length && ps > 0 ? (cs - ps) / ps : null, change_reason_null: p.length ? (ps > 0 ? null : "Kỳ trước bằng 0") : "Kỳ trước chưa có dữ liệu cho nguồn này" };
  }).sort((a, b) => b.sessions - a.sessions);
  return {
    available: true,
    period: { start: PERIOD.start, end: PERIOD.end, prev_start: PERIOD.prevStart, prev_end: PERIOD.prevEnd },
    source_system: rows[0].source_system, definition: rows[0].definition, data_through: cur[0]?.data_through ?? null,
    totals: { sessions: sum(cur, "sessions"), engaged_sessions: sum(cur, "engaged_sessions"), key_events: sum(cur, "key_events"), previous_sessions: sum(prev, "sessions") },
    by_referrer: by,
    landing_pages: cur.map((r) => ({ referrer: r.referrer, landing_page: r.landing_page, sessions: r.sessions, key_events: r.key_events })).sort((a, b) => b.sessions - a.sessions),
    note: "Referral chỉ đếm lượt có gửi referrer; không suy ra số lần được AI nhắc tới"
  };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/visibility-results", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai_visibility.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const off = moduleDisabled(site, "ai_visibility");
    if (off) return sendOk(reply, off, ctx.meta({ site_id: site.id }));
    const qy = req.query as { run_id?: string; surface?: string };
    const { runs, resp } = await loadRuns(ctx, site);
    const names = await userNames(ctx, runs.map((r) => r.created_by));
    const done = runs.filter((r) => ["completed", "partial", "failed"].includes(r.status));
    const selected = qy.run_id ? runs.find((r) => r.id === qy.run_id) : done.find((r) => !qy.surface || r.surface === qy.surface) ?? runs[0];
    if (qy.run_id && !selected) throw new DomainError("NOT_FOUND");
    const sets = await ctx.q<{ id: string; name: string; version: string; locale: string; geography: string | null; purpose: string; locked: boolean; created_by: string; created_at: Date }>("SELECT id, name, version, locale, geography, purpose, locked, created_by, created_at FROM prompt_sets WHERE project_id = $1 ORDER BY created_at", [p.id]);
    const items = sets.length ? await ctx.q<{ id: string; prompt_set_id: string; stage: string; exact_prompt: string }>("SELECT id, prompt_set_id, stage, exact_prompt FROM prompt_items WHERE prompt_set_id = ANY($1) ORDER BY id", [sets.map((s) => s.id)]) : [];
    const budget = (await ctx.q<{ id: string; cap_minor: string; settled_minor: string; reserved_minor: string; currency: string; period_month: string }>("SELECT id, cap_minor::text, settled_minor::text, reserved_minor::text, currency, period_month FROM budgets WHERE project_id = $1 AND category = 'ai_visibility' AND period_month = $2", [p.id, ctx.nowIso().slice(0, 7)]))[0];
    const runCap = (await ctx.q<{ status: string; label: string }>("SELECT c.status, n.label FROM capability_checks c JOIN connections n ON n.id = c.connection_id WHERE n.project_id = $1 AND n.provider = 'ai_visibility' AND c.capability = 'model_api.sample' LIMIT 1", [p.id]))[0];
    const canCost = ctx.has("cost.read");
    const av = budget ? available({ cap_minor: BigInt(budget.cap_minor), settled_minor: BigInt(budget.settled_minor), reserved_minor: BigInt(budget.reserved_minor) }) : null;
    const detail = selected ? await runDetail(ctx, site, runs, resp, selected) : null;
    const surfaces = [...new Set(runs.map((r) => r.surface))].map((s) => {
      const latest = runs.find((r) => r.surface === s && ["completed", "partial"].includes(r.status));
      return { surface: s, label: SURFACE_LABEL[s] ?? s, runs: runs.filter((r) => r.surface === s).length, latest_run_id: latest?.id ?? null, latest: latest ? runSummary(latest, resp) : null };
    });
    const warnings = ["Mỗi surface đo riêng; không cộng thành 'độ phủ AI toàn cầu'", "Tỷ lệ trong mẫu không đại diện toàn thị trường"];
    if (detail?.comparison && !detail.comparison.comparable) warnings.push("Kỳ trước khác bộ mẫu hoặc phương pháp: không so sánh được");
    return sendOk(reply, {
      module_enabled: true,
      site: siteRef(site),
      layers: {
        first_party: { label: "Báo cáo nền tảng", platforms: await firstParty(ctx, site), import: { enabled: false, disabled_reason: "Nhập file export báo cáo nền tảng chưa hỗ trợ: cần xác minh định dạng và provenance trước khi nhận dữ liệu" } },
        sampled: { label: "Bộ câu hỏi mẫu" },
        referral: { label: "Traffic giới thiệu", ...(await referral(ctx, site)) }
      },
      surfaces,
      runs: runs.map((r) => runView(r, resp, names)),
      selected: detail,
      prompt_sets: sets.map((s) => ({ ...s, created_at: iso(s.created_at), items: items.filter((i) => i.prompt_set_id === s.id).map((i) => ({ ...i, stage_label: STAGE_LABEL[i.stage] ?? i.stage })) })),
      run_form: {
        capability: runCap ? { status: runCap.status, connection: runCap.label } : { status: "unknown", connection: null },
        supported_surfaces: ["model_api", "serp_provider"],
        unsupported_surfaces: { consumer_ui: "Thu thập giao diện người dùng tự động chưa được phép/hỗ trợ", first_party_report: "Báo cáo nền tảng không chạy mẫu; chỉ nhập khi có API/định dạng đã kiểm chứng" },
        budget: budget ? { id: budget.id, currency: budget.currency, period_month: budget.period_month, cap_minor: canCost ? minor(budget.cap_minor) : null, available_minor: canCost && av !== null ? av.toString() : null, unit_cost_minor: canCost ? AI_UNIT_COST_MINOR.toString() : null, visible: canCost } : null
      }
    }, ctx.meta({ site_id: site.id, data_through: selected?.finished_at ? iso(selected.finished_at)!.slice(0, 10) : null, freshness: "fresh", completeness: detail && detail.run.counts.errors ? "partial" : "complete", definition_version: "ai_sample_v1", warnings }));
  });

  app.get("/api/v1/visibility-runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai_visibility.read");
    const p = ctx.requireProject();
    const run = (await ctx.q<RunRow & { project_id: string }>("SELECT * FROM visibility_runs WHERE id = $1", [(req.params as { id: string }).id]))[0];
    if (!run || run.project_id !== p.id) throw new DomainError("NOT_FOUND");
    const site = await ctx.site(run.site_id);
    const { runs, resp } = await loadRuns(ctx, site);
    return sendOk(reply, await runDetail(ctx, site, runs, resp, runs.find((r) => r.id === run.id)!), ctx.meta({ site_id: site.id, data_through: iso(run.finished_at)?.slice(0, 10) ?? null, definition_version: "ai_sample_v1" }));
  });

  /**
   * Chạy bộ mẫu mới: zod theo zVisibilityInput, giữ chỗ ngân sách 'ai_visibility' (vượt → BUDGET_EXCEEDED),
   * tạo run + responses tất định (provider demo, có lỗi xen kẽ), quyết toán chi phí thực tế, trả 202.
   */
  app.post("/api/v1/visibility-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /visibility-runs", async () => {
      const ctx = req.ctx;
      ctx.require("ai_visibility.run");
      const p = ctx.requireProject();
      const body = zVisibilityInput.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      assertModule(site, "ai_visibility");
      if (body.surface === "first_party_report") throw new DomainError("CAPABILITY_UNAVAILABLE", "Báo cáo nền tảng không chạy mẫu; API báo cáo chưa được kiểm chứng");
      if (body.surface === "consumer_ui") throw new DomainError("CAPABILITY_UNAVAILABLE", "Thu thập giao diện người dùng tự động chưa được phép/hỗ trợ; dùng model API hoặc SERP provider");
      const frozen = await ctx.isFrozen(site.id);
      if (frozen.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${frozen.reason}`);
      const set = (await ctx.q<{ id: string; project_id: string; version: string; locked: boolean; locale: string; geography: string | null; name: string }>("SELECT id, project_id, version, locked, locale, geography, name FROM prompt_sets WHERE id = $1", [body.prompt_set_id]))[0];
      if (!set || set.project_id !== p.id) throw new DomainError("NOT_FOUND", "Bộ câu hỏi không thuộc dự án");
      if (set.version !== body.prompt_set_version) throw new DomainError("VERSION_CONFLICT", `Bộ câu hỏi đang ở phiên bản ${set.version}, bạn chọn ${body.prompt_set_version}`, { context: { current_version: set.version } });
      if (!set.locked) throw new DomainError("HARD_BLOCKER", "Bộ câu hỏi chưa khoá: khoá bộ mẫu và phương pháp trước khi đo");
      if (body.locale !== set.locale) throw new DomainError("VALIDATION_FAILED", `Locale phải khớp bộ mẫu (${set.locale})`, { fieldErrors: { locale: "Không khớp bộ mẫu" } });
      if (body.surface === "model_api") {
        const cap = (await ctx.q<{ status: string }>("SELECT c.status FROM capability_checks c JOIN connections n ON n.id = c.connection_id WHERE n.project_id = $1 AND n.provider = 'ai_visibility' AND c.capability = 'model_api.sample' LIMIT 1", [p.id]))[0];
        if (!cap || cap.status !== "supported") throw new DomainError("CAPABILITY_UNAVAILABLE", "Kết nối AI visibility chưa xác minh capability model_api.sample");
      }
      const items = await ctx.q<{ id: string; stage: string; exact_prompt: string }>("SELECT id, stage, exact_prompt FROM prompt_items WHERE prompt_set_id = $1 ORDER BY id", [set.id]);
      if (!items.length) throw new DomainError("VALIDATION_FAILED", "Bộ câu hỏi chưa có câu hỏi");
      const budget = (await ctx.q<{ id: string; project_id: string; category: string; period_month: string; cap_minor: string; settled_minor: string; reserved_minor: string; currency: string }>("SELECT id, project_id, category, period_month, cap_minor::text, settled_minor::text, reserved_minor::text, currency FROM budgets WHERE id = $1", [body.budget_id]))[0];
      if (!budget || budget.project_id !== p.id) throw new DomainError("NOT_FOUND", "Ngân sách không thuộc dự án");
      if (budget.category !== "ai_visibility") throw new DomainError("VALIDATION_FAILED", "Ngân sách phải thuộc nhóm ai_visibility", { fieldErrors: { budget_id: "Sai nhóm ngân sách" } });
      if (budget.period_month !== ctx.nowIso().slice(0, 7)) throw new DomainError("VALIDATION_FAILED", "Ngân sách không thuộc tháng hiện tại", { fieldErrors: { budget_id: "Sai kỳ" } });
      const requested = items.length * body.repetitions;
      const est = AI_UNIT_COST_MINOR * BigInt(requested);
      const check = canReserve({ cap_minor: BigInt(budget.cap_minor), settled_minor: BigInt(budget.settled_minor), reserved_minor: BigInt(budget.reserved_minor) }, est);
      if (!check.ok) {
        await ctx.tx((q) => ctx.audit(q, { action: "ai_visibility.run_blocked_budget", object_type: "budget", object_id: budget.id, summary: `Chặn chạy mẫu ${requested} yêu cầu: vượt hạn mức ai_visibility (không tự nâng hạn mức)` }));
        throw new DomainError("BUDGET_EXCEEDED", `Cần giữ chỗ ${est} ${budget.currency} cho ${requested} yêu cầu nhưng chỉ còn ${check.available} ${budget.currency} trong hạn mức tháng ${budget.period_month}`, { context: ctx.has("cost.read") ? { needed_minor: est.toString(), available_minor: check.available.toString(), currency: budget.currency } : { requested } });
      }
      const runId = newId("vr");
      const resId = newId("res");
      const now = ctx.nowIso();
      const n = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM visibility_runs WHERE site_id = $1", [site.id]))[0].n;
      const ownUrls = (await ctx.q<{ url: string }>("SELECT DISTINCT c.url FROM citation_observations c JOIN ai_responses a ON a.id = c.response_id JOIN visibility_runs r ON r.id = a.run_id WHERE r.site_id = $1 AND c.is_own AND c.url IS NOT NULL ORDER BY c.url", [site.id])).map((r) => r.url);
      const own = ownUrls.length ? ownUrls : [`https://${site.domain}/`];
      const provider = body.surface === "model_api" ? "demo_model_api" : "serp_provider (mock)";
      const model = body.surface === "model_api" ? "demo-model-2026-10" : null;
      const methodVersion = body.surface === "model_api" ? "sampling_v2" : "aio_capture_v1";
      const result = await ctx.tx(async (q) => {
        await q.query("INSERT INTO budget_reservations (id, tenant_id, budget_id, job_id, purpose, estimated_minor, reserved_minor, state, created_at) VALUES ($1,$2,$3,NULL,$4,$5,$5,'reserved',$6)", [resId, ctx.tenant.id, budget.id, `Chạy mẫu AI ${set.name} ${set.version}: ${requested} yêu cầu`.slice(0, 200), est.toString(), now]);
        await q.query("UPDATE budgets SET reserved_minor = reserved_minor + $2 WHERE id = $1", [budget.id, est.toString()]);
        await q.query("INSERT INTO visibility_runs (id, tenant_id, project_id, site_id, prompt_set_id, prompt_set_version, surface, provider, model, collection_method, method_version, locale, geography, repetitions, requested, status, budget_reservation_id, started_at, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'running',$16,$17,$18,$17)", [runId, ctx.tenant.id, p.id, site.id, set.id, set.version, body.surface, provider, model, body.collection_method, methodVersion, body.locale, body.geography ?? set.geography, body.repetitions, requested, resId, now, ctx.user.id]);
        let ok = 0;
        let errors = 0;
        let k = 0;
        for (let rep = 1; rep <= body.repetitions; rep++) {
          for (let i = 0; i < items.length; i++) {
            k++;
            const respId = `${runId}_${String(k).padStart(3, "0")}`;
            const isErr = (i + rep + n) % 5 === 3;
            const cited = !isErr && (i * 3 + rep + n) % 4 === 0;
            const mention = !isErr && (cited || (i + rep) % 6 === 1);
            if (isErr) errors++;
            else ok++;
            await q.query("INSERT INTO ai_responses (id, tenant_id, run_id, prompt_item_id, repetition, status, error, response_excerpt, brand_mentioned, site_cited, collected_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [respId, ctx.tenant.id, runId, items[i].id, rep, isErr ? "error" : "ok", isErr ? ((k % 2) ? "Timeout của provider (demo)" : "Provider trả 429 (demo)") : null, isErr ? null : `Trích đoạn demo tất định cho câu hỏi "${items[i].exact_prompt.slice(0, 60)}"${cited ? ", có dẫn nguồn site" : mention ? ", có nhắc tên thương hiệu nhưng không dẫn URL" : ""}.`, mention, cited, now]);
            if (cited) await q.query("INSERT INTO citation_observations (id, tenant_id, response_id, kind, url, domain, name, position, is_own) VALUES ($1,$2,$3,'citation',$4,$5,NULL,$6,true)", [`${respId}_c`, ctx.tenant.id, respId, own[k % own.length], site.domain, 1 + (k % 3)]);
            else if (!isErr && k % 3 === 0) await q.query("INSERT INTO citation_observations (id, tenant_id, response_id, kind, url, domain, name, position, is_own) VALUES ($1,$2,$3,'citation',$4,$5,NULL,1,false)", [`${respId}_x`, ctx.tenant.id, respId, "https://example-competitor.vn/ai-agent", "example-competitor.vn"]);
            if (mention && !cited) await q.query("INSERT INTO citation_observations (id, tenant_id, response_id, kind, url, domain, name, position, is_own) VALUES ($1,$2,$3,'mention',NULL,NULL,$4,NULL,true)", [`${respId}_m`, ctx.tenant.id, respId, site.domain]);
          }
        }
        // Quyết toán: provider demo chỉ tính phí yêu cầu thành công; hoàn phần giữ chỗ dư
        const actual = AI_UNIT_COST_MINOR * BigInt(ok);
        const finished = ctx.nowIso();
        const status = errors === requested ? "failed" : errors ? "partial" : "completed";
        await q.query("UPDATE budget_reservations SET actual_minor = $2, state = 'settled', settled_at = $3, release_reason = $4 WHERE id = $1", [resId, actual.toString(), finished, actual < est ? `Hoàn ${est - actual} cho ${errors} yêu cầu lỗi` : null]);
        await q.query("UPDATE budgets SET reserved_minor = reserved_minor - $2, settled_minor = settled_minor + $3 WHERE id = $1", [budget.id, est.toString(), actual.toString()]);
        await q.query("INSERT INTO usage_events (id, tenant_id, project_id, budget_id, category, units, unit, cost_minor, currency, source, job_id, occurred_at) VALUES ($1,$2,$3,$4,'ai_visibility',$5,'request',$6,$7,$8,NULL,$9)", [newId("use"), ctx.tenant.id, p.id, budget.id, ok, actual.toString(), budget.currency, `${provider}${model ? `:${model}` : ""}`, finished]);
        await q.query("UPDATE visibility_runs SET status = $2, finished_at = $3 WHERE id = $1", [runId, status, finished]);
        await ctx.audit(q, { action: "ai_visibility.run", object_type: "visibility_run", object_id: runId, summary: `Chạy mẫu ${set.name} ${set.version} · ${SURFACE_LABEL[body.surface]} · ${requested} yêu cầu: ${ok} hợp lệ, ${errors} lỗi` });
        await ctx.outbox(q, { aggregate_type: "visibility_run", aggregate_id: runId, type: "VisibilityRunCompleted", payload: { run_id: runId, site_id: site.id, status } });
        return { ok, errors, status };
      });
      return {
        status: 202,
        body: {
          data: { run_id: runId, job_id: null, status: result.status, status_url: `/api/v1/visibility-runs/${runId}`, requested, eligible: result.ok, errors: result.errors, budget_reservation_id: resId, mode: "demo_deterministic", note: "Provider demo chạy tất định ngay khi nhận; provider thật sẽ chạy nền qua hàng đợi" },
          meta: ctx.meta({ site_id: site.id })
        }
      };
    }, { required: true })
  );
}
