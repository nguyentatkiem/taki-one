/**
 * S16 Kiểm duyệt và chất lượng bài (/reviews, /reviews/:id với id = content id).
 * Cổng chất lượng chạy lại bằng code (không LLM, không AI detector); điểm tổng chỉ hỗ trợ, blocker không bị che.
 * Quyết định theo giai đoạn factual → editorial → expert → final; approval gắn revision + body_hash, hết hạn sau
 * 14 ngày; sửa nội dung sau duyệt làm approval cũ mất hiệu lực. Còn blocker → HARD_BLOCKER.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, CONTENT_TRANSITIONS, diffBodies, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { approvalValid, computeGates, loadApprovalState, loadContent, loadRevision, revisionView, rows, STAGES, todayIn, userNames, type Stage } from "./g3-shared";

const REVIEW_STATES = ["factual_review", "editorial_review", "changes_requested"];
const APPROVAL_TTL_DAYS = 14;

const STAGE_LABEL: Record<Stage, string> = { factual: "Kiểm chứng dữ kiện", editorial: "Biên tập", expert: "Chuyên gia", final: "Duyệt cuối" };

function stagePrereq(stage: Stage, required: Stage[]): Stage[] {
  if (stage === "factual") return [];
  if (stage === "editorial" || stage === "expert") return ["factual"];
  return required.filter((s) => s !== "final");
}

async function latestChecks(ctx: Ctx, contentId: string, revisionId: string | null) {
  if (!revisionId) return [];
  const list = await ctx.q<{ id: string; gate: string; label: string; status: "pass" | "warn" | "block"; detail: string; checked_by: string; checked_at: unknown }>("SELECT id, gate, label, status, detail, checked_by, checked_at FROM review_checks WHERE content_id = $1 AND revision_id = $2 ORDER BY checked_at DESC, id", [contentId, revisionId]);
  const seen = new Set<string>();
  const out: typeof list = [];
  for (const c of list) {
    if (seen.has(c.gate)) continue;
    seen.add(c.gate);
    out.push(c);
  }
  return out.map((c) => ({ ...c, checked_at: iso(c.checked_at) }));
}

export async function registerReviews(app: FastifyInstance) {
  app.get("/api/v1/reviews", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("review.read");
    const p = ctx.requireProject();
    const qs = req.query as { state?: string; site_id?: string };
    if (qs.site_id) await ctx.site(qs.site_id);
    const states = qs.state && [...REVIEW_STATES, "approved"].includes(qs.state) ? [qs.state] : REVIEW_STATES;
    const items = await ctx.q<any>(
      `SELECT i.id, i.title, i.state, i.site_id, i.author_display, i.author_user_id, i.expert_user_id, i.reviewer_user_id, i.current_revision_id, i.updated_at, i.quality_score, r.revision_no, r.body_hash,
         (SELECT count(*)::int FROM review_checks c WHERE c.content_id = i.id AND c.revision_id = i.current_revision_id) AS check_rows
       FROM content_items i LEFT JOIN content_revisions r ON r.id = i.current_revision_id
       WHERE i.project_id = $1 AND i.state = ANY($2) AND ($3::text IS NULL OR i.site_id = $3) ORDER BY i.updated_at DESC`,
      [p.id, states, qs.site_id || null]
    );
    const names = await userNames(ctx, items.flatMap((i: any) => [i.expert_user_id, i.reviewer_user_id]));
    const out = [];
    for (const i of items) {
      const checks = await latestChecks(ctx, i.id, i.current_revision_id);
      const approvals = await ctx.q<any>("SELECT stage, revision_id, body_hash, decision, state, expires_at FROM content_approvals WHERE content_id = $1", [i.id]);
      const valid = approvals.filter((a: any) => approvalValid(a, { id: i.current_revision_id, body_hash: i.body_hash }, ctx.nowIso())).map((a: any) => a.stage as Stage);
      const required: Stage[] = i.expert_user_id ? ["factual", "editorial", "expert", "final"] : ["factual", "editorial", "final"];
      out.push({
        id: i.id, title: i.title, state: i.state, site_id: i.site_id, author: i.author_display, revision_no: i.revision_no, updated_at: iso(i.updated_at), quality_score: i.quality_score,
        expert_name: i.expert_user_id ? names.get(i.expert_user_id) : null, reviewer_name: i.reviewer_user_id ? names.get(i.reviewer_user_id) : null,
        checks_ran: checks.length > 0, blockers: checks.filter((c) => c.status === "block").length, warnings: checks.filter((c) => c.status === "warn").length,
        valid_stages: valid, next_stage: required.find((s) => !valid.includes(s)) ?? null
      });
    }
    const counts = await ctx.q<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM content_items WHERE project_id = $1 AND state = ANY($2) GROUP BY state", [p.id, [...REVIEW_STATES, "approved"]]);
    return sendOk(reply, { items: out, counts: Object.fromEntries(counts.map((c) => [c.state, c.n])) }, ctx.meta({ warnings: ["Điểm kiểm tra nội bộ, không phải điểm Google; không dùng AI detector để kết luận chất lượng"] }));
  });

  app.get("/api/v1/reviews/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("review.read");
    const p = ctx.requireProject();
    const id = (req.params as { id: string }).id;
    // PGlite một kết nối: nạp cache site TRƯỚC transaction (ctx.site trong tx không mở truy vấn lồng)
    await ctx.sites();
    const d = await ctx.tx(async (q) => {
      const item = await loadContent(q, p.id, id);
      const site = await ctx.site(item.site_id);
      const rev = await loadRevision(q, item.id, item.current_revision_id);
      // Bản so sánh: bản đã đăng, nếu không có thì bản trước đó
      const baseId = item.published_revision_id && item.published_revision_id !== item.current_revision_id ? item.published_revision_id : rev?.base_revision_id ?? null;
      const base = await loadRevision(q, item.id, baseId);
      const live = rev ? await computeGates(q, { item, rev, today: todayIn(ctx, site.timezone), domain: site.domain }) : null;
      const ap = await loadApprovalState(q, item, rev, ctx.nowIso());
      const brief = item.brief_id ? (await rows(q, "SELECT id, title, status, intent, unique_value, questions, acceptance FROM briefs WHERE id = $1", [item.brief_id]))[0] ?? null : null;
      return { item, site, rev, base, live, ap, brief };
    });
    const checks = await latestChecks(ctx, id, d.item.current_revision_id);
    const older = d.item.current_revision_id ? await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM review_checks WHERE content_id = $1 AND revision_id <> $2", [id, d.item.current_revision_id]) : [];
    const names = await userNames(ctx, [...d.ap.list.map((a) => a.reviewer_user_id), d.item.expert_user_id, d.item.author_user_id, d.item.reviewer_user_id]);
    const stored = checks.length ? { gates: checks, blocked: checks.some((c) => c.status === "block"), score: Math.round((checks.reduce((a, c) => a + (c.status === "pass" ? 1 : c.status === "warn" ? 0.5 : 0), 0) / checks.length) * 100), ran_at: checks[0].checked_at } : null;
    const blockersLive = d.live?.summary.blockers ?? [];
    const isAuthor = ctx.user.id === d.item.author_user_id;
    const inReview = ["factual_review", "editorial_review"].includes(d.item.state);
    const stageCan = (s: Stage) => {
      if (!inReview) return `Bài đang ở trạng thái ${d.item.state}`;
      if (s === "expert" ? !ctx.has("review.expert") : !ctx.has("review.decide")) return s === "expert" ? "Cần vai trò chuyên gia" : "Cần quyền duyệt nội dung";
      if (isAuthor) return "Tác giả không tự duyệt bài của mình";
      const missing = stagePrereq(s, d.ap.required).filter((x) => !d.ap.valid[x]);
      if (missing.length) return `Cần duyệt trước: ${missing.map((m) => STAGE_LABEL[m]).join(", ")}`;
      if (!stored) return "Chạy kiểm tra cho revision hiện tại trước khi duyệt";
      if (blockersLive.length) return `Còn ${blockersLive.length} lỗi chặn: ${blockersLive.map((b) => b.label).join(", ")}`;
      if (d.ap.valid[s]) return "Giai đoạn này đã được duyệt cho bản hiện tại";
      return null;
    };
    return sendOk(reply, {
      content: { id: d.item.id, title: d.item.title, slug: d.item.slug, state: d.item.state, target_url: d.item.target_url, author: d.item.author_display, author_user_id: d.item.author_user_id, expert_name: d.item.expert_user_id ? names.get(d.item.expert_user_id) : null, reviewer_name: d.item.reviewer_user_id ? names.get(d.item.reviewer_user_id) : null, version: d.item.version, approved_revision_id: d.item.approved_revision_id, published_revision_id: d.item.published_revision_id, meta_title: d.item.meta_title, meta_description: d.item.meta_description, quality_score: d.item.quality_score },
      site: { id: d.site.id, domain: d.site.domain },
      revision: revisionView(d.rev),
      base_revision: d.base ? { id: d.base.id, revision_no: d.base.revision_no, label: d.base.id === d.item.published_revision_id ? "Bản đang đăng" : "Bản trước" } : null,
      diff: d.rev && d.base ? diffBodies(d.base.body, d.rev.body) : [],
      brief: d.brief,
      checks: stored,
      older_check_rows: older[0]?.n ?? 0,
      live: d.live ? { gates: d.live.gates, summary: d.live.summary } : null,
      claims: d.live?.claims ?? [],
      assets: d.live?.assets ?? [],
      similar: d.live?.similar ?? [],
      approvals: d.ap.list.map((a) => ({ ...a, created_at: iso(a.created_at), expires_at: iso(a.expires_at), reviewer_name: names.get(a.reviewer_user_id) ?? a.reviewer_user_id, valid_for_current: approvalValid(a, d.rev, ctx.nowIso()), stage_label: STAGE_LABEL[a.stage] })),
      stages: d.ap.required.map((s) => ({ stage: s, label: STAGE_LABEL[s], approved: Boolean(d.ap.valid[s]), approved_by: d.ap.valid[s] ? names.get(d.ap.valid[s]!.reviewer_user_id) : null, can_approve: stageCan(s) === null, reason: stageCan(s) })),
      next_stage: d.ap.next,
      can: {
        run_checks: ctx.has("review.decide") || ctx.has("review.expert") || ctx.has("content.submit"),
        request_changes: (ctx.has("review.decide") || ctx.has("review.expert")) && inReview && !isAuthor,
        request_changes_reason: !(ctx.has("review.decide") || ctx.has("review.expert")) ? "Cần quyền duyệt nội dung" : !inReview ? `Bài đang ở trạng thái ${d.item.state}` : isAuthor ? "Tác giả không tự quyết định bài của mình" : null
      },
      approval_ttl_days: APPROVAL_TTL_DAYS
    }, ctx.meta({ site_id: d.item.site_id, warnings: ["Điểm kiểm tra nội bộ, không phải điểm Google"] }));
  });

  /** Chạy lại cổng chất lượng cho revision hiện tại; lưu review_checks (lịch sử giữ nguyên). */
  app.post("/api/v1/reviews/:id/checks", async (req, reply) =>
    withIdempotency(req, reply, "POST /reviews/:id/checks", async () => {
      const ctx = req.ctx;
      if (!(ctx.has("review.decide") || ctx.has("review.expert") || ctx.has("content.submit"))) ctx.require("review.decide");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      z.strictObject({ expected_revision_id: z.string().min(1).optional() }).parse(req.body ?? {});
      // PGlite một kết nối: nạp cache site TRƯỚC transaction (ctx.site trong tx không mở truy vấn lồng)
      await ctx.sites();
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, id);
        const site = await ctx.site(item.site_id);
        const rev = await loadRevision(q, item.id, item.current_revision_id);
        if (!rev) throw new DomainError("CONFLICT", "Bài chưa có revision để kiểm tra");
        const g = await computeGates(q, { item, rev, today: todayIn(ctx, site.timezone), domain: site.domain });
        const now = ctx.nowIso();
        for (const x of g.gates) await q.query("INSERT INTO review_checks (id, tenant_id, content_id, revision_id, gate, label, status, detail, checked_by, checked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("rc"), ctx.tenant.id, item.id, rev.id, x.gate, x.label, x.status, x.detail, ctx.user.id, now]);
        await q.query("UPDATE content_items SET quality_score = $2 WHERE id = $1", [item.id, g.summary.score]);
        await ctx.audit(q, { action: "review.checks_run", object_type: "content", object_id: item.id, summary: `Kiểm tra revision ${rev.revision_no}: ${g.summary.blockers.length} lỗi chặn, ${g.summary.warnings.length} cảnh báo, điểm nội bộ ${g.summary.score}` });
        return { revision_id: rev.id, gates: g.gates, blocked: g.summary.blocked, score: g.summary.score, checked_at: now };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/reviews/:id/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /reviews/:id/decisions", async () => {
      const ctx = req.ctx;
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ stage: z.enum(STAGES), decision: z.enum(["approve", "request_changes", "reject"]), expected_revision_id: z.string().min(1), expected_body_hash: z.string().min(10), comment: z.string().trim().max(1000).optional(), block_id: z.string().min(1).max(40).optional() }).parse(req.body ?? {});
      ctx.require(body.stage === "expert" ? "review.expert" : "review.decide");
      // PGlite một kết nối: nạp cache site TRƯỚC transaction (ctx.site trong tx không mở truy vấn lồng)
      await ctx.sites();
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, id, true);
        const site = await ctx.site(item.site_id);
        const rev = await loadRevision(q, item.id, item.current_revision_id);
        if (!rev) throw new DomainError("CONFLICT", "Bài chưa có revision");
        if (rev.id !== body.expected_revision_id || rev.body_hash !== body.expected_body_hash) throw new DomainError("APPROVAL_INVALID", "Bạn đang quyết định trên một bản khác bản hiện tại; tải lại để xem bản mới", { context: { current_revision_id: rev.id, current_body_hash: rev.body_hash } });
        if (!["factual_review", "editorial_review"].includes(item.state)) throw new DomainError("CONFLICT", `Bài đang ở trạng thái ${item.state}: chỉ quyết định khi đang kiểm duyệt`);
        if (ctx.user.id === item.author_user_id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Tác giả không tự duyệt bài của mình");
        if (body.block_id && !rev.body.blocks.some((b) => b.id === body.block_id)) throw new DomainError("VALIDATION_FAILED", `Không có block ${body.block_id}`, { fieldErrors: { block_id: "Không tồn tại" } });
        const ap = await loadApprovalState(q, item, rev, ctx.nowIso());
        const now = ctx.nowIso();
        const role = ctx.roles[0] ?? "member";
        let nextState = item.state;
        if (body.decision === "approve") {
          const missing = stagePrereq(body.stage, ap.required).filter((s) => !ap.valid[s]);
          if (missing.length) throw new DomainError("CONFLICT", `Cần duyệt trước: ${missing.map((m) => STAGE_LABEL[m]).join(", ")}`);
          if (!ap.required.includes(body.stage)) throw new DomainError("VALIDATION_FAILED", "Bài này không yêu cầu giai đoạn chuyên gia");
          const g = await computeGates(q, { item, rev, today: todayIn(ctx, site.timezone), domain: site.domain });
          if (g.summary.blocked) throw new DomainError("HARD_BLOCKER", `Còn ${g.summary.blockers.length} lỗi chặn: ${g.summary.blockers.map((b) => `${b.label} (${b.detail})`).join("; ")}`, { context: { blockers: g.summary.blockers.map((b) => b.gate), score: g.summary.score } });
          if (body.stage === "factual" && item.state === "factual_review") nextState = "editorial_review";
          if (body.stage === "final") {
            if (item.state !== "editorial_review") throw new DomainError("CONFLICT", "Duyệt cuối chỉ sau khi qua kiểm chứng dữ kiện");
            nextState = "approved";
          }
          if (nextState !== item.state) assertTransition("content", CONTENT_TRANSITIONS, item.state, nextState);
          await q.query("INSERT INTO content_approvals (id, tenant_id, content_id, revision_id, body_hash, stage, reviewer_user_id, reviewer_role, decision, comment, state, block_id, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'approve',$9,'approved',$10,$11,$12)", [newId("cap"), ctx.tenant.id, item.id, rev.id, rev.body_hash, body.stage, ctx.user.id, role, body.comment ?? null, body.block_id ?? null, new Date(Date.parse(now) + APPROVAL_TTL_DAYS * 86_400_000).toISOString(), now]);
          await q.query(`UPDATE content_items SET state = $2, quality_score = $3, ${body.stage === "final" ? "approved_revision_id = $5," : ""} version = version + 1, updated_at = $4 WHERE id = $1`, body.stage === "final" ? [item.id, nextState, g.summary.score, now, rev.id] : [item.id, nextState, g.summary.score, now]);
          await ctx.audit(q, { action: `review.approve_${body.stage}`, object_type: "content", object_id: item.id, summary: `Duyệt ${STAGE_LABEL[body.stage]} revision ${rev.revision_no} (${rev.body_hash.slice(0, 19)}…)${body.stage === "final" ? ": bản được phép xuất bản qua gateway" : ""}`, after: { revision_id: rev.id, body_hash: rev.body_hash, state: nextState } });
          if (body.stage === "final") await ctx.outbox(q, { aggregate_type: "content", aggregate_id: item.id, type: "ContentApproved", payload: { revision_id: rev.id, body_hash: rev.body_hash } });
        } else {
          if (!body.comment || body.comment.length < 5) throw new DomainError("VALIDATION_FAILED", "Ghi rõ cần sửa gì (ít nhất 5 ký tự)", { fieldErrors: { comment: "Bắt buộc" } });
          nextState = "changes_requested";
          assertTransition("content", CONTENT_TRANSITIONS, item.state, nextState);
          await q.query("INSERT INTO content_approvals (id, tenant_id, content_id, revision_id, body_hash, stage, reviewer_user_id, reviewer_role, decision, comment, state, block_id, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,$13)", [newId("cap"), ctx.tenant.id, item.id, rev.id, rev.body_hash, body.stage, ctx.user.id, role, body.decision, body.comment, body.decision === "reject" ? "rejected" : "changes_requested", body.block_id ?? null, now]);
          await q.query("UPDATE content_items SET state = $2, version = version + 1, updated_at = $3 WHERE id = $1", [item.id, nextState, now]);
          await ctx.audit(q, { action: `review.${body.decision}`, object_type: "content", object_id: item.id, summary: `${body.decision === "reject" ? "Từ chối" : "Yêu cầu sửa"} (${STAGE_LABEL[body.stage]})${body.block_id ? ` tại block ${body.block_id}` : ""}: ${body.comment}` });
        }
        return { id: item.id, state: nextState, stage: body.stage, decision: body.decision };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
