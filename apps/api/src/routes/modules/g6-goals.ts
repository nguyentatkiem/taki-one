/**
 * G6 · M25/M39: mục tiêu và KPI cá nhân, cập nhật kết quả kèm bằng chứng, xác minh/phản hồi của quản lý, khoá đầu kỳ,
 * thay đổi sau khoá (phiên bản + lý do), phản hồi sai lệch, gợi ý của trợ lý hiệu suất, thẻ báo cáo trong chat.
 * Công thức theo packages/domain/src/kpi.ts (scoreMetric/scoreScorecard/validateWeights): không một công thức cho mọi KPI,
 * mục tiêu 0 hoặc thiếu dữ liệu → null + "Chưa đủ dữ liệu".
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, localParts, newId, scoreMetric, validateWeights } from "@taki/domain";
import { performanceSuggestions } from "@taki/ai";
import type { Ctx } from "../../context";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { requireConversationPost } from "../../lib/access";
import { emitCardUpdated, postCard } from "../../lib/messages";
import { notify } from "../../lib/notify";
import { registerCardResolver, type CardView } from "../../lib/cards";
import { withAiRun } from "../../lib/ai";
import {
  CYCLE_LABEL, DIRECTION_LABEL, GOAL_COLS, GOAL_STATUS_LABEL, KPI_COLS, NO_AUTO_HR_NOTE, NO_SURVEILLANCE_NOTE, SOURCE_LABEL, UPDATE_STATUS_LABEL,
  addFileRefs, bandOf, checkEvidenceFiles, denyGuest, iso, listPeriods, memberPeriodScore, metricOf, numOrNull, periodWindow, pickPeriod, previousPeriod, relationTo, scoreGoal,
  type GoalRow, type KpiRow, type PeriodRow
} from "./g6-shared";

const nf = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });

function fmtDateTime(ctx: Ctx, v: unknown): string {
  const s = iso(v);
  if (!s) return "N/A";
  const p = localParts(s, ctx.member.timezone || ctx.tenant.timezone);
  const [y, m, d] = p.date.split("-");
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} ${d}/${m}/${y}`;
}

export function kpiValueText(k: KpiRow): string {
  if (k.direction === "milestone") return k.milestones_total ? `${k.milestones_done ?? 0}/${k.milestones_total} ${k.unit ?? "mốc"}` : "Chưa khai báo mốc";
  if (k.direction === "binary") return k.actual === null || k.actual === undefined ? "Chưa xác nhận" : Number(k.actual) >= 1 ? "Đạt" : "Chưa đạt";
  const a = numOrNull(k.actual);
  const t = numOrNull(k.target);
  if (a === null) return "Chưa có số liệu";
  return `${nf.format(a)}${t !== null ? ` / ${nf.format(t)}` : ""}${k.unit ? ` ${k.unit}` : ""}`;
}

interface UpdateRow { id: string; kpi_id: string; value: unknown; milestones_done: number | null; note: string | null; evidence_file_ids: string[]; evidence_links: { label: string; url: string }[] | null; status: string; updated_by: string; created_at: unknown; reviewed_by: string | null; reviewed_at: unknown; review_note: string | null }
interface FeedbackRow { id: string; member_id: string; object_type: string; object_id: string; body: string; status: string; response: string | null; responded_by: string | null; created_at: unknown; resolved_at: unknown }

const UPDATE_COLS = "id, kpi_id, value, milestones_done, note, evidence_file_ids, evidence_links, status, updated_by, created_at, reviewed_by, reviewed_at, review_note";

/** Dữ liệu màn M25/M39 cho một thành viên và một kỳ (đã kiểm quyền ở route). */
export async function buildGoalsView(ctx: Ctx, memberId: string, rel: "self" | "manager", periods: PeriodRow[], p: PeriodRow) {
  const prev = previousPeriod(periods, p);
  const goals = await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE owner_member_id = $1 AND period_id = $2 AND status <> 'cancelled' ORDER BY created_at`, [memberId, p.id]);
  const goalIds = goals.map((g) => g.id);
  const kpis = goalIds.length ? await ctx.q<KpiRow>(`SELECT ${KPI_COLS} FROM kpis WHERE goal_id = ANY($1) ORDER BY position, id`, [goalIds]) : [];
  const kpiIds = kpis.map((k) => k.id);
  const updates = kpiIds.length ? await ctx.q<UpdateRow>(`SELECT ${UPDATE_COLS} FROM kpi_updates WHERE kpi_id = ANY($1) ORDER BY created_at DESC, id`, [kpiIds]) : [];
  const changes = goalIds.length ? await ctx.q<{ id: string; goal_id: string; kpi_id: string | null; field: string; old_value: string | null; new_value: string | null; reason: string; changed_by: string; version_no: number; created_at: unknown }>("SELECT id, goal_id, kpi_id, field, old_value, new_value, reason, changed_by, version_no, created_at FROM goal_changes WHERE goal_id = ANY($1) ORDER BY created_at DESC, id", [goalIds]) : [];
  const feedback = await ctx.q<FeedbackRow>("SELECT id, member_id, object_type, object_id, body, status, response, responded_by, created_at, resolved_at FROM performance_feedback WHERE member_id = $1 AND ((object_type = 'kpi' AND object_id = ANY($2)) OR (object_type = 'goal' AND object_id = ANY($3))) ORDER BY created_at DESC", [memberId, kpiIds, goalIds]);
  const prevScore = prev ? await memberPeriodScore(ctx, memberId, prev.id) : null;
  const map = await membersLite(ctx, [memberId, ...goals.flatMap((g) => [g.manager_member_id, g.locked_by]), ...kpis.map((k) => k.updated_by), ...updates.flatMap((u) => [u.updated_by, u.reviewed_by]), ...changes.map((c) => c.changed_by), ...feedback.map((f) => f.responded_by)]);
  const kpiTitle = new Map(kpis.map((k) => [k.id, k.title]));

  const updateView = (u: UpdateRow) => ({
    id: u.id, kpi_id: u.kpi_id, kpi_title: kpiTitle.get(u.kpi_id) ?? null, value: numOrNull(u.value), milestones_done: u.milestones_done, note: u.note, evidence_file_ids: u.evidence_file_ids ?? [], evidence_links: u.evidence_links ?? [],
    status: u.status, status_label: UPDATE_STATUS_LABEL[u.status] ?? u.status, updated_by: lite(map, u.updated_by), created_at: iso(u.created_at), reviewed_by: lite(map, u.reviewed_by), reviewed_at: iso(u.reviewed_at), review_note: u.review_note
  });
  const feedbackView = (f: FeedbackRow) => ({ id: f.id, object_type: f.object_type, object_id: f.object_id, object_title: kpiTitle.get(f.object_id) ?? goals.find((g) => g.id === f.object_id)?.title ?? null, body: f.body, status: f.status, status_label: f.status === "open" ? "Đang chờ phản hồi" : "Đã phản hồi", response: f.response, responded_by: lite(map, f.responded_by), created_at: iso(f.created_at), resolved_at: iso(f.resolved_at) });

  const goalViews = goals.map((g) => {
    const gk = kpis.filter((k) => k.goal_id === g.id);
    const sc = scoreGoal(g, gk);
    const weightError = validateWeights(gk.map((k) => Number(k.weight)));
    const gChanges = changes.filter((c) => c.goal_id === g.id);
    const iAmManager = rel === "manager" || g.manager_member_id === ctx.member.id;
    return {
      id: g.id,
      title: g.title,
      description: g.description,
      status: g.status,
      status_label: GOAL_STATUS_LABEL[g.status] ?? g.status,
      locked: g.status === "locked",
      locked_at: iso(g.locked_at),
      locked_by: lite(map, g.locked_by),
      manager: lite(map, g.manager_member_id),
      overachieve_cap: numOrNull(g.overachieve_cap),
      version: g.version,
      definition_version: gChanges.length ? Math.max(...gChanges.map((c) => c.version_no)) : 1,
      weight_sum: sc.weight_sum,
      weight_error: weightError,
      scorecard: { total: sc.total, reason_null: sc.reason_null, weight_sum: sc.weight_sum, partial_total: sc.total === null ? sc.partial_total : null, partial_note: sc.total === null ? "Phần tạm tính từ KPI đã có số liệu, chỉ để tham khảo, không thay thế điểm tổng" : null },
      can: {
        update: rel === "self" && (g.status === "locked" || g.status === "draft"),
        verify: iAmManager && rel !== "self",
        lock: g.status === "draft" && rel !== "self" && (iAmManager || ctx.has("review.cycle_manage")),
        change: (g.status === "locked" || g.status === "draft") && iAmManager && rel !== "self",
        feedback: rel === "self"
      },
      kpis: gk.map((k) => {
        const s = scoreMetric(metricOf(k, g.overachieve_cap));
        const ku = updates.filter((u) => u.kpi_id === k.id);
        const latest = ku[0] ?? null;
        const cap = numOrNull(k.cap) ?? numOrNull(g.overachieve_cap);
        return {
          id: k.id, goal_id: g.id, title: k.title, description: k.description, direction: k.direction, direction_label: DIRECTION_LABEL[k.direction], weight: Number(k.weight), unit: k.unit,
          target: numOrNull(k.target), baseline: numOrNull(k.baseline), actual: numOrNull(k.actual), milestones_total: k.milestones_total, milestones_done: k.milestones_done, value_text: kpiValueText(k),
          data_source: k.data_source, data_source_label: SOURCE_LABEL[k.data_source] ?? k.data_source, update_cycle: k.update_cycle, update_cycle_label: CYCLE_LABEL[k.update_cycle] ?? k.update_cycle,
          rule_text: k.rule_text, cap, cap_label: cap && cap > 1 ? `Tính vượt mục tiêu tối đa ${Math.round(cap * 100)}% (duyệt đầu kỳ)` : "Không tính vượt 100%",
          zero_target_rule: k.zero_target_rule, position: k.position, version: k.version, updated_at: iso(k.updated_at), updated_by: lite(map, k.updated_by),
          score: { completion: s.completion, contribution: s.contribution, rule: s.rule, reason_null: s.reason_null },
          evidence_file_ids: k.evidence_file_ids ?? [], evidence_links: k.evidence_links ?? [],
          latest_update: latest ? updateView(latest) : null,
          verification: latest?.status ?? "none",
          feedback_open: feedback.filter((f) => f.object_id === k.id && f.status === "open").length
        };
      }),
      changes: gChanges.map((c) => ({ id: c.id, kpi_id: c.kpi_id, kpi_title: c.kpi_id ? kpiTitle.get(c.kpi_id) ?? null : null, field: c.field, field_label: ({ weight: "Trọng số", target: "Mục tiêu", direction: "Hướng chỉ số", added: "Thêm KPI", removed: "Bỏ KPI", cap: "Trần vượt mục tiêu" } as Record<string, string>)[c.field] ?? c.field, old_value: c.old_value, new_value: c.new_value, reason: c.reason, changed_by: lite(map, c.changed_by), version_no: c.version_no, created_at: iso(c.created_at) }))
    };
  });

  const primary = goalViews[0] ?? null;
  const total = primary ? primary.scorecard.total : null;
  const reason = primary ? primary.scorecard.reason_null : "Chưa có mục tiêu trong kỳ";
  const delta = total !== null && prevScore && prevScore.total !== null ? Math.round((total - prevScore.total) * 10000) / 10000 : null;
  const evidenceIds = [...new Set(kpis.flatMap((k) => k.evidence_file_ids ?? []))];
  const me = lite(map, memberId);
  const lastUpdate = kpis.reduce<string | null>((a, k) => { const t = iso(k.updated_at); return !a || (t && t > a) ? t : a; }, null);
  return {
    data: {
      member: me,
      viewer_role: rel,
      period: { ...p, window: periodWindow(p, ctx.tenant.timezone) },
      periods: periods.map((x) => ({ code: x.code, label: x.label, status: x.status })),
      goals: goalViews,
      summary: {
        total,
        reason_null: total === null ? reason : null,
        partial_total: primary?.scorecard.partial_total ?? null,
        band: bandOf(ctx, total, reason),
        previous: prev ? { code: prev.code, label: prev.label, total: prevScore?.total ?? null, reason_null: prevScore?.reason_null ?? null } : null,
        delta_points: delta,
        delta_note: delta === null ? "Không đủ dữ liệu để so với kỳ trước" : "Chênh lệch theo điểm phần trăm so với kỳ trước",
        evidence_count: evidenceIds.length,
        verified_updates: updates.filter((u) => u.status === "verified").length,
        kpi_count: kpis.length,
        missing: goalViews.flatMap((g) => g.kpis.filter((k) => k.score.completion === null).map((k) => ({ kpi_id: k.id, title: k.title, reason: k.score.reason_null })))
      },
      evidence_file_ids: evidenceIds,
      updates: updates.slice(0, 50).map(updateView),
      feedback: feedback.map(feedbackView),
      definition: {
        formula: "Điểm tổng = Σ (tỷ lệ hoàn thành của từng KPI × trọng số) khi mọi KPI đủ dữ liệu và tổng trọng số đúng 100%.",
        rules: [
          "Càng cao càng tốt: thực tế / mục tiêu (mục tiêu > 0).",
          "Càng thấp càng tốt: mục tiêu / thực tế; mục tiêu 0 chỉ tính khi có quy tắc đã duyệt (ví dụ đạt 100% khi thực tế bằng 0).",
          "Nhị phân: đạt = 100%, chưa đạt = 0%. Mốc tiến độ: số mốc đạt / tổng mốc.",
          "Mục tiêu 0 chưa có quy tắc hoặc thiếu số liệu: hiển thị Chưa đủ dữ liệu, không chia cho 0, không mặc định đạt.",
          "Tính vượt mục tiêu chỉ khi có trần được cấu hình và duyệt đầu kỳ."
        ],
        principles: [NO_SURVEILLANCE_NOTE, NO_AUTO_HR_NOTE]
      }
    },
    meta: { as_of: lastUpdate, completeness: (total === null ? "partial" : "complete") as "partial" | "complete", missing_reasons: total === null && reason ? { total: reason } : undefined }
  };
}

async function loadKpi(ctx: Ctx, kpiId: string): Promise<{ k: KpiRow; g: GoalRow; rel: "self" | "manager" | null; goalManager: boolean } | null> {
  const k = (await ctx.q<KpiRow>(`SELECT ${KPI_COLS} FROM kpis WHERE id = $1`, [kpiId]))[0];
  if (!k) return null;
  const g = (await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE id = $1`, [k.goal_id]))[0];
  if (!g) return null;
  const rel = await relationTo(ctx, g.owner_member_id);
  return { k, g, rel, goalManager: g.manager_member_id === ctx.member.id };
}

async function loadGoal(ctx: Ctx, goalId: string) {
  const g = (await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE id = $1`, [goalId]))[0];
  if (!g) return null;
  const rel = await relationTo(ctx, g.owner_member_id);
  return { g, rel, goalManager: g.manager_member_id === ctx.member.id };
}

function goalLink(p: { code: string } | null, memberId: string | null, extra: Record<string, string> = {}): string {
  const sp = new URLSearchParams();
  if (p) sp.set("period", p.code);
  if (memberId) sp.set("member_id", memberId);
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  return `/performance/goals?${sp.toString()}`;
}

async function periodOf(ctx: Ctx, periodId: string): Promise<PeriodRow | null> {
  return (await listPeriods(ctx)).find((p) => p.id === periodId) ?? null;
}

const zLink = z.strictObject({ label: z.string().trim().min(1).max(120), url: z.string().trim().max(500).regex(/^https?:\/\/\S+$/i, "Chỉ nhận liên kết http(s)") });

export async function registerGoals(app: FastifyInstance) {
  /** M25: mục tiêu + KPI của tôi (mặc định) hoặc của người tôi quản lý trực tiếp. Người khác → 404. */
  app.get("/api/v1/performance/goals", async (req, reply) => {
    const ctx = req.ctx;
    denyGuest(ctx);
    ctx.require("performance.self");
    const q = z.object({ period: z.string().max(40).optional(), member_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const memberId = q.member_id || ctx.member.id;
    const rel = await relationTo(ctx, memberId);
    if (!rel) throw new DomainError("NOT_FOUND");
    const periods = await listPeriods(ctx);
    const p = pickPeriod(periods, q.period, ctx.today());
    const v = await buildGoalsView(ctx, memberId, rel, periods, p);
    return sendOk(reply, { ...v.data, team: await teamPicker(ctx) }, ctx.meta({ ...v.meta, warnings: [NO_SURVEILLANCE_NOTE] }));
  });

  /** Cập nhật kết quả KPI (chủ sở hữu KPI): giá trị hoặc mốc, ghi chú, bằng chứng tệp/liên kết. */
  app.post("/api/v1/performance/kpis/:id/updates", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/kpis/:id/updates", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({
        value: z.number().finite().nullable().optional(),
        milestones_done: z.number().int().min(0).nullable().optional(),
        note: z.string().trim().min(1, "Nhập ghi chú cho lần cập nhật").max(2000),
        evidence_file_ids: z.array(z.string().max(80)).max(10).default([]),
        evidence_links: z.array(zLink).max(5).default([]),
        expected_version: z.number().int()
      }).parse(req.body ?? {});
      const r = await loadKpi(ctx, (req.params as { id: string }).id);
      if (!r || (!r.rel && !r.goalManager)) throw new DomainError("NOT_FOUND");
      if (r.rel !== "self") throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách KPI cập nhật kết quả; quản lý xác minh hoặc phản hồi sai lệch");
      const { k, g } = r;
      if (g.status !== "locked" && g.status !== "draft") throw new DomainError("CONFLICT", "Mục tiêu đã đóng kỳ, không cập nhật được kết quả");
      let actual: number | null = numOrNull(k.actual);
      let mDone: number | null = k.milestones_done;
      if (k.direction === "milestone") {
        if (body.milestones_done === undefined || body.milestones_done === null) throw new DomainError("VALIDATION_FAILED", "Nhập số mốc đã đạt", { fieldErrors: { milestones_done: "Bắt buộc với KPI mốc tiến độ" } });
        if (k.milestones_total !== null && body.milestones_done > k.milestones_total) throw new DomainError("VALIDATION_FAILED", `Số mốc đạt không vượt quá ${k.milestones_total}`, { fieldErrors: { milestones_done: `Tối đa ${k.milestones_total}` } });
        mDone = body.milestones_done;
      } else {
        if (body.value === undefined || body.value === null) throw new DomainError("VALIDATION_FAILED", "Nhập giá trị thực tế", { fieldErrors: { value: "Bắt buộc" } });
        if (k.direction === "binary" && body.value !== 0 && body.value !== 1) throw new DomainError("VALIDATION_FAILED", "KPI nhị phân chỉ nhận 1 (đạt) hoặc 0 (chưa đạt)", { fieldErrors: { value: "0 hoặc 1" } });
        actual = body.value;
      }
      const refs = await checkEvidenceFiles(ctx, body.evidence_file_ids, { type: "goal", id: g.id });
      const period = await periodOf(ctx, g.period_id);
      const updId = newId("kpu");
      const now = ctx.nowIso();
      const evidenceIds = [...new Set([...(k.evidence_file_ids ?? []), ...body.evidence_file_ids])];
      const links = [...(k.evidence_links ?? []), ...body.evidence_links].slice(-20);
      const managerId = g.manager_member_id;
      const res = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE kpis SET actual = $2, milestones_done = $3, evidence_file_ids = $4, evidence_links = $5, updated_by = $6, updated_at = $7, version = version + 1 WHERE id = $1 AND version = $8 RETURNING version", [k.id, actual, mDone, evidenceIds, JSON.stringify(links), ctx.member.id, now, body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `KPI đã thay đổi (phiên bản hiện tại ${k.version}), tải lại trước khi cập nhật`, { currentVersion: k.version });
        await q.query(`INSERT INTO kpi_updates (id, tenant_id, kpi_id, value, milestones_done, note, evidence_file_ids, evidence_links, status, updated_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'submitted',$9,$10)`, [updId, ctx.tenant.id, k.id, k.direction === "milestone" ? null : actual, k.direction === "milestone" ? mDone : null, body.note, body.evidence_file_ids, JSON.stringify(body.evidence_links), ctx.member.id, now]);
        await addFileRefs(ctx, q, refs, { type: "goal", id: g.id });
        const rr = await q.query<{ id: string; version: number }>("UPDATE report_requests SET status = 'submitted', submitted_update_id = $3, submitted_at = $4, updated_at = $4, version = version + 1 WHERE kpi_id = $1 AND member_id = $2 AND status = 'pending' RETURNING id, version", [k.id, ctx.member.id, updId, now]);
        await ctx.audit(q, { action: "kpi.update", object_type: "kpi", object_id: k.id, summary: `Cập nhật KPI "${k.title}": ${k.direction === "milestone" ? `${mDone}/${k.milestones_total} mốc` : actual}`, before: { actual: numOrNull(k.actual), milestones_done: k.milestones_done }, after: { actual, milestones_done: mDone } });
        await ctx.outbox(q, { aggregate_type: "kpi", aggregate_id: k.id, aggregate_version: u.rows[0].version, type: "kpi.updated", payload: { kpi_id: k.id, goal_id: g.id, update_id: updId } });
        if (managerId && managerId !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [managerId], category: "task", kind: "kpi.update_submitted", title: `${ctx.member.display_name} cập nhật KPI "${k.title}"`, body: "Kết quả mới chờ bạn xác minh hoặc phản hồi sai lệch.", link: goalLink(period, g.owner_member_id), object_type: "goal", object_id: g.id, actor_member_id: ctx.member.id, dedupe_key: `kpi.update:${updId}`, at: now });
        return { version: u.rows[0].version, reports: rr.rows };
      });
      ctx.emit({ to: [ctx.member.id, ...(managerId ? [managerId] : [])], type: "performance.updated", data: { goal_id: g.id, kpi_id: k.id } });
      for (const rr of res.reports) await emitCardUpdated(ctx, "report", rr.id, rr.version);
      return { status: 201, body: { data: { id: updId, kpi_id: k.id, kpi_version: res.version, status: "submitted", status_label: UPDATE_STATUS_LABEL.submitted, report_requests_submitted: res.reports.map((x) => x.id) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Quản lý xác minh hoặc phản hồi sai lệch một lần cập nhật KPI. Nhân viên không tự xác minh. */
  for (const action of ["verify", "dispute"] as const) {
    app.post(`/api/v1/performance/kpi-updates/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /performance/kpi-updates/:id/${action}`, async () => {
        const ctx = req.ctx;
        denyGuest(ctx);
        const body = z.strictObject({ reason: z.string().trim().max(1000).optional(), note: z.string().trim().max(1000).optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
        const reason = (body.reason ?? body.note ?? "").trim();
        if (action === "dispute" && reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Nêu lý do phản hồi sai lệch (ít nhất 5 ký tự)", { fieldErrors: { reason: "Bắt buộc" } });
        const u = (await ctx.q<UpdateRow>(`SELECT ${UPDATE_COLS} FROM kpi_updates WHERE id = $1`, [(req.params as { id: string }).id]))[0];
        if (!u) throw new DomainError("NOT_FOUND");
        const r = await loadKpi(ctx, u.kpi_id);
        if (!r || (!r.rel && !r.goalManager)) throw new DomainError("NOT_FOUND");
        if (r.rel === "self") throw new DomainError("SCOPE_DENIED", "Nhân viên không tự xác minh kết quả của mình");
        if (u.status !== "submitted") throw new DomainError("ALREADY_DECIDED", "Lần cập nhật này đã được xác minh hoặc phản hồi");
        const status = action === "verify" ? "verified" : "disputed";
        const period = await periodOf(ctx, r.g.period_id);
        await ctx.tx(async (q) => {
          const x = await q.query("UPDATE kpi_updates SET status = $2, reviewed_by = $3, reviewed_at = $4, review_note = $5 WHERE id = $1 AND status = 'submitted' RETURNING id", [u.id, status, ctx.member.id, ctx.nowIso(), reason || null]);
          if (!x.rows.length) throw new DomainError("ALREADY_DECIDED", "Lần cập nhật này đã được xác minh hoặc phản hồi");
          await ctx.audit(q, { action: `kpi_update.${action}`, object_type: "kpi_update", object_id: u.id, summary: `${action === "verify" ? "Xác minh" : "Phản hồi sai lệch"} kết quả KPI "${r.k.title}"`, reason: reason || null });
          await ctx.outbox(q, { aggregate_type: "kpi", aggregate_id: r.k.id, type: `kpi.update_${status}`, payload: { kpi_id: r.k.id, update_id: u.id } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.g.owner_member_id], category: "task", kind: `kpi.update_${status}`, title: action === "verify" ? `Kết quả KPI "${r.k.title}" đã được xác minh` : `Quản lý phản hồi sai lệch KPI "${r.k.title}"`, body: reason || null, link: goalLink(period, null), object_type: "goal", object_id: r.g.id, actor_member_id: ctx.member.id, dedupe_key: `kpi.review:${u.id}`, at: ctx.nowIso() });
        });
        ctx.emit({ to: [ctx.member.id, r.g.owner_member_id], type: "performance.updated", data: { goal_id: r.g.id, kpi_id: r.k.id } });
        return { status: 200, body: { data: { id: u.id, status, status_label: UPDATE_STATUS_LABEL[status] }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  /** Khoá mục tiêu đầu kỳ (quản lý hoặc HR quản lý chu kỳ). Tổng trọng số phải đúng 100%. */
  app.post("/api/v1/performance/goals/:id/lock", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/goals/:id/lock", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      const r = await loadGoal(ctx, (req.params as { id: string }).id);
      const canHr = ctx.has("review.cycle_manage");
      if (!r || (!r.rel && !r.goalManager && !canHr)) throw new DomainError("NOT_FOUND");
      if (r.rel === "self" && !r.goalManager) throw new DomainError("SCOPE_DENIED", "Nhân viên không tự khoá mục tiêu; quản lý hoặc Nhân sự khoá sau khi thống nhất");
      const { g } = r;
      if (g.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Mục tiêu đã thay đổi (phiên bản hiện tại ${g.version})`, { currentVersion: g.version });
      assertTransition("goal", g.status, "locked");
      const kpis = await ctx.q<KpiRow>(`SELECT ${KPI_COLS} FROM kpis WHERE goal_id = $1`, [g.id]);
      if (!kpis.length) throw new DomainError("VALIDATION_FAILED", "Mục tiêu chưa có KPI");
      const werr = validateWeights(kpis.map((k) => Number(k.weight)));
      if (werr) throw new DomainError("VALIDATION_FAILED", werr, { fieldErrors: { weight: werr } });
      const warnings = kpis.filter((k) => k.direction === "lower_better" && numOrNull(k.target) === 0 && k.zero_target_rule !== "exact_zero_full").map((k) => `KPI "${k.title}" có mục tiêu 0 nhưng chưa có quy tắc tính: sẽ hiển thị Chưa đủ dữ liệu`);
      const now = ctx.nowIso();
      const v = await ctx.tx(async (q) => {
        const x = await q.query<{ version: number }>("UPDATE goals SET status = 'locked', locked_at = $2, locked_by = $3, updated_at = $2, version = version + 1 WHERE id = $1 AND version = $4 AND status = 'draft' RETURNING version", [g.id, now, ctx.member.id, body.expected_version]);
        if (!x.rows.length) throw new DomainError("VERSION_CONFLICT", "Mục tiêu đã thay đổi, tải lại trước khi khoá");
        await ctx.audit(q, { action: "goal.lock", object_type: "goal", object_id: g.id, summary: `Khoá mục tiêu đầu kỳ "${g.title}"` });
        await ctx.outbox(q, { aggregate_type: "goal", aggregate_id: g.id, aggregate_version: x.rows[0].version, type: "goal.locked", payload: { goal_id: g.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [g.owner_member_id], category: "system", kind: "goal.locked", title: `Mục tiêu "${g.title}" đã được khoá đầu kỳ`, body: "Mọi thay đổi trọng số hoặc mục tiêu sau khi khoá đều có phiên bản và lý do.", link: goalLink(null, null), object_type: "goal", object_id: g.id, actor_member_id: ctx.member.id, at: now });
        return x.rows[0].version;
      });
      ctx.emit({ to: [ctx.member.id, g.owner_member_id], type: "performance.updated", data: { goal_id: g.id } });
      return { status: 200, body: { data: { id: g.id, status: "locked", version: v }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );

  /** Thay đổi trọng số/mục tiêu/trần/hướng. Mục tiêu đã khoá: bắt buộc lý do, tạo phiên bản, tổng trọng số vẫn đúng 100%. */
  app.post("/api/v1/performance/goals/:id/changes", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/goals/:id/changes", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const zItem = z.strictObject({ kpi_id: z.string().max(80), field: z.enum(["weight", "target", "cap", "direction"]), new_value: z.union([z.number().finite(), z.string().max(40), z.null()]) });
      const body = z.strictObject({ items: z.array(zItem).min(1).max(20).optional(), kpi_id: z.string().max(80).optional(), field: z.enum(["weight", "target", "cap", "direction"]).optional(), new_value: z.union([z.number().finite(), z.string().max(40), z.null()]).optional(), reason: z.string().trim().max(1000).optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const items = body.items ?? (body.kpi_id && body.field ? [{ kpi_id: body.kpi_id, field: body.field, new_value: body.new_value ?? null }] : []);
      if (!items.length) throw new DomainError("VALIDATION_FAILED", "Chưa có thay đổi nào", { fieldErrors: { items: "Bắt buộc" } });
      const r = await loadGoal(ctx, (req.params as { id: string }).id);
      if (!r || (!r.rel && !r.goalManager)) throw new DomainError("NOT_FOUND");
      if (r.rel === "self" && !r.goalManager) throw new DomainError("SCOPE_DENIED", "Nhân viên đề nghị điều chỉnh qua Phản hồi sai lệch; quản lý thực hiện thay đổi");
      const { g } = r;
      if (g.status !== "locked" && g.status !== "draft") throw new DomainError("CONFLICT", "Mục tiêu đã đóng kỳ, không thay đổi được");
      const locked = g.status === "locked";
      const reason = (body.reason ?? "").trim();
      if (locked && reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Mục tiêu đã khoá: thay đổi cần lý do (ít nhất 5 ký tự)", { fieldErrors: { reason: "Bắt buộc khi mục tiêu đã khoá" } });
      if (g.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Mục tiêu đã thay đổi (phiên bản hiện tại ${g.version})`, { currentVersion: g.version });
      const kpis = await ctx.q<KpiRow>(`SELECT ${KPI_COLS} FROM kpis WHERE goal_id = $1`, [g.id]);
      const next = new Map(kpis.map((k) => [k.id, { ...k }]));
      const applied: { kpi_id: string; field: string; old_value: string | null; new_value: string | null }[] = [];
      for (const it of items) {
        const k = next.get(it.kpi_id);
        if (!k) throw new DomainError("VALIDATION_FAILED", "KPI không thuộc mục tiêu này", { fieldErrors: { kpi_id: it.kpi_id } });
        const num = it.new_value === null || it.new_value === "" ? null : Number(it.new_value);
        let oldV: unknown;
        let newV: unknown;
        if (it.field === "weight") {
          if (num === null || !Number.isFinite(num) || num <= 0 || num > 100) throw new DomainError("VALIDATION_FAILED", "Trọng số phải trong khoảng (0, 100]", { fieldErrors: { new_value: "Trọng số không hợp lệ" } });
          oldV = k.weight; newV = num; k.weight = num;
        } else if (it.field === "target") {
          if (num !== null && !Number.isFinite(num)) throw new DomainError("VALIDATION_FAILED", "Mục tiêu phải là số", { fieldErrors: { new_value: "Không hợp lệ" } });
          oldV = k.target; newV = num; k.target = num;
        } else if (it.field === "cap") {
          if (num !== null && (!Number.isFinite(num) || num < 1 || num > 3)) throw new DomainError("VALIDATION_FAILED", "Trần vượt mục tiêu trong khoảng 1 đến 3 (100% đến 300%)", { fieldErrors: { new_value: "Không hợp lệ" } });
          oldV = k.cap; newV = num; k.cap = num;
        } else {
          const d = String(it.new_value ?? "");
          if (!["higher_better", "lower_better", "binary", "milestone"].includes(d)) throw new DomainError("VALIDATION_FAILED", "Hướng chỉ số không hợp lệ", { fieldErrors: { new_value: "Không hợp lệ" } });
          oldV = k.direction; newV = d; k.direction = d as KpiRow["direction"];
        }
        applied.push({ kpi_id: k.id, field: it.field, old_value: oldV === null || oldV === undefined ? null : String(oldV), new_value: newV === null || newV === undefined ? null : String(newV) });
      }
      const werr = validateWeights([...next.values()].map((k) => Number(k.weight)));
      if (locked && werr) throw new DomainError("VALIDATION_FAILED", `${werr}. Điều chỉnh đồng thời các trọng số liên quan trong cùng một lần thay đổi.`, { fieldErrors: { weight: werr } });
      const maxV = (await ctx.q<{ v: number | null }>("SELECT max(version_no)::int AS v FROM goal_changes WHERE goal_id = $1", [g.id]))[0]?.v ?? 1;
      const versionNo = locked ? maxV + 1 : null;
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const x = await q.query<{ version: number }>("UPDATE goals SET updated_at = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING version", [g.id, now, body.expected_version]);
        if (!x.rows.length) throw new DomainError("VERSION_CONFLICT", "Mục tiêu đã thay đổi, tải lại trước khi điều chỉnh");
        for (const k of next.values()) {
          if (!applied.some((a) => a.kpi_id === k.id)) continue;
          await q.query("UPDATE kpis SET weight = $2, target = $3, cap = $4, direction = $5, updated_at = $6, version = version + 1 WHERE id = $1", [k.id, Number(k.weight), numOrNull(k.target), numOrNull(k.cap), k.direction, now]);
        }
        if (locked) for (const a of applied) await q.query("INSERT INTO goal_changes (id, tenant_id, goal_id, kpi_id, field, old_value, new_value, reason, changed_by, version_no, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("gch"), ctx.tenant.id, g.id, a.kpi_id, a.field, a.old_value, a.new_value, reason, ctx.member.id, versionNo, now]);
        await ctx.audit(q, { action: "goal.change", object_type: "goal", object_id: g.id, summary: `Điều chỉnh ${applied.length} thông số mục tiêu "${g.title}"${versionNo ? ` (phiên bản ${versionNo})` : ""}`, reason: reason || null, before: applied.map((a) => ({ kpi_id: a.kpi_id, field: a.field, value: a.old_value })), after: applied.map((a) => ({ kpi_id: a.kpi_id, field: a.field, value: a.new_value })) });
        await ctx.outbox(q, { aggregate_type: "goal", aggregate_id: g.id, aggregate_version: x.rows[0].version, type: "goal.changed", payload: { goal_id: g.id, version_no: versionNo } });
        if (g.owner_member_id !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [g.owner_member_id], category: "system", kind: "goal.changed", title: `Mục tiêu "${g.title}" được điều chỉnh${versionNo ? ` (phiên bản ${versionNo})` : ""}`, body: reason || null, link: goalLink(null, null), object_type: "goal", object_id: g.id, actor_member_id: ctx.member.id, dedupe_key: `goal.change:${g.id}:${x.rows[0].version}`, at: now });
        return x.rows[0].version;
      });
      ctx.emit({ to: [ctx.member.id, g.owner_member_id], type: "performance.updated", data: { goal_id: g.id } });
      return { status: 200, body: { data: { goal_id: g.id, version: out, version_no: versionNo, changes: applied, weight_sum: Math.round([...next.values()].reduce((s, k) => s + Number(k.weight), 0) * 1000) / 1000, weight_error: werr }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phản hồi sai lệch (nhân viên) về cách tính, nguồn dữ liệu, thống kê đội nhóm hoặc đánh giá. */
  app.post("/api/v1/performance/feedback", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/feedback", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ object_type: z.enum(["kpi", "goal", "task_stat", "review"]), object_id: z.string().trim().min(1).max(120), body: z.string().trim().min(5, "Mô tả sai lệch ít nhất 5 ký tự").max(2000) }).parse(req.body ?? {});
      let notifyTo: string[] = [];
      let link: string | null = null;
      if (body.object_type === "kpi" || body.object_type === "goal") {
        const r = body.object_type === "kpi" ? await loadKpi(ctx, body.object_id) : await loadGoal(ctx, body.object_id);
        if (!r || (!r.rel && !r.goalManager)) throw new DomainError("NOT_FOUND");
        if (r.rel !== "self") throw new DomainError("SCOPE_DENIED", "Phản hồi sai lệch do người phụ trách mục tiêu gửi; quản lý trả lời phản hồi");
        notifyTo = [r.g.manager_member_id, ctx.member.manager_id].filter(Boolean) as string[];
        link = goalLink(null, ctx.member.id);
      } else if (body.object_type === "review") {
        const rv = (await ctx.q<{ member_id: string; manager_member_id: string }>("SELECT member_id, manager_member_id FROM reviews WHERE id = $1", [body.object_id]))[0];
        if (!rv || (rv.member_id !== ctx.member.id && rv.manager_member_id !== ctx.member.id)) throw new DomainError("NOT_FOUND");
        notifyTo = [rv.member_id === ctx.member.id ? rv.manager_member_id : rv.member_id];
        link = `/performance/reviews?review_id=${body.object_id}`;
      } else {
        const [dep] = body.object_id.split(":");
        const d = (await ctx.q<{ id: string; head_member_id: string | null }>("SELECT id, head_member_id FROM departments WHERE id = $1", [dep]))[0];
        if (!d || (ctx.member.department_id !== d.id && d.head_member_id !== ctx.member.id && !ctx.has("performance.org_trends"))) throw new DomainError("NOT_FOUND");
        notifyTo = d.head_member_id ? [d.head_member_id] : [];
        link = `/performance/team?department_id=${d.id}`;
      }
      const id = newId("pfb");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO performance_feedback (id, tenant_id, member_id, object_type, object_id, body, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,'open',$7)", [id, ctx.tenant.id, ctx.member.id, body.object_type, body.object_id, body.body, ctx.nowIso()]);
        await ctx.audit(q, { action: "performance.feedback", object_type: body.object_type, object_id: body.object_id, summary: "Gửi phản hồi sai lệch về số liệu hiệu suất" });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: notifyTo, category: "task", kind: "performance.feedback", title: `${ctx.member.display_name} gửi phản hồi sai lệch`, body: body.body.slice(0, 140), link, object_type: body.object_type, object_id: body.object_id, actor_member_id: ctx.member.id, dedupe_key: `pfb:${id}`, at: ctx.nowIso() });
      });
      ctx.emit({ to: [ctx.member.id, ...notifyTo], type: "performance.updated", data: { feedback_id: id } });
      return { status: 201, body: { data: { id, status: "open" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Quản lý trả lời phản hồi sai lệch. */
  app.post("/api/v1/performance/feedback/:id/respond", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/feedback/:id/respond", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ response: z.string().trim().min(2).max(2000), resolve: z.boolean().default(true) }).parse(req.body ?? {});
      const f = (await ctx.q<FeedbackRow>("SELECT id, member_id, object_type, object_id, body, status, response, responded_by, created_at, resolved_at FROM performance_feedback WHERE id = $1", [(req.params as { id: string }).id]))[0];
      if (!f) throw new DomainError("NOT_FOUND");
      let allowed = false;
      if (f.object_type === "kpi" || f.object_type === "goal") {
        const r = f.object_type === "kpi" ? await loadKpi(ctx, f.object_id) : await loadGoal(ctx, f.object_id);
        allowed = Boolean(r && (r.rel === "manager" || r.goalManager));
      } else if (f.object_type === "review") {
        allowed = (await ctx.q("SELECT 1 FROM reviews WHERE id = $1 AND manager_member_id = $2", [f.object_id, ctx.member.id])).length > 0;
      } else {
        allowed = (await ctx.q("SELECT 1 FROM departments WHERE id = $1 AND head_member_id = $2", [f.object_id.split(":")[0], ctx.member.id])).length > 0;
      }
      if (!allowed) {
        if (f.member_id === ctx.member.id) throw new DomainError("SCOPE_DENIED", "Quản lý trả lời phản hồi sai lệch");
        throw new DomainError("NOT_FOUND");
      }
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE performance_feedback SET response = $2, responded_by = $3, status = $4, resolved_at = $5 WHERE id = $1", [f.id, body.response, ctx.member.id, body.resolve ? "resolved" : "open", body.resolve ? now : null]);
        await ctx.audit(q, { action: "performance.feedback_respond", object_type: "performance_feedback", object_id: f.id, summary: "Trả lời phản hồi sai lệch" });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [f.member_id], category: "task", kind: "performance.feedback_response", title: "Quản lý đã trả lời phản hồi sai lệch của bạn", body: body.response.slice(0, 140), link: f.object_type === "review" ? `/performance/reviews?review_id=${f.object_id}` : "/performance/goals", object_type: f.object_type, object_id: f.object_id, actor_member_id: ctx.member.id, dedupe_key: `pfb.resp:${f.id}:${now}`, at: now });
      });
      ctx.emit({ to: [ctx.member.id, f.member_id], type: "performance.updated", data: { feedback_id: f.id } });
      return { status: 200, body: { data: { id: f.id, status: body.resolve ? "resolved" : "open" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Trợ lý hiệu suất: nhắc thiếu bằng chứng, dữ liệu thiếu, gợi ý hỗ trợ. Chỉ dựa trên mục tiêu, kết quả và bằng chứng. */
  app.get("/api/v1/performance/suggestions", async (req, reply) => {
    const ctx = req.ctx;
    denyGuest(ctx);
    ctx.require("performance.self", "ai.use");
    const q = z.object({ period: z.string().max(40).optional() }).parse(req.query ?? {});
    const periods = await listPeriods(ctx);
    const p = pickPeriod(periods, q.period, ctx.today());
    const goals = await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE owner_member_id = $1 AND period_id = $2 AND status <> 'cancelled' ORDER BY created_at`, [ctx.member.id, p.id]);
    const kpis = goals.length ? await ctx.q<KpiRow>(`SELECT ${KPI_COLS} FROM kpis WHERE goal_id = ANY($1) ORDER BY position`, [goals.map((g) => g.id)]) : [];
    const latest = kpis.length ? await ctx.q<{ kpi_id: string; status: string }>("SELECT DISTINCT ON (kpi_id) kpi_id, status FROM kpi_updates WHERE kpi_id = ANY($1) ORDER BY kpi_id, created_at DESC", [kpis.map((k) => k.id)]) : [];
    const metrics = kpis.map((k) => {
      const g = goals.find((x) => x.id === k.goal_id)!;
      const s = scoreMetric(metricOf(k, g.overachieve_cap));
      return { id: k.id, title: k.title, completion: s.completion, reason_null: s.reason_null, has_evidence: (k.evidence_file_ids?.length ?? 0) + (k.evidence_links?.length ?? 0) > 0, verified: latest.find((l) => l.kpi_id === k.id)?.status === "verified", version: k.version };
    });
    const key = `perfsug:${ctx.member.id}:${p.code}:${metrics.map((m) => `${m.id}.${m.version}.${m.verified ? 1 : 0}`).join(",")}`;
    const run = await withAiRun(ctx, { kind: "performance.suggestions", agent_key: "performance", title: `Gợi ý cải thiện hiệu suất ${p.label}`, scope: { member_id: ctx.member.id, period: p.code }, input_redacted: { period: p.code, kpi_count: metrics.length }, input_chars: JSON.stringify(metrics).length, idempotency_key: key.slice(0, 250) }, async () => {
      const items: { kind: string; text: string }[] = metrics.length ? performanceSuggestions({ metrics }) : [{ kind: "missing_data", text: "Chưa có mục tiêu trong kỳ. Trao đổi với quản lý để thống nhất mục tiêu và KPI." }];
      const unverified = metrics.filter((m) => m.completion !== null && !m.verified);
      if (unverified.length) items.splice(Math.max(0, items.length - 1), 0, { kind: "unverified", text: `${unverified.map((m) => `"${m.title}"`).join(", ")} có kết quả chưa được quản lý xác minh: phần gợi ý cho các KPI này chỉ mang tính tạm thời.` });
      return { items, basis: "Chỉ dựa trên mục tiêu đã thống nhất, kết quả đã cập nhật (ưu tiên kết quả đã xác minh) và bằng chứng đính kèm. Không dựa trên số tin nhắn, giờ online, camera hay cảm xúc; không dùng để tự động tăng giảm lương hay kỷ luật." };
    });
    return sendOk(reply, { run_id: run.run_id, cost_vnd: run.cost_vnd, model: run.model, period: { code: p.code, label: p.label }, items: run.output.items, basis: run.output.basis, sources: metrics.map((m) => ({ kind: "kpi", id: m.id, title: m.title, completion: m.completion, reason_null: m.reason_null, verified: m.verified, has_evidence: m.has_evidence, link: goalLink(p, null) })) }, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Gợi ý là đề xuất tham khảo của trợ lý, không phải đánh giá chính thức."] }));
  });

  /** Thẻ báo cáo: quản lý yêu cầu nhân viên báo cáo số liệu KPI trong một hội thoại. */
  app.post("/api/v1/performance/report-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/report-requests", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ conversation_id: z.string().max(80), member_id: z.string().max(80), kpi_id: z.string().max(80), period: z.string().max(40), due_at: z.string().datetime({ offset: true }).nullable().optional() }).parse(req.body ?? {});
      await requireConversationPost(ctx, body.conversation_id);
      const r = await loadKpi(ctx, body.kpi_id);
      if (!r || r.g.owner_member_id !== body.member_id || (!r.rel && !r.goalManager)) throw new DomainError("NOT_FOUND");
      if (r.rel === "self") throw new DomainError("SCOPE_DENIED", "Quản lý gửi yêu cầu báo cáo cho người mình quản lý");
      const periods = await listPeriods(ctx);
      const p = pickPeriod(periods, body.period, ctx.today());
      if (p.id !== r.g.period_id) throw new DomainError("VALIDATION_FAILED", "KPI không thuộc kỳ đã chọn", { fieldErrors: { period: "Không khớp kỳ của KPI" } });
      const inConv = await ctx.q("SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [body.conversation_id, body.member_id]);
      if (!inConv.length) throw new DomainError("VALIDATION_FAILED", "Người báo cáo không ở trong hội thoại này", { fieldErrors: { member_id: "Không phải thành viên hội thoại" } });
      const dup = await ctx.q("SELECT id FROM report_requests WHERE kpi_id = $1 AND member_id = $2 AND period_id = $3 AND status = 'pending'", [body.kpi_id, body.member_id, p.id]);
      if (dup.length) throw new DomainError("CONFLICT", "Đã có yêu cầu báo cáo đang chờ cho KPI này", { context: { report_request_id: dup[0].id } });
      const id = newId("rpt");
      const now = ctx.nowIso();
      const msg = await ctx.tx(async (q) => {
        await q.query("INSERT INTO report_requests (id, tenant_id, conversation_id, requested_by, member_id, kpi_id, period_id, due_at, status, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$9,1)", [id, ctx.tenant.id, body.conversation_id, ctx.member.id, body.member_id, body.kpi_id, p.id, body.due_at ?? null, now]);
        const m = await postCard(ctx, q, body.conversation_id, { type: "report", object_id: id, version: 1, body: `Yêu cầu báo cáo KPI "${r.k.title}" kỳ ${p.label}` });
        await q.query("UPDATE report_requests SET message_id = $2 WHERE id = $1", [id, m.id]);
        await ctx.audit(q, { action: "report_request.create", object_type: "report_request", object_id: id, summary: `Yêu cầu báo cáo KPI "${r.k.title}" kỳ ${p.label}` });
        await ctx.outbox(q, { aggregate_type: "report_request", aggregate_id: id, type: "report_request.created", payload: { id, kpi_id: body.kpi_id, member_id: body.member_id, conversation_id: body.conversation_id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.member_id], category: "task", kind: "report.requested", title: `${ctx.member.display_name} yêu cầu báo cáo KPI "${r.k.title}"`, body: body.due_at ? `Hạn gửi ${fmtDateTime(ctx, body.due_at)}` : null, link: goalLink(p, null, { update: body.kpi_id }), object_type: "report_request", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `report:${id}`, at: now });
        return m;
      });
      const card = (await resolveReportCards(ctx, [id])).get(id) ?? null;
      return { status: 201, body: { data: { id, message_id: msg.id, conversation_id: body.conversation_id, card }, meta: ctx.meta() } };
    }, { required: true })
  );

  registerCardResolver("report", resolveReportCards);
}

/** Danh sách người tôi quản lý trực tiếp (bộ chọn trên M25). */
async function teamPicker(ctx: Ctx) {
  const ids = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE manager_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY display_name", [ctx.member.id])).map((r) => r.id);
  const map = await membersLite(ctx, ids);
  return ids.map((id) => map.get(id)).filter(Boolean);
}

/** Thẻ báo cáo theo người xem: người báo cáo, người yêu cầu, quản lý trực tiếp hoặc quản lý mục tiêu. Người khác → null. */
async function resolveReportCards(ctx: Ctx, ids: string[]): Promise<Map<string, CardView | null>> {
  const out = new Map<string, CardView | null>();
  if (!ids.length) return out;
  const rows = await ctx.q<{ id: string; conversation_id: string; requested_by: string; member_id: string; kpi_id: string; period_id: string; due_at: unknown; status: string; submitted_at: unknown; version: number }>("SELECT id, conversation_id, requested_by, member_id, kpi_id, period_id, due_at, status, submitted_at, version FROM report_requests WHERE id = ANY($1)", [ids]);
  const periods = await listPeriods(ctx);
  const map = await membersLite(ctx, rows.flatMap((r) => [r.member_id, r.requested_by]));
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r || ctx.isGuest) { out.set(id, null); continue; }
    const kr = await loadKpi(ctx, r.kpi_id);
    const isOwner = r.member_id === ctx.member.id;
    const isMgr = r.requested_by === ctx.member.id || Boolean(kr && (kr.rel === "manager" || kr.goalManager));
    if (!kr || (!isOwner && !isMgr)) { out.set(id, null); continue; }
    const p = periods.find((x) => x.id === r.period_id) ?? null;
    const overdue = r.status === "pending" && r.due_at && Date.parse(iso(r.due_at)!) < ctx.now().getTime();
    const st = r.status === "pending" ? (overdue ? "overdue" : "pending") : r.status;
    const s = scoreMetric(metricOf(kr.k, kr.g.overachieve_cap));
    const person = lite(map, r.member_id);
    const ownerLink = goalLink(p, null, { update: r.kpi_id });
    const mgrLink = goalLink(p, r.member_id);
    const actions: CardView["actions"] = [];
    if (isOwner && r.status === "pending") actions.push({ key: "report", label: "Nhập số liệu và gửi báo cáo", tone: "primary", method: "POST", endpoint: `/api/v1/performance/kpis/${r.kpi_id}/updates`, href: ownerLink });
    else if (isOwner) actions.push({ key: "view", label: "Xem kết quả", tone: "secondary", method: "POST", endpoint: `/api/v1/performance/kpis/${r.kpi_id}/updates`, href: goalLink(p, null) });
    if (!isOwner && isMgr) actions.push({ key: "open", label: r.status === "submitted" ? "Xem và xác minh" : "Mở KPI", tone: r.status === "submitted" ? "primary" : "secondary", method: "POST", endpoint: `/api/v1/performance/kpis/${r.kpi_id}/updates`, href: mgrLink });
    out.set(id, {
      type: "report",
      object_id: r.id,
      version: r.version,
      code: p?.label ?? null,
      title: `Báo cáo KPI: ${kr.k.title}`,
      subtitle: person?.display_name ?? null,
      status: st,
      status_label: ({ pending: "Chưa gửi", overdue: "Quá hạn, chưa gửi", submitted: "Đã gửi", cancelled: "Đã huỷ" } as Record<string, string>)[st] ?? st,
      status_tone: st === "submitted" ? "success" : st === "overdue" ? "danger" : st === "cancelled" ? "neutral" : "pending",
      owner: person,
      fields: [
        { label: "Kỳ", value: p?.label ?? "N/A", icon: "calendar" },
        { label: "Hạn gửi", value: r.due_at ? fmtDateTime(ctx, r.due_at) : "Không đặt hạn", icon: "clock", ...(overdue ? { tone: "danger" as const } : {}) },
        { label: "Người báo cáo", value: person?.display_name ?? "N/A", icon: "user" },
        { label: "Số liệu hiện tại", value: kpiValueText(kr.k), icon: "flag", ...(s.completion === null ? { tone: "muted" as const } : {}) },
        ...(r.submitted_at ? [{ label: "Gửi lúc", value: fmtDateTime(ctx, r.submitted_at), icon: "check" as const, tone: "success" as const }] : [])
      ],
      progress: s.completion !== null ? { value: Math.round(Math.min(1, s.completion) * 100), label: "Tỷ lệ hoàn thành KPI" } : null,
      notice: s.completion === null ? `Chưa đủ dữ liệu: ${s.reason_null}. ` + "Chọn kỳ, nhập số liệu và thêm bằng chứng trên trang Mục tiêu và KPI." : "Chọn kỳ, nhập số liệu và thêm bằng chứng trên trang Mục tiêu và KPI. Kết quả không dựa trên hoạt động chat.",
      actions,
      link: isOwner ? ownerLink : mgrLink
    });
  }
  return out;
}
