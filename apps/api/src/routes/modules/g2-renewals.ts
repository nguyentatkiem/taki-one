/**
 * G2 · Tái mua và gia hạn (M25): quyền lợi sắp hết hạn của khách đọc được, tín hiệu nhu cầu, lịch sử hỗ trợ,
 * sự cố đang mở chặn bán thêm theo chính sách CSKH, kiểm tra tránh liên hệ.
 * POST /renewals tạo cơ hội MỚI (createOpportunity) gắn original_opportunity_id + lý do; KHÔNG sửa cơ hội cũ,
 * không tăng giá trị giao dịch cũ, không tự gia hạn thanh toán.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CHANNEL_LABELS, DomainError, PURPOSE_LABELS } from "@taki/contracts";
import { addDays, daysBetween } from "@taki/domain";
import { dateStr, iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, lite, membersLite } from "../../lib/common";
import { customerVisibilitySql, opportunityAccess, opportunityVisibilitySql, requireCustomer, requireOpportunity } from "../../lib/access";
import { contactability, createOpportunity } from "../../lib/crm";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import { KIND_LABELS, qOf } from "./g2-shared";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/renewals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("customer.read");
    const f = z.object({ window_days: z.coerce.number().int().min(7).max(365).optional(), include_expired_days: z.coerce.number().int().min(0).max(180).optional(), owner: z.enum(["me", "all"]).optional() }).parse(req.query ?? {});
    const today = ctx.today();
    const windowDays = f.window_days ?? 90;
    const back = f.include_expired_days ?? 30;
    const params: unknown[] = [addDays(today, -back), addDays(today, windowDays)];
    const vis = customerVisibilitySql(ctx, "c", params);
    const ownerCond = f.owner === "me" ? ` AND c.owner_id = ${(params.push(ctx.member.id), `$${params.length}`)}` : "";
    const rows = await ctx.q(
      `SELECT e.*, pr.name AS product_name, c.id AS cid, c.code, c.display_name, c.kind, c.owner_id, c.contact_id AS primary_contact_id, c.account_id, c.lifecycle
       FROM customer_entitlements e JOIN customers c ON c.id = e.customer_id JOIN products pr ON pr.id = e.product_id
       WHERE c.merged_into_id IS NULL AND e.status IN ('active','expired') AND e.ends_on IS NOT NULL AND e.ends_on >= $1::date AND e.ends_on <= $2::date AND ${vis}${ownerCond}
       ORDER BY e.ends_on ASC`,
      params
    );
    const custIds = [...new Set(rows.map((r) => r.cid))];
    const cases = custIds.length ? await ctx.q("SELECT * FROM support_cases WHERE customer_id = ANY($1) ORDER BY opened_at DESC", [custIds]) : [];
    // Cơ hội gốc chỉ hiển thị khi đọc được; cơ hội tái mua đang mở (đọc được) để tránh tạo trùng
    const origIds = rows.map((r) => r.opportunity_id).filter(Boolean);
    const oParams: unknown[] = [origIds];
    const oVis = opportunityVisibilitySql(ctx, "o", oParams);
    const origs = origIds.length ? await ctx.q(`SELECT o.id, o.code, o.name, o.agreed_amount::text AS agreed_amount, o.currency, o.closed_at, o.owner_id, o.pipeline_id FROM opportunities o WHERE o.id = ANY($1) AND ${oVis}`, oParams) : [];
    const rParams: unknown[] = [origIds];
    const rVis = opportunityVisibilitySql(ctx, "o", rParams);
    const renewOpps = origIds.length ? await ctx.q(`SELECT o.id, o.code, o.original_opportunity_id, o.product_interest, o.status, o.amount::text AS amount FROM opportunities o WHERE o.original_opportunity_id = ANY($1) AND ${rVis}`, rParams) : [];
    const sParams: unknown[] = [custIds];
    const sVis = opportunityVisibilitySql(ctx, "o", sParams);
    const openOpps = custIds.length ? await ctx.q<{ customer_id: string; n: number }>(`SELECT o.customer_id, count(*)::int AS n FROM opportunities o WHERE o.customer_id = ANY($1) AND o.status = 'open' AND ${sVis} GROUP BY o.customer_id`, sParams) : [];
    const replies = custIds.length && ctx.has("inbox.read") ? await ctx.q<{ customer_id: string; at: Date }>("SELECT customer_id, max(last_inbound_at) AS at FROM inbox_threads WHERE customer_id = ANY($1) GROUP BY customer_id", [custIds]) : [];
    const members = await membersLite(ctx, rows.map((r) => r.owner_id));
    const qq = qOf(ctx);
    const items = [];
    for (const r of rows) {
      const endsOn = dateStr(r.ends_on)!;
      const daysLeft = daysBetween(today, endsOn);
      const cCases = cases.filter((x) => x.customer_id === r.cid);
      const openCases = cCases.filter((x) => x.status !== "resolved");
      const blocking = openCases.filter((x) => x.blocks_upsell);
      const orig = origs.find((o) => o.id === r.opportunity_id) ?? null;
      const renewal = renewOpps.find((o) => o.original_opportunity_id === r.opportunity_id && o.product_interest === r.product_id && o.status === "open") ?? null;
      const signals: { key: string; label: string; tone: string }[] = [];
      signals.push(daysLeft < 0 ? { key: "expired", label: `Quyền lợi đã hết hạn ${-daysLeft} ngày`, tone: "warning" } : { key: "expiring", label: `Quyền lợi hết hạn sau ${daysLeft} ngày`, tone: daysLeft <= 30 ? "warning" : "info" });
      const oc = openOpps.find((o) => o.customer_id === r.cid)?.n ?? 0;
      if (oc) signals.push({ key: "open_opportunity", label: `Đang có ${oc} cơ hội mở`, tone: "info" });
      const rep = replies.find((x) => x.customer_id === r.cid)?.at;
      if (rep && Date.parse(String(iso(rep))) >= ctx.now().getTime() - 14 * 86_400_000) signals.push({ key: "recent_reply", label: "Khách phản hồi trong 14 ngày qua", tone: "success" });
      if (r.lifecycle === "customer" && cCases.some((x) => x.status === "resolved")) signals.push({ key: "support_resolved", label: "Đã xử lý xong yêu cầu hỗ trợ gần nhất", tone: "success" });
      // Kiểm tra tránh liên hệ ngay tại thời điểm xem (gửi thật phải kiểm tra lại)
      const contactId = r.primary_contact_id ?? (r.account_id ? (await ctx.q<{ contact_id: string }>("SELECT contact_id FROM account_contacts WHERE account_id = $1 ORDER BY is_primary DESC, created_at LIMIT 1", [r.account_id]))[0]?.contact_id ?? null : null);
      const phone = await contactability(qq, { customer_id: r.cid, contact_id: contactId, channel: "phone", purpose: "care" });
      const emailMkt = await contactability(qq, { customer_id: r.cid, contact_id: contactId, channel: "email", purpose: "marketing" });
      let action: { key: string; label: string; disabled_reason: string | null };
      if (blocking.length) action = { key: "resolve_support", label: "Xử lý hỗ trợ trước", disabled_reason: `Sự cố ${blocking.map((b) => b.code).join(", ")} đang chặn bán thêm theo chính sách CSKH` };
      else if (renewal) action = { key: "check_existing", label: `Kiểm tra ${renewal.code}`, disabled_reason: "Đã có cơ hội tái mua đang mở cho quyền lợi này" };
      else if (!r.opportunity_id) action = { key: "no_origin", label: "Tạo cơ hội mới từ hồ sơ", disabled_reason: "Quyền lợi chưa gắn giao dịch gốc trong CRM; tạo cơ hội mới ở hồ sơ khách" };
      else if (!orig) action = { key: "no_access", label: "Không tạo được", disabled_reason: "Bạn không được xem giao dịch gốc" };
      else if (!phone.allowed && !emailMkt.allowed) action = { key: "do_not_contact", label: "Tránh liên hệ", disabled_reason: "Khách không cho phép liên hệ qua kênh có sẵn" };
      else action = { key: "create_renewal", label: "Tạo cơ hội tái mua", disabled_reason: null };
      items.push({
        id: r.id, customer: { id: r.cid, code: r.code, display_name: r.display_name, kind: r.kind, kind_label: KIND_LABELS[r.kind], owner: lite(members, r.owner_id), link: `/customers/${r.cid}` },
        product: { id: r.product_id, name: r.product_name }, benefits: r.benefits ?? [], starts_on: dateStr(r.starts_on), ends_on: endsOn, days_left: daysLeft, status: r.status, source_system: r.source_system,
        original_opportunity: orig ? { id: orig.id, code: orig.code, name: orig.name, agreed_amount: money(orig.agreed_amount), currency: orig.currency, closed_at: iso(orig.closed_at), link: `/opportunities/${orig.id}` } : null,
        original_hidden: Boolean(r.opportunity_id && !orig),
        renewal_opportunity: renewal ? { id: renewal.id, code: renewal.code, amount: money(renewal.amount), link: `/opportunities/${renewal.id}` } : null,
        signals,
        support: { open: openCases.map((x) => ({ id: x.id, code: x.code, subject: x.subject, severity: x.severity, status: x.status, blocks_upsell: x.blocks_upsell, opened_at: iso(x.opened_at) })), resolved_count: cCases.length - openCases.length, blocked: blocking.length > 0, state: blocking.length ? "blocked" : openCases.length ? "supporting" : "stable" },
        contact_check: { contact_id: contactId, phone_care: { allowed: phone.allowed, reason: phone.reason, consent_status: phone.consent_status }, email_marketing: { allowed: emailMkt.allowed, reason: emailMkt.reason, consent_status: emailMkt.consent_status } },
        action
      });
    }
    const summary = { total: items.length, blocked: items.filter((i) => i.support.blocked).length, ready: items.filter((i) => i.action.key === "create_renewal").length, with_renewal: items.filter((i) => i.renewal_opportunity).length, expired: items.filter((i) => i.days_left < 0).length };
    return sendOk(reply, { items, summary, window: { from: addDays(today, -back), to: addDays(today, windowDays), today } }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "renewals-v1", warnings: ["Quyền lợi đọc từ hệ thống đào tạo/vận hành (mô phỏng); kiểm tra quyền liên hệ là tại thời điểm xem"] }));
  });

  /** Tạo cơ hội tái mua/gia hạn: cơ hội MỚI gắn cơ hội gốc; kiểm tra danh sách chặn + sự cố hỗ trợ chặn bán thêm. */
  app.post("/api/v1/renewals", async (req, reply) =>
    withIdempotency(req, reply, "POST /renewals", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        original_opportunity_id: z.string().max(80), product_id: z.string().max(80), reason: z.string().trim().min(5).max(500),
        amount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, "Số tiền dạng thập phân").nullable().optional(), next_action: z.string().trim().min(3).max(300), next_action_due_at: z.string().datetime({ offset: true }),
        expected_close_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), owner_id: z.string().max(80).optional(), contact_id: z.string().max(80).nullable().optional(),
        contact_channel: z.enum(["phone", "sms", "email", "zalo", "messenger"]).optional(), contact_purpose: z.enum(["care", "marketing", "transactional"]).optional(), allow_parallel: z.boolean().optional()
      }).parse(req.body ?? {});
      ctx.require("opportunity.edit");
      const { row: orig } = await requireOpportunity(ctx, body.original_opportunity_id, "read");
      const { row: cust } = await requireCustomer(ctx, orig.customer_id, "edit");
      if (orig.status !== "won") throw new DomainError("VALIDATION_FAILED", "Chỉ tạo tái mua từ giao dịch đã thắng", { fieldErrors: { original_opportunity_id: "Giao dịch gốc chưa thắng" } });
      const product = (await ctx.q<{ id: string; name: string; active: boolean; price: string | null; currency: string | null }>("SELECT p.id, p.name, p.active, pp.price::text AS price, pp.currency FROM products p LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.status = 'active' WHERE p.id = $1", [body.product_id]))[0];
      if (!product || !product.active) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không tồn tại hoặc đã ngừng bán", { fieldErrors: { product_id: "Không hợp lệ" } });
      // Sự cố hỗ trợ chưa xử lý có cờ chặn bán thêm (chính sách CSKH)
      const blocking = await ctx.q("SELECT id, code, subject, severity FROM support_cases WHERE customer_id = $1 AND blocks_upsell AND status <> 'resolved'", [cust.id]);
      if (blocking.length) throw new DomainError("CONFLICT", `Khách đang có sự cố hỗ trợ chưa xử lý (${blocking.map((b) => b.code).join(", ")}) chặn bán thêm theo chính sách CSKH. Xử lý hỗ trợ trước.`, { context: { blocking_cases: blocking } });
      // Tránh liên hệ: kiểm tra danh sách chặn + quyền liên hệ cho kênh/mục đích dự kiến
      const contactId = body.contact_id ?? orig.contact_id ?? cust.contact_id ?? null;
      const channel = body.contact_channel ?? "phone";
      const purpose = body.contact_purpose ?? "care";
      const check = await contactability(qOf(ctx), { customer_id: cust.id, contact_id: contactId, channel, purpose });
      if (!check.allowed) throw new DomainError("CONTACT_SUPPRESSED", `Không lập việc liên hệ ${CHANNEL_LABELS[channel]} · ${PURPOSE_LABELS[purpose]}: ${check.reason}`, { context: { channel, purpose, consent_status: check.consent_status, suppressed: check.suppressed } });
      // Không tạo trùng cơ hội tái mua đang mở cho cùng giao dịch gốc + sản phẩm (trừ khi xác nhận nhu cầu song song)
      const dup = (await ctx.q<{ id: string; code: string }>("SELECT id, code FROM opportunities WHERE original_opportunity_id = $1 AND product_interest = $2 AND status = 'open'", [orig.id, product.id]))[0];
      if (dup && !body.allow_parallel) {
        const visible = (await opportunityAccess(ctx, dup.id)).access !== "none";
        throw new DomainError("CONFLICT", visible ? `Đã có cơ hội tái mua đang mở ${dup.code} cho giao dịch gốc này` : "Đã có cơ hội tái mua đang mở cho giao dịch gốc này", { context: visible ? { existing_opportunity_id: dup.id, code: dup.code } : {} });
      }
      const ownerId = body.owner_id ?? ctx.member.id;
      if (ownerId !== ctx.member.id && ctx.scope !== "team" && ctx.scope !== "tenant") throw new DomainError("SCOPE_DENIED", "Chỉ trưởng nhóm hoặc giám đốc giao cơ hội cho người khác");
      const amount = body.amount ?? product.price ?? null;
      const now = ctx.nowIso();
      const before = { version: orig.version, amount: money(orig.amount), agreed_amount: money(orig.agreed_amount), status: orig.status };
      const created = await ctx.tx(async (q) => {
        const o = await createOpportunity(q, actorOf(ctx), {
          customer_id: cust.id, contact_id: contactId, account_id: orig.account_id ?? cust.account_id ?? null, pipeline_id: orig.pipeline_id, owner_id: ownerId, team_id: null,
          name: `Tái mua · ${product.name}`, product_interest: product.id, need: body.reason, amount, currency: product.currency ?? orig.currency ?? "VND", expected_close_date: body.expected_close_date ?? null,
          next_action: body.next_action, next_action_due_at: body.next_action_due_at, original_opportunity_id: orig.id, renewal_reason: body.reason
        });
        await ctx.audit(q, { action: "renewal.create", object_type: "opportunity", object_id: o.id, summary: `Tạo cơ hội tái mua ${o.code} từ giao dịch gốc ${orig.code} (không sửa giao dịch gốc)`, reason: body.reason, after: { original_opportunity_id: orig.id, product_id: product.id, amount, contact_check: { channel, purpose, consent_status: check.consent_status } } });
        if (ownerId !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [ownerId], kind: "opportunity.assigned", title: `Cơ hội tái mua ${o.code} được giao cho bạn`, body: `${cust.display_name} · ${product.name}`, link: `/opportunities/${o.id}`, object_type: "opportunity", object_id: o.id, actor_member_id: ctx.member.id, at: now });
        return o;
      });
      ctx.emit({ to: [...new Set([ownerId, ctx.member.id, cust.owner_id])], type: "opportunity.updated", data: { id: created.id } });
      ctx.emit({ to: [...new Set([ownerId, ctx.member.id, cust.owner_id])], type: "customer.updated", data: { id: cust.id } });
      return { status: 201, body: { data: { opportunity_id: created.id, code: created.code, stage_id: created.stage_id, original_opportunity_id: orig.id, original_unchanged: before, amount, currency: product.currency ?? "VND", link: `/opportunities/${created.id}`, contact_check: { channel, purpose, allowed: true, consent_status: check.consent_status } }, meta: ctx.meta({ warnings: check.consent_status === "unknown" ? ["Chưa có xác nhận đồng ý cho kênh này; kiểm tra lại trước khi liên hệ"] : [] }) } };
    }, { required: true })
  );
}
