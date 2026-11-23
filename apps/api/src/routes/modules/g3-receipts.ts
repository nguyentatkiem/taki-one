/**
 * G3 · Khoản thu (M19, M38; đặc tả mục 8, 14, 15; AC17-AC20, AC24, AC25).
 * - Tách giao dịch nguồn (provider_transactions, qua lib/ingest), khoản thu (receipts) và phân bổ (allocations).
 * - Xác nhận chỉ khi có bằng chứng tin cậy (sao kê / webhook đã xác thực / tra cứu ngân hàng) hoặc phiếu thu tiền mặt được người
 *   khác kiểm quỹ. Ảnh chuyển khoản của khách, trang quay về thành công → 422 EVIDENCE_INSUFFICIENT.
 * - Tra cứu nguồn gắn bằng chứng vào ĐÚNG khoản đang chờ (không tạo khoản thu thứ hai).
 * - Đảo khoản thu: bút toán đảo cho mọi phân bổ đã ghi trong cùng transaction, bản gốc giữ nguyên, có liên kết.
 * - Webhook bank_demo / gateway_demo: trùng và sai thứ tự chỉ một tác dụng, không lùi trạng thái (AC19); webhook + sao kê cùng giao
 *   dịch → một khoản thu, hai bằng chứng (AC20).
 */
import type { FastifyInstance } from "fastify";
import type { Queryable } from "@taki/db";
import { z } from "zod";
import { DomainError, zDate, zPositiveMoney, zReason } from "@taki/contracts";
import { D, assertTransition, dstr, dsum, newId, type ReceiptBalance } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import type { Ctx } from "../../context";
import { dateStr, iso, money, pageOf, sendOk } from "../../http";
import { canReadOrder, receiptVisibilitySql, requireOrder, requireReceipt, visibleOrderIds } from "../../lib/access";
import { expirePendingFor } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { lookupExternal } from "../../lib/connectors";
import { registerDocumentAccess, registerDocumentRenderer } from "../../lib/documents";
import { withIdempotency } from "../../lib/idempotency";
import { ingestSourceTransaction, type SourceTxnInput } from "../../lib/ingest";
import { loadOrderMoney, loadReceiptBalances, lockReceipt, nextCode } from "../../lib/ledger";
import { registerWebhookProcessor, type InboxRow } from "../../lib/webhook";
import { activeAccountVersion, actorOf, audit, businessDate, datasetFor, emitBalanceChanged, EVIDENCE_LABEL, outbox, RECEIPT_STATUS_LABEL, SOURCE_KIND_LABEL, SUCCESS_STATES, TRUSTED_SOURCE_KINDS, vnd, type Actor } from "./g3-shared";

export interface ReceiptRow {
  id: string;
  code: string;
  legal_entity_id: string;
  provider_transaction_id: string | null;
  customer_id: string | null;
  order_hint_id: string | null;
  receiving_account_version_id: string | null;
  amount: string;
  currency: string;
  txn_date: string;
  status: string;
  source_kind: string;
  gateway_fee: string;
  confirmed_at: string | null;
  confirmed_by: string | null;
  reversal_reason: string | null;
  reversed_at: string | null;
  reversed_by: string | null;
  notes: string | null;
  dataset: string;
  created_by: string | null;
  created_at: string;
  version: number;
}

interface EvidenceRow {
  id: string;
  provider_transaction_id: string | null;
  receipt_id: string | null;
  source_kind: string;
  source_ref: string;
  trusted: boolean;
  note: string | null;
  received_at: string;
}

/** Đầu vào ghi nhận giao dịch nguồn qua lib/ingest (bọc lớp tạm thời cho lỗi UPDATE bằng chứng, xem Cần ghép #1). */
export async function ingestG3(q: Queryable, input: SourceTxnInput) {
  return ingestSourceTransaction(q, input);
}

async function evidenceOf(q: Queryable | Ctx, receiptIds: string[], ptxIds: string[]): Promise<EvidenceRow[]> {
  if (!receiptIds.length && !ptxIds.length) return [];
  const sql = "SELECT id, provider_transaction_id, receipt_id, source_kind, source_ref, trusted, note, received_at FROM transaction_evidence WHERE receipt_id = ANY($1) OR provider_transaction_id = ANY($2) ORDER BY received_at";
  if ("tenant" in q) return q.q<EvidenceRow>(sql, [receiptIds, ptxIds]);
  return (await (q as Queryable).query<EvidenceRow>(sql, [receiptIds, ptxIds])).rows;
}

function evidenceFor(r: { id: string; provider_transaction_id: string | null }, ev: EvidenceRow[]) {
  return ev.filter((e) => e.receipt_id === r.id || (r.provider_transaction_id && e.provider_transaction_id === r.provider_transaction_id));
}

/** Đủ bằng chứng xác nhận? Nguồn tin cậy thành công + khớp số tiền/tiền tệ, hoặc phiếu thu tiền mặt. */
function confirmCheck(r: ReceiptRow, ev: EvidenceRow[], ptx: { provider_state: string; amount: string; currency: string } | null) {
  const trusted = ev.filter((e) => e.trusted && TRUSTED_SOURCE_KINDS.has(e.source_kind));
  const cash = r.source_kind === "cash_voucher" && ev.some((e) => e.source_kind === "cash_voucher" && e.trusted);
  const sourceOk = Boolean(ptx && trusted.length && SUCCESS_STATES.has(ptx.provider_state) && D(money(ptx.amount)!).eq(D(money(r.amount)!)) && ptx.currency === r.currency);
  const missing: { key: string; label: string }[] = [];
  if (!sourceOk && !cash) {
    if (!ptx) missing.push({ key: "source_transaction", label: "Giao dịch nguồn từ ngân hàng/cổng thu (sao kê, webhook đã xác thực hoặc tra cứu ngân hàng)" });
    else if (!trusted.length) missing.push({ key: "trusted_evidence", label: "Bằng chứng từ nguồn tin cậy" });
    else if (!SUCCESS_STATES.has(ptx.provider_state)) missing.push({ key: "source_succeeded", label: `Giao dịch nguồn thành công (hiện: ${ptx.provider_state})` });
    else missing.push({ key: "amount_match", label: "Số tiền/tiền tệ giao dịch nguồn khớp khoản thu" });
  }
  const onlyCustomer = ev.length > 0 && ev.every((e) => e.source_kind === "customer_screenshot" || e.source_kind === "redirect_return");
  return { ok: sourceOk || cash, via: sourceOk ? "source" : cash ? "cash_voucher" : null, missing, only_customer_evidence: onlyCustomer || (!ev.length && r.source_kind === "customer_notice") };
}

async function presentEvidence(ctx: Ctx, ev: EvidenceRow[], receiptId: string) {
  const docs = await ctx.q<{ id: string; kind: string; file_name: string; mime: string; sha256: string; is_simulated: boolean; created_at: string }>("SELECT id, kind, file_name, mime, sha256, is_simulated, created_at FROM documents WHERE object_type = 'receipt' AND object_id = $1 AND deleted_at IS NULL ORDER BY created_at", [receiptId]);
  const canDocs = ctx.has("receipt.record") || ctx.has("receipt.confirm");
  return {
    items: ev.map((e) => ({ id: e.id, source_kind: e.source_kind, label: EVIDENCE_LABEL[e.source_kind] ?? e.source_kind, source_ref: e.source_ref, trusted: e.trusted, trust_label: e.trusted && TRUSTED_SOURCE_KINDS.has(e.source_kind) ? "Nguồn tin cậy" : e.source_kind === "cash_voucher" ? "Phiếu thu, cần kiểm quỹ" : "Không đủ để xác nhận tiền", note: e.note, received_at: iso(e.received_at) })),
    documents: docs.map((d) => (canDocs ? { id: d.id, kind: d.kind, file_name: d.file_name, mime: d.mime, sha256: d.sha256, is_simulated: d.is_simulated, created_at: iso(d.created_at), masked: false } : { id: null, kind: d.kind, file_name: "Tài liệu đã che theo quyền", mime: null, sha256: null, is_simulated: d.is_simulated, created_at: iso(d.created_at), masked: true }))
  };
}

function balanceOut(b: ReceiptBalance | undefined) {
  return b ? { captured: b.captured, allocated: b.allocated_posted, proposed: b.proposed, refunded: b.refunded, refund_in_flight: b.refund_in_flight, unallocated: b.unallocated, available: b.available_to_allocate, refundable: b.refundable } : null;
}

// ---------------------------------------------------------------- Webhook processors

const WebhookData = z.object({ external_transaction_id: z.string().min(1).max(120), amount: zPositiveMoney, currency: z.string().regex(/^[A-Z]{3}$/).default("VND"), txn_date: zDate.optional(), reference: z.string().max(120).nullable().optional(), fee: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).optional(), description: z.string().max(300).nullable().optional() });
const STATE_OF: Record<string, string> = { "transaction.succeeded": "succeeded", "transaction.pending": "pending", "transaction.failed": "failed" };

function webhookProcessor(provider: "bank_demo" | "gateway_demo") {
  return async (q: Queryable, ev: InboxRow, deps: { clock: { nowIso(): string } }) => {
    const state = STATE_OF[ev.event_type];
    if (!state) return "ignored_event_type";
    const parsed = WebhookData.safeParse(ev.payload?.data ?? {});
    if (!parsed.success) return "rejected_malformed";
    if (!ev.legal_entity_id) return "rejected_unknown_merchant";
    const d = parsed.data;
    const at = deps.clock.nowIso();
    const txnDate = d.txn_date ?? (await businessDate(q, ev.tenant_id, at));
    // Phạm vi dữ liệu theo đơn khớp tham chiếu đã kiểm soát (không theo tên); không khớp → theo doanh nghiệp
    const pr = d.reference ? (await q.query<{ dataset: string }>("SELECT o.dataset FROM payment_requests p JOIN orders o ON o.id = p.order_id WHERE p.reference = $1 AND p.legal_entity_id = $2 AND p.currency = $3 ORDER BY p.created_at DESC LIMIT 1", [d.reference, ev.legal_entity_id, d.currency])).rows[0] : undefined;
    const dataset = await datasetFor(q, ev.tenant_id, pr?.dataset ?? null);
    const res = await ingestG3(q, {
      tenantId: ev.tenant_id,
      legalEntityId: ev.legal_entity_id,
      provider,
      merchantAccount: ev.merchant_account,
      externalId: d.external_transaction_id,
      amount: d.amount,
      currency: d.currency,
      fee: d.fee ?? "0",
      txnDate,
      bookedAt: at,
      description: d.description ?? null,
      reference: d.reference ?? null,
      providerState: state,
      dataset,
      evidence: { source_kind: "webhook", source_ref: `${provider}:${ev.event_id}`, trusted: true, note: `Webhook ${ev.event_type} đã xác thực chữ ký (mô phỏng)` },
      actor: `system:${provider}`,
      at,
      traceId: `trc_${ev.id}`
    });
    if (res.receipt_created) return res.receipt_confirmed_now ? "receipt_created_confirmed" : "receipt_created_pending";
    if (res.receipt_confirmed_now) return "receipt_confirmed";
    if (!res.state_changed) return res.evidence_created ? "evidence_added_no_state_change" : "duplicate_no_effect";
    return "state_updated";
  };
}

export function registerReceiptHandlers() {
  registerWebhookProcessor("bank_demo", webhookProcessor("bank_demo"));
  registerWebhookProcessor("gateway_demo", webhookProcessor("gateway_demo"));
  // Ảnh chuyển khoản / phiếu thu: chỉ người có quyền ghi nhận hoặc xác nhận khoản thu tải được (người khác thấy bản che)
  registerDocumentAccess("receipt", async (ctx, receiptId) => {
    if (!(ctx.has("receipt.record") || ctx.has("receipt.confirm"))) return false;
    try {
      await requireReceipt(ctx, receiptId);
      return true;
    } catch {
      return false;
    }
  });
  registerDocumentRenderer("screenshot", async (_ctx, doc) => ({ mime: "text/plain; charset=utf-8", body: `ẢNH DO KHÁCH CUNG CẤP (MÔ PHỎNG) · ${doc.file_name}\nHash: ${doc.sha256}\nẢnh chuyển khoản KHÔNG phải xác nhận ngân hàng. Khoản thu chỉ được xác nhận khi có giao dịch nguồn tin cậy.\n` }));
  registerDocumentRenderer("cash_voucher", async (_ctx, doc) => ({ mime: "text/plain; charset=utf-8", body: `PHIẾU THU TIỀN MẶT (MÔ PHỎNG) · ${doc.file_name}\nHash: ${doc.sha256}\nXác nhận khoản thu sau khi người khác người lập kiểm quỹ.\n` }));
}

// ---------------------------------------------------------------- Đảo phân bổ dùng chung (đảo khoản thu, chuyển đơn)

/** Ghi bút toán đảo cho một phân bổ đã ghi (một lần duy nhất theo chỉ mục allocations_one_reversal). */
export async function insertReversal(q: Queryable, a: Actor, orig: { id: string; code: string; receipt_id: string; order_id: string; installment_id: string | null; amount: string; currency: string; legal_entity_id: string; dataset: string }, opts: { reason: string; group: string; date: string }) {
  const id = newId("alc");
  const code = await nextCode(q, a.tenantId, orig.legal_entity_id, "allocation", "AL-");
  await q.query(
    `INSERT INTO allocations (id, tenant_id, legal_entity_id, code, receipt_id, order_id, installment_id, amount, currency, entry_type, status, reversal_of_id, transfer_group_id, reason, effective_date, proposed_by, posted_by, dataset, created_at, posted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'reverse','posted',$10,$11,$12,$13,$14,$14,$15,$16,$16)`,
    [id, a.tenantId, orig.legal_entity_id, code, orig.receipt_id, orig.order_id, orig.installment_id, orig.amount, orig.currency, orig.id, opts.group, opts.reason, opts.date, a.memberId, orig.dataset, a.at]
  );
  return { id, code };
}

// ---------------------------------------------------------------- Routes

export async function registerReceiptRoutes(app: FastifyInstance) {
  app.get("/api/v1/payments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("receipt.read");
    const qy = z.object({ tab: z.enum(["all", "pending", "unallocated", "closed"]).optional(), dataset: z.string().max(20).optional(), q: z.string().max(80).optional(), sort: z.string().max(30).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = receiptVisibilitySql(ctx, "r", params);
    const ds = qy.dataset ?? "DEMO-A";
    if (ds !== "all") {
      params.push(ds);
      where += ` AND r.dataset = $${params.length}`;
    }
    if (qy.q) {
      params.push(`%${qy.q.trim().toLowerCase()}%`);
      const k = params.length;
      where += ` AND (lower(r.code) LIKE $${k} OR lower(coalesce(p.external_transaction_id,'')) LIKE $${k} OR lower(coalesce(p.reference,'')) LIKE $${k} OR lower(coalesce(o.code,'')) LIKE $${k} OR EXISTS (SELECT 1 FROM allocations sa JOIN orders so ON so.id = sa.order_id WHERE sa.receipt_id = r.id AND lower(so.code) LIKE $${k}))`;
    }
    const rows = await ctx.q<ReceiptRow & { provider: string | null; merchant_account: string | null; external_transaction_id: string | null; source_reference: string | null; provider_state: string | null; customer_name: string | null; hint_code: string | null; le_name: string }>(
      `SELECT r.*, r.txn_date::text AS txn_date, p.provider, p.merchant_account, p.external_transaction_id, p.reference AS source_reference, p.provider_state, c.display_name AS customer_name, o.code AS hint_code, l.short_name AS le_name
       FROM receipts r LEFT JOIN provider_transactions p ON p.id = r.provider_transaction_id LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN orders o ON o.id = r.order_hint_id JOIN legal_entities l ON l.id = r.legal_entity_id
       WHERE ${where}`,
      params
    );
    const ids = rows.map((r) => r.id);
    const bal = ids.length ? await ctx.tx((q) => loadReceiptBalances(q, ids)) : new Map<string, ReceiptBalance>();
    const allocs = ids.length ? await ctx.q<{ receipt_id: string; order_id: string; code: string; entry_type: string; status: string; amount: string }>("SELECT a.receipt_id, a.order_id, o.code, a.entry_type, a.status, a.amount FROM allocations a JOIN orders o ON o.id = a.order_id WHERE a.receipt_id = ANY($1)", [ids]) : [];
    const visible = ctx.scope === "legal_entity" ? null : new Set(await visibleOrderIds(ctx));
    const ev = await evidenceOf(ctx, ids, rows.map((r) => r.provider_transaction_id).filter(Boolean) as string[]);
    const all = rows.map((r) => {
      const b = bal.get(r.id);
      const mine = allocs.filter((x) => x.receipt_id === r.id && x.status === "posted");
      const perOrder = new Map<string, { code: string; net: ReturnType<typeof D> }>();
      for (const x of mine) {
        const cur = perOrder.get(x.order_id) ?? { code: x.code, net: D(0) };
        cur.net = x.entry_type === "allocate" ? cur.net.plus(D(money(x.amount)!)) : cur.net.minus(D(money(x.amount)!));
        perOrder.set(x.order_id, cur);
      }
      const orders = [...perOrder.entries()].filter(([, v]) => v.net.gt(0)).map(([id, v]) => (visible && !visible.has(id) ? { id: null, code: "Đơn ngoài phạm vi", net: dstr(v.net) } : { id, code: v.code, net: dstr(v.net) }));
      const proposed = allocs.filter((x) => x.receipt_id === r.id && x.status === "proposed").length;
      const e = evidenceFor(r, ev);
      return {
        id: r.id,
        code: r.code,
        legal_entity: { id: r.legal_entity_id, short_name: r.le_name },
        source_kind: r.source_kind,
        source_label: SOURCE_KIND_LABEL[r.source_kind] ?? r.source_kind,
        provider: r.provider,
        external_transaction_id: r.external_transaction_id,
        source_reference: r.source_reference,
        provider_state: r.provider_state,
        customer_name: r.customer_name,
        order_hint: r.order_hint_id ? { id: r.order_hint_id, code: r.hint_code } : null,
        allocated_orders: orders,
        allocation_label: r.status !== "confirmed" ? (r.status === "pending_verification" ? "Chờ kiểm tra" : "Không tính") : orders.length ? orders.map((o) => o.code).join(", ") : "Chưa phân bổ",
        proposed_count: proposed,
        amount: money(r.amount),
        currency: r.currency,
        gateway_fee: money(r.gateway_fee),
        txn_date: dateStr(r.txn_date),
        status: r.status,
        status_label: RECEIPT_STATUS_LABEL[r.status] ?? r.status,
        allocated: b?.allocated_posted ?? "0",
        unallocated: b?.unallocated ?? "0",
        available: b?.available_to_allocate ?? "0",
        refunded: b?.refunded ?? "0",
        evidence_kinds: [...new Set(e.map((x) => x.source_kind))],
        evidence_count: e.length,
        trusted_evidence: e.some((x) => x.trusted && TRUSTED_SOURCE_KINDS.has(x.source_kind)),
        dataset: r.dataset
      };
    });
    const counts = {
      all: all.length,
      pending: all.filter((r) => r.status === "pending_verification").length,
      unallocated: all.filter((r) => r.status === "confirmed" && D(r.unallocated).gt(0)).length,
      closed: all.filter((r) => r.status === "reversed" || r.status === "rejected").length
    };
    const tab = qy.tab ?? "all";
    let list = tab === "pending" ? all.filter((r) => r.status === "pending_verification") : tab === "unallocated" ? all.filter((r) => r.status === "confirmed" && D(r.unallocated).gt(0)) : tab === "closed" ? all.filter((r) => r.status === "reversed" || r.status === "rejected") : all;
    const sort = (qy.sort ?? "code").trim();
    const desc = sort.startsWith("-");
    const key = sort.replace(/^-/, "");
    list = [...list].sort((a, b) => {
      const va = key === "amount" ? Number(a.amount) : key === "txn_date" ? a.txn_date ?? "" : a.code;
      const vb = key === "amount" ? Number(b.amount) : key === "txn_date" ? b.txn_date ?? "" : b.code;
      return (va < vb ? -1 : va > vb ? 1 : 0) * (desc ? -1 : 1);
    });
    const confirmed = all.filter((r) => r.status === "confirmed" || r.status === "reversed");
    const totals = {
      confirmed_total: dstr(dsum(all.filter((r) => r.status === "confirmed").map((r) => r.amount!))),
      allocated_total: dstr(dsum(all.map((r) => r.allocated))),
      unallocated_total: dstr(dsum(all.filter((r) => r.status === "confirmed").map((r) => r.unallocated))),
      refunded_total: dstr(dsum(all.map((r) => r.refunded))),
      pending_total: dstr(dsum(all.filter((r) => r.status === "pending_verification").map((r) => r.amount!))),
      filtered_count: list.length,
      filtered_amount: dstr(dsum(list.map((r) => r.amount!))),
      confirmed_count: confirmed.length
    };
    const { items, page } = pageOf(list, qy.cursor, qy.limit ?? 50, `payments:${ctx.member.id}:${ds}:${tab}:${qy.q ?? ""}:${sort}`);
    return sendOk(reply, { items, counts, totals, dataset: ds, tab, permissions: { can_record: ctx.has("receipt.record"), can_confirm: ctx.has("receipt.confirm"), can_allocate: ctx.has("allocation.post") || ctx.has("allocation.propose") } }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: ctx.scope === "legal_entity" ? "complete" : "partial", warnings: ctx.scope === "legal_entity" ? [] : ["Chỉ hiển thị khoản thu gắn với đơn trong phạm vi của bạn"] }), { page });
  });

  app.get("/api/v1/payments/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("receipt.read");
    const { id } = req.params as { id: string };
    const r0 = await requireReceipt(ctx, id);
    const r = (await ctx.q<ReceiptRow & { le_name: string; customer_name: string | null; hint_code: string | null; hint_customer: string | null }>("SELECT r.*, r.txn_date::text AS txn_date, l.short_name AS le_name, c.display_name AS customer_name, o.code AS hint_code, oc.display_name AS hint_customer FROM receipts r JOIN legal_entities l ON l.id = r.legal_entity_id LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN orders o ON o.id = r.order_hint_id LEFT JOIN customers oc ON oc.id = o.customer_id WHERE r.id = $1", [r0.id]))[0];
    const ptx = r.provider_transaction_id ? (await ctx.q<{ id: string; provider: string; merchant_account: string; external_transaction_id: string; amount: string; currency: string; fee: string; txn_date: string; booked_at: string | null; description: string | null; reference: string | null; counterparty_masked: string | null; provider_state: string; provider_state_at: string | null; payout_id: string | null }>("SELECT id, provider, merchant_account, external_transaction_id, amount, currency, fee, txn_date::text AS txn_date, booked_at, description, reference, counterparty_masked, provider_state, provider_state_at, payout_id FROM provider_transactions WHERE id = $1", [r.provider_transaction_id]))[0] ?? null : null;
    const ev = await evidenceOf(ctx, [r.id], ptx ? [ptx.id] : []);
    const check = confirmCheck(r, ev, ptx ? { provider_state: ptx.provider_state, amount: ptx.amount, currency: ptx.currency } : null);
    const entries = await ctx.q<{ id: string; code: string; order_id: string; order_code: string; installment_id: string | null; amount: string; entry_type: string; status: string; reversal_of_id: string | null; refund_request_id: string | null; transfer_group_id: string | null; reason: string | null; effective_date: string; proposed_by: string; posted_by: string | null; approval_id: string | null; created_at: string; posted_at: string | null; approval_code: string | null; installment_label: string | null }>(
      `SELECT a.id, a.code, a.order_id, o.code AS order_code, a.installment_id, a.amount, a.entry_type, a.status, a.reversal_of_id, a.refund_request_id, a.transfer_group_id, a.reason, a.effective_date::text AS effective_date, a.proposed_by, a.posted_by, a.approval_id, a.created_at, a.posted_at, ap.code AS approval_code, i.label AS installment_label
       FROM allocations a JOIN orders o ON o.id = a.order_id LEFT JOIN approval_requests ap ON ap.id = a.approval_id LEFT JOIN installments i ON i.id = a.installment_id WHERE a.receipt_id = $1 ORDER BY a.created_at, a.code`,
      [r.id]
    );
    const visible = ctx.scope === "legal_entity" ? null : new Set(await visibleOrderIds(ctx));
    const bal = (await ctx.tx((q) => loadReceiptBalances(q, [r.id]))).get(r.id);
    const refunds = await ctx.q<{ id: string; code: string; order_id: string | null; amount: string; status: string }>("SELECT id, code, order_id, amount, status FROM refund_requests WHERE receipt_id = $1 ORDER BY created_at", [r.id]);
    const notices = await ctx.q<{ id: string; amount_claimed: string; note: string | null; created_at: string; pr_code: string | null; reference: string | null }>("SELECT n.id, n.amount_claimed, n.note, n.created_at, p.code AS pr_code, p.reference FROM payment_notices n LEFT JOIN payment_requests p ON p.id = n.payment_request_id WHERE n.receipt_id = $1 ORDER BY n.created_at", [r.id]);
    const exceptions = await ctx.q<{ id: string; code: string; kind: string; status: string; title: string }>("SELECT id, code, kind, status, title FROM recon_exceptions WHERE receipt_id = $1 OR ($2::text IS NOT NULL AND provider_transaction_id = $2) ORDER BY created_at", [r.id, r.provider_transaction_id]);
    // Gợi ý đơn: CHỈ theo tham chiếu đã kiểm soát (mã yêu cầu thu), đơn khách đã báo, hoặc cùng khách đã xác định. Không theo tên gần giống.
    const sugg: { order_id: string; order_code: string; customer_name: string; reason: string; via: string }[] = [];
    if (ptx?.reference) {
      for (const p of await ctx.q<{ order_id: string; order_code: string; customer_name: string; code: string }>("SELECT p.order_id, o.code AS order_code, c.display_name AS customer_name, p.code FROM payment_requests p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id WHERE p.reference = $1 AND p.legal_entity_id = $2 AND p.currency = $3 ORDER BY p.created_at DESC", [ptx.reference, r.legal_entity_id, r.currency])) {
        if (!sugg.some((s) => s.order_id === p.order_id)) sugg.push({ order_id: p.order_id, order_code: p.order_code, customer_name: p.customer_name, reason: `Khớp tham chiếu ${ptx.reference} của ${p.code}`, via: "controlled_reference" });
      }
    }
    if (r.order_hint_id && !sugg.some((s) => s.order_id === r.order_hint_id)) sugg.push({ order_id: r.order_hint_id, order_code: r.hint_code ?? "", customer_name: r.hint_customer ?? "", reason: r.source_kind === "customer_notice" ? "Đơn khách báo khi gửi thông báo chuyển tiền (cổng khách)" : "Đơn gắn khi ghi nhận", via: "order_hint" });
    if (r.customer_id) {
      for (const o of await ctx.q<{ id: string; code: string; customer_name: string }>("SELECT o.id, o.code, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.customer_id = $1 AND o.legal_entity_id = $2 AND o.currency = $3 AND o.status = 'confirmed' ORDER BY o.code", [r.customer_id, r.legal_entity_id, r.currency])) {
        if (!sugg.some((s) => s.order_id === o.id)) sugg.push({ order_id: o.id, order_code: o.code, customer_name: o.customer_name, reason: "Cùng khách hàng đã xác định của khoản thu", via: "same_customer" });
      }
    }
    const suggestions = [];
    const sm = sugg.length ? await ctx.tx((q) => loadOrderMoney(q, sugg.map((s) => s.order_id), ctx.today())) : new Map();
    for (const s of sugg) if (await canReadOrder(ctx, s.order_id)) suggestions.push({ ...s, receivable: sm.get(s.order_id)?.ledger.receivable ?? null });
    const people = await membersLite(ctx, [r.confirmed_by, r.reversed_by, r.created_by, ...entries.flatMap((e) => [e.proposed_by, e.posted_by])]);
    const reversedIds = new Set(entries.filter((e) => e.entry_type === "reverse").map((e) => e.reversal_of_id));
    const evOut = await presentEvidence(ctx, ev, r.id);
    const conclusion = r.status === "confirmed" ? "Đã xác nhận đã thu" : r.status === "reversed" ? "Đã đảo: không tính là đã thu" : r.status === "rejected" ? "Đã loại: không có tiền tương ứng hoặc trùng" : "Chưa xác nhận đã thu";
    const pending = r.status === "pending_verification";
    return sendOk(
      reply,
      {
        id: r.id,
        code: r.code,
        legal_entity: { id: r.legal_entity_id, short_name: r.le_name },
        status: r.status,
        status_label: pending ? "Chờ xác nhận nguồn" : RECEIPT_STATUS_LABEL[r.status] ?? r.status,
        conclusion,
        amount: money(r.amount),
        amount_label: r.source_kind === "customer_notice" ? "Số tiền thông báo" : "Số tiền",
        currency: r.currency,
        gateway_fee: money(r.gateway_fee),
        fee_note: D(money(r.gateway_fee) ?? "0").gt(0) ? `Phí cổng ${vnd(money(r.gateway_fee), r.currency)} do doanh nghiệp chịu; không cộng vào nợ khách. Đơn nhận đủ số khách trả.` : null,
        txn_date: dateStr(r.txn_date),
        source_kind: r.source_kind,
        source_label: SOURCE_KIND_LABEL[r.source_kind] ?? r.source_kind,
        customer_name: r.customer_name,
        order_hint: r.order_hint_id ? { id: r.order_hint_id, code: r.hint_code } : null,
        notes: r.notes,
        dataset: r.dataset,
        version: r.version,
        created_by: lite(people, r.created_by),
        created_at: iso(r.created_at),
        confirmed_by: lite(people, r.confirmed_by),
        confirmed_at: iso(r.confirmed_at),
        reversed_by: lite(people, r.reversed_by),
        reversed_at: iso(r.reversed_at),
        reversal_reason: r.reversal_reason,
        source_transaction: ptx ? { ...ptx, amount: money(ptx.amount), fee: money(ptx.fee), booked_at: iso(ptx.booked_at), provider_state_at: iso(ptx.provider_state_at) } : null,
        evidence: evOut.items,
        documents: evOut.documents,
        evidence_summary: evOut.items.length ? [...new Set(evOut.items.map((e) => e.label))].join(", ") : r.source_kind === "customer_notice" ? EVIDENCE_LABEL.customer_screenshot : "Chưa có bằng chứng",
        confirm_check: { ok: check.ok, via: check.via, missing: check.missing, only_customer_evidence: check.only_customer_evidence, message: check.ok ? null : check.only_customer_evidence ? "Không cho xác nhận chỉ bằng ảnh chuyển khoản: cần giao dịch nguồn từ ngân hàng/cổng thu" : "Chưa đủ bằng chứng nguồn tin cậy để xác nhận" },
        balance: balanceOut(bal),
        ledger: entries.map((e) => {
          const hidden = visible && !visible.has(e.order_id);
          return { id: e.id, code: e.code, order: hidden ? { id: null, code: "Đơn ngoài phạm vi" } : { id: e.order_id, code: e.order_code }, installment_label: hidden ? null : e.installment_label, amount: money(e.amount), entry_type: e.entry_type, entry_label: e.entry_type === "allocate" ? "Phân bổ" : e.entry_type === "reverse" ? "Bút toán đảo" : "Hoàn tiền", status: e.status, status_label: e.status === "posted" ? "Đã ghi" : e.status === "proposed" ? "Đề xuất, chờ duyệt" : "Bị từ chối", reversal_of: e.reversal_of_id ? entries.find((x) => x.id === e.reversal_of_id)?.code ?? null : null, reversed: reversedIds.has(e.id), transfer_group_id: e.transfer_group_id, reason: e.reason, effective_date: e.effective_date, proposed_by: lite(people, e.proposed_by), posted_by: lite(people, e.posted_by), approval_code: e.approval_code, approval_id: e.approval_id, created_at: iso(e.created_at), can_transfer: ctx.has("allocation.post") && r.status === "confirmed" && e.entry_type === "allocate" && e.status === "posted" && !reversedIds.has(e.id) && !hidden };
        }),
        refunds: refunds.map((x) => ({ ...x, amount: money(x.amount) })),
        notices: notices.map((n) => ({ ...n, amount_claimed: money(n.amount_claimed), created_at: iso(n.created_at) })),
        exceptions,
        suggestions,
        actions: {
          can_confirm: ctx.has("receipt.confirm") && pending && check.ok,
          cannot_confirm_reason: !ctx.has("receipt.confirm") ? "Cần quyền xác nhận khoản thu (Tài chính)" : !pending ? "Khoản thu không ở trạng thái chờ kiểm tra" : check.ok ? null : check.only_customer_evidence ? "Không cho xác nhận chỉ bằng ảnh chuyển khoản" : "Chưa đủ bằng chứng nguồn tin cậy",
          can_verify_source: ctx.has("receipt.confirm") && pending,
          can_reject: ctx.has("receipt.confirm") && pending,
          can_allocate: (ctx.has("allocation.post") || ctx.has("allocation.propose")) && r.status === "confirmed" && D(bal?.available_to_allocate ?? "0").gt(0),
          cannot_allocate_reason: !(ctx.has("allocation.post") || ctx.has("allocation.propose")) ? "Cần quyền phân bổ" : r.status !== "confirmed" ? "Khoản thu chưa xác nhận: số khả dụng bằng 0" : D(bal?.available_to_allocate ?? "0").lte(0) ? "Không còn số dư khả dụng" : null,
          can_reverse: ctx.has("receipt.reverse") && r.status === "confirmed",
          cannot_reverse_reason: !ctx.has("receipt.reverse") ? "Cần quyền đảo khoản thu" : r.status !== "confirmed" ? "Chỉ đảo khoản đã xác nhận" : D(bal?.refunded ?? "0").gt(0) || D(bal?.refund_in_flight ?? "0").gt(0) ? "Đã có hoàn tiền: xử lý qua hoàn/tranh chấp" : null
        }
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: r.version })
    );
  });

  // ------------------------------------------------------------ Ghi nhận chờ kiểm tra (thông báo ngân hàng tài chính thấy / phiếu tiền mặt)
  app.post("/api/v1/receipts", async (req, reply) =>
    withIdempotency(req, reply, "POST /receipts", async () => {
      const ctx = req.ctx;
      ctx.require("receipt.record");
      const body = z.strictObject({ kind: z.enum(["bank_notice", "cash_voucher"]), legal_entity_id: z.string().min(1).max(80), amount: zPositiveMoney, currency: z.string().regex(/^[A-Z]{3}$/).default("VND"), txn_date: zDate, order_hint_id: z.string().max(80).nullable().optional(), reference: z.string().trim().max(120).nullable().optional(), voucher_no: z.string().trim().max(60).nullable().optional(), note: z.string().trim().min(5, "Mô tả nguồn thông tin (tối thiểu 5 ký tự)").max(1000) }).parse(req.body ?? {});
      if (ctx.scope !== "legal_entity" || !ctx.inLegalEntity(body.legal_entity_id)) throw new DomainError("NOT_FOUND", "Pháp nhân ngoài phạm vi");
      if (body.txn_date > ctx.today()) throw new DomainError("VALIDATION_FAILED", "Ngày giao dịch không được ở tương lai", { fieldErrors: { txn_date: "Không được ở tương lai" } });
      if (body.currency === "VND" && !D(body.amount).isInteger()) throw new DomainError("VALIDATION_FAILED", "Số tiền VND phải là số nguyên đồng", { fieldErrors: { amount: "Số nguyên đồng" } });
      if (body.kind === "cash_voucher" && !body.voucher_no) throw new DomainError("VALIDATION_FAILED", "Khoản thu tiền mặt phải có số phiếu thu", { fieldErrors: { voucher_no: "Bắt buộc với tiền mặt" } });
      let order: { id: string; code: string; legal_entity_id: string; currency: string; customer_id: string; dataset: string } | null = null;
      if (body.order_hint_id) {
        const o = await requireOrder(ctx, body.order_hint_id);
        if (o.legal_entity_id !== body.legal_entity_id || o.currency !== body.currency) throw new DomainError("CURRENCY_MISMATCH", "Đơn gợi ý khác pháp nhân hoặc tiền tệ của khoản thu");
        order = o;
      }
      if (body.kind === "cash_voucher") {
        const dup = (await ctx.q("SELECT 1 FROM transaction_evidence WHERE source_kind = 'cash_voucher' AND source_ref = $1", [`${body.legal_entity_id}:${body.voucher_no}`]))[0];
        if (dup) throw new DomainError("DUPLICATE_SOURCE", `Phiếu thu ${body.voucher_no} đã được ghi nhận trước đó`);
      }
      const out = await ctx.tx(async (q) => {
        const id = newId("rcpt");
        const code = await nextCode(q, ctx.tenant.id, body.legal_entity_id, "receipt", "TX-");
        const dataset = await datasetFor(q, ctx.tenant.id, order?.dataset ?? null);
        let accVersion: string | null = null;
        if (body.kind === "bank_notice") {
          try {
            accVersion = (await activeAccountVersion(q, body.legal_entity_id, body.currency)).version_id;
          } catch {
            accVersion = null;
          }
        }
        const notes = [body.note, body.reference ? `Tham chiếu ghi nhận: ${body.reference}` : null, body.voucher_no ? `Phiếu thu số ${body.voucher_no}` : null].filter(Boolean).join(" · ");
        await q.query(
          `INSERT INTO receipts (id, tenant_id, legal_entity_id, code, provider_transaction_id, customer_id, order_hint_id, receiving_account_version_id, amount, currency, txn_date, status, source_kind, gateway_fee, notes, dataset, created_by, created_at)
           VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9,$10,'pending_verification',$11,0,$12,$13,$14,$15)`,
          [id, ctx.tenant.id, body.legal_entity_id, code, order?.customer_id ?? null, order?.id ?? null, accVersion, body.amount, body.currency, body.txn_date, body.kind === "cash_voucher" ? "cash_voucher" : "manual", notes, dataset, ctx.member.id, ctx.nowIso()]
        );
        if (body.kind === "cash_voucher") {
          const docId = newId("doc");
          const sha = contentHash({ receipt: id, voucher: body.voucher_no, amount: body.amount, date: body.txn_date });
          await q.query("INSERT INTO documents (id, tenant_id, legal_entity_id, kind, object_type, object_id, file_name, mime, size_bytes, sha256, storage_key, scan_status, quarantined, legal_hold, is_simulated, uploaded_by, created_at) VALUES ($1,$2,$3,'cash_voucher','receipt',$4,$5,'text/plain',$6,$7,$8,'clean',false,false,true,$9,$10)", [docId, ctx.tenant.id, body.legal_entity_id, id, `phieu-thu-${body.voucher_no}.txt`, 512, sha, `generated:cash_voucher:${id}`, ctx.member.id, ctx.nowIso()]);
          await q.query("INSERT INTO transaction_evidence (id, tenant_id, provider_transaction_id, receipt_id, source_kind, source_ref, trusted, note, received_at) VALUES ($1,$2,NULL,$3,'cash_voucher',$4,true,$5,$6)", [newId("tev"), ctx.tenant.id, id, `${body.legal_entity_id}:${body.voucher_no}`, "Phiếu thu tiền mặt; xác nhận sau khi người khác người lập kiểm quỹ", ctx.nowIso()]);
        }
        await ctx.audit(q, { action: "receipt.recorded", object_type: "receipt", object_id: id, summary: `Ghi nhận chờ kiểm tra ${code}: ${vnd(body.amount, body.currency)} ngày ${body.txn_date} (${body.kind === "cash_voucher" ? `phiếu thu ${body.voucher_no}` : "thông tin tài chính thấy, chưa có giao dịch nguồn"}); chưa tính là đã thu`, reason: body.note, after: { status: "pending_verification", amount: body.amount } });
        await ctx.outbox(q, { aggregate_type: "receipt", aggregate_id: id, type: "ReceiptRecorded", payload: { receipt_id: id, code, amount: body.amount, currency: body.currency, status: "pending_verification", order_hint_id: order?.id ?? null } });
        return { id, code };
      });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: out.id } });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      return { status: 201, body: { data: { id: out.id, code: out.code, status: "pending_verification", status_label: "Chờ kiểm tra" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Xác nhận (chỉ với bằng chứng tin cậy hoặc phiếu tiền mặt)
  app.post("/api/v1/receipts/:id/confirm", async (req, reply) =>
    withIdempotency(req, reply, "POST /receipts/:id/confirm", async () => {
      const ctx = req.ctx;
      ctx.require("receipt.confirm");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(500).nullable().optional() }).parse(req.body ?? {});
      const r = (await requireReceipt(ctx, id)) as ReceiptRow;
      assertVersion(r.version, body.expected_version, r.code);
      assertTransition("receipt", r.status, "confirmed");
      const ptx = r.provider_transaction_id ? (await ctx.q<{ provider_state: string; amount: string; currency: string }>("SELECT provider_state, amount, currency FROM provider_transactions WHERE id = $1", [r.provider_transaction_id]))[0] ?? null : null;
      const ev = await evidenceOf(ctx, [r.id], r.provider_transaction_id ? [r.provider_transaction_id] : []);
      const check = confirmCheck(r, ev, ptx);
      if (!check.ok) {
        await ctx.tx((q) => ctx.audit(q, { action: "receipt.confirm_denied", object_type: "receipt", object_id: r.id, summary: `Từ chối xác nhận ${r.code}: ${check.only_customer_evidence ? "chỉ có ảnh/thông báo của khách" : "thiếu bằng chứng nguồn tin cậy"}`, outcome: "denied" }));
        throw new DomainError("EVIDENCE_INSUFFICIENT", check.only_customer_evidence ? `Không cho xác nhận ${r.code} chỉ bằng ảnh chuyển khoản hoặc thông báo của khách. Tra cứu giao dịch nguồn (sao kê, webhook, tra cứu ngân hàng) trước.` : `${r.code} chưa đủ bằng chứng nguồn tin cậy để xác nhận`, { context: { missing: check.missing, evidence: [...new Set(ev.map((e) => e.source_kind))] } });
      }
      if (check.via === "cash_voucher" && r.created_by === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập phiếu thu không tự xác nhận; người khác kiểm quỹ và xác nhận");
      const stepUp = ctx.requireStepUp();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE receipts SET status = 'confirmed', confirmed_at = $3, confirmed_by = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'pending_verification' RETURNING id", [r.id, body.expected_version, ctx.nowIso(), ctx.member.id]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `${r.code} vừa thay đổi; tải lại trạng thái mới`, { currentVersion: r.version + 1 });
        await ctx.audit(q, { action: "receipt.confirmed", object_type: "receipt", object_id: r.id, summary: `Xác nhận ${r.code} ${vnd(money(r.amount), r.currency)} theo ${check.via === "cash_voucher" ? "phiếu thu tiền mặt đã kiểm quỹ" : "giao dịch nguồn tin cậy"} (xác thực lại lúc ${stepUp})`, reason: body.note ?? null, before: { status: r.status }, after: { status: "confirmed" } });
        await ctx.outbox(q, { aggregate_type: "receipt", aggregate_id: r.id, aggregate_version: r.version + 1, type: "ReceiptConfirmed", payload: { receipt_id: r.id, amount: money(r.amount), currency: r.currency, order_hint_id: r.order_hint_id } });
      });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: r.id } });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      return { status: 200, body: { data: { id: r.id, code: r.code, status: "confirmed", version: r.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Tra cứu nguồn: gắn bằng chứng api_query vào ĐÚNG khoản đang chờ
  app.post("/api/v1/receipts/:id/verify-source", async (req, reply) =>
    withIdempotency(req, reply, "POST /receipts/:id/verify-source", async () => {
      const ctx = req.ctx;
      ctx.require("receipt.confirm");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ external_transaction_id: z.string().trim().min(3).max(120).nullable().optional(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = (await requireReceipt(ctx, id)) as ReceiptRow;
      assertVersion(r.version, body.expected_version, r.code);
      if (r.status !== "pending_verification") throw new DomainError("CONFLICT", `${r.code} không ở trạng thái chờ kiểm tra`);
      const ptx = r.provider_transaction_id ? (await ctx.q<{ id: string; provider: string; merchant_account: string; external_transaction_id: string }>("SELECT id, provider, merchant_account, external_transaction_id FROM provider_transactions WHERE id = $1", [r.provider_transaction_id]))[0] ?? null : null;
      const acct = ptx ? { provider: ptx.provider, merchant_account: ptx.merchant_account } : (await ctx.q<{ provider: string; merchant_account: string }>("SELECT p.provider, p.merchant_account FROM provider_accounts p JOIN receiving_accounts a ON a.id = p.receiving_account_id WHERE p.provider = 'bank_demo' AND p.status = 'active' AND a.legal_entity_id = $1 AND (a.id = (SELECT account_id FROM receiving_account_versions WHERE id = $2) OR $2::text IS NULL) ORDER BY p.merchant_account LIMIT 1", [r.legal_entity_id, r.receiving_account_version_id]))[0];
      if (!acct) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có tài khoản ngân hàng nào để tra cứu giao dịch cho khoản thu này");
      const prRef = (await ctx.q<{ reference: string }>("SELECT p.reference FROM payment_notices n JOIN payment_requests p ON p.id = n.payment_request_id WHERE n.receipt_id = $1 ORDER BY n.created_at DESC LIMIT 1", [r.id]))[0]?.reference ?? null;
      const ext = body.external_transaction_id ?? ptx?.external_transaction_id ?? null;
      if (!ext && !prRef) throw new DomainError("VALIDATION_FAILED", "Nhập mã giao dịch ngân hàng để tra cứu (khoản này không có tham chiếu yêu cầu thu)", { fieldErrors: { external_transaction_id: "Bắt buộc khi không có tham chiếu" } });
      const requestKey = ext ? `txn:${acct.merchant_account}:${ext}` : `ref:${acct.merchant_account}:${prRef!.toUpperCase()}:${money(r.amount)}`;
      const a = actorOf(ctx);
      const out = await ctx.tx(async (q) => {
        const found = await lookupExternal<Record<string, any>>(q, { tenantId: ctx.tenant.id, kind: "bank", operation: "query_transaction", requestKey, object: { type: "receipt", id: r.id }, actor: ctx.member.id, at: a.at });
        if (!found.found || !found.data) {
          await audit(q, a, { action: "receipt.source_lookup", object_type: "receipt", object_id: r.id, legal_entity_id: r.legal_entity_id, summary: `Tra cứu ngân hàng cho ${r.code}: chưa thấy giao dịch tương ứng (${ext ? `mã ${ext}` : `tham chiếu ${prRef}`}); giữ chờ kiểm tra` });
          return { outcome: "not_found" as const, message: "Ngân hàng chưa có giao dịch tương ứng. Khoản thu vẫn chờ kiểm tra; không xác nhận theo ảnh của khách." };
        }
        const d = found.data;
        const extId = String(d.external_transaction_id ?? found.external_id ?? ext);
        const amt = String(d.amount ?? "");
        const cur = String(d.currency ?? "VND");
        const st = String(d.state ?? found.state ?? "succeeded");
        const mism: string[] = [];
        if (!/^\d+(\.\d+)?$/.test(amt) || !D(amt).eq(D(money(r.amount)!))) mism.push(`số tiền ngân hàng ${vnd(amt || null, cur)} khác ${vnd(money(r.amount), r.currency)}`);
        if (cur !== r.currency) mism.push(`tiền tệ ${cur} khác ${r.currency}`);
        if (!SUCCESS_STATES.has(st)) mism.push(`trạng thái giao dịch ngân hàng: ${st}`);
        if (mism.length) {
          await audit(q, a, { action: "receipt.source_lookup", object_type: "receipt", object_id: r.id, legal_entity_id: r.legal_entity_id, summary: `Tra cứu ${r.code}: tìm thấy ${extId} nhưng không khớp (${mism.join("; ")}); giữ chờ kiểm tra` });
          return { outcome: "mismatch" as const, message: `Tìm thấy giao dịch ${extId} nhưng không khớp: ${mism.join("; ")}`, external_transaction_id: extId };
        }
        const existing = (await q.query<{ id: string; receipt_id: string | null; receipt_code: string | null }>("SELECT p.id, r.id AS receipt_id, r.code AS receipt_code FROM provider_transactions p LEFT JOIN receipts r ON r.provider_transaction_id = p.id WHERE p.provider = $1 AND p.merchant_account = $2 AND p.external_transaction_id = $3", [acct.provider, acct.merchant_account, extId])).rows[0];
        if (existing?.receipt_id && existing.receipt_id !== r.id) {
          await audit(q, a, { action: "receipt.source_lookup", object_type: "receipt", object_id: r.id, legal_entity_id: r.legal_entity_id, summary: `Giao dịch ${extId} đã ghi nhận ở ${existing.receipt_code}; ${r.code} là thông báo trùng (không tạo khoản thu thứ hai)` });
          return { outcome: "duplicate_of" as const, message: `Giao dịch ${extId} đã được ghi nhận ở ${existing.receipt_code}. Loại ${r.code} như thông báo trùng.`, duplicate_of: { id: existing.receipt_id, code: existing.receipt_code } };
        }
        // Gắn khoản đang chờ vào giao dịch nguồn TRƯỚC khi ghi nhận để lib/ingest tìm đúng khoản (Cần ghép #2: tham số attachReceiptId)
        let ptxId = existing?.id ?? r.provider_transaction_id;
        if (!ptxId) {
          ptxId = newId("ptx");
          await q.query(
            `INSERT INTO provider_transactions (id, tenant_id, legal_entity_id, provider, merchant_account, external_transaction_id, id_kind, kind, direction, amount, currency, fee, txn_date, booked_at, description, reference, counterparty_masked, provider_state, provider_state_at, dataset, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'provider','payment','in',$7,$8,0,$9,$10,$11,$12,$13,$14,$15,$16,$15)`,
            [ptxId, ctx.tenant.id, r.legal_entity_id, acct.provider, acct.merchant_account, extId, amt, cur, String(d.txn_date ?? r.txn_date).slice(0, 10), d.booked_at ?? null, d.description ?? null, d.reference ?? prRef ?? null, d.counterparty_masked ?? null, st, a.at, r.dataset]
          );
        }
        if (!r.provider_transaction_id) {
          const link = await q.query("UPDATE receipts SET provider_transaction_id = $2 WHERE id = $1 AND provider_transaction_id IS NULL AND status = 'pending_verification' RETURNING id", [r.id, ptxId]);
          if (!link.rows.length) throw new DomainError("VERSION_CONFLICT", `${r.code} vừa thay đổi; tải lại`);
        }
        const res = await ingestG3(q, { tenantId: ctx.tenant.id, legalEntityId: r.legal_entity_id, provider: acct.provider, merchantAccount: acct.merchant_account, externalId: extId, amount: amt, currency: cur, txnDate: String(d.txn_date ?? r.txn_date).slice(0, 10), reference: d.reference ?? prRef ?? null, description: d.description ?? null, providerState: st, dataset: r.dataset, evidence: { source_kind: "api_query", source_ref: `${acct.provider}:query:${extId}:${r.id}`, trusted: true, note: `Tra cứu trực tiếp ngân hàng (mô phỏng) khi kiểm tra ${r.code}` }, actor: ctx.member.id, at: a.at, traceId: ctx.traceId });
        if (res.receipt_id !== r.id) throw new DomainError("CONFLICT", "Giao dịch nguồn gắn với khoản thu khác; không xác nhận");
        await audit(q, a, { action: "receipt.source_verified", object_type: "receipt", object_id: r.id, legal_entity_id: r.legal_entity_id, summary: `Tra cứu ngân hàng xác nhận giao dịch ${extId} cho ${r.code}${res.receipt_confirmed_now ? "; khoản thu chuyển Đã xác nhận" : ""}` });
        return { outcome: res.receipt_confirmed_now ? ("confirmed" as const) : ("evidence_added" as const), message: res.receipt_confirmed_now ? `${r.code} đã được xác nhận theo giao dịch ngân hàng ${extId}` : `Đã gắn bằng chứng tra cứu ${extId}`, external_transaction_id: extId };
      });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: r.id } });
      return { status: 200, body: { data: { id: r.id, code: r.code, ...out }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Loại thông báo không có tiền / trùng
  app.post("/api/v1/receipts/:id/reject", async (req, reply) =>
    withIdempotency(req, reply, "POST /receipts/:id/reject", async () => {
      const ctx = req.ctx;
      ctx.require("receipt.confirm");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = (await requireReceipt(ctx, id)) as ReceiptRow;
      assertVersion(r.version, body.expected_version, r.code);
      assertTransition("receipt", r.status, "rejected");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE receipts SET status = 'rejected', reversal_reason = $3, reversed_at = $4, reversed_by = $5, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'pending_verification' RETURNING id", [r.id, body.expected_version, body.reason, ctx.nowIso(), ctx.member.id]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `${r.code} vừa thay đổi; tải lại`, { currentVersion: r.version + 1 });
        await ctx.audit(q, { action: "receipt.rejected", object_type: "receipt", object_id: r.id, summary: `Loại ${r.code} (${vnd(money(r.amount), r.currency)}): không ghi nhận là đã thu`, reason: body.reason, before: { status: r.status }, after: { status: "rejected" } });
        await ctx.outbox(q, { aggregate_type: "receipt", aggregate_id: r.id, aggregate_version: r.version + 1, type: "ReceiptRejected", payload: { receipt_id: r.id, reason: body.reason } });
      });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: r.id } });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      return { status: 200, body: { data: { id: r.id, code: r.code, status: "rejected", version: r.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Đảo khoản thu: đảo mọi phân bổ đã ghi (nguyên tử), bản gốc giữ nguyên
  app.post("/api/v1/receipts/:id/reverse", async (req, reply) =>
    withIdempotency(req, reply, "POST /receipts/:id/reverse", async () => {
      const ctx = req.ctx;
      ctx.require("receipt.reverse");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = (await requireReceipt(ctx, id)) as ReceiptRow;
      assertVersion(r.version, body.expected_version, r.code);
      assertTransition("receipt", r.status, "reversed");
      const stepUp = ctx.requireStepUp();
      const a = actorOf(ctx);
      const out = await ctx.tx(async (q) => {
        const st = await lockReceipt(q, r.id);
        if (st.receipt.status !== "confirmed") throw new DomainError("CONFLICT", `${r.code} không còn ở trạng thái đã xác nhận`);
        if (D(st.balance.refunded).gt(0) || D(st.balance.refund_in_flight).gt(0)) throw new DomainError("GATE_FAILED", `${r.code} đã có hoàn tiền (${vnd(dstr(D(st.balance.refunded).plus(D(st.balance.refund_in_flight))), r.currency)}); xử lý qua hoàn/tranh chấp, không đảo trực tiếp`, { context: { missing: [{ key: "no_refunds", label: "Không có hoàn tiền đã/đang xử lý" }] } });
        const date = await businessDate(q, ctx.tenant.id, a.at);
        const group = newId("rvg");
        const entries = (await q.query<any>("SELECT a.*, a.amount::text AS amount FROM allocations a WHERE a.receipt_id = $1 ORDER BY a.code", [r.id])).rows;
        const reversedIds = new Set(entries.filter((e: any) => e.entry_type === "reverse").map((e: any) => e.reversal_of_id));
        const created: string[] = [];
        const orders = new Set<string>();
        for (const e of entries) {
          if (e.entry_type === "allocate" && e.status === "proposed") {
            await q.query("UPDATE allocations SET status = 'rejected' WHERE id = $1 AND status = 'proposed'", [e.id]);
            if (e.approval_id) await expirePendingFor(q, ctx, "allocation", e.id, `Khoản thu ${r.code} bị đảo`);
            continue;
          }
          if (e.entry_type !== "allocate" || e.status !== "posted" || reversedIds.has(e.id)) continue;
          const rv = await insertReversal(q, a, { id: e.id, code: e.code, receipt_id: r.id, order_id: e.order_id, installment_id: e.installment_id, amount: money(e.amount)!, currency: e.currency, legal_entity_id: e.legal_entity_id, dataset: e.dataset }, { reason: `Đảo theo đảo khoản thu ${r.code}: ${body.reason}`, group, date });
          created.push(rv.code);
          orders.add(e.order_id);
        }
        const u = await q.query("UPDATE receipts SET status = 'reversed', reversal_reason = $3, reversed_at = $4, reversed_by = $5, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'confirmed' RETURNING id", [r.id, body.expected_version, body.reason, ctx.nowIso(), ctx.member.id]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `${r.code} vừa thay đổi; tải lại`, { currentVersion: r.version + 1 });
        await ctx.audit(q, { action: "receipt.reversed", object_type: "receipt", object_id: r.id, summary: `Đảo ${r.code} ${vnd(money(r.amount), r.currency)}; bút toán đảo ${created.join(", ") || "không có"} (bản gốc giữ nguyên, xác thực lại lúc ${stepUp})`, reason: body.reason, before: { status: "confirmed", allocated: st.balance.allocated_posted }, after: { status: "reversed", reversal_entries: created } });
        await ctx.outbox(q, { aggregate_type: "receipt", aggregate_id: r.id, aggregate_version: r.version + 1, type: "ReceiptReversed", payload: { receipt_id: r.id, amount: money(r.amount), reversal_group_id: group, entries: created } });
        for (const o of orders) {
          await outbox(q, a, { aggregate_type: "order", aggregate_id: o, type: "AllocationChanged", payload: { order_id: o, receipt_id: r.id, reversal_group_id: group, cause: "receipt_reversed" } });
          await emitBalanceChanged(q, a, o, { cause: "receipt_reversed", receipt_id: r.id });
        }
        return { entries: created, orders: [...orders] };
      });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: { id: r.id } });
      ctx.emit({ to: "tenant", type: "allocation.updated", data: { receipt_id: r.id } });
      for (const o of out.orders) ctx.emit({ to: "tenant", type: "order.updated", data: { id: o } });
      return { status: 200, body: { data: { id: r.id, code: r.code, status: "reversed", reversal_entries: out.entries, version: r.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );
}
