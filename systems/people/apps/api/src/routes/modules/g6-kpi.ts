/**
 * G6 · S32 Thư viện KPI, S33 Giao KPI (scorecard), quan sát số liệu (T093), đổi mục tiêu (T092), đề xuất thưởng từ scorecard final (P08).
 * Chấm điểm luôn bằng scoreScorecard/normalizeMetric/validateWeights của @taki/domain; không tự chia lại trọng số (T086),
 * thiếu dữ liệu giữ null + coverage (T088), actual 0 khác missing (T089), lower-better actual 0 theo zero policy (T090), mẫu nhỏ → tạm tính (T091).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, D, dstr, newId, normalizeMetric, scoreScorecard, targetChangeAllowed, validateWeights, type MetricSpec } from "@taki/domain";
import type { Queryable } from "@taki/db";
import { dateStr, iso, money, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, loadApproval, canDecide, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { Ctx } from "../../context";
import {
  assertPerfVisible, DATE_RE, DEC_RE, loadHeads, PERIOD_RE, peopleOf, perfVisible, periodRange, proxyIssues, rescore, rnd, runCtx,
  scoreCards, scoredOut, scorecardHash, targetChangeHash, validationIssues, type Scored
} from "./g6-common";

const dec = z.string().trim().regex(DEC_RE, "Số thập phân dạng chuỗi, ví dụ '0.5'");
const date = z.string().regex(DATE_RE, "Ngày dạng YYYY-MM-DD");
const period = z.string().regex(PERIOD_RE, "Kỳ dạng YYYY-MM");

export const TEMPLATES = [
  { code: "TPL-SALES", name: "Chuyên viên tư vấn (Kinh doanh)", family: "Kinh doanh", items: [
    { metric_id: "md_revenue", weight: "0.5", target: "100000000", note: "Doanh thu đã thu trong kỳ" },
    { metric_id: "md_quality", weight: "0.3", target: "0.95", note: "Tỷ lệ cuộc tư vấn đạt chuẩn ≥ 95%" },
    { metric_id: "md_ontime", weight: "0.2", target: "0.9", note: "Tỷ lệ hoàn thành đúng hạn ≥ 90%" }
  ] },
  { code: "TPL-MKT", name: "Chuyên viên Marketing", family: "Marketing", items: [
    { metric_id: "md_mql", weight: "0.4", target: "120", note: "MQL được Kinh doanh chấp nhận" },
    { metric_id: "md_cpl", weight: "0.3", target: "250000", note: "Chi phí trên MQL ≤ 250.000 đ" },
    { metric_id: "md_campaign", weight: "0.3", target: "100", note: "Rubric mốc chiến dịch" }
  ] },
  { code: "TPL-OPS", name: "Chăm sóc khách hàng (Vận hành)", family: "Vận hành", items: [
    { metric_id: "md_csat", weight: "0.4", target: null, note: "CSAT trong dải 4,5 đến 5" },
    { metric_id: "md_complaint", weight: "0.3", target: "0.02", note: "Tỷ lệ khiếu nại ≤ 2%" },
    { metric_id: "md_sla", weight: "0.3", target: "0.9", note: "Phản hồi đúng SLA ≥ 90%" }
  ] }
] as const;

/** Bậc thưởng minh hoạ theo điểm final (quy chế vps_kpi: chỉ từ scorecard final, ngưỡng trong rules.threshold). */
const BONUS_TIERS = [
  { min: "110", amount: "3000000" },
  { min: "100", amount: "2000000" },
  { min: "90", amount: "1000000" }
];

const DEF_COLS = "id, code, name, unit, direction, numerator, denominator, aggregation, source, window_desc, frequency, data_lag_days, min_sample, owner, cap::text, target_lo::text, target_hi::text, zero_actual_score::text, zero_target_penalty_score::text, missing_policy, quality_gate, revision, status, created_at, version, description, formula, measure_kind, job_families, supersedes_id, created_by, approved_by, approved_at, updated_at";

function defOut(d: Record<string, any>, usage = 0) {
  return { ...d, cap: money(d.cap), target_lo: money(d.target_lo), target_hi: money(d.target_hi), zero_actual_score: money(d.zero_actual_score), zero_target_penalty_score: money(d.zero_target_penalty_score), created_at: iso(d.created_at), approved_at: iso(d.approved_at), updated_at: iso(d.updated_at), version: Number(d.version), revision: Number(d.revision), usage_count: usage };
}

function specFromDef(d: { id: string; direction: MetricSpec["direction"]; cap: string | null; min_sample: number | null; target_lo: string | null; target_hi: string | null; zero_actual_score: string | null; zero_target_penalty_score: string | null }, target: string | null): MetricSpec {
  return { id: d.id, direction: d.direction, target, range_lo: d.target_lo, range_hi: d.target_hi, cap: d.cap, min_sample: d.min_sample, zero_actual_score: d.zero_actual_score, zero_target_penalty_score: d.zero_target_penalty_score };
}

async function loadScorecard(ctx: Ctx, id: string): Promise<Scored> {
  const e = ctx.requireEntity();
  const heads = await loadHeads(runCtx(ctx), "id = $1 AND legal_entity_id = $2", [id, e.id]);
  if (!heads.length) throw new DomainError("NOT_FOUND");
  await assertPerfVisible(ctx, heads[0].employment_id);
  return (await scoreCards(runCtx(ctx), heads, ctx.today())).get(id)!;
}

/** Hash hiện tại của scorecard đọc trong transaction (cho approval). */
async function currentScorecardHash(q: Queryable, id: string): Promise<string | null> {
  const sc = (await q.query<{ id: string; employment_id: string; period: string; effective_from: string }>("SELECT id, employment_id, period, effective_from FROM scorecards WHERE id = $1", [id])).rows[0];
  if (!sc) return null;
  const ms = (await q.query<{ id: string; metric_definition_id: string; weight: string; target: string | null; normalization: string }>("SELECT id, metric_definition_id, weight::text, target::text, normalization FROM scorecard_metrics WHERE scorecard_id = $1 AND effective_to IS NULL", [id])).rows;
  return scorecardHash({ id: sc.id, employment_id: sc.employment_id, period: sc.period, effective_from: dateStr(sc.effective_from)! }, ms);
}

export const G6_APPROVAL_KINDS = ["scorecard", "target_change", "calibration"];

export function registerKpiApprovalHandlers() {
  registerApprovalHandler("scorecard", {
    permission: "scorecard.manage",
    currentHash: (_ctx, q, a) => currentScorecardHash(q, a.subject_id),
    async apply(ctx, q, a, d) {
      const sc = (await q.query<{ status: string; version: number }>("SELECT status, version FROM scorecards WHERE id = $1", [a.subject_id])).rows[0];
      if (!sc) throw new DomainError("NOT_FOUND");
      if (d.decision === "approved") {
        assertTransition("scorecard", sc.status, "reviewed");
        await q.query("UPDATE scorecards SET status = 'reviewed', version = version + 1, updated_at = $2 WHERE id = $1", [a.subject_id, ctx.nowIso()]);
        await ctx.outbox(q, { aggregate_type: "scorecard", aggregate_id: a.subject_id, aggregate_version: Number(sc.version) + 1, type: "ScorecardReviewed", payload: { scorecard_id: a.subject_id } });
        return { scorecard_status: "reviewed" };
      }
      return { scorecard_status: sc.status };
    }
  });
  registerApprovalHandler("target_change", {
    permission: "scorecard.manage",
    async currentHash(_ctx, q, a) {
      const t = (await q.query<{ id: string; scorecard_metric_id: string; proposed_target: string; effective_from: string }>("SELECT id, scorecard_metric_id, proposed_target::text, effective_from FROM target_change_requests WHERE id = $1", [a.subject_id])).rows[0];
      return t ? targetChangeHash({ ...t, effective_from: dateStr(t.effective_from)! }) : null;
    },
    async validate(ctx, q, a, d) {
      if (d.decision !== "approved") return;
      const t = (await q.query<{ effective_from: string; state: string; scorecard_id: string }>("SELECT effective_from, state, scorecard_id FROM target_change_requests WHERE id = $1", [a.subject_id])).rows[0];
      if (!t || t.state !== "pending") throw new DomainError("CONFLICT", "Đề xuất đổi mục tiêu không còn ở trạng thái chờ");
      const sc = (await q.query<{ period: string }>("SELECT period FROM scorecards WHERE id = $1", [t.scorecard_id])).rows[0];
      const chk = targetChangeAllowed(dateStr(t.effective_from)!, ctx.today(), periodRange(sc.period).from);
      if (!chk.ok) throw new DomainError("APPROVAL_STALE", `Ngày hiệu lực đã qua, không áp dụng hồi tố: ${chk.reason}`);
    },
    async apply(ctx, q, a, d) {
      const t = (await q.query<{ id: string; scorecard_id: string; scorecard_metric_id: string; proposed_target: string; effective_from: string }>("SELECT id, scorecard_id, scorecard_metric_id, proposed_target::text, effective_from FROM target_change_requests WHERE id = $1", [a.subject_id])).rows[0];
      if (d.decision !== "approved") {
        await q.query("UPDATE target_change_requests SET state = 'rejected', decided_at = $2, version = version + 1 WHERE id = $1", [t.id, ctx.nowIso()]);
        return { state: "rejected" };
      }
      const old = (await q.query<{ id: string; metric_definition_id: string; weight: string; normalization: string; note: string | null; sort_order: number | null; tenant_id: string }>("SELECT id, tenant_id, metric_definition_id, weight::text, normalization, note, sort_order FROM scorecard_metrics WHERE id = $1", [t.scorecard_metric_id])).rows[0];
      const eff = dateStr(t.effective_from)!;
      const newId_ = newId("scm");
      // Giữ dòng cũ (đóng hiệu lực tại ngày đổi), thêm dòng mới có hiệu lực tương lai
      await q.query("UPDATE scorecard_metrics SET effective_to = $2 WHERE id = $1", [old.id, eff]);
      await q.query("INSERT INTO scorecard_metrics (id, tenant_id, scorecard_id, metric_definition_id, weight, target, normalization, effective_from, effective_to, note, sort_order, change_request_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,$10,$11)", [newId_, ctx.tenant.id, t.scorecard_id, old.metric_definition_id, old.weight, t.proposed_target, old.normalization, eff, old.note, old.sort_order, t.id]);
      await q.query("UPDATE target_change_requests SET state = 'applied', new_scorecard_metric_id = $2, decided_at = $3, version = version + 1 WHERE id = $1", [t.id, newId_, ctx.nowIso()]);
      await q.query("UPDATE scorecards SET version = version + 1, updated_at = $2 WHERE id = $1", [t.scorecard_id, ctx.nowIso()]);
      await ctx.outbox(q, { aggregate_type: "scorecard", aggregate_id: t.scorecard_id, type: "ScorecardTargetChanged", payload: { scorecard_id: t.scorecard_id, change_request_id: t.id, effective_from: eff } });
      return { state: "applied", new_scorecard_metric_id: newId_ };
    }
  });
}

export async function registerKpi(app: FastifyInstance) {
  // ---------- S32 thư viện KPI ----------
  app.get("/api/v1/metric-definitions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("performance.read", "self.portal");
    const e = ctx.requireEntity();
    const f = z.object({ status: z.enum(["draft", "active", "retired", "all"]).default("all"), q: z.string().trim().max(100).optional() }).parse(req.query ?? {});
    let rows = await ctx.q(`SELECT ${DEF_COLS} FROM metric_definitions WHERE legal_entity_id = $1 ORDER BY code, revision`, [e.id]);
    if (f.status !== "all") rows = rows.filter((r) => r.status === f.status);
    if (f.q) {
      const t = f.q.toLowerCase();
      rows = rows.filter((r) => `${r.code} ${r.name} ${r.source}`.toLowerCase().includes(t));
    }
    const usage = await ctx.q<{ metric_definition_id: string; n: number }>("SELECT sm.metric_definition_id, count(*)::int AS n FROM scorecard_metrics sm JOIN scorecards s ON s.id = sm.scorecard_id WHERE s.legal_entity_id = $1 GROUP BY 1", [e.id]);
    const u = new Map(usage.map((x) => [x.metric_definition_id, Number(x.n)]));
    const history = await ctx.q("SELECT action, object_id, summary, reason, actor_name, occurred_at FROM audit_events WHERE object_type = 'metric_definition' AND legal_entity_id = $1 ORDER BY occurred_at DESC LIMIT 50", [e.id]);
    return sendOk(reply, { items: rows.map((r) => defOut(r, u.get(r.id) ?? 0)), history: history.map((h) => ({ ...h, occurred_at: iso(h.occurred_at) })) }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  const defBody = z.strictObject({
    code: z.string().trim().regex(/^[A-Z0-9-]{3,30}$/, "Mã viết hoa, số, gạch nối (3-30 ký tự)"),
    name: z.string().trim().min(3).max(200),
    unit: z.enum(["VND", "ratio", "count", "score_5", "rubric_100"]),
    direction: z.enum(["higher_better", "lower_better", "range", "milestone"]),
    numerator: z.string().trim().max(300).nullable().optional(),
    denominator: z.string().trim().max(300).nullable().optional(),
    aggregation: z.enum(["sum", "ratio_of_sums", "mean", "count_distinct", "rubric"]),
    source: z.string().trim().min(2).max(100),
    window_desc: z.string().trim().min(3).max(200),
    frequency: z.enum(["weekly", "monthly", "quarterly"]),
    data_lag_days: z.number().int().min(0).max(60),
    min_sample: z.number().int().min(1).max(100000).nullable(),
    owner: z.string().trim().min(2).max(100),
    cap: dec.nullable(),
    target_lo: dec.nullable().optional(),
    target_hi: dec.nullable().optional(),
    zero_actual_score: dec.nullable().optional(),
    zero_target_penalty_score: dec.nullable().optional(),
    missing_policy: z.literal("null_with_coverage"),
    quality_gate: z.string().trim().min(3).max(500),
    description: z.string().trim().max(1000).nullable().optional(),
    formula: z.string().trim().min(3).max(500),
    measure_kind: z.enum(["outcome", "quality", "timeliness", "cost", "milestone"]),
    job_families: z.array(z.string().trim().min(1).max(60)).max(10),
    supersedes_id: z.string().max(80).nullable().optional()
  });

  function defIssues(b: z.infer<typeof defBody>): Record<string, string> {
    const fe: Record<string, string> = {};
    const proxy = proxyIssues([b.name, b.numerator ?? "", b.denominator ?? "", b.source, b.formula].join(" "));
    if (proxy.length) fe.name = "Không dùng số tin nhắn, click chuột, giờ online... làm chỉ số hiệu quả; hãy đo kết quả hoặc chất lượng";
    if (b.direction === "lower_better" && !b.zero_actual_score) fe.zero_actual_score = "KPI thấp hơn tốt cần chính sách điểm khi thực tế bằng 0";
    if (b.direction === "range" && (!b.target_lo || !b.target_hi || D(b.target_lo).gt(D(b.target_hi)))) fe.target_lo = "KPI theo dải cần cận dưới ≤ cận trên";
    if (b.unit === "ratio" && (!b.numerator || !b.denominator)) fe.denominator = "Tỷ lệ cần định nghĩa tử số và mẫu số";
    if (b.cap && D(b.cap).lt(100)) fe.cap = "Trần điểm phải ≥ 100";
    return fe;
  }

  app.post("/api/v1/metric-definitions", async (req, reply) =>
    withIdempotency(req, reply, "POST /metric-definitions", async () => {
      const ctx = req.ctx;
      ctx.require("performance.manage");
      const e = ctx.requireEntity();
      const b = defBody.parse(req.body ?? {});
      const fe = defIssues(b);
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", Object.values(fe)[0], { fieldErrors: fe });
      const same = await ctx.q<{ id: string; status: string; revision: number }>("SELECT id, status, revision FROM metric_definitions WHERE legal_entity_id = $1 AND code = $2 ORDER BY revision DESC", [e.id, b.code]);
      let revision = 1;
      if (b.supersedes_id) {
        const base = same.find((s) => s.id === b.supersedes_id);
        if (!base) throw new DomainError("VALIDATION_FAILED", "Bản gốc không tồn tại hoặc khác mã KPI", { fieldErrors: { supersedes_id: "Không hợp lệ" } });
        if (same.some((s) => s.status === "draft")) throw new DomainError("CONFLICT", "Đã có bản sửa nháp cho KPI này; duyệt hoặc huỷ bản đó trước");
        revision = Number(same[0].revision) + 1;
      } else if (same.length) throw new DomainError("CONFLICT", `Mã ${b.code} đã tồn tại; tạo bản sửa (supersedes_id) thay vì tạo trùng`);
      const id = newId("md");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO metric_definitions (id, tenant_id, legal_entity_id, code, name, unit, direction, numerator, denominator, aggregation, source, window_desc, frequency, data_lag_days, min_sample, owner, cap, target_lo, target_hi, zero_actual_score, zero_target_penalty_score, missing_policy, quality_gate, revision, status, created_at, version, description, formula, measure_kind, job_families, supersedes_id, created_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'draft',$25,1,$26,$27,$28,$29,$30,$31,$25)`,
          [id, ctx.tenant.id, e.id, b.code, b.name, b.unit, b.direction, b.numerator ?? null, b.denominator ?? null, b.aggregation, b.source, b.window_desc, b.frequency, b.data_lag_days, b.min_sample, b.owner, b.cap, b.target_lo ?? null, b.target_hi ?? null, b.zero_actual_score ?? null, b.zero_target_penalty_score ?? null, b.missing_policy, b.quality_gate, revision, now, b.description ?? null, b.formula, b.measure_kind, b.job_families, b.supersedes_id ?? null, ctx.user.id]
        );
        await ctx.audit(q, { action: "metric_definition.create", object_type: "metric_definition", object_id: id, summary: `Tạo định nghĩa KPI ${b.code} bản ${revision} (nháp)`, after: { code: b.code, direction: b.direction, cap: b.cap, min_sample: b.min_sample } });
      });
      const row = (await ctx.q(`SELECT ${DEF_COLS} FROM metric_definitions WHERE id = $1`, [id]))[0];
      return { status: 201, body: { data: defOut(row), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/metric-definitions/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /metric-definitions/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.requireAny("performance.manage", "org.approve");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const d = (await ctx.q<{ id: string; status: string; version: number; created_by: string | null; supersedes_id: string | null; code: string; revision: number }>("SELECT id, status, version, created_by, supersedes_id, code, revision FROM metric_definitions WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      assertVersion(d.version, b.expected_version, "Định nghĩa KPI");
      if (d.status !== "draft") throw new DomainError("CONFLICT", "Chỉ duyệt được bản nháp");
      if (d.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người tạo định nghĩa không tự duyệt");
      await ctx.tx(async (q) => {
        await q.query("UPDATE metric_definitions SET status = 'active', approved_by = $2, approved_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [id, ctx.user.id, ctx.nowIso()]);
        if (d.supersedes_id) await q.query("UPDATE metric_definitions SET status = 'retired', updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'active'", [d.supersedes_id, ctx.nowIso()]);
        await ctx.audit(q, { action: "metric_definition.approve", object_type: "metric_definition", object_id: id, summary: `Duyệt định nghĩa KPI ${d.code} bản ${d.revision}${d.supersedes_id ? "; bản cũ ngừng dùng cho giao mới, scorecard đang dùng giữ nguyên" : ""}`, reason: b.reason ?? null });
      });
      const row = (await ctx.q(`SELECT ${DEF_COLS} FROM metric_definitions WHERE id = $1`, [id]))[0];
      return { status: 200, body: { data: defOut(row), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Kiểm tra công thức: không ghi dữ liệu. Thử các ca 0, thiếu, vượt trần, mẫu nhỏ bằng normalizeMetric. */
  app.post("/api/v1/metric-validations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("performance.read", "performance.manage");
    const e = ctx.requireEntity();
    const b = z.strictObject({
      metric_definition_id: z.string().max(80).optional(),
      definition: z.strictObject({ name: z.string().trim().min(1).max(200), direction: z.enum(["higher_better", "lower_better", "range", "milestone"]), unit: z.enum(["VND", "ratio", "count", "score_5", "rubric_100"]), numerator: z.string().max(300).nullable().optional(), denominator: z.string().max(300).nullable().optional(), source: z.string().max(100).optional(), cap: dec.nullable(), min_sample: z.number().int().min(1).nullable(), target_lo: dec.nullable().optional(), target_hi: dec.nullable().optional(), zero_actual_score: dec.nullable().optional(), zero_target_penalty_score: dec.nullable().optional() }).optional(),
      target: dec.nullable().optional(),
      cases: z.array(z.strictObject({ label: z.string().max(80), value: dec.nullable(), sample_size: z.number().int().min(0).nullable().optional() })).max(10).optional()
    }).parse(req.body ?? {});
    let def: Record<string, any>;
    if (b.metric_definition_id) {
      const row = (await ctx.q(`SELECT ${DEF_COLS} FROM metric_definitions WHERE id = $1 AND legal_entity_id = $2`, [b.metric_definition_id, e.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      def = { ...row, cap: money(row.cap), target_lo: money(row.target_lo), target_hi: money(row.target_hi), zero_actual_score: money(row.zero_actual_score), zero_target_penalty_score: money(row.zero_target_penalty_score) };
    } else if (b.definition) def = { id: "preview", ...b.definition };
    else throw new DomainError("VALIDATION_FAILED", "Cần metric_definition_id hoặc definition", { fieldErrors: { metric_definition_id: "Bắt buộc một trong hai" } });
    const target = b.target !== undefined ? b.target : def.direction === "range" ? null : def.direction === "milestone" ? "100" : def.unit === "ratio" ? "0.9" : "100";
    const spec = specFromDef({ id: def.id, direction: def.direction, cap: def.cap ?? null, min_sample: def.min_sample ?? null, target_lo: def.target_lo ?? null, target_hi: def.target_hi ?? null, zero_actual_score: def.zero_actual_score ?? null, zero_target_penalty_score: def.zero_target_penalty_score ?? null }, target);
    const checks: { code: string; ok: boolean; message: string }[] = [];
    const proxy = proxyIssues([def.name, def.numerator ?? "", def.denominator ?? "", def.source ?? ""].join(" "));
    checks.push({ code: "NOT_ACTIVITY_PROXY", ok: proxy.length === 0, message: proxy.length ? "Chỉ số dạng tin nhắn/click/giờ online không được dùng làm hiệu quả mặc định" : "Không phải chỉ số hoạt động thô" });
    checks.push({ code: "MISSING_IS_NA", ok: true, message: "Thiếu dữ liệu hiển thị N/A, giữ coverage; không đổi thành 0, không chia lại trọng số" });
    if (def.direction === "higher_better") checks.push({ code: "TARGET_POSITIVE", ok: target !== null && D(target).gt(0), message: "Cao hơn tốt dùng thực tế / mục tiêu khi mục tiêu dương" });
    if (def.direction === "lower_better") checks.push({ code: "ZERO_POLICY", ok: Boolean(def.zero_actual_score), message: def.zero_actual_score ? `Thực tế = 0 được ${def.zero_actual_score} điểm theo chính sách; không chia 0` : "Thiếu chính sách điểm khi thực tế = 0" });
    if (def.direction === "range") checks.push({ code: "RANGE_DEFINED", ok: Boolean(def.target_lo && def.target_hi), message: "KPI theo dải cần cận dưới và cận trên" });
    if (def.unit === "ratio") checks.push({ code: "RATIO_PARTS", ok: Boolean(def.numerator && def.denominator), message: "Tỷ lệ có tử số và mẫu số rõ ràng" });
    checks.push({ code: "CAP", ok: def.cap === null || D(def.cap).gte(100), message: def.cap ? `Điểm bị chặn trần ${def.cap}` : "Không có trần điểm (cân nhắc đặt trần để tránh lệch)" });
    const t = target ?? def.target_hi ?? "1";
    const defaults = [
      { label: "Đạt đúng mục tiêu", value: def.direction === "range" ? def.target_lo ?? "1" : t, sample_size: def.min_sample ?? null },
      { label: "Thực tế = 0", value: "0", sample_size: def.min_sample ?? null },
      { label: "Thiếu dữ liệu", value: null, sample_size: null },
      { label: "Vượt trần", value: dstr(D(t).mul(def.direction === "lower_better" ? "0.2" : "3")), sample_size: def.min_sample ?? null },
      ...(def.min_sample ? [{ label: `Mẫu nhỏ (${def.min_sample - 1} < ${def.min_sample})`, value: t, sample_size: def.min_sample - 1 }] : [])
    ];
    const cases = (b.cases?.length ? b.cases : defaults).map((c) => {
      const r = normalizeMetric(spec, { value: c.value, sample_size: c.sample_size ?? null, missing_reason: c.value === null ? "Không có quan sát" : null, source_status: c.value === null ? "missing" : "fresh" });
      return { label: c.label, value: c.value, sample_size: c.sample_size ?? null, status: r.status, score: rnd(r.score), capped: r.capped, reason: r.reason };
    });
    return sendOk(reply, { definition: { id: def.id, name: def.name, direction: def.direction, unit: def.unit, cap: def.cap ?? null, min_sample: def.min_sample ?? null }, target, ok: checks.every((c) => c.ok), checks, cases }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ---------- S33 scorecard ----------
  app.get("/api/v1/scorecard-templates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("performance.read", "scorecard.manage");
    const e = ctx.requireEntity();
    const defs = await ctx.q(`SELECT ${DEF_COLS} FROM metric_definitions WHERE legal_entity_id = $1`, [e.id]);
    const byId = new Map(defs.map((d) => [d.id, d]));
    const data = TEMPLATES.map((t) => ({ code: t.code, name: t.name, family: t.family, items: t.items.map((i) => ({ ...i, metric: byId.get(i.metric_id) ? defOut(byId.get(i.metric_id)!) : null })), weights_total: dstr(t.items.reduce((s, i) => s.plus(D(i.weight)), D(0))) }));
    const active = defs.filter((d) => d.status === "active").map((d) => defOut(d));
    return sendOk(reply, { templates: data, metrics: active }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/scorecards", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const f = z.object({ period: period.default("2026-11"), unit_id: z.string().max(80).optional(), status: z.string().max(30).optional(), score_status: z.enum(["final", "incomplete", "provisional"]).optional(), q: z.string().trim().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).default(100), sort: z.string().max(40).optional() }).parse(req.query ?? {});
    const vis = await perfVisible(ctx);
    const params: unknown[] = [e.id, f.period];
    let where = "legal_entity_id = $1 AND period = $2";
    if (vis) {
      params.push(vis);
      where += ` AND employment_id = ANY($${params.length})`;
    }
    const heads = await loadHeads(runCtx(ctx), where + " ORDER BY employment_id", params);
    const scored = await scoreCards(runCtx(ctx), heads, ctx.today());
    const people = await peopleOf(ctx, heads.map((h) => h.employment_id));
    let rows = heads.map((h) => {
      const s = scored.get(h.id)!;
      const p = people.get(h.employment_id);
      const missing = s.items.filter((i) => i.status === "missing").map((i) => i.name);
      const provisional = s.items.filter((i) => i.status === "provisional").map((i) => `${i.name}: ${i.reason}`);
      return {
        id: h.id, employment_id: h.employment_id, employee_code: p?.employee_code ?? null, full_name: p?.full_name ?? null, unit_id: p?.unit_id ?? null, unit_name: p?.unit_name ?? null, position_title: p?.position_title ?? null,
        period: h.period, title: h.title, status: h.status, version: Number(h.version), template_code: h.template_code, job_family: h.job_family, acknowledgement_policy: h.acknowledgement_policy, acknowledged_at: iso(h.acknowledged_at),
        weights_total: s.weights_total, weights_ok: s.weights_ok, metrics_count: s.items.length, coverage: s.coverage, observed_subtotal: s.observed_subtotal, final_score: s.final_score, score_status: s.score_status, score_reason: s.score_reason,
        missing_metrics: missing, provisional_metrics: provisional
      };
    });
    const all = rows;
    if (f.unit_id) rows = rows.filter((r) => r.unit_id === f.unit_id || (f.unit_id === "u_sales" && String(r.unit_id).startsWith("u_sales")));
    if (f.status) rows = rows.filter((r) => r.status === f.status);
    if (f.score_status) rows = rows.filter((r) => r.score_status === f.score_status);
    if (f.q) {
      const t = f.q.toLowerCase();
      rows = rows.filter((r) => `${r.employee_code} ${r.full_name}`.toLowerCase().includes(t));
    }
    const sortKey = (f.sort ?? "employee_code").replace(/^-/, "");
    const desc = (f.sort ?? "").startsWith("-");
    if (["employee_code", "final_score", "coverage", "status", "score_status"].includes(sortKey)) {
      rows = [...rows].sort((a, b) => {
        const va = (a as any)[sortKey];
        const vb = (b as any)[sortKey];
        if (va === null && vb === null) return 0;
        if (va === null) return 1;
        if (vb === null) return -1;
        const c = sortKey === "final_score" || sortKey === "coverage" ? Number(va) - Number(vb) : String(va).localeCompare(String(vb));
        return desc ? -c : c;
      });
    }
    const summary = {
      period: f.period,
      total: all.length,
      final_count: all.filter((r) => r.score_status === "final").length,
      incomplete_count: all.filter((r) => r.score_status === "incomplete").length,
      provisional_count: all.filter((r) => r.score_status === "provisional").length,
      /** Tỷ lệ scorecard đủ dữ liệu (final) trên tổng scorecard trong phạm vi; null khi không có scorecard. */
      complete_ratio: all.length ? rnd(dstr(D(all.filter((r) => r.score_status === "final").length).div(all.length)), 4) : null,
      /** Độ phủ trọng số trung bình (coverage) */
      avg_coverage: all.length ? rnd(dstr(all.reduce((s, r) => s.plus(D(r.coverage)), D(0)).div(all.length)), 4) : null,
      unacknowledged: all.filter((r) => r.acknowledgement_policy === "required" && !r.acknowledged_at && ["active", "frozen", "reviewed_final"].includes(r.status)).length
    };
    const pg = pageOf(rows, f.cursor, f.limit, `${e.id}:${JSON.stringify({ ...f, cursor: undefined, limit: undefined })}`);
    return reply.send({ data: { items: pg.items, summary }, page: pg.page, meta: ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: summary.incomplete_count + summary.provisional_count > 0 ? "partial" : "complete", definition_version: "kpi-v1", missing_reasons: summary.total ? undefined : { scorecards: "Chưa có scorecard trong kỳ và phạm vi đang chọn" } }) });
  });

  app.get("/api/v1/scorecards/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const s = await loadScorecard(ctx, id);
    const people = await peopleOf(ctx, [s.head.employment_id]);
    const approvals = await ctx.q<ApprovalRow & { decided_by: string | null; decided_at: string | null; decision: string | null }>(
      `SELECT a.id, a.kind, a.subject_type, a.subject_id, a.subject_hash, a.title, a.summary, a.state, a.requested_by, a.assignee_role, a.created_at, a.due_at, d.decided_by, d.decided_at, d.decision
         FROM approval_requests a LEFT JOIN approval_decisions d ON d.request_id = a.id
        WHERE (a.subject_type = 'scorecard' AND a.subject_id = $1) OR (a.subject_type = 'target_change_request' AND a.subject_id IN (SELECT id FROM target_change_requests WHERE scorecard_id = $1))
        ORDER BY a.created_at`,
      [id]
    );
    const changes = await ctx.q("SELECT id, scorecard_metric_id, metric_definition_id, current_target::text, proposed_target::text, effective_from, reason, state, approval_id, new_scorecard_metric_id, requested_by, created_at, decided_at, version FROM target_change_requests WHERE scorecard_id = $1 ORDER BY created_at DESC", [id]);
    const users = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set([...approvals.map((a) => a.requested_by), ...approvals.map((a) => a.decided_by).filter(Boolean), s.head.created_by, s.head.activated_by, s.head.finalized_by].filter(Boolean) as string[])]]);
    const uname = new Map(users.rows.map((u) => [u.id, u.name]));
    const bonus = await ctx.q("SELECT id, state, amount::text, created_at FROM earning_events WHERE employment_id = $1 AND period = $2 AND code = 'BONUS_KPI'", [s.head.employment_id, s.head.period]);
    const redacted: string[] = [];
    const canComp = ctx.canSeeField("comp");
    if (!canComp && bonus.length) redacted.push("bonus.amount");
    const history = s.history.map((m) => ({ id: m.id, metric_definition_id: m.metric_definition_id, name: m.name, weight: dstr(D(m.weight)), target: money(m.target), effective_from: dateStr(m.effective_from), effective_to: dateStr(m.effective_to), change_request_id: m.change_request_id }));
    const pendingScApproval = approvals.find((a) => a.kind === "scorecard" && a.state === "pending");
    const p = people.get(s.head.employment_id);
    const data = {
      ...scoredOut(s),
      employee: p ? { employment_id: p.employment_id, employee_code: p.employee_code, full_name: p.full_name, unit_name: p.unit_name, position_title: p.position_title } : null,
      subject_hash: s.head.status === "draft" || s.head.status === "reviewed" ? scorecardHash({ id: s.head.id, employment_id: s.head.employment_id, period: s.head.period, effective_from: dateStr(s.head.effective_from)! }, s.history.filter((m) => !m.effective_to).map((m) => ({ id: m.id, metric_definition_id: m.metric_definition_id, weight: m.weight, target: m.target, normalization: m.normalization }))) : null,
      created_by_name: uname.get(s.head.created_by) ?? s.head.created_by,
      activated_by_name: s.head.activated_by ? uname.get(s.head.activated_by) ?? s.head.activated_by : null,
      finalized_by_name: s.head.finalized_by ? uname.get(s.head.finalized_by) ?? s.head.finalized_by : null,
      approvals: approvals.map((a) => ({ id: a.id, kind: a.kind, title: a.title, summary: a.summary, state: a.state, subject_hash: a.subject_hash, requested_by_name: uname.get(a.requested_by) ?? a.requested_by, assignee_role: a.assignee_role, created_at: iso(a.created_at), due_at: iso(a.due_at), decided_by_name: a.decided_by ? uname.get(a.decided_by) ?? a.decided_by : null, decided_at: iso(a.decided_at), decision: a.decision })),
      pending_approval_id: pendingScApproval?.id ?? null,
      target_changes: changes.map((c) => ({ ...c, current_target: money(c.current_target), proposed_target: money(c.proposed_target), effective_from: dateStr(c.effective_from), created_at: iso(c.created_at), decided_at: iso(c.decided_at), requested_by_name: uname.get(c.requested_by) ?? c.requested_by })),
      metric_history: history,
      bonus: bonus.map((x) => ({ id: x.id, state: x.state, amount: canComp ? money(x.amount) : null, created_at: iso(x.created_at) })),
      is_self: ctx.scope.employment_id === s.head.employment_id
    };
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), version: Number(s.head.version), redacted_fields: redacted, completeness: s.score_status === "final" ? "complete" : "partial", missing_reasons: Object.fromEntries(s.items.filter((i) => i.status !== "scored").map((i) => [i.code, i.reason ?? "Chưa đủ dữ liệu"])) }));
  });

  const metricInput = z.strictObject({ metric_definition_id: z.string().max(80), weight: dec, target: dec.nullable(), note: z.string().trim().max(300).nullable().optional() });

  app.post("/api/v1/scorecards", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards", async () => {
      const ctx = req.ctx;
      ctx.require("scorecard.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: z.string().max(80), period, template_code: z.string().max(30).optional(), metrics: z.array(metricInput).min(1).max(10).optional(), effective_from: date, acknowledgement_policy: z.enum(["required", "optional"]).default("required"), title: z.string().trim().max(200).optional() }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      if (b.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự giao KPI cho chính mình; cần quản lý cấp trên hoặc HR");
      const tpl = b.template_code ? TEMPLATES.find((t) => t.code === b.template_code) : null;
      if (b.template_code && !tpl) throw new DomainError("VALIDATION_FAILED", "Bộ mẫu không tồn tại", { fieldErrors: { template_code: "Không hợp lệ" } });
      const items = b.metrics ?? tpl?.items.map((i) => ({ metric_definition_id: i.metric_id, weight: i.weight, target: i.target, note: i.note })) ?? [];
      if (!items.length) throw new DomainError("VALIDATION_FAILED", "Cần chọn bộ mẫu hoặc danh sách KPI", { fieldErrors: { metrics: "Bắt buộc" } });
      if (new Set(items.map((i) => i.metric_definition_id)).size !== items.length) throw new DomainError("VALIDATION_FAILED", "Một KPI chỉ xuất hiện một lần trong scorecard", { fieldErrors: { metrics: "Trùng KPI" } });
      const pr = periodRange(b.period);
      if (b.effective_from < pr.from || b.effective_from > pr.to) throw new DomainError("VALIDATION_FAILED", "Ngày hiệu lực phải nằm trong kỳ", { fieldErrors: { effective_from: `Trong ${pr.from} đến ${pr.to}` } });
      const defs = await ctx.q<{ id: string; status: string; direction: string; target_lo: string | null; target_hi: string | null }>("SELECT id, status, direction, target_lo::text, target_hi::text FROM metric_definitions WHERE legal_entity_id = $1 AND id = ANY($2)", [e.id, items.map((i) => i.metric_definition_id)]);
      const dm = new Map(defs.map((d) => [d.id, d]));
      const bad = items.filter((i) => dm.get(i.metric_definition_id)?.status !== "active");
      if (bad.length) throw new DomainError("VALIDATION_FAILED", "Chỉ giao KPI đã duyệt (đang hiệu lực)", { fieldErrors: { metrics: bad.map((x) => x.metric_definition_id).join(", ") } });
      const exist = await ctx.q("SELECT id FROM scorecards WHERE legal_entity_id = $1 AND employment_id = $2 AND period = $3 AND status <> 'closed'", [e.id, b.employment_id, b.period]);
      if (exist.length) throw new DomainError("CONFLICT", "Nhân sự đã có scorecard cho kỳ này", { context: { scorecard_id: exist[0].id } });
      const people = await peopleOf(ctx, [b.employment_id]);
      const p = people.get(b.employment_id);
      const id = newId("sc");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO scorecards (id, tenant_id, legal_entity_id, employment_id, period, title, status, effective_from, acknowledgement_policy, bonus_eligible, created_by, created_at, version, template_code, job_family, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,false,$9,$10,1,$11,$12,$10)`,
          [id, ctx.tenant.id, e.id, b.employment_id, b.period, b.title ?? `Scorecard ${b.period} · ${tpl?.name ?? "tuỳ chỉnh"}`, b.effective_from, b.acknowledgement_policy, ctx.user.id, now, tpl?.code ?? null, tpl?.family ?? p?.job_family ?? null]
        );
        let i = 0;
        for (const m of items) {
          i++;
          await q.query("INSERT INTO scorecard_metrics (id, tenant_id, scorecard_id, metric_definition_id, weight, target, normalization, effective_from, note, sort_order) VALUES ($1,$2,$3,$4,$5,$6,'definition',$7,$8,$9)", [newId("scm"), ctx.tenant.id, id, m.metric_definition_id, m.weight, m.target, b.effective_from, m.note ?? null, i]);
        }
        await ctx.audit(q, { action: "scorecard.create", object_type: "scorecard", object_id: id, summary: `Giao scorecard ${b.period} cho ${p?.employee_code ?? b.employment_id} (nháp)`, after: { weights: items.map((x) => x.weight), template: tpl?.code ?? null } });
      });
      const s = await loadScorecard(ctx, id);
      const issues = validationIssues(s.items.map((x) => ({ weight: x.weight, target: x.target, direction: x.direction })));
      return { status: 201, body: { data: { ...scoredOut(s), validation_issues: issues }, meta: ctx.meta({ warnings: issues }) } };
    }, { required: true })
  );

  /** Mô phỏng điểm (không ghi dữ liệu). */
  app.post("/api/v1/scorecards/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("performance.read", "scorecard.manage", "self.portal");
    const e = ctx.requireEntity();
    const b = z.strictObject({ metrics: z.array(z.strictObject({ metric_definition_id: z.string().max(80), weight: dec, target: dec.nullable(), actual: dec.nullable(), sample_size: z.number().int().min(0).nullable().optional() })).min(1).max(10) }).parse(req.body ?? {});
    const defs = await ctx.q<{ id: string; name: string; direction: MetricSpec["direction"]; cap: string | null; min_sample: number | null; target_lo: string | null; target_hi: string | null; zero_actual_score: string | null; zero_target_penalty_score: string | null }>("SELECT id, name, direction, cap::text, min_sample, target_lo::text, target_hi::text, zero_actual_score::text, zero_target_penalty_score::text FROM metric_definitions WHERE legal_entity_id = $1 AND id = ANY($2)", [e.id, b.metrics.map((m) => m.metric_definition_id)]);
    const dm = new Map(defs.map((d) => [d.id, { ...d, cap: money(d.cap), target_lo: money(d.target_lo), target_hi: money(d.target_hi), zero_actual_score: money(d.zero_actual_score), zero_target_penalty_score: money(d.zero_target_penalty_score) }]));
    const missingDef = b.metrics.find((m) => !dm.get(m.metric_definition_id));
    if (missingDef) throw new DomainError("VALIDATION_FAILED", "KPI không tồn tại", { fieldErrors: { metric_definition_id: missingDef.metric_definition_id } });
    const res = scoreScorecard(b.metrics.map((m) => ({ metric: specFromDef(dm.get(m.metric_definition_id)!, m.target), weight: m.weight, observation: { value: m.actual, sample_size: m.sample_size ?? null, source_status: m.actual === null ? "missing" : "fresh", missing_reason: m.actual === null ? "Giả định thiếu dữ liệu" : null } })));
    const w = validateWeights(b.metrics.map((m) => m.weight));
    return sendOk(reply, { weights_total: w.total, weights_ok: w.ok, weights_message: w.message, coverage: res.coverage, observed_subtotal: rnd(res.observed_subtotal), final_score: rnd(res.final_score), status: res.status, reason: res.reason, items: res.items.map((i, k) => ({ metric_definition_id: b.metrics[k].metric_definition_id, name: dm.get(b.metrics[k].metric_definition_id)!.name, status: i.status, score: rnd(i.score), contribution: rnd(i.contribution), capped: i.capped, reason: i.reason, weight: i.weight })) }, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Mô phỏng, không ghi dữ liệu và không phải điểm chính thức"] }));
  });

  app.post("/api/v1/scorecards/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("scorecard.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const s = await loadScorecard(ctx, id);
      assertVersion(s.head.version, b.expected_version, "Scorecard");
      if (s.head.status !== "draft") throw new DomainError("CONFLICT", "Chỉ gửi duyệt scorecard nháp");
      const issues = validationIssues(s.items.map((x) => ({ weight: x.weight, target: x.target, direction: x.direction })));
      if (issues.length) throw new DomainError("VALIDATION_FAILED", issues[0], { fieldErrors: { weights: issues[0] }, context: { weights_total: s.weights_total } });
      const pending = await ctx.q("SELECT id FROM approval_requests WHERE kind = 'scorecard' AND subject_id = $1 AND state = 'pending'", [id]);
      if (pending.length) throw new DomainError("CONFLICT", "Scorecard đang chờ duyệt", { context: { approval_id: pending[0].id } });
      const people = await peopleOf(ctx, [s.head.employment_id]);
      const hash = scorecardHash({ id, employment_id: s.head.employment_id, period: s.head.period, effective_from: dateStr(s.head.effective_from)! }, s.history.filter((m) => !m.effective_to).map((m) => ({ id: m.id, metric_definition_id: m.metric_definition_id, weight: m.weight, target: m.target, normalization: m.normalization })));
      const assignee = ctx.roles.includes("manager") ? "hr_ops" : "manager";
      const aprId = await ctx.tx(async (q) => {
        const a = await createApproval(ctx, q, { kind: "scorecard", subject_type: "scorecard", subject_id: id, subject_version: Number(s.head.version), subject_hash: hash, title: `Duyệt scorecard ${s.head.period} · ${people.get(s.head.employment_id)?.employee_code ?? ""}`, summary: `${s.items.length} KPI, tổng trọng số ${dstr(D(s.weights_total).mul(100))}%${b.note ? ` · ${b.note}` : ""}`, requested_for_employment_id: s.head.employment_id, assignee_role: assignee, due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "scorecard.submit", object_type: "scorecard", object_id: id, summary: "Gửi duyệt scorecard", reason: b.note ?? null });
        return a;
      });
      return { status: 200, body: { data: { scorecard_id: id, approval_id: aprId, subject_hash: hash, state: "pending" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/scorecards/:id/activate", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/activate", async () => {
      const ctx = req.ctx;
      ctx.requireAny("scorecard.manage", "performance.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), effective_from: date, acknowledgement_policy: z.enum(["required", "optional"]) }).parse(req.body ?? {});
      const s = await loadScorecard(ctx, id);
      assertVersion(s.head.version, b.expected_version, "Scorecard");
      // T086: tổng trọng số khác 100% chặn kích hoạt, không tự chia lại
      if (!s.weights_ok) throw new DomainError("VALIDATION_FAILED", s.weights_message ?? "Tổng trọng số phải bằng 100%", { fieldErrors: { weights: s.weights_message ?? "Tổng trọng số phải bằng 100%" }, context: { weights_total: s.weights_total } });
      const issues = validationIssues(s.items.map((x) => ({ weight: x.weight, target: x.target, direction: x.direction })));
      if (issues.length) throw new DomainError("VALIDATION_FAILED", issues[0], { fieldErrors: { metrics: issues[0] } });
      const pr = periodRange(s.head.period);
      if (b.effective_from < pr.from || b.effective_from > pr.to) throw new DomainError("VALIDATION_FAILED", "Ngày hiệu lực phải nằm trong kỳ", { fieldErrors: { effective_from: `Trong ${pr.from} đến ${pr.to}` } });
      const today = ctx.today();
      const grace = new Date(Date.parse(`${pr.from}T00:00:00Z`) + 5 * 86_400_000).toISOString().slice(0, 10);
      if (b.effective_from < today && !(b.effective_from === pr.from && today <= grace)) throw new DomainError("VALIDATION_FAILED", "Không kích hoạt hồi tố: ngày hiệu lực phải từ hôm nay (hoặc ngày đầu kỳ trong 5 ngày đầu kỳ)", { fieldErrors: { effective_from: `Từ ${today}` } });
      if (s.head.status !== "reviewed") throw new DomainError("CONFLICT", s.head.status === "draft" ? "Scorecard chưa được duyệt; gửi duyệt trước khi kích hoạt" : `Không kích hoạt được từ trạng thái ${s.head.status}`, { context: { status: s.head.status } });
      assertTransition("scorecard", s.head.status, "active");
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE scorecards SET status = 'active', effective_from = $2, acknowledgement_policy = $3, acknowledged_at = NULL, acknowledged_by = NULL, activated_by = $4, activated_at = $5, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $6 RETURNING version", [id, b.effective_from, b.acknowledgement_policy, ctx.user.id, ctx.nowIso(), b.expected_version]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Scorecard đã thay đổi", { currentVersion: Number(s.head.version) });
        await q.query("UPDATE scorecard_metrics SET effective_from = $2 WHERE scorecard_id = $1 AND effective_to IS NULL AND change_request_id IS NULL", [id, b.effective_from]);
        await ctx.audit(q, { action: "scorecard.activate", object_type: "scorecard", object_id: id, summary: `Kích hoạt scorecard từ ${b.effective_from}, xác nhận nhân viên: ${b.acknowledgement_policy === "required" ? "bắt buộc" : "không bắt buộc"}` });
        await ctx.outbox(q, { aggregate_type: "scorecard", aggregate_id: id, aggregate_version: Number(s.head.version) + 1, type: "ScorecardActivated", payload: { scorecard_id: id, employment_id: s.head.employment_id, period: s.head.period } });
      });
      const s2 = await loadScorecard(ctx, id);
      return { status: 200, body: { data: scoredOut(s2), meta: ctx.meta({ version: Number(s2.head.version) }) } };
    }, { required: true })
  );

  app.post("/api/v1/scorecards/:id/acknowledge", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/acknowledge", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), comment: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const s = await loadScorecard(ctx, id);
      if (s.head.employment_id !== ctx.scope.employment_id) throw new DomainError("NOT_FOUND");
      assertVersion(s.head.version, b.expected_version, "Scorecard");
      if (s.head.status !== "active") throw new DomainError("CONFLICT", "Chỉ xác nhận scorecard đang hiệu lực");
      if (s.head.acknowledged_at) throw new DomainError("CONFLICT", "Bạn đã xác nhận scorecard này");
      await ctx.tx(async (q) => {
        await q.query("UPDATE scorecards SET acknowledged_at = $2, acknowledged_by = $3, updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso(), ctx.user.id]);
        if (b.comment) await q.query("INSERT INTO performance_comments (id, tenant_id, legal_entity_id, employment_id, scorecard_id, kind, author_user_id, author_name, author_role, body, created_at) VALUES ($1,$2,$3,$4,$5,'comment',$6,$7,'employee',$8,$9)", [newId("pcm"), ctx.tenant.id, ctx.entity!.id, s.head.employment_id, id, ctx.user.id, ctx.user.name, b.comment, ctx.nowIso()]);
        await ctx.audit(q, { action: "scorecard.acknowledge", object_type: "scorecard", object_id: id, summary: "Nhân viên xác nhận bộ mục tiêu (xác nhận đã đọc, không từ bỏ quyền phản hồi)" });
      });
      const s2 = await loadScorecard(ctx, id);
      return { status: 200, body: { data: scoredOut(s2), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/scorecards/:id/freeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/freeze", async () => {
      const ctx = req.ctx;
      ctx.requireAny("scorecard.manage", "performance.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const s = await loadScorecard(ctx, id);
      assertVersion(s.head.version, b.expected_version, "Scorecard");
      if (periodRange(s.head.period).to >= ctx.today()) throw new DomainError("CONFLICT", "Kỳ chưa kết thúc; chỉ chốt số liệu sau ngày cuối kỳ");
      assertTransition("scorecard", s.head.status, "frozen");
      await ctx.tx(async (q) => {
        await q.query("UPDATE scorecards SET status = 'frozen', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await rescore(ctx, q, id);
        await ctx.audit(q, { action: "scorecard.freeze", object_type: "scorecard", object_id: id, summary: "Chốt số liệu scorecard sau kỳ" });
      });
      const s2 = await loadScorecard(ctx, id);
      return { status: 200, body: { data: scoredOut(s2), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chốt điểm cuối: chỉ khi đủ coverage và không có KPI tạm tính (SCORE_INCOMPLETE). */
  app.post("/api/v1/scorecards/:id/finalize", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/finalize", async () => {
      const ctx = req.ctx;
      ctx.require("performance.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const s = await loadScorecard(ctx, id);
      assertVersion(s.head.version, b.expected_version, "Scorecard");
      if (s.score_status !== "final") throw new DomainError("SCORE_INCOMPLETE", s.score_reason ?? "KPI chưa đủ dữ liệu; điểm cuối để trống", { context: { coverage: s.coverage, observed_subtotal: s.observed_subtotal, score_status: s.score_status } });
      assertTransition("scorecard", s.head.status, "reviewed_final");
      await ctx.tx(async (q) => {
        await q.query("UPDATE scorecards SET status = 'reviewed_final', finalized_by = $2, finalized_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [id, ctx.user.id, ctx.nowIso()]);
        await rescore(ctx, q, id);
        await ctx.audit(q, { action: "scorecard.finalize", object_type: "scorecard", object_id: id, summary: `Chốt điểm cuối ${s.final_score}`, reason: b.reason ?? null });
        await ctx.outbox(q, { aggregate_type: "scorecard", aggregate_id: id, type: "ScorecardFinalized", payload: { scorecard_id: id, period: s.head.period } });
      });
      const s2 = await loadScorecard(ctx, id);
      return { status: 200, body: { data: scoredOut(s2), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đổi mục tiêu giữa kỳ: hồi tố bị chặn; hợp lệ → tạo yêu cầu hiệu lực tương lai + approval target_change, giữ bản cũ (T092). */
  app.post("/api/v1/scorecards/:id/target-changes", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/target-changes", async () => {
      const ctx = req.ctx;
      ctx.require("scorecard.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ scorecard_metric_id: z.string().max(80), proposed_target: dec, effective_from: date, reason: z.string().trim().min(10, "Lý do tối thiểu 10 ký tự").max(1000), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const s = await loadScorecard(ctx, id);
      assertVersion(s.head.version, b.expected_version, "Scorecard");
      if (s.head.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự đổi mục tiêu của chính mình");
      if (!["active", "reviewed"].includes(s.head.status)) throw new DomainError("PERIOD_LOCKED", "Scorecard đã chốt số liệu; không đổi mục tiêu kỳ này (tạo mục tiêu cho kỳ sau)", { context: { status: s.head.status } });
      const pr = periodRange(s.head.period);
      const chk = targetChangeAllowed(b.effective_from, ctx.today(), pr.from);
      if (!chk.ok) throw new DomainError("VALIDATION_FAILED", chk.reason ?? "Không đổi mục tiêu hồi tố", { fieldErrors: { effective_from: chk.reason ?? "Không hợp lệ" }, context: { earliest_effective_from: ctx.today() } });
      if (b.effective_from > pr.to) throw new DomainError("VALIDATION_FAILED", "Ngày hiệu lực sau kỳ; giao mục tiêu trong scorecard kỳ sau", { fieldErrors: { effective_from: `Không quá ${pr.to}` } });
      const item = s.items.find((i) => i.scorecard_metric_id === b.scorecard_metric_id);
      if (!item) throw new DomainError("NOT_FOUND", "KPI không thuộc scorecard này");
      if (item.direction === "range") throw new DomainError("VALIDATION_FAILED", "KPI theo dải đổi qua định nghĩa KPI, không qua mục tiêu cá nhân");
      const pend = await ctx.q("SELECT id FROM target_change_requests WHERE scorecard_metric_id = $1 AND state = 'pending'", [b.scorecard_metric_id]);
      if (pend.length) throw new DomainError("CONFLICT", "KPI này đã có đề xuất đổi mục tiêu đang chờ duyệt", { context: { change_request_id: pend[0].id } });
      const tid = newId("tcr");
      const hash = targetChangeHash({ id: tid, scorecard_metric_id: b.scorecard_metric_id, proposed_target: b.proposed_target, effective_from: b.effective_from });
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx(async (q) => {
        const aprId = await createApproval(ctx, q, { kind: "target_change", subject_type: "target_change_request", subject_id: tid, subject_hash: hash, title: `Đổi mục tiêu ${item.name} từ ${b.effective_from}`, summary: `${item.target ?? "N/A"} → ${b.proposed_target}, hiệu lực tương lai`, requested_for_employment_id: s.head.employment_id, assignee_role: ctx.roles.includes("manager") ? "hr_ops" : "manager", due_at: new Date(ctx.now().getTime() + 5 * 86_400_000).toISOString() });
        await q.query("INSERT INTO target_change_requests (id, tenant_id, legal_entity_id, scorecard_id, scorecard_metric_id, metric_definition_id, employment_id, current_target, proposed_target, effective_from, reason, state, approval_id, requested_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12,$13,$14,1)", [tid, ctx.tenant.id, ctx.entity!.id, id, b.scorecard_metric_id, item.metric_definition_id, s.head.employment_id, item.target, b.proposed_target, b.effective_from, b.reason, aprId, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "scorecard.target_change_request", object_type: "scorecard", object_id: id, summary: `Đề xuất đổi mục tiêu ${item.code}: ${item.target ?? "N/A"} → ${b.proposed_target} từ ${b.effective_from}`, reason: b.reason });
        return { change_request_id: tid, approval_id: aprId, subject_hash: hash, state: "pending", effective_from: b.effective_from, current_target: item.target, proposed_target: b.proposed_target };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- quan sát số liệu (MetricObservationCreate) ----------
  const obsBody = z.strictObject({
    scorecard_metric_id: z.string().max(80),
    scorecard_version: z.number().int().min(1),
    value: dec.nullable(),
    numerator: dec.nullable().optional(),
    denominator: dec.nullable().optional(),
    sample_size: z.number().int().min(0).nullable().optional(),
    source: z.string().trim().min(2).max(60),
    source_ref: z.string().trim().min(2).max(120),
    source_snapshot_id: z.string().trim().max(120).nullable().optional(),
    window_from: date,
    window_to: date,
    source_status: z.enum(["fresh", "stale", "missing", "disputed"]),
    missing_reason: z.string().trim().max(500).nullable().optional(),
    reason: z.string().trim().max(500).optional()
  });

  async function ingest(ctx: Ctx, b: z.infer<typeof obsBody>) {
    const e = ctx.requireEntity();
    const sm = (await ctx.q<{ id: string; scorecard_id: string; employment_id: string; period: string; version: number; status: string }>("SELECT sm.id, sm.scorecard_id, s.employment_id, s.period, s.version, s.status FROM scorecard_metrics sm JOIN scorecards s ON s.id = sm.scorecard_id WHERE sm.id = $1 AND s.legal_entity_id = $2", [b.scorecard_metric_id, e.id]))[0];
    if (!sm) throw new DomainError("NOT_FOUND");
    await ctx.assertEmploymentVisible(sm.employment_id);
    assertVersion(sm.version, b.scorecard_version, "Scorecard");
    if (["reviewed_final", "closed"].includes(sm.status)) throw new DomainError("PERIOD_LOCKED", "Scorecard đã chốt điểm cuối; số liệu mới cần quy trình điều chỉnh riêng");
    const pr = periodRange(sm.period);
    if (b.window_from > b.window_to || b.window_from < pr.from || b.window_to > pr.to) throw new DomainError("VALIDATION_FAILED", "Cửa sổ đo phải nằm trong kỳ", { fieldErrors: { window_from: `Trong ${pr.from} đến ${pr.to}` } });
    if (b.value === null && (b.source_status !== "missing" || !b.missing_reason)) throw new DomainError("VALIDATION_FAILED", "Giá trị trống phải có trạng thái missing và lý do (không thay bằng 0)", { fieldErrors: { missing_reason: "Bắt buộc khi thiếu dữ liệu" } });
    if (b.value !== null && b.source_status === "missing") throw new DomainError("VALIDATION_FAILED", "Có giá trị thì không đánh dấu missing", { fieldErrors: { source_status: "Không hợp lệ" } });
    const sourceKey = `${b.source}:${b.source_ref}:${b.window_from}:${b.window_to}:${b.scorecard_metric_id}`;
    const prev = (await ctx.q<{ id: string; value: string | null; numerator: string | null; denominator: string | null; sample_size: number | null; source_status: string; revision: number }>("SELECT id, value::text, numerator::text, denominator::text, sample_size, source_status, revision FROM metric_observations WHERE source_key = $1 ORDER BY revision DESC LIMIT 1", [sourceKey]))[0];
    const same = (a: string | null | undefined, c: string | null | undefined) => (a === null || a === undefined ? null : dstr(D(a))) === (c === null || c === undefined ? null : dstr(D(c)));
    if (prev && same(prev.value, b.value) && same(prev.numerator, b.numerator) && same(prev.denominator, b.denominator) && (prev.sample_size ?? null) === (b.sample_size ?? null) && prev.source_status === b.source_status) {
      return { deduplicated: true, observation_id: prev.id, revision: Number(prev.revision), source_key: sourceKey, scorecard_id: sm.scorecard_id };
    }
    if (prev && !b.reason) throw new DomainError("VALIDATION_FAILED", "Cùng nguồn và cửa sổ đã có số liệu khác; ghi lý do để tạo bản sửa (giữ lịch sử)", { fieldErrors: { reason: "Bắt buộc khi sửa số liệu" }, context: { existing_observation_id: prev.id } });
    const oid = newId("obs");
    const revision = prev ? Number(prev.revision) + 1 : 1;
    await ctx.tx(async (q) => {
      await q.query(
        `INSERT INTO metric_observations (id, tenant_id, scorecard_metric_id, value, numerator, denominator, sample_size, source_snapshot_id, source_key, window_from, window_to, source_status, missing_reason, revision, recorded_by, created_at, source, source_ref, revision_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [oid, ctx.tenant.id, b.scorecard_metric_id, b.value, b.numerator ?? null, b.denominator ?? null, b.sample_size ?? null, b.source_snapshot_id ?? null, sourceKey, b.window_from, b.window_to, b.source_status, b.missing_reason ?? null, revision, ctx.user.id, ctx.nowIso(), b.source, b.source_ref, b.reason ?? null]
      );
      await rescore(ctx, q, sm.scorecard_id);
      await ctx.audit(q, { action: "metric_observation.record", object_type: "scorecard", object_id: sm.scorecard_id, summary: `Ghi quan sát ${b.source} (${b.window_from} đến ${b.window_to}) bản ${revision}`, reason: b.reason ?? null });
    });
    return { deduplicated: false, observation_id: oid, revision, source_key: sourceKey, scorecard_id: sm.scorecard_id };
  }

  app.post("/api/v1/metric-observations", async (req, reply) =>
    withIdempotency(req, reply, "POST /metric-observations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("performance.manage", "scorecard.manage");
      const b = obsBody.parse(req.body ?? {});
      const r = await ingest(ctx, b);
      return { status: r.deduplicated ? 200 : 201, body: { data: r, meta: ctx.meta({ warnings: r.deduplicated ? ["Cùng nguồn và cửa sổ đo đã có bản ghi giống hệt; không tạo trùng"] : [] }) } };
    }, { required: true })
  );

  /** Đồng bộ nguồn: đọc snapshot mới nhất của connector; giống bản đã có → khử trùng, không tạo bản ghi mới. */
  app.post("/api/v1/scorecards/:id/sync-sources", async (req, reply) =>
    withIdempotency(req, reply, "POST /scorecards/:id/sync-sources", async () => {
      const ctx = req.ctx;
      ctx.requireAny("performance.manage", "scorecard.manage");
      const { id } = req.params as { id: string };
      const s = await loadScorecard(ctx, id);
      const cons = await ctx.q<{ kind: string; name: string; status: string; verified: boolean; last_sync_at: string | null }>("SELECT kind, name, status, verified, last_sync_at FROM connectors WHERE legal_entity_id = $1 AND kind IN ('crm','lms')", [ctx.entity!.id]);
      const crm = cons.find((c) => c.kind === "crm");
      const results: { metric: string; source: string; outcome: string; observation_id: string | null }[] = [];
      let created = 0;
      let deduplicated = 0;
      for (const it of s.items) {
        const o = it.observation;
        const isCrm = it.source.startsWith("CRM");
        if (!isCrm) { results.push({ metric: it.name, source: it.source, outcome: "Nguồn này chưa có connector đồng bộ tự động; giữ nguyên quan sát hiện có", observation_id: o?.id ?? null }); continue; }
        if (!crm || crm.status !== "healthy") { results.push({ metric: it.name, source: it.source, outcome: "Connector CRM không sẵn sàng; không thay đổi dữ liệu", observation_id: o?.id ?? null }); continue; }
        if (!o || o.value === null || !o.source_ref) { results.push({ metric: it.name, source: it.source, outcome: "Snapshot CRM chưa có số liệu cho KPI này; giữ N/A", observation_id: null }); continue; }
        const r = await ingest(ctx, { scorecard_metric_id: it.scorecard_metric_id, scorecard_version: Number(s.head.version), value: o.value, numerator: o.numerator, denominator: o.denominator, sample_size: o.sample_size, source: o.source ?? it.source, source_ref: o.source_ref, source_snapshot_id: o.source_snapshot_id, window_from: o.window_from!, window_to: o.window_to!, source_status: o.source_status });
        if (r.deduplicated) deduplicated++; else created++;
        results.push({ metric: it.name, source: it.source, outcome: r.deduplicated ? "Không có dữ liệu mới so với snapshot đã lưu (đã khử trùng)" : "Đã ghi quan sát mới", observation_id: r.observation_id });
      }
      return { status: 200, body: { data: { scorecard_id: id, created, deduplicated, connector: crm ? { name: crm.name, status: crm.status, verified: crm.verified, last_sync_at: iso(crm.last_sync_at) } : null, results }, meta: ctx.meta({ as_of: crm?.last_sync_at ? iso(crm.last_sync_at) : null }) } };
    }, { required: true })
  );

  // ---------- đề xuất thưởng KPI (chỉ từ scorecard final) ----------
  app.post("/api/v1/kpi-bonus-proposals", async (req, reply) =>
    withIdempotency(req, reply, "POST /kpi-bonus-proposals", async () => {
      const ctx = req.ctx;
      ctx.require("variable_pay.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ period }).parse(req.body ?? {});
      const scheme = (await ctx.q<{ id: string; rules: { threshold?: string }; cap: string | null }>("SELECT id, rules, cap::text FROM variable_pay_schemes WHERE legal_entity_id = $1 AND kind = 'kpi_bonus' AND status = 'active' ORDER BY revision DESC LIMIT 1", [e.id]))[0];
      if (!scheme) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có quy chế thưởng KPI đang hiệu lực");
      const threshold = D(scheme.rules?.threshold ?? "90");
      const vis = await ctx.visibleEmploymentIds();
      const params: unknown[] = [e.id, b.period];
      let where = "legal_entity_id = $1 AND period = $2";
      if (vis) { params.push(vis); where += ` AND employment_id = ANY($${params.length})`; }
      const heads = await loadHeads(runCtx(ctx), where, params);
      const scored = await scoreCards(runCtx(ctx), heads, ctx.today());
      const people = await peopleOf(ctx, heads.map((h) => h.employment_id));
      const created: { employment_id: string; employee_code: string | null; final_score: string | null; amount: string | null; earning_event_id: string }[] = [];
      const existing: { employment_id: string; employee_code: string | null; earning_event_id: string }[] = [];
      const skipped: { employment_id: string; employee_code: string | null; reason: string; score_status: string; coverage: string }[] = [];
      const canComp = ctx.canSeeField("comp");
      await ctx.tx(async (q) => {
        for (const h of heads) {
          const s = scored.get(h.id)!;
          const code = people.get(h.employment_id)?.employee_code ?? null;
          if (s.score_status !== "final") { skipped.push({ employment_id: h.employment_id, employee_code: code, reason: s.score_status === "provisional" ? "Điểm tạm tính (mẫu nhỏ, nguồn cũ hoặc đang phản biện); không tạo đề xuất thưởng" : `Thiếu nguồn: ${s.score_reason ?? "chưa đủ dữ liệu"}`, score_status: s.score_status, coverage: s.coverage }); continue; }
          if (h.status !== "reviewed_final") { skipped.push({ employment_id: h.employment_id, employee_code: code, reason: "Scorecard chưa được HR chốt điểm cuối", score_status: s.score_status, coverage: s.coverage }); continue; }
          if (D(s.final_score!).lt(threshold)) { skipped.push({ employment_id: h.employment_id, employee_code: code, reason: `Điểm ${s.final_score} dưới ngưỡng ${dstr(threshold)} của quy chế`, score_status: s.score_status, coverage: s.coverage }); continue; }
          const tier = BONUS_TIERS.find((t) => D(s.final_score!).gte(t.min))!;
          const amount = scheme.cap && D(tier.amount).gt(scheme.cap) ? scheme.cap : tier.amount;
          const sourceRef = `scorecard:${code}:${b.period}`;
          const eid = newId("ee");
          const ins = await q.query<{ id: string }>(
            `INSERT INTO earning_events (id, tenant_id, employment_id, scheme_id, period, code, label, category, source_ref, amount, currency, state, taxable, insurable, attribution_version, created_at, version)
             VALUES ($1,$2,$3,$4,$5,'BONUS_KPI',$6,'bonus',$7,$8,'VND','earned',true,false,1,$9,1) ON CONFLICT (tenant_id, source_ref, code, period) DO NOTHING RETURNING id`,
            [eid, ctx.tenant.id, h.employment_id, scheme.id, b.period, `Thưởng KPI ${b.period} (đề xuất từ scorecard đã chốt, chờ duyệt)`, sourceRef, amount, ctx.nowIso()]
          );
          if (ins.rows.length) created.push({ employment_id: h.employment_id, employee_code: code, final_score: s.final_score, amount: canComp ? amount : null, earning_event_id: eid });
          else {
            const ex = (await q.query<{ id: string }>("SELECT id FROM earning_events WHERE source_ref = $1 AND code = 'BONUS_KPI' AND period = $2", [sourceRef, b.period])).rows[0];
            existing.push({ employment_id: h.employment_id, employee_code: code, earning_event_id: ex?.id ?? "" });
          }
        }
        await ctx.audit(q, { action: "kpi_bonus.propose", object_type: "variable_pay_scheme", object_id: scheme.id, summary: `Tạo ${created.length} đề xuất thưởng KPI ${b.period} (earned, chờ duyệt); bỏ qua ${skipped.length}` });
        if (created.length) await ctx.outbox(q, { aggregate_type: "variable_pay_scheme", aggregate_id: scheme.id, type: "KpiBonusProposed", payload: { period: b.period, earning_event_ids: created.map((c) => c.earning_event_id) } });
      });
      return { status: 200, body: { data: { period: b.period, scheme_id: scheme.id, created, existing, skipped }, meta: ctx.meta({ redacted_fields: canComp ? [] : ["created.amount"], warnings: ["Đề xuất thưởng ở trạng thái earned, cần duyệt ở màn Thưởng/biến đổi; không sửa lương hợp đồng"] }) } };
    }, { required: true })
  );

  // ---------- phê duyệt dùng chung cho G6 (scorecard, target_change, calibration) ----------
  app.get("/api/v1/performance-approvals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("approval.read", "self.portal");
    const e = ctx.requireEntity();
    const f = z.object({ kind: z.enum(["scorecard", "target_change", "calibration"]).optional(), state: z.enum(["pending", "all"]).default("pending") }).parse(req.query ?? {});
    const vis = await perfVisible(ctx);
    const rows = await ctx.q<ApprovalRow>("SELECT id, legal_entity_id, kind, subject_type, subject_id, subject_version, subject_hash, beneficiary_hash, totals_hash, title, summary, requested_by, requested_for_employment_id, assignee_role, assignee_id, stage, state, due_at, expires_at, created_at, version FROM approval_requests WHERE legal_entity_id = $1 AND kind = ANY($2) ORDER BY created_at DESC", [e.id, f.kind ? [f.kind] : G6_APPROVAL_KINDS]);
    const list = rows.filter((a) => (f.state === "all" || a.state === "pending") && (!vis || (a.requested_for_employment_id && vis.includes(a.requested_for_employment_id))));
    await ctx.visibleEmploymentIds();
    const decide = await ctx.tx(async (q) => {
      const outD: Awaited<ReturnType<typeof canDecide>>[] = [];
      for (const a of list) outD.push(await canDecide(ctx, q, a));
      return outD;
    });
    return sendOk(reply, list.map((a, i) => ({ id: a.id, kind: a.kind, subject_type: a.subject_type, subject_id: a.subject_id, subject_hash: a.subject_hash, title: a.title, summary: a.summary, state: a.state, requested_for_employment_id: a.requested_for_employment_id, assignee_role: a.assignee_role, created_at: iso(a.created_at), due_at: iso(a.due_at), can_decide: decide[i].ok && a.state === "pending", cannot_reason: decide[i].ok ? null : decide[i].reason })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/performance-approvals/:id/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-approvals/:id/decisions", async () => {
      const ctx = req.ctx;
      ctx.require("approval.decide");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().max(200).optional() }).parse(req.body ?? {});
      const a0 = (await ctx.q<{ kind: string; legal_entity_id: string | null }>("SELECT kind, legal_entity_id FROM approval_requests WHERE id = $1", [id]))[0];
      if (!a0 || !G6_APPROVAL_KINDS.includes(a0.kind) || (a0.legal_entity_id && a0.legal_entity_id !== ctx.entity!.id)) throw new DomainError("NOT_FOUND");
      await ctx.visibleEmploymentIds();
      const r = await ctx.tx(async (q) => decideApproval(ctx, q, id, { decision: b.decision, reason: b.reason ?? null, expected_subject_hash: b.expected_subject_hash ?? null }));
      const a = (await ctx.tx(async (q) => loadApproval(q, id)))!;
      return { status: 200, body: { data: { approval: { id: a.id, kind: a.kind, state: a.state, subject_id: a.subject_id }, result: r.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}

