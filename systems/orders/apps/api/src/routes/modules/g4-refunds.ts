/**
 * G4 · Hoàn tiền (M25, M40) và tranh chấp. Đặc tả mục 10, 14, 15, 19; AC26-AC29, AC37.
 * - Yêu cầu hoàn giữ chỗ NGAY khi lập (pending_approval): khoá khoản thu, kiểm tra số còn hoàn được (đã trừ hoàn thành công
 *   và đang xử lý) và phần đã phân bổ của cặp (khoản thu, đơn); hai yêu cầu đồng thời không vượt số có thể hoàn (AC28).
 *   DB còn chốt chặn cuối (constraint trigger migration 005).
 * - Tách người đề nghị / người duyệt (handler "refund_request", chính sách có MFA) / người thực hiện (refund.execute, MFA,
 *   khác người duyệt và người đề nghị). Duyệt không đồng nghĩa đã hoàn.
 * - Thực hiện: provider_request_key ổn định lưu TRƯỚC khi gọi; timeout → "Chưa rõ kết quả" (AC29), KHÔNG tạo mã hoàn mới;
 *   "Tra soát" tra cứu theo key; chỉ khi tra cứu không thấy mới cho thực hiện lại với CÙNG key.
 * - Hoàn và giảm nghĩa vụ là hai nghiệp vụ riêng (D07): reduce_obligation chỉ ghi ý định + liên kết; giảm nghĩa vụ đi qua
 *   điều chỉnh đơn có duyệt (G1, POST /order-adjustments). Giao diện giải thích AC26 (36) và AC27 (30).
 * - Tranh chấp: hồ sơ riêng có số tiền, trạng thái, bằng chứng, hạn; tạm dừng nhắc/bàn giao theo chính sách, không tự giảm nợ.
 *   Chargeback được xác nhận tạo bút toán hoàn tương ứng (không xoá lịch sử dịch vụ) + việc đánh giá lại quyền lợi.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DISPUTE_STATUS, DomainError, REFUND_STATUS, zPositiveMoney, zReason } from "@taki/contracts";
import { assertTransition, checkRefund, D, dmax, dstr, dsum, newId, receiptOrderAvailable } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { maskAccount, orderVisibilitySql, receiptVisibilitySql, requireOrder, requireReceipt } from "../../lib/access";
import { actorCanDecide, createApprovalRequest, expirePendingFor, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { callExternal, lookupExternal, type ConnectorKind } from "../../lib/connectors";
import { loadOrderMoney, loadReceiptBalances, lockReceipt, pairAvailable } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import { ingestSourceTransaction } from "../../lib/ingest";
import { businessDate, freeCode, hasAny, orderChildVisibilitySql, prefixFor, refundVisibilitySql } from "./g4-shared";

const IN_FLIGHT = ["pending_approval", "approved", "processing", "unknown"];

export function refundHash(r: { id: string; amount: unknown; receipt_id: string; beneficiary_ref: string }): string {
  return contentHash({ refund: r.id, amount: money(r.amount), receipt: r.receipt_id, beneficiary: r.beneficiary_ref });
}

function connectorKindOf(provider: string | null | undefined): ConnectorKind {
  return provider && provider.startsWith("gateway") ? "gateway" : "bank";
}

interface RefundRow {
  id: string; tenant_id: string; legal_entity_id: string; code: string; receipt_id: string; order_id: string | null; amount: string; currency: string; reason: string; reduce_obligation: boolean; adjustment_id: string | null;
  beneficiary_ref: string; beneficiary_masked: string; beneficiary_verified: boolean; status: string; approval_id: string | null; idempotency_key: string; provider: string | null; provider_request_key: string; external_refund_id: string | null;
  requested_by: string; approved_by: string | null; executed_by: string | null; executed_at: string | null; completed_at: string | null; failure_reason: string | null; last_checked_at: string | null; dataset: string; created_at: string; version: number;
}

async function loadRefund(ctx: Ctx, id: string): Promise<RefundRow> {
  const params: unknown[] = [id];
  const row = (await ctx.q<RefundRow>(`SELECT f.* FROM refund_requests f WHERE (f.id = $1 OR f.code = $1) AND ${refundVisibilitySql(ctx, "f", params)}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

/** Ghi nhận hoàn thành công (trong transaction): trạng thái, bút toán hoàn của đơn (nếu gắn đơn), giao dịch chi ra, audit, outbox. */
async function completeRefund(q: Queryable, rf: RefundRow, a: { externalId: string; tenantId: string; actor: string; at: string; today: string; traceId: string }): Promise<{ allocation_id: string | null }> {
  const cur = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE", [rf.id])).rows[0];
  if (cur.status === "succeeded") return { allocation_id: null };
  assertTransition("refund", cur.status, "succeeded");
  await q.query("UPDATE refund_requests SET status = 'succeeded', external_refund_id = $2, completed_at = $3, last_checked_at = $3, failure_reason = NULL, version = version + 1 WHERE id = $1", [rf.id, a.externalId, a.at]);
  let allocationId: string | null = null;
  if (cur.order_id) {
    allocationId = newId("alc");
    const code = await freeCode(q, a.tenantId, cur.legal_entity_id, "allocation", prefixFor(cur.legal_entity_id, "AL"), "allocations");
    await q.query("INSERT INTO allocations (id, tenant_id, legal_entity_id, code, receipt_id, order_id, installment_id, amount, currency, entry_type, status, refund_request_id, reason, effective_date, proposed_by, posted_by, dataset, created_at, posted_at) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,'refund','posted',$9,$10,$11,$12,$12,$13,$14,$14)", [allocationId, a.tenantId, cur.legal_entity_id, code, cur.receipt_id, cur.order_id, cur.amount, cur.currency, cur.id, `Hoàn ${cur.code} (${cur.reason})`.slice(0, 500), a.today, a.actor, cur.dataset, a.at]);
  }
  // Giao dịch chi ra phía nhà cung cấp (bằng chứng tra cứu), ghi một lần theo identity nguồn
  const src = (await q.query<{ merchant_account: string; provider: string }>("SELECT p.merchant_account, p.provider FROM receipts r JOIN provider_transactions p ON p.id = r.provider_transaction_id WHERE r.id = $1", [cur.receipt_id])).rows[0];
  if (src) await ingestSourceTransaction(q, { tenantId: a.tenantId, legalEntityId: cur.legal_entity_id, provider: src.provider, merchantAccount: src.merchant_account, externalId: a.externalId, kind: "refund", direction: "out", amount: money(cur.amount)!, currency: cur.currency, txnDate: a.today, description: `HOAN TIEN ${cur.code}`, reference: cur.code, providerState: "succeeded", dataset: cur.dataset, evidence: { source_kind: "api_query", source_ref: `refund:${cur.provider_request_key}`, trusted: true, note: "Kết quả hoàn từ nhà cung cấp (mô phỏng)" }, actor: a.actor, at: a.at, traceId: a.traceId });
  await writeAudit(q, { tenant_id: a.tenantId, legal_entity_id: cur.legal_entity_id, actor_id: a.actor, action: "refund.succeeded", object_type: "refund_request", object_id: cur.id, summary: `Hoàn ${cur.code} ${money(cur.amount)} thành công, mã nhà cung cấp ${a.externalId}${cur.order_id ? "; ghi bút toán hoàn vào đơn (nghĩa vụ không đổi)" : ""}`, before: { status: cur.status }, after: { status: "succeeded", amount: money(cur.amount) }, trace_id: a.traceId, at: a.at });
  await writeOutbox(q, { tenant_id: a.tenantId, legal_entity_id: cur.legal_entity_id, aggregate_type: "refund_request", aggregate_id: cur.id, aggregate_version: cur.version + 1, type: "RefundConfirmed", payload: { refund_id: cur.id, code: cur.code, amount: money(cur.amount), receipt_id: cur.receipt_id, order_id: cur.order_id, external_refund_id: a.externalId }, correlation_id: a.traceId, at: a.at });
  if (cur.order_id) {
    await writeOutbox(q, { tenant_id: a.tenantId, legal_entity_id: cur.legal_entity_id, aggregate_type: "allocation", aggregate_id: allocationId!, aggregate_version: 1, type: "AllocationChanged", payload: { allocation_id: allocationId, entry_type: "refund", amount: money(cur.amount), order_id: cur.order_id, receipt_id: cur.receipt_id }, correlation_id: a.traceId, at: a.at });
    const m = (await loadOrderMoney(q, [cur.order_id], a.today)).get(cur.order_id);
    await writeOutbox(q, { tenant_id: a.tenantId, legal_entity_id: cur.legal_entity_id, aggregate_type: "order", aggregate_id: cur.order_id, aggregate_version: 1, type: "PaymentBalanceChanged", payload: { order_id: cur.order_id, net_allocated: m?.ledger.net_allocated ?? null, receivable: m?.ledger.receivable ?? null, reason: "refund" }, correlation_id: a.traceId, at: a.at });
  }
  return { allocation_id: allocationId };
}

async function markRefund(q: Queryable, rf: RefundRow, to: "failed" | "unknown", a: { tenantId: string; actor: string; at: string; traceId: string; reason: string }) {
  const cur = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE", [rf.id])).rows[0];
  if (cur.status === to) {
    await q.query("UPDATE refund_requests SET last_checked_at = $2, failure_reason = $3 WHERE id = $1", [rf.id, a.at, a.reason]);
    return;
  }
  assertTransition("refund", cur.status, to);
  await q.query("UPDATE refund_requests SET status = $2, failure_reason = $3, last_checked_at = $4, version = version + 1 WHERE id = $1", [rf.id, to, a.reason, a.at]);
  await writeAudit(q, { tenant_id: a.tenantId, legal_entity_id: cur.legal_entity_id, actor_id: a.actor, action: to === "unknown" ? "refund.outcome_unknown" : "refund.failed", object_type: "refund_request", object_id: cur.id, summary: `${cur.code}: ${a.reason}`, before: { status: cur.status }, after: { status: to }, trace_id: a.traceId, at: a.at });
}

async function lastLookupNotFound(q: Queryable, kind: ConnectorKind, key: string): Promise<boolean> {
  const rows = (await q.query<{ outcome: string }>("SELECT outcome FROM connector_calls WHERE connector = $1 AND request_key = $2 AND operation = 'refund.lookup' ORDER BY created_at DESC, id DESC", [kind, key])).rows;
  return rows.some((r) => r.outcome === "lookup_not_found");
}

// =====================================================================================================================
// Trình bày
// =====================================================================================================================

async function presentRefunds(ctx: Ctx, rows: RefundRow[], detail: boolean) {
  if (!rows.length) return [];
  const rc = await ctx.q<any>("SELECT r.id, r.code, r.amount, r.txn_date::text AS txn_date, r.status, r.source_kind, r.gateway_fee, r.legal_entity_id, p.external_transaction_id, p.provider, p.counterparty_masked FROM receipts r LEFT JOIN provider_transactions p ON p.id = r.provider_transaction_id WHERE r.id = ANY($1)", [[...new Set(rows.map((r) => r.receipt_id))]]);
  const orders = await ctx.q<{ id: string; code: string; customer: string }>("SELECT o.id, o.code, c.display_name AS customer FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ANY($1)", [rows.map((r) => r.order_id).filter(Boolean)]);
  const aps = await ctx.q<ApprovalRow & { decided_at: string | null; decided_by: string | null }>("SELECT * FROM approval_requests WHERE object_type = 'refund_request' AND object_id = ANY($1) ORDER BY created_at DESC", [rows.map((r) => r.id)]);
  const people = await membersLite(ctx, rows.flatMap((r) => [r.requested_by, r.approved_by, r.executed_by]));
  const bal = detail ? await ctx.tx((q) => loadReceiptBalances(q, [...new Set(rows.map((r) => r.receipt_id))])) : new Map();
  const out = [];
  for (const r of rows) {
    const receipt = rc.find((x) => x.id === r.receipt_id);
    const order = orders.find((o) => o.id === r.order_id) ?? null;
    const ap = aps.find((a) => a.object_id === r.id) ?? null;
    const right = ap && ap.state === "pending" ? await actorCanDecide(ctx, ap) : null;
    const kind = connectorKindOf(r.provider ?? receipt?.provider);
    const masked = maskAccount(ctx, { beneficiary_masked: r.beneficiary_masked }).beneficiary_masked;
    const st = REFUND_STATUS[r.status] ?? { label: r.status, tone: "neutral" };
    const transfer = r.status === "succeeded" ? "Đã chuyển tiền (nhà cung cấp xác nhận)" : r.status === "unknown" ? "Chưa rõ kết quả: tra soát trước khi thử lại" : r.status === "processing" ? "Đang gửi lệnh tới nhà cung cấp" : r.status === "failed" ? "Chưa chuyển (thất bại)" : r.status === "approved" ? "Đã duyệt, chưa thực hiện" : "Chưa thực hiện";
    const base: Record<string, unknown> = {
      id: r.id,
      code: r.code,
      dataset: r.dataset,
      legal_entity_id: r.legal_entity_id,
      receipt: receipt ? { id: receipt.id, code: receipt.code, amount: money(receipt.amount), txn_date: String(receipt.txn_date).slice(0, 10), external_id: receipt.external_transaction_id, provider: receipt.provider, source_kind: receipt.source_kind, gateway_fee: money(receipt.gateway_fee) } : null,
      order,
      source_label: r.dataset === "SCENARIO" ? "Hồ sơ demo riêng" : `${receipt?.code ?? ""}${order ? ` / ${order.code}` : " / chưa phân bổ"}`,
      amount: money(r.amount),
      currency: r.currency,
      reason: r.reason,
      reduce_obligation: r.reduce_obligation,
      adjustment_id: r.adjustment_id,
      beneficiary_masked: masked,
      beneficiary_verified: r.beneficiary_verified,
      status: r.status,
      status_label: st.label,
      status_tone: st.tone,
      transfer_label: transfer,
      provider_kind: kind,
      external_refund_id: r.external_refund_id,
      failure_reason: r.failure_reason,
      requested_by: lite(people, r.requested_by),
      approved_by: lite(people, r.approved_by),
      executed_by: lite(people, r.executed_by),
      executed_at: iso(r.executed_at),
      completed_at: iso(r.completed_at),
      last_checked_at: iso(r.last_checked_at),
      created_at: iso(r.created_at),
      version: r.version,
      approval: ap ? { id: ap.id, code: ap.code, state: ap.state, version: ap.version, content_hash: ap.content_hash, object_version: ap.object_version, require_step_up: ap.require_step_up, approver_roles: ap.approver_roles, due_at: iso(ap.due_at), decided_at: iso(ap.decided_at), can_decide: Boolean(right?.ok), cannot_decide_reason: right ? right.reason : ap.state === "pending" ? null : "Đã có quyết định" } : null
    };
    if (detail) {
      const b = bal.get(r.receipt_id);
      const ent = await ctx.tx(async (q) => {
        const entries = (await q.query<any>("SELECT id, receipt_id, order_id, amount, entry_type, status, effective_date::text AS effective_date, code, refund_request_id, created_at FROM allocations WHERE receipt_id = $1 ORDER BY created_at", [r.receipt_id])).rows;
        const refunds = (await q.query<any>("SELECT id, code, receipt_id, order_id, amount, status FROM refund_requests WHERE receipt_id = $1 ORDER BY created_at", [r.receipt_id])).rows;
        const calls = (await q.query<any>("SELECT operation, outcome, external_id, error, created_at FROM connector_calls WHERE object_type = 'refund_request' AND object_id = $1 ORDER BY created_at, id", [r.id])).rows;
        const audit = (await q.query<any>("SELECT action, summary, reason, actor_name, actor_id, occurred_at, outcome FROM audit_events WHERE object_id = $1 ORDER BY occurred_at, id", [r.id])).rows;
        const om = r.order_id ? (await loadOrderMoney(q, [r.order_id], ctx.today())).get(r.order_id) ?? null : null;
        const adj = r.order_id ? (await q.query<any>("SELECT id, code, delta, status, effective_date::text AS effective_date FROM order_adjustments WHERE order_id = $1 ORDER BY created_at", [r.order_id])).rows : [];
        const notFound = await lastLookupNotFound(q, connectorKindOf(r.provider), r.provider_request_key);
        return { entries, refunds, calls, audit, om, adj, notFound };
      });
      const pair = r.order_id ? receiptOrderAvailable(r.receipt_id, r.order_id, ent.entries.map((e: any) => ({ ...e, amount: money(e.amount) })), ent.refunds.map((x: any) => ({ ...x, amount: money(x.amount) }))) : null;
      // Giải thích hoàn ≠ giảm nghĩa vụ (AC26/AC27) bằng số thật của đơn
      let explain: Record<string, unknown> | null = null;
      if (ent.om) {
        const l = ent.om.ledger;
        const linked = r.adjustment_id ? ent.adj.find((x: any) => x.id === r.adjustment_id && x.status === "approved") : null;
        const amt = money(r.amount)!;
        const done = r.status === "succeeded";
        const netAfter = done ? l.net_allocated : dstr(D(l.net_allocated).minus(amt));
        const oblNoReduce = linked ? dstr(D(l.obligation).minus(D(money(linked.delta)!))) : l.obligation;
        const oblReduce = linked ? l.obligation : dstr(D(l.obligation).minus(amt));
        explain = {
          refund_done: done,
          original: l.original,
          adjustments_down: l.adjustments_down,
          obligation: l.obligation,
          gross_allocated: l.gross_allocated,
          refunded: l.refunded,
          net_allocated: l.net_allocated,
          receivable_now: l.receivable,
          refund_amount: amt,
          linked_adjustment: linked ? { id: linked.id, code: linked.code, delta: money(linked.delta) } : null,
          without_reduction: { obligation: oblNoReduce, net_allocated: netAfter, receivable: dstr(dmax(D(oblNoReduce).minus(D(netAfter)), 0)), label: "Chỉ hoàn, nghĩa vụ giữ nguyên (AC26)" },
          with_reduction: { obligation: oblReduce, net_allocated: netAfter, receivable: dstr(dmax(D(oblReduce).minus(D(netAfter)), 0)), label: "Hoàn đồng thời giảm nghĩa vụ hợp lệ (AC27)", requires: linked ? null : "Cần điều chỉnh đơn có duyệt (G1); hoàn không tự giảm nghĩa vụ" }
        };
      }
      const me = ctx.member.id;
      const canExec = ctx.has("refund.execute");
      const execReason = !canExec ? "Cần quyền thực hiện hoàn (tài chính)" : r.approved_by === me ? "Người duyệt không tự thực hiện lệnh hoàn" : r.requested_by === me ? "Người đề nghị không tự thực hiện lệnh hoàn" : !r.beneficiary_verified ? "Người thụ hưởng chưa được xác minh độc lập" : r.status === "approved" ? null : r.status === "failed" ? (ent.notFound ? null : "Tra soát kết quả trước khi thực hiện lại") : r.status === "unknown" || r.status === "processing" ? "Kết quả chưa rõ: tra soát trước, không gửi lệnh mới" : r.status === "pending_approval" ? "Chờ phê duyệt; duyệt không đồng nghĩa đã hoàn" : "Hồ sơ đã kết thúc";
      Object.assign(base, {
        provider_request_key: r.provider_request_key,
        balance: b ? { captured: b.captured, refunded: b.refunded, refund_in_flight: b.refund_in_flight, refundable: b.refundable, unallocated: b.unallocated } : null,
        pair: pair ? { allocated: pair.allocated, reserved: pair.reserved, available: pair.available } : null,
        reserved_now: IN_FLIGHT.includes(r.status) ? money(r.amount) : "0",
        other_refunds: ent.refunds.filter((x: any) => x.id !== r.id).map((x: any) => ({ id: x.id, code: x.code, amount: money(x.amount), status: x.status, status_label: REFUND_STATUS[x.status]?.label ?? x.status })),
        ledger_entries: ent.entries.filter((e: any) => e.refund_request_id === r.id).map((e: any) => ({ id: e.id, code: e.code, amount: money(e.amount), entry_type: e.entry_type, effective_date: e.effective_date })),
        connector_calls: ent.calls.map((c: any) => ({ operation: c.operation, outcome: c.outcome, external_id: c.external_id, error: c.error, at: iso(c.created_at) })),
        timeline: ent.audit.map((a: any) => ({ at: iso(a.occurred_at), action: a.action, summary: a.summary, reason: a.reason, actor: a.actor_name ?? lite(people, a.actor_id)?.display_name ?? a.actor_id, outcome: a.outcome })),
        obligation_explain: explain,
        segregation: { requested_by: r.requested_by, approved_by: r.approved_by, executed_by: r.executed_by, rule: "Người đề nghị, người duyệt, người thực hiện là ba người khác nhau" },
        actions: {
          execute: { allowed: !execReason, reason: execReason, retry: r.status === "failed" && ent.notFound, step_up: true },
          reconcile: { allowed: hasAny(ctx, "refund.execute", "reconcile.run") && ["unknown", "processing", "failed"].includes(r.status), reason: !hasAny(ctx, "refund.execute", "reconcile.run") ? "Cần quyền tài chính" : ["unknown", "processing", "failed"].includes(r.status) ? null : "Chỉ tra soát khi kết quả chưa rõ hoặc thất bại" },
          cancel: { allowed: ["pending_approval", "approved"].includes(r.status) && (r.requested_by === me || hasAny(ctx, "refund.execute", "approval.decide")), reason: ["pending_approval", "approved"].includes(r.status) ? null : "Chỉ huỷ hồ sơ chưa thực hiện" },
          verify_beneficiary: { allowed: !r.beneficiary_verified && ctx.has("bank_account.verify") && r.requested_by !== me && !["succeeded", "rejected", "cancelled"].includes(r.status), reason: r.beneficiary_verified ? "Đã xác minh" : !ctx.has("bank_account.verify") ? "Cần quyền xác minh tài khoản" : r.requested_by === me ? "Người đề nghị không tự xác minh" : null }
        },
        notes: ["Duyệt không đồng nghĩa đã hoàn: người thực hiện kiểm tra nguồn và kết quả, cần xác thực tăng cường.", "Hoàn đang chờ duyệt/đã duyệt/đang xử lý/chưa rõ đều giữ chỗ số tiền của khoản thu gốc."]
      });
    }
    out.push(base);
  }
  return out;
}

async function loadDispute(ctx: Ctx, id: string): Promise<Record<string, any>> {
  const params: unknown[] = [id];
  const row = (await ctx.q(`SELECT d.*, d.due_date::text AS due_s FROM disputes d WHERE (d.id = $1 OR d.code = $1) AND ${orderChildVisibilitySql(ctx, "d", params, ["ar.read", "dispute.manage", "refund.request"])}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

async function presentDisputes(ctx: Ctx, rows: Record<string, any>[], detail: boolean) {
  if (!rows.length) return [];
  const orders = await ctx.q<{ id: string; code: string; customer: string }>("SELECT o.id, o.code, c.display_name AS customer FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ANY($1)", [[...new Set(rows.map((r) => r.order_id))]]);
  const rcs = await ctx.q<{ id: string; code: string }>("SELECT id, code FROM receipts WHERE id = ANY($1)", [rows.map((r) => r.receipt_id).filter(Boolean)]);
  const people = await membersLite(ctx, rows.flatMap((r) => [r.owner_member_id, r.created_by]));
  const money_ = detail ? await ctx.tx((q) => loadOrderMoney(q, [...new Set(rows.map((r) => r.order_id))], ctx.today())) : new Map();
  const rems = detail ? await ctx.q<any>("SELECT id, code, order_id, status, pause_reason FROM reminders WHERE order_id = ANY($1) ORDER BY created_at DESC", [rows.map((r) => r.order_id)]) : [];
  const cbk = detail ? await ctx.q<any>("SELECT id, code, amount, status, beneficiary_ref FROM refund_requests WHERE beneficiary_ref = ANY($1)", [rows.map((r) => `chargeback:${r.id}`)]) : [];
  return rows.map((d) => {
    const st = DISPUTE_STATUS[d.status] ?? { label: d.status, tone: "neutral" };
    const o = orders.find((x) => x.id === d.order_id);
    const open = ["open", "reviewing"].includes(d.status);
    const m = money_.get(d.order_id);
    return {
      id: d.id,
      code: d.code,
      kind: d.kind,
      kind_label: d.kind === "chargeback" ? "Hoàn thanh toán (chargeback)" : "Tranh chấp",
      order: o ? { id: o.id, code: o.code, customer: o.customer } : null,
      receipt: d.receipt_id ? { id: d.receipt_id, code: rcs.find((x) => x.id === d.receipt_id)?.code ?? null } : null,
      source_label: `Tranh chấp ${o?.code ?? ""}`,
      amount: money(d.amount),
      status: d.status,
      status_label: st.label,
      status_tone: st.tone,
      reason: d.reason,
      evidence: d.evidence ?? [],
      due_date: d.due_s ? String(d.due_s).slice(0, 10) : null,
      owner: lite(people, d.owner_member_id),
      created_by: lite(people, d.created_by),
      pause_reminders: d.pause_reminders,
      pause_fulfillment: d.pause_fulfillment,
      resolution: d.resolution,
      resolved_at: iso(d.resolved_at),
      created_at: iso(d.created_at),
      dataset: d.dataset,
      version: d.version,
      note: "Tranh chấp không tự giảm nợ; nhắc thu tạm dừng theo chính sách",
      ...(detail
        ? {
            order_money: m ? { obligation: m.ledger.obligation, net_allocated: m.ledger.net_allocated, receivable: m.ledger.receivable, overdue: m.overdue } : null,
            reminders: rems.filter((r: any) => r.order_id === d.order_id).map((r: any) => ({ id: r.id, code: r.code, status: r.status, pause_reason: r.pause_reason })),
            chargeback_refunds: cbk.filter((x: any) => x.beneficiary_ref === `chargeback:${d.id}`).map((x: any) => ({ id: x.id, code: x.code, amount: money(x.amount), status: x.status })),
            next_states: Object.keys(DISPUTE_STATUS).filter((s) => ({ open: ["reviewing", "closed"], reviewing: ["resolved_customer", "resolved_merchant", "chargeback"], resolved_customer: ["closed"], resolved_merchant: ["closed"], chargeback: ["closed"], closed: [] } as Record<string, string[]>)[d.status]?.includes(s)).map((s) => ({ key: s, label: DISPUTE_STATUS[s].label })),
            can_manage: ctx.has("dispute.manage") && d.status !== "closed",
            open
          }
        : {})
    };
  });
}

// =====================================================================================================================
// Route
// =====================================================================================================================

export async function registerRefunds(app: FastifyInstance, _deps: ServerDeps) {
  registerApprovalHandler("refund_request", {
    label: "Hoàn tiền",
    async snapshot(q, objectId) {
      const r = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1", [objectId])).rows[0];
      if (!r) throw new DomainError("NOT_FOUND");
      const rc = (await q.query<{ code: string; amount: string }>("SELECT code, amount FROM receipts WHERE id = $1", [r.receipt_id])).rows[0];
      return { version: r.version, content_hash: refundHash(r), amount: money(r.amount), legal_entity_id: r.legal_entity_id, order_id: r.order_id, code: r.code, preview: { receipt_code: rc?.code ?? null, receipt_amount: money(rc?.amount), amount: money(r.amount), reason: r.reason, beneficiary_masked: r.beneficiary_masked, beneficiary_verified: r.beneficiary_verified, reduce_obligation: r.reduce_obligation, note: "Duyệt không đồng nghĩa đã hoàn; người khác thực hiện sau khi kiểm tra nguồn" } };
    },
    async onApproved(q, req, d) {
      const r = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
      if (!r) throw new DomainError("NOT_FOUND");
      assertTransition("refund", r.status, "approved");
      await q.query("UPDATE refund_requests SET status = 'approved', approved_by = $2, approval_id = $3, version = version + 1 WHERE id = $1", [r.id, d.decided_by, req.id]);
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: r.legal_entity_id, actor_id: d.decided_by, action: "refund.approved", object_type: "refund_request", object_id: r.id, summary: `Duyệt hoàn ${r.code} ${money(r.amount)} (chưa chuyển tiền; chờ người thực hiện khác)`, after: { status: "approved" }, trace_id: d.trace_id, at: d.at });
      await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: r.legal_entity_id, aggregate_type: "refund_request", aggregate_id: r.id, aggregate_version: r.version + 1, type: "RefundApproved", payload: { refund_id: r.id, amount: money(r.amount) }, correlation_id: d.trace_id, at: d.at });
      const execs = (await q.query<{ member_id: string }>("SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status = 'active' AND 'finance' = ANY(ms.roles) AND (m.legal_entity_ids IS NULL OR $1 = ANY(m.legal_entity_ids))", [r.legal_entity_id])).rows.map((x) => x.member_id).filter((m) => m !== d.decided_by && m !== r.requested_by);
      await notify(q, { tenant_id: d.tenant_id, member_ids: execs, category: "money", kind: "refund.ready_to_execute", title: `${r.code} đã duyệt, chờ thực hiện hoàn ${money(r.amount)}`, link: `/refunds/${r.id}`, object_type: "refund_request", object_id: r.id, actor_member_id: d.decided_by, at: d.at, priority: "high" });
    },
    async onRejected(q, req, d) {
      const r = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
      if (!r || r.status !== "pending_approval") return;
      await q.query("UPDATE refund_requests SET status = 'rejected', failure_reason = $2, version = version + 1 WHERE id = $1", [r.id, `${d.decision === "changes_requested" ? "Yêu cầu sửa" : "Không duyệt"}: ${d.reason ?? ""}`.slice(0, 500)]);
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: r.legal_entity_id, actor_id: d.decided_by, action: "refund.rejected", object_type: "refund_request", object_id: r.id, summary: `Hoàn ${r.code} không được duyệt; giải phóng phần giữ chỗ ${money(r.amount)}`, reason: d.reason, trace_id: d.trace_id, at: d.at });
    },
    link: (req) => `/refunds/${req.object_id}`
  });

  // ---------------------------------------------------------------- M25 danh sách hoàn + tranh chấp
  app.get("/api/v1/refunds", async (req, reply) => {
    const ctx = req.ctx;
    if (!hasAny(ctx, "refund.request", "refund.execute", "approval.decide", "dispute.manage")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem hoàn tiền");
    const qy = z.object({ status: z.string().max(40).optional(), dataset: z.string().max(20).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = refundVisibilitySql(ctx, "f", params);
    if (qy.status === "open") where += " AND f.status IN ('pending_approval','approved','processing','unknown','failed')";
    else if (qy.status && qy.status !== "all") {
      params.push(qy.status);
      where += ` AND f.status = $${params.length}`;
    }
    if (qy.dataset && qy.dataset !== "all") {
      params.push(qy.dataset);
      where += ` AND f.dataset = $${params.length}`;
    }
    const rows = await ctx.q<RefundRow>(`SELECT f.* FROM refund_requests f WHERE ${where} ORDER BY f.created_at`, params);
    const dp: unknown[] = [];
    let dWhere = orderChildVisibilitySql(ctx, "d", dp, ["ar.read", "dispute.manage", "refund.request"]);
    if (qy.dataset && qy.dataset !== "all") {
      dp.push(qy.dataset);
      dWhere += ` AND d.dataset = $${dp.length}`;
    }
    const ds = await ctx.q(`SELECT d.*, d.due_date::text AS due_s FROM disputes d WHERE ${dWhere} ORDER BY d.created_at`, dp);
    const refunds = await presentRefunds(ctx, rows, false);
    const sum = (f: (r: RefundRow) => boolean, ds2?: string) => dstr(dsum(rows.filter((r) => f(r) && (!ds2 || r.dataset === ds2)).map((r) => money(r.amount)!)));
    return sendOk(reply, {
      refunds,
      disputes: await presentDisputes(ctx, ds, false),
      summary: {
        reserved: { "DEMO-A": sum((r) => IN_FLIGHT.includes(r.status), "DEMO-A"), SCENARIO: sum((r) => IN_FLIGHT.includes(r.status), "SCENARIO"), LIVE: sum((r) => IN_FLIGHT.includes(r.status), "LIVE") },
        succeeded: { "DEMO-A": sum((r) => r.status === "succeeded", "DEMO-A"), SCENARIO: sum((r) => r.status === "succeeded", "SCENARIO"), LIVE: sum((r) => r.status === "succeeded", "LIVE") },
        unknown_count: rows.filter((r) => r.status === "unknown").length,
        pending_approval_count: rows.filter((r) => r.status === "pending_approval").length,
        open_disputes: ds.filter((d: any) => ["open", "reviewing"].includes(d.status)).length
      },
      notes: ["Duyệt hoàn và chuyển tiền là hai bước riêng. Khoản đang xử lý cần được kiểm tra kết quả trước khi gửi lại.", "RF-205, GATE-001 là fixture tình huống riêng, không cộng vào DEMO-A.", "Hoàn tiền không tự giảm nghĩa vụ; giảm nghĩa vụ là điều chỉnh đơn có duyệt."],
      can: { request: ctx.has("refund.request"), execute: ctx.has("refund.execute"), dispute: hasAny(ctx, "dispute.manage", "order.adjust.request") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.get("/api/v1/refunds/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = await loadRefund(ctx, id);
    const [out] = await presentRefunds(ctx, [r], true);
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), version: r.version, freshness: "fresh" }));
  });

  /** Nguồn hoàn: khoản thu đã xác nhận trong quyền + số còn hoàn được, phần đã phân bổ từng đơn (đã trừ giữ chỗ). */
  app.get("/api/v1/refund-sources", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("refund.request");
    const qy = z.object({ order_id: z.string().max(80).optional(), q: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = `r.status = 'confirmed' AND ${receiptVisibilitySql(ctx, "r", params)}`;
    if (qy.order_id) {
      const o = await requireOrder(ctx, qy.order_id);
      params.push(o.id);
      where += ` AND EXISTS (SELECT 1 FROM allocations a WHERE a.receipt_id = r.id AND a.order_id = $${params.length})`;
    }
    if (qy.q?.trim()) {
      params.push(`%${qy.q.trim().toUpperCase()}%`);
      where += ` AND upper(r.code) LIKE $${params.length}`;
    }
    const rows = await ctx.q<any>(`SELECT r.id, r.code, r.amount, r.txn_date::text AS txn_date, r.legal_entity_id, r.dataset, p.provider, p.external_transaction_id, p.counterparty_masked FROM receipts r LEFT JOIN provider_transactions p ON p.id = r.provider_transaction_id WHERE ${where} ORDER BY r.txn_date DESC LIMIT 50`, params);
    const op: unknown[] = [];
    const visibleOrders = new Set((await ctx.q<{ id: string }>(`SELECT o.id FROM orders o WHERE ${orderVisibilitySql(ctx, "o", op)}`, op)).map((x) => x.id));
    const data = await ctx.tx(async (q) => {
      const bal = await loadReceiptBalances(q, rows.map((r) => r.id));
      const entries = rows.length ? (await q.query<any>("SELECT a.receipt_id, a.order_id, a.amount, a.entry_type, a.status, o.code AS order_code FROM allocations a JOIN orders o ON o.id = a.order_id WHERE a.receipt_id = ANY($1)", [rows.map((r) => r.id)])).rows : [];
      const refunds = rows.length ? (await q.query<any>("SELECT receipt_id, order_id, amount, status FROM refund_requests WHERE receipt_id = ANY($1)", [rows.map((r) => r.id)])).rows : [];
      return rows.map((r) => {
        const b = bal.get(r.id)!;
        const orderIds = [...new Set(entries.filter((e: any) => e.receipt_id === r.id).map((e: any) => e.order_id as string))];
        return {
          id: r.id,
          code: r.code,
          amount: money(r.amount),
          txn_date: String(r.txn_date).slice(0, 10),
          dataset: r.dataset,
          provider: r.provider,
          external_id: r.external_transaction_id,
          source_beneficiary_masked: r.counterparty_masked,
          refundable: b.refundable,
          unallocated_available: b.available_to_allocate,
          orders: orderIds.filter((oid) => visibleOrders.has(oid)).map((oid) => {
            const p = receiptOrderAvailable(r.id, oid, entries.filter((e: any) => e.receipt_id === r.id).map((e: any) => ({ ...e, amount: money(e.amount) })), refunds.filter((x: any) => x.receipt_id === r.id).map((x: any) => ({ ...x, amount: money(x.amount) })));
            return { order_id: oid, order_code: entries.find((e: any) => e.order_id === oid)?.order_code, allocated: p.allocated, reserved: p.reserved, available: dstr(dmax(D(p.available).lt(D(b.refundable)) ? p.available : b.refundable, 0)) };
          })
        };
      });
    });
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/refund-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /refund-requests", async () => {
      const ctx = req.ctx;
      ctx.require("refund.request");
      const body = z.strictObject({ receipt_id: z.string().max(80), order_id: z.string().max(80).nullable().optional(), amount: zPositiveMoney, reason: zReason, beneficiary_ref: z.string().trim().min(3).max(120), beneficiary_masked: z.string().trim().max(160).optional(), reduce_obligation: z.boolean().optional() }).parse(req.body ?? {});
      const receipt = await requireReceipt(ctx, body.receipt_id);
      if (receipt.status !== "confirmed") throw new DomainError("GATE_FAILED", "Chỉ hoàn từ khoản thu đã xác nhận", { context: { missing: [{ key: "receipt_confirmed", label: "Khoản thu đã xác nhận bằng nguồn tin cậy" }] } });
      const order = body.order_id ? await requireOrder(ctx, body.order_id, "read") : null;
      if (order && order.legal_entity_id !== receipt.legal_entity_id) throw new DomainError("CURRENCY_MISMATCH", "Khoản thu và đơn khác pháp nhân");
      if (!order && ctx.scope !== "legal_entity") throw new DomainError("VALIDATION_FAILED", "Chọn đơn đã nhận khoản thu này", { fieldErrors: { order_id: "Bắt buộc với phạm vi của bạn" } });
      if (body.reduce_obligation && !order) throw new DomainError("VALIDATION_FAILED", "Giảm nghĩa vụ chỉ áp khi hoàn gắn đơn", { fieldErrors: { reduce_obligation: "Cần chọn đơn" } });
      const src = (await ctx.q<{ provider: string; merchant_account: string; external_transaction_id: string; counterparty_masked: string | null }>("SELECT provider, merchant_account, external_transaction_id, counterparty_masked FROM provider_transactions WHERE id = $1", [receipt.provider_transaction_id]))[0];
      if (!src) throw new DomainError("CAPABILITY_UNAVAILABLE", "Khoản thu không có giao dịch nguồn (tiền mặt): hoàn theo quy trình quỹ riêng");
      const toSource = body.beneficiary_ref === "source";
      if (!toSource && !body.beneficiary_masked) throw new DomainError("VALIDATION_FAILED", "Nhập bản che tài khoản người thụ hưởng", { fieldErrors: { beneficiary_masked: "Bắt buộc" } });
      if (!toSource && /\d{6,}/.test(body.beneficiary_masked ?? "")) throw new DomainError("VALIDATION_FAILED", "Chỉ gửi bản che tài khoản (không gửi số tài khoản đầy đủ)", { fieldErrors: { beneficiary_masked: "Che bớt số tài khoản" } });
      const beneficiaryRef = toSource ? `source:${src.external_transaction_id}` : body.beneficiary_ref;
      const beneficiaryMasked = toSource ? `Hoàn về nguồn đã chuyển · ${src.counterparty_masked ?? "tài khoản gốc"}` : body.beneficiary_masked!;
      const id = newId("rf");
      const idemKey = String(req.headers["idempotency-key"] ?? id);
      const out = await ctx.tx(async (q) => {
        const st = await lockReceipt(q, receipt.id);
        const pair = order ? pairAvailable(st, order.id) : null;
        if (order && D(pair!.allocated).lte(0)) throw new DomainError("VALIDATION_FAILED", `Khoản thu ${receipt.code} chưa phân bổ vào ${order.code}`, { fieldErrors: { order_id: "Không có phần phân bổ" } });
        const chk = checkRefund(st.balance, body.amount, pair);
        if (!chk.ok) throw new DomainError("INSUFFICIENT_AVAILABLE", `${chk.reason}: còn hoàn được tối đa ${chk.limit}`, { context: { available: chk.limit, refundable: st.balance.refundable, in_flight: st.balance.refund_in_flight } });
        const code = await freeCode(q, ctx.tenant.id, receipt.legal_entity_id, "refund", prefixFor(receipt.legal_entity_id, "RF"), "refund_requests");
        await q.query(
          "INSERT INTO refund_requests (id, tenant_id, legal_entity_id, code, receipt_id, order_id, amount, currency, reason, reduce_obligation, beneficiary_ref, beneficiary_masked, beneficiary_verified, status, idempotency_key, provider, provider_request_key, requested_by, dataset, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending_approval',$14,$15,$16,$17,$18,$19,1)",
          [id, ctx.tenant.id, receipt.legal_entity_id, code, receipt.id, order?.id ?? null, body.amount, receipt.currency, body.reason, Boolean(body.reduce_obligation), beneficiaryRef, beneficiaryMasked, toSource, `${ctx.tenant.id}:${ctx.user.id}:${idemKey}`, src.provider, `rfk_${id}`, ctx.member.id, receipt.dataset, ctx.nowIso()]
        );
        const ap = await createApprovalRequest(q, ctx, { object_type: "refund_request", object_id: id, object_code: code, order_id: order?.id ?? null, object_version: 1, content_hash: refundHash({ id, amount: body.amount, receipt_id: receipt.id, beneficiary_ref: beneficiaryRef }), title: `Hoàn tiền ${code}${order ? ` · ${order.code}` : ""}`, summary: `${body.amount} từ ${receipt.code} · ${beneficiaryMasked}${body.reduce_obligation ? " · đề nghị kèm giảm nghĩa vụ (điều chỉnh đơn riêng)" : ""}`, amount: body.amount, currency: receipt.currency, legal_entity_id: receipt.legal_entity_id, dataset: receipt.dataset });
        await q.query("UPDATE refund_requests SET approval_id = $2 WHERE id = $1", [id, ap.id]);
        await ctx.audit(q, { action: "refund.requested", object_type: "refund_request", object_id: id, summary: `Đề nghị hoàn ${code} ${body.amount} từ ${receipt.code}${order ? ` (${order.code})` : ""}; giữ chỗ ngay, chờ duyệt ${ap.code}`, reason: body.reason, after: { status: "pending_approval", amount: body.amount, refundable_after: dstr(D(st.balance.refundable).minus(body.amount)) } });
        await ctx.outbox(q, { aggregate_type: "refund_request", aggregate_id: id, aggregate_version: 1, type: "RefundRequested", payload: { refund_id: id, code, amount: body.amount, receipt_id: receipt.id, order_id: order?.id ?? null, reduce_obligation: Boolean(body.reduce_obligation) } });
        return { code };
      });
      const [data] = await presentRefunds(ctx, [await loadRefund(ctx, id)], true);
      ctx.emit({ to: "tenant", type: "refund.updated", data: { id } });
      return { status: 201, body: { data: { ...data, code: out.code }, meta: ctx.meta({ version: 1 }) } };
    }, { required: true })
  );

  app.post("/api/v1/refund-requests/:id/verify-beneficiary", async (req, reply) =>
    withIdempotency(req, reply, "POST /refund-requests/:id/verify-beneficiary", async () => {
      const ctx = req.ctx;
      ctx.require("bank_account.verify");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ method: z.string().trim().min(5).max(200), evidence_ref: z.string().trim().min(3).max(200) }).parse(req.body ?? {});
      const r = await loadRefund(ctx, id);
      if (r.requested_by === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người đề nghị không tự xác minh người thụ hưởng");
      if (r.beneficiary_verified) throw new DomainError("CONFLICT", "Người thụ hưởng đã được xác minh");
      if (["succeeded", "rejected", "cancelled"].includes(r.status)) throw new DomainError("CONFLICT", "Hồ sơ đã kết thúc");
      await ctx.tx(async (q) => {
        await q.query("UPDATE refund_requests SET beneficiary_verified = true WHERE id = $1 AND beneficiary_verified = false", [r.id]);
        await ctx.audit(q, { action: "refund.beneficiary_verified", object_type: "refund_request", object_id: r.id, summary: `Xác minh độc lập người thụ hưởng ${r.code}: ${body.method}`, reason: body.evidence_ref });
      });
      const [data] = await presentRefunds(ctx, [await loadRefund(ctx, r.id)], true);
      ctx.emit({ to: "tenant", type: "refund.updated", data: { id: r.id } });
      return { status: 200, body: { data, meta: ctx.meta({ version: r.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/refund-requests/:id/execute", async (req, reply) =>
    withIdempotency(req, reply, "POST /refund-requests/:id/execute", async () => {
      const ctx = req.ctx;
      ctx.require("refund.execute");
      const stepUpAt = ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = await loadRefund(ctx, id);
      assertVersion(r.version, body.expected_version, `Hồ sơ hoàn ${r.code}`);
      const me = ctx.member.id;
      if (r.approved_by === me || r.requested_by === me) {
        await ctx.tx((q) => ctx.audit(q, { action: "refund.execute_denied", object_type: "refund_request", object_id: r.id, summary: `Từ chối thực hiện ${r.code}: người ${r.approved_by === me ? "duyệt" : "đề nghị"} không tự thực hiện`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", r.approved_by === me ? "Người duyệt không tự thực hiện lệnh hoàn" : "Người đề nghị không tự thực hiện lệnh hoàn");
      }
      if (!r.beneficiary_verified) throw new DomainError("GATE_FAILED", "Người thụ hưởng chưa được xác minh độc lập", { context: { missing: [{ key: "beneficiary_verified", label: "Xác minh người thụ hưởng" }] } });
      if (r.status === "unknown" || r.status === "processing") throw new DomainError("OUTCOME_UNKNOWN", "Kết quả lần gửi trước chưa rõ: tra soát theo mã yêu cầu trước, không gửi lệnh mới");
      const kind = connectorKindOf(r.provider);
      const retry = r.status === "failed";
      if (retry && !(await ctx.tx((q) => lastLookupNotFound(q, kind, r.provider_request_key)))) throw new DomainError("OUTCOME_UNKNOWN", "Tra soát kết quả trước khi thực hiện lại (chỉ thử lại khi tra cứu không thấy lệnh)");
      if (!retry && r.status !== "approved") throw new DomainError("CONFLICT", r.status === "pending_approval" ? "Hồ sơ chưa được duyệt" : `Hồ sơ ở trạng thái ${REFUND_STATUS[r.status]?.label ?? r.status}`);
      // Bước 1: chuyển sang "Đang xử lý" (commit trước khi gọi ra ngoài; request key đã lưu từ lúc lập)
      await ctx.tx(async (q) => {
        const st = await lockReceipt(q, r.receipt_id);
        if (st.receipt.status !== "confirmed") throw new DomainError("GATE_FAILED", "Khoản thu gốc không còn ở trạng thái đã xác nhận", { context: { missing: [{ key: "receipt", label: "Khoản thu đã xác nhận" }] } });
        if (retry) {
          assertTransition("refund", "failed", "approved");
          const chk = checkRefund(st.balance, money(r.amount)!, r.order_id ? pairAvailable(st, r.order_id) : null);
          if (!chk.ok) throw new DomainError("INSUFFICIENT_AVAILABLE", `Không còn đủ số để hoàn lại: tối đa ${chk.limit}`, { context: { available: chk.limit } });
        }
        assertTransition("refund", "approved", "processing");
        const u = await q.query("UPDATE refund_requests SET status = 'processing', executed_by = $3, executed_at = $4, failure_reason = NULL, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [r.id, body.expected_version, me, ctx.nowIso()]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ hoàn đã thay đổi; tải lại", { currentVersion: r.version + 1 });
        await ctx.audit(q, { action: retry ? "refund.retry_started" : "refund.execute_started", object_type: "refund_request", object_id: r.id, summary: `${retry ? "Thực hiện lại (cùng mã yêu cầu" : "Gửi lệnh hoàn (mã yêu cầu"} ${r.provider_request_key}) ${r.code} ${money(r.amount)}; xác thực lại lúc ${stepUpAt}`, before: { status: r.status }, after: { status: "processing" } });
      });
      // Bước 2: gọi nhà cung cấp (mô phỏng). Timeout → Chưa rõ kết quả, KHÔNG tạo mã hoàn mới.
      const at = ctx.nowIso();
      const today = businessDate(ctx, at);
      const result = await ctx.tx(async (q) => {
        const call = await callExternal<{ amount: string }>(q, { tenantId: ctx.tenant.id, kind, operation: "refund", requestKey: r.provider_request_key, object: { type: "refund_request", id: r.id }, actor: me, at, payload: { amount: money(r.amount), currency: r.currency, refund_code: r.code }, exec: () => ({ external_id: `${kind === "bank" ? "BNK" : "GATE"}-RF-${today.replace(/-/g, "")}-${r.code}`, state: "succeeded", data: { amount: money(r.amount)! } }) });
        const fresh = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1", [r.id])).rows[0];
        if (call.outcome === "ok" && call.state === "succeeded") {
          await completeRefund(q, fresh, { externalId: call.external_id!, tenantId: ctx.tenant.id, actor: me, at, today, traceId: ctx.traceId });
          return { outcome: "succeeded" as const, message: "Nhà cung cấp xác nhận đã hoàn" };
        }
        if (call.outcome === "timeout") {
          await markRefund(q, fresh, "unknown", { tenantId: ctx.tenant.id, actor: me, at, traceId: ctx.traceId, reason: "Hết thời gian chờ phản hồi: kết quả chưa rõ. Tra soát theo mã yêu cầu trước khi thử lại; không tạo mã hoàn mới." });
          return { outcome: "unknown" as const, message: "Kết quả chưa rõ: bấm Tra soát để kiểm tra với nhà cung cấp" };
        }
        await markRefund(q, fresh, "failed", { tenantId: ctx.tenant.id, actor: me, at, traceId: ctx.traceId, reason: `Nhà cung cấp trả lỗi: ${call.error ?? "không rõ"}. Tra soát trước khi thực hiện lại.` });
        return { outcome: "failed" as const, message: call.error ?? "Nhà cung cấp trả lỗi" };
      });
      const [data] = await presentRefunds(ctx, [await loadRefund(ctx, r.id)], true);
      ctx.emit({ to: "tenant", type: "refund.updated", data: { id: r.id } });
      if (result.outcome === "succeeded") ctx.emit({ to: "tenant", type: "allocation.updated", data: { order_id: r.order_id } });
      return { status: 200, body: { data: { outcome: result.outcome, message: result.message, refund: data }, meta: ctx.meta({ version: (data as { version: number }).version }) } };
    }, { required: true })
  );

  /** Tra soát theo provider_request_key: thấy thành công → ghi nhận; thấy thất bại → thất bại; không thấy → cho thực hiện lại cùng key. */
  app.post("/api/v1/refund-requests/:id/reconcile", async (req, reply) =>
    withIdempotency(req, reply, "POST /refund-requests/:id/reconcile", async () => {
      const ctx = req.ctx;
      ctx.requireAny("refund.execute", "reconcile.run");
      const { id } = req.params as { id: string };
      z.strictObject({ note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const r = await loadRefund(ctx, id);
      if (!["unknown", "processing", "failed"].includes(r.status)) throw new DomainError("CONFLICT", "Chỉ tra soát khi kết quả chưa rõ hoặc thất bại");
      const kind = connectorKindOf(r.provider);
      const at = ctx.nowIso();
      const today = businessDate(ctx, at);
      const result = await ctx.tx(async (q) => {
        const look = await lookupExternal<{ amount?: string }>(q, { tenantId: ctx.tenant.id, kind, operation: "refund", requestKey: r.provider_request_key, object: { type: "refund_request", id: r.id }, actor: ctx.member.id, at });
        const fresh = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE", [r.id])).rows[0];
        if (look.found && look.state === "succeeded") {
          if (fresh.status === "failed") {
            await writeAudit(q, { tenant_id: ctx.tenant.id, legal_entity_id: r.legal_entity_id, actor_id: ctx.member.id, action: "refund.late_success", object_type: "refund_request", object_id: r.id, summary: `${r.code}: nhà cung cấp báo đã hoàn sau khi ghi thất bại; cần xử lý thủ công`, trace_id: ctx.traceId, at });
            return { outcome: "manual_review" as const, found: true, message: "Nhà cung cấp báo đã hoàn sau khi hồ sơ ghi thất bại: cần xử lý thủ công, không gửi lại" };
          }
          await completeRefund(q, fresh, { externalId: look.external_id!, tenantId: ctx.tenant.id, actor: ctx.member.id, at, today, traceId: ctx.traceId });
          return { outcome: "succeeded" as const, found: true, message: `Tra soát thấy lệnh đã thực hiện (${look.external_id}); ghi nhận thành công, không tạo mã hoàn mới` };
        }
        if (look.found && look.state === "failed") {
          await markRefund(q, fresh, "failed", { tenantId: ctx.tenant.id, actor: ctx.member.id, at, traceId: ctx.traceId, reason: "Tra soát: nhà cung cấp báo lệnh hoàn thất bại" });
          return { outcome: "failed" as const, found: true, message: "Nhà cung cấp báo thất bại" };
        }
        const reason = "Tra soát không thấy lệnh ở nhà cung cấp: lệnh chưa được thực hiện. Có thể thực hiện lại với CÙNG mã yêu cầu.";
        if (fresh.status === "failed") await q.query("UPDATE refund_requests SET last_checked_at = $2, failure_reason = $3 WHERE id = $1", [r.id, at, reason]);
        else await markRefund(q, fresh, "failed", { tenantId: ctx.tenant.id, actor: ctx.member.id, at, traceId: ctx.traceId, reason });
        await writeAudit(q, { tenant_id: ctx.tenant.id, legal_entity_id: r.legal_entity_id, actor_id: ctx.member.id, action: "refund.lookup_not_found", object_type: "refund_request", object_id: r.id, summary: `${r.code}: tra soát theo ${r.provider_request_key} không thấy lệnh`, trace_id: ctx.traceId, at });
        return { outcome: "not_found" as const, found: false, message: reason };
      });
      const [data] = await presentRefunds(ctx, [await loadRefund(ctx, r.id)], true);
      ctx.emit({ to: "tenant", type: "refund.updated", data: { id: r.id } });
      return { status: 200, body: { data: { ...result, refund: data }, meta: ctx.meta({ version: (data as { version: number }).version }) } };
    }, { required: true })
  );

  app.post("/api/v1/refund-requests/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /refund-requests/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = await loadRefund(ctx, id);
      if (r.requested_by !== ctx.member.id && !hasAny(ctx, "refund.execute", "approval.decide")) throw new DomainError("SCOPE_DENIED", "Chỉ người đề nghị hoặc tài chính được huỷ hồ sơ hoàn");
      assertVersion(r.version, body.expected_version, `Hồ sơ hoàn ${r.code}`);
      assertTransition("refund", r.status, "cancelled");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE refund_requests SET status = 'cancelled', failure_reason = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [r.id, body.expected_version, `Huỷ: ${body.reason}`]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ hoàn đã thay đổi; tải lại", { currentVersion: r.version + 1 });
        await expirePendingFor(q, ctx, "refund_request", r.id, `Huỷ hồ sơ hoàn: ${body.reason}`);
        await ctx.audit(q, { action: "refund.cancelled", object_type: "refund_request", object_id: r.id, summary: `Huỷ ${r.code}; giải phóng phần giữ chỗ ${money(r.amount)}`, reason: body.reason, before: { status: r.status }, after: { status: "cancelled" } });
        await ctx.outbox(q, { aggregate_type: "refund_request", aggregate_id: r.id, aggregate_version: r.version + 1, type: "RefundCancelled", payload: { refund_id: r.id, amount: money(r.amount) } });
      });
      const [data] = await presentRefunds(ctx, [await loadRefund(ctx, r.id)], true);
      ctx.emit({ to: "tenant", type: "refund.updated", data: { id: r.id } });
      ctx.emit({ to: "tenant", type: "approval.updated", data: {} });
      return { status: 200, body: { data, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Tranh chấp
  app.get("/api/v1/disputes", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ status: z.string().max(40).optional(), order_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = orderChildVisibilitySql(ctx, "d", params, ["ar.read", "dispute.manage", "refund.request"]);
    if (qy.status === "open") where += " AND d.status IN ('open','reviewing')";
    else if (qy.status && qy.status !== "all") {
      params.push(qy.status);
      where += ` AND d.status = $${params.length}`;
    }
    if (qy.order_id) {
      params.push(qy.order_id);
      where += ` AND d.order_id = $${params.length}`;
    }
    const rows = await ctx.q(`SELECT d.*, d.due_date::text AS due_s FROM disputes d WHERE ${where} ORDER BY d.created_at DESC`, params);
    return sendOk(reply, await presentDisputes(ctx, rows, false), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/disputes/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const d = await loadDispute(ctx, id);
    const [out] = await presentDisputes(ctx, [d], true);
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), version: d.version }));
  });

  app.post("/api/v1/disputes", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes", async () => {
      const ctx = req.ctx;
      ctx.requireAny("dispute.manage", "order.adjust.request");
      const body = z.strictObject({ order_id: z.string().max(80), receipt_id: z.string().max(80).nullable().optional(), kind: z.enum(["dispute", "chargeback"]).optional(), amount: zPositiveMoney, reason: zReason, due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), owner_member_id: z.string().max(80).nullable().optional(), pause_reminders: z.boolean().optional(), pause_fulfillment: z.boolean().optional(), evidence: z.array(z.strictObject({ label: z.string().trim().min(2).max(200), ref: z.string().trim().min(2).max(200) })).max(20).optional() }).parse(req.body ?? {});
      const order = await requireOrder(ctx, body.order_id, "read");
      const m = await ctx.tx((q) => loadOrderMoney(q, [order.id], ctx.today()));
      const obl = m.get(order.id)?.ledger.obligation ?? "0";
      if (D(body.amount).gt(D(obl))) throw new DomainError("VALIDATION_FAILED", `Số tiền tranh chấp vượt nghĩa vụ hiện tại (${obl})`, { fieldErrors: { amount: "Vượt nghĩa vụ" } });
      if (body.receipt_id) {
        const rc = await requireReceipt(ctx, body.receipt_id);
        const linked = await ctx.q("SELECT 1 FROM allocations WHERE receipt_id = $1 AND order_id = $2 LIMIT 1", [rc.id, order.id]);
        if (!linked.length) throw new DomainError("VALIDATION_FAILED", "Khoản thu chưa phân bổ vào đơn này", { fieldErrors: { receipt_id: "Không liên quan đơn" } });
      }
      const owner = body.owner_member_id ?? (ctx.has("dispute.manage") ? ctx.member.id : null);
      const pauseRem = body.pause_reminders ?? true;
      const id = newId("ds");
      const paused: string[] = [];
      const code = await ctx.tx(async (q) => {
        const code = await freeCode(q, ctx.tenant.id, order.legal_entity_id, "dispute", prefixFor(order.legal_entity_id, "DS"), "disputes");
        await q.query("INSERT INTO disputes (id, tenant_id, legal_entity_id, code, order_id, receipt_id, kind, amount, status, reason, evidence, due_date, owner_member_id, pause_reminders, pause_fulfillment, created_by, created_at, dataset, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10,$11,$12,$13,$14,$15,$16,$17,1)", [id, ctx.tenant.id, order.legal_entity_id, code, order.id, body.receipt_id ?? null, body.kind ?? "dispute", body.amount, body.reason, JSON.stringify(body.evidence ?? []), body.due_date ?? null, owner, pauseRem, Boolean(body.pause_fulfillment), ctx.member.id, ctx.nowIso(), order.dataset]);
        if (pauseRem) {
          const rows = (await q.query<{ id: string; code: string; status: string }>("SELECT id, code, status FROM reminders WHERE order_id = $1 AND status = 'scheduled'", [order.id])).rows;
          for (const r of rows) {
            await q.query("UPDATE reminders SET status = 'paused', pause_reason = $2, version = version + 1 WHERE id = $1", [r.id, `Tranh chấp ${code} đang mở: tạm dừng nhắc theo chính sách`]);
            paused.push(r.code);
          }
        }
        await ctx.audit(q, { action: "dispute.opened", object_type: "dispute", object_id: id, summary: `Mở tranh chấp ${code} cho ${order.code}: ${body.amount}${paused.length ? `; tạm dừng nhắc ${paused.join(", ")}` : ""}; nợ không đổi`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "dispute", aggregate_id: id, aggregate_version: 1, type: "DisputeOpened", payload: { dispute_id: id, order_id: order.id, amount: body.amount, pause_reminders: pauseRem, pause_fulfillment: Boolean(body.pause_fulfillment) } });
        if (owner) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner], category: "money", kind: "dispute.opened", title: `${code}: tranh chấp ${order.code} cần xử lý`, link: `/refunds?dispute=${id}`, object_type: "dispute", object_id: id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
        return code;
      });
      const [out] = await presentDisputes(ctx, [await loadDispute(ctx, id)], true);
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id } });
      if (paused.length) ctx.emit({ to: "tenant", type: "reminder.updated", data: {} });
      return { status: 201, body: { data: { ...out, code, reminders_paused: paused }, meta: ctx.meta({ version: 1 }) } };
    }, { required: true })
  );

  app.post("/api/v1/disputes/:id/transition", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes/:id/transition", async () => {
      const ctx = req.ctx;
      ctx.require("dispute.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ to: z.enum(["reviewing", "resolved_customer", "resolved_merchant", "chargeback", "closed"]), reason: zReason, resolution: z.string().trim().max(2000).optional(), expected_version: z.number().int().min(1), receipt_id: z.string().max(80).optional() }).parse(req.body ?? {});
      const d = await loadDispute(ctx, id);
      assertVersion(d.version, body.expected_version, `Tranh chấp ${d.code}`);
      assertTransition("dispute", d.status, body.to);
      if (["resolved_customer", "resolved_merchant", "chargeback"].includes(body.to) && (body.resolution ?? "").length < 5) throw new DomainError("VALIDATION_FAILED", "Ghi kết quả giải quyết", { fieldErrors: { resolution: "Bắt buộc" } });
      const receiptId = body.receipt_id ?? d.receipt_id;
      let stepUpAt: string | null = null;
      if (body.to === "chargeback") {
        stepUpAt = ctx.requireStepUp();
        if (!receiptId) throw new DomainError("GATE_FAILED", "Chargeback cần khoản thu bị hoàn thanh toán", { context: { missing: [{ key: "receipt_id", label: "Khoản thu gốc" }] } });
        await requireReceipt(ctx, receiptId);
      }
      const res = await ctx.tx(async (q) => {
        let refundCode: string | null = null;
        if (body.to === "chargeback") {
          // Chargeback được xác nhận: bút toán hoàn tương ứng (không xoá lịch sử dịch vụ) + việc đánh giá lại quyền lợi
          const st = await lockReceipt(q, receiptId!);
          const pair = pairAvailable(st, d.order_id);
          const amt = money(d.amount)!;
          const chk = checkRefund(st.balance, amt, pair);
          if (!chk.ok) throw new DomainError("INSUFFICIENT_AVAILABLE", `Không ghi được bút toán chargeback: phần đã phân bổ còn ${chk.limit}`, { context: { available: chk.limit } });
          const rid = newId("rf");
          refundCode = await freeCode(q, ctx.tenant.id, d.legal_entity_id, "refund", prefixFor(d.legal_entity_id, "RF"), "refund_requests");
          const src = (await q.query<{ provider: string }>("SELECT p.provider FROM receipts r JOIN provider_transactions p ON p.id = r.provider_transaction_id WHERE r.id = $1", [receiptId])).rows[0];
          await q.query("INSERT INTO refund_requests (id, tenant_id, legal_entity_id, code, receipt_id, order_id, amount, currency, reason, reduce_obligation, beneficiary_ref, beneficiary_masked, beneficiary_verified, status, idempotency_key, provider, provider_request_key, requested_by, completed_at, dataset, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'VND',$8,false,$9,'Hoàn thanh toán qua nhà cung cấp (chargeback)',true,'processing',$10,$11,$12,$13,NULL,$14,$15,1)", [rid, ctx.tenant.id, d.legal_entity_id, refundCode, receiptId, d.order_id, amt, `Chargeback được xác nhận · ${d.code}`, `chargeback:${d.id}`, `cbk:${d.id}`, src?.provider ?? "bank_demo", `cbk_${d.id}`, ctx.member.id, d.dataset, ctx.nowIso()]);
          const rf = (await q.query<RefundRow>("SELECT * FROM refund_requests WHERE id = $1", [rid])).rows[0];
          await completeRefund(q, rf, { externalId: `CBK-${d.code}`, tenantId: ctx.tenant.id, actor: ctx.member.id, at: ctx.nowIso(), today: ctx.today(), traceId: ctx.traceId });
          const o = (await q.query<{ code: string }>("SELECT code FROM orders WHERE id = $1", [d.order_id])).rows[0];
          await q.query("INSERT INTO work_items (id, tenant_id, legal_entity_id, kind, title, object_type, object_id, object_code, order_id, assignee_role, priority, due_at, status, status_label, link, dedupe_key, created_at) VALUES ($1,$2,$3,'entitlement_review',$4,'dispute',$5,$6,$7,'operations','high',$8,'open','Chờ đánh giá lại quyền lợi',$9,$10,$11) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING", [newId("wi"), ctx.tenant.id, d.legal_entity_id, `Đánh giá lại quyền lợi ${o?.code ?? ""} sau chargeback ${d.code} (không xoá lịch sử dịch vụ)`, d.id, d.code, d.order_id, new Date(ctx.now().getTime() + 2 * 86_400_000).toISOString(), `/orders/${d.order_id}`, `chargeback_review:${d.id}`, ctx.nowIso()]);
        }
        const resolved = ["resolved_customer", "resolved_merchant", "chargeback", "closed"].includes(body.to);
        const u = await q.query("UPDATE disputes SET status = $3, resolution = COALESCE($4, resolution), resolved_at = CASE WHEN $5 THEN COALESCE(resolved_at, $6::timestamptz) ELSE resolved_at END, receipt_id = COALESCE(receipt_id, $7), version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [d.id, body.expected_version, body.to, body.resolution ?? null, resolved, ctx.nowIso(), receiptId ?? null]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Tranh chấp đã thay đổi; tải lại", { currentVersion: d.version + 1 });
        await ctx.audit(q, { action: `dispute.${body.to}`, object_type: "dispute", object_id: d.id, summary: `${d.code}: ${d.status} → ${body.to}${refundCode ? `; ghi bút toán hoàn ${refundCode}` : ""}${stepUpAt ? ` (xác thực lại ${stepUpAt})` : ""}; nợ không tự giảm`, reason: body.reason, before: { status: d.status }, after: { status: body.to } });
        await ctx.outbox(q, { aggregate_type: "dispute", aggregate_id: d.id, aggregate_version: d.version + 1, type: "DisputeStatusChanged", payload: { dispute_id: d.id, from: d.status, to: body.to, order_id: d.order_id } });
        return { refundCode };
      });
      const [out] = await presentDisputes(ctx, [await loadDispute(ctx, d.id)], true);
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: d.id } });
      if (res.refundCode) ctx.emit({ to: "tenant", type: "refund.updated", data: {} });
      return { status: 200, body: { data: { ...out, chargeback_refund_code: res.refundCode }, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/disputes/:id/evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes/:id/evidence", async () => {
      const ctx = req.ctx;
      ctx.requireAny("dispute.manage", "order.adjust.request");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ label: z.string().trim().min(2).max(200), ref: z.string().trim().min(2).max(200) }).parse(req.body ?? {});
      const d = await loadDispute(ctx, id);
      if (d.status === "closed") throw new DomainError("CONFLICT", "Tranh chấp đã đóng");
      await ctx.tx(async (q) => {
        await q.query("UPDATE disputes SET evidence = evidence || $2::jsonb, version = version + 1 WHERE id = $1", [d.id, JSON.stringify([{ label: body.label, ref: body.ref, by: ctx.member.id, at: ctx.nowIso() }])]);
        await ctx.audit(q, { action: "dispute.evidence_added", object_type: "dispute", object_id: d.id, summary: `Thêm bằng chứng cho ${d.code}: ${body.label}` });
      });
      const [out] = await presentDisputes(ctx, [await loadDispute(ctx, d.id)], true);
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: d.id } });
      return { status: 200, body: { data: out, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/disputes/:id/holds", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes/:id/holds", async () => {
      const ctx = req.ctx;
      ctx.require("dispute.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ pause_reminders: z.boolean(), pause_fulfillment: z.boolean(), reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const d = await loadDispute(ctx, id);
      assertVersion(d.version, body.expected_version, `Tranh chấp ${d.code}`);
      if (!["open", "reviewing"].includes(d.status)) throw new DomainError("CONFLICT", "Chỉ đổi tạm dừng khi tranh chấp đang mở");
      const paused: string[] = [];
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE disputes SET pause_reminders = $3, pause_fulfillment = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [d.id, body.expected_version, body.pause_reminders, body.pause_fulfillment]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Tranh chấp đã thay đổi; tải lại", { currentVersion: d.version + 1 });
        if (body.pause_reminders) {
          const rows = (await q.query<{ id: string; code: string }>("SELECT id, code FROM reminders WHERE order_id = $1 AND status = 'scheduled'", [d.order_id])).rows;
          for (const r of rows) {
            await q.query("UPDATE reminders SET status = 'paused', pause_reason = $2, version = version + 1 WHERE id = $1", [r.id, `Tranh chấp ${d.code} đang mở: tạm dừng nhắc theo chính sách`]);
            paused.push(r.code);
          }
        }
        await ctx.audit(q, { action: "dispute.holds_changed", object_type: "dispute", object_id: d.id, summary: `${d.code}: tạm dừng nhắc ${body.pause_reminders ? "bật" : "tắt"}, tạm dừng bàn giao ${body.pause_fulfillment ? "bật" : "tắt"}`, reason: body.reason, before: { pause_reminders: d.pause_reminders, pause_fulfillment: d.pause_fulfillment }, after: { pause_reminders: body.pause_reminders, pause_fulfillment: body.pause_fulfillment } });
        await ctx.outbox(q, { aggregate_type: "dispute", aggregate_id: d.id, aggregate_version: d.version + 1, type: "DisputeHoldsChanged", payload: { dispute_id: d.id, order_id: d.order_id, pause_reminders: body.pause_reminders, pause_fulfillment: body.pause_fulfillment } });
      });
      const [out] = await presentDisputes(ctx, [await loadDispute(ctx, d.id)], true);
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: d.id } });
      ctx.emit({ to: "tenant", type: "fulfillment.updated", data: { order_id: d.order_id } });
      if (paused.length) ctx.emit({ to: "tenant", type: "reminder.updated", data: {} });
      return { status: 200, body: { data: { ...out, reminders_paused: paused }, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );
}
