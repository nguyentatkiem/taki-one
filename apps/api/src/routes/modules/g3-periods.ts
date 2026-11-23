/**
 * G3 · S20 Khoá kỳ công và điều chỉnh hồi tố.
 * GET /time-periods · POST /time-periods/:id/preflight · POST /time-periods/:id/lock · POST /time-periods/:id/reopen
 * GET /time-adjustments · POST /time-adjustments · POST /time-adjustments/:id/decide
 * - Preflight: trạng thái, mốc chốt, nguồn đủ (watermark/heartbeat ≥ cutoff), blocker mở (ngoại lệ, sửa công, đơn nghỉ, OT chờ),
 *   bảng công đủ ngày, roster đã công bố; cảnh báo (bản nháp, OT vượt giới hạn, xác nhận nhân viên, điều chỉnh chờ).
 * - Khoá chỉ khi 0 blocker (T061) → time_snapshots kind locked + time_snapshot_rows (cấu trúc days như fixture) + lock_hash
 *   + outbox TimesheetLocked {snapshot_id, hash}. Quyền time.close; step-up không bắt buộc.
 * - Mở lại chỉ khi chưa có bảng lương đã khoá dùng snapshot (ngược lại dùng điều chỉnh); snapshot cũ giữ nguyên, đánh dấu bị thay thế.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { addDays, assertTransition, localToUtc, newId } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { decideApproval, invalidateApprovals, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { Ctx } from "../../context";
import { CATEGORY_LABELS, EMP_COLS, EMP_JOIN, dmy, envOf, pendingApproval } from "./g3-common";
import { adjustmentHash, buildSnapshotRow, CALC_ENGINE, insertApprovalRow, isoOf, loadPeriod, lockHashOf, normPeriod, normTimesheet, periodFor, periodPopulation, targetPeriodFor, ymd, type CalcEnv, type PeriodRow, type TimesheetRow } from "./g3-time-calc";

const LockZ = z.strictObject({ expected_version: z.number().int(), confirm: z.literal(true), note: z.string().trim().max(500).optional() });
const ReopenZ = z.strictObject({ expected_version: z.number().int(), reason: z.string().trim().min(10).max(1000) });
const DELTA = z.number().int().min(-1440).max(1440);
const AdjZ = z.strictObject({
  employment_id: z.string().max(80),
  business_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  delta: z.strictObject({ regular_minutes: DELTA.optional(), paid_leave_minutes: DELTA.optional(), unpaid_leave_minutes: DELTA.optional(), night_minutes: DELTA.optional(), ot_payable_minutes: DELTA.optional(), unresolved_minutes: DELTA.optional() }),
  reason: z.string().trim().min(10).max(1000)
});
const DecideZ = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().max(200).optional() });
const q2 = (ctx: Ctx): Queryable => ({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) });

export interface PreflightItem { code: string; severity: "blocker" | "warning"; message: string; count?: number; employment_id?: string | null; ref?: string | null; category?: string }
export interface PreflightResult {
  time_period_id: string;
  period: string;
  status: string;
  ready: boolean;
  population: number;
  ready_count: number;
  unresolved_people: number;
  blockers: PreflightItem[];
  warnings: PreflightItem[];
  checks: { key: string; label: string; ok: boolean; value: string; severity: "blocker" | "warning" | "info" }[];
  sources: { device_id: string; name: string; status: string; coverage_until: string | null; complete: boolean }[];
  roster_versions: string[];
  event_watermark: string | null;
  timesheet_version: number;
  confirmations: { confirmed: number; disputed: number; required: boolean };
}

/** Kiểm tra điều kiện khoá kỳ (chỉ đọc bằng q). */
export async function runPreflight(q: Queryable, env: CalcEnv, period: PeriodRow): Promise<PreflightResult> {
  const blockers: PreflightItem[] = [];
  const warnings: PreflightItem[] = [];
  const e = env.legal_entity_id;
  const pop = await periodPopulation(q, e, period);
  const popIds = pop.map((p) => p.id);
  const badPeople = new Set<string>();
  // 1. trạng thái + mốc chốt
  if (period.status === "locked") blockers.push({ code: "ALREADY_LOCKED", severity: "blocker", message: "Kỳ đã khoá" });
  if (period.status === "collecting") blockers.push({ code: "NOT_CALCULATED", severity: "blocker", message: "Bảng công chưa được tính cho kỳ này" });
  if (period.status === "reopened") blockers.push({ code: "RECALC_REQUIRED", severity: "blocker", message: "Kỳ vừa mở lại: cần tính lại bảng công trước khi khoá" });
  const cutoffOk = Date.parse(env.now) >= Date.parse(period.cutoff_at);
  if (!cutoffOk) blockers.push({ code: "CUTOFF_NOT_REACHED", severity: "blocker", message: `Chưa tới mốc chốt dữ liệu ${period.cutoff_at}` });
  // 2. nguồn: thiết bị phải có dữ liệu/heartbeat tới sau mốc chốt (mất kết nối là thiếu nguồn, không phải vắng mặt)
  const devs = (await q.query("SELECT id, name, status, event_watermark, last_heartbeat_at FROM devices WHERE legal_entity_id = $1 AND status <> 'retired' ORDER BY id", [e])).rows;
  const sources = devs.map((dv) => {
    const cov = [dv.event_watermark, dv.last_heartbeat_at].filter(Boolean).map((x) => isoOf(x)).sort().pop() ?? null;
    const complete = Boolean(cov && Date.parse(cov) >= Date.parse(period.cutoff_at));
    if (!complete) blockers.push({ code: "SOURCE_INCOMPLETE", severity: "blocker", message: `Nguồn ${dv.name} chưa có dữ liệu tới mốc chốt (tới ${cov ?? "chưa rõ"})`, ref: dv.id });
    return { device_id: dv.id, name: dv.name, status: dv.status, coverage_until: cov, complete };
  });
  // 3. ngoại lệ chặn còn mở
  const exc = (await q.query("SELECT id, employment_id, business_date, category, status FROM time_exceptions WHERE legal_entity_id = $1 AND blocking AND status IN ('open','explained') AND business_date >= $2 AND business_date <= $3 ORDER BY business_date", [e, period.date_from, period.date_to])).rows;
  for (const x of exc) {
    blockers.push({ code: "EXCEPTION_OPEN", severity: "blocker", message: `${CATEGORY_LABELS[x.category] ?? x.category} ngày ${dmy(ymd(x.business_date))}${x.status === "explained" ? " (đã gửi giải trình, chờ duyệt)" : ""}`, employment_id: x.employment_id, ref: x.id, category: x.category });
    badPeople.add(x.employment_id);
  }
  // 4. sửa công chờ duyệt không gắn ngoại lệ
  const corr = (await q.query("SELECT c.id, c.employment_id, c.business_date FROM time_corrections c JOIN employments em ON em.id = c.employment_id WHERE em.legal_entity_id = $1 AND c.status IN ('proposed','reviewed') AND c.exception_id IS NULL AND c.business_date >= $2 AND c.business_date <= $3", [e, period.date_from, period.date_to])).rows;
  for (const c of corr) { blockers.push({ code: "CORRECTION_PENDING", severity: "blocker", message: `Đề nghị sửa công ngày ${dmy(ymd(c.business_date))} chờ duyệt`, employment_id: c.employment_id, ref: c.id }); badPeople.add(c.employment_id); }
  // 5. đơn nghỉ chờ duyệt trong kỳ
  const startIso = new Date(localToUtc(period.date_from, "00:00", env.timezone)).toISOString();
  const endIso = new Date(localToUtc(addDays(period.date_to, 1), "00:00", env.timezone)).toISOString();
  const lv = (await q.query("SELECT lr.id, lr.employment_id FROM leave_requests lr JOIN employments em ON em.id = lr.employment_id WHERE em.legal_entity_id = $1 AND lr.status = 'submitted' AND lr.start_at < $3 AND lr.end_at > $2", [e, startIso, endIso])).rows;
  for (const l of lv) { blockers.push({ code: "LEAVE_PENDING", severity: "blocker", message: "Đơn nghỉ trong kỳ chưa được quyết định", employment_id: l.employment_id, ref: l.id }); badPeople.add(l.employment_id); }
  // 6. OT chờ duyệt / vượt giới hạn
  const ot = (await q.query("SELECT o.id, o.employment_id, o.status, o.business_date FROM overtime_requests o JOIN employments em ON em.id = o.employment_id WHERE em.legal_entity_id = $1 AND o.business_date >= $2 AND o.business_date <= $3 AND o.status IN ('submitted','escalated')", [e, period.date_from, period.date_to])).rows;
  for (const o of ot) {
    if (o.status === "submitted") { blockers.push({ code: "OVERTIME_PENDING", severity: "blocker", message: `Đề nghị OT ngày ${dmy(ymd(o.business_date))} chưa được quyết định`, employment_id: o.employment_id, ref: o.id }); badPeople.add(o.employment_id); }
    else warnings.push({ code: "OVERTIME_ESCALATED", severity: "warning", message: `OT ngày ${dmy(ymd(o.business_date))} vượt giới hạn hồ sơ quy tắc, đã chuyển HR (giờ thực tế giữ nguyên)`, employment_id: o.employment_id, ref: o.id });
  }
  // 7. bảng công đủ ngày làm việc
  const rows = (await q.query("SELECT employment_id, business_date FROM timesheet_days_current WHERE time_period_id = $1", [period.id])).rows;
  const have = new Set(rows.map((r) => `${r.employment_id}:${ymd(r.business_date)}`));
  const asg = (await q.query("SELECT sa.employment_id, sa.business_date FROM shift_assignments sa JOIN roster_versions rv ON rv.id = sa.roster_version_id WHERE rv.legal_entity_id = $1 AND rv.status = 'published' AND sa.status = 'planned' AND sa.business_date >= $2 AND sa.business_date <= $3 AND sa.business_date < $4", [e, period.date_from, period.date_to, env.today])).rows;
  let missing = 0;
  for (const a of asg) {
    const k = `${a.employment_id}:${ymd(a.business_date)}`;
    const p = pop.find((x) => x.id === a.employment_id);
    if (!p || ymd(a.business_date) < p.hire_date || (p.last_work_date && ymd(a.business_date) > p.last_work_date)) continue;
    if (!have.has(k)) { missing++; badPeople.add(a.employment_id); }
  }
  if (missing) blockers.push({ code: "TIMESHEET_INCOMPLETE", severity: "blocker", message: `${missing} ngày có lịch chưa có dòng bảng công; cần tính lại`, count: missing });
  if (addDays(period.date_to, 1) > env.today) blockers.push({ code: "PERIOD_NOT_ENDED", severity: "blocker", message: "Kỳ công chưa kết thúc" });
  // 8. roster
  const rv = (await q.query("SELECT id, unit_id, status FROM roster_versions WHERE legal_entity_id = $1 AND period_from <= $2 AND period_to > $2", [e, period.date_from])).rows;
  const published = rv.filter((r) => r.status === "published").map((r) => r.id).sort();
  for (const d of rv.filter((r) => r.status === "draft")) warnings.push({ code: "ROSTER_DRAFT", severity: "warning", message: `Có bản nháp lịch ca chưa công bố (${d.id}); không ảnh hưởng bảng công`, ref: d.id });
  // 9. xác nhận nhân viên (theo quy chế)
  const profile = (await q.query("SELECT employee_confirmation_required FROM time_rule_profiles WHERE legal_entity_id = $1 ORDER BY valid_from DESC LIMIT 1", [e])).rows[0];
  const required = Boolean(profile?.employee_confirmation_required);
  const conf = (await q.query("SELECT DISTINCT ON (employment_id) employment_id, action, timesheet_version FROM timesheet_confirmations WHERE time_period_id = $1 ORDER BY employment_id, created_at DESC", [period.id])).rows;
  const confirmed = conf.filter((c) => c.action === "confirmed" && Number(c.timesheet_version) === period.timesheet_version).length;
  const disputed = conf.filter((c) => c.action === "disputed");
  for (const dsp of disputed) (required ? blockers : warnings).push({ code: "EMPLOYEE_DISPUTE", severity: required ? "blocker" : "warning", message: "Nhân viên phản hồi chưa đồng ý bảng công", employment_id: dsp.employment_id });
  if (required && confirmed < pop.length) blockers.push({ code: "CONFIRMATION_MISSING", severity: "blocker", message: `${pop.length - confirmed} người chưa xác nhận bảng công theo quy chế`, count: pop.length - confirmed });
  // 10. điều chỉnh hồi tố chờ vào kỳ này
  const adj = (await q.query("SELECT ta.id FROM time_adjustments ta JOIN employments em ON em.id = ta.employment_id WHERE em.legal_entity_id = $1 AND ta.target_period = $2 AND ta.status = 'proposed'", [e, period.period])).rows;
  if (adj.length) warnings.push({ code: "ADJUSTMENT_PENDING", severity: "warning", message: `${adj.length} điều chỉnh hồi tố đề xuất vào kỳ này chưa được duyệt (không đưa vào snapshot)`, count: adj.length });
  const ready = blockers.length === 0;
  const readyCount = pop.filter((p) => !badPeople.has(p.id)).length;
  const watermark = sources.map((s) => s.coverage_until).filter(Boolean).sort()[0] ?? period.event_watermark;
  return {
    time_period_id: period.id, period: period.period, status: period.status, ready, population: pop.length, ready_count: readyCount, unresolved_people: pop.length - readyCount,
    blockers, warnings,
    checks: [
      { key: "status", label: "Bảng công đã tính và rà soát", ok: !blockers.some((b) => ["NOT_CALCULATED", "RECALC_REQUIRED", "ALREADY_LOCKED"].includes(b.code)), value: period.status, severity: "blocker" },
      { key: "cutoff", label: "Đã qua mốc chốt dữ liệu", ok: cutoffOk && !blockers.some((b) => b.code === "PERIOD_NOT_ENDED"), value: period.cutoff_at, severity: "blocker" },
      { key: "sources", label: "Nguồn chấm công đủ tới mốc chốt", ok: sources.every((s) => s.complete), value: `${sources.filter((s) => s.complete).length}/${sources.length}`, severity: "blocker" },
      { key: "exceptions", label: "Không còn ngoại lệ/đề nghị chờ xử lý", ok: !blockers.some((b) => ["EXCEPTION_OPEN", "CORRECTION_PENDING", "LEAVE_PENDING", "OVERTIME_PENDING"].includes(b.code)), value: `${readyCount}/${pop.length}`, severity: "blocker" },
      { key: "coverage", label: "Bảng công đủ ngày có lịch", ok: missing === 0, value: String(missing), severity: "blocker" },
      { key: "roster", label: "Lịch ca đã công bố", ok: published.length > 0, value: String(published.length), severity: "info" },
      { key: "confirm", label: required ? "Nhân viên xác nhận (bắt buộc)" : "Nhân viên xác nhận (theo quy chế, không bắt buộc)", ok: !required || confirmed >= pop.length, value: `${confirmed}/${pop.length}`, severity: required ? "blocker" : "info" }
    ],
    sources, roster_versions: published, event_watermark: watermark, timesheet_version: period.timesheet_version,
    confirmations: { confirmed, disputed: disputed.length, required }
  };
}

function snapshotIdFor(period: PeriodRow, n: number) {
  return `tss_${period.period.replace("-", "_")}_locked${n > 1 ? `_r${n}` : ""}`;
}

// ---------------------------------------------------------------- approval handler time_adjustment

registerApprovalHandler("time_adjustment", {
  permission: "time.close",
  currentHash: async (_ctx, q, a) => {
    const t = (await q.query("SELECT id, delta, target_period FROM time_adjustments WHERE id = $1", [a.subject_id])).rows[0];
    return t ? adjustmentHash(t.id, typeof t.delta === "string" ? JSON.parse(t.delta) : t.delta, t.target_period) : null;
  },
  validate: async (_ctx, q, a) => {
    const t = (await q.query("SELECT status FROM time_adjustments WHERE id = $1", [a.subject_id])).rows[0];
    if (!t) throw new DomainError("NOT_FOUND");
    if (t.status !== "proposed") throw new DomainError("CONFLICT", `Điều chỉnh đang ở trạng thái ${t.status}`);
  },
  apply: async (ctx: Ctx, q: Queryable, a: ApprovalRow, d) => {
    await q.query("UPDATE time_adjustments SET status = $2, approved_by = $3, version = version + 1 WHERE id = $1", [a.subject_id, d.decision === "approved" ? "approved" : "rejected", ctx.user.id]);
    if (d.decision === "approved") {
      const t = (await q.query("SELECT id, employment_id, target_period, source_period_id FROM time_adjustments WHERE id = $1", [a.subject_id])).rows[0];
      await ctx.outbox(q, { aggregate_type: "time_adjustment", aggregate_id: t.id, type: "TimeAdjustmentApproved", payload: { time_adjustment_id: t.id, employment_id: t.employment_id, source_period_id: t.source_period_id, target_period: t.target_period } });
    }
    return { time_adjustment_id: a.subject_id, status: d.decision };
  }
});

// ---------------------------------------------------------------- route

export async function registerPeriodRoutes(app: FastifyInstance) {
  /** Danh mục kỳ công cho bộ chọn kỳ (không chứa số liệu): nhân viên tự phục vụ cũng dùng được. */
  app.get("/api/v1/time-period-options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "time.close", "self.portal");
    const e = ctx.requireEntity();
    const rows = (await ctx.q("SELECT * FROM time_periods WHERE legal_entity_id = $1 ORDER BY date_from", [e.id])).map(normPeriod);
    const env = envOf(ctx);
    const def = rows.find((p) => p.status !== "locked" && addDays(p.date_to, 1) <= env.today) ?? rows.find((p) => p.status !== "locked") ?? rows[rows.length - 1] ?? null;
    return sendOk(reply, { options: rows.map((p) => ({ id: p.id, period: p.period, status: p.status, date_from: p.date_from, date_to: p.date_to, timesheet_version: p.timesheet_version })), default_period: def?.period ?? null, today: env.today }, ctx.meta({ as_of: env.now }));
  });

  app.get("/api/v1/time-periods", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "time.close");
    const e = ctx.requireEntity();
    const env = envOf(ctx);
    const qs = z.object({ period: z.string().max(40).optional() }).parse(req.query ?? {});
    const all = (await ctx.q("SELECT * FROM time_periods WHERE legal_entity_id = $1 ORDER BY date_from", [e.id])).map(normPeriod);
    if (!all.length) return sendOk(reply, { periods: [], selected: null }, ctx.meta());
    const sel = (qs.period ? all.find((p) => p.period === qs.period || p.id === qs.period) : null) ?? all.find((p) => p.status !== "locked" && addDays(p.date_to, 1) <= env.today) ?? all.find((p) => p.status !== "locked") ?? all[all.length - 1];
    if (qs.period && !all.some((p) => p.period === qs.period || p.id === qs.period)) throw new DomainError("NOT_FOUND");
    const pre = await runPreflight(q2(ctx), env, sel);
    const snaps = await ctx.q("SELECT id, kind, timesheet_version, lock_hash, manifest, totals, created_by, created_at, superseded_at, superseded_reason FROM time_snapshots WHERE time_period_id = $1 ORDER BY created_at", [sel.id]);
    const adjs = await ctx.q(`SELECT ta.*, ${EMP_COLS} FROM time_adjustments ta ${EMP_JOIN("ta.employment_id")} WHERE em.legal_entity_id = $1 AND (ta.source_period_id = $2 OR ta.target_period = $3) ORDER BY ta.created_at DESC`, [e.id, sel.id, sel.period]);
    const adjItems = [];
    for (const a of adjs) {
      const apr = await pendingApproval(q2(ctx), "time_adjustment", a.id);
      adjItems.push({ id: a.id, employment_id: a.employment_id, employee_code: a.employee_code, full_name: a.full_name, business_date: ymd(a.business_date), source_period_id: a.source_period_id, target_period: a.target_period, delta: a.delta, reason: a.reason, status: a.status, created_by: a.created_by, created_at: iso(a.created_at), approval: apr ? { id: apr.id, state: apr.state, subject_hash: apr.subject_hash, can_decide: apr.state === "pending" && ctx.has("time.close") && apr.requested_by !== ctx.user.id && a.employment_id !== ctx.scope.employment_id } : null });
    }
    const log = await ctx.q("SELECT id, action, from_status, to_status, timesheet_version, snapshot_id, reason, result, actor_id, created_at FROM time_period_log WHERE time_period_id = $1 ORDER BY created_at DESC LIMIT 20", [sel.id]);
    const runs = await ctx.q("SELECT id, title, status, run_type, time_snapshot_id, time_snapshot_locked FROM payroll_runs WHERE legal_entity_id = $1 AND period = $2 ORDER BY created_at", [e.id, sel.period]);
    const lockedSnap = snaps.find((s) => s.kind === "locked" && !s.superseded_at);
    const payrollLocked = runs.some((r) => r.status === "locked" && lockedSnap && r.time_snapshot_id === lockedSnap.id);
    return sendOk(reply, {
      periods: all.map((p) => ({ id: p.id, period: p.period, status: p.status, date_from: p.date_from, date_to: p.date_to, cutoff_at: p.cutoff_at, timesheet_version: p.timesheet_version, locked_at: p.locked_at, lock_hash: p.lock_hash, snapshot_id: p.snapshot_id, version: p.version })),
      selected: {
        period: { ...sel },
        preflight: pre,
        snapshots: snaps.map((s) => ({ id: s.id, kind: s.kind, timesheet_version: Number(s.timesheet_version), lock_hash: s.lock_hash, totals: s.totals, manifest: s.manifest, created_by: s.created_by, created_at: iso(s.created_at), superseded_at: iso(s.superseded_at), superseded_reason: s.superseded_reason })),
        adjustments: adjItems,
        log: log.map((l) => ({ ...l, created_at: iso(l.created_at) })),
        payroll_runs: runs.map((r) => ({ id: r.id, title: r.title, status: r.status, run_type: r.run_type, time_snapshot_id: r.time_snapshot_id, time_snapshot_locked: r.time_snapshot_locked })),
        can: {
          lock: ctx.has("time.close") && pre.ready,
          lock_reason: !ctx.has("time.close") ? "Cần quyền chốt kỳ công" : !pre.ready ? `Còn ${pre.blockers.length} điều kiện chặn` : null,
          reopen: ctx.has("time.close") && sel.status === "locked" && !payrollLocked,
          reopen_reason: !ctx.has("time.close") ? "Cần quyền chốt kỳ công" : sel.status !== "locked" ? "Kỳ chưa khoá" : payrollLocked ? "Bảng lương đã khoá trên snapshot này; dùng điều chỉnh hồi tố" : null,
          adjust: ctx.has("time.close") || ctx.has("time.review")
        }
      }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: pre.sources.every((s) => s.complete) ? "complete" : "partial", definition_version: CALC_ENGINE }));
  });

  app.post("/api/v1/time-periods/:id/preflight", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-periods/:id/preflight", async () => {
      const ctx = req.ctx;
      ctx.require("time.close");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const period = await loadPeriod(q2(ctx), e.id, id);
      if (!period) throw new DomainError("NOT_FOUND");
      const out = await ctx.tx(async (q) => {
        const pre = await runPreflight(q, env, period);
        await q.query("INSERT INTO time_period_log (id, tenant_id, time_period_id, action, from_status, to_status, timesheet_version, result, actor_id, created_at) VALUES ($1,$2,$3,'preflight',$4,$4,$5,$6,$7,$8)", [newId("tpl"), ctx.tenant.id, period.id, period.status, period.timesheet_version, JSON.stringify({ ready: pre.ready, blockers: pre.blockers.length, warnings: pre.warnings.length, population: pre.population, ready_count: pre.ready_count }), ctx.user.id, env.now]);
        return pre;
      });
      return { status: 200, body: { data: out, meta: ctx.meta({ as_of: env.now }) } };
    }, { required: true })
  );

  app.post("/api/v1/time-periods/:id/lock", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-periods/:id/lock", async () => {
      const ctx = req.ctx;
      ctx.require("time.close");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = LockZ.parse(req.body ?? {});
      const period = await loadPeriod(q2(ctx), e.id, id);
      if (!period) throw new DomainError("NOT_FOUND");
      assertVersion(period.version, b.expected_version, "Kỳ công");
      if (period.status === "locked") throw new DomainError("PERIOD_LOCKED", "Kỳ đã khoá");
      const out = await ctx.tx(async (q) => {
        const pre = await runPreflight(q, env, period);
        if (!pre.ready) throw new DomainError("BLOCKERS_OPEN", `Không thể khoá kỳ: còn ${pre.blockers.length} điều kiện chặn`, { context: { blockers: pre.blockers.slice(0, 50).map((x) => ({ code: x.code, message: x.message, employment_id: x.employment_id ?? null, ref: x.ref ?? null })), population: pre.population, ready_count: pre.ready_count } });
        // Chuyển trạng thái qua máy trạng thái: calculated → reviewed (rà soát khi khoá) → locked
        let from = period.status;
        if (from === "calculated") { assertTransition("timesheet", "calculated", "reviewed"); from = "reviewed"; }
        assertTransition("timesheet", from, "locked");
        const pop = await periodPopulation(q, e.id, period);
        const tsRows = (await q.query("SELECT * FROM timesheet_days_current WHERE time_period_id = $1", [period.id])).rows.map(normTimesheet);
        const byEmp = new Map<string, TimesheetRow[]>();
        for (const r of tsRows) (byEmp.get(r.employment_id) ?? byEmp.set(r.employment_id, []).get(r.employment_id)!).push(r);
        const rows = pop.map((p) => buildSnapshotRow(p, period, byEmp.get(p.id) ?? []));
        const lockHash = lockHashOf(rows);
        const existing = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM time_snapshots WHERE time_period_id = $1 AND kind = 'locked'", [period.id])).rows[0]?.n ?? 0);
        const snapshotId = snapshotIdFor(period, existing + 1);
        const corr = (await q.query("SELECT c.id FROM time_corrections c JOIN employments em ON em.id = c.employment_id WHERE em.legal_entity_id = $1 AND c.status = 'applied' AND c.business_date >= $2 AND c.business_date <= $3 ORDER BY c.id", [e.id, period.date_from, period.date_to])).rows.map((r) => r.id);
        const adjIn = (await q.query("SELECT ta.id FROM time_adjustments ta JOIN employments em ON em.id = ta.employment_id WHERE em.legal_entity_id = $1 AND ta.target_period = $2 AND ta.status = 'approved' ORDER BY ta.id", [e.id, period.period])).rows.map((r) => r.id);
        const profile = (await q.query("SELECT id, version FROM time_rule_profiles WHERE legal_entity_id = $1 ORDER BY valid_from DESC LIMIT 1", [e.id])).rows[0];
        const manifest = { roster_versions: pre.roster_versions, event_watermark: pre.event_watermark, leave_ledger_as_of: period.date_to, corrections: corr, adjustments_in: adjIn, calc_engine: CALC_ENGINE, calendar: "hcal_2026@1", timesheet_version: period.timesheet_version, rule_profile: profile ? `${profile.id}@${profile.version}` : null, population: pop.length, note: b.note ?? null };
        const totals = { population: rows.length, standard_minutes: rows.reduce((s, r) => s + r.standard_minutes, 0), regular_minutes: rows.reduce((s, r) => s + r.regular_minutes, 0), paid_leave_minutes: rows.reduce((s, r) => s + r.paid_leave_minutes, 0), unresolved_minutes: rows.reduce((s, r) => s + r.unresolved_minutes, 0) };
        await q.query("INSERT INTO time_snapshots (id, tenant_id, time_period_id, timesheet_version, kind, lock_hash, manifest, totals, created_by, created_at) VALUES ($1,$2,$3,$4,'locked',$5,$6,$7,$8,$9)", [snapshotId, ctx.tenant.id, period.id, period.timesheet_version, lockHash, JSON.stringify(manifest), JSON.stringify(totals), ctx.user.id, env.now]);
        for (let i = 0; i < rows.length; i += 40) {
          const chunk = rows.slice(i, i + 40);
          const params: unknown[] = [];
          const values = chunk.map((r) => {
            const vals = [`tsr_${snapshotId}_${r.employment_id}`, ctx.tenant.id, snapshotId, r.employment_id, r.standard_minutes, r.scheduled_minutes, r.regular_minutes, r.paid_leave_minutes, r.unpaid_leave_minutes, r.holiday_minutes, r.night_minutes, JSON.stringify(r.ot_payable), r.unresolved_minutes, JSON.stringify(r.days), r.row_hash];
            return `(${vals.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`;
          });
          await q.query(`INSERT INTO time_snapshot_rows (id, tenant_id, snapshot_id, employment_id, standard_minutes, scheduled_minutes, regular_minutes, paid_leave_minutes, unpaid_leave_minutes, holiday_minutes, night_minutes, ot_payable, unresolved_minutes, days, row_hash) VALUES ${values.join(",")}`, params);
        }
        const u = await q.query("UPDATE time_periods SET status = 'locked', locked_at = $2, locked_by = $3, lock_hash = $4, snapshot_id = $5, event_watermark = COALESCE($6, event_watermark), version = version + 1 WHERE id = $1 AND version = $7 RETURNING version", [period.id, env.now, ctx.user.id, lockHash, snapshotId, pre.event_watermark, b.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Kỳ công vừa thay đổi", { currentVersion: period.version });
        await q.query("INSERT INTO time_period_log (id, tenant_id, time_period_id, action, from_status, to_status, timesheet_version, snapshot_id, reason, result, actor_id, created_at) VALUES ($1,$2,$3,'lock',$4,'locked',$5,$6,$7,$8,$9,$10)", [newId("tpl"), ctx.tenant.id, period.id, period.status, period.timesheet_version, snapshotId, b.note ?? null, JSON.stringify({ population: rows.length, lock_hash: lockHash, warnings: pre.warnings.length }), ctx.user.id, env.now]);
        await ctx.audit(q, { action: "time_period.locked", object_type: "time_period", object_id: period.id, summary: `Khoá kỳ công ${period.period}: snapshot ${snapshotId}, ${rows.length} người`, reason: b.note ?? null, after: { lock_hash: lockHash, snapshot_id: snapshotId } });
        await ctx.outbox(q, { aggregate_type: "time_period", aggregate_id: period.id, aggregate_version: Number(u.rows[0].version), type: "TimesheetLocked", payload: { snapshot_id: snapshotId, hash: lockHash, time_period_id: period.id, period: period.period, legal_entity_id: e.id } });
        return { time_period_id: period.id, status: "locked", snapshot_id: snapshotId, lock_hash: lockHash, population: rows.length, totals, version: Number(u.rows[0].version), warnings: pre.warnings };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/time-periods/:id/reopen", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-periods/:id/reopen", async () => {
      const ctx = req.ctx;
      ctx.require("time.close");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = ReopenZ.parse(req.body ?? {});
      const period = await loadPeriod(q2(ctx), e.id, id);
      if (!period) throw new DomainError("NOT_FOUND");
      assertVersion(period.version, b.expected_version, "Kỳ công");
      assertTransition("timesheet", period.status, "reopened");
      const runs = await ctx.q("SELECT id, status FROM payroll_runs WHERE legal_entity_id = $1 AND time_snapshot_id = $2", [e.id, period.snapshot_id]);
      if (runs.some((r) => r.status === "locked")) throw new DomainError("PERIOD_LOCKED", "Bảng lương đã khoá trên snapshot này; không mở lại kỳ công, hãy tạo điều chỉnh hồi tố", { context: { payroll_run_ids: runs.filter((r) => r.status === "locked").map((r) => r.id) } });
      const out = await ctx.tx(async (q) => {
        await q.query("UPDATE time_snapshots SET superseded_at = $2, superseded_reason = $3 WHERE id = $1", [period.snapshot_id, env.now, b.reason]);
        const u = await q.query("UPDATE time_periods SET status = 'reopened', locked_at = NULL, locked_by = NULL, lock_hash = NULL, snapshot_id = NULL, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [period.id, b.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Kỳ công vừa thay đổi", { currentVersion: period.version });
        let invalidated = 0;
        for (const r of runs) invalidated += await invalidateApprovals(ctx, q, "payroll_run", r.id, `mở lại kỳ công ${period.period}`);
        await q.query("INSERT INTO time_period_log (id, tenant_id, time_period_id, action, from_status, to_status, timesheet_version, snapshot_id, reason, result, actor_id, created_at) VALUES ($1,$2,$3,'reopen','locked','reopened',$4,$5,$6,$7,$8,$9)", [newId("tpl"), ctx.tenant.id, period.id, period.timesheet_version, period.snapshot_id, b.reason, JSON.stringify({ payroll_runs: runs.map((r) => r.id), approvals_invalidated: invalidated }), ctx.user.id, env.now]);
        await ctx.audit(q, { action: "time_period.reopened", object_type: "time_period", object_id: period.id, summary: `Mở lại kỳ công ${period.period}; snapshot ${period.snapshot_id} bị thay thế, ${runs.length} kỳ lương phụ thuộc phải tính lại`, reason: b.reason });
        await ctx.outbox(q, { aggregate_type: "time_period", aggregate_id: period.id, aggregate_version: Number(u.rows[0].version), type: "TimesheetReopened", payload: { time_period_id: period.id, superseded_snapshot_id: period.snapshot_id, period: period.period } });
        return { time_period_id: period.id, status: "reopened", superseded_snapshot_id: period.snapshot_id, dependent_payroll_runs: runs.map((r) => r.id), approvals_invalidated: invalidated, version: Number(u.rows[0].version) };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/time-adjustments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "time.close");
    const e = ctx.requireEntity();
    const qs = z.object({ status: z.enum(["all", "proposed", "approved", "rejected", "applied"]).default("all") }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    const f = await ctx.empFilter("ta.employment_id", params);
    const rows = await ctx.q(`SELECT ta.*, ${EMP_COLS} FROM time_adjustments ta ${EMP_JOIN("ta.employment_id")} WHERE em.legal_entity_id = $1${f} ORDER BY ta.created_at DESC LIMIT 200`, params);
    return sendOk(reply, rows.filter((r) => qs.status === "all" || r.status === qs.status).map((a) => ({ id: a.id, employment_id: a.employment_id, employee_code: a.employee_code, full_name: a.full_name, business_date: ymd(a.business_date), source_period_id: a.source_period_id, target_period: a.target_period, delta: a.delta, reason: a.reason, source_ref: a.source_ref, status: a.status, created_by: a.created_by, approved_by: a.approved_by, created_at: iso(a.created_at), version: Number(a.version) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/time-adjustments", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-adjustments", async () => {
      const ctx = req.ctx;
      ctx.requireAny("time.close", "time.review");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = AdjZ.parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      const delta = Object.fromEntries(Object.entries(b.delta).filter(([, v]) => v));
      if (!Object.keys(delta).length) throw new DomainError("VALIDATION_FAILED", "Điều chỉnh cần ít nhất một giá trị khác 0", { fieldErrors: { delta: "Bắt buộc" } });
      const period = await periodFor(q2(ctx), e.id, b.business_date);
      if (!period) throw new DomainError("NOT_FOUND", "Ngày không thuộc kỳ công nào");
      if (period.status !== "locked") throw new DomainError("VALIDATION_FAILED", "Kỳ chưa khoá: xử lý bằng sửa công hoặc tính lại, không cần điều chỉnh hồi tố", { fieldErrors: { business_date: "Kỳ chưa khoá" } });
      const emp = (await ctx.q("SELECT employee_code FROM employments WHERE id = $1", [b.employment_id]))[0];
      const out = await ctx.tx(async (q) => {
        const target = await targetPeriodFor(q, env);
        const id = newId("tadj");
        const deltaDoc = { ...delta, reason_code: "MANUAL_RETRO" };
        await q.query("INSERT INTO time_adjustments (id, tenant_id, source_period_id, target_period, employment_id, business_date, delta, reason, source_ref, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,'proposed',$9,$10,1)", [id, ctx.tenant.id, period.id, target, b.employment_id, b.business_date, JSON.stringify(deltaDoc), b.reason, ctx.user.id, env.now]);
        const aprId = await insertApprovalRow(q, env, { kind: "time_adjustment", subject_type: "time_adjustment", subject_id: id, subject_hash: adjustmentHash(id, deltaDoc, target), title: `Điều chỉnh hồi tố ${emp?.employee_code ?? ""} ngày ${dmy(b.business_date)} (vào kỳ ${target})`, summary: b.reason, requested_by: ctx.user.id, requested_for_employment_id: b.employment_id, assignee_role: "hr_ops" });
        await ctx.audit(q, { action: "time_adjustment.proposed", object_type: "time_adjustment", object_id: id, summary: `Đề xuất điều chỉnh hồi tố ngày ${dmy(b.business_date)} vào kỳ ${target}; kỳ ${period.period} giữ nguyên`, reason: b.reason, after: deltaDoc });
        await ctx.outbox(q, { aggregate_type: "time_adjustment", aggregate_id: id, type: "TimeAdjustmentProposed", payload: { time_adjustment_id: id, source_period_id: period.id, target_period: target, employment_id: b.employment_id, business_date: b.business_date } });
        return { id, status: "proposed", source_period_id: period.id, target_period: target, delta: deltaDoc, approval_id: aprId, snapshot_unchanged: period.snapshot_id };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/time-adjustments/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /time-adjustments/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("time.close");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = DecideZ.parse(req.body ?? {});
      const t = (await ctx.q("SELECT ta.* FROM time_adjustments ta JOIN employments em ON em.id = ta.employment_id WHERE ta.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(t.employment_id);
      if (t.employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự duyệt điều chỉnh công của chính mình");
      const apr = await pendingApproval(q2(ctx), "time_adjustment", id);
      if (!apr || apr.state !== "pending") throw new DomainError("CONFLICT", "Điều chỉnh không còn chờ duyệt");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: b.decision, reason: b.reason ?? null, expected_subject_hash: b.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}

