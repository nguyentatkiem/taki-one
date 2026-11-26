/**
 * G6 · Trung tâm phê duyệt (M12) và chi tiết duyệt (M36): danh sách theo hộp có ĐẾM, nhận biết uỷ quyền còn hiệu lực,
 * nhãn chờ theo vai trò, lý do không được duyệt, quá hạn; chi tiết kèm "bản cuối" hiện tại (handler của nhóm sở hữu),
 * phiên bản + hash, chính sách/hạn mức, lịch sử quyết định, yêu cầu kế tiếp khi bản đã có phiên bản mới.
 * Quyết định/rút vẫn qua API dùng chung POST /approvals/:id/decisions và /withdraw (gửi expected_version + content_hash).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { APPROVAL_STATUS, DomainError, ROLES } from "@taki/contracts";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { contractVisibilitySql } from "../../lib/access";
import { actorCanDecide, approvalTypes, handlerFor, type ApprovalRow } from "../../lib/approvals";
import { lite, membersLite } from "../../lib/common";

const TYPE_LABEL: Record<string, string> = {
  order_confirm: "Xác nhận đơn",
  order_adjustment: "Điều chỉnh nghĩa vụ",
  schedule_version: "Lịch thu",
  allocation: "Phân bổ tiền",
  refund_request: "Hoàn tiền",
  contract_version: "Hợp đồng / phụ lục",
  template_version: "Mẫu hợp đồng",
  receiving_account_version: "Tài khoản nhận",
  reminder: "Nhắc thu",
  reconciliation: "Phiên đối soát",
  policy_exception: "Ngoại lệ chính sách",
  policy_change: "Quy tắc phê duyệt"
};

/** Hiển thị yêu cầu: người đề nghị; người có vai trò duyệt (đúng pháp nhân); phạm vi pháp nhân có quyền duyệt; người nhận uỷ quyền còn hiệu lực. */
export function approvalVisibleSql(ctx: Ctx, params: unknown[]): string {
  params.push(ctx.member.id);
  const me = params.length;
  params.push(ctx.roles);
  const roles = params.length;
  params.push(ctx.legalEntityIds);
  const le = params.length;
  params.push(ctx.nowIso());
  const now = params.length;
  const wide = ctx.scope === "legal_entity" && ctx.has("approval.decide") ? ` OR a.legal_entity_id = ANY($${le})` : "";
  const dlg = `EXISTS (SELECT 1 FROM delegations d WHERE d.to_member_id = $${me} AND d.status = 'active' AND d.starts_at <= $${now} AND d.ends_at > $${now} AND a.object_type = ANY(d.object_types) AND (d.legal_entity_id IS NULL OR d.legal_entity_id = a.legal_entity_id) AND a.legal_entity_id = ANY($${le}))`;
  return `(a.requested_by = $${me} OR (a.approver_roles && $${roles}::text[] AND a.legal_entity_id = ANY($${le}))${wide} OR ${dlg})`;
}

function waitLabel(a: ApprovalRow, extra: { unverified?: boolean }): string {
  if (a.state !== "pending") return APPROVAL_STATUS[a.state]?.label ?? a.state;
  if (extra.unverified) return "Cần xác minh";
  const r = a.approver_roles;
  if (r.includes("legal")) return "Chờ pháp chế";
  if (r.includes("director")) return "Chờ giám đốc";
  if (r.some((x) => x.startsWith("finance"))) return "Chờ tài chính";
  if (r.includes("sales_manager")) return "Chờ trưởng nhóm";
  return "Chờ duyệt";
}

async function present(ctx: Ctx, rows: (ApprovalRow & Record<string, any>)[]) {
  const people = await membersLite(ctx, rows.flatMap((r) => [r.requested_by, r.decided_by]));
  const accIds = rows.filter((r) => r.object_type === "receiving_account_version").map((r) => r.object_id);
  const unverified = new Set(accIds.length ? (await ctx.q<{ id: string }>("SELECT id FROM receiving_account_versions WHERE id = ANY($1) AND verified_by IS NULL", [accIds])).map((r) => r.id) : []);
  const now = ctx.now().getTime();
  return Promise.all(
    rows.map(async (r) => {
      const a = { ...r, amount: money(r.amount), due_at: iso(r.due_at) } as ApprovalRow;
      const right = r.state === "pending" ? await actorCanDecide(ctx, a) : { ok: false, reason: "Đã có quyết định hoặc hết hiệu lực", code: null, on_behalf_of: null };
      const isUnverified = r.object_type === "receiving_account_version" && unverified.has(r.object_id);
      return {
        id: r.id,
        code: r.code,
        object_type: r.object_type,
        type_label: TYPE_LABEL[r.object_type] ?? r.object_type,
        object_id: r.object_id,
        object_code: r.object_code,
        order_id: r.order_id,
        object_version: r.object_version,
        content_hash: r.content_hash,
        title: r.title,
        summary: r.summary,
        amount: money(r.amount),
        currency: r.currency,
        value_label: r.amount ? null : r.object_code?.match(/v\d+$/) ? r.object_code.split(" ").pop() : `v${r.object_version}`,
        legal_entity_id: r.legal_entity_id,
        requested_by: r.requested_by,
        requested_by_member: lite(people, r.requested_by),
        decided_by_member: lite(people, r.decided_by),
        approver_roles: r.approver_roles,
        approver_role_labels: r.approver_roles.map((x: string) => ROLES[x]?.label ?? x),
        require_step_up: r.require_step_up,
        state: r.state,
        state_label: APPROVAL_STATUS[r.state]?.label ?? r.state,
        wait_label: waitLabel(a, { unverified: isUnverified }),
        needs_independent_verification: isUnverified,
        version: r.version,
        dataset: r.dataset,
        due_at: iso(r.due_at),
        created_at: iso(r.created_at),
        decided_at: iso(r.decided_at),
        overdue: r.state === "pending" && r.due_at ? Date.parse(String(iso(r.due_at))) < now : false,
        mine: r.requested_by === ctx.member.id,
        can_decide: right.ok,
        via_delegation: Boolean(right.ok && right.on_behalf_of),
        cannot_decide_reason: right.ok ? (isUnverified ? "Tài khoản nhận chưa được xác minh độc lập; xác minh trước khi duyệt" : null) : right.reason,
        policy_id: r.policy_id
      };
    })
  );
}

export async function registerApprovalCenterRoutes(app: FastifyInstance) {
  /** Danh sách + đếm theo hộp: to_me (được quyết định, kể cả uỷ quyền), mine (tôi đề nghị), all (mọi yêu cầu trong quyền). */
  app.get("/api/v1/approval-center/items", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ box: z.enum(["to_me", "mine", "all"]).optional(), state: z.string().max(40).optional(), type: z.string().max(60).optional(), dataset: z.string().max(20).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), q: z.string().max(100).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = approvalVisibleSql(ctx, params);
    if (qy.type) {
      params.push(qy.type);
      where += ` AND a.object_type = $${params.length}`;
    }
    if (qy.dataset) {
      params.push(qy.dataset);
      where += ` AND a.dataset = $${params.length}`;
    }
    if (qy.month) {
      params.push(`${qy.month}-01`);
      where += ` AND (a.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $${params.length}::date AND (a.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date < ($${params.length}::date + interval '1 month')`;
    }
    if (qy.q?.trim()) {
      params.push(`%${qy.q.trim().toLowerCase()}%`);
      where += ` AND (lower(a.code) LIKE $${params.length} OR lower(a.title) LIKE $${params.length} OR lower(coalesce(a.object_code,'')) LIKE $${params.length})`;
    }
    const rows = await ctx.q<ApprovalRow & Record<string, any>>(`SELECT a.* FROM approval_requests a WHERE ${where} ORDER BY (a.state = 'pending') DESC, a.due_at NULLS LAST, a.created_at DESC LIMIT 300`, params);
    const all = await present(ctx, rows);
    const pendingAll = all.filter((r) => r.state === "pending");
    const counts = { to_me: pendingAll.filter((r) => r.can_decide).length, mine: all.filter((r) => r.mine && r.state === "pending").length, all: pendingAll.length, overdue: pendingAll.filter((r) => r.overdue).length };
    const box = qy.box ?? "all";
    let items = box === "to_me" ? all.filter((r) => r.can_decide) : box === "mine" ? all.filter((r) => r.mine) : all;
    if (qy.state && qy.state !== "all") items = items.filter((r) => r.state === qy.state);
    const registered = new Set(approvalTypes().map((t) => t.type));
    const types = [...new Set([...rows.map((r) => r.object_type), ...registered])].map((t) => ({ type: t, label: TYPE_LABEL[t] ?? t, handler_ready: registered.has(t) }));
    return sendOk(reply, { items, counts, types }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Chi tiết: bản cuối hiện tại + stale + yêu cầu kế tiếp. Không có handler (nhóm sở hữu chưa ghép) → không chặn xem, khoá quyết định. */
  app.get("/api/v1/approval-center/items/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const params: unknown[] = [id];
    const row = (await ctx.q<ApprovalRow & Record<string, any>>(`SELECT a.* FROM approval_requests a WHERE (a.id = $1 OR a.code = $1) AND ${approvalVisibleSql(ctx, params)}`, params))[0];
    if (!row) throw new DomainError("NOT_FOUND");
    const [p] = await present(ctx, [row]);
    let handlerReady = true;
    let current: Record<string, unknown> | null = null;
    let stale = false;
    let link: string | null = null;
    let snapshotError: string | null = null;
    try {
      const h = handlerFor(row.object_type);
      link = h.link(row);
      try {
        const snap = await ctx.tx((q) => h.snapshot(q, row.object_id));
        current = { version: snap.version, content_hash: snap.content_hash, amount: snap.amount, code: snap.code, preview: snap.preview };
        stale = snap.version !== row.object_version || snap.content_hash !== row.content_hash;
      } catch (e) {
        stale = true;
        snapshotError = (e as Error).message;
      }
    } catch {
      handlerReady = false;
    }
    // Thông tin bổ sung chỉ đọc cho hợp đồng (M36): khách, giá trị, thẩm quyền ký (qua quyền hợp đồng)
    let contract: Record<string, unknown> | null = null;
    if (row.object_type === "contract_version") {
      const cp: unknown[] = [row.object_id];
      const cond = contractVisibilitySql(ctx, "c", cp);
      const cv = (await ctx.q<any>(`SELECT cv.id, cv.version, cv.status, cv.content, cv.content_hash, cv.document_id, cv.document_hash, cv.change_summary, c.id AS contract_id, c.code, c.title, cu.display_name AS customer FROM contract_versions cv JOIN contracts c ON c.id = cv.contract_id JOIN customers cu ON cu.id = c.customer_id WHERE cv.id = $1 AND ${cond}`, cp))[0];
      if (cv) {
        const buyer = (cv.content?.parties ?? []).find((x: any) => x.role === "buyer") ?? null;
        contract = { id: cv.contract_id, code: cv.code, title: cv.title, customer: cv.customer, version: cv.version, status: cv.status, content_hash: cv.content_hash, document_id: cv.document_id, document_hash: cv.document_hash, total: cv.content?.total ?? null, change_summary: cv.change_summary, buyer_representative: buyer?.representative ?? null, authority_verified: buyer?.authority_verified ?? null };
      }
    }
    const pol = row.policy_id ? (await ctx.q<any>("SELECT id, policy_set_version, description, min_amount, max_amount, approver_roles, require_step_up, separate_executor, allow_self, effective_from::text FROM approval_policies WHERE id = $1", [row.policy_id]))[0] ?? null : null;
    const decisions = await ctx.q<any>("SELECT id, decision, reason, decided_by, on_behalf_of, object_version, content_hash, step_up_at, created_at FROM approval_decisions WHERE approval_id = $1 ORDER BY created_at", [row.id]);
    const people = await membersLite(ctx, decisions.flatMap((d: any) => [d.decided_by, d.on_behalf_of]));
    // Yêu cầu kế tiếp cho cùng đối tượng (bản mới hơn) để "Mở lại đúng bản"
    const sp: unknown[] = [row.object_type, row.object_id, row.order_id, row.id, iso(row.created_at)];
    const succ = (await ctx.q<{ id: string; code: string; object_version: number; content_hash: string }>(`SELECT a.id, a.code, a.object_version, a.content_hash FROM approval_requests a WHERE a.object_type = $1 AND (a.object_id = $2 OR ($3::text IS NOT NULL AND a.order_id = $3)) AND a.state = 'pending' AND a.id <> $4 AND a.created_at >= $5 AND ${approvalVisibleSql(ctx, sp)} ORDER BY a.created_at DESC LIMIT 1`, sp))[0] ?? null;
    const blocked = !handlerReady ? "Nhóm sở hữu loại yêu cầu này chưa ghép màn xem bản cuối; chưa quyết định được tại đây" : stale ? "Đối tượng đã có phiên bản/nội dung mới so với bản gửi duyệt; mở lại đúng bản trước khi quyết định" : !p.can_decide ? p.cannot_decide_reason : null;
    return sendOk(
      reply,
      {
        ...p,
        link,
        handler_ready: handlerReady,
        current,
        stale,
        snapshot_error: snapshotError,
        contract,
        policy: pol ? { ...pol, min_amount: money(pol.min_amount), max_amount: money(pol.max_amount), approver_role_labels: pol.approver_roles.map((x: string) => ROLES[x]?.label ?? x) } : null,
        decisions: decisions.map((d: any) => ({ ...d, created_at: iso(d.created_at), step_up_at: iso(d.step_up_at), decided_by_member: lite(people, d.decided_by), on_behalf_of_member: lite(people, d.on_behalf_of) })),
        successor: succ,
        decision_blocked_reason: row.state === "pending" ? blocked : "Yêu cầu đã đóng"
      },
      ctx.meta({ as_of: ctx.nowIso(), version: row.version, freshness: "fresh" })
    );
  });
}
