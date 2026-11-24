/**
 * G4 · Cổng đối tác: Hoa hồng của tôi (M37) và Xác nhận bảng kê (M38). Đối tác lấy từ PHIÊN (portalPartner), không từ URL/body.
 *  GET  /api/v1/portal/commission              bucket loại trừ nhau: net = Đang giữ + Khả dụng + Reserved + Đã chi − Phải thu hồi (cùng nguồn partner_balances)
 *  GET  /api/v1/portal/commission/lines/:id    nguồn tính một dòng của mình (đã che khách); dòng không thuộc mình → 404 + audit
 *  GET  /api/v1/portal/statements, /:id        bảng kê của mình (cả bản nháp để xem, chưa phản hồi được)
 *  POST /api/v1/portal/statements/:id/responses  StatementResponse {decision accept|dispute, expected_hash, evidence_refs}: chỉ bản issued,
 *       đúng hash (lệch → 409), cần online (không xếp hàng gửi sau), ghi phản hồi bất biến + audit + outbox cùng transaction.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zEvidenceRefs } from "@taki/contracts";
import { assertTransition, detectPromptInjection, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import { sendOk } from "../../http";
import { portalPartner, requireLine } from "../../lib/access";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { partnerBalances } from "../../lib/ledger";
import { isoOf, lineCalculation, maskCalcForPartner, statementView } from "../../lib/g4-calc";
import { STATEMENT_LABEL, loadStatement, statementDetail } from "./g4-statements";

const zStatementResponse = z.strictObject({ decision: z.enum(["accept", "dispute"]), expected_hash: z.string().trim().min(1).max(100), evidence_refs: zEvidenceRefs });

export async function registerPortal(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/portal/commission", async (req, reply) => {
    const ctx = req.ctx;
    const p = portalPartner(ctx);
    const at = ctx.nowIso();
    const r = await ctx.tx(async (q) => {
      const bal = (await partnerBalances(q, [p.id]))[p.id] ?? null;
      const lineIds = (await q.query<{ id: string }>("SELECT id FROM order_lines WHERE partner_id = $1 ORDER BY confirmed_at DESC, id", [p.id])).rows.map((x) => x.id);
      const lines = [];
      for (const id of lineIds) {
        const c = await lineCalculation(q, id, at);
        if (c) lines.push(c);
      }
      const recoverables = (await q.query("SELECT r.code, r.refund_ref, r.amount_minor::text amount_minor, r.treatment, r.state, r.note, r.created_at, ol.order_id FROM recoverables r LEFT JOIN order_lines ol ON ol.id = r.order_line_id WHERE r.partner_id = $1 ORDER BY r.created_at DESC", [p.id])).rows;
      return { bal, lines, recoverables };
    });
    const z0 = "0";
    const b = r.bal ?? { holding: z0, available: z0, reserved: z0, paid: z0, recoverable: z0, gross_earned: z0, reversed: z0, recovered: z0, net_earned: z0 };
    const net = BigInt(b.holding) + BigInt(b.available) + BigInt(b.reserved) + BigInt(b.paid) - BigInt(b.recoverable);
    const earned = r.lines.filter((l) => BigInt(l.recorded_minor) !== 0n || l.entries.length);
    const pending = r.lines.filter((l) => l.blocking && l.blocking.code !== "cancelled" && BigInt(l.collected_minor) > 0n);
    const summary = (l: (typeof r.lines)[number]) => ({ order_id: l.order_id, line_id: l.line_id, customer_code: l.customer_code, product_name: l.product_name, confirmed_at: l.confirmed_at, collected_minor: l.collected_minor, refunded_minor: l.refunded_minor, rate_bps: l.rate_bps, policy: l.policy ? `${l.policy.code} v${l.policy.version}` : null, target_minor: l.target_minor, recorded_minor: l.recorded_minor, balances: l.balances, state: l.state, blocking: l.blocking ? l.blocking.label : null, maturity_reason: l.maturity.reason });
    return sendOk(
      reply,
      {
        partner: { code: p.code, name: p.name },
        currency: "VND",
        net_minor: net.toString(),
        holding_minor: b.holding,
        available_minor: b.available,
        reserved_minor: b.reserved,
        paid_minor: b.paid,
        recoverable_minor: b.recoverable,
        gross_earned_minor: b.gross_earned,
        reversed_minor: b.reversed,
        recovered_minor: b.recovered,
        identity_ok: net === BigInt(b.net_earned),
        lines: earned.map(summary),
        pending_lines: pending.map(summary),
        recoverables: r.recoverables.map((x: any) => ({ ...x, created_at: isoOf(x.created_at) })),
        as_of: at
      },
      ctx.meta({ as_of: at, freshness: "fresh", completeness: pending.length ? "partial" : "complete", warnings: pending.length ? [`${pending.length} đơn đã thu nhưng chưa đủ điều kiện ghi nhận (không cộng vào số trên)`] : [] })
    );
  });

  app.get("/api/v1/portal/commission/lines/:id", async (req, reply) => {
    const ctx = req.ctx;
    portalPartner(ctx);
    const { id } = req.params as { id: string };
    const row = await requireLine(ctx, id);
    const calc = await ctx.tx((q) => lineCalculation(q, row.id, ctx.nowIso()));
    if (!calc) throw new DomainError("NOT_FOUND");
    return sendOk(reply, maskCalcForPartner(calc), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: calc.blocking ? "partial" : "complete", definition_version: calc.policy ? `${calc.policy.code}/v${calc.policy.version}` : null }));
  });

  app.get("/api/v1/portal/statements", async (req, reply) => {
    const ctx = req.ctx;
    const p = portalPartner(ctx);
    const rows = await ctx.q("SELECT s.*, s.opening_minor::text opening_minor FROM statements s WHERE s.partner_id = $1 ORDER BY s.period_code DESC, s.created_at DESC, s.code DESC", [p.id]);
    const items = await ctx.tx(async (q) => {
      const out = [];
      for (const s of rows as any[]) {
        const v = await statementView(q, s);
        out.push({ id: s.id, code: s.code, period_code: s.period_code, revision: Number(s.revision), state: s.state, state_label: STATEMENT_LABEL[s.state] ?? s.state, content_hash: s.content_hash, issued_at: isoOf(s.issued_at), responded_at: isoOf(s.responded_at), response: s.response ?? null, totals: v.totals, closing: v.closing, pending_count: v.pending_items.length, can_respond: s.state === "issued" });
      }
      return out;
    });
    const current = items.find((i) => i.state !== "superseded") ?? null;
    return sendOk(reply, { items, current_id: current?.id ?? null }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/portal/statements/:id", async (req, reply) => {
    const ctx = req.ctx;
    portalPartner(ctx);
    const { id } = req.params as { id: string };
    const s = await loadStatement(ctx, id);
    const d = await statementDetail(ctx, s, { portal: true });
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: d.pending_items.length ? "partial" : "complete", version: d.version }));
  });

  app.post("/api/v1/portal/statements/:id/responses", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /portal/statements/:id/responses",
      async () => {
        const ctx = req.ctx;
        const p = portalPartner(ctx);
        const { id } = req.params as { id: string };
        const body = zStatementResponse.parse(req.body ?? {});
        const s = await loadStatement(ctx, id);
        if (s.state === "draft") throw new DomainError("GATE_FAILED", "Bảng kê chưa phát hành để xác nhận. Khi phát hành, quyết định gắn đúng phiên bản.");
        if (s.state !== "issued") throw new DomainError("CONFLICT", `Bảng kê đang ở trạng thái "${STATEMENT_LABEL[s.state] ?? s.state}"; không nhận phản hồi mới`);
        if (body.expected_hash !== s.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Bảng kê đã đổi so với bản bạn đang xem. Tải lại và xem bản mới trước khi quyết định.", { context: { current_hash: s.content_hash } });
        if (body.decision === "dispute" && !body.evidence_refs.length) throw new DomainError("VALIDATION_FAILED", "Khiếu nại cần nêu dòng hoặc bằng chứng", { fieldErrors: { evidence_refs: "Nêu ít nhất một dòng/bằng chứng" } });
        const flagged = body.evidence_refs.some((x) => detectPromptInjection(x).length > 0);
        const to = body.decision === "accept" ? "accepted" : "disputed";
        assertTransition("statement", s.state, to);
        const at = ctx.nowIso();
        const staff = [s.prepared_by].filter((x: string | null) => x && !String(x).startsWith("system"));
        await ctx.tx(async (q) => {
          const u = await q.query("UPDATE statements SET state = $2, response = $3, responded_at = $4, version = version + 1 WHERE id = $1 AND version = $5 AND state = 'issued' AND content_hash = $6 RETURNING version", [s.id, to, body.decision, at, s.version, body.expected_hash]);
          if (!u.rows.length) throw new DomainError("CONTENT_HASH_MISMATCH", "Bảng kê vừa thay đổi. Tải lại và xem bản mới trước khi quyết định.");
          await q.query("INSERT INTO statement_responses (id, tenant_id, statement_id, decision, content_hash, evidence_refs, actor_id, online, responded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8)", [newId("srs"), ctx.tenant.id, s.id, body.decision, body.expected_hash, body.evidence_refs, ctx.member.id, at]);
          await ctx.audit(q, { action: `statement.${body.decision}`, object_type: "statement", object_id: s.id, summary: `${p.code} ${body.decision === "accept" ? "xác nhận" : "khiếu nại"} bảng kê ${s.code} revision ${s.revision}${flagged ? " (tham chiếu có dấu hiệu chỉ dẫn lạ, chỉ lưu như dữ liệu)" : ""}`, after: { hash: body.expected_hash, evidence: body.evidence_refs.length } });
          await ctx.outbox(q, { aggregate_type: "statement", aggregate_id: s.id, aggregate_version: Number(s.revision), type: "StatementResponded", payload: { id: s.id, code: s.code, revision: Number(s.revision), decision: body.decision, content_hash: body.expected_hash } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: staff, category: "statement", kind: `statement.${body.decision}`, title: `${p.code} ${body.decision === "accept" ? "đã xác nhận" : "khiếu nại"} bảng kê ${s.code}`, link: `/statements/${s.code}`, object_type: "statement", object_id: s.id, actor_member_id: ctx.member.id, dedupe_key: `statement.${body.decision}:${s.id}:${s.revision}`, at });
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id: s.id } });
        return { status: 200, body: { data: { id: s.id, code: s.code, state: to, revision: Number(s.revision), content_hash: s.content_hash, decision: body.decision, responded_at: at, as_of: at, correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );
}
