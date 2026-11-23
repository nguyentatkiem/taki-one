/**
 * M19 Danh mục sản phẩm và bảng giá. CRM ĐỌC danh mục chuẩn (catalog_source); đề xuất cập nhật giá đi qua phê duyệt "price_change".
 * Duyệt xong tạo phiên bản giá mới (scheduled/active) trong bản sao danh mục mô phỏng; báo giá đã soạn/phát hành giữ snapshot giá,
 * không đổi ngầm.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zDate, zMoney, zReason } from "@taki/contracts";
import { dstr, localParts, newId } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";
import { createApprovalRequest, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { actorOf, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { dateStr, iso, money, sendOk } from "../../http";
import type { ServerDeps } from "../../server";
import { activePolicy, allPrices, approvalDto, ctxQ, priceChangeHash, TIER_LABELS } from "./g5-shared";

const PCR_STATUS: Record<string, string> = { pending: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", withdrawn: "Đã rút" };

function pcrDto(r: Record<string, any>) {
  return {
    id: r.id as string,
    product_id: r.product_id as string,
    proposed_price: money(r.proposed_price),
    currency: r.currency as string,
    effective_from: dateStr(r.effective_from),
    reason: r.reason as string,
    status: r.status as string,
    status_label: PCR_STATUS[r.status] ?? r.status,
    requested_by: r.requested_by as string,
    requested_at: iso(r.requested_at),
    decided_by: r.decided_by ?? null,
    decided_at: iso(r.decided_at),
    decision_reason: r.decision_reason ?? null,
    approval_id: r.approval_id ?? null,
    version: Number(r.version)
  };
}

/** Phê duyệt đề xuất giá: chỉ hợp lệ khi đề xuất còn chờ, đúng phiên bản và đúng nội dung đã gửi. */
registerApprovalHandler("price_change", {
  async check(q, req: ApprovalRow) {
    const p = (await q.query("SELECT id, product_id, proposed_price::text AS proposed_price, currency, effective_from::text AS effective_from, status, version FROM price_change_requests WHERE id = $1", [req.object_id])).rows[0];
    if (!p || p.status !== "pending" || Number(p.version) !== Number(req.entity_version) || priceChangeHash({ product_id: p.product_id, proposed_price: p.proposed_price, currency: p.currency, effective_from: String(p.effective_from).slice(0, 10) }) !== req.content_hash) {
      throw new DomainError("APPROVAL_STALE", "Đề xuất giá đã thay đổi hoặc đã được xử lý; tải lại trước khi quyết định");
    }
  },
  async author(q, req) {
    return (await q.query<{ requested_by: string }>("SELECT requested_by FROM price_change_requests WHERE id = $1", [req.object_id])).rows[0]?.requested_by ?? null;
  },
  async apply(q, req, decision, actor) {
    const p = (await q.query("SELECT id, product_id, proposed_price::text AS proposed_price, currency, effective_from::text AS effective_from FROM price_change_requests WHERE id = $1", [req.object_id])).rows[0];
    const status = decision === "approved" ? "approved" : "rejected";
    const reason = decision === "changes_requested" ? `Yêu cầu sửa: ${actor.reason ?? ""}`.trim() : actor.reason;
    await q.query("UPDATE price_change_requests SET status = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1 AND status = 'pending'", [req.object_id, status, actor.member_id, actor.now, reason]);
    if (decision !== "approved") return;
    const tz = (await q.query<{ timezone: string }>("SELECT timezone FROM tenants WHERE id = $1", [req.tenant_id])).rows[0]?.timezone ?? "Asia/Ho_Chi_Minh";
    const today = localParts(new Date(actor.now), tz).date;
    const from = String(p.effective_from).slice(0, 10);
    const cur = (await q.query("SELECT price_version, tax_state, tax_rate::text AS tax_rate, tax_note FROM product_prices WHERE product_id = $1 ORDER BY price_version DESC LIMIT 1", [p.product_id])).rows[0];
    const nextVersion = Number(cur?.price_version ?? 0) + 1;
    const active = from <= today;
    if (active) await q.query("UPDATE product_prices SET status = 'retired', effective_to = $2 WHERE product_id = $1 AND status = 'active'", [p.product_id, from]);
    await q.query(
      "INSERT INTO product_prices (id, tenant_id, product_id, price_version, price, currency, tax_state, tax_rate, tax_note, effective_from, effective_to, status, approved_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,$12,$13)",
      [newId("pp"), req.tenant_id, p.product_id, nextVersion, p.proposed_price, p.currency, cur?.tax_state ?? "not_configured", cur?.tax_rate ?? null, cur?.tax_note ?? null, from, active ? "active" : "scheduled", actor.member_id, actor.now]
    );
    await writeOutbox(q, { tenant_id: req.tenant_id, aggregate_type: "product", aggregate_id: p.product_id, aggregate_version: nextVersion, type: "PriceVersionApproved", payload: { product_id: p.product_id, price_version: nextVersion, price_change_request_id: req.object_id }, correlation_id: actor.trace_id, actor_ref: actor.member_id, at: actor.now });
  },
  link(req) {
    return `/products?product=${encodeURIComponent(String((req as any).summary?.product_id ?? ""))}`;
  }
});

export async function registerProducts(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh mục + phiên bản giá + đề xuất giá + chính sách giảm giá đang dùng (chỉ đọc). */
  app.get("/api/v1/products", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.read");
    const today = ctx.today();
    const products = await ctx.q("SELECT id, sku, name, kind, segment, description, benefits, unit, duration_months, sale_conditions, active, catalog_source, catalog_ref, catalog_synced_at, version FROM products ORDER BY active DESC, name");
    const prices = await allPrices(ctxQ(ctx));
    const pcrs = await ctx.q("SELECT p.*, (SELECT ar.id FROM approval_requests ar WHERE ar.object_type = 'price_change' AND ar.object_id = p.id ORDER BY ar.requested_at DESC LIMIT 1) AS approval_id FROM price_change_requests p ORDER BY p.requested_at DESC");
    const policy = await activePolicy(ctxQ(ctx));
    const members = await membersLite(ctx, pcrs.flatMap((r) => [r.requested_by, r.decided_by]));
    const items = products.map((p) => {
      const ps = prices.filter((x) => x.product_id === p.id);
      const current = ps.find((x) => x.status === "active" && x.effective_from <= today && (!x.effective_to || x.effective_to > today)) ?? null;
      const scheduled = ps.filter((x) => x.status === "scheduled" || (x.status === "active" && x.effective_from > today));
      const changes = pcrs.filter((r) => r.product_id === p.id).map(pcrDto).map((r) => ({ ...r, requested_by_member: members.get(r.requested_by) ?? null, decided_by_member: r.decided_by ? members.get(r.decided_by) ?? null : null }));
      return {
        id: p.id, sku: p.sku, name: p.name, kind: p.kind, segment: p.segment, description: p.description, benefits: p.benefits ?? [], unit: p.unit, duration_months: p.duration_months, sale_conditions: p.sale_conditions, active: p.active,
        catalog_source: p.catalog_source, catalog_ref: p.catalog_ref, catalog_synced_at: iso(p.catalog_synced_at), version: Number(p.version),
        current_price: current, scheduled_prices: scheduled, prices: ps, price_changes: changes, pending_change: changes.find((c) => c.status === "pending") ?? null
      };
    });
    const synced = products.map((p) => iso(p.catalog_synced_at)).filter(Boolean).sort().at(-1) ?? null;
    return sendOk(
      reply,
      { items, policy: { ...policy, tiers: policy.tiers.map((t) => ({ ...t, label: TIER_LABELS[t.approver] ?? t.approver })) }, can_propose: ctx.has("price.propose"), can_approve: ctx.has("price.approve"), today },
      ctx.meta({ as_of: synced, freshness: synced && synced.slice(0, 10) >= new Date(Date.parse(ctx.nowIso()) - 2 * 86_400_000).toISOString().slice(0, 10) ? "fresh" : "stale", completeness: "complete", definition_version: policy.id ? `${policy.id}` : null, warnings: policy.is_illustrative ? ["Giá và hạn mức giảm là dữ liệu mô phỏng, cần chủ quy trình duyệt trước dùng thật"] : [] })
    );
  });

  /** Đề xuất cập nhật giá (price.propose): không đổi danh mục ngay; tạo yêu cầu duyệt cấp giám đốc kinh doanh. */
  app.post("/api/v1/products/:id/price-proposals", async (req, reply) =>
    withIdempotency(req, reply, "POST /products/:id/price-proposals", async () => {
      const ctx = req.ctx;
      ctx.require("price.propose");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ proposed_price: zMoney, effective_from: zDate, reason: zReason }).parse(req.body ?? {});
      const product = (await ctx.q("SELECT id, name, active FROM products WHERE id = $1", [id]))[0];
      if (!product) throw new DomainError("NOT_FOUND");
      if (!product.active) throw new DomainError("CONFLICT", "Sản phẩm đã ngừng bán trong danh mục chuẩn");
      if (body.effective_from < ctx.today()) throw new DomainError("VALIDATION_FAILED", "Ngày hiệu lực không được ở quá khứ", { fieldErrors: { effective_from: "Chọn từ hôm nay trở đi" } });
      const pending = await ctx.q("SELECT id FROM price_change_requests WHERE product_id = $1 AND status = 'pending'", [id]);
      if (pending.length) throw new DomainError("CONFLICT", "Sản phẩm đã có đề xuất giá đang chờ duyệt", { context: { price_change_request_id: pending[0].id } });
      const current = (await ctx.q("SELECT price::text AS price, currency FROM product_prices WHERE product_id = $1 AND status = 'active' ORDER BY price_version DESC LIMIT 1", [id]))[0];
      const currency = current?.currency ?? "VND";
      const proposed = dstr(body.proposed_price);
      const pcrId = newId("pcr");
      const out = await ctx.tx(async (q) => {
        await q.query("INSERT INTO price_change_requests (id, tenant_id, product_id, proposed_price, currency, effective_from, reason, status, requested_by, requested_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,1)", [pcrId, ctx.tenant.id, id, proposed, currency, body.effective_from, body.reason, ctx.member.id, ctx.nowIso()]);
        const fmt = (v: string | null) => (v ? Number(v).toLocaleString("vi-VN") : "chưa có giá");
        const aprId = await createApprovalRequest(q, actorOf(ctx), {
          object_type: "price_change", object_id: pcrId, entity_version: 1, content_hash: priceChangeHash({ product_id: id, proposed_price: proposed, currency, effective_from: body.effective_from }), tier: "sales_director",
          title: `Đề xuất giá ${product.name}: ${fmt(money(current?.price))} → ${fmt(proposed)} từ ${body.effective_from.split("-").reverse().join("/")}`,
          summary: { product_id: id, current_price: money(current?.price), proposed_price: proposed, currency, effective_from: body.effective_from }, reason: body.reason, due_at: new Date(ctx.now().getTime() + 5 * 86_400_000).toISOString()
        });
        const approvers = (await q.query<{ approver_member_ids: string[] }>("SELECT approver_member_ids FROM approval_requests WHERE id = $1", [aprId])).rows[0]?.approver_member_ids ?? [];
        await ctx.audit(q, { action: "price.propose", object_type: "price_change_request", object_id: pcrId, summary: `Đề xuất giá mới cho ${product.name}`, reason: body.reason, after: { proposed_price: proposed, effective_from: body.effective_from } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: approvers, kind: "approval.requested", title: "Đề xuất cập nhật giá chờ duyệt", body: product.name, link: `/approvals/${aprId}`, object_type: "approval_request", object_id: aprId, actor_member_id: ctx.member.id, at: ctx.nowIso() });
        return { aprId, approvers };
      });
      ctx.emit({ to: [...out.approvers, ctx.member.id], type: "approval.updated", data: { id: out.aprId } });
      ctx.emit({ to: out.approvers, type: "badge.changed", data: {} });
      return { status: 201, body: { data: { id: pcrId, approval_id: out.aprId, approver_member_ids: out.approvers }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Lịch sử đề xuất giá của một sản phẩm kèm yêu cầu duyệt. */
  app.get("/api/v1/products/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.read");
    const { id } = req.params as { id: string };
    const p = (await ctx.q("SELECT id, sku, name, kind, segment, description, benefits, unit, duration_months, sale_conditions, active, catalog_source, catalog_ref, catalog_synced_at FROM products WHERE id = $1", [id]))[0];
    if (!p) throw new DomainError("NOT_FOUND");
    const prices = (await allPrices(ctxQ(ctx))).filter((x) => x.product_id === id);
    const pcrs = (await ctx.q("SELECT * FROM price_change_requests WHERE product_id = $1 ORDER BY requested_at DESC", [id])).map(pcrDto);
    const approvals = (await ctx.q("SELECT * FROM approval_requests WHERE object_type = 'price_change' AND object_id = ANY($1) ORDER BY requested_at DESC", [pcrs.map((x) => x.id)])).map(approvalDto);
    return sendOk(reply, { ...p, catalog_synced_at: iso(p.catalog_synced_at), prices, price_changes: pcrs, approvals }, ctx.meta({ as_of: iso(p.catalog_synced_at) }));
  });
}
