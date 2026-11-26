/**
 * G6 dùng chung: phạm vi hiệu suất, tải và chấm scorecard bằng engine @taki/domain (scoreScorecard),
 * hash phê duyệt (khớp fixtures), kiểm tra thuộc tính nhạy cảm (T104) và chỉ số proxy (không dùng tin nhắn/click/giờ online).
 */
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { D, dstr, proposalHash, scoreScorecard, usesProtectedAttribute, validateWeights, detectPromptInjection, type MetricSpec, type Observation, type ScorecardResult } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, money } from "../../http";

export type Run = (sql: string, params?: unknown[]) => Promise<any[]>;
export const runCtx = (ctx: Ctx): Run => (sql, params) => ctx.q(sql, params);
export const runTx = (q: Queryable): Run => async (sql, params) => (await q.query(sql, params)).rows;

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DEC_RE = /^-?\d+(\.\d+)?$/;

/** Kỳ tháng → [ngày đầu, ngày cuối] (bao gồm). */
export function periodRange(period: string): { from: string; to: string } {
  const [y, m] = period.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, "0")}` };
}

/** Làm tròn hiển thị (không làm tròn từng KPI trước khi cộng; chỉ áp dụng cho kết quả cuối khi trả về). */
export function rnd(v: string | null | undefined, dp = 2): string | null {
  if (v === null || v === undefined) return null;
  return dstr(D(v).toDecimalPlaces(dp));
}

export function num(v: unknown): string | null {
  return money(v);
}

/**
 * Phạm vi hiệu suất: người có performance.read theo phạm vi membership; người chỉ có self.portal chỉ thấy hồ sơ của mình
 * (kể cả tài khoản phạm vi pháp nhân như IT admin: không mặc nhiên đọc hiệu suất người khác).
 */
export async function perfVisible(ctx: Ctx): Promise<string[] | null> {
  ctx.requireEntity();
  if (ctx.has("performance.read")) return ctx.visibleEmploymentIds();
  if (!ctx.has("self.portal")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem dữ liệu hiệu suất");
  return ctx.scope.employment_id ? [ctx.scope.employment_id] : [];
}

export async function assertPerfVisible(ctx: Ctx, employmentId: string): Promise<void> {
  const e = ctx.requireEntity();
  const row = (await ctx.q<{ id: string }>("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2", [employmentId, e.id]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  const vis = await perfVisible(ctx);
  if (vis && !vis.includes(employmentId)) throw new DomainError("NOT_FOUND");
}

export function isSelf(ctx: Ctx, employmentId: string): boolean {
  return Boolean(ctx.scope.employment_id && ctx.scope.employment_id === employmentId);
}

export function authorRole(ctx: Ctx, employmentId: string): "employee" | "manager" | "hr" {
  if (isSelf(ctx, employmentId)) return "employee";
  if (ctx.scope.mode === "units") return "manager";
  return "hr";
}

export interface Person { employment_id: string; employee_code: string; full_name: string; unit_id: string | null; unit_name: string | null; position_id: string | null; position_title: string | null; job_family: string | null; status: string }

/** Tên/mã/đơn vị cho danh sách id đã được kiểm tra quyền (không trường nhạy cảm). */
export async function peopleOf(ctx: Ctx, ids: string[]): Promise<Map<string, Person>> {
  if (!ids.length) return new Map();
  const e = ctx.requireEntity();
  const today = ctx.today();
  const rows = await ctx.q<Person>(
    `SELECT em.id AS employment_id, em.employee_code, p.full_name, em.status, a.unit_id, ur.name AS unit_name, a.position_id, pos.title AS position_title, pos.job_family
       FROM employments em JOIN persons p ON p.id = em.person_id
       LEFT JOIN LATERAL (SELECT * FROM assignments x WHERE x.employment_id = em.id ORDER BY (x.valid_from <= $3 AND (x.valid_to IS NULL OR x.valid_to > $3)) DESC, x.valid_from DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id AND r.valid_from <= $3 AND (r.valid_to IS NULL OR r.valid_to > $3) ORDER BY r.valid_from DESC LIMIT 1) ur ON true
       LEFT JOIN positions pos ON pos.id = a.position_id
      WHERE em.legal_entity_id = $1 AND em.id = ANY($2)`,
    [e.id, [...new Set(ids)], today]
  );
  return new Map(rows.map((r) => [r.employment_id, r]));
}

// ---------- hash phê duyệt (phải khớp packages/fixtures/src/modules/g6.ts) ----------
export function scorecardHash(sc: { id: string; employment_id: string; period: string; effective_from: string }, metrics: { id: string; metric_definition_id: string; weight: string; target: string | null; normalization: string }[]): string {
  return proposalHash({
    id: sc.id,
    employment_id: sc.employment_id,
    period: sc.period,
    effective_from: sc.effective_from,
    metrics: [...metrics].sort((a, b) => a.id.localeCompare(b.id)).map((m) => [m.id, m.metric_definition_id, dstr(D(m.weight)), m.target === null ? null : dstr(D(m.target)), m.normalization])
  });
}
export function targetChangeHash(t: { id: string; scorecard_metric_id: string; proposed_target: string; effective_from: string }): string {
  return proposalHash({ id: t.id, scorecard_metric_id: t.scorecard_metric_id, proposed_target: dstr(D(t.proposed_target)), effective_from: t.effective_from });
}
export function calibrationHash(d: { id: string; review_id: string; from_rating: string | null; to_rating: string }, reviewVersion: number): string {
  return proposalHash({ id: d.id, review_id: d.review_id, from_rating: d.from_rating === null ? null : dstr(D(d.from_rating)), to_rating: dstr(D(d.to_rating)), review_version: reviewVersion });
}

// ---------- thuộc tính nhạy cảm, nghỉ hợp lệ, chỉ số proxy ----------
/** Nghỉ hợp lệ không được dùng làm điểm bất lợi (docs/01_product.md mục 16). */
export const LEAVE_FACTORS = ["approved_leave", "leave_days", "sick_leave", "maternity_leave", "paid_leave", "leave_balance", "absence_approved"];

export function forbiddenFactors(features: string[]): string[] {
  const prot = usesProtectedAttribute(features);
  const leave = features.filter((f) => LEAVE_FACTORS.includes(f.toLowerCase()));
  return [...new Set([...prot, ...leave])];
}

export function assertAllowedFactors(features: string[]) {
  const bad = forbiddenFactors(features);
  if (bad.length) throw new DomainError("VALIDATION_FAILED", `Không được dùng thuộc tính nhạy cảm hoặc nghỉ hợp lệ để đánh giá: ${bad.join(", ")}`, { fieldErrors: { factors: `Thuộc tính bị cấm: ${bad.join(", ")}` }, context: { forbidden: bad } });
}

/** Chỉ số hoạt động thô không được dùng làm hiệu quả mặc định (tin nhắn, click, giờ online...). */
const PROXY_PATTERNS = [/tin nhắn/i, /\bclick/i, /nhấp chuột/i, /giờ online/i, /thời gian online/i, /online_hours/i, /message[_ ]?count/i, /số lần đăng nhập/i, /keystroke/i, /gõ phím/i, /mouse/i];

export function proxyIssues(text: string): string[] {
  return PROXY_PATTERNS.filter((p) => p.test(text)).map((p) => p.source.replace(/\\b|\\/g, ""));
}

export function injectionFlag(text: string | null | undefined): boolean {
  if (!text) return false;
  return detectPromptInjection(text).length > 0;
}

// ---------- scorecard: tải và chấm ----------
export interface MetricRowFull {
  id: string;
  scorecard_id: string;
  metric_definition_id: string;
  weight: string;
  target: string | null;
  normalization: string;
  effective_from: string;
  effective_to: string | null;
  note: string | null;
  sort_order: number | null;
  change_request_id: string | null;
  code: string;
  name: string;
  unit: string;
  direction: MetricSpec["direction"];
  cap: string | null;
  min_sample: number | null;
  target_lo: string | null;
  target_hi: string | null;
  zero_actual_score: string | null;
  zero_target_penalty_score: string | null;
  source: string;
  revision: number;
  numerator_def: string | null;
  denominator_def: string | null;
}

export interface ObsRowFull {
  id: string;
  scorecard_metric_id: string;
  value: string | null;
  numerator: string | null;
  denominator: string | null;
  sample_size: number | null;
  source_snapshot_id: string | null;
  source_key: string;
  window_from: string;
  window_to: string;
  source_status: "fresh" | "stale" | "missing" | "disputed";
  missing_reason: string | null;
  revision: number;
  recorded_by: string;
  created_at: string;
  source: string | null;
  source_ref: string | null;
  revision_reason: string | null;
}

export interface ScorecardHead {
  id: string;
  legal_entity_id: string;
  employment_id: string;
  period: string;
  title: string;
  status: string;
  effective_from: string;
  acknowledgement_policy: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  coverage: string | null;
  final_score: string | null;
  score_status: string | null;
  created_by: string;
  created_at: string;
  version: number;
  template_code: string | null;
  job_family: string | null;
  activated_by: string | null;
  activated_at: string | null;
  finalized_by: string | null;
  finalized_at: string | null;
}

export interface ScoredItem {
  scorecard_metric_id: string;
  metric_definition_id: string;
  code: string;
  name: string;
  unit: string;
  direction: string;
  weight: string;
  target: string | null;
  range_lo: string | null;
  range_hi: string | null;
  cap: string | null;
  min_sample: number | null;
  source: string;
  note: string | null;
  effective_from: string;
  effective_to: string | null;
  observation: ReturnType<typeof obsOut> | null;
  status: "scored" | "missing" | "provisional";
  score: string | null;
  contribution: string | null;
  capped: boolean;
  reason: string | null;
}

export interface Scored {
  head: ScorecardHead;
  items: ScoredItem[];
  history: MetricRowFull[];
  weights_total: string;
  weights_ok: boolean;
  weights_message: string | null;
  result: ScorecardResult;
  coverage: string;
  observed_subtotal: string;
  final_score: string | null;
  score_status: ScorecardResult["status"];
  score_reason: string | null;
}

export function obsOut(o: ObsRowFull) {
  return {
    id: o.id,
    value: num(o.value),
    numerator: num(o.numerator),
    denominator: num(o.denominator),
    sample_size: o.sample_size === null ? null : Number(o.sample_size),
    source_status: o.source_status,
    missing_reason: o.missing_reason,
    source: o.source,
    source_ref: o.source_ref,
    source_snapshot_id: o.source_snapshot_id,
    window_from: dateStr(o.window_from),
    window_to: dateStr(o.window_to),
    revision: Number(o.revision),
    revision_reason: o.revision_reason,
    recorded_by: o.recorded_by,
    recorded_at: iso(o.created_at)
  };
}

export function headOut(h: ScorecardHead) {
  return { ...h, effective_from: dateStr(h.effective_from), acknowledged_at: iso(h.acknowledged_at), created_at: iso(h.created_at), activated_at: iso(h.activated_at), finalized_at: iso(h.finalized_at), version: Number(h.version) };
}

const SC_COLS = "id, legal_entity_id, employment_id, period, title, status, effective_from, acknowledgement_policy, acknowledged_at, acknowledged_by, coverage, final_score, score_status, created_by, created_at, version, template_code, job_family, activated_by, activated_at, finalized_by, finalized_at";

export async function loadHeads(run: Run, where: string, params: unknown[]): Promise<ScorecardHead[]> {
  return run(`SELECT ${SC_COLS} FROM scorecards WHERE ${where}`, params);
}

/** Chấm danh sách scorecard theo dòng KPI hiệu lực tại min(cuối kỳ, hôm nay) và quan sát mới nhất (revision mới nhất). */
export async function scoreCards(run: Run, heads: ScorecardHead[], today: string): Promise<Map<string, Scored>> {
  const out = new Map<string, Scored>();
  if (!heads.length) return out;
  const ids = heads.map((h) => h.id);
  const mrows: MetricRowFull[] = await run(
    `SELECT sm.id, sm.scorecard_id, sm.metric_definition_id, sm.weight::text, sm.target::text, sm.normalization, sm.effective_from, sm.effective_to, sm.note, sm.sort_order, sm.change_request_id,
            md.code, md.name, md.unit, md.direction, md.cap::text, md.min_sample, md.target_lo::text, md.target_hi::text, md.zero_actual_score::text, md.zero_target_penalty_score::text, md.source, md.revision,
            md.numerator AS numerator_def, md.denominator AS denominator_def
       FROM scorecard_metrics sm JOIN metric_definitions md ON md.id = sm.metric_definition_id
      WHERE sm.scorecard_id = ANY($1) ORDER BY sm.scorecard_id, COALESCE(sm.sort_order, 99), sm.effective_from`,
    [ids]
  );
  const smIds = mrows.map((m) => m.id);
  const orows: ObsRowFull[] = smIds.length
    ? await run(
        `SELECT id, scorecard_metric_id, value::text, numerator::text, denominator::text, sample_size, source_snapshot_id, source_key, window_from, window_to, source_status, missing_reason, revision, recorded_by, created_at, source, source_ref, revision_reason
           FROM metric_observations WHERE scorecard_metric_id = ANY($1) ORDER BY created_at DESC, revision DESC`,
        [smIds]
      )
    : [];
  const byCard = new Map<string, MetricRowFull[]>();
  for (const m of mrows) (byCard.get(m.scorecard_id) ?? byCard.set(m.scorecard_id, []).get(m.scorecard_id)!).push(m);
  const smToDef = new Map(mrows.map((m) => [m.id, `${m.scorecard_id}|${m.metric_definition_id}`]));
  const latestObs = new Map<string, ObsRowFull>();
  for (const o of orows) {
    const k = smToDef.get(o.scorecard_metric_id);
    if (k && !latestObs.has(k)) latestObs.set(k, o);
  }
  for (const h of heads) {
    const rows = byCard.get(h.id) ?? [];
    const pr = periodRange(h.period);
    const asOf = pr.to < today ? pr.to : today;
    const byDef = new Map<string, MetricRowFull[]>();
    for (const m of rows) (byDef.get(m.metric_definition_id) ?? byDef.set(m.metric_definition_id, []).get(m.metric_definition_id)!).push(m);
    const current: MetricRowFull[] = [];
    for (const list of byDef.values()) {
      const eff = list.find((m) => dateStr(m.effective_from)! <= asOf && (!m.effective_to || dateStr(m.effective_to)! > asOf));
      current.push(eff ?? [...list].sort((a, b) => String(dateStr(a.effective_from)).localeCompare(String(dateStr(b.effective_from))))[0]);
    }
    current.sort((a, b) => (a.sort_order ?? 99) - (b.sort_order ?? 99));
    const entries = current.map((m) => {
      const o = latestObs.get(`${h.id}|${m.metric_definition_id}`) ?? null;
      const spec: MetricSpec = { id: m.id, direction: m.direction, target: m.target === null ? null : money(m.target), range_lo: m.target_lo, range_hi: m.target_hi, cap: m.cap, min_sample: m.min_sample, zero_actual_score: m.zero_actual_score, zero_target_penalty_score: m.zero_target_penalty_score };
      const obs: Observation = o ? { value: o.value === null ? null : money(o.value), sample_size: o.sample_size, missing_reason: o.missing_reason, source_status: o.source_status } : { value: null, missing_reason: "Chưa có quan sát cho kỳ này", source_status: "missing" };
      return { m, o, spec, obs };
    });
    const result = scoreScorecard(entries.map((x) => ({ metric: x.spec, weight: dstr(D(x.m.weight)), observation: x.obs })));
    const w = validateWeights(current.map((m) => dstr(D(m.weight))));
    const items: ScoredItem[] = entries.map((x, i) => {
      const it = result.items[i];
      return {
        scorecard_metric_id: x.m.id,
        metric_definition_id: x.m.metric_definition_id,
        code: x.m.code,
        name: x.m.name,
        unit: x.m.unit,
        direction: x.m.direction,
        weight: dstr(D(x.m.weight)),
        target: x.m.target === null ? null : money(x.m.target),
        range_lo: num(x.m.target_lo),
        range_hi: num(x.m.target_hi),
        cap: num(x.m.cap),
        min_sample: x.m.min_sample,
        source: x.m.source,
        note: x.m.note,
        effective_from: dateStr(x.m.effective_from)!,
        effective_to: dateStr(x.m.effective_to),
        observation: x.o ? obsOut(x.o) : null,
        status: it.status,
        score: rnd(it.score),
        contribution: rnd(it.contribution),
        capped: it.capped,
        reason: it.reason
      };
    });
    out.set(h.id, {
      head: h,
      items,
      history: rows,
      weights_total: w.total,
      weights_ok: w.ok,
      weights_message: w.message,
      result,
      coverage: rnd(result.coverage, 4)!,
      observed_subtotal: rnd(result.observed_subtotal)!,
      final_score: rnd(result.final_score),
      score_status: result.status,
      score_reason: result.reason
    });
  }
  return out;
}

/** Ghi lại kết quả chấm vào scorecards (cache cho Tổng quan G7); không tăng version (dữ liệu suy ra). */
export async function persistScore(q: Queryable, s: Scored, at: string) {
  await q.query("UPDATE scorecards SET coverage = $2, observed_subtotal = $3, final_score = $4, score_status = $5, score_reason = $6, scored_at = $7, bonus_eligible = $8 WHERE id = $1", [s.head.id, s.coverage, s.observed_subtotal, s.final_score, s.score_status, s.score_reason, at, s.score_status === "final"]);
}

export async function rescore(ctx: Ctx, q: Queryable, scorecardId: string): Promise<Scored | null> {
  const run = runTx(q);
  const heads = await loadHeads(run, "id = $1", [scorecardId]);
  if (!heads.length) return null;
  const s = (await scoreCards(run, heads, ctx.today())).get(scorecardId)!;
  await persistScore(q, s, ctx.nowIso());
  return s;
}

export function scoredOut(s: Scored) {
  return {
    ...headOut(s.head),
    weights_total: s.weights_total,
    weights_ok: s.weights_ok,
    weights_message: s.weights_message,
    coverage: s.coverage,
    observed_subtotal: s.observed_subtotal,
    final_score: s.final_score,
    score_status: s.score_status,
    score_reason: s.score_reason,
    items: s.items
  };
}

export function validationIssues(items: { weight: string; target: string | null; direction: string; range_lo?: string | null; range_hi?: string | null }[]): string[] {
  const issues: string[] = [];
  const w = validateWeights(items.map((i) => i.weight));
  if (!w.ok && w.message) issues.push(w.message);
  for (const i of items) {
    if (i.direction === "higher_better" && (i.target === null || D(i.target).lte(0))) issues.push("KPI cao hơn tốt cần mục tiêu dương");
    if (i.direction === "lower_better" && i.target === null) issues.push("KPI thấp hơn tốt cần mục tiêu (có thể bằng 0 kèm chính sách)");
  }
  return issues;
}
