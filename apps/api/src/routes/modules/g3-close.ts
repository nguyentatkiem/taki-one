/**
 * G3 · M22 Chốt thắng hoặc chốt mất, mở lại cơ hội, yêu cầu duyệt bằng chứng thắng.
 * - Thắng cần báo giá khách đã chấp nhận HOẶC bằng chứng thắng đã được duyệt (AC13). Thắng KHÔNG ghi đã thu tiền, KHÔNG cấp quyền học:
 *   OpportunityWon chỉ mang id/phiên bản; đơn hàng, bàn giao, thanh toán do G5 xử lý từ nguồn chuẩn.
 * - Mất bắt buộc reason_code + ghi chú (+ đối thủ nếu lý do yêu cầu). Lead rác chưa đủ điều kiện (not_qualified) không tính là cơ hội mất
 *   trong tỷ lệ thắng (closure.evidence.counts_in_win_rate = false) và chỉ dùng được khi cơ hội chưa qua giai đoạn đầu.
 * - Mở lại cần quyền opportunity.reopen + lý do; giữ lần đóng cũ (append-only), ghi closure "reopened"; KHÔNG sửa snapshot dự báo cũ (AC27).
 * - Handler phê duyệt "won_evidence" đăng ký theo interface lib/approvals.ts; G5 gọi qua POST /api/v1/approvals/:id/decide.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, zDate, zId, zIsoTime, zMoney, zReason, zVersion } from "@taki/contracts";
import { addDays, D, dstr, localToUtc, missingCriteria, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { writeOutbox } from "@taki/runtime";
import { dateStr, iso, money, sendOk } from "../../http";
import { requireOpportunity } from "../../lib/access";
import { actorOf, membersLite } from "../../lib/common";
import { opportunityFacts } from "../../lib/crm";
import { createApprovalRequest, invalidatePendingApprovals, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import { buildDetail } from "./g3-opportunities";
import { audienceOf, firstOpenStage, liteOf, loadCollections, loadQuoteVersions, loadStages, stageView, statusLabel, versionConflict } from "./g3-shared";

export const NOT_QUALIFIED_CODE = "not_qualified";

const zClose = z.strictObject({
  outcome: z.enum(["won", "lost"]),
  expected_version: zVersion,
  agreed_amount: zMoney.optional(),
  quote_version_id: zId.optional(),
  evidence_note: z.string().trim().max(2000).optional(),
  reason_code: z.string().trim().max(60).optional(),
  note: z.string().trim().max(2000).optional(),
  competitor: z.string().trim().max(200).optional(),
  closed_on: zDate.optional(),
  next_plan: z.string().trim().max(500).optional(),
  follow_up_on: zDate.optional()
});

const zReopen = z.strictObject({
  reason: zReason,
  expected_version: zVersion,
  to_stage_id: zId.optional(),
  next_action: z.string().trim().min(2).max(300).optional(),
  next_action_due_at: zIsoTime.optional()
});

const zEvidence = z.strictObject({
  expected_version: zVersion,
  evidence_note: z.string().trim().min(10, "Mô tả bằng chứng tối thiểu 10 ký tự").max(2000),
  amount: zMoney,
  evidence_ref: z.string().trim().max(300).optional()
});

interface AcceptedQuote { quote_version_id: string; quote_id: string; quote_code: string; version_no: number; net_before_tax: string | null; accepted_at: string | null; evidence_note: string | null }

async function acceptedQuotes(ctx: Ctx, oppId: string): Promise<AcceptedQuote[]> {
  const qv = await loadQuoteVersions(ctx, [oppId]);
  return qv
    .filter((v) => v.status === "accepted")
    .sort((a, b) => (b.accepted_at ?? "").localeCompare(a.accepted_at ?? ""))
    .map((v) => ({ quote_version_id: v.id, quote_id: v.quote_id, quote_code: v.quote_code, version_no: v.version_no, net_before_tax: v.net_before_tax, accepted_at: v.accepted_at, evidence_note: (v.acceptance_evidence as any)?.note ?? null }));
}

/** Cơ hội đã từng qua giai đoạn mở đầu tiên chưa (lead rác chỉ được đóng "chưa đủ điều kiện" khi CHƯA qua). */
async function passedFirstStage(ctx: Ctx, o: Record<string, any>, firstId: string | undefined): Promise<boolean> {
  if (!firstId) return true;
  if (o.stage_id !== firstId) return true;
  const h = await ctx.q("SELECT 1 FROM opportunity_stage_history WHERE opportunity_id = $1 AND to_stage_id <> $2 LIMIT 1", [o.id, firstId]);
  return h.length > 0;
}

function closedAtOf(ctx: Ctx, closedOn: string | undefined): string {
  const today = ctx.today();
  if (!closedOn || closedOn === today) return ctx.nowIso();
  if (closedOn > today) throw new DomainError("VALIDATION_FAILED", "Ngày chốt không được ở tương lai", { fieldErrors: { closed_on: "Không được ở tương lai" } });
  if (closedOn < addDays(today, -60)) throw new DomainError("VALIDATION_FAILED", "Ngày chốt chỉ được lùi tối đa 60 ngày", { fieldErrors: { closed_on: "Quá xa" } });
  return new Date(localToUtc(closedOn, "17:00", ctx.tenant.timezone || "Asia/Ho_Chi_Minh")).toISOString();
}

export function registerWonEvidenceHandler() {
  registerApprovalHandler("won_evidence", {
    async check(q: Queryable, req: ApprovalRow) {
      const o = (await q.query<{ status: string }>("SELECT status FROM opportunities WHERE id = $1", [req.object_id])).rows[0];
      if (!o) throw new DomainError("APPROVAL_STALE", "Cơ hội không còn tồn tại");
      if (o.status !== "open") throw new DomainError("APPROVAL_STALE", "Cơ hội đã đóng; yêu cầu bằng chứng thắng không còn hiệu lực");
    },
    async author(q: Queryable, req: ApprovalRow) {
      // Người phụ trách cơ hội không tự duyệt bằng chứng thắng của cơ hội mình (kể cả khi người khác gửi yêu cầu)
      return (await q.query<{ owner_id: string }>("SELECT owner_id FROM opportunities WHERE id = $1", [req.object_id])).rows[0]?.owner_id ?? null;
    },
    async apply(q: Queryable, req: ApprovalRow, decision, actor) {
      const s = ((await q.query<{ summary: any }>("SELECT summary FROM approval_requests WHERE id = $1", [req.id])).rows[0]?.summary ?? {}) as Record<string, any>;
      const opp = (await q.query<{ owner_id: string; code: string }>("SELECT owner_id, code FROM opportunities WHERE id = $1", [req.object_id])).rows[0];
      if (decision === "approved") {
        const evidence = { kind: "approved_evidence", note: s.note ?? null, amount: s.amount ?? null, currency: s.currency ?? "VND", evidence_ref: s.evidence_ref ?? null, approval_id: req.id, requested_by: req.requested_by, approved_by: actor.member_id, approved_at: actor.now };
        const r = await q.query<{ version: number }>("UPDATE opportunities SET won_evidence = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND status = 'open' RETURNING version", [req.object_id, JSON.stringify(evidence), actor.now]);
        if (!r.rows[0]) throw new DomainError("APPROVAL_STALE", "Cơ hội đã đóng; yêu cầu bằng chứng thắng không còn hiệu lực");
        await writeOutbox(q, { tenant_id: req.tenant_id, aggregate_type: "opportunity", aggregate_id: req.object_id, aggregate_version: Number(r.rows[0].version), type: "OpportunityWonEvidenceApproved", payload: { opportunity_id: req.object_id, approval_id: req.id, opportunity_version: Number(r.rows[0].version) }, correlation_id: actor.trace_id, actor_ref: actor.member_id, at: actor.now });
      }
      const verb = decision === "approved" ? "đã được duyệt" : decision === "rejected" ? "bị từ chối" : "cần bổ sung";
      await notify(q, { tenant_id: req.tenant_id, member_ids: [req.requested_by, opp?.owner_id], kind: "won_evidence.decided", title: `Bằng chứng thắng ${opp?.code ?? ""} ${verb}`, body: actor.reason ?? null, link: `/opportunities/${req.object_id}/close`, object_type: "opportunity", object_id: req.object_id, actor_member_id: actor.member_id, at: actor.now, dedupe_key: `won_evidence.decided:${req.id}` });
    },
    link(req: ApprovalRow) {
      return `/opportunities/${req.object_id}/close`;
    }
  });
}

export async function registerCloseRoutes(app: FastifyInstance) {
  /** M22: dữ liệu màn chốt (bằng chứng có sẵn, lý do mất, quyền, lịch sử đóng, đích mở lại). */
  app.get("/api/v1/opportunities/:id/close-context", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const acc = await requireOpportunity(ctx, id, "read");
    const o = acc.row;
    const detail = await buildDetail(ctx, o, acc.access);
    const stages = await loadStages(ctx, [o.pipeline_id]);
    const first = firstOpenStage(stages);
    const accepted = await acceptedQuotes(ctx, id);
    const approvedEvidence = o.won_evidence && o.won_evidence.approved_by ? o.won_evidence : null;
    const pending = (await ctx.q<any>("SELECT id, summary, requested_by, requested_at, approver_member_ids FROM approval_requests WHERE object_type = 'won_evidence' AND object_id = $1 AND status = 'pending' ORDER BY requested_at DESC LIMIT 1", [id]))[0];
    const pm = await membersLite(ctx, pending ? [pending.requested_by, ...(pending.approver_member_ids ?? [])] : []);
    const reasons = await ctx.q<any>("SELECT code, label, requires_competitor, active, position FROM loss_reasons WHERE active ORDER BY position, label");
    const passed = await passedFirstStage(ctx, o, first?.id);
    const winSource = accepted[0] ? { kind: "quote_accepted", amount: accepted[0].net_before_tax, label: `Báo giá ${accepted[0].quote_code} v${accepted[0].version_no} khách đã chấp nhận` } : approvedEvidence ? { kind: "approved_evidence", amount: approvedEvidence.amount ?? null, label: "Bằng chứng thắng đã được duyệt" } : null;
    const winMissing = winSource ? [] : [{ key: "acceptance_evidence", label: "Chưa có báo giá khách chấp nhận hoặc bằng chứng thắng được duyệt" }];
    // Đích mở lại: giai đoạn mở gần nhất trước khi đóng
    const hist = await ctx.q<any>("SELECT to_stage_id FROM opportunity_stage_history WHERE opportunity_id = $1 ORDER BY changed_at DESC, id DESC", [id]);
    const openIds = new Set(stages.filter((s) => s.active && !s.is_won && !s.is_lost).map((s) => s.id));
    const reopenDefault = hist.map((h) => h.to_stage_id).find((sid) => openIds.has(sid)) ?? first?.id ?? null;
    return sendOk(reply, {
      opportunity: { id: o.id, code: o.code, name: o.name, status: o.status, status_label: statusLabel(o.status), version: Number(o.version), amount: money(o.amount), agreed_amount: money(o.agreed_amount), currency: o.currency, expected_close_date: dateStr(o.expected_close_date), closed_at: iso(o.closed_at), stage: detail.stage, customer: detail.customer, owner: detail.owner, pipeline_id: o.pipeline_id, close_reason_label: detail.close_reason_label, close_note: o.close_note ?? null, competitor: o.competitor ?? null },
      accepted_quotes: accepted,
      approved_evidence: approvedEvidence,
      pending_evidence: pending ? { approval_id: pending.id, amount: pending.summary?.amount ?? null, note: pending.summary?.note ?? null, evidence_ref: pending.summary?.evidence_ref ?? null, requested_at: iso(pending.requested_at), requested_by: liteOf(pm, pending.requested_by), approvers: (pending.approver_member_ids ?? []).map((m: string) => liteOf(pm, m)).filter(Boolean) } : null,
      win: { allowed: Boolean(winSource), missing: winMissing, source: winSource, default_amount: winSource?.amount ?? money(o.amount) },
      loss_reasons: reasons.map((r) => ({ code: r.code, label: r.label, requires_competitor: r.requires_competitor, allowed: r.code !== NOT_QUALIFIED_CODE || !passed, disallowed_reason: r.code === NOT_QUALIFIED_CODE && passed ? "Cơ hội đã qua bước đầu, chọn lý do mất thực tế" : null, counts_in_win_rate: r.code !== NOT_QUALIFIED_CODE })),
      closures: detail.closures,
      reopen: { targets: stages.filter((s) => s.active && !s.is_won && !s.is_lost).map((s) => ({ ...stageView(s) })), default_stage_id: reopenDefault, require_next_action: detail.pipeline?.require_next_action ?? true, next_action: o.next_action ?? null, next_action_due_at: iso(o.next_action_due_at) },
      permissions: { close: detail.permissions.close, reopen: detail.permissions.reopen, request_won_evidence: detail.permissions.request_won_evidence && !approvedEvidence, has_reopen_permission: ctx.has("opportunity.reopen") },
      collection: detail.collection,
      today: ctx.today()
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "opportunity_close_v1" }));
  });

  /** Chốt thắng/mất (M22). */
  app.post("/api/v1/opportunities/:id/close", async (req, reply) =>
    withIdempotency(req, reply, "POST /opportunities/:id/close", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zClose.parse(req.body ?? {});
      ctx.require("opportunity.close");
      const { row } = await requireOpportunity(ctx, id, "edit");
      if (Number(row.version) !== Number(b.expected_version)) throw versionConflict(row);
      if (row.status !== "open") throw new DomainError("CONFLICT", `Cơ hội đã ${row.status === "won" ? "thắng" : "mất"}; mở lại trước khi chốt lại`, { context: { status: row.status } });
      const stages = await loadStages(ctx, [row.pipeline_id]);
      const now = ctx.nowIso();
      const closedAt = closedAtOf(ctx, b.closed_on);
      const audience = await audienceOf(ctx, row);
      const cust = (await ctx.q<{ display_name: string }>("SELECT display_name FROM customers WHERE id = $1", [row.customer_id]))[0];

      if (b.outcome === "won") {
        const wonStage = stages.find((s) => s.is_won && s.active);
        if (!wonStage) throw new DomainError("CONFLICT", "Pipeline chưa cấu hình giai đoạn Thắng");
        const accepted = await acceptedQuotes(ctx, id);
        let evidence: Record<string, unknown>;
        let sourceAmount: string | null;
        if (b.quote_version_id) {
          const q = accepted.find((a) => a.quote_version_id === b.quote_version_id);
          if (!q) throw new DomainError("WON_EVIDENCE_REQUIRED", "Phiên bản báo giá đã chọn chưa được khách chấp nhận hoặc không thuộc cơ hội này", { fieldErrors: { quote_version_id: "Chưa được khách chấp nhận" }, context: { missing: [{ key: "acceptance_evidence", label: "Báo giá khách đã chấp nhận" }] } });
          evidence = { kind: "quote_accepted", quote_version_id: q.quote_version_id, quote_id: q.quote_id, quote_code: q.quote_code, version_no: q.version_no, accepted_at: q.accepted_at, note: b.evidence_note ?? q.evidence_note };
          sourceAmount = q.net_before_tax;
        } else if (accepted[0]) {
          const q = accepted[0];
          evidence = { kind: "quote_accepted", quote_version_id: q.quote_version_id, quote_id: q.quote_id, quote_code: q.quote_code, version_no: q.version_no, accepted_at: q.accepted_at, note: b.evidence_note ?? q.evidence_note };
          sourceAmount = q.net_before_tax;
        } else if (row.won_evidence && row.won_evidence.approved_by) {
          evidence = { ...row.won_evidence, note: b.evidence_note ?? row.won_evidence.note ?? null };
          sourceAmount = row.won_evidence.amount ?? null;
        } else {
          const pending = (await ctx.q("SELECT id FROM approval_requests WHERE object_type = 'won_evidence' AND object_id = $1 AND status = 'pending' LIMIT 1", [id]))[0];
          throw new DomainError("WON_EVIDENCE_REQUIRED", pending ? "Bằng chứng thắng đang chờ duyệt; chưa chốt thắng được" : "Chốt thắng cần báo giá khách đã chấp nhận hoặc bằng chứng thắng được duyệt", { context: { missing: [{ key: "acceptance_evidence", label: "Báo giá khách chấp nhận hoặc bằng chứng thắng được duyệt" }], pending_approval_id: (pending?.id as string) ?? null } });
        }
        if (b.agreed_amount && sourceAmount && !D(b.agreed_amount).eq(D(sourceAmount))) {
          throw new DomainError("VALIDATION_FAILED", `Giá trị chốt khác giá trị trên bằng chứng (${Number(sourceAmount).toLocaleString("vi-VN")} đ trước thuế). Tạo phiên bản báo giá mới hoặc gửi bằng chứng mới để duyệt.`, { fieldErrors: { agreed_amount: "Khác giá trị trên bằng chứng" }, context: { evidence_amount: sourceAmount } });
        }
        const agreed = b.agreed_amount ?? sourceAmount ?? money(row.amount);
        if (!agreed || D(agreed).lte(0)) throw new DomainError("VALIDATION_FAILED", "Cần giá trị chốt trước thuế lớn hơn 0", { fieldErrors: { agreed_amount: "Bắt buộc" } });
        const out = await ctx.tx(async (q) => {
          const cur = (await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0];
          if (Number(cur.version) !== Number(b.expected_version) || cur.status !== "open") throw versionConflict(cur);
          const facts = await opportunityFacts(q, cur, ctx.today());
          const missing = missingCriteria(wonStage.entry_criteria, facts);
          if (missing.length) throw new DomainError("WON_EVIDENCE_REQUIRED", `Chưa đủ điều kiện thắng: ${missing.map((m) => m.label).join("; ")}`, { context: { missing } });
          const r = await q.query<any>(
            `UPDATE opportunities SET status = 'won', stage_id = $3, stage_entered_at = $4, agreed_amount = $5, closed_at = $6, close_reason_code = NULL, close_note = $7, competitor = NULL, won_evidence = $8, updated_at = $4, version = version + 1
              WHERE id = $1 AND version = $2 AND status = 'open' RETURNING version`,
            [id, b.expected_version, wonStage.id, now, dstr(agreed), closedAt, b.evidence_note ?? (evidence.note as string | null) ?? null, JSON.stringify(evidence)]
          );
          if (!r.rows[0]) throw versionConflict((await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0]);
          const version = Number(r.rows[0].version);
          const closureId = newId("clo");
          await q.query("INSERT INTO opportunity_closures (id, tenant_id, opportunity_id, outcome, amount, currency, reason_code, note, competitor, evidence, opportunity_version, closed_by, closed_at) VALUES ($1,$2,$3,'won',$4,$5,NULL,$6,NULL,$7,$8,$9,$10)", [closureId, ctx.tenant.id, id, dstr(agreed), cur.currency, b.evidence_note ?? (evidence.note as string | null) ?? null, JSON.stringify(evidence), version, ctx.member.id, closedAt]);
          await q.query("INSERT INTO opportunity_stage_history (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, amount, probability, changed_by, changed_at, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Chốt thắng')", [newId("osh"), ctx.tenant.id, id, cur.stage_id, wonStage.id, dstr(agreed), wonStage.probability, ctx.member.id, now]);
          await invalidatePendingApprovals(q, { object_type: "won_evidence", object_ids: [id] }, "Cơ hội đã chốt thắng", now);
          await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityStageChanged", payload: { opportunity_id: id, from_stage_id: cur.stage_id, to_stage_id: wonStage.id, opportunity_version: version } });
          await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityWon", payload: { opportunity_id: id, closure_id: closureId, opportunity_version: version, agreed_amount: dstr(agreed), currency: cur.currency, customer_id: cur.customer_id } });
          await ctx.audit(q, { action: "opportunity.close_won", object_type: "opportunity", object_id: id, summary: `Chốt thắng ${row.code} · ${cust?.display_name ?? ""} · ${dstr(agreed)} ${cur.currency} trước thuế`, before: { status: "open", stage_id: cur.stage_id }, after: { status: "won", agreed_amount: dstr(agreed), evidence_kind: evidence.kind, closure_id: closureId } });
          return { version, closureId };
        });
        ctx.emit({ to: audience, type: "opportunity.updated", data: { id } });
        const col = ctx.has("payment.read") ? (await loadCollections(ctx, [id])).get(id) ?? null : null;
        return { status: 200, body: { data: { id, status: "won", status_label: statusLabel("won"), closure_id: out.closureId, version: out.version, agreed_amount: dstr(agreed), currency: row.currency, evidence_kind: evidence.kind, collection: col }, meta: ctx.meta({ warnings: ["Thắng không đồng nghĩa đã thu tiền: đơn hàng và thanh toán cập nhật từ hệ thống nguồn"] }) } };
      }

      // ---------- Chốt mất
      const lostStage = stages.find((s) => s.is_lost && s.active);
      if (!lostStage) throw new DomainError("CONFLICT", "Pipeline chưa cấu hình giai đoạn Mất");
      const fe: Record<string, string> = {};
      if (!b.reason_code) fe.reason_code = "Bắt buộc chọn lý do mất";
      if (!b.note || b.note.length < 5) fe.note = "Bắt buộc ghi chú tối thiểu 5 ký tự";
      const reason = b.reason_code ? (await ctx.q<any>("SELECT code, label, requires_competitor, active FROM loss_reasons WHERE code = $1", [b.reason_code]))[0] : null;
      if (b.reason_code && (!reason || !reason.active)) fe.reason_code = "Lý do mất không có trong cấu hình";
      if (reason?.requires_competitor && !b.competitor?.trim()) fe.competitor = "Lý do này cần ghi đối thủ";
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Chốt mất cần lý do, ghi chú và đối thủ nếu đã biết", { fieldErrors: fe });
      const first = firstOpenStage(stages);
      const notQualified = reason.code === NOT_QUALIFIED_CODE;
      if (notQualified && (await passedFirstStage(ctx, row, first?.id))) throw new DomainError("VALIDATION_FAILED", "Cơ hội đã qua bước đầu nên không đóng dạng lead rác; chọn lý do mất thực tế", { fieldErrors: { reason_code: "Chỉ dùng khi cơ hội chưa qua giai đoạn đầu" } });
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0];
        if (Number(cur.version) !== Number(b.expected_version) || cur.status !== "open") throw versionConflict(cur);
        const r = await q.query<any>(
          `UPDATE opportunities SET status = 'lost', stage_id = $3, stage_entered_at = $4, closed_at = $5, close_reason_code = $6, close_note = $7, competitor = $8, updated_at = $4, version = version + 1
            WHERE id = $1 AND version = $2 AND status = 'open' RETURNING version`,
          [id, b.expected_version, lostStage.id, now, closedAt, reason.code, b.note, b.competitor?.trim() || null]
        );
        if (!r.rows[0]) throw versionConflict((await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0]);
        const version = Number(r.rows[0].version);
        const closureId = newId("clo");
        const evidence = { next_plan: b.next_plan ?? null, follow_up_on: b.follow_up_on ?? null, counts_in_win_rate: !notQualified, from_stage_id: cur.stage_id };
        await q.query("INSERT INTO opportunity_closures (id, tenant_id, opportunity_id, outcome, amount, currency, reason_code, note, competitor, evidence, opportunity_version, closed_by, closed_at) VALUES ($1,$2,$3,'lost',$4,$5,$6,$7,$8,$9,$10,$11,$12)", [closureId, ctx.tenant.id, id, cur.amount, cur.currency, reason.code, b.note, b.competitor?.trim() || null, JSON.stringify(evidence), version, ctx.member.id, closedAt]);
        await q.query("INSERT INTO opportunity_stage_history (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, amount, probability, changed_by, changed_at, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("osh"), ctx.tenant.id, id, cur.stage_id, lostStage.id, cur.amount, lostStage.probability, ctx.member.id, now, `Chốt mất: ${reason.label}`]);
        await invalidatePendingApprovals(q, { object_type: "won_evidence", object_ids: [id] }, "Cơ hội đã chốt mất", now);
        await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityStageChanged", payload: { opportunity_id: id, from_stage_id: cur.stage_id, to_stage_id: lostStage.id, opportunity_version: version } });
        await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityLost", payload: { opportunity_id: id, closure_id: closureId, opportunity_version: version, reason_code: reason.code, counts_in_win_rate: !notQualified, customer_id: cur.customer_id } });
        await ctx.audit(q, { action: notQualified ? "opportunity.disqualify" : "opportunity.close_lost", object_type: "opportunity", object_id: id, summary: `${notQualified ? "Đóng lead rác chưa đủ điều kiện" : "Chốt mất"} ${row.code}: ${reason.label}`, reason: b.note, before: { status: "open", stage_id: cur.stage_id }, after: { status: "lost", reason_code: reason.code, competitor: b.competitor ?? null, closure_id: closureId } });
        return { version, closureId };
      });
      ctx.emit({ to: audience, type: "opportunity.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "lost", status_label: statusLabel("lost"), closure_id: out.closureId, version: out.version, reason_code: reason.code, counts_in_win_rate: !notQualified }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mở lại cơ hội đã đóng: quyền opportunity.reopen + lý do; giữ lần đóng cũ, ghi closure "reopened" (AC27). */
  app.post("/api/v1/opportunities/:id/reopen", async (req, reply) =>
    withIdempotency(req, reply, "POST /opportunities/:id/reopen", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zReopen.parse(req.body ?? {});
      ctx.require("opportunity.reopen");
      const { row } = await requireOpportunity(ctx, id, "edit");
      if (Number(row.version) !== Number(b.expected_version)) throw versionConflict(row);
      if (row.status === "open") throw new DomainError("CONFLICT", "Cơ hội đang mở", { context: { status: row.status } });
      const stages = await loadStages(ctx, [row.pipeline_id]);
      const openStages = stages.filter((s) => s.active && !s.is_won && !s.is_lost);
      let target = b.to_stage_id ? openStages.find((s) => s.id === b.to_stage_id) : undefined;
      if (b.to_stage_id && !target) throw new DomainError("VALIDATION_FAILED", "Giai đoạn mở lại không hợp lệ", { fieldErrors: { to_stage_id: "Không hợp lệ" } });
      if (!target) {
        const hist = await ctx.q<any>("SELECT to_stage_id FROM opportunity_stage_history WHERE opportunity_id = $1 ORDER BY changed_at DESC, id DESC", [id]);
        const sid = hist.map((h) => h.to_stage_id).find((s) => openStages.some((x) => x.id === s));
        target = openStages.find((s) => s.id === sid) ?? firstOpenStage(stages);
      }
      if (!target) throw new DomainError("CONFLICT", "Pipeline không còn giai đoạn mở để mở lại");
      const pl = (await ctx.q<{ require_next_action: boolean }>("SELECT require_next_action FROM pipelines WHERE id = $1", [row.pipeline_id]))[0];
      const nextAction = b.next_action ?? row.next_action ?? null;
      const nextDue = b.next_action_due_at ? new Date(b.next_action_due_at).toISOString() : iso(row.next_action_due_at);
      if (b.next_action_due_at && Date.parse(b.next_action_due_at) < ctx.now().getTime() - 60_000) throw new DomainError("VALIDATION_FAILED", "Hạn bước tiếp phải ở thời điểm sau hiện tại", { fieldErrors: { next_action_due_at: "Hạn đã qua" } });
      if (pl?.require_next_action && (!nextAction || !nextDue || Date.parse(nextDue) < ctx.now().getTime() - 60_000)) throw new DomainError("VALIDATION_FAILED", "Mở lại cần bước tiếp có hạn (sau hiện tại)", { fieldErrors: { next_action: "Bắt buộc", next_action_due_at: "Bắt buộc, sau hiện tại" } });
      const audience = await audienceOf(ctx, row);
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0];
        if (Number(cur.version) !== Number(b.expected_version) || cur.status === "open") throw versionConflict(cur);
        const facts = await opportunityFacts(q, { ...cur, next_action: nextAction, next_action_due_at: nextDue, won_evidence: null }, ctx.today());
        const missing = missingCriteria(target!.entry_criteria, facts);
        if (missing.length) throw new DomainError("STAGE_GATE_FAILED", `Chưa đủ điều kiện mở lại vào "${target!.name}": ${missing.map((m) => m.label).join("; ")}`, { context: { missing, stage_id: target!.id, stage_name: target!.name } });
        const last = (await q.query<any>("SELECT id, outcome FROM opportunity_closures WHERE opportunity_id = $1 AND outcome IN ('won','lost') ORDER BY closed_at DESC, opportunity_version DESC LIMIT 1", [id])).rows[0];
        const r = await q.query<any>(
          `UPDATE opportunities SET status = 'open', stage_id = $3, stage_entered_at = $4, agreed_amount = NULL, closed_at = NULL, close_reason_code = NULL, close_note = NULL, competitor = NULL, won_evidence = NULL,
                  next_action = $5, next_action_due_at = $6, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status <> 'open' RETURNING version`,
          [id, b.expected_version, target!.id, now, nextAction, nextDue]
        );
        if (!r.rows[0]) throw versionConflict((await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0]);
        const version = Number(r.rows[0].version);
        const closureId = newId("clo");
        await q.query("INSERT INTO opportunity_closures (id, tenant_id, opportunity_id, outcome, amount, currency, reason_code, note, competitor, evidence, opportunity_version, closed_by, closed_at) VALUES ($1,$2,$3,'reopened',NULL,$4,NULL,$5,NULL,$6,$7,$8,$9)", [closureId, ctx.tenant.id, id, cur.currency, b.reason, JSON.stringify({ reopened_closure_id: last?.id ?? null, previous_outcome: cur.status, previous_agreed_amount: money(cur.agreed_amount), to_stage_id: target!.id }), version, ctx.member.id, now]);
        await q.query("INSERT INTO opportunity_stage_history (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, amount, probability, changed_by, changed_at, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("osh"), ctx.tenant.id, id, cur.stage_id, target!.id, cur.amount, target!.probability, ctx.member.id, now, `Mở lại: ${b.reason}`]);
        await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityStageChanged", payload: { opportunity_id: id, from_stage_id: cur.stage_id, to_stage_id: target!.id, opportunity_version: version } });
        await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityReopened", payload: { opportunity_id: id, closure_id: closureId, reopened_closure_id: last?.id ?? null, previous_outcome: cur.status, opportunity_version: version, customer_id: cur.customer_id } });
        await ctx.audit(q, { action: "opportunity.reopen", object_type: "opportunity", object_id: id, summary: `Mở lại ${row.code} (trước đó ${cur.status === "won" ? "thắng" : "mất"}) về "${target!.name}"`, reason: b.reason, before: { status: cur.status, stage_id: cur.stage_id, agreed_amount: money(cur.agreed_amount), closure_id: last?.id ?? null }, after: { status: "open", stage_id: target!.id, closure_id: closureId } });
        if (cur.owner_id !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [cur.owner_id], kind: "opportunity.reopened", title: `Cơ hội ${row.code} đã được mở lại`, body: b.reason, link: `/opportunities/${id}`, object_type: "opportunity", object_id: id, actor_member_id: ctx.member.id, at: now, dedupe_key: `opportunity.reopened:${closureId}` });
        return { version, closureId, reopened: last?.id ?? null };
      });
      ctx.emit({ to: audience, type: "opportunity.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "open", stage_id: target.id, stage_name: target.name, version: out.version, closure_id: out.closureId, reopened_closure_id: out.reopened }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi bằng chứng thắng để trưởng nhóm duyệt (khi chưa có báo giá khách chấp nhận). Người duyệt quyết định qua /approvals/:id/decide (G5). */
  app.post("/api/v1/opportunities/:id/won-evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /opportunities/:id/won-evidence", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zEvidence.parse(req.body ?? {});
      ctx.require("opportunity.close");
      const { row } = await requireOpportunity(ctx, id, "edit");
      if (Number(row.version) !== Number(b.expected_version)) throw versionConflict(row);
      if (row.status !== "open") throw new DomainError("CONFLICT", "Cơ hội đã đóng", { context: { status: row.status } });
      if (row.won_evidence && row.won_evidence.approved_by) throw new DomainError("CONFLICT", "Cơ hội đã có bằng chứng thắng được duyệt");
      if (D(b.amount).lte(0)) throw new DomainError("VALIDATION_FAILED", "Giá trị phải lớn hơn 0", { fieldErrors: { amount: "Phải lớn hơn 0" } });
      const cust = (await ctx.q<{ display_name: string }>("SELECT display_name FROM customers WHERE id = $1", [row.customer_id]))[0];
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        await invalidatePendingApprovals(q, { object_type: "won_evidence", object_ids: [id] }, "Có yêu cầu bằng chứng thắng mới", now);
        const summary = { amount: dstr(b.amount), currency: row.currency, note: b.evidence_note, evidence_ref: b.evidence_ref ?? null, opportunity_code: row.code, customer_name: cust?.display_name ?? null };
        const aprId = await createApprovalRequest(q, actorOf(ctx), {
          object_type: "won_evidence", object_id: id, opportunity_id: id, entity_version: Number(row.version), content_hash: hashPayload(summary), tier: "team_lead",
          title: `Bằng chứng thắng ${row.code} · ${cust?.display_name ?? ""}`, summary, reason: b.evidence_note, team_id: row.team_id
        });
        const apr = (await q.query<{ approver_member_ids: string[] }>("SELECT approver_member_ids FROM approval_requests WHERE id = $1", [aprId])).rows[0];
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: apr?.approver_member_ids ?? [], kind: "approval.requested", title: `Duyệt bằng chứng thắng ${row.code}`, body: `${cust?.display_name ?? ""} · ${Number(b.amount).toLocaleString("vi-VN")} đ trước thuế`, link: `/approvals/${aprId}`, object_type: "approval_request", object_id: aprId, actor_member_id: ctx.member.id, at: now, priority: "high" });
        await ctx.audit(q, { action: "opportunity.won_evidence_request", object_type: "opportunity", object_id: id, summary: `Gửi bằng chứng thắng ${row.code} để duyệt`, reason: b.evidence_note, after: { approval_id: aprId, amount: dstr(b.amount) } });
        return { aprId, approvers: apr?.approver_member_ids ?? [] };
      });
      ctx.emit({ to: [...new Set([ctx.member.id, row.owner_id, ...out.approvers])], type: "approval.updated", data: { id: out.aprId } });
      ctx.emit({ to: [ctx.member.id, row.owner_id], type: "opportunity.updated", data: { id } });
      const ms = await membersLite(ctx, out.approvers);
      return { status: 201, body: { data: { approval_id: out.aprId, status: "pending", approvers: out.approvers.map((m) => liteOf(ms, m)).filter(Boolean) }, meta: ctx.meta() } };
    }, { required: true })
  );
}
