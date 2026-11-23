/**
 * Ghi nhận giao dịch nguồn MỘT LẦN (đặc tả mục 8, 9; AC19, AC20). Dùng chung cho webhook ngân hàng/cổng thu (G3) và nhập sao kê (G4).
 *  - Identity nguồn: (provider, merchant_account, external_transaction_id); nguồn thiếu ID dùng fingerprint có namespace (domain/server).
 *  - Mỗi bằng chứng (webhook, dòng sao kê, tra cứu API) là một dòng transaction_evidence gắn cùng giao dịch → một Receipt, nhiều bằng chứng.
 *  - Trạng thái nguồn chỉ tiến (isForwardState): sự kiện đến muộn mang trạng thái lùi không ghi đè.
 *  - Receipt "Đã xác nhận" chỉ khi có bằng chứng tin cậy (connector đã xác thực / sao kê) và trạng thái nguồn thành công.
 *    Ảnh chuyển khoản, trang quay về thành công, nút "Tôi đã chuyển" KHÔNG phải bằng chứng xác nhận.
 *  - Khớp đơn chỉ theo tham chiếu đã kiểm soát (mã yêu cầu thu, kể cả yêu cầu đã thay thế/thu hồi vì tham chiếu vẫn chỉ đúng đơn)
 *    + pháp nhân + tiền tệ; không gán theo tên gần giống.
 *    Không khớp → khoản thu giữ "chưa phân bổ" + hàng ngoại lệ (unknown_customer).
 * Gọi trong transaction (q) đã đặt tenant.
 */
import type { Queryable } from "@taki/db";
import { newId, isForwardState } from "@taki/domain";
import { writeAudit, writeOutbox } from "@taki/runtime";
import { money } from "../http";
import { nextCode } from "./ledger";

export interface SourceTxnInput {
  tenantId: string;
  legalEntityId: string;
  provider: string;
  merchantAccount: string;
  externalId: string;
  idKind?: "provider" | "fingerprint";
  kind?: "payment" | "payout" | "fee" | "refund" | "chargeback";
  direction?: "in" | "out";
  amount: string;
  currency: string;
  fee?: string;
  txnDate: string;
  bookedAt?: string | null;
  description?: string | null;
  reference?: string | null;
  counterpartyMasked?: string | null;
  providerState?: string;
  importBatchId?: string | null;
  payoutId?: string | null;
  dataset?: string;
  evidence: { source_kind: "webhook" | "statement" | "api_query"; source_ref: string; trusted: boolean; note?: string | null };
  actor: string;
  at: string;
  traceId: string;
}

export interface IngestResult {
  provider_transaction_id: string;
  transaction_created: boolean;
  evidence_created: boolean;
  state_changed: boolean;
  receipt_id: string | null;
  receipt_code: string | null;
  receipt_created: boolean;
  receipt_confirmed_now: boolean;
  matched_payment_request: { id: string; code: string; order_id: string } | null;
}

const SUCCESS = new Set(["succeeded", "captured", "settled"]);

export async function ingestSourceTransaction(q: Queryable, i: SourceTxnInput): Promise<IngestResult> {
  const state = i.providerState ?? "succeeded";
  const ptxId = newId("ptx");
  const ins = await q.query<{ id: string }>(
    `INSERT INTO provider_transactions (id, tenant_id, legal_entity_id, provider, merchant_account, external_transaction_id, id_kind, kind, direction, amount, currency, fee, txn_date, booked_at, description, reference, counterparty_masked, provider_state, provider_state_at, import_batch_id, payout_id, dataset, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$19) ON CONFLICT (provider, merchant_account, external_transaction_id) DO NOTHING RETURNING id`,
    [ptxId, i.tenantId, i.legalEntityId, i.provider, i.merchantAccount, i.externalId, i.idKind ?? "provider", i.kind ?? "payment", i.direction ?? "in", i.amount, i.currency, i.fee ?? "0", i.txnDate, i.bookedAt ?? null, i.description ?? null, i.reference ?? null, i.counterpartyMasked ?? null, state, i.at, i.importBatchId ?? null, i.payoutId ?? null, i.dataset ?? "LIVE"]
  );
  const created = ins.rows.length > 0;
  const ptx = (await q.query<{ id: string; provider_state: string; amount: string; currency: string; kind: string; direction: string; legal_entity_id: string; reference: string | null; txn_date: string; fee: string; dataset: string }>("SELECT id, provider_state, amount, currency, kind, direction, legal_entity_id, reference, txn_date::text, fee, dataset FROM provider_transactions WHERE provider = $1 AND merchant_account = $2 AND external_transaction_id = $3", [i.provider, i.merchantAccount, i.externalId])).rows[0];
  let stateChanged = created;
  if (!created && isForwardState(ptx.provider_state, state)) {
    await q.query("UPDATE provider_transactions SET provider_state = $2, provider_state_at = $3 WHERE id = $1", [ptx.id, state, i.at]);
    ptx.provider_state = state;
    stateChanged = true;
  }
  // Bằng chứng là bảng append-only: chỉ INSERT (kèm receipt_id khi đã biết), không UPDATE.
  const insertEvidence = async (receiptId: string | null) => (await q.query<{ id: string }>("INSERT INTO transaction_evidence (id, tenant_id, provider_transaction_id, receipt_id, source_kind, source_ref, trusted, note, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, source_kind, source_ref) DO NOTHING RETURNING id", [newId("tev"), i.tenantId, ptx.id, receiptId, i.evidence.source_kind, i.evidence.source_ref, i.evidence.trusted, i.evidence.note ?? null, i.at])).rows.length > 0;
  const result: IngestResult = { provider_transaction_id: ptx.id, transaction_created: created, evidence_created: false, state_changed: stateChanged, receipt_id: null, receipt_code: null, receipt_created: false, receipt_confirmed_now: false, matched_payment_request: null };
  if (ptx.kind !== "payment" || ptx.direction !== "in") {
    result.evidence_created = await insertEvidence(null);
    return result;
  }

  const hasTrusted = i.evidence.trusted || (await q.query("SELECT 1 FROM transaction_evidence WHERE provider_transaction_id = $1 AND trusted LIMIT 1", [ptx.id])).rows.length > 0;
  const trustedSuccess = SUCCESS.has(ptx.provider_state) && hasTrusted;
  let receipt = (await q.query<{ id: string; code: string; status: string }>("SELECT id, code, status FROM receipts WHERE provider_transaction_id = $1", [ptx.id])).rows[0];
  // Khớp tham chiếu đã kiểm soát: mã tham chiếu của yêu cầu thu đang hiệu lực, cùng pháp nhân và tiền tệ
  const pr = ptx.reference ? (await q.query<{ id: string; code: string; order_id: string; customer_id: string }>("SELECT p.id, p.code, p.order_id, o.customer_id FROM payment_requests p JOIN orders o ON o.id = p.order_id WHERE p.reference = $1 AND p.legal_entity_id = $2 AND p.currency = $3 AND p.status IN ('active','fulfilled','expired','superseded','revoked') ORDER BY (p.status = 'active') DESC, p.created_at DESC LIMIT 1", [ptx.reference, ptx.legal_entity_id, ptx.currency])).rows[0] : undefined;
  if (pr) result.matched_payment_request = { id: pr.id, code: pr.code, order_id: pr.order_id };
  if (!receipt) {
    const id = newId("rcpt");
    const code = await nextCode(q, i.tenantId, ptx.legal_entity_id, "receipt", "TX-");
    const status = trustedSuccess ? "confirmed" : "pending_verification";
    const racv = (await q.query<{ id: string }>("SELECT a.current_version_id AS id FROM provider_accounts p JOIN receiving_accounts a ON a.id = p.receiving_account_id WHERE p.provider = $1 AND p.merchant_account = $2", [i.provider, i.merchantAccount])).rows[0]?.id ?? null;
    await q.query(
      `INSERT INTO receipts (id, tenant_id, legal_entity_id, code, provider_transaction_id, customer_id, order_hint_id, receiving_account_version_id, amount, currency, txn_date, status, source_kind, gateway_fee, confirmed_at, confirmed_by, notes, dataset, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [id, i.tenantId, ptx.legal_entity_id, code, ptx.id, pr?.customer_id ?? null, pr?.order_id ?? null, racv, ptx.amount, ptx.currency, ptx.txn_date, status, i.provider.startsWith("gateway") ? "gateway" : "bank_statement", money(ptx.fee) ?? "0", status === "confirmed" ? i.at : null, status === "confirmed" ? i.actor : null, pr ? `Khớp tham chiếu ${ptx.reference} (${pr.code})` : "Chưa khớp tham chiếu đơn", ptx.dataset, i.actor, i.at]
    );
    receipt = { id, code, status };
    result.receipt_created = true;
    result.receipt_confirmed_now = status === "confirmed";
  } else if (receipt.status === "pending_verification" && trustedSuccess) {
    await q.query("UPDATE receipts SET status = 'confirmed', confirmed_at = $2, confirmed_by = $3, version = version + 1 WHERE id = $1 AND status = 'pending_verification'", [receipt.id, i.at, i.actor]);
    receipt.status = "confirmed";
    result.receipt_confirmed_now = true;
  }
  result.evidence_created = await insertEvidence(receipt.id);
  result.receipt_id = receipt.id;
  result.receipt_code = receipt.code;
  if (result.receipt_confirmed_now) {
    await writeAudit(q, { tenant_id: i.tenantId, legal_entity_id: ptx.legal_entity_id, actor_id: i.actor, actor_name: i.actor.startsWith("system") ? "Kết nối nguồn tin cậy" : null, actor_type: i.actor.startsWith("system") ? "system" : "user", action: "receipt.confirmed", object_type: "receipt", object_id: receipt.id, summary: `Xác nhận ${receipt.code} ${ptx.amount} theo bằng chứng ${i.evidence.source_kind} ${i.evidence.source_ref}`, after: { status: "confirmed", amount: money(ptx.amount) }, trace_id: i.traceId, at: i.at });
    await writeOutbox(q, { tenant_id: i.tenantId, legal_entity_id: ptx.legal_entity_id, aggregate_type: "receipt", aggregate_id: receipt.id, aggregate_version: 1, type: "ReceiptConfirmed", payload: { receipt_id: receipt.id, amount: money(ptx.amount), currency: ptx.currency, order_hint_id: pr?.order_id ?? null }, correlation_id: i.traceId, at: i.at });
    if (!pr) {
      const code = await nextCode(q, i.tenantId, ptx.legal_entity_id, "exception", "EX-");
      await q.query("INSERT INTO recon_exceptions (id, tenant_id, legal_entity_id, code, kind, title, amount, provider_transaction_id, receipt_id, status, owner_label, due_at, evidence, created_at, dataset) VALUES ($1,$2,$3,$4,'unknown_customer',$5,$6,$7,$8,'open','Tài chính',$9,$10,$11,$12)", [newId("exc"), i.tenantId, ptx.legal_entity_id, code, `${receipt.code} chưa khớp tham chiếu đơn`, ptx.amount, ptx.id, receipt.id, new Date(Date.parse(i.at) + 86_400_000).toISOString(), JSON.stringify([{ label: `Bằng chứng ${i.evidence.source_kind}`, ref: i.evidence.source_ref }]), i.at, ptx.dataset]);
    }
  }
  return result;
}
