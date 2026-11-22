/**
 * S36 Thử nghiệm và vòng lặp học. Registry khoá primary metric + kế hoạch phân tích khi đăng ký; đánh giá dùng
 * evaluateExperiment (cho phép "chưa đủ bằng chứng", T091; trước/sau không phải nhân quả, T092). Bài học theo
 * LESSON_TRANSITIONS, người duyệt khác người đề xuất, scope không vượt site của thử nghiệm và không áp mọi tenant (T093).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zExperimentInput } from "@taki/contracts";
import { LESSON_TRANSITIONS, assertTransition, evaluateExperiment, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { PERIOD } from "../../lib/metrics";
import { assertVersion } from "../../lib/scope";
import { addDays, daysBetweenInclusive, qstr, recordInlineJob, siteDataThrough, todayLocal, userNames } from "./g6-common";

const METRICS: Record<string, string> = { gsc_ctr: "CTR GSC (tổng clicks / tổng impressions)", gsc_clicks: "Clicks GSC", gsc_impressions: "Impressions GSC", organic_sessions: "Phiên organic GA4", qualified_leads: "Lead đủ chuẩn (CRM)" };

interface ExpRow { id: string; project_id: string; site_id: string; name: string; hypothesis: string; primary_metric: string; guardrail_metrics: string[]; unit_type: string; assignment: string; exclusions: string | null; baseline_snapshot_ids: string[]; analysis_plan: string; stopping_criteria: string | null; min_units: number; observation_days: number; cooldown_days: number; confounders: string[]; status: string; started_on: string | null; ended_on: string | null; result: Record<string, unknown> | null; created_by: string; created_at: Date; updated_at: Date; version: number }
interface UnitRow { id: string; experiment_id: string; arm: "treatment" | "comparison"; url: string; baseline_value: number | null; current_value: number | null }

const EXP_COLS = "id, project_id, site_id, name, hypothesis, primary_metric, guardrail_metrics, unit_type, assignment, exclusions, baseline_snapshot_ids, analysis_plan, stopping_criteria, min_units, observation_days, cooldown_days, confounders, status, started_on::text AS started_on, ended_on::text AS ended_on, result, created_by, created_at, updated_at, version";

async function loadExperiment(ctx: Ctx, id: string): Promise<ExpRow> {
  const p = ctx.requireProject();
  const e = (await ctx.q<ExpRow>(`SELECT ${EXP_COLS} FROM experiments WHERE id = $1 AND project_id = $2`, [id, p.id]))[0];
  if (!e) throw new DomainError("NOT_FOUND");
  return e;
}

async function loadUnits(ctx: Ctx, ids: string[]): Promise<UnitRow[]> {
  if (!ids.length) return [];
  return ctx.q<UnitRow>("SELECT id, experiment_id, arm, url, baseline_value::float8 AS baseline_value, current_value::float8 AS current_value FROM experiment_units WHERE experiment_id = ANY($1) ORDER BY arm DESC, url", [ids]);
}

function observedDays(e: Pick<ExpRow, "started_on" | "ended_on">, dataThrough: string): number {
  if (!e.started_on) return 0;
  const end = e.ended_on && e.ended_on < dataThrough ? e.ended_on : dataThrough;
  return daysBetweenInclusive(e.started_on, end);
}

function armSummary(units: UnitRow[], arm: "treatment" | "comparison") {
  const us = units.filter((u) => u.arm === arm);
  const b = us.filter((u) => u.baseline_value !== null);
  const c = us.filter((u) => u.current_value !== null);
  return {
    units: us.length,
    baseline: b.length ? b.reduce((a, u) => a + Number(u.baseline_value), 0) / b.length : null,
    current: c.length ? c.reduce((a, u) => a + Number(u.current_value), 0) / c.length : null,
    with_current: c.length
  };
}

/** Kết quả đánh giá: chưa đủ ngày/đơn vị/số đo → insufficient_evidence; không có nhóm so sánh → chỉ là quan sát. */
export function evaluate(e: ExpRow, units: UnitRow[], dataThrough: string) {
  const t = armSummary(units, "treatment");
  const c = armSummary(units, "comparison");
  const observed = observedDays(e, dataThrough);
  const missing: string[] = [];
  if (!e.started_on) missing.push("Thử nghiệm chưa bắt đầu quan sát");
  if (t.baseline === null) missing.push("Nhóm thử chưa có baseline");
  if (t.current === null) missing.push("Nhóm thử chưa có số đo sau thay đổi");
  const base = evaluateExperiment({
    observation_days_required: e.observation_days,
    observed_days: observed,
    min_units: e.min_units,
    treatment: { units: t.units, baseline: t.baseline ?? 0, current: t.current ?? t.baseline ?? 0 },
    comparison: c.units > 0 && c.baseline !== null && c.current !== null ? { units: c.units, baseline: c.baseline, current: c.current } : null,
    confounders: e.confounders ?? []
  });
  const verdict = missing.length ? "insufficient_evidence" : base.verdict;
  return {
    ...base,
    verdict,
    reasons: [...missing, ...base.reasons],
    observed_days: observed,
    observation_days_required: e.observation_days,
    data_through: dataThrough,
    treatment: t,
    comparison: c.units ? c : null,
    causal_claim_allowed: false,
    note: verdict === "insufficient_evidence" ? "Chưa đủ bằng chứng: giữ kết luận inconclusive, không tuyên bố thắng" : c.units ? "Khác biệt quan sát giữa nhóm thử và nhóm so sánh; vẫn có thể có biến nhiễu đã ghi" : "Chỉ là quan sát trước/sau, không kết luận nhân quả"
  };
}

const zLessonScope = z.strictObject({
  site_ids: z.array(z.string().min(1).max(80)).min(1, "Cần ít nhất một site trong phạm vi").max(20),
  locale: z.string().min(2).max(16).optional(),
  industry: z.string().max(160).optional(),
  page_types: z.array(z.string().min(1).max(60)).max(20).optional()
});

const zCreate = zExperimentInput.extend({
  name: z.string().trim().min(5).max(200),
  assignment: z.string().trim().min(10).max(1000),
  exclusions: z.string().max(1000).optional(),
  min_units: z.number().int().min(1).max(10_000),
  cooldown_days: z.number().int().min(0).max(365),
  confounders: z.array(z.string().trim().min(3).max(300)).max(20).optional()
});

function normalizeUnit(raw: string, domain: string, hosts: string[]): string {
  const s = raw.trim();
  if (s.startsWith("/")) return `https://${domain}${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new DomainError("VALIDATION_FAILED", `Đơn vị "${s}" không phải URL hoặc đường dẫn bắt đầu bằng /`, { fieldErrors: { treatment_ids: "URL không hợp lệ" } });
  }
  if (!hosts.includes(u.hostname.toLowerCase())) throw new DomainError("SCOPE_UNSAFE", `URL ${s} nằm ngoài website của thử nghiệm`);
  return u.toString();
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/experiments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.read");
    const p = ctx.requireProject();
    const siteId = qstr(req.query, "site_id");
    const status = qstr(req.query, "status");
    if (siteId) await ctx.site(siteId);
    const rows = await ctx.q<ExpRow>(`SELECT ${EXP_COLS} FROM experiments WHERE project_id = $1 AND ($2::text IS NULL OR site_id = $2) AND ($3::text IS NULL OR status = $3) ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'evaluating' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, created_at DESC`, [p.id, siteId, status]);
    const units = await loadUnits(ctx, rows.map((r) => r.id));
    const sites = await ctx.sites();
    const through: Record<string, string> = {};
    for (const s of sites) through[s.id] = await siteDataThrough(ctx, s.id);
    const lessonCounts = await ctx.q<{ source_id: string; state: string; n: number }>("SELECT source_id, state, count(*)::int AS n FROM lessons WHERE project_id = $1 AND source_type = 'experiment' GROUP BY source_id, state", [p.id]);
    const names = await userNames(ctx, rows.map((r) => r.created_by));
    const items = rows.map((e) => {
      const us = units.filter((u) => u.experiment_id === e.id);
      const obs = observedDays(e, through[e.site_id] ?? PERIOD.end);
      return {
        id: e.id, name: e.name, site_id: e.site_id, hypothesis: e.hypothesis, primary_metric: e.primary_metric, primary_metric_label: METRICS[e.primary_metric] ?? e.primary_metric, unit_type: e.unit_type, status: e.status,
        started_on: e.started_on, ended_on: e.ended_on, observation_days: e.observation_days, observed_days: obs, collecting: e.status === "running" && obs < e.observation_days,
        treatment_units: us.filter((u) => u.arm === "treatment").length, comparison_units: us.filter((u) => u.arm === "comparison").length,
        verdict: (e.result as { verdict?: string } | null)?.verdict ?? null, confounders: e.confounders, version: e.version,
        created_by_name: names[e.created_by] ?? e.created_by,
        lessons: lessonCounts.filter((l) => l.source_id === e.id).reduce((a, l) => ({ ...a, [l.state]: l.n }), {} as Record<string, number>)
      };
    });
    const snapshots = await ctx.q<{ id: string; site_id: string | null; kind: string; period_start: string | null; period_end: string | null; data_through: string | null }>("SELECT id, site_id, kind, period_start::text AS period_start, period_end::text AS period_end, data_through::text AS data_through FROM metric_snapshots WHERE project_id = $1 AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 20", [p.id]);
    return sendOk(reply, { items, metrics: METRICS, snapshots, can: { manage: ctx.has("experiment.manage"), review_lessons: ctx.has("lesson.review") } }, ctx.meta({ data_through: through[sites[0]?.id ?? ""] ?? null, warnings: ["Thử nghiệm SEO dùng cohort trang/template, không ngẫu nhiên theo người dùng; trước/sau không phải nhân quả"] }));
  });

  app.get("/api/v1/experiments/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.read");
    const e = await loadExperiment(ctx, (req.params as { id: string }).id);
    const units = await loadUnits(ctx, [e.id]);
    const dt = await siteDataThrough(ctx, e.site_id);
    const daily = await ctx.q<{ date: string; arm: string; metric: string; value: number | null }>("SELECT date::text AS date, arm, metric, value::float8 AS value FROM experiment_daily WHERE experiment_id = $1 ORDER BY date", [e.id]);
    const dates = [...new Set(daily.map((d) => d.date))];
    const series = (arm: string, metric: string) => dates.map((d) => daily.find((x) => x.date === d && x.arm === arm && x.metric === metric)?.value ?? null);
    const window = (from: string | null, to: string) => {
      if (!from) return null;
      const inWin = daily.filter((d) => d.date >= from && d.date <= to);
      const sum = (arm: string, m: string) => inWin.filter((d) => d.arm === arm && d.metric === m).reduce((a, d) => a + Number(d.value ?? 0), 0);
      const n = new Set(inWin.map((d) => d.date)).size;
      if (!n) return null;
      const mk = (arm: string) => ({ clicks: sum(arm, "clicks") / n, impressions: sum(arm, "impressions") / n, ctr: sum(arm, "impressions") ? sum(arm, "clicks") / sum(arm, "impressions") : null });
      return { days: n, treatment: mk("treatment"), comparison: mk("comparison"), unit: "trung bình mỗi URL mỗi ngày" };
    };
    const end = e.ended_on && e.ended_on < dt ? e.ended_on : dt;
    const annotations = dates.length ? await ctx.q<{ id: string; date: string; kind: string; title: string }>("SELECT id, date::text AS date, kind, title FROM annotations WHERE project_id = $1 AND (site_id = $2 OR site_id IS NULL) AND date BETWEEN $3 AND $4 ORDER BY date", [e.project_id, e.site_id, dates[0], dates[dates.length - 1]]) : [];
    const lessons = await ctx.q<{ id: string; title: string; state: string; confidence: string }>("SELECT id, title, state, confidence FROM lessons WHERE source_id = $1 AND project_id = $2 ORDER BY created_at", [e.id, e.project_id]);
    const audit = await ctx.q<{ id: string; actor_name: string | null; action: string; summary: string; occurred_at: Date }>("SELECT id, actor_name, action, summary, occurred_at FROM audit_events WHERE object_id = $1 ORDER BY occurred_at DESC LIMIT 20", [e.id]);
    const names = await userNames(ctx, [e.created_by]);
    return sendOk(reply, {
      ...e,
      created_at: iso(e.created_at), updated_at: iso(e.updated_at), created_by_name: names[e.created_by] ?? e.created_by,
      primary_metric_label: METRICS[e.primary_metric] ?? e.primary_metric,
      observed_days: observedDays(e, dt), data_through: dt,
      units,
      arms: { treatment: armSummary(units, "treatment"), comparison: units.some((u) => u.arm === "comparison") ? armSummary(units, "comparison") : null },
      series: dates.length ? { dates, treatment_clicks: series("treatment", "clicks"), comparison_clicks: series("comparison", "clicks"), change_date: e.started_on } : null,
      window: { observation: window(e.started_on, end), baseline: e.started_on ? window(addDays(e.started_on, -Math.max(1, observedDays(e, dt))), addDays(e.started_on, -1)) : null },
      annotations,
      lessons,
      audit: audit.map((a) => ({ ...a, occurred_at: iso(a.occurred_at) })),
      can: { manage: ctx.has("experiment.manage"), start: ctx.has("experiment.manage") && e.status === "draft", evaluate: ctx.has("experiment.manage") && ["running", "evaluating", "concluded"].includes(e.status) }
    }, ctx.meta({ site_id: e.site_id, data_through: dt }));
  });

  app.post("/api/v1/experiments", async (req, reply) =>
    withIdempotency(req, reply, "POST /experiments", async () => {
      const ctx = req.ctx;
      ctx.require("experiment.manage");
      const p = ctx.requireProject();
      const body = zCreate.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      if (!METRICS[body.primary_metric]) throw new DomainError("VALIDATION_FAILED", "Metric chính chưa có định nghĩa trong từ điển chỉ số", { fieldErrors: { primary_metric: `Chọn một trong: ${Object.keys(METRICS).join(", ")}` } });
      const treat = [...new Set(body.treatment_ids.map((x) => normalizeUnit(x, site.domain, site.allowed_hosts)))];
      const comp = [...new Set((body.comparison_ids ?? []).map((x) => normalizeUnit(x, site.domain, site.allowed_hosts)))];
      const overlap = treat.filter((u) => comp.includes(u));
      if (overlap.length) throw new DomainError("VALIDATION_FAILED", `URL vừa ở nhóm thử vừa ở nhóm so sánh: ${overlap.join(", ")}`, { fieldErrors: { comparison_ids: "Hai nhóm không được trùng URL" } });
      const snaps = await ctx.q<{ id: string }>("SELECT id FROM metric_snapshots WHERE id = ANY($1) AND project_id = $2", [body.baseline_snapshot_ids, p.id]);
      const missing = body.baseline_snapshot_ids.filter((s) => !snaps.some((x) => x.id === s));
      if (missing.length) throw new DomainError("VALIDATION_FAILED", `Baseline snapshot không tồn tại trong dự án: ${missing.join(", ")}`, { fieldErrors: { baseline_snapshot_ids: "Snapshot không hợp lệ" } });
      // Baseline từng URL từ GSC page-level của kỳ chuẩn (thiếu dữ liệu → null, không gán 0)
      const all = [...treat, ...comp];
      const facts = ["gsc_ctr", "gsc_clicks", "gsc_impressions"].includes(body.primary_metric) ? await ctx.q<{ page: string; c: number; i: number; d: number }>("SELECT page, sum(clicks)::int AS c, sum(impressions)::int AS i, count(DISTINCT date)::int AS d FROM gsc_facts WHERE site_id = $1 AND aggregation_type = 'page' AND page = ANY($2) AND date BETWEEN $3 AND $4 GROUP BY page", [site.id, all, PERIOD.start, PERIOD.end]) : [];
      const baseOf = (u: string): number | null => {
        const f = facts.find((x) => x.page === u);
        if (!f || !f.d) return null;
        if (body.primary_metric === "gsc_ctr") return f.i ? f.c / f.i : null;
        if (body.primary_metric === "gsc_clicks") return f.c / f.d;
        return f.i / f.d;
      };
      const id = newId("exp");
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO experiments (id, tenant_id, project_id, site_id, name, hypothesis, primary_metric, guardrail_metrics, unit_type, assignment, exclusions, baseline_snapshot_ids, analysis_plan, stopping_criteria, min_units, observation_days, cooldown_days, confounders, status, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'draft',$19,$20,$20,1)",
          [id, ctx.tenant.id, p.id, site.id, body.name, body.hypothesis, body.primary_metric, body.guardrail_metrics ?? [], body.unit_type, body.assignment, body.exclusions ?? null, body.baseline_snapshot_ids, body.analysis_plan, body.stopping_criteria ?? null, body.min_units, body.observation_days, body.cooldown_days, body.confounders ?? [], ctx.user.id, ctx.nowIso()]
        );
        for (const [arm, list] of [["treatment", treat], ["comparison", comp]] as const) for (const u of list) await q.query("INSERT INTO experiment_units (id, tenant_id, experiment_id, arm, url, baseline_value, current_value) VALUES ($1,$2,$3,$4,$5,$6,NULL)", [newId("eu"), ctx.tenant.id, id, arm, u, baseOf(u)]);
        await ctx.audit(q, { action: "experiment.register", object_type: "experiment", object_id: id, summary: `Đăng ký thử nghiệm "${body.name}": metric chính ${body.primary_metric}, ${treat.length} thử / ${comp.length} so sánh, quan sát ${body.observation_days} ngày (khoá metric chính và kế hoạch phân tích)` });
      });
      return { status: 201, body: { data: { id, status: "draft", version: 1, treatment_units: treat.length, comparison_units: comp.length, note: comp.length ? null : "Không có nhóm so sánh: kết quả chỉ là quan sát trước/sau" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/experiments/:id/start", async (req, reply) =>
    withIdempotency(req, reply, "POST /experiments/:id/start", async () => {
      const ctx = req.ctx;
      ctx.require("experiment.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(0) }).parse(req.body ?? {});
      const e = await loadExperiment(ctx, (req.params as { id: string }).id);
      assertVersion(e.version, body.expected_version, "Thử nghiệm");
      if (!["draft", "approved"].includes(e.status)) throw new DomainError("CONFLICT", `Thử nghiệm đang ở trạng thái ${e.status}, không bắt đầu lại`);
      const today = todayLocal(ctx);
      const units = await loadUnits(ctx, [e.id]);
      const others = await ctx.q<{ id: string; name: string; status: string; ended_on: string | null; cooldown_days: number; url: string }>("SELECT x.id, x.name, x.status, x.ended_on::text AS ended_on, x.cooldown_days, u.url FROM experiments x JOIN experiment_units u ON u.experiment_id = x.id WHERE x.site_id = $1 AND x.id <> $2 AND u.url = ANY($3) AND x.status IN ('running','evaluating','concluded')", [e.site_id, e.id, units.map((u) => u.url)]);
      const clash = others.filter((o) => o.status !== "concluded" || (o.ended_on !== null && addDays(o.ended_on, o.cooldown_days) >= today));
      if (clash.length) throw new DomainError("CONFLICT", `URL đang thuộc thử nghiệm khác hoặc còn trong cooldown: ${[...new Set(clash.map((c) => c.url))].slice(0, 5).join(", ")}`, { context: { experiments: [...new Set(clash.map((c) => c.id))] } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE experiments SET status = 'running', started_on = $2, updated_at = $3, version = version + 1 WHERE id = $1", [e.id, today, ctx.nowIso()]);
        await ctx.audit(q, { action: "experiment.start", object_type: "experiment", object_id: e.id, summary: `Bắt đầu quan sát từ ${today}, cửa sổ ${e.observation_days} ngày. Thay đổi trên website đi qua changeset riêng.` });
      });
      return { status: 200, body: { data: { id: e.id, status: "running", started_on: today, version: e.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/experiments/:id/evaluate", async (req, reply) =>
    withIdempotency(req, reply, "POST /experiments/:id/evaluate", async () => {
      const ctx = req.ctx;
      ctx.require("experiment.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(0) }).parse(req.body ?? {});
      const e = await loadExperiment(ctx, (req.params as { id: string }).id);
      assertVersion(e.version, body.expected_version, "Thử nghiệm");
      if (e.status === "draft" || e.status === "stopped") throw new DomainError("CONFLICT", e.status === "draft" ? "Thử nghiệm chưa bắt đầu quan sát" : "Thử nghiệm đã dừng");
      const units = await loadUnits(ctx, [e.id]);
      const dt = await siteDataThrough(ctx, e.site_id);
      const out = evaluate(e, units, dt);
      const result = { ...out, evaluated_at: ctx.nowIso(), evaluated_by: ctx.user.id };
      const conclude = out.verdict !== "insufficient_evidence";
      const status = conclude ? "concluded" : e.status === "concluded" ? "evaluating" : e.status;
      const endedOn = conclude ? e.ended_on ?? (e.started_on ? addDays(e.started_on, e.observation_days - 1) : null) : e.ended_on;
      const job = await ctx.tx(async (q) => {
        const j = await recordInlineJob(q, ctx, { queue: "evaluator", kind: "experiment.evaluate", payload: { experiment_id: e.id }, dedupe_key: `experiment:${e.id}:v${e.version}`, result: { verdict: out.verdict } });
        await q.query("UPDATE experiments SET result = $2, status = $3, ended_on = $4, updated_at = $5, version = version + 1 WHERE id = $1", [e.id, JSON.stringify(result), status, endedOn, ctx.nowIso()]);
        await ctx.audit(q, { action: "experiment.evaluate", object_type: "experiment", object_id: e.id, summary: `Đánh giá: ${out.verdict} (${out.observed_days}/${e.observation_days} ngày, ${out.method})`, after: { verdict: out.verdict, lift: out.lift, diff_in_diff: out.diff_in_diff } });
        return j;
      });
      return { status: 202, body: { data: { job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "done", result, status, version: e.version + 1 }, meta: ctx.meta({ site_id: e.site_id, data_through: dt }) } };
    }, { required: true })
  );

  // ---------- Bài học ----------
  app.get("/api/v1/lessons", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.read");
    const p = ctx.requireProject();
    const state = qstr(req.query, "state");
    const rows = await ctx.q<{ id: string; site_id: string | null; scope: Record<string, unknown>; title: string; statement: string; evidence: unknown[]; source_type: string; source_id: string | null; confidence: string; applicability: string; state: string; proposed_by: string; proposed_by_type: string; reviewed_by: string | null; approved_by: string | null; expires_at: string | null; created_at: Date; updated_at: Date; version: number; reviewed_at: Date | null; approved_at: Date | null; decision_note: string | null }>(
      "SELECT id, site_id, scope, title, statement, evidence, source_type, source_id, confidence, applicability, state, proposed_by, proposed_by_type, reviewed_by, approved_by, expires_at::text AS expires_at, created_at, updated_at, version, reviewed_at, approved_at, decision_note FROM lessons WHERE project_id = $1 AND ($2::text IS NULL OR state = $2) ORDER BY CASE state WHEN 'candidate' THEN 0 WHEN 'reviewed' THEN 1 WHEN 'approved' THEN 2 WHEN 'active' THEN 3 ELSE 4 END, updated_at DESC",
      [p.id, state]
    );
    const names = await userNames(ctx, rows.flatMap((r) => [r.proposed_by, r.reviewed_by, r.approved_by]));
    const canReview = ctx.has("lesson.review");
    const twoPerson = ctx.tenant.two_person_rule;
    const items = rows.map((r) => {
      const mine = r.proposed_by === ctx.user.id;
      const next = LESSON_TRANSITIONS[r.state] ?? [];
      const why = !canReview ? "Cần quyền duyệt bài học (lesson.review)" : mine ? "Người đề xuất không tự duyệt bài học của mình" : null;
      return {
        ...r,
        created_at: iso(r.created_at), updated_at: iso(r.updated_at), reviewed_at: iso(r.reviewed_at), approved_at: iso(r.approved_at),
        proposed_by_name: r.proposed_by_type === "agent" ? "A12 Learning & Policy (AI)" : names[r.proposed_by] ?? r.proposed_by,
        reviewed_by_name: r.reviewed_by ? names[r.reviewed_by] ?? r.reviewed_by : null,
        approved_by_name: r.approved_by ? names[r.approved_by] ?? r.approved_by : null,
        next_states: next,
        blocked_reason: why ?? (r.state === "reviewed" && twoPerson && r.reviewed_by === ctx.user.id ? "Quy tắc hai người: người xem xét không đồng thời phê duyệt" : null)
      };
    });
    return sendOk(reply, { items, can: { review: canReview, propose: ctx.has("experiment.manage") } }, ctx.meta({ warnings: ["Bài học chỉ áp trong phạm vi site/ngành/locale đã duyệt; không tự áp cho site hoặc tenant khác"] }));
  });

  app.post("/api/v1/lessons", async (req, reply) =>
    withIdempotency(req, reply, "POST /lessons", async () => {
      const ctx = req.ctx;
      ctx.require("experiment.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ experiment_id: z.string().min(1), title: z.string().trim().min(5).max(200), statement: z.string().trim().min(10).max(2000), applicability: z.string().trim().min(5).max(1000), confidence: z.enum(["high", "medium", "low"]), scope: zLessonScope.optional() }).parse(req.body ?? {});
      const e = await loadExperiment(ctx, body.experiment_id);
      const scope = body.scope ?? { site_ids: [e.site_id] };
      if (scope.site_ids.some((s) => s !== e.site_id)) throw new DomainError("VALIDATION_FAILED", "Phạm vi bài học không được vượt website của thử nghiệm", { fieldErrors: { "scope.site_ids": "Chỉ site của thử nghiệm" } });
      const verdict = (e.result as { verdict?: string } | null)?.verdict ?? "chưa đánh giá";
      const id = newId("les");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO lessons (id, tenant_id, project_id, site_id, scope, title, statement, evidence, source_type, source_id, confidence, applicability, state, proposed_by, proposed_by_type, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'experiment',$9,$10,$11,'candidate',$12,'user',$13,$13,1)", [id, ctx.tenant.id, p.id, e.site_id, JSON.stringify(scope), body.title, body.statement, JSON.stringify([{ type: "experiment", id: e.id, note: `Kết luận: ${verdict}` }]), e.id, body.confidence, body.applicability, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "lesson.propose", object_type: "lesson", object_id: id, summary: `Đề xuất bài học "${body.title}" từ ${e.id}` });
      });
      return { status: 201, body: { data: { id, state: "candidate", version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/lessons/:id/review", async (req, reply) =>
    withIdempotency(req, reply, "POST /lessons/:id/review", async () => {
      const ctx = req.ctx;
      ctx.require("lesson.review");
      const p = ctx.requireProject();
      const body = z.strictObject({
        action: z.enum(["review", "approve", "activate", "return", "revoke", "expire"]),
        expected_version: z.number().int().min(0),
        note: z.string().trim().max(2000).optional(),
        scope: zLessonScope.optional(),
        expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD").optional()
      }).parse(req.body ?? {});
      const id = (req.params as { id: string }).id;
      const l = (await ctx.q<{ id: string; state: string; version: number; proposed_by: string; reviewed_by: string | null; scope: { site_ids?: string[]; tenant_wide?: boolean } | null; source_type: string; source_id: string | null; expires_at: string | null; site_id: string | null; title: string }>("SELECT id, state, version, proposed_by, reviewed_by, scope, source_type, source_id, expires_at::text AS expires_at, site_id, title FROM lessons WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      assertVersion(l.version, body.expected_version, "Bài học");
      const target = { review: "reviewed", approve: "approved", activate: "active", return: "candidate", revoke: "revoked", expire: "expired" }[body.action];
      assertTransition("lesson", LESSON_TRANSITIONS, l.state, target);
      if (["review", "approve", "activate"].includes(body.action) && l.proposed_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Người đề xuất không tự xem xét hoặc duyệt bài học của mình");
      if (body.action === "approve" && ctx.tenant.two_person_rule && l.reviewed_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Quy tắc hai người: người đã xem xét không đồng thời phê duyệt");
      if (["revoke", "return"].includes(body.action) && (!body.note || body.note.length < 5)) throw new DomainError("VALIDATION_FAILED", "Cần ghi lý do tối thiểu 5 ký tự", { fieldErrors: { note: "Bắt buộc" } });
      const scope = body.scope ?? (l.scope as { site_ids: string[] } | null) ?? null;
      if (body.scope || ["approve", "activate"].includes(body.action)) {
        if (!scope || !Array.isArray(scope.site_ids) || !scope.site_ids.length || (scope as { tenant_wide?: boolean }).tenant_wide) throw new DomainError("VALIDATION_FAILED", "Bài học cần phạm vi áp dụng cụ thể (site, ngành, locale); không áp cho mọi tenant", { fieldErrors: { scope: "Thiếu phạm vi" } });
        const own = (await ctx.sites()).map((s) => s.id);
        const outside = scope.site_ids.filter((s) => !own.includes(s));
        if (outside.length) throw new DomainError("VALIDATION_FAILED", "Phạm vi chứa site ngoài dự án hiện tại", { fieldErrors: { "scope.site_ids": outside.join(", ") } });
        if (l.source_type === "experiment" && l.source_id) {
          const e = (await ctx.q<{ site_id: string }>("SELECT site_id FROM experiments WHERE id = $1", [l.source_id]))[0];
          if (e && scope.site_ids.some((s) => s !== e.site_id)) throw new DomainError("VALIDATION_FAILED", "Phạm vi bài học vượt website của thử nghiệm nguồn: cần thử nghiệm riêng cho site khác", { fieldErrors: { "scope.site_ids": "Vượt scope thử nghiệm" } });
        }
      }
      const expires = body.expires_at ?? l.expires_at;
      if (body.action === "activate") {
        if (!expires) throw new DomainError("VALIDATION_FAILED", "Bài học hiệu lực cần ngày hết hạn để xem lại", { fieldErrors: { expires_at: "Bắt buộc" } });
        if (expires <= todayLocal(ctx)) throw new DomainError("VALIDATION_FAILED", "Ngày hết hạn phải sau hôm nay", { fieldErrors: { expires_at: "Đã qua" } });
      }
      await ctx.tx(async (q) => {
        await q.query(
          `UPDATE lessons SET state = $2, scope = $3, expires_at = $4, decision_note = COALESCE($5, decision_note), updated_at = $6, version = version + 1,
             reviewed_by = CASE WHEN $7 = 'review' THEN $8 WHEN $7 = 'return' THEN NULL ELSE reviewed_by END,
             reviewed_at = CASE WHEN $7 = 'review' THEN $6::timestamptz WHEN $7 = 'return' THEN NULL ELSE reviewed_at END,
             approved_by = CASE WHEN $7 = 'approve' THEN $8 ELSE approved_by END,
             approved_at = CASE WHEN $7 = 'approve' THEN $6::timestamptz ELSE approved_at END
           WHERE id = $1`,
          [id, target, JSON.stringify(scope ?? {}), expires, body.note ?? null, ctx.nowIso(), body.action, ctx.user.id]
        );
        await ctx.audit(q, { action: `lesson.${body.action}`, object_type: "lesson", object_id: id, summary: `Bài học "${l.title}": ${l.state} → ${target}${body.note ? `. ${body.note}` : ""}`, before: { state: l.state }, after: { state: target, scope } });
      });
      return { status: 200, body: { data: { id, state: target, version: l.version + 1, note: target === "active" ? "Bài học hiệu lực chỉ trong phạm vi đã duyệt; không tự đổi policy tự động. Policy mới cần đề xuất và duyệt riêng." : null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
