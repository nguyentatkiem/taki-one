/**
 * G3 · Cổng đối tác (M36): lead và đơn được ghi nhận cho CHÍNH đối tác của phiên (partner_id lấy từ phiên, không từ URL/body).
 *  GET  /portal/referrals           lead đã gửi (chỉ kết quả công bố) + đơn ghi nhận cho mình (mã khách che KH-***01, thu, hoa hồng)
 *  GET  /portal/referrals/options   membership của mình dùng được + gợi ý nhu cầu/kênh
 *  POST /portal/referrals           gửi lead: máy chủ hash liên hệ, tra trùng; CHỈ trả receivable / needs_check / ineligible (AC14)
 *  GET  /portal/orders/:id          đơn của mình; đơn của người khác hoặc không tồn tại → 404 nhất quán + nhật ký từ chối (AC02)
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ATTRIBUTION_RULE, ATTRIBUTION_STATE, DomainError, LEDGER_TYPE } from "@taki/contracts";
import { newId } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { auditDenied, portalPartner } from "../../lib/access";
import { withIdempotency } from "../../lib/idempotency";
import { assertMembershipUsable, membershipBlocker, type MembershipRow } from "../../lib/membership";
import { notify } from "../../lib/notify";
import { createReferral } from "../../lib/g3-lead";
import { collectionStatus, commissionStatus, groupOrders, lineViews } from "../../lib/g3-orders";
import type { ServerDeps } from "../../server";
import { publicResultLabel, publicResultMessage, readCtx } from "./g3-common";
import { referralSuggestions, validateReferralFields, zReferralFields } from "./g3-leads";

const zPortalReferral = z.strictObject({ membership_id: z.string().trim().max(80).optional(), ...zReferralFields });

/** Giới hạn gửi lead mỗi giờ cho một thành viên cổng (chống dò khách qua tra trùng). */
const PORTAL_LEADS_PER_HOUR = 20;

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/portal/referrals/options", async (req, reply) => {
    const ctx = req.ctx;
    const me = portalPartner(ctx);
    const rows = await ctx.q<MembershipRow & { program_code: string; program_name: string }>("SELECT m.id, m.code, m.partner_id, m.program_id, m.state, m.agreement_code, m.agreement_version_required, m.agreement_version_accepted, m.valid_from::text, m.valid_to::text, p.status AS partner_status, m.version, pr.code AS program_code, pr.name AS program_name FROM partner_memberships m JOIN partners p ON p.id = m.partner_id JOIN programs pr ON pr.id = m.program_id WHERE m.partner_id = $1 ORDER BY pr.code", [me.id]);
    const memberships = rows.map((m) => {
      const b = membershipBlocker(m, ctx.nowIso());
      return { id: m.id, code: m.code, program: { code: m.program_code, name: m.program_name }, usable: !b, blocker: b ? { code: b.code, message: b.message } : null };
    });
    const s = await referralSuggestions(ctx);
    return sendOk(reply, { memberships, need_options: s.need_options.filter((n) => n.length <= 80), channel_options: s.channel_options }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/portal/referrals", async (req, reply) => {
    const ctx = req.ctx;
    const me = portalPartner(ctx);
    const leads = await ctx.q<{ code: string; customer_code: string; need: string | null; channel: string | null; public_result: string; state: string; protected_until: Date | null; occurred_at: Date; received_at: Date }>("SELECT code, customer_code, need, channel, public_result, state, protected_until, occurred_at, received_at FROM referrals WHERE partner_id = $1 ORDER BY occurred_at DESC, code DESC", [me.id]);
    const lines = await lineViews(readCtx(ctx), "ol.partner_id = $1", [me.id]);
    const orders = groupOrders(lines).sort((a, b) => a.order_id.localeCompare(b.order_id));
    return sendOk(reply, {
      leads: leads.map((l) => ({
        code: l.code,
        customer_code: l.customer_code,
        need: l.need,
        channel: l.channel,
        public_result: l.public_result,
        public_result_label: publicResultLabel(l.public_result),
        // Chỉ công bố hạn bảo vệ khi lead đã được tiếp nhận (quy tắc chương trình), không công bố lý do nội bộ
        protected_until: l.state === "accepted" ? iso(l.protected_until) : null,
        occurred_at: iso(l.occurred_at),
        received_at: iso(l.received_at)
      })),
      orders: orders.map((o) => ({
        order_id: o.order_id,
        customer_code: o.customer_code,
        confirmed_at: o.confirmed_at,
        order_status: o.order_status,
        eligible: o.eligible,
        collected: o.collected,
        refunded: o.refunded,
        collection_status: collectionStatus(o),
        commission: o.commission,
        commission_status: commissionStatus(o),
        attribution_label: o.lines.length === 1 ? o.lines[0].attribution.state_label : "Theo từng dòng"
      })),
      note: "Thông tin khách được che. Cần hỗ trợ thì mở yêu cầu gắn mã đơn."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/portal/referrals", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/referrals", async () => {
      const ctx = req.ctx;
      const me = portalPartner(ctx);
      const body = zPortalReferral.parse(req.body ?? {});
      const own = await ctx.q<{ id: string; state: string }>("SELECT id, state FROM partner_memberships WHERE partner_id = $1 AND ($2::text IS NULL OR id = $2 OR code = $2) ORDER BY (state = 'active') DESC, created_at", [me.id, body.membership_id ?? null]);
      if (!own.length) {
        if (body.membership_id) await auditDenied(ctx, "membership", body.membership_id, "Đối tác gửi lead với membership không thuộc mình");
        throw new DomainError("NOT_FOUND", "Không tìm thấy membership trong phạm vi của bạn");
      }
      const { contact } = validateReferralFields(body, { allowCustomerRef: false });
      const now = ctx.nowIso();
      const recent = Number((await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM referrals WHERE created_by = $1 AND received_at > $2", [ctx.member.id, new Date(Date.parse(now) - 3_600_000).toISOString()]))[0]?.n ?? 0);
      if (recent >= PORTAL_LEADS_PER_HOUR) throw new DomainError("RATE_LIMITED", "Bạn đã gửi nhiều lead trong một giờ; vui lòng thử lại sau");
      const created = await ctx.tx(async (q) => {
        const m = await assertMembershipUsable(q, own[0].id, now, me.id);
        const c = await createReferral(q, { tenantId: ctx.tenant.id, actorId: ctx.member.id, via: "portal", partnerId: me.id, membershipId: m.id, customerRef: null, contact, customerName: body.customer_name || null, need: body.need!, channel: body.channel!, evidenceRef: body.evidence_ref!, consentRef: `CONSENT-PORTAL-${newId("cs").slice(-10)}`, note: body.note || null, occurredAt: now, at: now });
        // Nhật ký: không ghi liên hệ hay tên khách; chỉ mã lead và kết quả công bố
        await ctx.audit(q, { action: "referral.create", object_type: "referral", object_id: c.id, summary: `Đối tác gửi lead ${c.code} (kết quả ${c.public_result})`, after: { code: c.code, public_result: c.public_result } });
        await ctx.outbox(q, { aggregate_type: "referral", aggregate_id: c.id, aggregate_version: 1, type: "ReferralSubmitted", payload: { id: c.id, version: 1 } });
        if (c.lead_case?.created) await ctx.outbox(q, { aggregate_type: "lead_case", aggregate_id: c.lead_case.id, type: "LeadCaseOpened", payload: { id: c.lead_case.id, version: 1 } });
        const owner = (await q.query<{ owner_member_id: string | null }>("SELECT owner_member_id FROM partners WHERE id = $1", [me.id])).rows[0]?.owner_member_id;
        if (owner) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner], category: "lead", kind: "lead.portal_submitted", title: `${me.code} gửi lead ${c.code}`, link: `/leads?q=${encodeURIComponent(c.code)}`, object_type: "referral", object_id: c.id, actor_member_id: ctx.member.id, at: now });
        return c;
      });
      ctx.emit({ to: "tenant", type: "lead.updated", data: { id: created.id } });
      // AC14: chỉ kết quả tiếp nhận; KHÔNG trả sales owner, tham chiếu CRM, tên/hồ sơ khách, lead trùng hay hồ sơ tranh chấp
      return {
        status: 202,
        body: {
          data: { code: created.code, customer_code: created.customer_code, public_result: created.public_result, public_result_label: publicResultLabel(created.public_result), message: publicResultMessage(created.public_result), received_at: now },
          meta: ctx.meta({ as_of: now })
        }
      };
    }, { required: true })
  );

  app.get("/api/v1/portal/orders/:id", async (req, reply) => {
    const ctx = req.ctx;
    const me = portalPartner(ctx);
    const { id } = req.params as { id: string };
    const lines = await lineViews(readCtx(ctx), "(ol.order_id = $1 OR ol.id = $1) AND ol.partner_id = $2", [id, me.id]);
    if (!lines.length) {
      await auditDenied(ctx, "order", id, "Đối tác mở đơn không ghi nhận cho mình");
      throw new DomainError("NOT_FOUND");
    }
    const [o] = groupOrders(lines);
    const ids = lines.map((l) => l.line_id);
    const receipts = await ctx.q<{ payment_ref: string; amount: string; reconciled_at: Date }>("SELECT payment_ref, amount_minor::text AS amount, reconciled_at FROM receipt_allocations WHERE order_line_id = ANY($1::text[]) ORDER BY reconciled_at", [ids]);
    const refunds = await ctx.q<{ refund_ref: string; amount: string; confirmed_at: Date }>("SELECT refund_ref, amount_minor::text AS amount, confirmed_at FROM refund_allocations WHERE order_line_id = ANY($1::text[]) ORDER BY confirmed_at", [ids]);
    const entries = await ctx.q<{ code: string; type: string; amount: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null; occurred_at: Date }>("SELECT code, type, amount_minor::text AS amount, from_bucket, to_bucket, source_ref, occurred_at FROM commission_entries WHERE order_line_id = ANY($1::text[]) AND partner_id = $2 ORDER BY occurred_at, code", [ids, me.id]);
    const l0 = lines[0];
    return sendOk(reply, {
      order_id: o.order_id,
      customer_code: o.customer_code,
      confirmed_at: o.confirmed_at,
      order_status: o.order_status,
      eligible: o.eligible,
      collected: o.collected,
      refunded: o.refunded,
      collection_status: collectionStatus(o),
      commission: o.commission,
      commission_status: commissionStatus(o),
      attribution: { state: l0.attribution.state, state_label: ATTRIBUTION_STATE[l0.attribution.state]?.label ?? l0.attribution.state, rule_label: l0.attribution.rule ? ATTRIBUTION_RULE[l0.attribution.rule]?.label ?? l0.attribution.rule : null, policy_label: l0.policy?.label ?? null, rate_bps: l0.rate_bps, decided_at: l0.attribution.decided_at },
      maturity: { service_eligible: l0.service_eligible, hold_until: l0.hold_until, note: l0.maturity_note },
      lines: lines.map((l) => ({ line_id: l.line_id, product_name: l.product_name, eligible: l.eligible, collected: l.collected, refunded: l.refunded, commission: l.commission })),
      receipts: receipts.map((r) => ({ ...r, reconciled_at: iso(r.reconciled_at) })),
      refunds: refunds.map((r) => ({ ...r, confirmed_at: iso(r.confirmed_at) })),
      entries: entries.map((e) => ({ ...e, type_label: LEDGER_TYPE[e.type]?.label ?? e.type, occurred_at: iso(e.occurred_at) })),
      note: "Thông tin khách được che. Cần hỗ trợ thì mở yêu cầu gắn mã đơn."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });
}
