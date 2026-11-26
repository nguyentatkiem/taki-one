/**
 * Trung tâm phê duyệt (đặc tả mục 8, 18; M28; AC12): hồ sơ có phiên bản, tệp, lịch sử và quyết định.
 * - Chỉ quyết định hợp lệ đầu tiên được ghi nhận: UPDATE ... WHERE state = 'pending' AND version = $ + UNIQUE(request_id, version_no)
 *   ở approval_decisions. Người đến sau nhận ALREADY_DECIDED (đã có quyết định) hoặc APPROVAL_STALE (phiên bản đổi) kèm trạng thái mới.
 * - Người gửi không tự duyệt hồ sơ của mình (SEGREGATION_VIOLATION). Yêu cầu sửa/Từ chối bắt buộc lý do theo cấu hình.
 * - Người gửi nộp phiên bản mới khi bị yêu cầu sửa; bản cũ giữ trong lịch sử, thẻ cũ không duyệt được bản đã bị thay thế.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { fold, newId, plainText, searchText } from "@taki/domain";
import { sha256, stableStringify } from "@taki/domain/hash";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { fileReadable, groupCan, requireConversationPost } from "../../lib/access";
import { emitCardUpdated, postCard } from "../../lib/messages";
import { notify } from "../../lib/notify";
import { registerCardResolver, type CardAction, type CardView } from "../../lib/cards";
import { fileView } from "../files";
import type { ServerDeps } from "../../server";
import { APPROVAL_KIND_LABELS, APPROVAL_STATE_TONE, approvalStateLabel, assertActiveMembers, fmtLocal } from "./g3-shared";

interface ApprovalRow {
  id: string; code: string; kind: string; title: string; description: string | null; requester_member_id: string; department_id: string | null; department_name: string | null;
  current_version_no: number; approver_member_ids: string[]; state: string; reason_required_for: string[]; decided_by: string | null; decided_at: Date | null; decision_reason: string | null;
  due_at: Date | null; source_conversation_id: string | null; created_at: Date; updated_at: Date; version: number;
}

const APPROVAL_SELECT = "SELECT r.*, d.name AS department_name FROM approval_requests r LEFT JOIN departments d ON d.id = r.department_id";

function readable(ctx: Ctx, r: Pick<ApprovalRow, "requester_member_id" | "approver_member_ids" | "decided_by">): boolean {
  const me = ctx.member.id;
  return r.requester_member_id === me || (r.approver_member_ids ?? []).includes(me) || r.decided_by === me;
}

async function loadApproval(ctx: Ctx, id: string): Promise<ApprovalRow> {
  const r = (await ctx.q<ApprovalRow>(`${APPROVAL_SELECT} WHERE r.id = $1`, [id]))[0];
  if (!r || !readable(ctx, r)) throw new DomainError("NOT_FOUND");
  return r;
}

function needsMyAction(ctx: Ctx, r: ApprovalRow): boolean {
  return r.state === "pending" && (r.approver_member_ids ?? []).includes(ctx.member.id) && r.requester_member_id !== ctx.member.id;
}

function decideDisabledReason(ctx: Ctx, r: ApprovalRow): string | null {
  if (r.requester_member_id === ctx.member.id) return "Người gửi không tự duyệt hồ sơ của mình";
  if (!(r.approver_member_ids ?? []).includes(ctx.member.id)) return "Bạn không phải người duyệt hồ sơ này";
  if (!ctx.has("approval.decide")) return "Vai trò của bạn không có quyền phê duyệt";
  if (r.state !== "pending") return `Hồ sơ đã ${approvalStateLabel(r.state).toLowerCase()}`;
  return null;
}

function summary(ctx: Ctx, r: ApprovalRow, people: Map<string, any>) {
  return {
    id: r.id,
    code: r.code,
    kind: r.kind,
    kind_label: APPROVAL_KIND_LABELS[r.kind] ?? r.kind,
    title: r.title,
    excerpt: plainText(r.description, 160),
    requester: lite(people, r.requester_member_id),
    department: r.department_id ? { id: r.department_id, name: r.department_name } : null,
    approvers: (r.approver_member_ids ?? []).map((id) => lite(people, id)).filter(Boolean),
    state: r.state,
    state_label: approvalStateLabel(r.state),
    state_tone: APPROVAL_STATE_TONE[r.state] ?? "neutral",
    current_version_no: Number(r.current_version_no),
    current_version_label: `v${r.current_version_no}.0`,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    due_at: iso(r.due_at),
    decided_by: lite(people, r.decided_by),
    decided_at: iso(r.decided_at),
    decision_reason: r.decision_reason,
    my_role: r.requester_member_id === ctx.member.id ? "requester" : "approver",
    needs_my_action: needsMyAction(ctx, r),
    version: Number(r.version)
  };
}

/** Người duyệt phải còn hoạt động và có quyền phê duyệt theo vai trò. */
async function assertApprovers(ctx: Ctx, ids: string[]) {
  await assertActiveMembers(ctx, ids, "approver_member_ids");
  const rows = await ctx.q<{ member_id: string; roles: string[] }>("SELECT member_id, roles FROM memberships WHERE member_id = ANY($1) AND status = 'active'", [ids]);
  for (const id of ids) {
    const roles = rows.find((r) => r.member_id === id)?.roles ?? [];
    if (!permissionsForRoles(roles).has("approval.decide")) throw new DomainError("VALIDATION_FAILED", "Người được chọn chưa có quyền phê duyệt", { fieldErrors: { approver_member_ids: "Chọn người có quyền phê duyệt" }, context: { member_id: id } });
  }
}

async function assertFiles(ctx: Ctx, ids: string[]): Promise<any[]> {
  if (!ids.length) return [];
  const rows = await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [ids]);
  for (const id of ids) {
    const f = rows.find((r) => r.id === id);
    if (!f || !(await fileReadable(ctx, f)) || ["blocked", "revoked", "failed"].includes(f.status)) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp đính kèm", { fieldErrors: { file_ids: "Tệp không hợp lệ" } });
  }
  return rows;
}

function stateError(r: { state: string; version: number; decided_by: string | null; decided_at: Date | string | null }, people: Map<string, any> | null, stale: boolean): DomainError {
  const context = { state: r.state, state_label: approvalStateLabel(r.state), decided_by: r.decided_by ? people?.get(r.decided_by)?.display_name ?? r.decided_by : null, decided_at: iso(r.decided_at), current_version: Number(r.version) };
  if (r.state !== "pending" && !stale) return new DomainError("ALREADY_DECIDED", `Hồ sơ đã ${approvalStateLabel(r.state).toLowerCase()}${context.decided_by ? ` bởi ${context.decided_by}` : ""}. Tải lại để xem trạng thái mới.`, { context, currentVersion: Number(r.version) });
  return new DomainError("APPROVAL_STALE", "Hồ sơ đã có phiên bản mới hoặc đã được xử lý. Tải lại trước khi quyết định.", { context, currentVersion: Number(r.version) });
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/approvals", async (req, reply) => {
    const ctx = req.ctx;
    const qp = z.object({ box: z.enum(["mine", "to_me", "history"]).optional(), q: z.string().max(120).optional(), state: z.string().max(30).optional(), kind: z.string().max(20).optional() }).parse(req.query ?? {});
    const box = qp.box ?? (ctx.has("approval.decide") ? "to_me" : "mine");
    const me = ctx.member.id;
    const rows = await ctx.q<ApprovalRow & { requester_search: string }>(`${APPROVAL_SELECT.replace("SELECT r.*,", "SELECT r.*, m.search_text AS requester_search,")} LEFT JOIN members m ON m.id = r.requester_member_id WHERE r.requester_member_id = $1 OR $1 = ANY(r.approver_member_ids) OR r.decided_by = $1 ORDER BY r.updated_at DESC`, [me]);
    const inBox = (r: ApprovalRow, b: string) => {
      if (b === "mine") return r.requester_member_id === me;
      if (b === "to_me") return needsMyAction(ctx, r);
      return r.requester_member_id !== me && r.state !== "pending";
    };
    const counts = { mine: rows.filter((r) => inBox(r, "mine")).length, to_me: rows.filter((r) => inBox(r, "to_me")).length, history: rows.filter((r) => inBox(r, "history")).length };
    let list = rows.filter((r) => inBox(r, box));
    if (qp.state) list = list.filter((r) => r.state === qp.state);
    if (qp.kind) list = list.filter((r) => r.kind === qp.kind);
    if (qp.q?.trim()) {
      const f = fold(qp.q);
      list = list.filter((r) => fold(`${r.code} ${r.title} ${r.description ?? ""}`).includes(f) || (r.requester_search ?? "").includes(f));
    }
    const people = await membersLite(ctx, list.flatMap((r) => [r.requester_member_id, r.decided_by, ...(r.approver_member_ids ?? [])]));
    return sendOk(reply, { box, counts, items: list.map((r) => summary(ctx, r, people)), can_request: ctx.has("approval.request"), can_decide: ctx.has("approval.decide") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/approvals/:id", async (req, reply) => {
    const ctx = req.ctx;
    const r = await loadApproval(ctx, (req.params as { id: string }).id);
    const versions = await ctx.q<{ id: string; version_no: number; label: string; description: string | null; file_ids: string[]; change_note: string | null; content_hash: string; created_by: string; created_at: Date }>("SELECT * FROM approval_versions WHERE request_id = $1 ORDER BY version_no DESC", [r.id]);
    const decisions = await ctx.q<{ id: string; version_no: number; decision: string; reason: string | null; decided_by: string; decided_at: Date }>("SELECT * FROM approval_decisions WHERE request_id = $1 ORDER BY decided_at DESC", [r.id]);
    const people = await membersLite(ctx, [r.requester_member_id, r.decided_by, ...(r.approver_member_ids ?? []), ...versions.map((v) => v.created_by), ...decisions.map((d) => d.decided_by)]);
    const fileIds = [...new Set(versions.flatMap((v) => v.file_ids ?? []))];
    const fileRows = fileIds.length ? await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [fileIds]) : [];
    const files = new Map<string, any>();
    for (const f of fileRows) if (await fileReadable(ctx, f)) files.set(f.id, await fileView(ctx, f));
    const tz = ctx.member.timezone || ctx.tenant.timezone;
    const timeline = [
      ...versions.map((v) => ({ at: iso(v.created_at), kind: "version", version_label: v.label, actor: lite(people, v.created_by), text: v.version_no === 1 ? `${people.get(v.created_by)?.display_name ?? "Người gửi"} tạo yêu cầu` : `${people.get(v.created_by)?.display_name ?? "Người gửi"} nộp ${v.label}${v.change_note ? `: ${v.change_note}` : ""}`, reason: null as string | null })),
      ...decisions.map((d) => ({ at: iso(d.decided_at), kind: "decision", version_label: `v${d.version_no}.0`, actor: lite(people, d.decided_by), text: `${people.get(d.decided_by)?.display_name ?? "Người duyệt"} ${d.decision === "approved" ? "đã duyệt" : d.decision === "rejected" ? "từ chối" : "yêu cầu sửa"} v${d.version_no}.0`, reason: d.reason })),
      ...(r.state === "withdrawn" ? [{ at: iso(r.updated_at), kind: "withdrawn", version_label: `v${r.current_version_no}.0`, actor: lite(people, r.requester_member_id), text: `${people.get(r.requester_member_id)?.display_name ?? "Người gửi"} đã rút yêu cầu`, reason: r.decision_reason }] : [])
    ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const current = versions.find((v) => v.version_no === Number(r.current_version_no));
    const isRequester = r.requester_member_id === ctx.member.id;
    return sendOk(reply, {
      ...summary(ctx, r, people),
      description: current?.description ?? r.description,
      reason_required_for: r.reason_required_for ?? ["changes_requested", "rejected"],
      source_conversation_id: r.source_conversation_id,
      versions: versions.map((v) => ({
        id: v.id, version_no: v.version_no, label: v.label, description: v.description, change_note: v.change_note, created_at: iso(v.created_at), created_by: lite(people, v.created_by), created_label: fmtLocal(v.created_at, tz),
        is_current: v.version_no === Number(r.current_version_no), files: (v.file_ids ?? []).map((id) => files.get(id)).filter(Boolean), hidden_files: (v.file_ids ?? []).filter((id) => !files.has(id)).length,
        decision: (() => { const d = decisions.find((x) => x.version_no === v.version_no); return d ? { decision: d.decision, reason: d.reason, decided_by: lite(people, d.decided_by), decided_at: iso(d.decided_at) } : null; })()
      })),
      timeline,
      permissions: {
        can_decide: decideDisabledReason(ctx, r) === null,
        decide_disabled_reason: decideDisabledReason(ctx, r),
        can_resubmit: isRequester && ["changes_requested", "pending"].includes(r.state),
        can_withdraw: isRequester && ["pending", "changes_requested"].includes(r.state)
      }
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/approvals/:id/card", async (req, reply) => {
    const ctx = req.ctx;
    const id = (req.params as { id: string }).id;
    const card = (await resolveApprovalCards(ctx, [id])).get(id);
    if (!card) throw new DomainError("NOT_FOUND");
    return sendOk(reply, card, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ Tạo yêu cầu
  app.post("/api/v1/approvals", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals", async () => {
      const ctx = req.ctx;
      ctx.require("approval.request");
      const body = z.strictObject({
        kind: z.enum(["plan", "purchase", "event", "training", "budget", "content", "leave", "other"]),
        title: z.string().trim().min(5, "Tiêu đề tối thiểu 5 ký tự").max(200),
        description: z.string().trim().min(10, "Mô tả tối thiểu 10 ký tự").max(8000),
        approver_member_ids: z.array(z.string().max(80)).min(1, "Chọn ít nhất một người duyệt").max(5),
        file_ids: z.array(z.string().max(80)).max(20).optional(),
        due_at: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "Ngày giờ không hợp lệ").nullable().optional(),
        source_conversation_id: z.string().max(80).nullable().optional()
      }).parse(req.body ?? {});
      const approvers = [...new Set(body.approver_member_ids)];
      if (approvers.includes(ctx.member.id)) throw new DomainError("SEGREGATION_VIOLATION", "Người gửi không tự duyệt hồ sơ của mình", { fieldErrors: { approver_member_ids: "Bỏ chính bạn khỏi danh sách người duyệt" } });
      await assertApprovers(ctx, approvers);
      const files = await assertFiles(ctx, body.file_ids ?? []);
      if (body.due_at && Date.parse(body.due_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn duyệt phải ở tương lai", { fieldErrors: { due_at: "Phải ở tương lai" } });
      if (body.source_conversation_id) {
        const a = await requireConversationPost(ctx, body.source_conversation_id);
        if (!groupCan(a, "create_card")) throw new DomainError("SCOPE_DENIED", "Bạn không được phát thẻ trong hội thoại này");
      }
      const id = newId("apr");
      const now = ctx.nowIso();
      const created = await ctx.tx(async (q) => {
        const n = (await q.query<{ n: number }>("SELECT COALESCE(max(substring(code from '^PD-([0-9]+)$')::int), 0) + 1 AS n FROM approval_requests")).rows[0].n;
        const code = `PD-${String(n).padStart(4, "0")}`;
        await q.query(
          `INSERT INTO approval_requests (id, tenant_id, code, kind, title, description, requester_member_id, department_id, current_version_no, approver_member_ids, state, due_at, source_conversation_id, created_at, updated_at, version, search_text)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,'pending',$10,$11,$12,$12,1,$13)`,
          [id, ctx.tenant.id, code, body.kind, body.title, body.description, ctx.member.id, ctx.member.department_id, approvers, body.due_at ? new Date(body.due_at).toISOString() : null, body.source_conversation_id ?? null, now, searchText(code, body.title, body.description)]
        );
        await q.query("INSERT INTO approval_versions (id, tenant_id, request_id, version_no, label, description, file_ids, change_note, content_hash, created_by, created_at) VALUES ($1,$2,$3,1,'v1.0',$4,$5,'Tạo yêu cầu',$6,$7,$8)", [newId("apv"), ctx.tenant.id, id, body.description, body.file_ids ?? [], `sha256:${sha256(stableStringify({ title: body.title, description: body.description, files: body.file_ids ?? [] }))}`, ctx.member.id, now]);
        for (const f of files) if (!(f.context_type === "approval" && f.context_id === id)) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'approval',$4,$5,'reference',$6)", [newId("fref"), ctx.tenant.id, f.id, id, ctx.member.id, now]);
        await ctx.audit(q, { action: "approval.request", object_type: "approval", object_id: id, summary: `Gửi yêu cầu phê duyệt ${code}: ${body.title}` });
        await ctx.outbox(q, { aggregate_type: "approval", aggregate_id: id, aggregate_version: 1, type: "approval.requested", payload: { request_id: id, approver_member_ids: approvers } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: approvers, category: "approval", kind: "approval.requested", title: `${ctx.member.display_name} gửi yêu cầu phê duyệt: ${body.title}`, body: plainText(body.description, 200), link: `/approvals?id=${id}`, object_type: "approval", object_id: id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `approval.requested:${id}:v1`, at: now });
        let messageId: string | null = null;
        if (body.source_conversation_id) messageId = (await postCard(ctx, q, body.source_conversation_id, { type: "approval", object_id: id, version: 1, body: body.title })).id;
        return { code, messageId };
      });
      ctx.emit({ to: [ctx.member.id, ...approvers], type: "approval.updated", data: { id, version: 1 } });
      const r = await loadApproval(ctx, id);
      const people = await membersLite(ctx, [r.requester_member_id, ...approvers]);
      return { status: 201, body: { data: { ...summary(ctx, r, people), card_message_id: created.messageId }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Nộp phiên bản mới
  app.post("/api/v1/approvals/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/versions", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        description: z.string().trim().min(10).max(8000).optional(),
        file_ids: z.array(z.string().max(80)).max(20).optional(),
        change_note: z.string().trim().min(5, "Ghi chú thay đổi tối thiểu 5 ký tự").max(1000),
        expected_version: z.number().int()
      }).parse(req.body ?? {});
      const r = await loadApproval(ctx, (req.params as { id: string }).id);
      if (r.requester_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người gửi được nộp phiên bản mới");
      if (!["changes_requested", "pending"].includes(r.state)) throw new DomainError("CONFLICT", `Hồ sơ đã ${approvalStateLabel(r.state).toLowerCase()}, không nộp bản mới được`);
      if (Number(r.version) !== Number(body.expected_version)) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa thay đổi. Tải lại trước khi nộp bản mới.", { currentVersion: Number(r.version) });
      const prev = (await ctx.q<{ file_ids: string[]; description: string | null }>("SELECT file_ids, description FROM approval_versions WHERE request_id = $1 AND version_no = $2", [r.id, r.current_version_no]))[0];
      const fileIds = body.file_ids ?? prev?.file_ids ?? [];
      const files = await assertFiles(ctx, fileIds);
      const description = body.description ?? prev?.description ?? r.description ?? "";
      const no = Number(r.current_version_no) + 1;
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE approval_requests SET current_version_no = $3, state = 'pending', description = $4, decided_by = NULL, decided_at = NULL, decision_reason = NULL, version = version + 1, updated_at = $5, search_text = $6 WHERE id = $1 AND version = $2 AND state IN ('pending','changes_requested') RETURNING version", [r.id, r.version, no, description, now, searchText(r.code, r.title, description)]);
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa thay đổi. Tải lại trước khi nộp bản mới.");
        await q.query("INSERT INTO approval_versions (id, tenant_id, request_id, version_no, label, description, file_ids, change_note, content_hash, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("apv"), ctx.tenant.id, r.id, no, `v${no}.0`, description, fileIds, body.change_note, `sha256:${sha256(stableStringify({ title: r.title, description, files: fileIds }))}`, ctx.member.id, now]);
        for (const f of files) if (!(f.context_type === "approval" && f.context_id === r.id)) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'approval',$4,$5,'reference',$6)", [newId("fref"), ctx.tenant.id, f.id, r.id, ctx.member.id, now]);
        await ctx.audit(q, { action: "approval.new_version", object_type: "approval", object_id: r.id, summary: `Nộp v${no}.0 cho ${r.code}`, reason: body.change_note });
        await ctx.outbox(q, { aggregate_type: "approval", aggregate_id: r.id, aggregate_version: Number(u.rows[0].version), type: "approval.version_submitted", payload: { request_id: r.id, version_no: no } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: r.approver_member_ids, category: "approval", kind: "approval.version_submitted", title: `${ctx.member.display_name} nộp phiên bản v${no}.0: ${r.title}`, body: body.change_note, link: `/approvals?id=${r.id}`, object_type: "approval", object_id: r.id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `approval.version:${r.id}:v${no}`, at: now });
        return Number(u.rows[0].version);
      });
      ctx.emit({ to: [r.requester_member_id, ...r.approver_member_ids], type: "approval.updated", data: { id: r.id, version } });
      await emitCardUpdated(ctx, "approval", r.id, version);
      const fresh = await loadApproval(ctx, r.id);
      return { status: 200, body: { data: summary(ctx, fresh, await membersLite(ctx, [fresh.requester_member_id, ...fresh.approver_member_ids])), meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Quyết định (AC12)
  app.post("/api/v1/approvals/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/decide", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ decision: z.enum(["approved", "changes_requested", "rejected"]), reason: z.string().trim().max(2000).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const r = await loadApproval(ctx, (req.params as { id: string }).id);
      if (r.requester_member_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người gửi không tự duyệt hồ sơ của mình");
      if (!(r.approver_member_ids ?? []).includes(ctx.member.id)) throw new DomainError("SCOPE_DENIED", "Bạn không phải người duyệt hồ sơ này");
      ctx.require("approval.decide");
      const people = await membersLite(ctx, [r.requester_member_id, r.decided_by]);
      if (r.state !== "pending") throw stateError(r, people, false);
      if (Number(r.version) !== Number(body.expected_version)) throw stateError(r, people, true);
      const reason = body.reason?.trim() || null;
      if ((r.reason_required_for ?? ["changes_requested", "rejected"]).includes(body.decision) && (!reason || reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Cần ghi lý do (tối thiểu 5 ký tự)", { fieldErrors: { reason: "Bắt buộc" } });
      const now = ctx.nowIso();
      const versionNo = Number(r.current_version_no);
      const label = body.decision === "approved" ? "đã duyệt" : body.decision === "rejected" ? "từ chối" : "yêu cầu sửa";
      const result = await ctx.tx(async (q) => {
        // Chỉ quyết định hợp lệ đầu tiên: điều kiện trạng thái + phiên bản trong cùng câu UPDATE
        const u = await q.query<{ version: number }>("UPDATE approval_requests SET state = $3, decided_by = $4, decided_at = $5, decision_reason = $6, version = version + 1, updated_at = $5 WHERE id = $1 AND state = 'pending' AND version = $2 RETURNING version", [r.id, body.expected_version, body.decision, ctx.member.id, now, reason]);
        if (!u.rows[0]) {
          const cur = (await q.query<{ state: string; version: number; decided_by: string | null; decided_at: Date | null }>("SELECT state, version, decided_by, decided_at FROM approval_requests WHERE id = $1", [r.id])).rows[0];
          const who = cur?.decided_by ? (await q.query<{ display_name: string }>("SELECT display_name FROM members WHERE id = $1", [cur.decided_by])).rows[0]?.display_name : null;
          throw stateError(cur, who && cur.decided_by ? new Map([[cur.decided_by, { display_name: who }]]) : null, cur.state === "pending");
        }
        const ins = await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, version_no, decision, reason, decided_by, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (request_id, version_no) DO NOTHING RETURNING id", [newId("apd"), ctx.tenant.id, r.id, versionNo, body.decision, reason, ctx.member.id, now]);
        if (!ins.rows[0]) throw new DomainError("ALREADY_DECIDED", "Phiên bản này đã có quyết định hợp lệ trước đó");
        const v = Number(u.rows[0].version);
        await ctx.audit(q, { action: `approval.${body.decision}`, object_type: "approval", object_id: r.id, summary: `${ctx.member.display_name} ${label} ${r.code} v${versionNo}.0`, reason, before: { state: "pending", version: r.version }, after: { state: body.decision, version: v } });
        await ctx.outbox(q, { aggregate_type: "approval", aggregate_id: r.id, aggregate_version: v, type: "approval.decided", payload: { request_id: r.id, decision: body.decision, version_no: versionNo } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.requester_member_id, ...r.approver_member_ids.filter((a) => a !== ctx.member.id)], category: "approval", kind: `approval.${body.decision}`, title: `${ctx.member.display_name} ${label}: ${r.title}`, body: reason, link: `/approvals?id=${r.id}`, object_type: "approval", object_id: r.id, actor_member_id: ctx.member.id, priority: body.decision === "approved" ? "normal" : "high", dedupe_key: `approval.decided:${r.id}:v${versionNo}`, at: now });
        return v;
      });
      ctx.emit({ to: [r.requester_member_id, ...r.approver_member_ids], type: "approval.updated", data: { id: r.id, version: result, state: body.decision } });
      await emitCardUpdated(ctx, "approval", r.id, result);
      const fresh = await loadApproval(ctx, r.id);
      return { status: 200, body: { data: summary(ctx, fresh, await membersLite(ctx, [fresh.requester_member_id, fresh.decided_by, ...fresh.approver_member_ids])), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/approvals/:id/withdraw", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/withdraw", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ reason: z.string().trim().max(1000).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const r = await loadApproval(ctx, (req.params as { id: string }).id);
      if (r.requester_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người gửi được rút yêu cầu");
      if (!["pending", "changes_requested"].includes(r.state)) throw stateError(r, null, false);
      if (Number(r.version) !== Number(body.expected_version)) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa thay đổi. Tải lại trước khi rút.", { currentVersion: Number(r.version) });
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE approval_requests SET state = 'withdrawn', decision_reason = $3, version = version + 1, updated_at = $4 WHERE id = $1 AND version = $2 AND state IN ('pending','changes_requested') RETURNING version", [r.id, r.version, body.reason ?? null, now]);
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa thay đổi. Tải lại trước khi rút.");
        await ctx.audit(q, { action: "approval.withdraw", object_type: "approval", object_id: r.id, summary: `Rút yêu cầu ${r.code}`, reason: body.reason ?? null });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: r.approver_member_ids, category: "approval", kind: "approval.withdrawn", title: `${ctx.member.display_name} đã rút yêu cầu: ${r.title}`, body: body.reason ?? null, link: `/approvals?id=${r.id}`, object_type: "approval", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `approval.withdrawn:${r.id}`, at: now });
        return Number(u.rows[0].version);
      });
      ctx.emit({ to: [r.requester_member_id, ...r.approver_member_ids], type: "approval.updated", data: { id: r.id, version } });
      await emitCardUpdated(ctx, "approval", r.id, version);
      const fresh = await loadApproval(ctx, r.id);
      return { status: 200, body: { data: summary(ctx, fresh, await membersLite(ctx, [fresh.requester_member_id, ...fresh.approver_member_ids])), meta: ctx.meta() } };
    }, { required: true })
  );
}

/** Thẻ phê duyệt theo người xem: người duyệt thấy Duyệt / Yêu cầu sửa / Từ chối khi hồ sơ chờ duyệt; không có quyền → null. */
export async function resolveApprovalCards(ctx: Ctx, ids: string[]): Promise<Map<string, CardView | null>> {
  const out = new Map<string, CardView | null>();
  if (!ids.length) return out;
  const rows = await ctx.q<ApprovalRow>(`${APPROVAL_SELECT} WHERE r.id = ANY($1)`, [ids]);
  const people = await membersLite(ctx, rows.flatMap((r) => [r.requester_member_id, r.decided_by]));
  const tz = ctx.member.timezone || ctx.tenant.timezone;
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r || !readable(ctx, r)) {
      out.set(id, null);
      continue;
    }
    const ep = `/api/v1/approvals/${r.id}/decide`;
    const actions: CardAction[] = [{ key: "view", label: "Xem hồ sơ", tone: "secondary", method: "POST", endpoint: `/api/v1/approvals/${r.id}`, href: `/approvals?id=${r.id}` }];
    const why = decideDisabledReason(ctx, r);
    if ((r.approver_member_ids ?? []).includes(ctx.member.id) && r.state === "pending") {
      const req = (r.reason_required_for ?? ["changes_requested", "rejected"]);
      actions.push({ key: "approve", label: "Duyệt", tone: "success", method: "POST", endpoint: ep, body: { decision: "approved" }, requires_reason: req.includes("approved"), disabled_reason: why });
      actions.push({ key: "changes_requested", label: "Yêu cầu sửa", tone: "secondary", method: "POST", endpoint: ep, body: { decision: "changes_requested" }, requires_reason: req.includes("changes_requested"), disabled_reason: why });
      actions.push({ key: "reject", label: "Từ chối", tone: "danger", method: "POST", endpoint: ep, body: { decision: "rejected" }, requires_reason: req.includes("rejected"), disabled_reason: why });
    }
    const fields: CardView["fields"] = [
      { label: "Người gửi", value: lite(people, r.requester_member_id)?.display_name ?? "Thành viên", icon: "user" },
      { label: "Phiên bản", value: `v${r.current_version_no}.0`, icon: "file" },
      { label: "Ngày gửi", value: fmtLocal(r.created_at, tz, false) ?? "", icon: "calendar" }
    ];
    if (r.due_at) fields.push({ label: "Hạn duyệt", value: fmtLocal(r.due_at, tz) ?? "", icon: "clock" });
    out.set(id, {
      type: "approval",
      object_id: r.id,
      version: Number(r.version),
      code: r.code,
      title: r.title,
      subtitle: APPROVAL_KIND_LABELS[r.kind] ?? null,
      status: r.state,
      status_label: approvalStateLabel(r.state),
      status_tone: APPROVAL_STATE_TONE[r.state] ?? "neutral",
      owner: lite(people, r.requester_member_id),
      fields,
      progress: null,
      notice: r.state !== "pending" && r.decided_by ? `${approvalStateLabel(r.state)} bởi ${lite(people, r.decided_by)?.display_name ?? "người duyệt"}${r.decision_reason ? `: ${r.decision_reason}` : ""}` : null,
      actions,
      link: `/approvals?id=${r.id}`
    });
  }
  return out;
}

registerCardResolver("approval", resolveApprovalCards);
