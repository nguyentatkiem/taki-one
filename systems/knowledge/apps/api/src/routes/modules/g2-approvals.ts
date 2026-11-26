/**
 * G2 · hàng chờ phê duyệt (M12) và duyệt trên di động (M39).
 * - Chỉ hiện việc có quyền: người gửi, người duyệt, người được uỷ quyền, chủ sở hữu tài liệu, kiểm soát (audit.read), VÀ đọc được tài liệu.
 *   Admin kỹ thuật không tự có quyền duyệt hay xem.
 * - Quyết định đi qua lib/approvals.decideApproval: tách tác giả ở máy chủ (AC14), hash đang xem phải đúng hash của yêu cầu (AC13, AC37).
 *   Không có hàng đợi tự duyệt: mất mạng thì client không gửi; có mạng lại phải tải lại và quyết định mới.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { APPROVAL_STATE, DomainError } from "@taki/contracts";
import { detectPromptInjection, fold } from "@taki/domain";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { canDocument, visibleDocuments, type DocRow } from "../../lib/access";
import { APPROVAL_COLUMNS, approvalHandler, canSeeApproval, decideApproval, loadApproval, policyFor, type ApprovalRow } from "../../lib/approvals";
import { lite, type MemberLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { asQ, diffSections, peopleFor, pointerOf, requireVersion, revokedVersionIds, withheldReason } from "../../lib/g2-docs";
import type { Ctx } from "../../context";

type ListRow = ApprovalRow & { document_id: string | null; version_label: string | null; current_hash: string | null; version_state: string | null };

async function delegators(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.q<{ from_member_id: string }>("SELECT from_member_id FROM delegations WHERE to_member_id = $1 AND status = 'active' AND 'review' = ANY(actions) AND starts_at <= $2 AND ends_at > $2", [ctx.member.id, ctx.nowIso()]);
  return rows.map((r) => r.from_member_id);
}

/** Có được quyết định không + lý do khoá nút (máy chủ vẫn kiểm lại khi gọi decide). */
async function decideState(ctx: Ctx, a: ListRow, doc: DocRow | null, delegatedFrom: string[]): Promise<{ can: boolean; reason: string | null }> {
  if (!ctx.has("approval.decide")) return { can: false, reason: "Vai trò của bạn không có quyền duyệt" };
  if (a.state !== "pending") return { can: false, reason: `Lượt duyệt ở trạng thái: ${APPROVAL_STATE[a.state]?.label ?? a.state}` };
  if (a.version_id && a.current_hash && a.current_hash !== a.content_hash) return { can: false, reason: "Nội dung đã đổi sau khi gửi duyệt; mở bản mới để xem lại" };
  if (a.version_id && a.version_state && a.version_state !== "in_review") return { can: false, reason: "Phiên bản không còn ở trạng thái chờ duyệt" };
  if (a.require_separate_author && a.author_member_id === ctx.member.id) return { can: false, reason: "Tác giả không tự duyệt theo chính sách" };
  const delegated = !a.reviewers.includes(ctx.member.id) && a.reviewers.some((r) => delegatedFrom.includes(r));
  if (!a.reviewers.includes(ctx.member.id) && !delegated) return { can: false, reason: "Bạn không nằm trong danh sách người duyệt" };
  if (doc && !delegated && !(await canDocument(ctx, doc, "review"))) return { can: false, reason: "Bạn không có grant duyệt trên tài liệu này" };
  return { can: true, reason: null };
}

function rowOut(a: ListRow, doc: DocRow | null, people: Map<string, MemberLite>, st: { can: boolean; reason: string | null }) {
  const h = approvalHandler(a.object_type);
  return {
    id: a.id,
    code: a.code,
    title: a.title,
    summary: a.summary,
    object_type: a.object_type,
    object_label: h?.label ?? a.object_type,
    link: a.object_type === "document_version" ? `/approvals?open=${a.id}` : h?.link(a) ?? null,
    document: doc ? { id: doc.id, code: doc.code, title: doc.title, type: doc.type, owner: lite(people, doc.owner_member_id) } : null,
    version: a.version_id ? { id: a.version_id, label: a.version_label, content_state: a.version_state, current_hash: a.current_hash } : null,
    content_hash: a.content_hash,
    revision: a.revision,
    requested_by: lite(people, a.requested_by),
    author: lite(people, a.author_member_id),
    reviewers: a.reviewers.map((r) => lite(people, r)).filter(Boolean),
    state: a.state,
    require_separate_author: a.require_separate_author,
    due_at: iso(a.due_at),
    created_at: iso(a.created_at),
    decided_at: iso(a.decided_at),
    decided_by: lite(people, a.decided_by),
    decision_reason: a.decision_reason,
    stale: a.state === "stale" || Boolean(a.version_id && a.current_hash && a.current_hash !== a.content_hash),
    can_decide: st.can,
    decide_blocked_reason: st.reason
  };
}

/** Lượt duyệt người xem được thấy (trong quyền đọc tài liệu). */
export async function visibleApprovals(ctx: Ctx): Promise<{ rows: ListRow[]; docs: Map<string, DocRow> }> {
  const all = await ctx.q<ListRow>(`SELECT ${APPROVAL_COLUMNS}, v.document_id, v.label AS version_label, v.content_hash AS current_hash, v.content_state AS version_state FROM approvals a LEFT JOIN document_versions v ON v.id = a.version_id ORDER BY a.created_at DESC`);
  const docs = new Map((await visibleDocuments(ctx)).map((d) => [d.id, d]));
  const out: ListRow[] = [];
  for (const a of all) {
    const doc = a.document_id ? docs.get(a.document_id) ?? null : null;
    if (a.version_id && !doc) continue;
    const mine = a.requested_by === ctx.member.id || a.reviewers.includes(ctx.member.id) || a.author_member_id === ctx.member.id;
    const owner = Boolean(doc && (doc.owner_member_id === ctx.member.id || doc.deputy_member_id === ctx.member.id));
    if (!doc && !mine) continue;
    if (mine || owner || (await canSeeApproval(ctx, a))) out.push(a);
  }
  return { rows: out, docs };
}

export async function register(app: FastifyInstance) {
  /** M12: hàng chờ phê duyệt trong quyền. view: todo (cần tôi duyệt) | mine (tôi gửi/soạn) | all. */
  app.get("/api/v1/approvals", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ view: z.enum(["todo", "mine", "all"]).optional(), state: z.enum(["pending", "decided", "stale", "all"]).optional(), q: z.string().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), sort: z.string().max(40).optional() }).parse(req.query ?? {});
    const { rows, docs } = await visibleApprovals(ctx);
    const deleg = await delegators(ctx);
    const people = await peopleFor(ctx, [...rows.flatMap((a) => [a.requested_by, a.author_member_id, a.decided_by, ...a.reviewers]), ...[...docs.values()].map((d) => d.owner_member_id)]);
    const items = [];
    for (const a of rows) {
      const doc = a.document_id ? docs.get(a.document_id) ?? null : null;
      items.push(rowOut(a, doc, people, await decideState(ctx, a, doc, deleg)));
    }
    const counts = {
      todo: items.filter((i) => i.can_decide).length,
      mine: items.filter((i) => i.requested_by?.id === ctx.member.id || i.author?.id === ctx.member.id).length,
      all: items.length,
      pending: items.filter((i) => i.state === "pending").length
    };
    const view = qy.view ?? (ctx.has("approval.decide") ? "todo" : "mine");
    let list = items.filter((i) => (view === "todo" ? i.can_decide || (i.state === "pending" && i.reviewers.some((r) => r?.id === ctx.member.id)) : view === "mine" ? i.requested_by?.id === ctx.member.id || i.author?.id === ctx.member.id : true));
    const st = qy.state ?? (view === "todo" ? "pending" : "all");
    if (st === "pending") list = list.filter((i) => i.state === "pending");
    else if (st === "stale") list = list.filter((i) => i.stale);
    else if (st === "decided") list = list.filter((i) => ["approved", "rejected", "changes_requested", "withdrawn"].includes(i.state));
    if (qy.q?.trim()) {
      const f = fold(qy.q);
      list = list.filter((i) => fold(`${i.code} ${i.title} ${i.document?.code ?? ""} ${i.document?.title ?? ""}`).includes(f));
    }
    const sort = pickSort(qy.sort, ["created_at", "due_at", "code"] as const, "created_at", "desc");
    const p = pageOf(sortRows(list, sort.key, sort.dir), qy.cursor, qy.limit, `approvals:${view}:${st}:${qy.q ?? ""}:${sort.key}:${sort.dir}`);
    return sendOk(reply, { items: p.items, counts, view, state: st }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page: p.page });
  });

  /** Chi tiết lượt duyệt: nội dung ĐÚNG hash được gửi (ảnh chụp bất biến), so với bản hiện hành, lịch sử quyết định, lượt mới hơn (nếu có). */
  app.get("/api/v1/approvals/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const a0 = await loadApproval(ctx, id);
    let doc: DocRow | null = null;
    let current: { content_hash: string; content_state: string; revision: number; label: string; id: string } | null = null;
    let content: string | null = null;
    let source: "snapshot" | "version" | null = null;
    let diff: ReturnType<typeof diffSections> | null = null;
    let base: { id: string; label: string; content_hash: string } | null = null;
    const warnings: string[] = [];
    if (a0.version_id) {
      const r = await requireVersion(ctx, a0.version_id, "read");
      doc = r.doc;
      current = { id: r.v.id, label: r.v.label, content_hash: r.v.content_hash, content_state: r.v.content_state, revision: r.v.revision };
      const owner = doc.owner_member_id === ctx.member.id || doc.deputy_member_id === ctx.member.id;
      if (!owner && !(await canSeeApproval(ctx, a0))) throw new DomainError("NOT_FOUND");
      const snap = (await ctx.q<{ content: string }>("SELECT content FROM version_snapshots WHERE version_id = $1 AND content_hash = $2", [a0.version_id, a0.content_hash]))[0];
      if (snap) {
        content = snap.content;
        source = "snapshot";
      } else if (r.v.content_hash === a0.content_hash) {
        content = r.v.content;
        source = "version";
      } else warnings.push("Không còn ảnh chụp nội dung đúng hash của yêu cầu này");
      const ptr = await pointerOf(ctx, doc.id);
      if (ptr?.version_id && ptr.version_id !== a0.version_id && content !== null) {
        const b = (await ctx.q<{ id: string; label: string; content: string; content_hash: string; content_state: string }>("SELECT id, label, content, content_hash, content_state FROM document_versions WHERE id = $1", [ptr.version_id]))[0];
        const revoked = await revokedVersionIds(ctx, doc.id);
        if (b && !withheldReason(doc, b, revoked)) {
          base = { id: b.id, label: b.label, content_hash: b.content_hash };
          diff = diffSections(b.content, content);
        }
      }
      if (content && detectPromptInjection(content).length) warnings.push("Nội dung có câu giống lệnh cho máy; chỉ hiển thị dạng văn bản, không thực thi");
    } else if (!(a0.requested_by === ctx.member.id || a0.reviewers.includes(ctx.member.id) || (await canSeeApproval(ctx, a0)))) {
      throw new DomainError("NOT_FOUND");
    }
    const a: ListRow = { ...a0, document_id: doc?.id ?? null, version_label: current?.label ?? null, current_hash: current?.content_hash ?? null, version_state: current?.content_state ?? null };
    const decisions = await ctx.q<{ id: string; decision: string; reason: string | null; decided_by: string; on_behalf_of: string | null; version_hash: string; outcome: string; created_at: Date }>("SELECT id, decision, reason, decided_by, on_behalf_of, version_hash, outcome, created_at FROM approval_decisions WHERE approval_id = $1 ORDER BY created_at", [a0.id]);
    const newer = (await ctx.q<{ id: string; code: string; state: string; content_hash: string }>("SELECT id, code, state, content_hash FROM approvals WHERE object_type = $1 AND object_id = $2 AND created_at > $3 AND id <> $4 ORDER BY created_at DESC LIMIT 1", [a0.object_type, a0.object_id, a0.created_at, a0.id]))[0] ?? null;
    const people = await peopleFor(ctx, [a0.requested_by, a0.author_member_id, a0.decided_by, ...a0.reviewers, ...decisions.flatMap((d) => [d.decided_by, d.on_behalf_of]), doc?.owner_member_id]);
    const st = await decideState(ctx, a, doc, await delegators(ctx));
    const policy = doc ? await policyFor(asQ(ctx), doc.type) : null;
    if (a.state === "stale" || (current && current.content_hash !== a.content_hash)) warnings.push(newer ? `Đã có yêu cầu duyệt mới hơn (${newer.code}); xem lại bản mới trước khi quyết định` : "Nội dung đã đổi sau khi gửi duyệt; lượt duyệt này hết hiệu lực");
    return sendOk(
      reply,
      {
        approval: rowOut(a, doc, people, st),
        content,
        content_source: source,
        base,
        diff,
        current,
        newer,
        decisions: decisions.map((d) => ({ id: d.id, decision: d.decision, reason: d.reason, decided_by: lite(people, d.decided_by), on_behalf_of: lite(people, d.on_behalf_of), version_hash: d.version_hash, outcome: d.outcome, created_at: iso(d.created_at) })),
        policy: policy ? { require_separate_author: policy.require_separate_author, require_step_up: policy.require_step_up, reviewer_roles: policy.reviewer_roles } : null
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", warnings })
    );
  });

  /** Quyết định duyệt: gửi kèm version_hash ĐANG XEM. Sai hash/bản đã đổi → 409 APPROVAL_STALE; tác giả tự duyệt → 403 (AC13, AC14, AC37). */
  app.post("/api/v1/approvals/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/decide", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approve", "reject", "request_changes"]), version_hash: z.string().min(1).max(100), reason: z.string().trim().min(2, "Ghi lý do quyết định").max(2000) }).parse(req.body ?? {});
      const r = await decideApproval(ctx, id, body);
      const a = r.approval;
      await ctx.tx((q) => notify(q, { tenant_id: ctx.tenant.id, member_ids: [...new Set([a.requested_by, a.author_member_id].filter(Boolean) as string[])], category: "approval", kind: `approval.${r.state}`, title: `${a.code} · ${APPROVAL_STATE[r.state]?.label ?? r.state}: ${a.title}`, link: `/approvals?open=${a.id}`, object_type: "approval", object_id: a.id, actor_member_id: ctx.member.id, at: ctx.nowIso(), dedupe_key: `approval.decided:${a.id}` }));
      ctx.emit({ to: [a.requested_by], type: "badge.changed", data: {} });
      if (a.object_type === "document_version") ctx.emit({ to: [...new Set([a.requested_by, ...a.reviewers])], type: "version.updated", data: { id: a.object_id } });
      return { status: 200, body: { data: { approval_id: a.id, code: a.code, state: r.state, decided_at: a.decided_at, content_hash: a.content_hash }, meta: ctx.meta() } };
    }, { required: true })
  );
}
