/**
 * G3 · Phân bổ tiền vào đơn (M20; đặc tả mục 8, 14; AC21-AC25; D05).
 * - Ghi trong ctx.tx: lockReceipt (khoá khoản thu, đọc số dư MỚI NHẤT) → cùng pháp nhân, tiền tệ, phạm vi dữ liệu, khách (nếu đã xác định)
 *   → khoản đã xác nhận → checkAllocate (đã trừ đề xuất giữ chỗ và hoàn đang giữ chỗ) → không vượt phần còn phải thu của đơn
 *   (tiền thừa giữ chưa phân bổ, không ép vào đơn) → ghi. DB constraint trigger là chốt chặn cuối.
 * - Người có allocation.post: ghi ngay (AllocationChanged + PaymentBalanceChanged). Chỉ allocation.propose hoặc chọn "gửi duyệt":
 *   bút toán "đề xuất" GIỮ CHỖ số dư + phê duyệt "allocation"; duyệt thì khoá và kiểm tra lại rồi mới ghi.
 * - Chuyển phân bổ nhầm đơn: đảo toàn bộ bút toán gốc + ghi lại phần giữ ở đơn cũ + ghi phần chuyển ở đơn mới trong MỘT transaction,
 *   chung transfer_group_id, có lý do và lịch sử (AC23).
 * - Phí cổng thu không làm giảm số khách đã trả: khoản thu ghi số GỘP khách trả, đơn nhận đủ (AC25).
 */
import type { FastifyInstance } from "fastify";
import type { Queryable } from "@taki/db";
import { z } from "zod";
import { DomainError, zPositiveMoney, zReason } from "@taki/contracts";
import { D, assertTransition, checkAllocate, dstr, newId, suggestInstallmentSplit } from "@taki/domain";
import { money, sendOk } from "../../http";
import { orderVisibilitySql, requireOrder, requireReceipt } from "../../lib/access";
import { createApprovalRequest, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { withIdempotency } from "../../lib/idempotency";
import { loadOrderMoney, lockReceipt, nextCode, pairAvailable } from "../../lib/ledger";
import { actorFromDecision, actorOf, allocationHash, audit, businessDate, emitBalanceChanged, outbox, settlePaymentRequests, vnd, type Actor } from "./g3-shared";
import { insertReversal } from "./g3-receipts";

interface OrderLite {
  id: string;
  code: string;
  legal_entity_id: string;
  currency: string;
  status: string;
  customer_id: string;
  dataset: string;
  customer_name: string;
}

async function orderInTx(q: Queryable, id: string): Promise<OrderLite> {
  const o = (await q.query<OrderLite>("SELECT o.id, o.code, o.legal_entity_id, o.currency, o.status, o.customer_id, o.dataset, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1", [id])).rows[0];
  if (!o) throw new DomainError("NOT_FOUND");
  return o;
}

/** Kiểm tra khớp khoản thu ↔ đơn: pháp nhân, tiền tệ, phạm vi dữ liệu, khách (nếu đã xác định), đơn đã xác nhận. */
function assertCompatible(receipt: Record<string, any>, order: OrderLite) {
  if (receipt.legal_entity_id !== order.legal_entity_id || receipt.currency !== order.currency) throw new DomainError("CURRENCY_MISMATCH", `${receipt.code} (${receipt.currency}) và ${order.code} (${order.currency}) khác pháp nhân hoặc tiền tệ; cần luồng chuyển/quy đổi riêng đã duyệt`, { context: { receipt_legal_entity: receipt.legal_entity_id, order_legal_entity: order.legal_entity_id, receipt_currency: receipt.currency, order_currency: order.currency } });
  if (receipt.dataset !== order.dataset) throw new DomainError("VALIDATION_FAILED", `Khoản thu (${receipt.dataset}) và đơn (${order.dataset}) thuộc phạm vi dữ liệu khác nhau; không cộng dữ liệu minh hoạ với dữ liệu khác`);
  if (receipt.customer_id && receipt.customer_id !== order.customer_id) throw new DomainError("GATE_FAILED", `${receipt.code} đã xác định khách khác với khách của ${order.code}; chỉ phân bổ đúng khách hàng`, { context: { missing: [{ key: "same_customer", label: "Đúng khách hàng của khoản thu" }] } });
  if (!["confirmed", "closed"].includes(order.status)) throw new DomainError("GATE_FAILED", `${order.code} chưa xác nhận nên chưa có nghĩa vụ để phân bổ`, { context: { missing: [{ key: "order_confirmed", label: "Đơn đã xác nhận" }] } });
}

/** Phần còn có thể phân bổ của đơn: phải thu − đề xuất đang giữ chỗ (khác `excludeId`). */
async function orderRoom(q: Queryable, orderId: string, asOf: string, excludeId?: string) {
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId)!;
  const proposed = (await q.query<{ s: string | null }>("SELECT sum(amount)::text AS s FROM allocations WHERE order_id = $1 AND entry_type = 'allocate' AND status = 'proposed' AND id <> $2", [orderId, excludeId ?? ""])).rows[0]?.s ?? "0";
  const room = D(m.ledger.receivable).minus(D(proposed));
  return { money: m, receivable: m.ledger.receivable, proposed: dstr(proposed), room: dstr(room.gt(0) ? room : 0) };
}

async function insertAllocate(q: Queryable, a: Actor, x: { receipt: Record<string, any>; order: OrderLite; installmentId: string | null; amount: string; reason: string; status: "posted" | "proposed"; group?: string | null; date: string }) {
  const id = newId("alc");
  const code = await nextCode(q, a.tenantId, x.order.legal_entity_id, "allocation", "AL-");
  await q.query(
    `INSERT INTO allocations (id, tenant_id, legal_entity_id, code, receipt_id, order_id, installment_id, amount, currency, entry_type, status, transfer_group_id, reason, effective_date, proposed_by, posted_by, dataset, created_at, posted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'allocate',$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [id, a.tenantId, x.order.legal_entity_id, code, x.receipt.id, x.order.id, x.installmentId, x.amount, x.order.currency, x.status, x.group ?? null, x.reason, x.date, a.memberId, x.status === "posted" ? a.memberId : null, x.receipt.dataset, a.at, x.status === "posted" ? a.at : null]
  );
  return { id, code };
}

async function postedEffects(q: Queryable, a: Actor, receiptId: string, orderId: string, payload: Record<string, unknown>) {
  await outbox(q, a, { aggregate_type: "allocation", aggregate_id: String(payload.allocation_id ?? payload.transfer_group_id ?? receiptId), type: "AllocationChanged", payload: { receipt_id: receiptId, order_id: orderId, ...payload } });
  const m = await emitBalanceChanged(q, a, orderId, { cause: "allocation", receipt_id: receiptId });
  const fulfilled = await settlePaymentRequests(q, a, orderId);
  return { ledger: m.ledger, fulfilled_requests: fulfilled };
}

function installmentHint(m: Awaited<ReturnType<typeof orderRoom>>["money"], requested: string | null | undefined, amount: string): string | null {
  if (requested) {
    if (!m.installments.some((i) => i.id === requested)) throw new DomainError("VALIDATION_FAILED", "Đợt không thuộc lịch thu đang hiệu lực của đơn", { fieldErrors: { installment_id: "Chọn đợt của lịch hiện hành" } });
    return requested;
  }
  return suggestInstallmentSplit(m.installments, amount)[0]?.installment_id ?? null;
}

export function registerAllocationHandlers() {
  registerApprovalHandler("allocation", {
    label: "Phân bổ tiền",
    async snapshot(q, objectId) {
      const x = (await q.query<any>("SELECT a.*, a.amount::text AS amount, r.code AS receipt_code, o.code AS order_code FROM allocations a JOIN receipts r ON r.id = a.receipt_id JOIN orders o ON o.id = a.order_id WHERE a.id = $1", [objectId])).rows[0];
      if (!x) throw new DomainError("NOT_FOUND");
      const st = await lockReceiptReadOnly(q, x.receipt_id);
      return {
        version: x.status === "proposed" ? 1 : 0,
        content_hash: allocationHash({ receipt_id: x.receipt_id, order_id: x.order_id, amount: money(x.amount)!, installment_id: x.installment_id }),
        amount: money(x.amount),
        legal_entity_id: x.legal_entity_id,
        order_id: x.order_id,
        code: x.code,
        preview: { receipt_code: x.receipt_code, order_code: x.order_code, amount: money(x.amount), status: x.status, reason: x.reason, receipt_available_excluding_this: st.available, note: "Khi duyệt, hệ thống khoá khoản thu và kiểm tra lại số dư trước khi ghi" }
      };
    },
    async onApproved(q, req: ApprovalRow, d) {
      const x = (await q.query<any>("SELECT *, amount::text AS amount FROM allocations WHERE id = $1", [req.object_id])).rows[0];
      if (!x) throw new DomainError("NOT_FOUND");
      const st = await lockReceipt(q, x.receipt_id);
      assertTransition("allocation", x.status, "posted");
      if (st.receipt.status !== "confirmed") throw new DomainError("GATE_FAILED", `${st.receipt.code} không còn ở trạng thái đã xác nhận`, { context: { missing: [{ key: "receipt_confirmed", label: "Khoản thu đã xác nhận" }] } });
      // Bút toán đề xuất đã giữ chỗ trong số dư; số dư khả dụng còn lại không âm nghĩa là vẫn đủ
      if (D(st.balance.available_to_allocate).lt(0)) throw new DomainError("INSUFFICIENT_AVAILABLE", `Số dư khả dụng của ${st.receipt.code} không còn đủ`, { context: { available: st.balance.available_to_allocate } });
      const a = await actorFromDecision(q, d);
      const asOf = await businessDate(q, a.tenantId, a.at);
      const room = await orderRoom(q, x.order_id, asOf, x.id);
      if (D(money(x.amount)!).gt(D(room.room))) throw new DomainError("VALIDATION_FAILED", `Đơn chỉ còn phải thu ${vnd(room.room, x.currency)}; phần thừa giữ chưa phân bổ`, { context: { order_remaining: room.room } });
      await q.query("UPDATE allocations SET status = 'posted', posted_by = $2, posted_at = $3, approval_id = $4 WHERE id = $1 AND status = 'proposed'", [x.id, d.decided_by, d.at, req.id]);
      await audit(q, a, { action: "allocation.posted", object_type: "allocation", object_id: x.id, legal_entity_id: x.legal_entity_id, summary: `Ghi phân bổ ${x.code} ${vnd(money(x.amount), x.currency)} từ ${st.receipt.code} vào đơn sau duyệt ${req.code} (đã khoá và kiểm tra lại số dư)`, before: { status: "proposed" }, after: { status: "posted" } });
      await postedEffects(q, a, x.receipt_id, x.order_id, { allocation_id: x.id, amount: money(x.amount), entry_type: "allocate", status: "posted" });
    },
    async onRejected(q, req, d) {
      const x = (await q.query<{ status: string; code: string; legal_entity_id: string }>("SELECT status, code, legal_entity_id FROM allocations WHERE id = $1", [req.object_id])).rows[0];
      if (!x || x.status !== "proposed") return;
      await q.query("UPDATE allocations SET status = 'rejected' WHERE id = $1 AND status = 'proposed'", [req.object_id]);
      const a = await actorFromDecision(q, d);
      await audit(q, a, { action: "allocation.rejected", object_type: "allocation", object_id: req.object_id, legal_entity_id: x.legal_entity_id, summary: `Đề xuất ${x.code} không được ghi (${req.code}); số dư giữ chỗ được trả lại`, reason: d.reason });
    },
    link: (req) => `/payments?allocation=${encodeURIComponent(req.object_id)}`
  });
}

/** Đọc số dư khả dụng (không khoá) cho xem trước phê duyệt. */
async function lockReceiptReadOnly(q: Queryable, receiptId: string) {
  const rows = (await q.query<{ amount: string; status: string }>("SELECT amount, status FROM receipts WHERE id = $1", [receiptId])).rows[0];
  const used = (await q.query<{ s: string | null }>("SELECT sum(CASE WHEN entry_type = 'allocate' AND status IN ('posted','proposed') THEN amount WHEN entry_type IN ('reverse','refund') AND status = 'posted' THEN -amount ELSE 0 END)::text AS s FROM allocations WHERE receipt_id = $1", [receiptId])).rows[0]?.s ?? "0";
  const cap = rows?.status === "confirmed" ? D(money(rows.amount)!) : D(0);
  return { available: dstr(cap.minus(D(used ?? "0"))) };
}

export async function registerAllocationRoutes(app: FastifyInstance) {
  // Tra bút toán → khoản thu (liên kết từ phê duyệt "Phân bổ tiền"); quyền theo khoản thu
  app.get("/api/v1/allocations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("receipt.read");
    const { id } = req.params as { id: string };
    const x = (await ctx.q<{ id: string; code: string; receipt_id: string; order_id: string; amount: string; entry_type: string; status: string }>("SELECT id, code, receipt_id, order_id, amount, entry_type, status FROM allocations WHERE id = $1 OR code = $1", [id]))[0];
    if (!x) throw new DomainError("NOT_FOUND");
    await requireReceipt(ctx, x.receipt_id);
    return sendOk(reply, { ...x, amount: money(x.amount) }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // Đơn đích hợp lệ cho khoản thu: cùng pháp nhân, tiền tệ, phạm vi dữ liệu, (khách nếu đã xác định), đã xác nhận, còn phải thu.
  // Sắp theo mã đơn; KHÔNG xếp hạng theo tên gần giống.
  app.get("/api/v1/payments/:id/allocation-targets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("allocation.post", "allocation.propose");
    const { id } = req.params as { id: string };
    const r = await requireReceipt(ctx, id);
    const params: unknown[] = [r.legal_entity_id, r.currency, r.dataset];
    let where = `o.legal_entity_id = $1 AND o.currency = $2 AND o.dataset = $3 AND o.status = 'confirmed' AND ${orderVisibilitySql(ctx, "o", params)}`;
    if (r.customer_id) {
      params.push(r.customer_id);
      where += ` AND o.customer_id = $${params.length}`;
    }
    const orders = await ctx.q<OrderLite>(`SELECT o.id, o.code, o.legal_entity_id, o.currency, o.status, o.customer_id, o.dataset, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${where} ORDER BY o.code`, params);
    const out = await ctx.tx(async (q) => {
      const res = [];
      for (const o of orders) {
        const room = await orderRoom(q, o.id, ctx.today());
        res.push({ id: o.id, code: o.code, customer_name: o.customer_name, currency: o.currency, receivable: room.receivable, proposed: room.proposed, room: room.room, obligation: room.money.ledger.obligation, net_allocated: room.money.ledger.net_allocated, installments: room.money.installments.filter((i) => D(i.remaining).gt(0)).map((i) => ({ id: i.id, seq: i.seq, label: i.label, due_date: i.due_date, remaining: i.remaining, bucket: i.bucket })) });
      }
      return res;
    });
    return sendOk(reply, { receipt: { id: r.id, code: r.code, customer_known: Boolean(r.customer_id) }, orders: out.filter((o) => D(o.room).gt(0)), rule: "Chỉ phân bổ đúng khách hàng, pháp nhân và tiền tệ. Không gán chỉ vì tên gần giống." }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/allocations", async (req, reply) =>
    withIdempotency(req, reply, "POST /allocations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("allocation.post", "allocation.propose");
      const body = z.strictObject({ receipt_id: z.string().min(1).max(80), order_id: z.string().min(1).max(80), installment_id: z.string().max(80).nullable().optional(), amount: zPositiveMoney, reason: zReason, mode: z.enum(["post", "propose"]).optional() }).parse(req.body ?? {});
      const mode = body.mode ?? (ctx.has("allocation.post") ? "post" : "propose");
      if (mode === "post") ctx.require("allocation.post");
      const r0 = await requireReceipt(ctx, body.receipt_id);
      const o0 = await requireOrder(ctx, body.order_id);
      const a = actorOf(ctx);
      const out = await ctx.tx(async (q) => {
        // Khoá khoản thu TRƯỚC mọi kiểm tra số dư: người sau luôn thấy số dư mới nhất (AC21)
        const st = await lockReceipt(q, r0.id);
        const receipt = st.receipt;
        const order = await orderInTx(q, o0.id);
        if (receipt.status !== "confirmed") throw new DomainError("GATE_FAILED", `${receipt.code} chưa xác nhận nên số khả dụng bằng 0; xác nhận theo bằng chứng nguồn trước khi phân bổ`, { context: { missing: [{ key: "receipt_confirmed", label: "Khoản thu đã xác nhận" }], available: "0" } });
        assertCompatible(receipt, order);
        if (order.currency === "VND" && !D(body.amount).isInteger()) throw new DomainError("VALIDATION_FAILED", "Số tiền VND phải là số nguyên đồng", { fieldErrors: { amount: "Số nguyên đồng" } });
        const chk = checkAllocate(st.balance, body.amount);
        if (!chk.ok) throw new DomainError("INSUFFICIENT_AVAILABLE", `Số dư khả dụng hiện tại của ${receipt.code} là ${vnd(chk.available, order.currency)} (đã trừ phần đang giữ chỗ); không phân bổ ${vnd(body.amount, order.currency)}. Tải lại để xem số dư mới.`, { context: { available: chk.available, shortfall: chk.shortfall, receipt_code: receipt.code }, fieldErrors: { amount: `Tối đa ${vnd(chk.available, order.currency)}` } });
        const asOf = await businessDate(q, ctx.tenant.id, a.at);
        const room = await orderRoom(q, order.id, asOf);
        if (D(body.amount).gt(D(room.room))) throw new DomainError("VALIDATION_FAILED", `${order.code} chỉ còn phải thu ${vnd(room.room, order.currency)}${D(room.proposed).gt(0) ? ` (đã trừ đề xuất đang chờ ${vnd(room.proposed, order.currency)})` : ""}. Phần thừa giữ chưa phân bổ trên khoản thu, không ép vào đơn.`, { fieldErrors: { amount: `Tối đa ${vnd(room.room, order.currency)} cho đơn này` }, context: { order_remaining: room.room, receivable: room.receivable, proposed: room.proposed } });
        const inst = installmentHint(room.money, body.installment_id, body.amount);
        const status = mode === "post" ? "posted" : "proposed";
        const x = await insertAllocate(q, a, { receipt, order, installmentId: inst, amount: body.amount, reason: body.reason, status, date: asOf });
        let approval: { id: string; code: string } | null = null;
        let effects: { ledger: unknown; fulfilled_requests: string[] } | null = null;
        if (status === "proposed") {
          const ap = await createApprovalRequest(q, ctx, { object_type: "allocation", object_id: x.id, object_code: x.code, order_id: order.id, object_version: 1, content_hash: allocationHash({ receipt_id: receipt.id, order_id: order.id, amount: body.amount, installment_id: inst }), title: `Phân bổ ${receipt.code} → ${order.code}`, summary: `${vnd(body.amount, order.currency)} từ ${receipt.code} vào ${order.code} (${order.customer_name}). ${body.reason}`, amount: body.amount, currency: order.currency, legal_entity_id: order.legal_entity_id, dataset: receipt.dataset });
          await q.query("UPDATE allocations SET approval_id = $2 WHERE id = $1", [x.id, ap.id]);
          approval = { id: ap.id, code: ap.code };
          await ctx.audit(q, { action: "allocation.proposed", object_type: "allocation", object_id: x.id, summary: `Đề xuất ${x.code}: ${vnd(body.amount, order.currency)} từ ${receipt.code} vào ${order.code}; giữ chỗ số dư, chờ ${ap.code}`, reason: body.reason, after: { status: "proposed", amount: body.amount } });
        } else {
          await ctx.audit(q, { action: "allocation.posted", object_type: "allocation", object_id: x.id, summary: `Ghi phân bổ ${x.code}: ${vnd(body.amount, order.currency)} từ ${receipt.code} vào ${order.code} (khoá khoản thu, số dư trước ${vnd(st.balance.available_to_allocate, order.currency)})`, reason: body.reason, before: { available: st.balance.available_to_allocate }, after: { status: "posted", amount: body.amount } });
          effects = await postedEffects(q, a, receipt.id, order.id, { allocation_id: x.id, amount: body.amount, entry_type: "allocate", status: "posted" });
        }
        const after = await lockReceipt(q, receipt.id);
        return { allocation: { id: x.id, code: x.code, status, amount: body.amount, installment_id: inst }, approval, receipt: { id: receipt.id, code: receipt.code, available_after: after.balance.available_to_allocate, unallocated_after: after.balance.unallocated }, order: { id: order.id, code: order.code }, effects };
      });
      ctx.emit({ to: "tenant", type: "allocation.updated", data: { id: out.allocation.id, receipt_id: out.receipt.id } });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: out.receipt.id } });
      if (out.allocation.status === "posted") ctx.emit({ to: "tenant", type: "order.updated", data: { id: out.order.id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/allocations/:id/transfer", async (req, reply) =>
    withIdempotency(req, reply, "POST /allocations/:id/transfer", async () => {
      const ctx = req.ctx;
      ctx.require("allocation.post");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ to_order_id: z.string().min(1).max(80), amount: zPositiveMoney, reason: zReason }).parse(req.body ?? {});
      const orig0 = (await ctx.q<{ id: string; receipt_id: string; order_id: string }>("SELECT id, receipt_id, order_id FROM allocations WHERE id = $1 OR code = $1", [id]))[0];
      if (!orig0) throw new DomainError("NOT_FOUND");
      await requireReceipt(ctx, orig0.receipt_id);
      await requireOrder(ctx, orig0.order_id);
      const to0 = await requireOrder(ctx, body.to_order_id);
      if (to0.id === orig0.order_id) throw new DomainError("VALIDATION_FAILED", "Đơn đích trùng đơn hiện tại", { fieldErrors: { to_order_id: "Chọn đơn khác" } });
      const a = actorOf(ctx);
      const out = await ctx.tx(async (q) => {
        const st = await lockReceipt(q, orig0.receipt_id);
        const orig = (await q.query<any>("SELECT *, amount::text AS amount FROM allocations WHERE id = $1", [orig0.id])).rows[0];
        if (orig.entry_type !== "allocate" || orig.status !== "posted") throw new DomainError("VALIDATION_FAILED", "Chỉ chuyển được bút toán phân bổ đã ghi");
        const already = (await q.query("SELECT 1 FROM allocations WHERE reversal_of_id = $1", [orig.id])).rows[0];
        if (already) throw new DomainError("CONFLICT", `${orig.code} đã được đảo trước đó; chọn bút toán hiện hành`);
        if (st.receipt.status !== "confirmed") throw new DomainError("GATE_FAILED", `${st.receipt.code} không còn ở trạng thái đã xác nhận`);
        const amt = D(body.amount);
        const origAmt = D(money(orig.amount)!);
        if (amt.gt(origAmt)) throw new DomainError("VALIDATION_FAILED", `Chỉ chuyển tối đa ${vnd(dstr(origAmt), orig.currency)} của ${orig.code}`, { fieldErrors: { amount: `Tối đa ${vnd(dstr(origAmt), orig.currency)}` } });
        const pair = pairAvailable(st, orig.order_id);
        if (amt.gt(D(pair.available))) throw new DomainError("INSUFFICIENT_AVAILABLE", `Phần đã phân bổ ròng từ ${st.receipt.code} vào đơn hiện tại còn ${vnd(pair.available, orig.currency)} (đã trừ hoàn đang giữ chỗ)`, { context: { available: pair.available } });
        const from = await orderInTx(q, orig.order_id);
        const to = await orderInTx(q, to0.id);
        assertCompatible(st.receipt, to);
        const asOf = await businessDate(q, ctx.tenant.id, a.at);
        const room = await orderRoom(q, to.id, asOf);
        if (amt.gt(D(room.room))) throw new DomainError("VALIDATION_FAILED", `${to.code} chỉ còn phải thu ${vnd(room.room, to.currency)}; phần thừa giữ ở đơn cũ hoặc chưa phân bổ`, { fieldErrors: { amount: `Tối đa ${vnd(room.room, to.currency)}` }, context: { order_remaining: room.room } });
        const group = newId("trg");
        const reason = `Chuyển phân bổ nhầm đơn ${from.code} → ${to.code}: ${body.reason}`;
        const rv = await insertReversal(q, a, { id: orig.id, code: orig.code, receipt_id: orig.receipt_id, order_id: orig.order_id, installment_id: orig.installment_id, amount: money(orig.amount)!, currency: orig.currency, legal_entity_id: orig.legal_entity_id, dataset: orig.dataset }, { reason, group, date: asOf });
        const entries = [{ code: rv.code, type: "reverse", order: from.code, amount: dstr(origAmt) }];
        const keep = origAmt.minus(amt);
        if (keep.gt(0)) {
          const k = await insertAllocate(q, a, { receipt: st.receipt, order: from, installmentId: orig.installment_id, amount: dstr(keep), reason: `Giữ lại ${from.code} sau khi chuyển một phần (${orig.code}): ${body.reason}`, status: "posted", group, date: asOf });
          entries.push({ code: k.code, type: "allocate", order: from.code, amount: dstr(keep) });
        }
        const inst = installmentHint(room.money, null, body.amount);
        const n = await insertAllocate(q, a, { receipt: st.receipt, order: to, installmentId: inst, amount: body.amount, reason, status: "posted", group, date: asOf });
        entries.push({ code: n.code, type: "allocate", order: to.code, amount: body.amount });
        await ctx.audit(q, { action: "allocation.transferred", object_type: "allocation", object_id: orig.id, summary: `Chuyển ${vnd(body.amount, to.currency)} của ${orig.code} (${st.receipt.code}) từ ${from.code} sang ${to.code}: ${entries.map((e) => `${e.code} ${e.type === "reverse" ? "đảo" : "ghi"} ${e.order} ${vnd(e.amount, to.currency)}`).join("; ")}`, reason: body.reason, before: { order: from.code, amount: dstr(origAmt) }, after: { transfer_group_id: group, entries } });
        await postedEffects(q, a, st.receipt.id, from.id, { transfer_group_id: group, cause: "transfer_out", amount: body.amount });
        const eff = await postedEffects(q, a, st.receipt.id, to.id, { transfer_group_id: group, cause: "transfer_in", amount: body.amount });
        return { transfer_group_id: group, entries, from: { id: from.id, code: from.code }, to: { id: to.id, code: to.code }, receipt: { id: st.receipt.id, code: st.receipt.code }, fulfilled_requests: eff.fulfilled_requests };
      });
      ctx.emit({ to: "tenant", type: "allocation.updated", data: { receipt_id: out.receipt.id, transfer_group_id: out.transfer_group_id } });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: out.receipt.id } });
      ctx.emit({ to: "tenant", type: "order.updated", data: { id: out.from.id } });
      ctx.emit({ to: "tenant", type: "order.updated", data: { id: out.to.id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}

