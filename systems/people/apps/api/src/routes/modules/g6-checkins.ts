/**
 * G6 · S34 Check-in hiệu suất và bằng chứng. Số liệu thực tế lấy từ quan sát nguồn (read-only); nhân viên gửi check-in,
 * bằng chứng, bình luận và phản biện; quản lý phản hồi/coaching nhưng không sửa actual nguồn. Phản biện tạo revision mới
 * (source_status = disputed) → KPI tạm tính, điểm cuối chưa chốt (P08). Gợi ý coaching là bản nháp quy tắc, có nhãn AI nhỏ,
 * chỉ dùng KPI/check-in, không dùng thuộc tính nhạy cảm (T104).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { dateStr, iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import type { Ctx } from "../../context";
import { assertAllowedFactors, assertPerfVisible, authorRole, DATE_RE, injectionFlag, isSelf, loadHeads, PERIOD_RE, peopleOf, perfVisible, periodRange, rescore, runCtx, scoreCards, scoredOut, type Scored } from "./g6-common";

const date = z.string().regex(DATE_RE, "Ngày dạng YYYY-MM-DD");

function coachingDraft(s: Scored, blocker: string | null): { label: string; text: string[]; features_used: string[] } {
  const features = ["kpi_scorecard", "checkin_blocker"];
  assertAllowedFactors(features);
  const lines: string[] = [];
  for (const it of s.items) {
    if (it.status === "missing") lines.push(`${it.name}: chưa có dữ liệu (N/A). Trao đổi để bổ sung nguồn trước khi đánh giá, không coi là điểm thấp.`);
    else if (it.status === "provisional") lines.push(`${it.name}: đang tạm tính (${it.reason}). Chờ xác minh nguồn hoặc đủ mẫu rồi mới kết luận.`);
    else if (it.score !== null && Number(it.score) < 100) lines.push(`${it.name}: đạt ${it.score}/100. Gợi ý câu hỏi coaching: điều gì cản trở, cần hỗ trợ gì trong tuần tới?`);
  }
  if (blocker) lines.push(`Blocker nhân viên nêu: "${blocker.slice(0, 160)}". Thống nhất một hành động cụ thể và người hỗ trợ.`);
  if (!lines.length) lines.push("Các KPI đều đạt hoặc vượt mục tiêu. Gợi ý: ghi nhận kết quả và trao đổi mục tiêu phát triển tiếp theo.");
  return { label: "Gợi ý AI · bản nháp, người quản lý và nhân viên quyết định", text: lines, features_used: features };
}

async function pickScorecard(ctx: Ctx, f: { scorecard_id?: string; employment_id?: string; period: string }): Promise<string | null> {
  const e = ctx.requireEntity();
  if (f.scorecard_id) return f.scorecard_id;
  const emp = f.employment_id ?? ctx.scope.employment_id;
  if (!emp) return null;
  if (f.employment_id) await assertPerfVisible(ctx, emp);
  const r = await ctx.q<{ id: string }>("SELECT id FROM scorecards WHERE legal_entity_id = $1 AND employment_id = $2 AND period = $3 ORDER BY created_at DESC LIMIT 1", [e.id, emp, f.period]);
  return r[0]?.id ?? null;
}

export async function registerCheckins(app: FastifyInstance) {
  app.get("/api/v1/performance-checkins", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const f = z.object({ scorecard_id: z.string().max(80).optional(), employment_id: z.string().max(80).optional(), period: z.string().regex(PERIOD_RE).default("2026-11") }).parse(req.query ?? {});
    const vis = await perfVisible(ctx);
    // danh sách có thể chọn (theo phạm vi)
    const params: unknown[] = [e.id, f.period];
    let where = "legal_entity_id = $1 AND period = $2";
    if (vis) { params.push(vis); where += ` AND employment_id = ANY($${params.length})`; }
    const options = await ctx.q<{ id: string; employment_id: string; status: string }>(`SELECT id, employment_id, status FROM scorecards WHERE ${where} ORDER BY employment_id LIMIT 300`, params);
    const optPeople = await peopleOf(ctx, options.map((o) => o.employment_id));
    const selectable = options.map((o) => ({ scorecard_id: o.id, employment_id: o.employment_id, employee_code: optPeople.get(o.employment_id)?.employee_code ?? null, full_name: optPeople.get(o.employment_id)?.full_name ?? null, status: o.status }));
    let scId = await pickScorecard(ctx, f);
    if (!scId && !f.employment_id && selectable.length && ctx.has("performance.read")) scId = selectable[0].scorecard_id;
    if (!scId) return sendOk(reply, { scorecard: null, selectable, checkins: [], evidence: [], comments: [], coaching: null, gaps: [] }, ctx.meta({ as_of: ctx.nowIso(), missing_reasons: { scorecard: "Chưa có scorecard trong kỳ cho hồ sơ này" } }));
    const heads = await loadHeads(runCtx(ctx), "id = $1 AND legal_entity_id = $2", [scId, e.id]);
    if (!heads.length) throw new DomainError("NOT_FOUND");
    await assertPerfVisible(ctx, heads[0].employment_id);
    const s = (await scoreCards(runCtx(ctx), heads, ctx.today())).get(scId)!;
    const emp = s.head.employment_id;
    const people = await peopleOf(ctx, [emp]);
    const checkins = await ctx.q("SELECT id, scorecard_version, week_from, week_to, summary, blocker, confidence, evidence_ids, author_role, submitted_by, submitted_at FROM performance_checkins WHERE scorecard_id = $1 ORDER BY week_from DESC, submitted_at DESC", [scId]);
    const evidence = await ctx.q("SELECT id, kind, title, source, source_ref, captured_at, window_from, window_to, status, injection_flag, created_by, created_at FROM performance_evidence WHERE employment_id = $1 ORDER BY created_at DESC LIMIT 50", [emp]);
    const comments = await ctx.q("SELECT id, scorecard_id, checkin_id, observation_id, kind, author_name, author_role, body, injection_flag, created_at FROM performance_comments WHERE employment_id = $1 AND (scorecard_id = $2 OR scorecard_id IS NULL) ORDER BY created_at DESC LIMIT 50", [emp, scId]);
    const users = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set(checkins.map((c) => c.submitted_by))]]);
    const un = new Map(users.rows.map((u) => [u.id, u.name]));
    const latestBlocker = (checkins.find((c) => c.blocker)?.blocker as string | undefined) ?? null;
    const canCoach = !isSelf(ctx, emp) && ctx.has("scorecard.manage");
    const gaps = s.items.map((i) => ({ name: i.name, code: i.code, unit: i.unit, target: i.target, range_lo: i.range_lo, range_hi: i.range_hi, actual: i.observation?.value ?? null, score: i.score, status: i.status, reason: i.reason, gap_note: i.status === "missing" ? "Chưa đủ dữ liệu" : i.status === "provisional" ? "Tạm tính" : i.score !== null && Number(i.score) < 100 ? `Còn thiếu ${(100 - Number(i.score)).toFixed(1)} điểm` : "Đạt" }));
    const data = {
      scorecard: { ...scoredOut(s), employee: people.get(emp) ?? null },
      selectable,
      checkins: checkins.map((c) => ({ ...c, week_from: dateStr(c.week_from), week_to: dateStr(c.week_to), submitted_at: iso(c.submitted_at), submitted_by_name: un.get(c.submitted_by) ?? c.submitted_by })),
      evidence: evidence.map((x) => ({ ...x, captured_at: iso(x.captured_at), created_at: iso(x.created_at), window_from: dateStr(x.window_from), window_to: dateStr(x.window_to) })),
      comments: comments.map((c) => ({ ...c, created_at: iso(c.created_at) })),
      gaps,
      coaching: canCoach || ctx.has("performance.manage") ? coachingDraft(s, latestBlocker) : null,
      permissions: { can_checkin: isSelf(ctx, emp) || ctx.has("scorecard.manage"), can_coach: canCoach, can_dispute: isSelf(ctx, emp) || ctx.has("performance.manage"), can_sync: ctx.has("scorecard.manage") || ctx.has("performance.manage") }
    };
    return sendOk(reply, data, ctx.meta({ as_of: s.items.map((i) => i.observation?.recorded_at).filter(Boolean).sort().pop() ?? ctx.nowIso(), freshness: s.items.some((i) => i.observation?.source_status === "stale") ? "stale" : "fresh", completeness: s.score_status === "final" ? "complete" : "partial", version: Number(s.head.version), missing_reasons: Object.fromEntries(s.items.filter((i) => i.status !== "scored").map((i) => [i.code, i.reason ?? "Chưa đủ dữ liệu"])) }));
  });

  app.post("/api/v1/performance-checkins", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-checkins", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const b = z.strictObject({ scorecard_id: z.string().max(80), scorecard_version: z.number().int().min(1), week_from: date, week_to: date, summary: z.string().trim().min(5).max(2000), blocker: z.string().trim().max(1000).nullable().optional(), confidence: z.enum(["high", "medium", "low"]), evidence_ids: z.array(z.string().max(80)).max(20).default([]) }).parse(req.body ?? {});
      const sc = (await ctx.q<{ id: string; employment_id: string; version: number; status: string; period: string }>("SELECT id, employment_id, version, status, period FROM scorecards WHERE id = $1 AND legal_entity_id = $2", [b.scorecard_id, e.id]))[0];
      if (!sc) throw new DomainError("NOT_FOUND");
      await assertPerfVisible(ctx, sc.employment_id);
      if (!isSelf(ctx, sc.employment_id)) ctx.require("scorecard.manage");
      else ctx.require("self.portal");
      assertVersion(sc.version, b.scorecard_version, "Scorecard");
      if (!["active", "frozen"].includes(sc.status)) throw new DomainError("CONFLICT", "Chỉ check-in trên scorecard đang hiệu lực hoặc vừa chốt số liệu");
      if (b.week_from > b.week_to) throw new DomainError("VALIDATION_FAILED", "Tuần không hợp lệ", { fieldErrors: { week_to: "Sau ngày bắt đầu" } });
      const pr = periodRange(sc.period);
      if (b.week_to < pr.from || b.week_from > pr.to) throw new DomainError("VALIDATION_FAILED", "Tuần check-in phải giao với kỳ của scorecard", { fieldErrors: { week_from: `Trong ${pr.from} đến ${pr.to}` } });
      if (b.evidence_ids.length) {
        const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.evidence_ids, sc.employment_id]);
        if (ok.length !== new Set(b.evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ này", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      }
      const role = authorRole(ctx, sc.employment_id);
      const dup = await ctx.q("SELECT id FROM performance_checkins WHERE scorecard_id = $1 AND week_from = $2 AND submitted_by = $3", [sc.id, b.week_from, ctx.user.id]);
      if (dup.length) throw new DomainError("CONFLICT", "Bạn đã gửi check-in cho tuần này", { context: { checkin_id: dup[0].id } });
      const id = newId("ckin");
      const flag = injectionFlag(`${b.summary} ${b.blocker ?? ""}`);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO performance_checkins (id, tenant_id, legal_entity_id, scorecard_id, employment_id, scorecard_version, week_from, week_to, summary, blocker, confidence, evidence_ids, author_role, submitted_by, submitted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [id, ctx.tenant.id, e.id, sc.id, sc.employment_id, sc.version, b.week_from, b.week_to, b.summary, b.blocker ?? null, b.confidence, b.evidence_ids, role, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "checkin.submit", object_type: "scorecard", object_id: sc.id, summary: `Gửi check-in tuần ${b.week_from} đến ${b.week_to}${flag ? " (nội dung có dấu hiệu chèn lệnh, chỉ hiển thị như dữ liệu)" : ""}` });
      });
      return { status: 201, body: { data: { id, scorecard_id: sc.id, injection_flag: flag }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance-comments", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-comments", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: z.string().max(80), scorecard_id: z.string().max(80).nullable().optional(), checkin_id: z.string().max(80).nullable().optional(), observation_id: z.string().max(80).nullable().optional(), kind: z.enum(["comment", "coaching", "dispute"]), body: z.string().trim().min(5).max(2000), evidence_ids: z.array(z.string().max(80)).max(10).default([]) }).parse(req.body ?? {});
      await assertPerfVisible(ctx, b.employment_id);
      const self = isSelf(ctx, b.employment_id);
      if (!self) ctx.requireAny("scorecard.manage", "performance.manage");
      if (b.kind === "coaching" && self) throw new DomainError("SCOPE_DENIED", "Phản hồi coaching do quản lý hoặc coach ghi");
      let sc: { id: string; status: string } | undefined;
      if (b.scorecard_id) {
        sc = (await ctx.q<{ id: string; status: string; employment_id: string }>("SELECT id, status, employment_id FROM scorecards WHERE id = $1 AND legal_entity_id = $2 AND employment_id = $3", [b.scorecard_id, e.id, b.employment_id]))[0];
        if (!sc) throw new DomainError("NOT_FOUND");
      }
      let obs: Record<string, any> | undefined;
      if (b.kind === "dispute") {
        if (!self) ctx.require("performance.manage");
        if (!b.observation_id) throw new DomainError("VALIDATION_FAILED", "Phản biện cần chỉ rõ số liệu (observation_id)", { fieldErrors: { observation_id: "Bắt buộc" } });
        obs = (await ctx.q("SELECT o.*, o.value::text AS value_s, o.numerator::text AS num_s, o.denominator::text AS den_s, s.id AS sc_id, s.status AS sc_status FROM metric_observations o JOIN scorecard_metrics sm ON sm.id = o.scorecard_metric_id JOIN scorecards s ON s.id = sm.scorecard_id WHERE o.id = $1 AND s.employment_id = $2 AND s.legal_entity_id = $3", [b.observation_id, b.employment_id, e.id]))[0];
        if (!obs) throw new DomainError("NOT_FOUND");
        if (["reviewed_final", "closed"].includes(obs.sc_status)) throw new DomainError("PERIOD_LOCKED", "Điểm đã chốt cuối; gửi khiếu nại qua quy trình đánh giá");
      }
      if (b.evidence_ids.length) {
        const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.evidence_ids, b.employment_id]);
        if (ok.length !== new Set(b.evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ này", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      }
      const id = newId("pcm");
      const flag = injectionFlag(b.body);
      const role = authorRole(ctx, b.employment_id);
      let newObs: string | null = null;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO performance_comments (id, tenant_id, legal_entity_id, employment_id, scorecard_id, checkin_id, observation_id, kind, author_user_id, author_name, author_role, body, injection_flag, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [id, ctx.tenant.id, e.id, b.employment_id, b.scorecard_id ?? obs?.sc_id ?? null, b.checkin_id ?? null, b.observation_id ?? null, b.kind, ctx.user.id, ctx.user.name, role, b.body, flag, ctx.nowIso()]);
        if (b.kind === "dispute" && obs && obs.source_status !== "disputed") {
          // Không sửa số liệu nguồn: thêm revision mới cùng giá trị, đánh dấu đang phản biện (giữ lịch sử)
          const maxRev = (await q.query<{ r: number }>("SELECT max(revision)::int AS r FROM metric_observations WHERE source_key = $1", [obs.source_key])).rows[0].r;
          newObs = newId("obs");
          await q.query(
            `INSERT INTO metric_observations (id, tenant_id, scorecard_metric_id, value, numerator, denominator, sample_size, source_snapshot_id, source_key, window_from, window_to, source_status, missing_reason, revision, recorded_by, created_at, source, source_ref, revision_reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'disputed',$12,$13,$14,$15,$16,$17,$18)`,
            [newObs, ctx.tenant.id, obs.scorecard_metric_id, obs.value_s, obs.num_s, obs.den_s, obs.sample_size, obs.source_snapshot_id, obs.source_key, obs.window_from, obs.window_to, obs.missing_reason, Number(maxRev) + 1, ctx.user.id, ctx.nowIso(), obs.source, obs.source_ref, `Phản biện: ${b.body.slice(0, 300)}`]
          );
          await rescore(ctx, q, obs.sc_id);
        }
        await ctx.audit(q, { action: `performance_comment.${b.kind}`, object_type: "employment", object_id: b.employment_id, summary: b.kind === "dispute" ? "Phản biện số liệu KPI; KPI chuyển tạm tính tới khi xác minh" : b.kind === "coaching" ? "Ghi phản hồi coaching" : "Thêm bình luận hiệu suất" });
      });
      return { status: 201, body: { data: { id, kind: b.kind, injection_flag: flag, disputed_observation_id: newObs }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance-evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance-evidence", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: z.string().max(80).optional(), kind: z.enum(["document", "work_sample", "course_certificate", "note"]), title: z.string().trim().min(3).max(300), source: z.string().trim().min(2).max(100).default("Nhân viên tải lên"), source_ref: z.string().trim().max(200).nullable().optional(), window_from: date.nullable().optional(), window_to: date.nullable().optional() }).parse(req.body ?? {});
      const emp = b.employment_id ?? ctx.scope.employment_id;
      if (!emp) throw new DomainError("VALIDATION_FAILED", "Cần chọn nhân sự", { fieldErrors: { employment_id: "Bắt buộc" } });
      await assertPerfVisible(ctx, emp);
      if (!isSelf(ctx, emp)) ctx.requireAny("scorecard.manage", "development.manage", "performance.manage");
      const id = newId("ev");
      const flag = injectionFlag(b.title);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO performance_evidence (id, tenant_id, legal_entity_id, employment_id, kind, title, source, source_ref, captured_at, window_from, window_to, status, injection_flag, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'submitted',$12,$13,$9)", [id, ctx.tenant.id, e.id, emp, b.kind, b.title, b.source, b.source_ref ?? null, ctx.nowIso(), b.window_from ?? null, b.window_to ?? null, flag, ctx.user.id]);
        await ctx.audit(q, { action: "evidence.submit", object_type: "employment", object_id: emp, summary: `Bổ sung bằng chứng "${b.title}" (chờ xác minh)` });
      });
      return { status: 201, body: { data: { id, status: "submitted", injection_flag: flag }, meta: ctx.meta() } };
    }, { required: true })
  );
}
