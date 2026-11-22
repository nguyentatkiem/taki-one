/**
 * S11 Đối thủ và SERP. Đối thủ do doanh nghiệp xác nhận (người thêm = người xác nhận). Snapshot có engine, locale,
 * geo, device, provider, license, captured_at; kết quả của site được đánh dấu. So sánh hai snapshot chỉ khi cùng
 * scope (serpComparable); khác thiết bị/vị trí/engine/locale phải cảnh báo và chỉ hiện chênh lệch khi người dùng
 * xác nhận (T042). Chạy SERP mới: 202 + job, giữ chỗ ngân sách 'serp'; lỗi provider/quota ghi status lỗi, không giả
 * kết quả, hoàn toàn bộ phần giữ chỗ. Tiêu đề/snippet SERP là dữ liệu không đáng tin: chỉ gắn cờ, không thực thi.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { detectPromptInjection, keywordIdentity, newId, serpComparable } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { UNIT_COST, assertBudget, budgetView, insertFinishedJob, loadBudget, mockSerp, reserve, settleReservation, userNames } from "./g2-shared";
import { LOCALE_RE } from "./g2-keywords";

interface SnapRow { id: string; site_id: string; keyword_id: string | null; query: string; engine: string; locale: string; geo: string; device: string; provider: string; license: string; features: string[]; status: string; error: string | null; captured_at: Date; research_run_id: string | null }
interface ResRow { id: string; snapshot_id: string; rank: number; rank_type: string; url: string; domain: string; title: string | null; snippet: string | null; is_own: boolean; content_type: string | null }

const SNAP_COLS = "id, site_id, keyword_id, query, engine, locale, geo, device, provider, license, features, status, error, captured_at, research_run_id";

async function trackedDomains(ctx: Ctx, projectId: string) {
  return (await ctx.q<{ domain: string }>("SELECT domain FROM competitors WHERE project_id = $1 AND tracked", [projectId])).map((r) => r.domain);
}

function resultView(r: ResRow, tracked: string[]) {
  const flags = detectPromptInjection(`${r.title ?? ""} ${r.snippet ?? ""}`);
  return { id: r.id, rank: r.rank, rank_type: r.rank_type, url: r.url, domain: r.domain, title: r.title, snippet: r.snippet, is_own: r.is_own, content_type: r.content_type, is_competitor: tracked.includes(r.domain), untrusted_flags: flags };
}

function snapView(s: SnapRow, results: ResRow[], tracked: string[]) {
  const rs = results.filter((r) => r.snapshot_id === s.id).sort((a, b) => a.rank - b.rank);
  const own = rs.filter((r) => r.is_own);
  return {
    id: s.id, site_id: s.site_id, keyword_id: s.keyword_id, query: s.query, engine: s.engine, locale: s.locale, geo: s.geo, device: s.device, provider: s.provider, license: s.license,
    features: s.features ?? [], status: s.status, error: s.error, captured_at: iso(s.captured_at), research_run_id: s.research_run_id,
    scope_label: `${s.engine} · ${s.locale} · ${s.geo} · ${s.device === "mobile" ? "Di động" : "Máy tính"}`,
    result_count: rs.length,
    own_best_rank: own.length ? Math.min(...own.map((r) => r.rank)) : null,
    own_urls: [...new Set(own.map((r) => r.url))],
    results: rs.map((r) => resultView(r, tracked))
  };
}

export async function registerSerp(app: FastifyInstance) {
  // ---------- Đối thủ ----------
  app.get("/api/v1/competitors", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("serp.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const rows = await ctx.q<{ id: string; domain: string; name: string; confirmed_by: string | null; note: string | null; tracked: boolean; created_at: Date | null; version: number }>("SELECT id, domain, name, confirmed_by, note, tracked, created_at, version FROM competitors WHERE project_id = $1 ORDER BY tracked DESC, name", [p.id]);
    const appear = await ctx.q<{ domain: string; n: number; best: number; queries: number }>(
      "SELECT r.domain, count(*)::int AS n, min(r.rank)::int AS best, count(DISTINCT s.query)::int AS queries FROM serp_results r JOIN serp_snapshots s ON s.id = r.snapshot_id WHERE s.site_id = $1 AND s.status = 'ok' GROUP BY r.domain",
      [site.id]
    );
    const names = await userNames(ctx, rows.map((r) => r.confirmed_by));
    return sendOk(reply, rows.map((r) => {
      const a = appear.find((x) => x.domain === r.domain);
      return { ...r, version: Number(r.version), created_at: iso(r.created_at), confirmed_by_name: r.confirmed_by ? names[r.confirmed_by] ?? r.confirmed_by : null, appearances: a?.n ?? 0, best_rank: a?.best ?? null, queries: a?.queries ?? 0 };
    }), ctx.meta({ site_id: site.id }));
  });

  const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
  app.post("/api/v1/competitors", async (req, reply) =>
    withIdempotency(req, reply, "POST /competitors", async () => {
      const ctx = req.ctx;
      ctx.require("serp.run");
      const p = ctx.requireProject();
      const body = z.strictObject({ domain: z.string().trim().toLowerCase().max(253), name: z.string().trim().min(2).max(120), note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const domain = body.domain.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      if (!DOMAIN_RE.test(domain)) throw new DomainError("VALIDATION_FAILED", "Tên miền không hợp lệ", { fieldErrors: { domain: "Dạng example.vn" } });
      const ownSites = await ctx.sites();
      if (ownSites.some((s) => s.domain === domain || s.allowed_hosts.includes(domain))) throw new DomainError("VALIDATION_FAILED", "Đây là website của dự án, không phải đối thủ", { fieldErrors: { domain: "Website của dự án" } });
      const dup = await ctx.q("SELECT id FROM competitors WHERE project_id = $1 AND domain = $2", [p.id, domain]);
      if (dup.length) throw new DomainError("CONFLICT", "Đối thủ này đã có trong danh sách");
      const id = newId("cmp");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO competitors (id, tenant_id, project_id, domain, name, confirmed_by, note, tracked, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,1)", [id, ctx.tenant.id, p.id, domain, body.name, ctx.user.id, body.note ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: "competitor.track", object_type: "competitor", object_id: id, summary: `Theo dõi đối thủ ${domain} (doanh nghiệp xác nhận: ${ctx.user.name})` });
      });
      return { status: 201, body: { data: { id, domain, name: body.name, tracked: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/competitors/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /competitors/:id", async () => {
      const ctx = req.ctx;
      ctx.require("serp.run");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), tracked: z.boolean().optional(), name: z.string().trim().min(2).max(120).optional(), note: z.string().trim().max(300).nullable().optional() }).parse(req.body ?? {});
      const c = (await ctx.q<{ id: string; domain: string; version: number; tracked: boolean }>("SELECT id, domain, version, tracked FROM competitors WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      assertVersion(c.version, body.expected_version, "Đối thủ");
      await ctx.tx(async (q) => {
        await q.query("UPDATE competitors SET tracked = COALESCE($2, tracked), name = COALESCE($3, name), note = CASE WHEN $4::boolean THEN $5 ELSE note END, version = version + 1 WHERE id = $1", [id, body.tracked ?? null, body.name ?? null, body.note !== undefined, body.note ?? null]);
        await ctx.audit(q, { action: "competitor.update", object_type: "competitor", object_id: id, summary: `${c.domain}: ${body.tracked === false ? "ngừng theo dõi" : body.tracked === true ? "theo dõi lại" : "cập nhật ghi chú"}` });
      });
      return { status: 200, body: { data: { id, version: Number(c.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Snapshot ----------
  app.get("/api/v1/serp-snapshots", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("serp.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = z.object({ query: z.string().max(200).optional(), device: z.enum(["mobile", "desktop", ""]).optional(), geo: z.string().max(80).optional(), keyword_id: z.string().max(80).optional(), status: z.string().max(20).optional(), cursor: z.string().max(500).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const all = await ctx.q<SnapRow>(`SELECT ${SNAP_COLS} FROM serp_snapshots WHERE project_id = $1 AND site_id = $2 ORDER BY captured_at DESC, id`, [p.id, site.id]);
    const nq = qs.query ? keywordIdentity(qs.query, "x").normalized_text : "";
    const rows = all.filter((s) => (!nq || keywordIdentity(s.query, "x").normalized_text === nq) && (!qs.device || s.device === qs.device) && (!qs.geo || s.geo === qs.geo) && (!qs.keyword_id || s.keyword_id === qs.keyword_id) && (!qs.status || s.status === qs.status));
    const { items, page } = pageOf(rows, qs.cursor, qs.limit ?? 50, `${p.id}:serp:${site.id}:${JSON.stringify([nq, qs.device ?? "", qs.geo ?? "", qs.keyword_id ?? "", qs.status ?? ""])}`, 100);
    const results = items.length ? await ctx.q<ResRow>("SELECT id, snapshot_id, rank, rank_type, url, domain, title, snippet, is_own, content_type FROM serp_results WHERE snapshot_id = ANY($1) ORDER BY rank", [items.map((s) => s.id)]) : [];
    const tracked = await trackedDomains(ctx, p.id);
    const qmap = new Map<string, { query: string; count: number; keyword_id: string | null; latest: string | null }>();
    for (const s of all) {
      const k = keywordIdentity(s.query, "x").normalized_text;
      const e = qmap.get(k) ?? { query: s.query, count: 0, keyword_id: s.keyword_id, latest: iso(s.captured_at) };
      e.count++;
      qmap.set(k, e);
    }
    const runs = await ctx.q<{ id: string; state: string; params: unknown; error: string | null; created_at: Date; result: unknown }>("SELECT id, state, params, error, created_at, result FROM research_runs WHERE project_id = $1 AND site_id = $2 AND kind = 'serp_capture' ORDER BY created_at DESC LIMIT 5", [p.id, site.id]);
    const canCost = ctx.has("cost.read");
    const latest = all[0]?.captured_at ? iso(all[0].captured_at) : null;
    return sendOk(reply, {
      items: items.map((s) => snapView(s, results, tracked)),
      facets: { queries: [...qmap.values()], devices: [...new Set(all.map((s) => s.device))], geos: [...new Set(all.map((s) => s.geo))], engines: [...new Set(all.map((s) => s.engine))] },
      tracked_competitors: tracked,
      capture: { unit_cost_minor: canCost ? UNIT_COST.serp.toString() : null, budget: budgetView(ctx, await loadBudget(ctx, p.id, "serp"), "serp"), runs: runs.map((r) => ({ ...r, created_at: iso(r.created_at) })) },
      notice: "Snapshot không đại diện mọi người dùng; chỉ dùng phân tích, không sao chép bài đối thủ."
    }, ctx.meta({ site_id: site.id, data_through: latest ? latest.slice(0, 10) : null, freshness: "unknown", completeness: all.some((s) => s.status !== "ok") ? "partial" : "complete", definition_version: "serp_v1", warnings: all.some((s) => s.status !== "ok") ? ["Có snapshot lỗi provider: không có kết quả, không được coi là 'không xuất hiện'"] : [] }), { page });
  });

  app.get("/api/v1/serp-snapshots/compare", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("serp.read");
    const p = ctx.requireProject();
    const qs = z.object({ a: z.string().min(1), b: z.string().min(1), acknowledge_scope: z.enum(["true", "false"]).optional() }).parse(req.query ?? {});
    const snaps = await ctx.q<SnapRow>(`SELECT ${SNAP_COLS} FROM serp_snapshots WHERE id = ANY($1) AND project_id = $2`, [[qs.a, qs.b], p.id]);
    const A = snaps.find((s) => s.id === qs.a);
    const B = snaps.find((s) => s.id === qs.b);
    if (!A || !B) throw new DomainError("NOT_FOUND");
    await ctx.site(A.site_id);
    const results = await ctx.q<ResRow>("SELECT id, snapshot_id, rank, rank_type, url, domain, title, snippet, is_own, content_type FROM serp_results WHERE snapshot_id = ANY($1) ORDER BY rank", [[A.id, B.id]]);
    const tracked = await trackedDomains(ctx, p.id);
    const cmp = serpComparable(A, B);
    const sameQuery = keywordIdentity(A.query, "x").normalized_text === keywordIdentity(B.query, "x").normalized_text;
    const warnings: string[] = [];
    if (!cmp.comparable) warnings.push(`Khác phạm vi (${cmp.differences.join("; ")}): không so như cùng scope`);
    if (!sameQuery) warnings.push(`Khác truy vấn ('${A.query}' và '${B.query}')`);
    const errored = [A, B].filter((s) => s.status !== "ok");
    if (errored.length) warnings.push(`Snapshot ${errored.map((s) => s.id).join(", ")} lỗi provider: không có kết quả để so`);
    const comparable = cmp.comparable && sameQuery && !errored.length;
    const acknowledged = qs.acknowledge_scope === "true";
    const allowDiff = !errored.length && (comparable || acknowledged);
    let diff: { url: string; domain: string; is_own: boolean; rank_a: number | null; rank_b: number | null; change: number | null; cross_scope: boolean }[] | null = null;
    if (allowDiff) {
      const organic = (id: string) => results.filter((r) => r.snapshot_id === id && r.rank_type === "organic");
      const ra = organic(A.id), rb = organic(B.id);
      const urls = [...new Set([...ra, ...rb].map((r) => r.url))];
      diff = urls.map((u) => {
        const x = ra.find((r) => r.url === u), y = rb.find((r) => r.url === u);
        return { url: u, domain: (x ?? y)!.domain, is_own: (x ?? y)!.is_own, rank_a: x?.rank ?? null, rank_b: y?.rank ?? null, change: x && y ? x.rank - y.rank : null, cross_scope: !comparable };
      }).sort((m, n) => (m.rank_b ?? 99) - (n.rank_b ?? 99));
    }
    const fa = new Set(A.features ?? []), fb = new Set(B.features ?? []);
    return sendOk(reply, {
      comparable,
      differences: cmp.differences,
      same_query: sameQuery,
      acknowledged,
      scope_warning: warnings[0] ?? null,
      a: snapView(A, results, tracked),
      b: snapView(B, results, tracked),
      diff,
      features: { only_a: [...fa].filter((f) => !fb.has(f)), only_b: [...fb].filter((f) => !fa.has(f)), both: [...fa].filter((f) => fb.has(f)) },
      note: comparable ? "Cùng engine, locale, vị trí, thiết bị: so được thứ hạng." : acknowledged && diff ? "Chênh lệch dưới đây khác phạm vi: chỉ tham khảo, không phải thay đổi thứ hạng." : "Khác phạm vi: không hiện chênh lệch thứ hạng khi chưa xác nhận đọc như dữ liệu khác scope."
    }, ctx.meta({ site_id: A.site_id, warnings }));
  });

  // ---------- Chạy SERP mới (provider mock) ----------
  const zJob = z.strictObject({
    site_id: z.string().min(1),
    keyword_id: z.string().min(1).optional(),
    query: z.string().trim().min(2).max(200).optional(),
    locale: z.string().regex(LOCALE_RE).optional(),
    geo: z.string().trim().min(2).max(80),
    device: z.enum(["mobile", "desktop"]),
    engine: z.enum(["google"]).optional(),
    simulate: z.enum(["provider_error", "quota_exceeded"]).optional()
  });

  app.post("/api/v1/serp-jobs", async (req, reply) =>
    withIdempotency(req, reply, "POST /serp-jobs", async () => {
      const ctx = req.ctx;
      ctx.require("serp.run");
      const p = ctx.requireProject();
      const body = zJob.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      if (body.simulate && ctx.config.appMode !== "demo") throw new DomainError("VALIDATION_FAILED", "Giả lập lỗi provider chỉ dùng ở chế độ minh hoạ");
      let query = body.query ?? null;
      let locale = body.locale ?? null;
      let mapped: string | null = null;
      if (body.keyword_id) {
        const k = (await ctx.q<{ id: string; text: string; locale: string; site_id: string; mapped_url: string | null }>("SELECT id, text, locale, site_id, mapped_url FROM keywords WHERE id = $1 AND project_id = $2", [body.keyword_id, p.id]))[0];
        if (!k || k.site_id !== site.id) throw new DomainError("NOT_FOUND", "Không tìm thấy từ khoá trong website đang chọn");
        query ??= k.text;
        locale ??= k.locale;
        mapped = k.mapped_url;
      }
      if (!query) throw new DomainError("VALIDATION_FAILED", "Cần truy vấn hoặc từ khoá", { fieldErrors: { query: "Bắt buộc" } });
      locale ??= site.default_locale;
      if (!mapped) {
        const k = (await ctx.q<{ mapped_url: string | null }>("SELECT mapped_url FROM keywords WHERE site_id = $1 AND locale = $2 AND normalized_text = $3", [site.id, locale, keywordIdentity(query, locale).normalized_text]))[0];
        mapped = k?.mapped_url ?? null;
      }
      const ownUrl = mapped ? (await ctx.q<{ normalized_url: string; title: string | null; page_type: string }>("SELECT normalized_url, title, page_type FROM site_urls WHERE site_id = $1 AND normalized_url = $2", [site.id, mapped]))[0] ?? { normalized_url: mapped, title: null, page_type: "page" } : null;
      const engine = body.engine ?? "google";
      const estimate = UNIT_COST.serp;
      const purpose = `SERP '${query}' (${engine}, ${locale}, ${body.geo}, ${body.device})`;
      const budget = await assertBudget(ctx, p.id, "serp", estimate, purpose, p.id);
      const tracked = await trackedDomains(ctx, p.id);
      const runId = newId("rr");
      const jobId = newId("job");
      const snapshotId = newId("ss");
      const provider = "serp_provider (mock)";
      const out = await ctx.tx(async (q) => {
        const reservationId = await reserve(ctx, q, budget.id, estimate, purpose, jobId);
        const now = ctx.nowIso();
        let status: "ok" | "error" | "quota_exceeded" = "ok";
        let error: string | null = null;
        let features: string[] = [];
        let results: ReturnType<typeof mockSerp>["results"] = [];
        if (body.simulate === "provider_error") { status = "error"; error = "Provider trả 503 (giả lập); không có kết quả, không giả kết quả"; }
        else if (body.simulate === "quota_exceeded") { status = "quota_exceeded"; error = "Provider báo hết quota (giả lập); thử lại sau khi quota hồi"; }
        else {
          const r = mockSerp(query!, body.device, body.geo, site.domain, ownUrl ? { url: ownUrl.normalized_url, title: ownUrl.title, page_type: ownUrl.page_type } : null, tracked);
          features = r.features;
          results = r.results;
        }
        await q.query(
          "INSERT INTO serp_snapshots (id, tenant_id, project_id, site_id, keyword_id, query, engine, locale, geo, device, provider, license, features, status, error, captured_at, research_run_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)",
          [snapshotId, ctx.tenant.id, p.id, site.id, body.keyword_id ?? null, query, engine, locale, body.geo, body.device, provider, "Snapshot mẫu từ provider mock, chỉ dùng phân tích nội bộ", features, status, error, now, runId]
        );
        for (const r of results) {
          await q.query("INSERT INTO serp_results (id, tenant_id, snapshot_id, rank, rank_type, url, domain, title, is_own, content_type, snippet) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("sr"), ctx.tenant.id, snapshotId, r.rank, r.rank_type, r.url, r.domain, r.title, r.is_own, r.content_type, r.snippet]);
        }
        const actual = status === "ok" ? estimate : 0n;
        await settleReservation(ctx, q, { budget_id: budget.id, reservation_id: reservationId, project_id: p.id, estimate, actual, category: "serp", units: status === "ok" ? 1 : 0, unit: "snapshot", source: provider, job_id: jobId, note: status === "ok" ? undefined : "Lỗi provider: hoàn toàn bộ phần giữ chỗ" });
        const state = status === "ok" ? "done" : status;
        const result = { snapshot_id: snapshotId, status, results: results.length, features };
        await q.query(
          "INSERT INTO research_runs (id, tenant_id, project_id, site_id, kind, provider, params, state, estimated_minor, actual_minor, budget_reservation_id, job_id, result, error, created_by, created_at, finished_at) VALUES ($1,$2,$3,$4,'serp_capture',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)",
          [runId, ctx.tenant.id, p.id, site.id, provider, JSON.stringify({ query, keyword_id: body.keyword_id ?? null, engine, locale, geo: body.geo, device: body.device }), state, estimate.toString(), actual.toString(), reservationId, jobId, JSON.stringify(result), error, ctx.user.id, now]
        );
        await insertFinishedJob(ctx, q, { id: jobId, project_id: p.id, kind: "research.serp", payload: { research_run_id: runId }, state: status === "ok" ? "done" : "failed", result: { research_run_id: runId, ...result }, error });
        await ctx.audit(q, { action: "serp.capture", object_type: "serp_snapshot", object_id: snapshotId, summary: status === "ok" ? `${purpose}: ${results.length} kết quả` : `${purpose}: ${error}` });
        return { status, error, result };
      });
      return { status: 202, body: { data: { run_id: runId, job_id: jobId, status_url: `/api/v1/jobs/${jobId}`, snapshot_id: snapshotId, state: out.status === "ok" ? "done" : out.status, status: out.status, error: out.error, result: out.result, note: "Provider mock xử lý ngắn ngay khi nhận; job đã ở trạng thái cuối" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
