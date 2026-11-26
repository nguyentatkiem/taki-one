/**
 * API trung tâm phê duyệt (M12, M36, M40): danh sách theo hộp, chi tiết kèm "bản cuối" hiện tại của đối tượng, quyết định.
 * Quyết định luôn gửi expected_version + content_hash của bản đang xem; bản cũ (từ thông báo/Workspace) không duyệt được.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { APPROVAL_STATUS, DomainError } from "@taki/contracts";
import { sendOk, iso, money } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { membersLite, lite } from "../lib/common";
import { actorCanDecide, approvalTypes, decideApproval, handlerFor, loadApproval, type ApprovalRow } from "../lib/approvals";
import type { Ctx } from "../context";
import type { ServerDeps } from "../server";

/** Phần của Ctx mà điều kiện nhìn thấy cần; cầu nối TAKI ONE dựng bản rút gọn này từ email. */
export type ApprovalViewer = Pick<Ctx, "roles" | "legalEntityIds" | "scope" | "has" | "nowIso"> & { member: { id: string } };

export function visibleSql(ctx: ApprovalViewer, params: unknown[]): string {
  params.push(ctx.member.id);
  const me = params.length;
  params.push(ctx.roles);
  const roles = params.length;
  params.push(ctx.legalEntityIds);
  const le = params.length;
  const wide = ctx.scope === "legal_entity" && ctx.has("approval.decide") ? ` OR a.legal_entity_id = ANY($${le})` : "";
  params.push(ctx.nowIso());
  const now = params.length;
  // Người được uỷ quyền còn hiệu lực (đúng loại đối tượng, pháp nhân, hạn mức) thấy yêu cầu như người uỷ quyền
  const delegated = ` OR EXISTS (SELECT 1 FROM delegations d JOIN memberships dm ON dm.member_id = d.from_member_id AND dm.status = 'active' WHERE d.to_member_id = $${me} AND d.status = 'active' AND d.starts_at <= $${now} AND d.ends_at > $${now} AND a.object_type = ANY(d.object_types) AND (d.legal_entity_id IS NULL OR d.legal_entity_id = a.legal_entity_id) AND (d.max_amount IS NULL OR a.amount IS NULL OR abs(a.amount) <= d.max_amount) AND dm.roles && a.approver_roles AND d.from_member_id <> a.requested_by)`;
  return `(a.requested_by = $${me} OR (a.approver_roles && $${roles}::text[] AND a.legal_entity_id = ANY($${le}))${wide}${delegated})`;
}

async function present(ctx: Ctx, rows: ApprovalRow[]) {
  const people = await membersLite(ctx, rows.flatMap((r) => [r.requested_by, (r as any).decided_by]));
  return Promise.all(
    rows.map(async (r) => {
      const right = r.state === "pending" ? await actorCanDecide(ctx, r) : { ok: false, reason: "Đã có quyết định", code: null };
      return { ...r, amount: money(r.amount), due_at: iso(r.due_at), created_at: iso((r as any).created_at), decided_at: iso((r as any).decided_at), state_label: APPROVAL_STATUS[r.state]?.label ?? r.state, requested_by_member: lite(people, r.requested_by), decided_by_member: lite(people, (r as any).decided_by), can_decide: right.ok, cannot_decide_reason: right.ok ? null : right.reason, overdue: r.state === "pending" && r.due_at ? Date.parse(String(iso(r.due_at))) < ctx.now().getTime() : false };
    })
  );
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/approvals", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ box: z.enum(["to_me", "mine", "all"]).optional(), state: z.string().max(40).optional(), type: z.string().max(60).optional(), order_id: z.string().max(80).optional(), dataset: z.string().max(20).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = visibleSql(ctx, params);
    if (qy.box === "mine") {
      params.push(ctx.member.id);
      where += ` AND a.requested_by = $${params.length}`;
    }
    if (qy.box === "to_me") {
      params.push(ctx.member.id);
      where += ` AND a.requested_by <> $${params.length}`;
    }
    if (qy.state && qy.state !== "all") {
      params.push(qy.state);
      where += ` AND a.state = $${params.length}`;
    }
    if (qy.type) {
      params.push(qy.type);
      where += ` AND a.object_type = $${params.length}`;
    }
    if (qy.order_id) {
      params.push(qy.order_id);
      where += ` AND a.order_id = $${params.length}`;
    }
    if (qy.dataset) {
      params.push(qy.dataset);
      where += ` AND a.dataset = $${params.length}`;
    }
    const rows = await ctx.q<ApprovalRow>(`SELECT a.* FROM approval_requests a WHERE ${where} ORDER BY (a.state = 'pending') DESC, a.due_at NULLS LAST, a.created_at DESC LIMIT 200`, params);
    let items = await present(ctx, rows);
    // Hộp "chờ tôi duyệt": yêu cầu tôi thực sự quyết định được (vai trò hoặc uỷ quyền còn hiệu lực) + lịch sử của vai trò tôi
    if (qy.box === "to_me") items = items.filter((i) => i.can_decide || (i.state !== "pending" && (i.approver_roles.some((r) => ctx.roles.includes(r)) || i.decided_by_member?.id === ctx.member.id)));
    return sendOk(reply, { items, types: approvalTypes() }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/approvals/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const params: unknown[] = [id];
    const row = (await ctx.q<ApprovalRow>(`SELECT a.* FROM approval_requests a WHERE (a.id = $1 OR a.code = $1) AND ${visibleSql(ctx, params)}`, params))[0];
    if (!row) throw new DomainError("NOT_FOUND");
    const [p] = await present(ctx, [row]);
    let h: ReturnType<typeof handlerFor> | null = null;
    try {
      h = handlerFor(row.object_type);
    } catch {
      h = null;
    }
    let current: Record<string, unknown> | null = null;
    let stale = false;
    try {
      if (!h) throw new Error("no handler");
      const hh = h;
      const snap = await ctx.tx((q) => hh.snapshot(q, row.object_id));
      current = { version: snap.version, content_hash: snap.content_hash, amount: snap.amount, preview: snap.preview };
      stale = snap.version !== row.object_version || snap.content_hash !== row.content_hash;
    } catch {
      stale = true;
    }
    const decisions = await ctx.q("SELECT id, decision, reason, decided_by, on_behalf_of, object_version, content_hash, step_up_at, created_at FROM approval_decisions WHERE approval_id = $1 ORDER BY created_at", [row.id]);
    const people = await membersLite(ctx, decisions.map((d: any) => d.decided_by));
    return sendOk(reply, { ...p, link: h ? h.link(row) : null, type_label: h ? h.label : row.object_type, current, stale, decisions: decisions.map((d: any) => ({ ...d, created_at: iso(d.created_at), step_up_at: iso(d.step_up_at), decided_by_member: lite(people, d.decided_by) })) }, ctx.meta({ as_of: ctx.nowIso(), version: row.version }));
  });

  app.post("/api/v1/approvals/:id/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/decisions", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected", "changes_requested"]), reason: z.string().trim().max(2000).nullable().optional(), expected_version: z.number().int().min(1), content_hash: z.string().min(10).max(80) }).parse(req.body ?? {});
      const r = await decideApproval(ctx, id, body);
      return { status: 200, body: { data: r, meta: ctx.meta({ version: r.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/approvals/:id/withdraw", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/withdraw", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5).max(500), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const a = await loadApproval(ctx, id);
      if (a.requested_by !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người đề nghị được rút yêu cầu");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE approval_requests SET state = 'withdrawn', decided_at = $3, version = version + 1 WHERE id = $1 AND state = 'pending' AND version = $2 RETURNING id", [a.id, body.expected_version, ctx.nowIso()]);
        if (!u.rows.length) throw new DomainError("ALREADY_DECIDED");
        await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, object_version, content_hash, created_at) VALUES ($1,$2,$3,'withdrawn',$4,$5,$6,$7,$8)", [`apd_w_${a.id}_${a.version}`, ctx.tenant.id, a.id, body.reason, ctx.member.id, a.object_version, a.content_hash, ctx.nowIso()]);
        await handlerFor(a.object_type).onRejected?.(q, a, { decision: "rejected", reason: body.reason, decided_by: ctx.member.id, at: ctx.nowIso(), trace_id: ctx.traceId, tenant_id: ctx.tenant.id });
        await ctx.audit(q, { action: "approval.withdrawn", object_type: a.object_type, object_id: a.object_id, summary: `Rút yêu cầu ${a.code}`, reason: body.reason });
      });
      return { status: 200, body: { data: await loadApproval(ctx, a.id), meta: ctx.meta() } };
    }, { required: true })
  );
}
