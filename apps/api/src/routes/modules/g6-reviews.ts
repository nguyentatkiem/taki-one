/**
 * G6 · S35 Đánh giá định kỳ và 360, S36 Hiệu chỉnh và khiếu nại.
 * - Self / manager / peer là các góc nhìn riêng; không trung bình mù khi thiếu người đánh giá.
 * - Tổng hợp đồng nghiệp chỉ khi đủ ngưỡng riêng tư (privacyGate); thiếu ngưỡng ẩn cả aggregate và raw, xuất tệp bị chặn (T094, P09).
 * - Hiệu chỉnh: đổi điểm bắt buộc lý do + bằng chứng (T095), qua approval `calibration`; không ép phân phối chuẩn;
 *   không dùng thuộc tính nhạy cảm hoặc nghỉ hợp lệ (T104). Điểm cuối cần người chịu trách nhiệm.
 * - Khiếu nại giữ lịch sử, không xoá (T096); kết quả khiếu nại không ghi đè bản final cũ (lưu rating_at_appeal).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, D, dstr, newId, privacyGate, proposalHash } from "@taki/domain";
import type { Queryable } from "@taki/db";
import { dateStr, iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, privacyThreshold } from "../../lib/scope";
import { createApproval, registerApprovalHandler } from "../../lib/approvals";
import type { Ctx } from "../../context";
import { assertAllowedFactors, assertPerfVisible, calibrationHash, DATE_RE, DEC_RE, injectionFlag, isSelf, peopleOf, perfVisible } from "./g6-common";

const date = z.string().regex(DATE_RE, "Ngày dạng YYYY-MM-DD");
const rating = z.string().trim().regex(DEC_RE).refine((v) => D(v).gte(1) && D(v).lte(5), "Điểm trong thang 1 đến 5");

const CYCLE_COLS = "id, code, name, period_from, period_to, open_date, close_date, rubric_id, status, peer_threshold, eligibility, privacy_notice, created_by, created_at, version";
const REVIEW_COLS = "id, cycle_id, employment_id, job_family, status, proposed_rating::text, final_rating::text, final_reviewer_id, final_reason, finalized_at, created_at, updated_at, version";

function cycleOut(c: Record<string, any>) {
  return { ...c, period_from: dateStr(c.period_from), period_to: dateStr(c.period_to), open_date: dateStr(c.open_date), close_date: dateStr(c.close_date), created_at: iso(c.created_at), version: Number(c.version) };
}
function r2(v: string | null | undefined): string | null {
  return v === null || v === undefined ? null : money(v);
}

type Ratings = { items: { criterion: string; rating: number | null; evidence: string | null; missing_reason?: string | null }[] };

function evidenceCoverage(r: Ratings | null | undefined, criteriaCount: number): string | null {
  if (!r || !criteriaCount) return null;
  const n = r.items.filter((i) => i.evidence && String(i.evidence).trim().length > 0).length;
  return dstr(D(n).div(criteriaCount).toDecimalPlaces(4));
}

function threshold(ctx: Ctx, cycle: Record<string, any>): number {
  return Math.max(Number(cycle.peer_threshold), privacyThreshold(ctx));
}

async function peerResponses(run: (s: string, p?: unknown[]) => Promise<any[]>, reviewId: string) {
  const rows = await run("SELECT reviewer_employment_id, ratings, comment, submitted_at FROM review_responses WHERE review_id = $1 AND reviewer_role = 'peer' ORDER BY submitted_at", [reviewId]);
  const subject = (await run("SELECT employment_id FROM reviews WHERE id = $1", [reviewId]))[0]?.employment_id;
  const seen = new Set<string>();
  // loại tự đánh giá và trùng người đánh giá
  return rows.filter((r) => r.reviewer_employment_id !== subject && !seen.has(r.reviewer_employment_id) && seen.add(r.reviewer_employment_id));
}

async function loadReview(ctx: Ctx, id: string) {
  const e = ctx.requireEntity();
  const r = (await ctx.q(`SELECT ${REVIEW_COLS} FROM reviews WHERE id = $1 AND legal_entity_id = $2`, [id, e.id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  await assertPerfVisible(ctx, r.employment_id);
  return r;
}

async function evidenceValid(ctx: Ctx, ids: string[], employmentId: string): Promise<boolean> {
  if (!ids.length) return false;
  const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2 AND status NOT IN ('missing','rejected')", [ids, employmentId]);
  return ok.length === new Set(ids).size;
}

export function registerReviewApprovalHandlers() {
  registerApprovalHandler("calibration", {
    permission: "calibration.decide",
    async currentHash(_ctx, q: Queryable, a) {
      const d = (await q.query<{ id: string; review_id: string; from_rating: string | null; to_rating: string }>("SELECT id, review_id, from_rating::text, to_rating::text FROM calibration_decisions WHERE id = $1", [a.subject_id])).rows[0];
      if (!d) return null;
      const rv = (await q.query<{ version: number }>("SELECT version FROM reviews WHERE id = $1", [d.review_id])).rows[0];
      return calibrationHash(d, Number(rv.version));
    },
    async apply(ctx, q, a, dec) {
      const d = (await q.query<{ id: string; review_id: string; to_rating: string; state: string }>("SELECT id, review_id, to_rating::text, state FROM calibration_decisions WHERE id = $1", [a.subject_id])).rows[0];
      if (d.state !== "proposed") throw new DomainError("CONFLICT", "Đề xuất hiệu chỉnh không còn chờ duyệt");
      if (dec.decision !== "approved") {
        await q.query("UPDATE calibration_decisions SET state = 'rejected', decided_by = $2, decided_at = $3 WHERE id = $1", [d.id, ctx.user.id, ctx.nowIso()]);
        return { state: "rejected" };
      }
      const rv = (await q.query<{ status: string; version: number }>("SELECT status, version FROM reviews WHERE id = $1", [d.review_id])).rows[0];
      if (rv.status !== "calibrated") assertTransition("review", rv.status, "calibrated");
      await q.query("UPDATE reviews SET status = 'calibrated', final_rating = $2, updated_at = $3, version = version + 1 WHERE id = $1", [d.review_id, d.to_rating, ctx.nowIso()]);
      await q.query("UPDATE calibration_decisions SET state = 'applied', decided_by = $2, decided_at = $3 WHERE id = $1", [d.id, ctx.user.id, ctx.nowIso()]);
      return { state: "applied", review_status: "calibrated" };
    }
  });
}

export async function registerReviews(app: FastifyInstance) {
  // ---------- S35 ----------
  app.get("/api/v1/review-cycles", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const f = z.object({ cycle_id: z.string().max(80).optional(), employment_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const vis = await perfVisible(ctx);
    const cycles = await ctx.q(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE legal_entity_id = $1 ORDER BY open_date DESC`, [e.id]);
    const cycle = f.cycle_id ? cycles.find((c) => c.id === f.cycle_id) : cycles.find((c) => c.status === "open") ?? cycles[0];
    if (f.cycle_id && !cycle) throw new DomainError("NOT_FOUND");
    if (!cycle) return sendOk(reply, { cycles: [], cycle: null, rubric: null, progress: null, reviews: [], subject: null, my_assignments: [] }, ctx.meta({ as_of: ctx.nowIso(), missing_reasons: { cycle: "Chưa có chu kỳ đánh giá; HR mở chu kỳ để bắt đầu" } }));
    const rubric = (await ctx.q("SELECT id, code, name, scale_min, scale_max, criteria FROM review_rubrics WHERE id = $1", [cycle.rubric_id]))[0];
    const criteria = (rubric?.criteria?.items ?? []) as { code: string; name: string; description: string }[];
    const thr = threshold(ctx, cycle);
    const params: unknown[] = [cycle.id];
    let where = "cycle_id = $1";
    if (vis) { params.push(vis); where += ` AND employment_id = ANY($${params.length})`; }
    const reviews = ctx.has("performance.read") || ctx.has("review.manage") ? await ctx.q(`SELECT ${REVIEW_COLS} FROM reviews WHERE ${where} ORDER BY employment_id`, params) : [];
    const rIds = reviews.map((r) => r.id);
    const asg = rIds.length ? await ctx.q<{ review_id: string; reviewer_role: string; status: string }>("SELECT review_id, reviewer_role, status FROM review_assignments WHERE review_id = ANY($1)", [rIds]) : [];
    const people = await peopleOf(ctx, reviews.map((r) => r.employment_id));
    const count = (rid: string, role: string, st?: string) => asg.filter((a) => a.review_id === rid && a.reviewer_role === role && (!st || a.status === st)).length;
    const list = reviews.map((r) => {
      const ps = count(r.id, "peer", "submitted");
      return { review_id: r.id, employment_id: r.employment_id, employee_code: people.get(r.employment_id)?.employee_code ?? null, full_name: people.get(r.employment_id)?.full_name ?? null, status: r.status, self_status: count(r.id, "self", "submitted") ? "submitted" : "pending", manager_status: count(r.id, "manager", "submitted") ? "submitted" : count(r.id, "manager") ? "pending" : "not_assigned", peer_submitted: ps, peer_assigned: count(r.id, "peer"), peer_visible: ps >= thr };
    });
    const progress = { subjects: list.length, self_submitted: list.filter((x) => x.self_status === "submitted").length, manager_submitted: list.filter((x) => x.manager_status === "submitted").length, peer_submitted: asg.filter((a) => a.reviewer_role === "peer" && a.status === "submitted").length, peer_assigned: asg.filter((a) => a.reviewer_role === "peer").length, threshold: thr };
    // phần việc của tôi (người đánh giá)
    const mine = ctx.scope.employment_id ? await ctx.q("SELECT a.id, a.review_id, a.employment_id, a.reviewer_role, a.status, a.due_date FROM review_assignments a JOIN reviews r ON r.id = a.review_id WHERE a.cycle_id = $1 AND a.reviewer_employment_id = $2 AND r.legal_entity_id = $3 ORDER BY a.reviewer_role, a.employment_id", [cycle.id, ctx.scope.employment_id, e.id]) : [];
    const minePeople = await peopleOf(ctx, mine.map((m) => m.employment_id));
    const my_assignments = mine.map((m) => ({ assignment_id: m.id, review_id: m.review_id, employment_id: m.employment_id, employee_code: minePeople.get(m.employment_id)?.employee_code ?? null, full_name: minePeople.get(m.employment_id)?.full_name ?? null, reviewer_role: m.reviewer_role, status: m.status, due_date: dateStr(m.due_date) }));
    // hồ sơ đang xem
    const subjectEmp = f.employment_id ?? ctx.scope.employment_id;
    let subject: Record<string, unknown> | null = null;
    if (subjectEmp) {
      if (f.employment_id) await assertPerfVisible(ctx, subjectEmp);
      const rv = (await ctx.q(`SELECT ${REVIEW_COLS} FROM reviews WHERE cycle_id = $1 AND employment_id = $2`, [cycle.id, subjectEmp]))[0];
      if (rv) {
        const self = isSelf(ctx, subjectEmp);
        const resp = await ctx.q("SELECT id, reviewer_role, reviewer_employment_id, ratings, overall_rating::text, comment, evidence_ids, injection_flag, submitted_at FROM review_responses WHERE review_id = $1 AND reviewer_role IN ('self','manager')", [rv.id]);
        const selfR = resp.find((x) => x.reviewer_role === "self");
        const mgrR = resp.find((x) => x.reviewer_role === "manager");
        const finalVisible = ["finalized", "appealed", "resolved"].includes(rv.status);
        const ras = await ctx.q<{ reviewer_role: string; status: string }>("SELECT reviewer_role, status FROM review_assignments WHERE review_id = $1", [rv.id]);
        const peerSubmitted = (await peerResponses((s, p) => ctx.q(s, p), rv.id)).length;
        const gate = privacyGate(peerSubmitted, thr);
        const p = (await peopleOf(ctx, [subjectEmp])).get(subjectEmp);
        const showMgr = !self || finalVisible;
        const respOut = (x: Record<string, any> | undefined) => (x ? { id: x.id, ratings: x.ratings, overall_rating: r2(x.overall_rating), comment: x.comment, evidence_ids: x.evidence_ids, injection_flag: x.injection_flag, submitted_at: iso(x.submitted_at), evidence_coverage: evidenceCoverage(x.ratings, criteria.length) } : null);
        subject = {
          review_id: rv.id, employment_id: subjectEmp, employee: p ? { employee_code: p.employee_code, full_name: p.full_name, unit_name: p.unit_name, position_title: p.position_title } : null,
          status: rv.status, version: Number(rv.version), is_self: self,
          proposed_rating: showMgr ? r2(rv.proposed_rating) : null, final_rating: !self || finalVisible ? r2(rv.final_rating) : null, final_reason: finalVisible || !self ? rv.final_reason : null, finalized_at: iso(rv.finalized_at),
          self_response: respOut(selfR), self_status: ras.some((a) => a.reviewer_role === "self" && a.status === "submitted") ? "submitted" : "pending",
          manager_response: showMgr ? respOut(mgrR) : null, manager_status: mgrR ? "submitted" : ras.some((a) => a.reviewer_role === "manager") ? "pending" : "not_assigned",
          peer: { submitted: peerSubmitted, assigned: ras.filter((a) => a.reviewer_role === "peer").length, threshold: thr, visible: gate.visible, reason: gate.reason }
        };
      }
    }
    return sendOk(reply, { cycles: cycles.map(cycleOut), cycle: cycleOut(cycle), rubric: rubric ? { ...rubric, criteria } : null, progress, reviews: list, subject, my_assignments }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", warnings: ["Không cam kết ẩn danh tuyệt đối: nội dung tự do hoặc nhóm nhỏ có thể giúp nhận diện người viết"] }));
  });

  app.post("/api/v1/review-cycles", async (req, reply) =>
    withIdempotency(req, reply, "POST /review-cycles", async () => {
      const ctx = req.ctx;
      ctx.require("review.manage");
      ctx.require("performance.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ code: z.string().trim().regex(/^[A-Z0-9-]{3,30}$/), name: z.string().trim().min(5).max(200), period_from: date, period_to: date, open_date: date, close_date: date, rubric_id: z.string().max(80), peer_threshold: z.number().int().min(1).max(50), eligibility: z.strictObject({ unit_ids: z.array(z.string().max(80)).min(1).max(20), min_tenure_days: z.number().int().min(0).max(3650) }), privacy_notice: z.string().trim().min(10).max(1000).optional() }).parse(req.body ?? {});
      if (b.period_from > b.period_to || b.open_date > b.close_date) throw new DomainError("VALIDATION_FAILED", "Khoảng ngày không hợp lệ", { fieldErrors: { close_date: "Sau ngày mở" } });
      if (b.peer_threshold < privacyThreshold(ctx)) throw new DomainError("VALIDATION_FAILED", `Ngưỡng tổng hợp đồng nghiệp không được thấp hơn ngưỡng riêng tư của doanh nghiệp (${privacyThreshold(ctx)})`, { fieldErrors: { peer_threshold: `Tối thiểu ${privacyThreshold(ctx)}` } });
      const rb = (await ctx.q("SELECT id FROM review_rubrics WHERE id = $1 AND legal_entity_id = $2 AND status = 'active'", [b.rubric_id, e.id]))[0];
      if (!rb) throw new DomainError("VALIDATION_FAILED", "Bộ tiêu chí không hợp lệ", { fieldErrors: { rubric_id: "Không tồn tại hoặc chưa hiệu lực" } });
      const dup = await ctx.q("SELECT id FROM review_cycles WHERE legal_entity_id = $1 AND code = $2", [e.id, b.code]);
      if (dup.length) throw new DomainError("CONFLICT", "Mã chu kỳ đã tồn tại");
      const id = newId("rc");
      await ctx.tx(async (q) => {
        await q.query(`INSERT INTO review_cycles (${CYCLE_COLS}, tenant_id, legal_entity_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11,$12,$13,1,$14,$15)`, [id, b.code, b.name, b.period_from, b.period_to, b.open_date, b.close_date, b.rubric_id, b.peer_threshold, JSON.stringify({ units: b.eligibility.unit_ids, min_tenure_days: b.eligibility.min_tenure_days, exclude_statuses: ["prehire", "ended"] }), b.privacy_notice ?? "Phản hồi đồng nghiệp chỉ hiển thị dạng tổng hợp khi đủ ngưỡng. Không cam kết ẩn danh tuyệt đối.", ctx.user.id, ctx.nowIso(), ctx.tenant.id, e.id]);
        await ctx.audit(q, { action: "review_cycle.create", object_type: "review_cycle", object_id: id, summary: `Tạo chu kỳ đánh giá ${b.code} (nháp)` });
      });
      return { status: 201, body: { data: { id, status: "draft", version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mở chu kỳ: tạo hồ sơ đánh giá + phân công tự đánh giá và quản lý cho người đủ điều kiện. */
  app.post("/api/v1/review-cycles/:id/open", async (req, reply) =>
    withIdempotency(req, reply, "POST /review-cycles/:id/open", async () => {
      const ctx = req.ctx;
      ctx.require("review.manage");
      ctx.require("performance.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const c = (await ctx.q(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE id = $1 AND legal_entity_id = $2`, [id, e.id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      assertVersion(c.version, b.expected_version, "Chu kỳ");
      if (c.status !== "draft") throw new DomainError("CONFLICT", "Chu kỳ đã mở hoặc đã đóng");
      const today = ctx.today();
      const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - Number(c.eligibility?.min_tenure_days ?? 0) * 86_400_000).toISOString().slice(0, 10);
      const elig = await ctx.q<{ id: string; manager_employment_id: string | null; job_family: string | null }>(
        `SELECT em.id, a.manager_employment_id, pos.job_family FROM employments em
           JOIN assignments a ON a.employment_id = em.id AND a.valid_from <= $2 AND (a.valid_to IS NULL OR a.valid_to > $2)
           LEFT JOIN positions pos ON pos.id = a.position_id
          WHERE em.legal_entity_id = $1 AND em.status IN ('active','exiting') AND em.hire_date <= $3 AND a.unit_id = ANY($4)`,
        [e.id, today, cutoff, c.eligibility?.units ?? []]
      );
      const now = ctx.nowIso();
      let skipped = 0;
      await ctx.tx(async (q) => {
        for (const x of elig) {
          const rid = newId("rv");
          await q.query(`INSERT INTO reviews (id, tenant_id, legal_entity_id, cycle_id, employment_id, job_family, status, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$7,1)`, [rid, ctx.tenant.id, e.id, id, x.id, x.job_family, now]);
          await q.query("INSERT INTO review_assignments (id, tenant_id, cycle_id, review_id, employment_id, reviewer_employment_id, reviewer_role, status, due_date, created_at) VALUES ($1,$2,$3,$4,$5,$5,'self','pending',$6,$7)", [newId("ras"), ctx.tenant.id, id, rid, x.id, dateStr(c.close_date), now]);
          if (x.manager_employment_id && x.manager_employment_id !== x.id) await q.query("INSERT INTO review_assignments (id, tenant_id, cycle_id, review_id, employment_id, reviewer_employment_id, reviewer_role, status, due_date, created_at) VALUES ($1,$2,$3,$4,$5,$6,'manager','pending',$7,$8)", [newId("ras"), ctx.tenant.id, id, rid, x.id, x.manager_employment_id, dateStr(c.close_date), now]);
          else skipped++;
        }
        await q.query("UPDATE review_cycles SET status = 'open', version = version + 1 WHERE id = $1", [id]);
        await ctx.audit(q, { action: "review_cycle.open", object_type: "review_cycle", object_id: id, summary: `Mở chu kỳ ${c.code}: ${elig.length} người đủ điều kiện${skipped ? `, ${skipped} người chưa có quản lý trực tiếp` : ""}` });
      });
      return { status: 200, body: { data: { id, status: "open", reviews_created: elig.length, without_manager: skipped }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi đánh giá (self/manager/peer) cho phân công của chính mình; gửi xong bị khoá. */
  app.post("/api/v1/reviews", async (req, reply) =>
    withIdempotency(req, reply, "POST /reviews", async () => {
      const ctx = req.ctx;
      ctx.requireAny("self.portal", "review.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({
        assignment_id: z.string().max(80),
        ratings: z.array(z.strictObject({ criterion: z.string().max(40), rating: z.number().int().min(1).max(5).nullable(), evidence: z.string().trim().max(1000).nullable().optional(), missing_reason: z.string().trim().max(300).nullable().optional() })).min(1).max(20),
        overall_rating: rating.nullable().optional(),
        comment: z.string().trim().max(3000).nullable().optional(),
        evidence_ids: z.array(z.string().max(80)).max(20).default([])
      }).parse(req.body ?? {});
      const a = (await ctx.q<{ id: string; review_id: string; cycle_id: string; employment_id: string; reviewer_employment_id: string; reviewer_role: string; status: string }>("SELECT a.id, a.review_id, a.cycle_id, a.employment_id, a.reviewer_employment_id, a.reviewer_role, a.status FROM review_assignments a JOIN reviews r ON r.id = a.review_id WHERE a.id = $1 AND r.legal_entity_id = $2", [b.assignment_id, e.id]))[0];
      if (!a || !ctx.scope.employment_id || a.reviewer_employment_id !== ctx.scope.employment_id) throw new DomainError("NOT_FOUND");
      if (a.status === "submitted") throw new DomainError("CONFLICT", "Phản hồi đã gửi và bị khoá; không sửa sau khi gửi");
      const c = (await ctx.q(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE id = $1`, [a.cycle_id]))[0];
      if (c.status !== "open") throw new DomainError("CONFLICT", "Chu kỳ chưa mở hoặc đã đóng");
      if (a.reviewer_role === "manager") ctx.require("review.manage");
      const rubric = (await ctx.q("SELECT criteria FROM review_rubrics WHERE id = $1", [c.rubric_id]))[0];
      const codes = ((rubric?.criteria?.items ?? []) as { code: string }[]).map((x) => x.code);
      const given = new Set(b.ratings.map((r) => r.criterion));
      if (codes.some((x) => !given.has(x)) || b.ratings.some((r) => !codes.includes(r.criterion))) throw new DomainError("VALIDATION_FAILED", "Cần đánh giá đủ và đúng các tiêu chí của bộ tiêu chí", { fieldErrors: { ratings: `Tiêu chí: ${codes.join(", ")}` } });
      const noReason = b.ratings.find((r) => r.rating === null && !r.missing_reason);
      if (noReason) throw new DomainError("VALIDATION_FAILED", "Bỏ trống điểm cần ghi lý do (không thay bằng 0)", { fieldErrors: { [`ratings.${noReason.criterion}`]: "Ghi lý do" } });
      if (a.reviewer_role === "manager" && !b.overall_rating) throw new DomainError("VALIDATION_FAILED", "Quản lý cần đề xuất điểm tổng (người chịu trách nhiệm)", { fieldErrors: { overall_rating: "Bắt buộc" } });
      if (a.reviewer_role === "peer" && b.overall_rating) throw new DomainError("VALIDATION_FAILED", "Đồng nghiệp chỉ chấm theo tiêu chí; điểm tổng do quản lý đề xuất", { fieldErrors: { overall_rating: "Bỏ trống" } });
      if (b.evidence_ids.length) {
        const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.evidence_ids, a.employment_id]);
        if (ok.length !== new Set(b.evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ được đánh giá", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      }
      const rv = (await ctx.q<{ status: string; version: number }>("SELECT status, version FROM reviews WHERE id = $1", [a.review_id]))[0];
      const id = newId("rr");
      const ratings: Ratings = { items: codes.map((code) => { const r = b.ratings.find((x) => x.criterion === code)!; return { criterion: code, rating: r.rating, evidence: r.evidence ?? null, missing_reason: r.missing_reason ?? null }; }) };
      const hash = proposalHash({ id, overall: b.overall_rating ?? null, vals: ratings.items.map((i) => i.rating) });
      const flag = injectionFlag(`${b.comment ?? ""} ${ratings.items.map((i) => i.evidence ?? "").join(" ")}`);
      await ctx.tx(async (q) => {
        const up = await q.query("UPDATE review_assignments SET status = 'submitted' WHERE id = $1 AND status = 'pending' RETURNING id", [a.id]);
        if (!up.rows.length) throw new DomainError("CONFLICT", "Phản hồi đã gửi");
        await q.query("INSERT INTO review_responses (id, tenant_id, cycle_id, review_id, assignment_id, employment_id, reviewer_employment_id, reviewer_role, ratings, overall_rating, comment, evidence_ids, response_hash, injection_flag, submitted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [id, ctx.tenant.id, a.cycle_id, a.review_id, a.id, a.employment_id, a.reviewer_employment_id, a.reviewer_role, JSON.stringify(ratings), b.overall_rating ?? null, b.comment ?? null, b.evidence_ids, hash, flag, ctx.nowIso()]);
        if (a.reviewer_role === "manager") {
          if (rv.status === "draft") assertTransition("review", "draft", "submitted");
          await q.query("UPDATE reviews SET status = CASE WHEN status = 'draft' THEN 'submitted' ELSE status END, proposed_rating = $2, updated_at = $3, version = version + 1 WHERE id = $1", [a.review_id, b.overall_rating, ctx.nowIso()]);
        }
        await ctx.audit(q, { action: `review.submit_${a.reviewer_role}`, object_type: "review", object_id: a.review_id, summary: `Gửi ${a.reviewer_role === "self" ? "tự đánh giá" : a.reviewer_role === "manager" ? "đánh giá của quản lý" : "phản hồi đồng nghiệp"} (đã khoá)` });
      });
      return { status: 201, body: { data: { id, review_id: a.review_id, reviewer_role: a.reviewer_role, response_hash: hash, locked: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tổng hợp 360: chỉ khi đủ ngưỡng; thiếu ngưỡng ẩn aggregate và raw; export không vượt ngưỡng (T094). */
  app.post("/api/v1/review-aggregations", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const b = z.strictObject({ cycle_id: z.string().max(80), employment_id: z.string().max(80), format: z.enum(["json", "csv"]).default("json"), include_raw: z.boolean().default(false) }).parse(req.body ?? {});
    await assertPerfVisible(ctx, b.employment_id);
    const c = (await ctx.q(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE id = $1 AND legal_entity_id = $2`, [b.cycle_id, e.id]))[0];
    if (!c) throw new DomainError("NOT_FOUND");
    const rv = (await ctx.q<{ id: string }>("SELECT id FROM reviews WHERE cycle_id = $1 AND employment_id = $2", [c.id, b.employment_id]))[0];
    if (!rv) throw new DomainError("NOT_FOUND");
    const thr = threshold(ctx, c);
    const peers = await peerResponses((s, p) => ctx.q(s, p), rv.id);
    const gate = privacyGate(peers.length, thr);
    const notice = "Tổng hợp theo nhóm khi đủ ngưỡng; nội dung tự do có thể giúp nhận diện người viết, hệ thống không cam kết ẩn danh tuyệt đối.";
    if (b.format === "csv") ctx.require("report.export");
    if (!gate.visible) {
      await ctx.tx((q) => ctx.audit(q, { action: b.format === "csv" ? "review_aggregation.export_denied" : "review_aggregation.withheld", object_type: "review", object_id: rv.id, summary: `Tổng hợp đồng nghiệp bị ẩn: ${peers.length}/${thr} phản hồi`, outcome: b.format === "csv" ? "denied" : "allowed" }));
      if (b.format === "csv") throw new DomainError("PRIVACY_THRESHOLD", gate.reason ?? undefined, { context: { responses_received: peers.length, threshold: thr } });
      return sendOk(reply, { visible: false, reason: gate.reason, responses_received: peers.length, threshold: thr, aggregate: null, raw: null, notice }, ctx.meta({ as_of: ctx.nowIso(), completeness: "incomplete", missing_reasons: { aggregate: gate.reason ?? "Chưa đủ ngưỡng" }, warnings: ["Chưa đủ số phản hồi để tổng hợp"] }));
    }
    const rubric = (await ctx.q("SELECT criteria FROM review_rubrics WHERE id = $1", [c.rubric_id]))[0];
    const criteria = (rubric?.criteria?.items ?? []) as { code: string; name: string }[];
    const aggregate = criteria.map((cr) => {
      const vals = peers.map((p) => (p.ratings as Ratings).items.find((i) => i.criterion === cr.code)?.rating).filter((v): v is number => typeof v === "number");
      return { criterion: cr.code, name: cr.name, responses: vals.length, mean: vals.length ? dstr(D(vals.reduce((s, v) => s + v, 0)).div(vals.length).toDecimalPlaces(2)) : null };
    });
    const canRaw = b.include_raw && ctx.has("calibration.decide") && !isSelf(ctx, b.employment_id);
    const raw = canRaw ? peers.map((p) => p.comment).filter((x): x is string => Boolean(x)).sort() : null;
    if (b.format === "csv") {
      const lines = ["tieu_chi,so_phan_hoi,diem_trung_binh", ...aggregate.map((a) => `"${a.name.replace(/"/g, '""')}",${a.responses},${a.mean ?? ""}`)];
      await ctx.tx((q) => ctx.audit(q, { action: "review_aggregation.export", object_type: "review", object_id: rv.id, summary: `Xuất tổng hợp đồng nghiệp (${peers.length} phản hồi, không gồm nội dung tự do)` }));
      return sendOk(reply, { visible: true, responses_received: peers.length, threshold: thr, csv: lines.join("\n"), notice }, ctx.meta({ as_of: ctx.nowIso() }));
    }
    return sendOk(reply, { visible: true, reason: null, responses_received: peers.length, threshold: thr, aggregate, raw, raw_withheld_reason: b.include_raw && !canRaw ? "Chỉ người có quyền hiệu chỉnh mới xem nội dung tự do (không kèm danh tính người viết)" : null, notice }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  // ---------- S36 hiệu chỉnh ----------
  app.get("/api/v1/calibrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("calibration.decide", "review.manage", "self.portal");
    const e = ctx.requireEntity();
    const f = z.object({ cycle_id: z.string().max(80).optional(), job_family: z.string().max(60).optional(), unit_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const cycles = await ctx.q(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE legal_entity_id = $1 ORDER BY open_date DESC`, [e.id]);
    const cycle = f.cycle_id ? cycles.find((c) => c.id === f.cycle_id) : cycles.find((c) => c.status === "open") ?? cycles[0];
    if (!cycle) return sendOk(reply, { cycles: [], cycle: null, sessions: [], job_families: [], rows: [], distribution: [], coverage: null, appeals: [], my_review: null }, ctx.meta({ as_of: ctx.nowIso() }));
    const committee = ctx.has("calibration.decide") || ctx.has("review.manage");
    const vis = committee ? await ctx.visibleEmploymentIds() : ctx.scope.employment_id ? [ctx.scope.employment_id] : [];
    const params: unknown[] = [cycle.id];
    let where = "cycle_id = $1 AND status <> 'draft'";
    if (vis) { params.push(vis); where += ` AND employment_id = ANY($${params.length})`; }
    let reviews = await ctx.q(`SELECT ${REVIEW_COLS} FROM reviews WHERE ${where} ORDER BY employment_id`, params);
    const families = [...new Set(reviews.map((r) => r.job_family).filter(Boolean))].sort();
    const family = f.job_family ?? families[0] ?? null;
    if (family) reviews = reviews.filter((r) => r.job_family === family);
    const people = await peopleOf(ctx, reviews.map((r) => r.employment_id));
    if (f.unit_id) reviews = reviews.filter((r) => people.get(r.employment_id)?.unit_id === f.unit_id);
    const rubric = (await ctx.q("SELECT criteria FROM review_rubrics WHERE id = $1", [cycle.rubric_id]))[0];
    const nCrit = ((rubric?.criteria?.items ?? []) as unknown[]).length;
    const rIds = reviews.map((r) => r.id);
    const mgr = rIds.length ? await ctx.q("SELECT review_id, ratings, evidence_ids FROM review_responses WHERE review_id = ANY($1) AND reviewer_role = 'manager'", [rIds]) : [];
    const decisions = rIds.length ? await ctx.q("SELECT id, review_id, from_rating::text, to_rating::text, reason, evidence_ids, factors, state, approval_id, proposed_by, decided_by, created_at, decided_at FROM calibration_decisions WHERE review_id = ANY($1) ORDER BY created_at", [rIds]) : [];
    const appeals = rIds.length ? await ctx.q("SELECT id, review_id, employment_id, reason, evidence_ids, state, rating_at_appeal::text, outcome, rating_after::text, resolution, resolved_at, request_note, injection_flag, created_at, updated_at, version FROM performance_appeals WHERE review_id = ANY($1) ORDER BY created_at DESC", [rIds]) : [];
    const evIds = [...new Set([...appeals.flatMap((a) => a.evidence_ids as string[]), ...decisions.flatMap((d) => d.evidence_ids as string[])])];
    const evRows = evIds.length ? await ctx.q("SELECT id, title, kind, source, status, created_at FROM performance_evidence WHERE id = ANY($1)", [evIds]) : [];
    const evMap = new Map(evRows.map((x) => [x.id, { ...x, created_at: iso(x.created_at) }]));
    const users = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set([...decisions.flatMap((d) => [d.proposed_by, d.decided_by]), ...reviews.map((r) => r.final_reviewer_id)].filter(Boolean))]]);
    const un = new Map(users.rows.map((u) => [u.id, u.name]));
    const current = (r: Record<string, any>) => r2(r.final_rating) ?? r2(r.proposed_rating);
    const vals = reviews.map(current).filter((v): v is string => v !== null);
    const mean = vals.length >= 2 ? dstr(vals.reduce((s, v) => s.plus(D(v)), D(0)).div(vals.length).toDecimalPlaces(2)) : null;
    const isCommittee = ctx.has("calibration.decide");
    const empEv = reviews.length ? await ctx.q("SELECT id, employment_id, title, kind, source, status, created_at FROM performance_evidence WHERE employment_id = ANY($1) ORDER BY created_at DESC", [reviews.map((r) => r.employment_id)]) : [];
    const rows = reviews.map((r) => {
      const m = mgr.find((x) => x.review_id === r.id);
      const p = people.get(r.employment_id);
      const cur = current(r);
      return {
        review_id: r.id, employment_id: r.employment_id, employee_code: p?.employee_code ?? null, full_name: p?.full_name ?? null, unit_name: p?.unit_name ?? null, position_title: p?.position_title ?? null, job_family: r.job_family,
        status: r.status, version: Number(r.version), proposed_rating: r2(r.proposed_rating), calibrated_rating: r.status === "calibrated" ? r2(r.final_rating) : null, final_rating: ["finalized", "appealed", "resolved"].includes(r.status) ? r2(r.final_rating) : null,
        current_rating: cur, group_mean: mean, deviation: cur && mean ? dstr(D(cur).minus(D(mean))) : null,
        evidence_coverage: m ? evidenceCoverage(m.ratings, nCrit) : null,
        final_reviewer_name: r.final_reviewer_id ? un.get(r.final_reviewer_id) ?? r.final_reviewer_id : null, final_reason: r.final_reason, finalized_at: iso(r.finalized_at),
        decisions: decisions.filter((d) => d.review_id === r.id).map((d) => ({ ...d, from_rating: r2(d.from_rating), to_rating: r2(d.to_rating), created_at: iso(d.created_at), decided_at: iso(d.decided_at), proposed_by_name: un.get(d.proposed_by) ?? d.proposed_by, decided_by_name: d.decided_by ? un.get(d.decided_by) ?? d.decided_by : null, evidence: (d.evidence_ids as string[]).map((x) => evMap.get(x) ?? { id: x, title: "Không tìm thấy" }) })),
        appeal_state: appeals.find((a) => a.review_id === r.id)?.state ?? null,
        employee_evidence: empEv.filter((x) => x.employment_id === r.employment_id).map((x) => ({ id: x.id, title: x.title, kind: x.kind, source: x.source, status: x.status, created_at: iso(x.created_at) }))
      };
    });
    const buckets = [
      { key: "le_2_5", label: "≤ 2,5", lo: -1, hi: 2.5 },
      { key: "2_5_3", label: "> 2,5 đến 3,0", lo: 2.5, hi: 3 },
      { key: "3_3_5", label: "> 3,0 đến 3,5", lo: 3, hi: 3.5 },
      { key: "3_5_4", label: "> 3,5 đến 4,0", lo: 3.5, hi: 4 },
      { key: "4_5", label: "> 4,0 đến 5,0", lo: 4, hi: 5 }
    ];
    const distribution = buckets.map((bk) => ({ key: bk.key, label: bk.label, count: vals.filter((v) => Number(v) > bk.lo && Number(v) <= bk.hi).length }));
    const cov = rows.map((r) => (r.evidence_coverage === null ? null : Number(r.evidence_coverage)));
    const coverage = { full: cov.filter((v) => v !== null && v >= 1).length, partial: cov.filter((v) => v !== null && v >= 0.6 && v < 1).length, insufficient: cov.filter((v) => v !== null && v < 0.6).length, unknown: cov.filter((v) => v === null).length };
    const sessions = await ctx.q("SELECT id, job_family, name, status, facilitator_id, created_at FROM calibration_sessions WHERE cycle_id = $1 ORDER BY created_at", [cycle.id]);
    return sendOk(reply, {
      cycles: cycles.map(cycleOut), cycle: cycleOut(cycle), job_families: families, job_family: family,
      sessions: sessions.map((s) => ({ ...s, created_at: iso(s.created_at) })),
      rows: isCommittee || ctx.has("review.manage") ? rows : rows.filter((r) => r.employment_id === ctx.scope.employment_id),
      distribution, distribution_note: "Phân phối mô tả trong nhóm cùng nghề, không ép theo đường cong chuẩn; không xếp loại sa thải tự động",
      coverage,
      appeals: appeals.map((a) => ({ ...a, rating_at_appeal: r2(a.rating_at_appeal), rating_after: r2(a.rating_after), resolved_at: iso(a.resolved_at), created_at: iso(a.created_at), updated_at: iso(a.updated_at), version: Number(a.version), employee_code: people.get(a.employment_id)?.employee_code ?? null, full_name: people.get(a.employment_id)?.full_name ?? null, evidence: (a.evidence_ids as string[]).map((x) => evMap.get(x) ?? { id: x, title: "Không tìm thấy" }), evidence_complete: (a.evidence_ids as string[]).length > 0 && (a.evidence_ids as string[]).every((x) => evMap.has(x)) })),
      can_decide: isCommittee
    }, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Không ép phân phối điểm; AI không tự xếp loại sa thải hoặc suy diễn thuộc tính nhạy cảm"] }));
  });

  app.post("/api/v1/calibration-decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /calibration-decisions", async () => {
      const ctx = req.ctx;
      ctx.require("calibration.decide");
      const b = z.strictObject({ review_id: z.string().max(80), session_id: z.string().max(80).nullable().optional(), to_rating: rating, reason: z.string().trim().max(2000).default(""), evidence_ids: z.array(z.string().max(80)).max(20).default([]), factors: z.array(z.string().trim().min(1).max(60)).max(20).default([]), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      // T104: không dùng thuộc tính nhạy cảm hoặc nghỉ hợp lệ làm căn cứ
      assertAllowedFactors(b.factors);
      const r = await loadReview(ctx, b.review_id);
      assertVersion(r.version, b.expected_version, "Hồ sơ đánh giá");
      if (isSelf(ctx, r.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không hiệu chỉnh đánh giá của chính mình");
      if (!["submitted", "calibrated"].includes(r.status)) throw new DomainError("CONFLICT", r.status === "draft" ? "Quản lý chưa gửi đánh giá" : "Đánh giá đã chốt; thay đổi qua khiếu nại");
      const from = r2(r.final_rating) ?? r2(r.proposed_rating);
      const changed = !from || !D(from).eq(D(b.to_rating));
      // T095: đổi điểm bắt buộc lý do + bằng chứng hợp lệ
      if (b.reason.trim().length < 10) throw new DomainError("VALIDATION_FAILED", "Hiệu chỉnh cần lý do (tối thiểu 10 ký tự)", { fieldErrors: { reason: "Bắt buộc" } });
      if (changed && !(await evidenceValid(ctx, b.evidence_ids, r.employment_id))) throw new DomainError("VALIDATION_FAILED", "Thay đổi điểm cần ít nhất một bằng chứng hợp lệ của nhân sự", { fieldErrors: { evidence_ids: "Bắt buộc bằng chứng" } });
      const pend = await ctx.q("SELECT id FROM calibration_decisions WHERE review_id = $1 AND state = 'proposed'", [r.id]);
      if (pend.length) throw new DomainError("CONFLICT", "Đã có đề xuất hiệu chỉnh đang chờ duyệt", { context: { decision_id: pend[0].id } });
      const id = newId("cd");
      const hash = calibrationHash({ id, review_id: r.id, from_rating: from, to_rating: b.to_rating }, Number(r.version));
      const p = (await peopleOf(ctx, [r.employment_id])).get(r.employment_id);
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx(async (q) => {
        const aprId = await createApproval(ctx, q, { kind: "calibration", subject_type: "calibration_decision", subject_id: id, subject_version: Number(r.version), subject_hash: hash, title: `Hiệu chỉnh đánh giá ${p?.employee_code ?? ""}: ${from ?? "N/A"} → ${b.to_rating}`, summary: b.reason.slice(0, 300), requested_for_employment_id: r.employment_id, assignee_role: ctx.roles.includes("ceo") ? "hr_ops" : "ceo", due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString() });
        await q.query("INSERT INTO calibration_decisions (id, tenant_id, legal_entity_id, session_id, review_id, employment_id, from_rating, to_rating, reason, evidence_ids, factors, state, approval_id, proposed_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'proposed',$12,$13,$14)", [id, ctx.tenant.id, ctx.entity!.id, b.session_id ?? null, r.id, r.employment_id, from, b.to_rating, b.reason, b.evidence_ids, b.factors, aprId, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "calibration.propose", object_type: "review", object_id: r.id, summary: `Đề xuất hiệu chỉnh ${from ?? "N/A"} → ${b.to_rating}`, reason: b.reason });
        return { decision_id: id, approval_id: aprId, subject_hash: hash, state: "proposed", changed };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chốt có lý do: điểm cuối bằng điểm hiện tại (đề xuất hoặc sau hiệu chỉnh); muốn đổi điểm phải qua hiệu chỉnh có bằng chứng. */
  app.post("/api/v1/reviews/:id/finalize", async (req, reply) =>
    withIdempotency(req, reply, "POST /reviews/:id/finalize", async () => {
      const ctx = req.ctx;
      ctx.require("calibration.decide");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), final_rating: rating, reason: z.string().trim().max(2000).default("") }).parse(req.body ?? {});
      const r = await loadReview(ctx, id);
      assertVersion(r.version, b.expected_version, "Hồ sơ đánh giá");
      if (isSelf(ctx, r.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không tự chốt đánh giá của chính mình");
      if (b.reason.trim().length < 10) throw new DomainError("VALIDATION_FAILED", "Chốt điểm cuối cần lý do của người chịu trách nhiệm (tối thiểu 10 ký tự)", { fieldErrors: { reason: "Bắt buộc" } });
      const cur = r2(r.final_rating) ?? r2(r.proposed_rating);
      if (!cur) throw new DomainError("CONFLICT", "Chưa có điểm đề xuất của quản lý");
      if (!D(cur).eq(D(b.final_rating))) throw new DomainError("VALIDATION_FAILED", "Thay đổi điểm phải qua đề xuất hiệu chỉnh có lý do và bằng chứng; không chốt thay đổi trực tiếp", { fieldErrors: { final_rating: `Điểm hiện tại ${cur}` } });
      assertTransition("review", r.status, "finalized");
      await ctx.tx(async (q) => {
        await q.query("UPDATE reviews SET status = 'finalized', final_rating = $2, final_reviewer_id = $3, final_reason = $4, finalized_at = $5, updated_at = $5, version = version + 1 WHERE id = $1", [id, b.final_rating, ctx.user.id, b.reason, ctx.nowIso()]);
        await ctx.audit(q, { action: "review.finalize", object_type: "review", object_id: id, summary: `Chốt điểm cuối ${b.final_rating}`, reason: b.reason });
        await ctx.outbox(q, { aggregate_type: "review", aggregate_id: id, aggregate_version: Number(r.version) + 1, type: "ReviewFinalized", payload: { review_id: id } });
      });
      return { status: 200, body: { data: { id, status: "finalized", final_rating: b.final_rating, version: Number(r.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- khiếu nại ----------
  app.get("/api/v1/performance-appeals", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const vis = await perfVisible(ctx);
    const params: unknown[] = [e.id];
    let where = "legal_entity_id = $1";
    if (vis) { params.push(vis); where += ` AND employment_id = ANY($${params.length})`; }
    const rows = await ctx.q(`SELECT id, review_id, employment_id, reason, evidence_ids, state, rating_at_appeal::text, outcome, rating_after::text, resolution, resolved_at, request_note, created_at, updated_at, version FROM performance_appeals WHERE ${where} ORDER BY created_at DESC`, params);
    const people = await peopleOf(ctx, rows.map((r) => r.employment_id));
    const myReview = ctx.scope.employment_id ? (await ctx.q(`SELECT ${REVIEW_COLS} FROM reviews WHERE employment_id = $1 AND legal_entity_id = $2 ORDER BY created_at DESC LIMIT 1`, [ctx.scope.employment_id, e.id]))[0] : null;
    return sendOk(reply, {
      items: rows.map((a) => ({ ...a, rating_at_appeal: r2(a.rating_at_appeal), rating_after: r2(a.rating_after), resolved_at: iso(a.resolved_at), created_at: iso(a.created_at), updated_at: iso(a.updated_at), version: Number(a.version), employee_code: people.get(a.employment_id)?.employee_code ?? null, full_name: people.get(a.employment_id)?.full_name ?? null })),
      my_review: myReview ? { review_id: myReview.id, status: myReview.status, version: Number(myReview.version), final_rating: ["finalized", "appealed", "resolved"].includes(myReview.status) ? r2(myReview.final_rating) : null, final_reason: ["finalized", "appealed", "resolved"].includes(myReview.status) ? myReview.final_reason : null, can_appeal: myReview.status === "finalized" } : null
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/performance-appeals", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-appeals", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      const b = z.strictObject({ review_id: z.string().max(80), reason: z.string().trim().min(20, "Nêu rõ lý do (tối thiểu 20 ký tự)").max(3000), evidence_ids: z.array(z.string().max(80)).max(20).default([]) }).parse(req.body ?? {});
      const r = await loadReview(ctx, b.review_id);
      if (!isSelf(ctx, r.employment_id)) throw new DomainError("NOT_FOUND");
      if (r.status !== "finalized") throw new DomainError("CONFLICT", r.status === "appealed" ? "Đã có khiếu nại đang xử lý" : "Chỉ khiếu nại khi đánh giá đã chốt cuối");
      if (b.evidence_ids.length) {
        const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.evidence_ids, r.employment_id]);
        if (ok.length !== new Set(b.evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ của bạn", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      }
      assertTransition("review", r.status, "appealed");
      const id = newId("apl");
      const flag = injectionFlag(b.reason);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO performance_appeals (id, tenant_id, legal_entity_id, review_id, employment_id, reason, evidence_ids, state, rating_at_appeal, injection_flag, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,$11,$11,1)", [id, ctx.tenant.id, ctx.entity!.id, r.id, r.employment_id, b.reason, b.evidence_ids, r.final_rating, flag, ctx.user.id, ctx.nowIso()]);
        await q.query("UPDATE reviews SET status = 'appealed', updated_at = $2, version = version + 1 WHERE id = $1", [r.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "appeal.open", object_type: "review", object_id: r.id, summary: "Nhân viên khiếu nại điểm cuối; mở quy trình xem xét, giữ nguyên lịch sử" });
      });
      return { status: 201, body: { data: { id, state: "open", review_status: "appealed", injection_flag: flag }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance-appeals/:id/request-evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-appeals/:id/request-evidence", async () => {
      const ctx = req.ctx;
      ctx.require("calibration.decide");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().min(10).max(1000) }).parse(req.body ?? {});
      const a = (await ctx.q<{ id: string; employment_id: string; state: string; version: number }>("SELECT id, employment_id, state, version FROM performance_appeals WHERE id = $1 AND legal_entity_id = $2", [id, ctx.requireEntity().id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      await assertPerfVisible(ctx, a.employment_id);
      assertVersion(a.version, b.expected_version, "Khiếu nại");
      if (a.state !== "open") throw new DomainError("CONFLICT", "Khiếu nại không ở trạng thái mở");
      await ctx.tx(async (q) => {
        await q.query("UPDATE performance_appeals SET state = 'evidence_requested', request_note = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, b.note, ctx.nowIso()]);
        await ctx.audit(q, { action: "appeal.request_evidence", object_type: "performance_appeal", object_id: id, summary: "Yêu cầu nhân viên bổ sung bằng chứng", reason: b.note });
      });
      return { status: 200, body: { data: { id, state: "evidence_requested", version: Number(a.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance-appeals/:id/evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-appeals/:id/evidence", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), evidence_ids: z.array(z.string().max(80)).min(1).max(20) }).parse(req.body ?? {});
      const a = (await ctx.q<{ id: string; employment_id: string; state: string; version: number; evidence_ids: string[] }>("SELECT id, employment_id, state, version, evidence_ids FROM performance_appeals WHERE id = $1 AND legal_entity_id = $2", [id, ctx.requireEntity().id]))[0];
      if (!a || !isSelf(ctx, a.employment_id)) throw new DomainError("NOT_FOUND");
      assertVersion(a.version, b.expected_version, "Khiếu nại");
      if (!["open", "evidence_requested"].includes(a.state)) throw new DomainError("CONFLICT", "Khiếu nại đã đóng");
      const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.evidence_ids, a.employment_id]);
      if (ok.length !== new Set(b.evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ của bạn", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      const merged = [...new Set([...(a.evidence_ids ?? []), ...b.evidence_ids])];
      await ctx.tx(async (q) => {
        await q.query("UPDATE performance_appeals SET evidence_ids = $2, state = 'open', updated_at = $3, version = version + 1 WHERE id = $1", [id, merged, ctx.nowIso()]);
        await ctx.audit(q, { action: "appeal.add_evidence", object_type: "performance_appeal", object_id: id, summary: `Bổ sung ${b.evidence_ids.length} bằng chứng cho khiếu nại` });
      });
      return { status: 200, body: { data: { id, state: "open", evidence_ids: merged, version: Number(a.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance-appeals/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-appeals/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("calibration.decide");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), outcome: z.enum(["upheld", "changed"]), rating_after: rating.nullable().optional(), resolution: z.string().trim().min(10, "Ghi rõ căn cứ kết luận").max(3000), evidence_ids: z.array(z.string().max(80)).max(20).default([]), factors: z.array(z.string().trim().max(60)).max(20).default([]) }).parse(req.body ?? {});
      assertAllowedFactors(b.factors);
      const a = (await ctx.q<{ id: string; review_id: string; employment_id: string; state: string; version: number; rating_at_appeal: string | null }>("SELECT id, review_id, employment_id, state, version, rating_at_appeal::text FROM performance_appeals WHERE id = $1 AND legal_entity_id = $2", [id, ctx.requireEntity().id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      await assertPerfVisible(ctx, a.employment_id);
      if (isSelf(ctx, a.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không tự xử lý khiếu nại của chính mình");
      assertVersion(a.version, b.expected_version, "Khiếu nại");
      if (!["open", "evidence_requested"].includes(a.state)) throw new DomainError("CONFLICT", "Khiếu nại đã được xử lý");
      if (b.outcome === "changed") {
        if (!b.rating_after) throw new DomainError("VALIDATION_FAILED", "Thay đổi điểm cần điểm mới", { fieldErrors: { rating_after: "Bắt buộc" } });
        if (!(await evidenceValid(ctx, b.evidence_ids, a.employment_id))) throw new DomainError("VALIDATION_FAILED", "Thay đổi điểm cần bằng chứng hợp lệ", { fieldErrors: { evidence_ids: "Bắt buộc bằng chứng" } });
      }
      const r = (await ctx.q<{ status: string; version: number }>("SELECT status, version FROM reviews WHERE id = $1", [a.review_id]))[0];
      assertTransition("review", r.status, "resolved");
      await ctx.tx(async (q) => {
        await q.query("UPDATE performance_appeals SET state = 'resolved', outcome = $2, rating_after = $3, resolution = $4, resolved_by = $5, resolved_at = $6, updated_at = $6, version = version + 1 WHERE id = $1", [id, b.outcome, b.outcome === "changed" ? b.rating_after : a.rating_at_appeal, b.resolution, ctx.user.id, ctx.nowIso()]);
        if (b.outcome === "changed") {
          await q.query("INSERT INTO calibration_decisions (id, tenant_id, legal_entity_id, review_id, employment_id, from_rating, to_rating, reason, evidence_ids, factors, state, proposed_by, decided_by, created_at, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'applied',$11,$11,$12,$12)", [newId("cd"), ctx.tenant.id, ctx.entity!.id, a.review_id, a.employment_id, a.rating_at_appeal, b.rating_after, `Kết luận khiếu nại: ${b.resolution}`, b.evidence_ids, b.factors, ctx.user.id, ctx.nowIso()]);
          await q.query("UPDATE reviews SET status = 'resolved', final_rating = $2, final_reviewer_id = $3, final_reason = $4, updated_at = $5, version = version + 1 WHERE id = $1", [a.review_id, b.rating_after, ctx.user.id, `Sau khiếu nại: ${b.resolution}`, ctx.nowIso()]);
        } else await q.query("UPDATE reviews SET status = 'resolved', updated_at = $2, version = version + 1 WHERE id = $1", [a.review_id, ctx.nowIso()]);
        await ctx.audit(q, { action: "appeal.resolve", object_type: "performance_appeal", object_id: id, summary: b.outcome === "changed" ? `Chấp nhận khiếu nại: ${a.rating_at_appeal ?? "N/A"} → ${b.rating_after}` : "Giữ nguyên điểm sau xem xét", reason: b.resolution });
      });
      return { status: 200, body: { data: { id, state: "resolved", outcome: b.outcome, rating_before: r2(a.rating_at_appeal), rating_after: b.outcome === "changed" ? b.rating_after : r2(a.rating_at_appeal) }, meta: ctx.meta() } };
    }, { required: true })
  );
}
