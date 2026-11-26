/**
 * S25 Hiệu suất và Core Web Vitals: field (CrUX p75, cửa sổ 28 ngày, URL/origin/template, mobile/desktop) và lab
 * (Lighthouse, có môi trường) tách riêng, không thay thế nhau. Thiếu mẫu field → null + lý do (không phải 0).
 * Điểm Lighthouse là chẩn đoán phòng thử nghiệm, không suy ra thứ hạng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { siteFromQuery } from "../../lib/scope";
import { CWV_THRESHOLDS, pathOf, rateCwv } from "./g4-common";

interface PerfRow { id: string; url: string; scope: string; template: string | null; device: string; kind: string; source: string; lcp_ms: number | null; inp_ms: number | null; cls: string | null; ttfb_ms: number | null; perf_score: number | null; field_window: string | null; sample_available: boolean; threshold_version: string; environment: string | null; measured_at: Date }

const LAB_ENV: Record<string, string> = {
  mobile: "Lighthouse 12 · mobile giả lập (Moto G Power) · 4G chậm · CPU x4",
  desktop: "Lighthouse 12 · desktop · cáp quang giả lập"
};
const NO_SAMPLE = "Không đủ mẫu CrUX trong cửa sổ 28 ngày (N/A, không phải 0 và không kết luận chậm)";

function metric(row: PerfRow | null, key: "lcp_ms" | "inp_ms" | "cls") {
  if (!row) return { p75: null, rating: null, reason_null: "Chưa có dữ liệu" };
  const raw = key === "cls" ? (row.cls === null ? null : Number(row.cls)) : row[key];
  if (!row.sample_available || raw === null) return { p75: null, rating: null, reason_null: row.kind === "field" ? NO_SAMPLE : "Lần chạy lab không đo chỉ số này" };
  return { p75: raw, rating: rateCwv(key, raw), reason_null: null };
}

function fieldView(row: PerfRow, fallback: PerfRow | null) {
  const m = { lcp: metric(row, "lcp_ms"), inp: metric(row, "inp_ms"), cls: metric(row, "cls") };
  const all = [m.lcp.rating, m.inp.rating, m.cls.rating];
  return {
    id: row.id,
    url: row.url,
    path: pathOf(row.url),
    scope: row.scope,
    scope_label: row.scope === "origin" ? "Origin (toàn website)" : row.scope === "template" ? `Template ${row.template ?? ""}` : "URL-level",
    template: row.template,
    device: row.device,
    source: row.source,
    field_window: row.field_window,
    sample_available: row.sample_available,
    threshold_version: row.threshold_version,
    measured_at: iso(row.measured_at),
    metrics: m,
    assessment: all.some((x) => x === null) ? null : all.every((x) => x === "good") ? "pass" : "fail",
    assessment_note: all.some((x) => x === null) ? "Không đủ dữ liệu để đánh giá Core Web Vitals" : null,
    fallback: !row.sample_available && fallback ? { scope: "origin", label: "Số của origin (toàn website), không phải số của URL này", lcp: metric(fallback, "lcp_ms"), inp: metric(fallback, "inp_ms"), cls: metric(fallback, "cls"), measured_at: iso(fallback.measured_at) } : null
  };
}

function labView(row: PerfRow, prev: PerfRow | null) {
  return {
    id: row.id,
    url: row.url,
    path: pathOf(row.url),
    template: row.template,
    device: row.device,
    source: row.source,
    environment: row.environment,
    perf_score: row.perf_score,
    lcp_ms: row.lcp_ms,
    cls: row.cls === null ? null : Number(row.cls),
    ttfb_ms: row.ttfb_ms,
    measured_at: iso(row.measured_at),
    ratings: { lcp: rateCwv("lcp_ms", row.lcp_ms), cls: rateCwv("cls", row.cls === null ? null : Number(row.cls)) },
    previous: prev ? { id: prev.id, perf_score: prev.perf_score, lcp_ms: prev.lcp_ms, environment: prev.environment, measured_at: iso(prev.measured_at), comparable: prev.environment === row.environment, warning: prev.environment === row.environment ? null : "Môi trường lab khác nhau: không so sánh trực tiếp điểm và thời gian" } : null,
    note: "Điểm Lighthouse là chẩn đoán phòng thử nghiệm, không phải thứ hạng và không thay thế dữ liệu thực địa"
  };
}

/** Lab tất định cho demo: cùng URL + thiết bị + template → cùng kết quả. */
function demoLab(urlStr: string, device: string, template: string | null) {
  const h = sha256(`${urlStr}|${device}`);
  const jitter = (i: number, span: number) => (parseInt(h.slice(i, i + 4), 16) % span) - span / 2;
  const base = template === "course_landing_v2" ? 4_900 : template === "blog_post_v3" ? 2_300 : 1_700;
  const lcp = Math.max(800, Math.round((device === "desktop" ? base * 0.55 : base) + jitter(0, 400)));
  const cls = Math.max(0, Math.round(((template === "course_landing_v2" ? 0.13 : 0.04) + jitter(4, 20) / 1000) * 1000) / 1000);
  const ttfb = Math.max(80, Math.round((device === "desktop" ? 200 : 450) + jitter(8, 160)));
  const score = Math.max(5, Math.min(99, Math.round(100 - (lcp - 1200) / 55 - cls * 120)));
  return { lcp, cls, ttfb, score };
}

export async function registerPerformance(app: FastifyInstance) {
  app.get("/api/v1/performance", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const device = (req.query as { device?: string }).device === "desktop" ? "desktop" : "mobile";
    const rows = await ctx.q<PerfRow>("SELECT id, url, scope, template, device, kind, source, lcp_ms, inp_ms, cls::text AS cls, ttfb_ms, perf_score, field_window, sample_available, threshold_version, environment, measured_at FROM performance_runs WHERE site_id = $1 ORDER BY measured_at DESC, id", [site.id]);
    const field = rows.filter((r) => r.kind === "field" && r.device === device);
    const origin = field.filter((r) => r.scope === "origin");
    const originLatest = origin[0] ?? null;
    const latestBy = (list: PerfRow[], key: (r: PerfRow) => string) => {
      const m = new Map<string, PerfRow>();
      for (const r of list) if (!m.has(key(r))) m.set(key(r), r);
      return [...m.values()];
    };
    const urlRows = latestBy(field.filter((r) => r.scope === "url"), (r) => r.url);
    const templateRows = latestBy(field.filter((r) => r.scope === "template"), (r) => r.template ?? r.url);
    const labAll = rows.filter((r) => r.kind === "lab" && r.device === device);
    const labLatest = latestBy(labAll, (r) => r.url).map((r) => labView(r, labAll.find((x) => x.url === r.url && x.id !== r.id && new Date(x.measured_at) < new Date(r.measured_at)) ?? null));
    const inventory = await ctx.q<{ id: string; normalized_url: string; template: string | null; title: string | null }>("SELECT id, normalized_url, template, title FROM site_urls WHERE site_id = $1", [site.id]);
    const byUrl = new Map(inventory.map((u) => [u.normalized_url, u]));
    const issues = await ctx.q<{ id: string; title: string; severity: string; status: string; url: string | null; evidence: unknown; assignee_user_id: string | null; version: number; remediation: string; verify_method: string }>("SELECT id, title, severity, status, url, evidence, assignee_user_id, version, remediation, verify_method FROM technical_issues WHERE site_id = $1 AND category = 'performance' ORDER BY observed_at DESC", [site.id]);
    const templates = [...new Set([...templateRows.map((r) => r.template), ...labLatest.map((l) => l.template)].filter((x): x is string => Boolean(x)))].map((tpl) => {
      const f = templateRows.find((r) => r.template === tpl) ?? null;
      const l = labLatest.filter((x) => x.template === tpl);
      const urlsWithField = urlRows.filter((r) => r.template === tpl);
      return { template: tpl, field: f ? fieldView(f, null) : null, lab: l, urls_with_field: urlsWithField.filter((r) => r.sample_available).length, urls_without_sample: urlsWithField.filter((r) => !r.sample_available).length, lab_environments: [...new Set(l.map((x) => x.environment))] };
    });
    const dataThrough = originLatest ? iso(originLatest.measured_at)!.slice(0, 10) : null;
    const warnings: string[] = [];
    if (urlRows.some((r) => !r.sample_available)) warnings.push(`${urlRows.filter((r) => !r.sample_available).length} URL không đủ mẫu field: hiển thị N/A, có thể xem số origin để tham khảo`);
    const envs = new Set(labAll.map((r) => r.environment));
    if (envs.size > 1) warnings.push("Các lần chạy lab dùng môi trường khác nhau: chỉ so sánh trong cùng môi trường");
    return sendOk(reply, {
      device,
      thresholds: CWV_THRESHOLDS,
      field: {
        source: "CrUX (Chrome UX Report)",
        definition: "p75 của người dùng thật trong cửa sổ 28 ngày; URL thiếu mẫu dùng N/A, có thể tham khảo origin nhưng không gắn nhãn URL-level",
        origin: originLatest ? fieldView(originLatest, null) : null,
        trend: origin.slice().reverse().map((r) => ({ measured_at: iso(r.measured_at), lcp_ms: r.lcp_ms, inp_ms: r.inp_ms, cls: r.cls === null ? null : Number(r.cls) })),
        urls: urlRows.map((r) => ({ ...fieldView(r, originLatest), url_id: byUrl.get(r.url)?.id ?? null, title: byUrl.get(r.url)?.title ?? null })),
        templates: templateRows.map((r) => fieldView(r, null))
      },
      lab: { source: "Lighthouse", definition: "Một lần chạy trong môi trường giả lập để chẩn đoán; không thay dữ liệu thực địa, không phải thứ hạng", runs: labLatest.map((l) => ({ ...l, url_id: byUrl.get(l.url)?.id ?? null })), environments: [...envs] },
      templates,
      issues: issues.map((i) => ({ ...i, path: i.url ? pathOf(i.url) : null })),
      urls: inventory.map((u) => ({ id: u.id, url: u.normalized_url, path: pathOf(u.normalized_url), template: u.template, title: u.title })),
      capabilities: { lab_run: ctx.config.appMode !== "live", lab_run_reason: ctx.config.appMode === "live" ? "Chưa nối Lighthouse/PageSpeed runner ở chế độ live" : null, monitor: false, monitor_reason: "Theo dõi định kỳ cần lịch đọc CrUX tự động (chưa hỗ trợ)" },
      can: { run: ctx.has("technical.run"), assign: ctx.has("technical.change") || ctx.has("technical.run") }
    }, ctx.meta({ site_id: site.id, data_through: dataThrough, freshness: dataThrough ? "fresh" : "unknown", completeness: urlRows.some((r) => !r.sample_available) ? "partial" : "complete", definition_version: CWV_THRESHOLDS.version, warnings }));
  });

  app.get("/api/v1/performance-runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("technical.read");
    ctx.requireProject();
    const r = (await ctx.q<PerfRow & { site_id: string }>("SELECT id, site_id, url, scope, template, device, kind, source, lcp_ms, inp_ms, cls::text AS cls, ttfb_ms, perf_score, field_window, sample_available, threshold_version, environment, measured_at FROM performance_runs WHERE id = $1", [(req.params as { id: string }).id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    await ctx.site(r.site_id);
    return sendOk(reply, r.kind === "lab" ? labView(r, null) : fieldView(r, null), ctx.meta({ site_id: r.site_id }));
  });

  app.post("/api/v1/performance-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-runs", async () => {
      const ctx = req.ctx;
      ctx.require("technical.run");
      ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), url_id: z.string().min(1), device: z.enum(["mobile", "desktop"]) }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const u = (await ctx.q<{ id: string; normalized_url: string; template: string | null; http_status: number | null }>("SELECT id, normalized_url, template, http_status FROM site_urls WHERE id = $1 AND site_id = $2", [body.url_id, site.id]))[0];
      if (!u) throw new DomainError("NOT_FOUND");
      if (ctx.config.appMode === "live") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa nối Lighthouse/PageSpeed runner ở chế độ live");
      if ((u.http_status ?? 0) >= 400) throw new DomainError("VALIDATION_FAILED", `URL đang trả HTTP ${u.http_status}: không chạy lab`, { fieldErrors: { url_id: "Chọn URL đang hoạt động" } });
      const r = demoLab(u.normalized_url, body.device, u.template);
      const id = newId("perf");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO performance_runs (id, tenant_id, site_id, url, scope, template, device, kind, source, lcp_ms, inp_ms, cls, ttfb_ms, perf_score, field_window, sample_available, threshold_version, environment, measured_at) VALUES ($1,$2,$3,$4,'url',$5,$6,'lab','Lighthouse (minh hoạ tất định)',$7,NULL,$8,$9,$10,NULL,true,$11,$12,$13)",
          [id, ctx.tenant.id, site.id, u.normalized_url, u.template, body.device, r.lcp, r.cls, r.ttfb, r.score, CWV_THRESHOLDS.version, LAB_ENV[body.device], now]
        );
        await ctx.audit(q, { action: "performance.lab_run", object_type: "site_url", object_id: u.id, summary: `Chạy lab ${body.device} cho ${pathOf(u.normalized_url)}: điểm ${r.score}, LCP ${r.lcp} ms (chẩn đoán, không phải thứ hạng)` });
      });
      return { status: 202, body: { data: { run_id: id, job_id: null, state: "completed", status_url: `/api/v1/performance-runs/${id}`, result: { perf_score: r.score, lcp_ms: r.lcp, cls: r.cls, ttfb_ms: r.ttfb, environment: LAB_ENV[body.device] }, note: "Minh hoạ: kết quả lab tất định sinh ngay, không gọi mạng. Lab không thay field data và không phải thứ hạng." }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
