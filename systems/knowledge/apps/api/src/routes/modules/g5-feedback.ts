/**
 * G5 · M27 Phản hồi và khoảng trống (đặc tả mục 12; AC35).
 * Phản hồi tham chiếu câu hỏi, câu trả lời, nguồn và lý do → tạo việc review cho chủ sở hữu. KHÔNG sửa nguồn, KHÔNG đưa vào huấn luyện
 * (feedback.training_use luôn false, CHECK ở DB). Chủ sở hữu phân loại lỗi: nguồn sai, nguồn thiếu, retrieval, reasoning, UI.
 * "Tạo yêu cầu bổ sung" tạo knowledge_gap + việc cho chủ sở hữu tri thức.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ANSWER_STATUS, DomainError, FEEDBACK_STATUS, GAP_STATUS } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { nextCode } from "../../lib/serving";
import { loadDocuments } from "../../lib/access";
import { ANCHOR_REASON_LABEL, checkAnchors, type Citation } from "../../lib/g5-engine";
import type { ServerDeps } from "../../server";

export const RATING_LABEL: Record<string, string> = { helpful: "Hữu ích", not_helpful: "Không hữu ích", wrong: "Trả lời sai", wrong_citation: "Dẫn nguồn sai đoạn", missing: "Thiếu thông tin" };
export const ERROR_CLASS_LABEL: Record<string, string> = { source_wrong: "Nguồn sai", source_missing: "Nguồn thiếu", retrieval_wrong: "Truy hồi sai", reasoning_wrong: "Suy luận sai", ui_misleading: "Giao diện gây hiểu nhầm" };

const GAP_NEXT: Record<string, string[]> = {
  open: ["waiting_owner", "in_progress", "insufficient_source", "rejected"],
  waiting_owner: ["in_progress", "insufficient_source", "resolved", "rejected"],
  insufficient_source: ["in_progress", "waiting_owner", "resolved", "rejected"],
  in_progress: ["resolved", "insufficient_source", "rejected"],
  resolved: [],
  rejected: []
};

async function coordinator(ctx: { q: (s: string, p?: unknown[]) => Promise<any[]> }): Promise<string | null> {
  const r = await ctx.q("SELECT m.id FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.status = 'active' AND 'knowledge_manager' = ANY(ms.roles) ORDER BY m.id LIMIT 1");
  return r[0]?.id ?? null;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.post("/api/v1/feedback", async (req, reply) =>
    withIdempotency(req, reply, "POST /feedback", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = z.strictObject({ answer_id: z.string().min(1).max(80), rating: z.enum(["helpful", "not_helpful", "wrong", "wrong_citation", "missing"]), reason: z.string().trim().max(2000).optional(), error_class: z.enum(["source_wrong", "source_missing", "retrieval_wrong", "reasoning_wrong", "ui_misleading"]).optional() }).parse(req.body ?? {});
      const a = (await ctx.q<{ id: string; code: string; member_id: string; question: string; citations: Citation[] }>("SELECT id, code, member_id, question, citations FROM answers WHERE id = $1 OR code = $1", [body.answer_id]))[0];
      if (!a || a.member_id !== ctx.member.id) throw new DomainError("NOT_FOUND", "Không có câu trả lời này trong phạm vi của bạn");
      if (body.rating !== "helpful" && (!body.reason || body.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Ghi lý do để chủ sở hữu kiểm tra", { fieldErrors: { reason: "Cần lý do tối thiểu 5 ký tự" } });
      // Chủ sở hữu xử lý: chủ sở hữu tài liệu được dẫn đầu tiên; không có nguồn → điều phối viên tri thức
      const docId = a.citations?.[0]?.document_id ?? null;
      const doc = docId ? (await loadDocuments(ctx, "d.id = $1", [docId]))[0] : null;
      const owner = doc?.owner_member_id ?? (await coordinator(ctx));
      const out = await ctx.tx(async (q) => {
        const id = newId("fb");
        const code = await nextCode(q, ctx.tenant.id, "FB");
        const at = ctx.nowIso();
        const needsReview = body.rating !== "helpful";
        await q.query("INSERT INTO feedback (id, tenant_id, code, answer_id, answer_code, question, rating, reason, error_class, status, owner_member_id, training_use, submitted_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false,$12,$13,$13,1)", [id, ctx.tenant.id, code, a.id, a.code, a.question, body.rating, body.reason ?? null, body.error_class ?? null, needsReview ? "open" : "fixed", owner, ctx.member.id, at]);
        let taskId: string | null = null;
        if (needsReview) {
          taskId = newId("rt");
          await q.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'feedback',$3,$4,$5,'open',$6,$7,$8)", [taskId, ctx.tenant.id, id, `Kiểm tra ${code} · ${RATING_LABEL[body.rating]} · ${a.code}`, owner, new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString(), `feedback:${id}`, at]);
          if (owner) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner], category: "ai", kind: "feedback.created", title: `${code}: phản hồi "${RATING_LABEL[body.rating]}" cho ${a.code} cần kiểm tra`, link: `/feedback?open=${code}`, object_type: "feedback", object_id: id, actor_member_id: ctx.member.id, at });
        }
        await ctx.audit(q, { action: "feedback.created", object_type: "feedback", object_id: id, summary: `${code} · ${RATING_LABEL[body.rating]} · ${a.code}; không sửa nguồn, không huấn luyện`, after: { rating: body.rating, training_use: false } });
        await ctx.outbox(q, { aggregate_type: "feedback", aggregate_id: id, type: "FeedbackSubmitted", payload: { feedback_id: id, answer_id: a.id, rating: body.rating, training_use: false } });
        return { id, code, task_id: taskId };
      });
      if (owner) ctx.emit({ to: [owner], type: "badge.changed", data: {} });
      return { status: 201, body: { data: { feedback_id: out.id, code: out.code, review_task_id: out.task_id, owner_member_id: owner, training_use: false, status: body.rating === "helpful" ? "fixed" : "open", note: "Phản hồi không tự sửa nguồn và không đưa vào huấn luyện mô hình; chủ sở hữu xác minh và sửa ở đúng tầng" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Màn M27: câu hỏi chưa đáp ứng, phản hồi, khoảng trống, việc review của tôi. Phạm vi theo quyền. */
  app.get("/api/v1/feedback", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const manage = ctx.has("feedback.manage");
    const fb = await ctx.q<{ id: string; code: string; answer_id: string | null; answer_code: string | null; question: string | null; rating: string; reason: string | null; error_class: string | null; status: string; owner_member_id: string | null; training_use: boolean; submitted_by: string; created_at: Date; updated_at: Date; version: number }>(
      `SELECT id, code, answer_id, answer_code, question, rating, reason, error_class, status, owner_member_id, training_use, submitted_by, created_at, updated_at, version FROM feedback ${manage ? "" : "WHERE submitted_by = $1 OR owner_member_id = $1"} ORDER BY created_at DESC LIMIT 100`,
      manage ? [] : [ctx.member.id]
    );
    const answers = await ctx.q<{ id: string; code: string; status: string; citations: Citation[] }>("SELECT id, code, status, citations FROM answers WHERE id = ANY($1)", [fb.map((f) => f.answer_id).filter(Boolean)]);
    const checks = await checkAnchors(ctx, [ctx.principal], answers.flatMap((a) => a.citations.map((c) => c.anchor_id)));
    const tasks = await ctx.q<{ id: string; kind: string; object_id: string; title: string; assignee_member_id: string | null; status: string; due_at: Date | null; created_at: Date }>("SELECT id, kind, object_id, title, assignee_member_id, status, due_at, created_at FROM review_tasks WHERE kind IN ('feedback','gap','conflict') ORDER BY created_at DESC");
    const gaps = await ctx.q<{ id: string; code: string; title: string; question: string | null; detail: string; source_hint: string | null; status: string; owner_member_id: string | null; coordinator_member_id: string | null; from_answer_id: string | null; occurrences: number; created_by: string; created_at: Date; updated_at: Date; version: number }>(
      `SELECT id, code, title, question, detail, source_hint, status, owner_member_id, coordinator_member_id, from_answer_id, occurrences, created_by, created_at, updated_at, version FROM knowledge_gaps ${manage ? "" : "WHERE owner_member_id = $1 OR coordinator_member_id = $1 OR created_by = $1"} ORDER BY code`,
      manage ? [] : [ctx.member.id]
    );
    // Câu hỏi chưa đáp ứng: gom theo câu hỏi (không lộ người hỏi); chỉ người điều phối tri thức xem toàn bộ
    const unanswered = manage
      ? await ctx.q<{ id: string; code: string; question: string; status: string; created_at: Date; gaps: string[] }>("SELECT id, code, question, status, created_at, gaps FROM answers WHERE status IN ('insufficient_evidence','conflict') ORDER BY created_at DESC LIMIT 200")
      : await ctx.q<{ id: string; code: string; question: string; status: string; created_at: Date; gaps: string[] }>("SELECT id, code, question, status, created_at, gaps FROM answers WHERE member_id = $1 AND status IN ('insufficient_evidence','conflict') ORDER BY created_at DESC LIMIT 50", [ctx.member.id]);
    const groups = new Map<string, { key: string; question: string; count: number; last_at: string; status: string; status_label: string; sample_answer_id: string; sample_code: string; gap: string | null }>();
    for (const u of unanswered) {
      const k = fold(u.question).replace(/[?!.\s]+$/, "");
      const g = groups.get(k);
      if (g) g.count++;
      else groups.set(k, { key: k, question: u.question, count: 1, last_at: iso(u.created_at)!, status: u.status, status_label: ANSWER_STATUS[u.status]?.label ?? u.status, sample_answer_id: u.id, sample_code: u.code, gap: u.gaps?.[0] ?? null });
    }
    const linkedGap = (answerId: string) => gaps.find((g) => g.from_answer_id === answerId)?.code ?? null;
    const people = await membersLite(ctx, [...fb.flatMap((f) => [f.owner_member_id, manage ? f.submitted_by : null]), ...gaps.flatMap((g) => [g.owner_member_id, g.coordinator_member_id]), ...tasks.map((t) => t.assignee_member_id)]);
    const visibleTasks = tasks.filter((t) => t.assignee_member_id === ctx.member.id || (manage && t.status === "open"));
    return sendOk(reply, {
      can_manage: manage,
      policy_note: "Phản hồi không tự huấn luyện mô hình và không sửa nguồn; phải qua xác minh và phê duyệt nội dung ở đúng tầng",
      feedback: fb.map((f) => {
        const a = answers.find((x) => x.id === f.answer_id);
        const task = tasks.find((t) => t.kind === "feedback" && t.object_id === f.id);
        return {
          id: f.id, code: f.code, answer_id: f.answer_id, answer_code: f.answer_code, answer_status: a?.status ?? null, question: f.question, rating: f.rating, rating_label: RATING_LABEL[f.rating] ?? f.rating, reason: f.reason,
          error_class: f.error_class, error_class_label: f.error_class ? ERROR_CLASS_LABEL[f.error_class] : "Chưa phân loại", status: f.status, status_label: FEEDBACK_STATUS[f.status]?.label ?? f.status, training_use: f.training_use,
          owner: lite(people, f.owner_member_id), submitted_by: manage ? lite(people, f.submitted_by) : null, created_at: iso(f.created_at), updated_at: iso(f.updated_at), version: f.version,
          can_classify: manage || f.owner_member_id === ctx.member.id,
          sources: (a?.citations ?? []).map((c) => { const ck = checks.get(c.anchor_id); const ok = ck?.ok || ck?.reason === "not_current"; return ok ? { anchor_id: c.anchor_id, code: c.code, version_label: c.version_label, section: c.section, blocked: false, reason_label: ANCHOR_REASON_LABEL[ck!.reason] } : { anchor_id: c.anchor_id, code: null, version_label: null, section: null, blocked: true, reason_label: ANCHOR_REASON_LABEL[ck?.reason ?? "missing"] }; }),
          review_task: task ? { id: task.id, status: task.status, due_at: iso(task.due_at) } : null
        };
      }),
      gaps: gaps.map((g) => ({ id: g.id, code: g.code, title: g.title, question: g.question, detail: g.detail, source_hint: g.source_hint, status: g.status, status_label: GAP_STATUS[g.status]?.label ?? g.status, next_statuses: GAP_NEXT[g.status] ?? [], owner: lite(people, g.owner_member_id), coordinator: lite(people, g.coordinator_member_id), occurrences: g.occurrences, from_answer_id: g.from_answer_id, created_at: iso(g.created_at), updated_at: iso(g.updated_at), version: g.version, can_update: manage || g.owner_member_id === ctx.member.id })),
      unanswered: [...groups.values()].map((g) => ({ ...g, linked_gap: linkedGap(g.sample_answer_id) })),
      review_tasks: visibleTasks.map((t) => ({ id: t.id, kind: t.kind, object_id: t.object_id, title: t.title, assignee: lite(people, t.assignee_member_id), status: t.status, due_at: iso(t.due_at), created_at: iso(t.created_at), mine: t.assignee_member_id === ctx.member.id })),
      labels: { rating: RATING_LABEL, error_class: ERROR_CLASS_LABEL }
    }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  /** Chủ sở hữu phân loại lỗi và cập nhật trạng thái phản hồi. KHÔNG sửa nguồn. */
  app.post("/api/v1/feedback/:id/classify", async (req, reply) =>
    withIdempotency(req, reply, "POST /feedback/:id/classify", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ error_class: z.enum(["source_wrong", "source_missing", "retrieval_wrong", "reasoning_wrong", "ui_misleading"]).nullable(), status: z.enum(["reviewing", "fixed", "rejected"]), note: z.string().trim().max(2000).optional(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const f = (await ctx.q<{ id: string; code: string; status: string; owner_member_id: string | null; version: number; error_class: string | null }>("SELECT id, code, status, owner_member_id, version, error_class FROM feedback WHERE id = $1 OR code = $1", [id]))[0];
      if (!f) throw new DomainError("NOT_FOUND");
      if (!ctx.has("feedback.manage") && f.owner_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ chủ sở hữu hoặc người điều phối tri thức phân loại phản hồi");
      if (f.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Phản hồi đã thay đổi (phiên bản ${f.version})`, { currentVersion: f.version });
      if (["fixed", "rejected"].includes(f.status) && body.status !== f.status) throw new DomainError("CONFLICT", "Phản hồi đã đóng");
      if ((body.status === "fixed") && !body.error_class) throw new DomainError("VALIDATION_FAILED", "Phân loại lỗi trước khi đánh dấu đã sửa ở đúng tầng", { fieldErrors: { error_class: "Bắt buộc" } });
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE feedback SET error_class = $2, status = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $5 RETURNING id", [f.id, body.error_class, body.status, ctx.nowIso(), body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phản hồi đã thay đổi", { currentVersion: f.version + 1 });
        if (body.status !== "reviewing") await q.query("UPDATE review_tasks SET status = 'done', done_at = $2 WHERE dedupe_key = $1 AND status = 'open'", [`feedback:${f.id}`, ctx.nowIso()]);
        await ctx.audit(q, { action: "feedback.classified", object_type: "feedback", object_id: f.id, summary: `${f.code}: ${body.error_class ? ERROR_CLASS_LABEL[body.error_class] : "chưa phân loại"} · ${FEEDBACK_STATUS[body.status]?.label}`, reason: body.note ?? null, before: { status: f.status, error_class: f.error_class }, after: { status: body.status, error_class: body.error_class } });
      });
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { id: f.id, code: f.code, status: body.status, error_class: body.error_class, version: f.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/gaps", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const manage = ctx.has("feedback.manage");
    const rows = await ctx.q<{ id: string; code: string; title: string; status: string; owner_member_id: string | null; occurrences: number }>(`SELECT id, code, title, status, owner_member_id, occurrences FROM knowledge_gaps ${manage ? "" : "WHERE owner_member_id = $1 OR coordinator_member_id = $1 OR created_by = $1"} ORDER BY code`, manage ? [] : [ctx.member.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, status_label: GAP_STATUS[r.status]?.label ?? r.status })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** "Tạo yêu cầu bổ sung": khoảng trống tri thức + việc cho chủ sở hữu. */
  app.post("/api/v1/gaps", async (req, reply) =>
    withIdempotency(req, reply, "POST /gaps", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = z.strictObject({ title: z.string().trim().min(3).max(200), question: z.string().trim().max(1000).optional(), detail: z.string().trim().min(5, "Mô tả cần tối thiểu 5 ký tự").max(2000), source_hint: z.string().trim().max(200).optional(), owner_member_id: z.string().min(1).max(80), from_answer_id: z.string().max(80).optional() }).parse(req.body ?? {});
      if (body.from_answer_id) {
        const a = (await ctx.q<{ member_id: string }>("SELECT member_id FROM answers WHERE id = $1", [body.from_answer_id]))[0];
        if (!a || (a.member_id !== ctx.member.id && !ctx.has("feedback.manage"))) throw new DomainError("NOT_FOUND", "Không có câu trả lời này trong phạm vi của bạn");
      } else if (!ctx.has("feedback.manage")) throw new DomainError("SCOPE_DENIED", "Tạo yêu cầu bổ sung không gắn câu hỏi cần quyền điều phối tri thức");
      const owner = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = $1 AND status = 'active'", [body.owner_member_id]))[0];
      if (!owner) throw new DomainError("VALIDATION_FAILED", "Chủ sở hữu không hợp lệ", { fieldErrors: { owner_member_id: "Chọn thành viên đang hoạt động" } });
      const coord = ctx.has("feedback.manage") ? ctx.member.id : await coordinator(ctx);
      const out = await ctx.tx(async (q) => {
        const id = newId("gap");
        const code = await nextCode(q, ctx.tenant.id, "GAP");
        const at = ctx.nowIso();
        await q.query("INSERT INTO knowledge_gaps (id, tenant_id, code, title, question, detail, source_hint, status, owner_member_id, coordinator_member_id, from_answer_id, occurrences, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'waiting_owner',$8,$9,$10,1,$11,$12,$12,1)", [id, ctx.tenant.id, code, body.title, body.question ?? null, body.detail, body.source_hint ?? null, owner.id, coord, body.from_answer_id ?? null, ctx.member.id, at]);
        await q.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'gap',$3,$4,$5,'open',$6,$7,$8)", [newId("rt"), ctx.tenant.id, id, `${code} · ${body.title}`, owner.id, new Date(ctx.now().getTime() + 5 * 86_400_000).toISOString(), `gap:${id}`, at]);
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner.id], category: "ai", kind: "gap.created", title: `${code}: yêu cầu bổ sung tri thức "${body.title}"`, link: `/feedback?open=${code}`, object_type: "knowledge_gap", object_id: id, actor_member_id: ctx.member.id, at });
        await ctx.audit(q, { action: "gap.created", object_type: "knowledge_gap", object_id: id, summary: `${code} · ${body.title}` });
        await ctx.outbox(q, { aggregate_type: "knowledge_gap", aggregate_id: id, type: "KnowledgeGapCreated", payload: { gap_id: id, owner_member_id: owner.id } });
        return { id, code };
      });
      ctx.emit({ to: [owner.id], type: "badge.changed", data: {} });
      return { status: 201, body: { data: { ...out, status: "waiting_owner", status_label: GAP_STATUS.waiting_owner.label }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/gaps/:id/status", async (req, reply) =>
    withIdempotency(req, reply, "POST /gaps/:id/status", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ status: z.enum(["waiting_owner", "insufficient_source", "in_progress", "resolved", "rejected"]), note: z.string().trim().max(2000).optional(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const g = (await ctx.q<{ id: string; code: string; status: string; owner_member_id: string | null; version: number }>("SELECT id, code, status, owner_member_id, version FROM knowledge_gaps WHERE id = $1 OR code = $1", [id]))[0];
      if (!g) throw new DomainError("NOT_FOUND");
      if (!ctx.has("feedback.manage") && g.owner_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ chủ sở hữu hoặc người điều phối tri thức cập nhật khoảng trống");
      if (g.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Khoảng trống đã thay đổi (phiên bản ${g.version})`, { currentVersion: g.version });
      if (!(GAP_NEXT[g.status] ?? []).includes(body.status)) throw new DomainError("CONFLICT", `Không chuyển được từ "${GAP_STATUS[g.status]?.label}" sang "${GAP_STATUS[body.status]?.label}"`);
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE knowledge_gaps SET status = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING id", [g.id, body.status, ctx.nowIso(), body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Khoảng trống đã thay đổi", { currentVersion: g.version + 1 });
        if (["resolved", "rejected"].includes(body.status)) await q.query("UPDATE review_tasks SET status = 'done', done_at = $2 WHERE dedupe_key = $1 AND status = 'open'", [`gap:${g.id}`, ctx.nowIso()]);
        await ctx.audit(q, { action: "gap.status", object_type: "knowledge_gap", object_id: g.id, summary: `${g.code}: ${GAP_STATUS[g.status]?.label} → ${GAP_STATUS[body.status]?.label}`, reason: body.note ?? null });
      });
      return { status: 200, body: { data: { id: g.id, code: g.code, status: body.status, version: g.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );
}
