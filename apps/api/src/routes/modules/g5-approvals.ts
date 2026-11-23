/**
 * M21 Duyệt giảm giá và ngoại lệ + M39 phê duyệt trên điện thoại. Route quyết định CHUNG cho mọi loại đối tượng:
 * POST /api/v1/approvals/:id/decide gọi handler đăng ký theo object_type (lib/approvals.ts): G5 'quote_version', 'price_change';
 * nhóm khác 'won_evidence', 'pipeline_config', 'sequence', 'agent'.
 * - Người đề nghị và người soạn nội dung KHÔNG tự duyệt (SEGREGATION_VIOLATION, AC12), kể cả gọi API trực tiếp; lần thử bị từ chối có audit.
 * - Người duyệt phải thuộc approver_member_ids (+ quyền duyệt theo loại).
 * - Hai người duyệt cùng lúc: UPDATE có điều kiện status='pending' AND version → chỉ quyết định đầu tiên hợp lệ; người sau nhận
 *   ALREADY_DECIDED; cả hai lần đều ghi approval_decisions (accepted / rejected_duplicate) và audit (AC11).
 * - Yêu cầu của phiên bản cũ (đã có phiên bản mới) → APPROVAL_STALE, không tác dụng (AC10).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, type Permission, zVersion } from "@taki/contracts";
import { newId } from "@taki/domain";
import { opportunityVisibilitySql } from "../../lib/access";
import { approvalHandler, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import { dateStr, iso, money, pageOf, sendOk } from "../../http";
import type { ServerDeps } from "../../server";
import { activePolicy, activePrices, approvalDto, ctxQ, lineDto, TIER_LABELS, versionDto } from "./g5-shared";

/** Quyền vai trò cần thêm theo loại đối tượng (ngoài việc có tên trong danh sách người duyệt). */
const DECIDE_PERM: Record<string, Permission> = { quote_version: "quote.approve", price_change: "price.approve", sequence: "sequence.approve", pipeline_config: "pipeline.configure", won_evidence: "quote.approve", agent: "agent.approve" };

const OBJECT_LABELS: Record<string, string> = { quote_version: "Giảm giá báo giá", price_change: "Đề xuất giá", sequence: "Chuỗi chăm sóc", pipeline_config: "Cấu hình pipeline", won_evidence: "Bằng chứng chốt thắng", agent: "AI Agent" };

/** Điều kiện SQL: yêu cầu duyệt người xem đọc được (người đề nghị, người duyệt, hoặc đọc được cơ hội liên quan; đề xuất giá cho người có quyền giá). */
function approvalVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (ctx.scope === "tenant") return "TRUE";
  params.push(ctx.member.id);
  const me = `$${params.length}`;
  const parts = [`${alias}.requested_by = ${me}`, `${me} = ANY(${alias}.approver_member_ids)`, `(${alias}.opportunity_id IS NOT NULL AND EXISTS (SELECT 1 FROM opportunities vo WHERE vo.id = ${alias}.opportunity_id AND ${opportunityVisibilitySql(ctx, "vo", params)}))`];
  if (ctx.has("price.propose") || ctx.has("price.approve")) parts.push(`${alias}.object_type = 'price_change'`);
  return `(${parts.join(" OR ")})`;
}

async function loadVisible(ctx: Ctx, id: string) {
  const params: unknown[] = [id];
  const row = (await ctx.q(`SELECT ar.* FROM approval_requests ar WHERE ar.id = $1 AND ${approvalVisibilitySql(ctx, "ar", params)}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

/** Lý do người xem không quyết định được (null = được quyết định). */
async function blockerFor(ctx: Ctx, row: Record<string, any>): Promise<{ code: string; message: string } | null> {
  const handler = approvalHandler(row.object_type);
  if (!handler) return { code: "CAPABILITY_UNAVAILABLE", message: "Chưa có bộ xử lý duyệt cho loại đối tượng này" };
  const author = handler.author ? await handler.author(ctxQ(ctx), row as ApprovalRow) : null;
  if (row.requested_by === ctx.member.id || author === ctx.member.id) return { code: "SEGREGATION_VIOLATION", message: "Người đề nghị hoặc người soạn không tự duyệt ngoại lệ của chính mình" };
  if (!(row.approver_member_ids ?? []).includes(ctx.member.id)) return { code: "SCOPE_DENIED", message: "Bạn không nằm trong danh sách người duyệt của yêu cầu này" };
  const perm = DECIDE_PERM[row.object_type];
  if (perm && !ctx.has(perm)) return { code: "SCOPE_DENIED", message: "Vai trò của bạn không có quyền duyệt loại yêu cầu này" };
  if (row.status === "invalidated") return { code: "APPROVAL_STALE", message: row.invalidated_reason ?? "Yêu cầu đã hết hiệu lực do có phiên bản mới" };
  if (row.status !== "pending") return { code: "ALREADY_DECIDED", message: "Yêu cầu đã có quyết định hợp lệ trước đó" };
  return null;
}

export async function registerApprovals(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh sách duyệt: chờ tôi duyệt / tôi đề nghị / lịch sử. Đếm theo bản ghi đã lọc quyền. */
  app.get("/api/v1/approvals", async (req, reply) => {
    const ctx = req.ctx;
    const f = z.object({ view: z.enum(["to_decide", "requested", "history", "all"]).optional(), type: z.string().max(40).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const vis = approvalVisibilitySql(ctx, "ar", params);
    const rows = await ctx.q(
      `SELECT ar.*, qv.prepared_by, qv.version_no AS qv_no, qu.code AS quote_code, c.display_name AS customer_name, o.code AS opp_code
         FROM approval_requests ar
         LEFT JOIN quote_versions qv ON ar.object_type = 'quote_version' AND qv.id = ar.object_id
         LEFT JOIN quotes qu ON qu.id = ar.quote_id
         LEFT JOIN opportunities o ON o.id = ar.opportunity_id
         LEFT JOIN customers c ON c.id = qu.customer_id
        WHERE ${vis} ORDER BY ar.requested_at DESC`,
      params
    );
    const me = ctx.member.id;
    const toDecide = (r: Record<string, any>) => r.status === "pending" && (r.approver_member_ids ?? []).includes(me) && r.requested_by !== me && r.prepared_by !== me;
    const view = f.view ?? "to_decide";
    let list = rows.filter((r) => (view === "to_decide" ? toDecide(r) : view === "requested" ? r.requested_by === me : view === "history" ? r.status !== "pending" : true));
    if (f.type) list = list.filter((r) => r.object_type === f.type);
    const counts = { to_decide: rows.filter(toDecide).length, requested: rows.filter((r) => r.requested_by === me).length, requested_pending: rows.filter((r) => r.requested_by === me && r.status === "pending").length, history: rows.filter((r) => r.status !== "pending").length, all: rows.length };
    const members = await membersLite(ctx, list.flatMap((r) => [r.requested_by, r.decided_by, ...(r.approver_member_ids ?? [])]));
    const { items, page } = pageOf(list, f.cursor, f.limit ?? 50, `approvals:${me}:${view}:${f.type ?? ""}`);
    const data = items.map((r) => ({
      ...approvalDto(r),
      object_label: OBJECT_LABELS[r.object_type] ?? r.object_type,
      quote_code: r.quote_code ?? null, version_no: r.qv_no ? Number(r.qv_no) : null, customer_name: r.customer_name ?? null, opportunity_code: r.opp_code ?? null,
      requested_by_member: members.get(r.requested_by) ?? null, decided_by_member: r.decided_by ? members.get(r.decided_by) ?? null : null, approvers: (r.approver_member_ids ?? []).map((id: string) => members.get(id)).filter(Boolean),
      can_decide: toDecide(r) && (r.object_type !== "quote_version" || ctx.has("quote.approve")) && (r.object_type !== "price_change" || ctx.has("price.approve"))
    }));
    return sendOk(reply, { items: data, counts, view }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  /** Chi tiết yêu cầu duyệt + nội dung phiên bản hiện hành + lịch sử quyết định (M21, M39). */
  app.get("/api/v1/approvals/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const row = await loadVisible(ctx, id);
    const a = approvalDto(row);
    const decisions = await ctx.q("SELECT id, decision, reason, entity_version, content_hash, decided_by, decided_at, outcome FROM approval_decisions WHERE request_id = $1 ORDER BY decided_at", [id]);
    const audit = await ctx.q("SELECT action, actor_id, actor_name, summary, reason, outcome, occurred_at FROM audit_events WHERE object_type = 'approval_request' AND object_id = $1 ORDER BY occurred_at", [id]);
    const blocker = await blockerFor(ctx, row);
    const policy = await activePolicy(ctxQ(ctx));
    let object: Record<string, unknown> | null = null;
    let isCurrent = row.status === "pending";
    if (row.object_type === "quote_version") {
      const v = (await ctx.q("SELECT * FROM quote_versions WHERE id = $1", [row.object_id]))[0];
      const qu = v ? (await ctx.q("SELECT id, code, current_version_id, customer_id, opportunity_id FROM quotes WHERE id = $1", [v.quote_id]))[0] : null;
      if (v && qu) {
        const lines = (await ctx.q("SELECT * FROM quote_lines WHERE quote_version_id = $1 ORDER BY line_no", [v.id])).map(lineDto);
        const customer = (await ctx.q("SELECT id, display_name FROM customers WHERE id = $1", [qu.customer_id]))[0] ?? null;
        const opp = (await ctx.q("SELECT id, code, name FROM opportunities WHERE id = $1", [qu.opportunity_id]))[0] ?? null;
        const issued = (await ctx.q("SELECT version_no, net_before_tax, discount_pct FROM quote_versions WHERE quote_id = $1 AND status IN ('issued','accepted') ORDER BY version_no DESC LIMIT 1", [qu.id]))[0];
        const currentNo = qu.current_version_id !== v.id ? (await ctx.q("SELECT version_no, status FROM quote_versions WHERE id = $1", [qu.current_version_id]))[0] : null;
        isCurrent = row.status === "pending" && qu.current_version_id === v.id && v.status === "pending_approval" && v.content_hash === row.content_hash;
        object = {
          kind: "quote_version", quote: { id: qu.id, code: qu.code }, customer, opportunity: opp, version: versionDto(v), lines, is_current_version: qu.current_version_id === v.id,
          current_version: currentNo ? { id: qu.current_version_id, version_no: Number(currentNo.version_no), status: currentNo.status } : null,
          last_issued: issued ? { version_no: Number(issued.version_no), net_before_tax: money(issued.net_before_tax), discount_pct: money(issued.discount_pct) } : null,
          hash_matches: v.content_hash === row.content_hash
        };
      }
    } else if (row.object_type === "price_change") {
      const p = (await ctx.q("SELECT * FROM price_change_requests WHERE id = $1", [row.object_id]))[0];
      const product = p ? (await ctx.q("SELECT id, sku, name, unit FROM products WHERE id = $1", [p.product_id]))[0] : null;
      const price = p ? (await activePrices(ctxQ(ctx), [p.product_id], ctx.today())).get(p.product_id) ?? null : null;
      object = p ? { kind: "price_change", product, current_price: price, proposed_price: money(p.proposed_price), currency: p.currency, effective_from: dateStr(p.effective_from), status: p.status, reason: p.reason } : null;
    }
    const handler = approvalHandler(row.object_type);
    const members = await membersLite(ctx, [a.requested_by, a.decided_by, ...a.approver_member_ids, ...decisions.map((d) => d.decided_by)]);
    return sendOk(
      reply,
      {
        ...a, object_label: OBJECT_LABELS[a.object_type] ?? a.object_type, object, is_current: isCurrent, link: handler ? handler.link(row as ApprovalRow) : null,
        decisions: decisions.map((d) => ({ ...d, decided_at: iso(d.decided_at), decided_by_member: members.get(d.decided_by) ?? null })),
        audit: audit.map((x) => ({ ...x, occurred_at: iso(x.occurred_at) })),
        requested_by_member: members.get(a.requested_by) ?? null, decided_by_member: a.decided_by ? members.get(a.decided_by) ?? null : null, approvers: a.approver_member_ids.map((m) => members.get(m)).filter(Boolean),
        can_decide: !blocker, blocker, policy: { ...policy, tiers: policy.tiers.map((t) => ({ ...t, label: TIER_LABELS[t.approver] ?? t.approver })) }
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: a.version })
    );
  });

  /** Quyết định (route chung, registry handler theo object_type). */
  app.post("/api/v1/approvals/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /approvals/:id/decide", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected", "changes_requested"]), reason: z.string().trim().max(2000).optional(), expected_version: zVersion }).parse(req.body ?? {});
      const reason = body.reason?.trim() || null;
      if (body.decision !== "approved" && (!reason || reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Từ chối hoặc yêu cầu sửa cần lý do (tối thiểu 5 ký tự)", { fieldErrors: { reason: "Nhập lý do" } });
      const row = await loadVisible(ctx, id);
      const handler = approvalHandler(row.object_type);
      if (!handler) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có bộ xử lý duyệt cho loại đối tượng này");
      const now = ctx.nowIso();
      const deny = async (code: string, message: string, outcome: "rejected_stale" | "rejected_duplicate" | null) =>
        ctx.tx(async (q) => {
          if (outcome) await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, decision, reason, entity_version, content_hash, decided_by, decided_at, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("apd"), ctx.tenant.id, id, body.decision, reason, row.entity_version, row.content_hash, ctx.member.id, now, outcome]);
          await ctx.audit(q, { action: "approval.decide", object_type: "approval_request", object_id: id, summary: `Từ chối thao tác duyệt (${code}): ${message}`, reason, outcome: "denied", after: { decision: body.decision, code } });
        });
      const blocker = await blockerFor(ctx, row);
      if (blocker) {
        const outcome = blocker.code === "APPROVAL_STALE" ? "rejected_stale" : blocker.code === "ALREADY_DECIDED" ? "rejected_duplicate" : null;
        await deny(blocker.code, blocker.message, outcome);
        throw new DomainError(blocker.code as "SEGREGATION_VIOLATION", blocker.message);
      }
      assertVersion(row.version, body.expected_version, "Yêu cầu duyệt");
      const result = await ctx.tx(async (q) => {
        // Đối tượng còn đúng phiên bản/hash? Lệch → yêu cầu hết hiệu lực (không áp dụng quyết định).
        try {
          await handler.check(q, row as ApprovalRow);
        } catch (e) {
          if (e instanceof DomainError && e.code === "APPROVAL_STALE") {
            await q.query("UPDATE approval_requests SET status = 'invalidated', invalidated_reason = $2, decided_at = $3, version = version + 1 WHERE id = $1 AND status = 'pending'", [id, e.message, now]);
            await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, decision, reason, entity_version, content_hash, decided_by, decided_at, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'rejected_stale')", [newId("apd"), ctx.tenant.id, id, body.decision, reason, row.entity_version, row.content_hash, ctx.member.id, now]);
            await ctx.audit(q, { action: "approval.decide", object_type: "approval_request", object_id: id, summary: `Từ chối thao tác duyệt (APPROVAL_STALE): ${e.message}`, reason, outcome: "denied" });
            return { outcome: "stale" as const, message: e.message };
          }
          throw e;
        }
        const upd = await q.query<{ version: number }>("UPDATE approval_requests SET status = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1 AND status = 'pending' AND version = $6 RETURNING version", [id, body.decision, ctx.member.id, now, reason, body.expected_version]);
        if (!upd.rows.length) {
          const cur = (await q.query<{ status: string; version: number }>("SELECT status, version FROM approval_requests WHERE id = $1", [id])).rows[0];
          const outcome = cur?.status === "invalidated" ? "rejected_stale" : cur?.status !== "pending" ? "rejected_duplicate" : null;
          if (outcome) {
            await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, decision, reason, entity_version, content_hash, decided_by, decided_at, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("apd"), ctx.tenant.id, id, body.decision, reason, row.entity_version, row.content_hash, ctx.member.id, now, outcome]);
            await ctx.audit(q, { action: "approval.decide", object_type: "approval_request", object_id: id, summary: `Quyết định đến sau, không có hiệu lực (${outcome === "rejected_stale" ? "APPROVAL_STALE" : "ALREADY_DECIDED"})`, reason, outcome: "denied", after: { decision: body.decision } });
            return { outcome: outcome === "rejected_stale" ? ("stale" as const) : ("already" as const), message: "" };
          }
          return { outcome: "conflict" as const, message: "", current: Number(cur?.version ?? 0) };
        }
        await handler.apply(q, row as ApprovalRow, body.decision, { member_id: ctx.member.id, now, trace_id: ctx.traceId, reason });
        await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, decision, reason, entity_version, content_hash, decided_by, decided_at, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'accepted')", [newId("apd"), ctx.tenant.id, id, body.decision, reason, row.entity_version, row.content_hash, ctx.member.id, now]);
        const label = body.decision === "approved" ? "Duyệt" : body.decision === "rejected" ? "Từ chối" : "Yêu cầu sửa";
        await ctx.audit(q, { action: "approval.decide", object_type: "approval_request", object_id: id, summary: `${label}: ${row.title} (phiên bản ${row.entity_version})`, reason, before: { status: "pending" }, after: { status: body.decision, entity_version: row.entity_version, content_hash: row.content_hash } });
        await ctx.outbox(q, { aggregate_type: "approval_request", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "ApprovalDecided", payload: { approval_id: id, object_type: row.object_type, object_id: row.object_id, decision: body.decision, entity_version: row.entity_version } });
        const author = handler.author ? await handler.author(q, row as ApprovalRow) : null;
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [row.requested_by, author], kind: "approval.decided", title: `${label}: ${row.title}`, body: reason, link: handler.link(row as ApprovalRow), object_type: "approval_request", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `approval.decided:${id}`, at: now });
        return { outcome: "ok" as const, message: "", version: Number(upd.rows[0].version), author };
      });
      if (result.outcome === "stale") throw new DomainError("APPROVAL_STALE", result.message || undefined);
      if (result.outcome === "already") throw new DomainError("ALREADY_DECIDED", "Yêu cầu đã được người khác quyết định trước; quyết định của bạn không có hiệu lực");
      if (result.outcome === "conflict") throw new DomainError("VERSION_CONFLICT", "Yêu cầu duyệt đã thay đổi; tải lại", { currentVersion: (result as any).current });
      const to = [...new Set([row.requested_by, ...(row.approver_member_ids ?? []), (result as any).author].filter(Boolean))] as string[];
      ctx.emit({ to, type: "approval.updated", data: { id } });
      ctx.emit({ to, type: "badge.changed", data: {} });
      if (row.quote_id) ctx.emit({ to, type: "quote.updated", data: { id: row.quote_id } });
      return { status: 200, body: { data: { id, status: body.decision, decided_by: ctx.member.id, decided_at: now, version: (result as any).version }, meta: ctx.meta() } };
    }, { required: true })
  );
}
