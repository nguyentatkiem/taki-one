/**
 * G4 · Đối soát (M21), nhập sao kê (M21 → /reconciliation/import), ngoại lệ (M22). Đặc tả mục 9, 14, 19; AC20, AC25.
 *
 * Hai lớp đối soát:
 *   Lớp 1 (customer): giao dịch khách trả (provider_transactions) ↔ khoản thu (receipts). Khớp theo identity nguồn
 *     (external_transaction_id, liên kết khi ghi nhận), tham chiếu đã kiểm soát (mã yêu cầu thu), tài khoản, tiền tệ, số tiền.
 *     Gần giống tên/thời điểm CHỈ tạo dòng "candidate" để người kiểm tra; không tự gán.
 *   Lớp 2 (payout): tổng khách trả qua cổng − phí − hoàn ± điều chỉnh = tiền ngân hàng thực nhận (AC25: 10 − 0,2 = 9,8).
 *     Phí cổng không cộng nợ khách; đơn vẫn nhận đủ số khách trả.
 * Nhập sao kê: upload → kiểm tra định dạng → ánh xạ cột → preview lỗi → commit theo import_batch_id. Ghi giao dịch qua
 * lib/ingest (một lần theo identity nguồn): cùng giao dịch đã có từ webhook/tệp khác chỉ thêm bằng chứng (AC20).
 * Nguồn thiếu mã: fingerprint có namespace + số thứ tự; trùng ngày/số tiền/nội dung → "collision" + ngoại lệ, không gộp mù.
 * Phiên đối soát: opening/closing, khớp, chưa khớp, phí, chênh lệch, người duyệt (≠ người lập); chốt giữ snapshot; sửa sau chốt
 * bằng phiên điều chỉnh kỳ có lý do + audit, không thay lịch sử im lặng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, zReason } from "@taki/contracts";
import { assertTransition, D, detectPromptInjection, dstr, dsum, fold, isIsoDate, newId } from "@taki/domain";
import { contentHash, fileHash, statementFingerprint } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { financeScopeSql } from "../../lib/access";
import { actorCanDecide, createApprovalRequest, expirePendingFor, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { loadReceiptBalances } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import { ingestSourceTransaction } from "../../lib/ingest";
import { assertLegalEntity, DATASETS, EXC_KIND, EXC_STATUS, freeCode, hasAny, IMPORT_STATUS, LINE_STATUS, plain, prefixFor, RECON_KIND, RECON_STATUS, requireFinanceRead, ROW_STATUS } from "./g4-shared";

const zDateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD").refine((s) => isIsoDate(s), "Ngày không hợp lệ");
const zDataset = z.enum(DATASETS);

// =====================================================================================================================
// Đọc sao kê: CSV/JSON → dòng chuẩn hoá
// =====================================================================================================================

export interface ParsedRow { line_no: number; raw: Record<string, string>; txn_date: string | null; amount: string | null; description: string | null; external_id: string | null; error: string | null }

const HEADER_KEYS: Record<"date" | "amount" | "description" | "external_id", string[]> = {
  date: ["ngay", "ngay giao dich", "ngay gd", "ngay hach toan", "date", "txn_date"],
  amount: ["so tien", "so tien ghi co", "ghi co", "amount", "credit"],
  description: ["noi dung", "noi dung chuyen khoan", "dien giai", "mo ta", "description"],
  external_id: ["ma gd", "ma giao dich", "so gd", "so tham chieu", "ma tham chieu", "external_id", "transaction_id"]
};
const FIELD_LABEL: Record<string, string> = { date: "Ngày", amount: "Số tiền", description: "Nội dung", external_id: "Mã GD" };

export function parseCsv(text: string): string[][] {
  const t = text.replace(/^﻿/, "");
  const first = t.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t"].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') {
        if (t[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function parseAmount(raw: string): string | null {
  let s = String(raw ?? "").replace(/\s|đ|₫|vnd/gi, "");
  if (!s) return null;
  const neg = s.startsWith("-") || /^\(.*\)$/.test(s);
  s = s.replace(/^[-+(]/, "").replace(/\)$/, "");
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  if (!/^\d{1,15}(\.\d{1,2})?$/.test(s)) return null;
  const v = dstr(s);
  return neg && v !== "0" ? `-${v}` : v;
}

export function parseDate(raw: string): string | null {
  const v = String(raw ?? "").trim();
  let d: string | null = null;
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) d = `${m[1]}-${m[2]}-${m[3]}`;
  else {
    m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (m) d = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  if (!d || !isIsoDate(d)) return null;
  return new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d ? d : null;
}

function mapHeaders(headers: string[]): { index: Record<string, number>; mapping: Record<string, string>; missing: string[] } {
  const index: Record<string, number> = {};
  const mapping: Record<string, string> = {};
  headers.forEach((h, i) => {
    const f = fold(h).replace(/[_:]+/g, " ").replace(/\s+/g, " ").trim();
    for (const [k, alts] of Object.entries(HEADER_KEYS)) if (index[k] === undefined && alts.includes(f)) {
      index[k] = i;
      mapping[k] = h.trim();
    }
  });
  const missing = ["date", "amount", "description"].filter((k) => index[k] === undefined).map((k) => FIELD_LABEL[k]);
  return { index, mapping, missing };
}

function normRow(lineNo: number, raw: Record<string, string>, get: (k: string) => string): ParsedRow {
  const dateRaw = get("date");
  const amountRaw = get("amount");
  const description = plain(get("description").trim(), 500) || null;
  const ext = get("external_id").trim();
  const txn_date = parseDate(dateRaw);
  const amount = parseAmount(amountRaw);
  let error: string | null = null;
  if (!dateRaw.trim()) error = "Thiếu ngày giao dịch";
  else if (!txn_date) error = `Ngày "${plain(dateRaw, 40)}" không đúng định dạng (dd/mm/yyyy hoặc yyyy-mm-dd)`;
  else if (!amountRaw.trim()) error = "Thiếu số tiền";
  else if (amount === null) error = `Số tiền "${plain(amountRaw, 40)}" không đúng định dạng`;
  else if (D(amount).lte(0)) error = "Giao dịch chi ra hoặc bằng 0: không nhập thành khoản thu";
  else if (ext && !/^[\w:.\-/]{3,80}$/.test(ext)) error = "Mã giao dịch có ký tự không hợp lệ";
  return { line_no: lineNo, raw, txn_date, amount, description, external_id: ext || null, error };
}

export function parseStatement(input: { csv?: string | null; rows?: Record<string, unknown>[] | null }): { rows: ParsedRow[]; mapping: Record<string, string> } {
  if (input.csv !== undefined && input.csv !== null) {
    const table = parseCsv(input.csv);
    if (table.length < 2) throw new DomainError("VALIDATION_FAILED", "Tệp sao kê không có dòng dữ liệu (cần dòng tiêu đề + ít nhất 1 dòng)");
    const { index, mapping, missing } = mapHeaders(table[0]);
    if (missing.length) throw new DomainError("VALIDATION_FAILED", `Không ánh xạ được cột: ${missing.join(", ")}`, { fieldErrors: { mapping: `Cần các cột ${["Ngày", "Số tiền", "Nội dung", "Mã GD (nếu có)"].join(", ")}` }, context: { headers: table[0].map((h) => plain(h, 60)) } });
    if (table.length - 1 > 5000) throw new DomainError("VALIDATION_FAILED", "Tệp quá 5.000 dòng; tách thành nhiều tệp");
    const rows = table.slice(1).map((cells, i) => {
      const raw: Record<string, string> = {};
      table[0].forEach((h, j) => (raw[plain(h.trim(), 60) ?? `c${j}`] = plain(cells[j] ?? "", 500) ?? ""));
      return normRow(i + 1, raw, (k) => (index[k] === undefined ? "" : String(cells[index[k]] ?? "")));
    });
    return { rows, mapping };
  }
  const list = input.rows ?? [];
  if (!list.length) throw new DomainError("VALIDATION_FAILED", "Không có dòng sao kê nào", { fieldErrors: { rows: "Bắt buộc" } });
  const { index: _i, mapping, missing } = mapHeaders(Object.keys(list[0]));
  if (missing.length) throw new DomainError("VALIDATION_FAILED", `Không ánh xạ được cột: ${missing.join(", ")}`, { fieldErrors: { mapping: "Cần các cột Ngày, Số tiền, Nội dung, Mã GD (nếu có)" } });
  const rows = list.map((obj, i) => {
    const raw: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) raw[plain(k, 60) ?? k] = v === null || v === undefined ? "" : plain(String(v), 500) ?? "";
    return normRow(i + 1, raw, (k) => {
      const col = mapping[k];
      const v = col === undefined ? undefined : obj[col];
      return v === null || v === undefined ? "" : String(v);
    });
  });
  return { rows, mapping };
}

// =====================================================================================================================
// Kiểm tra lô sao kê (trong transaction)
// =====================================================================================================================

interface BatchRow { id: string; code: string; legal_entity_id: string; provider: string; merchant_account: string; file_name: string; status: string; dataset: string; uploaded_by: string; version?: number }

const baseKey = (date: string, amount: string, desc: string | null) => `${date}|${dstr(amount)}|${fold(desc ?? "").replace(/\s+/g, " ").trim()}`;

async function validateRows(q: Queryable, ctx: Ctx, batch: BatchRow, rows: ParsedRow[]): Promise<{ valid: number; duplicate: number; error: number; collision: number; exceptions: string[] }> {
  const exts = [...new Set(rows.filter((r) => !r.error && r.external_id).map((r) => r.external_id!))];
  const existing = exts.length ? (await q.query<{ id: string; external_transaction_id: string; amount: string; import_batch_id: string | null }>("SELECT id, external_transaction_id, amount, import_batch_id FROM provider_transactions WHERE provider = $1 AND merchant_account = $2 AND external_transaction_id = ANY($3)", [batch.provider, batch.merchant_account, exts])).rows : [];
  const byExt = new Map(existing.map((p) => [p.external_transaction_id, p]));
  const evid = existing.length ? (await q.query<{ provider_transaction_id: string; source_kind: string; source_ref: string }>("SELECT provider_transaction_id, source_kind, source_ref FROM transaction_evidence WHERE provider_transaction_id = ANY($1)", [existing.map((p) => p.id)])).rows : [];
  const dates = [...new Set(rows.filter((r) => !r.error && !r.external_id && r.txn_date).map((r) => r.txn_date!))];
  const fpExisting = dates.length ? (await q.query<{ id: string; txn_date: string; amount: string; description: string | null }>("SELECT id, txn_date::text, amount, description FROM provider_transactions WHERE provider = $1 AND merchant_account = $2 AND id_kind = 'fingerprint' AND txn_date = ANY($3::date[])", [batch.provider, batch.merchant_account, dates])).rows : [];
  const fpBase = new Map(fpExisting.map((p) => [baseKey(String(p.txn_date).slice(0, 10), money(p.amount)!, p.description), p]));

  const seenExt = new Map<string, number>();
  const seenBase = new Map<string, number>();
  const occ = new Map<string, number>();
  const counts = { valid: 0, duplicate: 0, error: 0, collision: 0, exceptions: [] as string[] };
  const now = ctx.nowIso();
  for (const r of rows) {
    let status: "valid" | "duplicate" | "error" | "collision" = "valid";
    let error = r.error;
    let ptxId: string | null = null;
    let fingerprint: string | null = null;
    let exception: { kind: string; title: string; amount: string | null; ptx: string | null } | null = null;
    if (error) status = "error";
    else if (r.external_id) {
      const ex = byExt.get(r.external_id);
      const first = seenExt.get(r.external_id);
      if (first !== undefined) {
        status = "duplicate";
        error = `Trùng mã giao dịch với dòng ${first} trong cùng tệp: không ghi lần hai`;
      } else if (ex) {
        if (!D(money(ex.amount)!).eq(D(r.amount!))) {
          status = "error";
          error = `Mã giao dịch đã có với số tiền khác (${money(ex.amount)}): cần tra soát, không ghi`;
          exception = { kind: "amount_mismatch", title: `${batch.code} dòng ${r.line_no}: mã ${r.external_id} lệch số tiền với giao dịch đã ghi`, amount: r.amount, ptx: ex.id };
        } else {
          status = "duplicate";
          ptxId = ex.id;
          const ev = evid.filter((e) => e.provider_transaction_id === ex.id);
          const hook = ev.find((e) => e.source_kind === "webhook");
          const stmt = ev.find((e) => e.source_kind === "statement");
          error = hook ? "Giao dịch đã ghi nhận qua webhook: khi ghi lô chỉ liên kết thêm bằng chứng sao kê, không tạo khoản thu thứ hai" : `Đã có trong sao kê ${stmt ? stmt.source_ref.split("#")[0] : "trước"} (cùng mã giao dịch nguồn): chỉ liên kết bằng chứng`;
        }
      }
      seenExt.set(r.external_id, first ?? r.line_no);
    } else {
      const key = baseKey(r.txn_date!, r.amount!, r.description);
      const n = (occ.get(key) ?? 0) + 1;
      occ.set(key, n);
      fingerprint = statementFingerprint({ namespace: batch.provider, account: batch.merchant_account, date: r.txn_date!, amount: r.amount!, description: r.description ?? "", occurrence: n });
      const prev = seenBase.get(key);
      const old = fpBase.get(key);
      if (prev !== undefined) {
        status = "collision";
        error = `Cùng ngày, số tiền, nội dung với dòng ${prev} nhưng nguồn không có mã: cần người kiểm tra, không gộp mù`;
        exception = { kind: "duplicate_suspect", title: `${batch.code} dòng ${r.line_no} trùng nghi vấn với dòng ${prev}`, amount: r.amount, ptx: null };
      } else if (old) {
        status = "collision";
        error = "Giống giao dịch thiếu mã đã ghi trước đó (cùng ngày, số tiền, nội dung): cần người kiểm tra là cùng hay khác giao dịch";
        exception = { kind: "duplicate_suspect", title: `${batch.code} dòng ${r.line_no} trùng nghi vấn với giao dịch đã ghi`, amount: r.amount, ptx: old.id };
      }
      if (prev === undefined) seenBase.set(key, r.line_no);
    }
    const rowId = newId("imr");
    await q.query("INSERT INTO import_rows (id, tenant_id, batch_id, line_no, raw, txn_date, amount, description, external_id, fingerprint, status, error, provider_transaction_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)", [rowId, ctx.tenant.id, batch.id, r.line_no, JSON.stringify(r.raw), r.txn_date, r.amount, r.description, r.external_id, fingerprint, status, error, ptxId]);
    counts[status]++;
    if (exception) {
      const code = await freeCode(q, ctx.tenant.id, batch.legal_entity_id, "exception", prefixFor(batch.legal_entity_id, "EX"), "recon_exceptions");
      await q.query("INSERT INTO recon_exceptions (id, tenant_id, legal_entity_id, code, kind, title, amount, provider_transaction_id, import_row_id, status, owner_label, due_at, evidence, comments, created_at, dataset) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open','Chưa phân công',$10,$11,'[]'::jsonb,$12,$13)", [newId("exc"), ctx.tenant.id, batch.legal_entity_id, code, exception.kind, exception.title, exception.amount, exception.ptx, rowId, new Date(ctx.now().getTime() + 86_400_000).toISOString(), JSON.stringify([{ label: `Dòng sao kê ${batch.code}#${r.line_no}`, ref: rowId }]), now, batch.dataset]);
      counts.exceptions.push(code);
    }
  }
  return counts;
}

/** Tham chiếu đã kiểm soát: mã tham chiếu của một yêu cầu thu (cùng pháp nhân) xuất hiện nguyên văn trong nội dung chuyển khoản. */
async function controlledReferences(q: Queryable, legalEntityId: string): Promise<{ reference: string; folded: string; code: string; order_id: string }[]> {
  const rows = (await q.query<{ reference: string; code: string; order_id: string }>("SELECT reference, code, order_id FROM payment_requests WHERE legal_entity_id = $1 AND status IN ('active','fulfilled','expired','superseded','revoked')", [legalEntityId])).rows;
  return rows.map((r) => ({ ...r, folded: fold(r.reference) }));
}

function referenceFor(desc: string | null, refs: { reference: string; folded: string; code: string }[]): { reference: string; code: string } | null {
  if (!desc) return null;
  const f = fold(desc);
  const hits = refs.filter((r) => r.folded.length >= 6 && f.includes(r.folded));
  const uniq = [...new Map(hits.map((h) => [h.reference, h])).values()];
  return uniq.length === 1 ? { reference: uniq[0].reference, code: uniq[0].code } : null;
}

/** Ghi một dòng sao kê qua lib/ingest (một lần theo identity nguồn; dòng trùng chỉ thêm bằng chứng). */
async function ingestRow(q: Queryable, ctx: Ctx, batch: BatchRow, row: { id: string; line_no: number; txn_date: string; amount: string; description: string | null; external_id: string | null; fingerprint: string | null }, refs: { reference: string; folded: string; code: string; order_id: string }[], note: string | null) {
  const ref = referenceFor(row.description, refs);
  return ingestSourceTransaction(q, {
    tenantId: ctx.tenant.id,
    legalEntityId: batch.legal_entity_id,
    provider: batch.provider,
    merchantAccount: batch.merchant_account,
    externalId: row.external_id ?? row.fingerprint!,
    idKind: row.external_id ? "provider" : "fingerprint",
    kind: "payment",
    direction: "in",
    amount: row.amount,
    currency: "VND",
    txnDate: row.txn_date,
    description: row.description,
    reference: ref?.reference ?? null,
    providerState: "succeeded",
    importBatchId: batch.id,
    dataset: batch.dataset,
    evidence: { source_kind: "statement", source_ref: `${batch.code}#${row.line_no}`, trusted: true, note },
    actor: ctx.member.id,
    at: ctx.nowIso(),
    traceId: ctx.traceId
  });
}

async function loadBatch(ctx: Ctx, id: string): Promise<BatchRow & Record<string, any>> {
  const params: unknown[] = [id];
  const row = (await ctx.q<BatchRow & Record<string, any>>(`SELECT b.* FROM import_batches b WHERE (b.id = $1 OR b.code = $1) AND ${financeScopeSql(ctx, "b", params)}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

async function presentBatch(ctx: Ctx, b: Record<string, any>) {
  const rows = await ctx.q("SELECT r.id, r.line_no, r.raw, r.txn_date::text AS txn_date, r.amount, r.description, r.external_id, r.fingerprint, r.status, r.error, r.provider_transaction_id, p.external_transaction_id AS ptx_ext, rc.code AS receipt_code, rc.id AS receipt_id, e.code AS exception_code, e.id AS exception_id, e.status AS exception_status FROM import_rows r LEFT JOIN provider_transactions p ON p.id = r.provider_transaction_id LEFT JOIN receipts rc ON rc.provider_transaction_id = r.provider_transaction_id LEFT JOIN recon_exceptions e ON e.import_row_id = r.id WHERE r.batch_id = $1 ORDER BY r.line_no", [b.id]);
  const refs = await ctx.tx((q) => controlledReferences(q, b.legal_entity_id));
  const people = await membersLite(ctx, [b.uploaded_by, b.committed_by]);
  const evid = rows.length ? await ctx.q<{ source_ref: string; provider_transaction_id: string }>("SELECT source_ref, provider_transaction_id FROM transaction_evidence WHERE source_kind = 'statement' AND source_ref LIKE $1", [`${b.code}#%`]) : [];
  const linked = new Set(evid.map((e) => e.source_ref));
  const items = rows.map((r: any) => {
    const ref = r.status === "valid" || r.status === "committed" ? referenceFor(r.description, refs) : null;
    const flags = detectPromptInjection(String(r.description ?? ""));
    return {
      id: r.id,
      line_no: r.line_no,
      raw: r.raw,
      txn_date: r.txn_date ? String(r.txn_date).slice(0, 10) : null,
      amount: money(r.amount),
      description: r.description,
      external_id: r.external_id,
      fingerprint: r.fingerprint,
      id_kind: r.external_id ? "provider" : r.fingerprint ? "fingerprint" : null,
      status: r.status,
      status_label: ROW_STATUS[r.status]?.label ?? r.status,
      status_tone: ROW_STATUS[r.status]?.tone ?? "neutral",
      error: r.error,
      provider_transaction_id: r.provider_transaction_id,
      source_external_id: r.ptx_ext,
      receipt: r.receipt_id ? { id: r.receipt_id, code: r.receipt_code } : null,
      evidence_linked: linked.has(`${b.code}#${r.line_no}`),
      reference_match: ref ? { reference: ref.reference, payment_request_code: ref.code } : null,
      exception: r.exception_id ? { id: r.exception_id, code: r.exception_code, status: r.exception_status } : null,
      untrusted_flags: flags.length ? ["Nội dung chứa chỉ dẫn lạ: hiển thị như văn bản thuần, không thực thi"] : []
    };
  });
  const sum = (st: string[]) => dstr(dsum(items.filter((i) => st.includes(i.status) && i.amount).map((i) => i.amount!)));
  return {
    id: b.id,
    code: b.code,
    legal_entity_id: b.legal_entity_id,
    provider: b.provider,
    merchant_account: b.merchant_account,
    file_name: b.file_name,
    file_sha: b.file_sha,
    status: b.status,
    status_label: IMPORT_STATUS[b.status]?.label ?? b.status,
    status_tone: IMPORT_STATUS[b.status]?.tone ?? "neutral",
    mapping: b.mapping,
    dataset: b.dataset,
    counts: { total: b.rows_total, valid: b.rows_valid, duplicate: b.rows_duplicate, error: b.rows_error, collision: b.rows_collision },
    amounts: { valid: sum(["valid", "committed"]), duplicate: sum(["duplicate"]), collision: sum(["collision"]), error: sum(["error"]) },
    uploaded_by: lite(people, b.uploaded_by),
    committed_by: lite(people, b.committed_by),
    committed_at: iso(b.committed_at),
    created_at: iso(b.created_at),
    can_commit: b.status === "validated" && ctx.has("statement.import"),
    cannot_commit_reason: b.status !== "validated" ? (b.status === "committed" ? "Lô đã ghi; không ghi lại lần hai" : "Lô chưa qua bước kiểm tra") : ctx.has("statement.import") ? null : "Cần quyền nhập sao kê",
    rows: items,
    rules: [
      "Dòng hợp lệ: ghi giao dịch nguồn + khoản thu đã xác nhận (sao kê là nguồn tin cậy).",
      "Dòng trùng mã giao dịch đã có (webhook hoặc tệp khác): chỉ liên kết thêm bằng chứng, không tạo khoản thu thứ hai.",
      "Dòng thiếu mã dùng dấu vân tay có namespace + số thứ tự; trùng ngày, số tiền, nội dung → va chạm, chờ người kiểm tra.",
      "Khớp đơn chỉ theo mã tham chiếu yêu cầu thu đã kiểm soát; không gán theo tên gần giống."
    ]
  };
}

// =====================================================================================================================
// Đối soát hai lớp
// =====================================================================================================================

export interface DraftLine {
  layer: "customer" | "payout";
  legal_entity_id: string;
  dataset: string;
  provider_transaction_id: string | null;
  receipt_id: string | null;
  payout_id: string | null;
  label: string;
  amount: string;
  status: "matched" | "candidate" | "unmatched" | "fee" | "difference" | "approved";
  match_rule: string | null;
  note: string | null;
  detail?: Record<string, unknown>;
}

interface Scope { les: string[]; datasets: string[]; from: string; to: string; tolerance: string }

/** Lớp 1: giao dịch khách trả ↔ khoản thu. Chỉ đọc; trả dòng nháp (dùng cho GET và khi lập phiên). */
export async function computeCustomerLayer(q: Queryable, s: Scope, opts: { gatewayOnly?: boolean } = {}): Promise<DraftLine[]> {
  const ptx = (await q.query<any>(`SELECT id, legal_entity_id, provider, merchant_account, external_transaction_id, id_kind, amount, currency, txn_date::text AS txn_date, description, reference, dataset, payout_id FROM provider_transactions WHERE legal_entity_id = ANY($1) AND dataset = ANY($2) AND kind = 'payment' AND direction = 'in' AND txn_date BETWEEN $3::date AND $4::date ${opts.gatewayOnly ? "AND provider LIKE 'gateway%'" : ""} ORDER BY txn_date, external_transaction_id`, [s.les, s.datasets, s.from, s.to])).rows;
  const rc = (await q.query<any>("SELECT r.id, r.code, r.legal_entity_id, r.provider_transaction_id, r.customer_id, r.order_hint_id, r.amount, r.currency, r.txn_date::text AS txn_date, r.status, r.source_kind, r.dataset, c.display_name AS customer_name FROM receipts r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.legal_entity_id = ANY($1) AND r.dataset = ANY($2) AND r.status IN ('confirmed','pending_verification') AND (r.txn_date BETWEEN $3::date AND $4::date OR r.provider_transaction_id = ANY($5))", [s.les, s.datasets, s.from, s.to, ptx.map((p) => p.id)])).rows;
  const bal = await loadReceiptBalances(q, rc.map((r) => r.id));
  const ev = ptx.length ? (await q.query<{ provider_transaction_id: string; source_kind: string; source_ref: string; trusted: boolean }>("SELECT provider_transaction_id, source_kind, source_ref, trusted FROM transaction_evidence WHERE provider_transaction_id = ANY($1) ORDER BY received_at", [ptx.map((p) => p.id)])).rows : [];
  const prs = (await q.query<any>("SELECT p.code, p.reference, p.amount, p.order_id, o.code AS order_code, c.display_name AS customer_name, p.legal_entity_id FROM payment_requests p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id WHERE p.legal_entity_id = ANY($1) AND p.status = 'active' AND o.dataset = ANY($2)", [s.les, s.datasets])).rows;
  const tol = D(s.tolerance || "0");
  const out: DraftLine[] = [];
  const unknownReceipts: any[] = [];
  for (const p of ptx) {
    const r = rc.find((x) => x.provider_transaction_id === p.id);
    const amt = money(p.amount)!;
    const evidence = ev.filter((e) => e.provider_transaction_id === p.id).map((e) => ({ source_kind: e.source_kind, source_ref: e.source_ref, trusted: e.trusted }));
    const base = { layer: "customer" as const, legal_entity_id: p.legal_entity_id, dataset: p.dataset, provider_transaction_id: p.id, payout_id: p.payout_id ?? null };
    const detail = { external_id: p.external_transaction_id, provider: p.provider, id_kind: p.id_kind, txn_date: String(p.txn_date).slice(0, 10), description: plain(p.description, 200), reference: p.reference, evidence, receipt: r ? { id: r.id, code: r.code, status: r.status, amount: money(r.amount), customer_name: r.customer_name ?? null } : null };
    if (!r) {
      out.push({ ...base, receipt_id: null, label: `${p.external_transaction_id} · chưa có khoản thu`, amount: amt, status: "unmatched", match_rule: null, note: "Giao dịch nguồn chưa có khoản thu tương ứng: kiểm tra nguồn trước khi ghi nhận", detail });
      continue;
    }
    const diff = D(amt).minus(D(money(r.amount)!));
    if (r.currency !== p.currency || diff.abs().gt(tol)) {
      out.push({ ...base, receipt_id: r.id, label: `${r.code} · ${p.external_transaction_id}`, amount: dstr(diff), status: "difference", match_rule: "external_transaction_id", note: r.currency !== p.currency ? "Khác tiền tệ: cần luồng quy đổi riêng" : `Lệch ${dstr(diff)} giữa giao dịch nguồn và khoản thu`, detail });
      continue;
    }
    if (r.status !== "confirmed") {
      out.push({ ...base, receipt_id: r.id, label: `${r.code} · ${p.external_transaction_id}`, amount: amt, status: "unmatched", match_rule: "external_transaction_id", note: "Khoản thu chờ kiểm tra nguồn: chưa tính vào số đã thu", detail });
      continue;
    }
    const b = bal.get(r.id);
    const unknown = !r.customer_id && !r.order_hint_id && b && D(b.allocated_posted).isZero();
    if (unknown) {
      unknownReceipts.push({ ...r, ptx: p });
      out.push({ ...base, receipt_id: r.id, label: `${r.code} · ${p.external_transaction_id}${p.reference ? "" : " (thiếu mã đơn)"}`, amount: amt, status: "unmatched", match_rule: "external_transaction_id", note: "Đã xác nhận tiền vào, chưa xác định khách/đơn (giữ chưa phân bổ, xem ngoại lệ)", detail });
      continue;
    }
    out.push({ ...base, receipt_id: r.id, label: `${r.code} · ${p.external_transaction_id}`, amount: amt, status: "matched", match_rule: p.reference ? "reference" : p.id_kind === "fingerprint" ? "fingerprint" : "external_transaction_id", note: p.reference ? `Khớp mã tham chiếu đã kiểm soát ${p.reference}` : null, detail });
  }
  // Thông báo khách "đã chuyển" (chưa có giao dịch nguồn): không phải tiền; chỉ gợi ý ứng viên cùng số tiền/ngày gần nhau
  const notices = rc.filter((r) => !r.provider_transaction_id && r.status === "pending_verification");
  const usedPairs = new Set<string>();
  for (const n of notices) {
    const near = unknownReceipts.filter((u) => u.currency === n.currency && D(money(u.amount)!).eq(D(money(n.amount)!)) && Math.abs(Date.parse(`${u.txn_date}T00:00:00Z`) - Date.parse(`${n.txn_date}T00:00:00Z`)) <= 3 * 86_400_000);
    for (const u of near) {
      usedPairs.add(`${u.id}:${n.id}`);
      out.push({ layer: "customer", legal_entity_id: n.legal_entity_id, dataset: n.dataset, provider_transaction_id: u.ptx.id, receipt_id: n.id, payout_id: null, label: `${n.code} ↔ ${u.code} · ${u.ptx.external_transaction_id}`, amount: money(n.amount)!, status: "candidate", match_rule: "near_amount_date", note: `Cùng số tiền, ngày gần nhau với thông báo của ${n.customer_name ?? "khách"}: chỉ là ứng viên, người kiểm tra phải xác minh nguồn, không tự gán`, detail: { notice: { id: n.id, code: n.code }, receipt: { id: u.id, code: u.code } } });
    }
    if (!near.length) out.push({ layer: "customer", legal_entity_id: n.legal_entity_id, dataset: n.dataset, provider_transaction_id: null, receipt_id: n.id, payout_id: null, label: `${n.code} · thông báo của khách`, amount: money(n.amount)!, status: "unmatched", match_rule: null, note: "Khách báo đã chuyển; chưa có giao dịch ngân hàng tương ứng (ảnh chuyển khoản không phải xác nhận)", detail: { notice: { id: n.id, code: n.code, customer_name: n.customer_name ?? null } } });
  }
  // Khoản chưa rõ khách: yêu cầu thu đang hiệu lực cùng số tiền / tên khách gần giống → CHỈ ứng viên
  for (const u of unknownReceipts) {
    const f = fold(u.ptx.description ?? "");
    for (const pr of prs.filter((x) => x.legal_entity_id === u.legal_entity_id)) {
      const sameAmount = D(money(pr.amount)!).eq(D(money(u.amount)!));
      const nameHint = pr.customer_name && fold(pr.customer_name).split(" ").filter((w: string) => w.length >= 4 && !["cong", "ty"].includes(w)).some((w: string) => f.includes(w));
      if (!sameAmount && !nameHint) continue;
      out.push({ layer: "customer", legal_entity_id: u.legal_entity_id, dataset: u.dataset, provider_transaction_id: u.ptx.id, receipt_id: u.id, payout_id: null, label: `${u.code} ↔ ${pr.code} (${pr.order_code})`, amount: money(u.amount)!, status: "candidate", match_rule: sameAmount ? "same_amount" : "name_hint", note: `${sameAmount ? "Cùng số tiền với yêu cầu thu" : "Nội dung gần giống tên khách"} ${pr.code}: chỉ là ứng viên, không tự phân bổ`, detail: { payment_request: pr.code, order_code: pr.order_code } });
    }
  }
  return out;
}

/** Lớp 2: payout cổng thu ↔ tiền ngân hàng nhận. */
export async function computePayoutLayer(q: Queryable, s: Omit<Scope, "tolerance">): Promise<{ lines: DraftLine[]; payouts: any[] }> {
  const pays = (await q.query<any>("SELECT p.*, p.payout_date::text AS payout_day, b.external_transaction_id AS bank_ext, b.amount AS bank_amount, b.txn_date::text AS bank_date FROM payouts p LEFT JOIN provider_transactions b ON b.id = p.bank_transaction_id WHERE p.legal_entity_id = ANY($1) AND p.dataset = ANY($2) AND p.payout_date BETWEEN $3::date AND $4::date ORDER BY p.payout_date, p.code", [s.les, s.datasets, s.from, s.to])).rows;
  const lines: DraftLine[] = [];
  const views: any[] = [];
  for (const p of pays) {
    const cust = (await q.query<any>("SELECT x.id, x.external_transaction_id, x.amount, r.id AS receipt_id, r.code AS receipt_code FROM provider_transactions x LEFT JOIN receipts r ON r.provider_transaction_id = x.id WHERE x.payout_id = $1 AND x.kind = 'payment' ORDER BY x.external_transaction_id", [p.id])).rows;
    const feeTx = (await q.query<{ external_transaction_id: string }>("SELECT external_transaction_id FROM provider_transactions WHERE payout_id = $1 AND kind = 'fee' LIMIT 1", [p.id])).rows[0];
    const feeLine = (await q.query<{ label: string }>("SELECT label FROM reconciliation_lines WHERE payout_id = $1 AND status = 'fee' ORDER BY created_at LIMIT 1", [p.id])).rows[0];
    const feeRef = feeTx?.external_transaction_id ?? (feeLine?.label.includes("·") ? feeLine.label.split("·").pop()!.trim() : `Báo cáo phí ${p.code}`);
    const gross = money(p.gross)!;
    const custTotal = dstr(dsum(cust.map((c) => money(c.amount)!)));
    const net = money(p.net)!;
    const bank = p.bank_amount === null || p.bank_amount === undefined ? null : money(p.bank_amount)!;
    const diff = bank === null ? null : dstr(D(bank).minus(D(net)));
    const receiptIds = cust.map((c) => c.receipt_id).filter(Boolean);
    const allocs = receiptIds.length ? (await q.query<any>("SELECT o.id AS order_id, o.code AS order_code, sum(CASE WHEN a.entry_type = 'allocate' THEN a.amount ELSE -a.amount END) AS net FROM allocations a JOIN orders o ON o.id = a.order_id WHERE a.receipt_id = ANY($1) AND a.status = 'posted' GROUP BY o.id, o.code ORDER BY o.code", [receiptIds])).rows : [];
    const base = { layer: "payout" as const, legal_entity_id: p.legal_entity_id, dataset: p.dataset, payout_id: p.id };
    const custRef = cust.map((c) => c.external_transaction_id).join(", ") || "Chưa có giao dịch khách";
    lines.push({ ...base, layer: "customer", provider_transaction_id: cust[0]?.id ?? null, receipt_id: cust[0]?.receipt_id ?? null, label: `Khách thanh toán · ${custRef}`, amount: custTotal, status: D(custTotal).eq(D(gross)) ? "matched" : "difference", match_rule: "external_transaction_id", note: D(custTotal).eq(D(gross)) ? "Tổng giao dịch khách khớp tổng payout" : `Tổng giao dịch khách ${custTotal} khác tổng payout ${gross}`, detail: { diff: dstr(D(custTotal).minus(D(gross))) } });
    lines.push({ ...base, provider_transaction_id: null, receipt_id: null, label: `Phí cổng · ${feeRef}`, amount: dstr(D(money(p.fees)!).neg()), status: "fee", match_rule: null, note: "Phí theo hệ tài chính; không cộng nợ khách" });
    if (!D(money(p.refunds)!).isZero()) lines.push({ ...base, provider_transaction_id: null, receipt_id: null, label: `Hoàn trừ trong payout · ${p.code}`, amount: dstr(D(money(p.refunds)!).neg()), status: "fee", match_rule: null, note: "Hoàn đã trừ khi cổng chuyển tiền; đối chiếu với hồ sơ hoàn" });
    if (!D(money(p.adjustments)!).isZero()) lines.push({ ...base, provider_transaction_id: null, receipt_id: null, label: `Điều chỉnh payout · ${p.code}`, amount: money(p.adjustments)!, status: "fee", match_rule: null, note: "Điều chỉnh theo báo cáo cổng thu" });
    lines.push({ ...base, provider_transaction_id: p.bank_transaction_id ?? null, receipt_id: null, label: bank === null ? `Ngân hàng nhận · ${p.code} chưa thấy tiền về` : `Ngân hàng nhận · ${p.code}`, amount: bank ?? "0", status: bank === null ? "unmatched" : diff === "0" ? "matched" : "difference", match_rule: bank === null ? null : "payout_reference", note: bank === null ? "Chưa có giao dịch ngân hàng cho payout này" : null, detail: { diff: "0" } });
    lines.push({ ...base, provider_transaction_id: null, receipt_id: null, label: "Chênh lệch", amount: diff ?? dstr(D(net).neg()), status: diff === "0" ? "matched" : "difference", match_rule: null, note: diff === "0" ? `Khớp tổng: ${gross} − ${money(p.fees)} − ${money(p.refunds)} + ${money(p.adjustments)} = ${net}` : bank === null ? "Thiếu payout: chênh lệch bằng toàn bộ số dự kiến" : "Tiền về lệch số dự kiến sau phí/hoàn/điều chỉnh" });
    views.push({
      id: p.id,
      code: p.code,
      provider: p.provider,
      legal_entity_id: p.legal_entity_id,
      dataset: p.dataset,
      payout_date: String(p.payout_day).slice(0, 10),
      status: p.status,
      gross,
      fees: money(p.fees),
      refunds: money(p.refunds),
      adjustments: money(p.adjustments),
      net,
      bank_received: bank,
      difference: diff,
      rows: [
        { key: "customer", label: "Khách thanh toán", amount: custTotal, ref: custRef },
        { key: "fee", label: "Phí cổng", amount: money(p.fees), ref: feeRef },
        ...(D(money(p.refunds)!).isZero() ? [] : [{ key: "refunds", label: "Hoàn trừ trong payout", amount: money(p.refunds), ref: p.code }]),
        ...(D(money(p.adjustments)!).isZero() ? [] : [{ key: "adjustments", label: "Điều chỉnh", amount: money(p.adjustments), ref: p.code }]),
        { key: "bank", label: "Ngân hàng nhận", amount: bank, ref: bank === null ? "Chưa thấy tiền về" : p.code },
        { key: "difference", label: "Chênh lệch", amount: diff, ref: diff === "0" ? "Khớp tổng" : diff === null ? "Thiếu payout" : "Lệch" }
      ],
      customer_transactions: cust.map((c) => ({ external_id: c.external_transaction_id, amount: money(c.amount), receipt: c.receipt_id ? { id: c.receipt_id, code: c.receipt_code } : null })),
      orders_allocated: allocs.map((a) => ({ order_id: a.order_id, order_code: a.order_code, amount: money(a.net) })),
      note: "Đối soát hai lớp: khoản khách trả và khoản cổng chuyển về ngân hàng. Phí cổng không làm khách nợ thêm; đơn vẫn nhận đủ số khách trả."
    });
  }
  return { lines, payouts: views };
}

function totalsOf(kind: string, lines: DraftLine[], opening: string, periodReceipts: string, bankIn: string) {
  const fee = dstr(dsum(lines.filter((l) => l.status === "fee").map((l) => D(l.amount).abs())));
  // Dòng "Chênh lệch" của payout mang đúng phần lệch; dòng lệch khác mang phần lệch trong detail.diff (hoặc chính amount)
  const difference = dstr(dsum(lines.map((l) => (l.label === "Chênh lệch" ? D(l.amount) : l.status === "difference" ? D(String(l.detail?.diff ?? l.amount)) : D(0)))));
  const cust = lines.filter((l) => l.layer === "customer");
  const matched = dstr(dsum(cust.filter((l) => l.status === "matched" || l.status === "approved").map((l) => l.amount)));
  if (kind === "gateway_payout") {
    return { opening_total: opening, closing_total: dstr(D(opening).plus(D(bankIn))), matched_total: matched, unmatched_total: dstr(dsum(lines.filter((l) => l.status === "unmatched" && l.layer === "payout").map((l) => l.amount))), fee_total: fee, difference };
  }
  return { opening_total: opening, closing_total: dstr(D(opening).plus(D(periodReceipts))), matched_total: matched, unmatched_total: dstr(dsum(cust.filter((l) => l.status === "unmatched" && l.provider_transaction_id).map((l) => l.amount))), fee_total: fee, difference };
}

async function buildBatchLines(q: Queryable, kind: string, s: Scope): Promise<{ lines: DraftLine[]; totals: ReturnType<typeof totalsOf> }> {
  let lines: DraftLine[] = [];
  if (kind === "customer_receipts" || kind === "bank_statement") lines.push(...(await computeCustomerLayer(q, s)));
  if (kind === "gateway_payout" || kind === "bank_statement") {
    const p = await computePayoutLayer(q, s);
    lines.push(...(kind === "gateway_payout" ? p.lines : p.lines.filter((l) => l.layer === "payout")));
  }
  if (kind === "gateway_payout") lines = lines.filter((l, i, arr) => arr.findIndex((x) => x.label === l.label && x.payout_id === l.payout_id && x.layer === l.layer) === i);
  const opening = kind === "gateway_payout"
    ? money((await q.query<{ v: string }>("SELECT COALESCE(sum(b.amount),0) AS v FROM payouts p JOIN provider_transactions b ON b.id = p.bank_transaction_id WHERE p.legal_entity_id = ANY($1) AND p.dataset = ANY($2) AND p.payout_date < $3::date", [s.les, s.datasets, s.from])).rows[0]?.v)!
    : money((await q.query<{ v: string }>("SELECT COALESCE(sum(amount),0) AS v FROM receipts WHERE legal_entity_id = ANY($1) AND dataset = ANY($2) AND status IN ('confirmed','reversed') AND txn_date < $3::date", [s.les, s.datasets, s.from])).rows[0]?.v)!;
  const periodReceipts = money((await q.query<{ v: string }>("SELECT COALESCE(sum(amount),0) AS v FROM receipts WHERE legal_entity_id = ANY($1) AND dataset = ANY($2) AND status IN ('confirmed','reversed') AND txn_date BETWEEN $3::date AND $4::date", [s.les, s.datasets, s.from, s.to])).rows[0]?.v)!;
  const bankIn = dstr(dsum(lines.filter((l) => l.layer === "payout" && l.label.startsWith("Ngân hàng nhận")).map((l) => l.amount)));
  return { lines, totals: totalsOf(kind, lines, opening, periodReceipts, bankIn) };
}

function batchHash(b: Record<string, any>, lines: { id: string; status: string; amount: unknown; label?: string }[]): string {
  return contentHash({
    batch: b.id,
    kind: b.kind,
    period: [String(b.period_from).slice(0, 10), String(b.period_to).slice(0, 10)],
    totals: { opening: money(b.opening_total), closing: money(b.closing_total), matched: money(b.matched_total), unmatched: money(b.unmatched_total), fee: money(b.fee_total), difference: money(b.difference) },
    lines: [...lines].sort((a, b2) => (a.id < b2.id ? -1 : 1)).map((l) => [l.id, l.status, money(l.amount)])
  });
}

async function insertBatch(q: Queryable, ctx: Ctx, input: { kind: string; le: string; dataset: string; from: string; to: string; snapshot: unknown }): Promise<string> {
  const s: Scope = { les: [input.le], datasets: [input.dataset], from: input.from, to: input.to, tolerance: String(ctx.setting("reconcile_tolerance", "0")) };
  const { lines, totals } = await buildBatchLines(q, input.kind, s);
  const id = newId("rec");
  const code = await freeCode(q, ctx.tenant.id, input.le, "reconciliation", prefixFor(input.le, "REC"), "reconciliation_batches");
  const now = ctx.nowIso();
  await q.query("INSERT INTO reconciliation_batches (id, tenant_id, legal_entity_id, code, kind, period_from, period_to, opening_total, closing_total, matched_total, unmatched_total, fee_total, difference, status, snapshot, created_by, created_at, dataset, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open',$14,$15,$16,$17,1)", [id, ctx.tenant.id, input.le, code, input.kind, input.from, input.to, totals.opening_total, totals.closing_total, totals.matched_total, totals.unmatched_total, totals.fee_total, totals.difference, input.snapshot === null ? null : JSON.stringify(input.snapshot), ctx.member.id, now, input.dataset]);
  let n = 0;
  for (const l of lines) {
    n++;
    await q.query("INSERT INTO reconciliation_lines (id, tenant_id, batch_id, layer, provider_transaction_id, receipt_id, payout_id, label, amount, status, match_rule, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)", [`${id}_l${String(n).padStart(3, "0")}`, ctx.tenant.id, id, l.layer, l.provider_transaction_id, l.receipt_id, l.payout_id, l.label.slice(0, 300), l.amount, l.status, l.match_rule, l.note, now]);
  }
  // Thiếu payout / lệch tiền → hàng ngoại lệ có chủ, hạn (không trùng ngoại lệ đang mở cùng nguồn)
  for (const l of lines.filter((x) => x.status === "unmatched" && x.layer === "payout" && x.payout_id)) {
    const exists = (await q.query("SELECT 1 FROM recon_exceptions WHERE payout_id = $1 AND kind = 'missing_payout' AND status IN ('open','assigned','investigating')", [l.payout_id])).rows.length;
    if (!exists) {
      const ec = await freeCode(q, ctx.tenant.id, input.le, "exception", prefixFor(input.le, "EX"), "recon_exceptions");
      await q.query("INSERT INTO recon_exceptions (id, tenant_id, legal_entity_id, code, kind, title, amount, payout_id, status, owner_label, due_at, evidence, comments, created_at, dataset) VALUES ($1,$2,$3,$4,'missing_payout',$5,$6,$7,'open','Chưa phân công',$8,$9,'[]'::jsonb,$10,$11)", [newId("exc"), ctx.tenant.id, input.le, ec, `${code}: ${l.label}`, null, l.payout_id, new Date(ctx.now().getTime() + 2 * 86_400_000).toISOString(), JSON.stringify([{ label: `Phiên ${code}`, ref: id }]), now, input.dataset]);
    }
  }
  for (const l of lines.filter((x) => x.status === "difference" && x.layer === "customer" && x.provider_transaction_id && x.receipt_id)) {
    const exists = (await q.query("SELECT 1 FROM recon_exceptions WHERE provider_transaction_id = $1 AND kind = 'amount_mismatch' AND status IN ('open','assigned','investigating')", [l.provider_transaction_id])).rows.length;
    if (!exists) {
      const ec = await freeCode(q, ctx.tenant.id, input.le, "exception", prefixFor(input.le, "EX"), "recon_exceptions");
      await q.query("INSERT INTO recon_exceptions (id, tenant_id, legal_entity_id, code, kind, title, amount, provider_transaction_id, receipt_id, status, owner_label, due_at, evidence, comments, created_at, dataset) VALUES ($1,$2,$3,$4,'amount_mismatch',$5,$6,$7,$8,'open','Chưa phân công',$9,$10,'[]'::jsonb,$11,$12)", [newId("exc"), ctx.tenant.id, input.le, ec, `${l.label}: lệch tiền`, D(l.amount).abs().toFixed(), l.provider_transaction_id, l.receipt_id, new Date(ctx.now().getTime() + 86_400_000).toISOString(), JSON.stringify([{ label: `Phiên ${code}`, ref: id }]), now, input.dataset]);
    }
  }
  await ctx.audit(q, { action: "reconciliation.created", object_type: "reconciliation_batch", object_id: id, summary: `Lập phiên đối soát ${code} (${RECON_KIND[input.kind] ?? input.kind}) ${input.from} → ${input.to}: khớp ${totals.matched_total}, chưa khớp ${totals.unmatched_total}, phí ${totals.fee_total}, chênh lệch ${totals.difference}`, after: totals });
  await ctx.outbox(q, { aggregate_type: "reconciliation_batch", aggregate_id: id, aggregate_version: 1, type: "ReconciliationBatchCreated", payload: { batch_id: id, code, kind: input.kind, ...totals } });
  return id;
}

async function loadReconBatch(ctx: Ctx, id: string): Promise<Record<string, any>> {
  const params: unknown[] = [id];
  const b = (await ctx.q(`SELECT b.*, b.period_from::text AS period_from_s, b.period_to::text AS period_to_s FROM reconciliation_batches b WHERE (b.id = $1 OR b.code = $1) AND ${financeScopeSql(ctx, "b", params)}`, params))[0];
  if (!b) throw new DomainError("NOT_FOUND");
  return b;
}

async function presentReconBatches(ctx: Ctx, rows: Record<string, any>[], withLines: boolean) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const counts = await ctx.q<{ batch_id: string; status: string; n: number }>("SELECT batch_id, status, count(*)::int AS n FROM reconciliation_lines WHERE batch_id = ANY($1) GROUP BY batch_id, status", [ids]);
  const approvals = await ctx.q<ApprovalRow & { created_at: Date }>("SELECT * FROM approval_requests WHERE object_type = 'reconciliation' AND object_id = ANY($1) ORDER BY created_at DESC", [ids]);
  const lines = withLines ? await ctx.q<any>("SELECT * FROM reconciliation_lines WHERE batch_id = ANY($1) ORDER BY layer, id", [ids]) : [];
  const people = await membersLite(ctx, rows.flatMap((r) => [r.created_by, r.approved_by]));
  const out = [];
  for (const b of rows) {
    const ap = approvals.find((a) => a.object_id === b.id) ?? null;
    const right = ap && ap.state === "pending" ? await actorCanDecide(ctx, ap) : null;
    const pendingFor = ap && ap.state === "pending";
    const blockSubmit = !ctx.has("reconcile.run") ? "Cần quyền đối soát" : !["open", "reopened"].includes(b.status) ? `Phiên đang ở trạng thái ${RECON_STATUS[b.status]?.label ?? b.status}` : (counts.find((c) => c.batch_id === b.id && c.status === "candidate")?.n ?? 0) > 0 ? "Còn dòng ứng viên chưa được người kiểm tra quyết định" : null;
    out.push({
      id: b.id,
      code: b.code,
      kind: b.kind,
      kind_label: RECON_KIND[b.kind] ?? b.kind,
      legal_entity_id: b.legal_entity_id,
      dataset: b.dataset,
      period_from: String(b.period_from_s ?? b.period_from).slice(0, 10),
      period_to: String(b.period_to_s ?? b.period_to).slice(0, 10),
      opening_total: money(b.opening_total),
      closing_total: money(b.closing_total),
      matched_total: money(b.matched_total),
      unmatched_total: money(b.unmatched_total),
      fee_total: money(b.fee_total),
      difference: money(b.difference),
      status: b.status,
      status_label: RECON_STATUS[b.status]?.label ?? b.status,
      status_tone: RECON_STATUS[b.status]?.tone ?? "neutral",
      version: b.version,
      created_by: lite(people, b.created_by),
      approved_by: lite(people, b.approved_by),
      created_at: iso(b.created_at),
      closed_at: iso(b.closed_at),
      snapshot: b.snapshot ?? null,
      line_counts: Object.fromEntries(counts.filter((c) => c.batch_id === b.id).map((c) => [c.status, c.n])),
      approval: ap ? { id: ap.id, code: ap.code, state: ap.state, version: ap.version, content_hash: ap.content_hash, object_version: ap.object_version, require_step_up: ap.require_step_up, can_decide: Boolean(right?.ok), cannot_decide_reason: right ? right.reason : pendingFor ? null : "Đã có quyết định" } : null,
      actions: {
        submit: { allowed: !blockSubmit, reason: blockSubmit },
        decide: { allowed: Boolean(right?.ok), reason: !ap || ap.state !== "pending" ? "Không có yêu cầu duyệt đang chờ" : right?.reason ?? null },
        close: { allowed: b.status === "approved" && hasAny(ctx, "period.close", "reconcile.approve"), reason: b.status !== "approved" ? "Chỉ chốt phiên đã duyệt khớp" : hasAny(ctx, "period.close", "reconcile.approve") ? null : "Cần quyền chốt kỳ" },
        reopen: { allowed: ["approved", "closed"].includes(b.status) && hasAny(ctx, "period.close", "reconcile.approve"), reason: !["approved", "closed"].includes(b.status) ? "Chỉ mở lại phiên đã duyệt hoặc đã chốt" : hasAny(ctx, "period.close", "reconcile.approve") ? null : "Cần quyền chốt kỳ (trưởng tài chính)" }
      },
      lines: withLines
        ? lines.filter((l) => l.batch_id === b.id).map((l) => ({ id: l.id, layer: l.layer, label: l.label, amount: money(l.amount), status: l.status, status_label: LINE_STATUS[l.status]?.label ?? l.status, status_tone: LINE_STATUS[l.status]?.tone ?? "neutral", match_rule: l.match_rule, note: l.note, provider_transaction_id: l.provider_transaction_id, receipt_id: l.receipt_id, payout_id: l.payout_id }))
        : undefined
    });
  }
  return out;
}

// =====================================================================================================================
// Ngoại lệ (M22)
// =====================================================================================================================

async function presentExceptions(ctx: Ctx, rows: Record<string, any>[]) {
  const commenters = rows.flatMap((r) => ((r.comments ?? []) as { by: string }[]).map((c) => c.by));
  const people = await membersLite(ctx, [...rows.flatMap((r) => [r.owner_member_id, r.resolved_by]), ...commenters]);
  const nowMs = ctx.now().getTime();
  return rows.map((e) => {
    const title = String(e.title ?? "");
    const token = title.match(/^[A-Z]+(?:-[A-Z0-9]+)+/)?.[0] ?? null;
    const source_code = e.receipt_code ?? e.batch_code ?? e.payout_code ?? (e.ptx_provider && String(e.ptx_provider).startsWith("gateway") ? e.ptx_ext : null) ?? token ?? e.ptx_ext ?? e.code;
    const owner = lite(people, e.owner_member_id);
    const open = ["open", "assigned", "investigating"].includes(e.status);
    const due = iso(e.due_at);
    return {
      id: e.id,
      code: e.code,
      kind: e.kind,
      kind_label: EXC_KIND[e.kind] ?? e.kind,
      title,
      source_code,
      source: { receipt: e.receipt_id ? { id: e.receipt_id, code: e.receipt_code } : null, provider_transaction: e.provider_transaction_id ? { id: e.provider_transaction_id, external_id: e.ptx_ext, provider: e.ptx_provider } : null, import: e.import_row_id ? { row_id: e.import_row_id, batch_id: e.batch_id, batch_code: e.batch_code, line_no: e.line_no, row_status: e.row_status } : null, payout: e.payout_id ? { id: e.payout_id, code: e.payout_code } : null },
      amount: money(e.amount),
      value_label: e.import_row_id ? "1 dòng" : e.amount === null ? "Chưa rõ" : null,
      legal_entity_id: e.legal_entity_id,
      dataset: e.dataset,
      status: e.status,
      status_label: EXC_STATUS[e.status]?.label ?? e.status,
      status_tone: EXC_STATUS[e.status]?.tone ?? "neutral",
      outcome_label: e.status === "resolved" ? "Đã có kết quả" : e.status === "dismissed" ? "Bỏ qua có lý do" : "Chưa xác định",
      owner,
      owner_label: e.owner_label ?? owner?.display_name ?? "Chưa phân công",
      due_at: due,
      overdue: open && due ? Date.parse(due) < nowMs : false,
      evidence: e.evidence ?? [],
      comments: ((e.comments ?? []) as { by: string; at: string; text: string; flags?: string[] }[]).map((c) => ({ ...c, by_member: lite(people, c.by) })),
      resolution: e.resolution,
      resolved_at: iso(e.resolved_at),
      resolved_by: lite(people, e.resolved_by),
      created_at: iso(e.created_at),
      version: e.version,
      actions: {
        assign: { allowed: open && ctx.has("exception.manage"), reason: !open ? "Ngoại lệ đã đóng" : ctx.has("exception.manage") ? null : "Cần quyền xử lý ngoại lệ" },
        resolve: { allowed: open && ctx.has("exception.manage"), reason: !open ? "Ngoại lệ đã đóng" : ctx.has("exception.manage") ? null : "Cần quyền xử lý ngoại lệ" },
        dismiss: { allowed: open && ctx.has("exception.manage"), reason: !open ? "Ngoại lệ đã đóng" : ctx.has("exception.manage") ? null : "Cần quyền xử lý ngoại lệ" },
        allocate_link: e.kind === "unknown_customer" && e.receipt_id ? `/payments/${e.receipt_id}/allocate` : null,
        import_choice: e.kind === "duplicate_suspect" && e.import_row_id && e.row_status === "collision" && open
      }
    };
  });
}

const EXC_SELECT = `SELECT e.*, r.code AS receipt_code, p.external_transaction_id AS ptx_ext, p.provider AS ptx_provider, ir.line_no, ir.status AS row_status, ib.id AS batch_id, ib.code AS batch_code, po.code AS payout_code
  FROM recon_exceptions e
  LEFT JOIN receipts r ON r.id = e.receipt_id
  LEFT JOIN provider_transactions p ON p.id = e.provider_transaction_id
  LEFT JOIN import_rows ir ON ir.id = e.import_row_id
  LEFT JOIN import_batches ib ON ib.id = ir.batch_id
  LEFT JOIN payouts po ON po.id = e.payout_id`;

async function loadException(ctx: Ctx, id: string) {
  if (!hasAny(ctx, "exception.manage", "reconcile.run")) throw new DomainError("NOT_FOUND");
  const params: unknown[] = [id];
  const row = (await ctx.q(`${EXC_SELECT} WHERE (e.id = $1 OR e.code = $1) AND ${financeScopeSql(ctx, "e", params)}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

async function excResponse(ctx: Ctx, id: string) {
  const row = await loadException(ctx, id);
  return (await presentExceptions(ctx, [row]))[0];
}

// =====================================================================================================================
// Route
// =====================================================================================================================

export async function registerRecon(app: FastifyInstance, _deps: ServerDeps) {
  // ---------------------------------------------------------------- Duyệt phiên đối soát (người duyệt ≠ người lập)
  registerApprovalHandler("reconciliation", {
    label: "Phiên đối soát",
    async snapshot(q, objectId) {
      const b = (await q.query("SELECT * FROM reconciliation_batches WHERE id = $1", [objectId])).rows[0];
      if (!b) throw new DomainError("NOT_FOUND");
      const lines = (await q.query<{ id: string; status: string; amount: string }>("SELECT id, status, amount FROM reconciliation_lines WHERE batch_id = $1", [objectId])).rows;
      return { version: b.version, content_hash: batchHash(b, lines), amount: money(b.matched_total), legal_entity_id: b.legal_entity_id, order_id: null, code: b.code, preview: { kind: b.kind, kind_label: RECON_KIND[b.kind] ?? b.kind, period_from: String(b.period_from).slice(0, 10), period_to: String(b.period_to).slice(0, 10), opening_total: money(b.opening_total), closing_total: money(b.closing_total), matched_total: money(b.matched_total), unmatched_total: money(b.unmatched_total), fee_total: money(b.fee_total), difference: money(b.difference), created_by: b.created_by, line_count: lines.length, dataset: b.dataset } };
    },
    async onApproved(q, req, d) {
      const b = (await q.query("SELECT * FROM reconciliation_batches WHERE id = $1", [req.object_id])).rows[0];
      if (!b) throw new DomainError("NOT_FOUND");
      if (b.created_by === d.decided_by) throw new DomainError("SEGREGATION_VIOLATION", "Người duyệt phiên đối soát phải khác người lập phiên");
      assertTransition("reconciliation", b.status, "approved");
      await q.query("UPDATE reconciliation_batches SET status = 'approved', approved_by = $2, version = version + 1 WHERE id = $1", [b.id, d.decided_by]);
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: b.legal_entity_id, actor_id: d.decided_by, action: "reconciliation.approved", object_type: "reconciliation_batch", object_id: b.id, summary: `Duyệt khớp phiên ${b.code}: khớp ${money(b.matched_total)}, chênh lệch ${money(b.difference)}`, after: { status: "approved" }, trace_id: d.trace_id, at: d.at });
      await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: b.legal_entity_id, aggregate_type: "reconciliation_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "ReconciliationApproved", payload: { batch_id: b.id, code: b.code, matched_total: money(b.matched_total), difference: money(b.difference) }, correlation_id: d.trace_id, at: d.at });
    },
    async onRejected(q, req, d) {
      const b = (await q.query("SELECT * FROM reconciliation_batches WHERE id = $1", [req.object_id])).rows[0];
      if (!b || b.status !== "in_review") return;
      await q.query("UPDATE reconciliation_batches SET status = 'open', version = version + 1 WHERE id = $1", [b.id]);
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: b.legal_entity_id, actor_id: d.decided_by, action: "reconciliation.returned", object_type: "reconciliation_batch", object_id: b.id, summary: `Phiên ${b.code} trả về để xử lý lại`, reason: d.reason, trace_id: d.trace_id, at: d.at });
    },
    link: (req) => `/reconciliation?batch=${req.object_id}`
  });

  // ---------------------------------------------------------------- M21 tổng hợp
  app.get("/api/v1/reconciliation", async (req, reply) => {
    const ctx = req.ctx;
    requireFinanceRead(ctx);
    const qy = z.object({ legal_entity: z.string().max(64).optional(), dataset: z.string().max(20).optional(), from: zDateStr.optional(), to: zDateStr.optional() }).parse(req.query ?? {});
    const today = ctx.today();
    const from = qy.from ?? `${today.slice(0, 7)}-01`;
    const to = qy.to ?? today;
    if (from > to) throw new DomainError("VALIDATION_FAILED", "Từ ngày phải trước đến ngày", { fieldErrors: { from: "Sai khoảng ngày" } });
    const les = qy.legal_entity ? [assertLegalEntity(ctx, qy.legal_entity)] : ctx.legalEntityIds;
    // Lớp 1 và tổng tiền: một phạm vi dữ liệu (mặc định DEMO-A), không cộng dữ liệu mô phỏng với dữ liệu thật hay tình huống riêng.
    // Payout hiển thị từng bản ghi kèm nhãn phạm vi (không cộng gộp), nên lấy mọi phạm vi trong quyền.
    const datasets = qy.dataset && qy.dataset !== "all" ? [zDataset.parse(qy.dataset)] : [ctx.isDemoTenant ? "DEMO-A" : "LIVE"];
    const tolerance = String(ctx.setting("reconcile_tolerance", "0"));
    const { customer, payout } = await ctx.tx(async (q) => ({ customer: await computeCustomerLayer(q, { les, datasets, from, to, tolerance }), payout: await computePayoutLayer(q, { les, datasets: [...DATASETS], from, to }) }));
    const bp: unknown[] = [];
    let bWhere = financeScopeSql(ctx, "b", bp);
    bp.push(les);
    bWhere += ` AND b.legal_entity_id = ANY($${bp.length})`;
    // Danh sách phiên: từng phiên mang nhãn phạm vi (không cộng gộp); lọc theo phạm vi khi người dùng chọn cụ thể
    bp.push(qy.dataset && qy.dataset !== "all" ? datasets : [...DATASETS]);
    bWhere += ` AND b.dataset = ANY($${bp.length})`;
    const batches = await ctx.q(`SELECT b.*, b.period_from::text AS period_from_s, b.period_to::text AS period_to_s FROM reconciliation_batches b WHERE ${bWhere} ORDER BY b.created_at DESC LIMIT 30`, bp);
    const ip: unknown[] = [];
    let iWhere = financeScopeSql(ctx, "b", ip);
    ip.push(les);
    iWhere += ` AND b.legal_entity_id = ANY($${ip.length})`;
    const imports = await ctx.q(`SELECT b.id, b.code, b.file_name, b.status, b.rows_total, b.rows_valid, b.rows_duplicate, b.rows_error, b.rows_collision, b.created_at, b.committed_at, b.dataset, b.legal_entity_id FROM import_batches b WHERE ${iWhere} ORDER BY b.created_at DESC LIMIT 10`, ip);
    const ep: unknown[] = [];
    let eWhere = financeScopeSql(ctx, "e", ep);
    ep.push(les);
    eWhere += ` AND e.legal_entity_id = ANY($${ep.length})`;
    const exc = await ctx.q<{ kind: string; n: number }>(`SELECT e.kind, count(*)::int AS n FROM recon_exceptions e WHERE ${eWhere} AND e.status IN ('open','assigned','investigating') GROUP BY e.kind`, ep);
    const dsByLe = await ctx.q<{ legal_entity_id: string; dataset: string }>("SELECT DISTINCT legal_entity_id, dataset FROM provider_transactions WHERE legal_entity_id = ANY($1) ORDER BY legal_entity_id, dataset", [ctx.legalEntityIds]);
    const cust = customer.filter((l) => l.layer === "customer");
    const sum = (f: (l: DraftLine) => boolean) => dstr(dsum(cust.filter(f).map((l) => l.amount)));
    const present = (l: DraftLine) => ({ ...l, status_label: LINE_STATUS[l.status]?.label ?? l.status, status_tone: LINE_STATUS[l.status]?.tone ?? "neutral" });
    return sendOk(reply, {
      period: { from, to },
      scope: { legal_entity_ids: les, datasets, note: "Đối soát theo ngày giao dịch đã xác nhận, không theo ngày nhận sự kiện. Dữ liệu mô phỏng (DEMO-A, tình huống riêng) không cộng với dữ liệu thật." },
      customer_layer: {
        lines: cust.map(present),
        totals: { source_total: sum((l) => Boolean(l.provider_transaction_id) && l.status !== "candidate"), matched: sum((l) => l.status === "matched"), unmatched: sum((l) => l.status === "unmatched" && Boolean(l.provider_transaction_id)), candidates: cust.filter((l) => l.status === "candidate").length, difference: sum((l) => l.status === "difference") }
      },
      payout_layer: { payouts: payout.payouts },
      gateway_case: payout.payouts.find((p) => p.dataset === "SCENARIO") ?? payout.payouts[0] ?? null,
      batches: await presentReconBatches(ctx, batches, false),
      imports: imports.map((i: any) => ({ ...i, status_label: IMPORT_STATUS[i.status]?.label ?? i.status, status_tone: IMPORT_STATUS[i.status]?.tone ?? "neutral", created_at: iso(i.created_at), committed_at: iso(i.committed_at) })),
      exceptions_open: { total: exc.reduce((a, b) => a + b.n, 0), by_kind: exc.map((e) => ({ kind: e.kind, label: EXC_KIND[e.kind] ?? e.kind, count: e.n })) },
      datasets_by_legal_entity: dsByLe,
      can: { run: ctx.has("reconcile.run"), import: ctx.has("statement.import"), approve: ctx.has("approval.decide") && ctx.has("reconcile.approve"), close: hasAny(ctx, "period.close", "reconcile.approve") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/reconciliation/batches/:id", async (req, reply) => {
    const ctx = req.ctx;
    requireFinanceRead(ctx);
    const { id } = req.params as { id: string };
    const b = await loadReconBatch(ctx, id);
    const [out] = await presentReconBatches(ctx, [b], true);
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), version: b.version }));
  });

  app.post("/api/v1/reconciliation/batches", async (req, reply) =>
    withIdempotency(req, reply, "POST /reconciliation/batches", async () => {
      const ctx = req.ctx;
      ctx.require("reconcile.run");
      const body = z.strictObject({ kind: z.enum(["customer_receipts", "gateway_payout", "bank_statement"]), period_from: zDateStr, period_to: zDateStr, legal_entity_id: z.string().max(64), dataset: zDataset.optional() }).parse(req.body ?? {});
      const le = assertLegalEntity(ctx, body.legal_entity_id);
      if (body.period_from > body.period_to) throw new DomainError("VALIDATION_FAILED", "Từ ngày phải trước đến ngày", { fieldErrors: { period_from: "Sai khoảng ngày" } });
      if (body.period_to > ctx.today()) throw new DomainError("VALIDATION_FAILED", "Không đối soát kỳ tương lai", { fieldErrors: { period_to: "Sau ngày hôm nay" } });
      if (Date.parse(body.period_to) - Date.parse(body.period_from) > 93 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Kỳ đối soát tối đa 93 ngày", { fieldErrors: { period_to: "Kỳ quá dài" } });
      const dataset = body.dataset ?? (ctx.isDemoTenant ? (le === "le_taki" ? "DEMO-A" : "SCENARIO") : "LIVE");
      const id = await ctx.tx((q) => insertBatch(q, ctx, { kind: body.kind, le, dataset, from: body.period_from, to: body.period_to, snapshot: null }));
      const b = await loadReconBatch(ctx, id);
      const [out] = await presentReconBatches(ctx, [b], true);
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { id } });
      ctx.emit({ to: "tenant", type: "exception.updated", data: {} });
      return { status: 201, body: { data: out, meta: ctx.meta({ version: 1 }) } };
    }, { required: true })
  );

  /** Người kiểm tra quyết định dòng ứng viên (gần giống tên/thời điểm): xác nhận khớp hoặc loại. Không tự phân bổ tiền. */
  app.post("/api/v1/reconciliation/batches/:id/lines/:lineId/review", async (req, reply) =>
    withIdempotency(req, reply, "POST /reconciliation/batches/:id/lines/:lineId/review", async () => {
      const ctx = req.ctx;
      ctx.require("reconcile.run");
      const { id, lineId } = req.params as { id: string; lineId: string };
      const body = z.strictObject({ decision: z.enum(["confirm_match", "reject"]), reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const b = await loadReconBatch(ctx, id);
      assertVersion(b.version, body.expected_version, `Phiên ${b.code}`);
      if (!["open", "reopened"].includes(b.status)) throw new DomainError("CONFLICT", "Phiên đang chờ duyệt hoặc đã chốt; không sửa dòng");
      await ctx.tx(async (q) => {
        const l = (await q.query("SELECT * FROM reconciliation_lines WHERE id = $1 AND batch_id = $2", [lineId, b.id])).rows[0];
        if (!l) throw new DomainError("NOT_FOUND");
        if (l.status !== "candidate") throw new DomainError("CONFLICT", "Chỉ quyết định dòng ứng viên");
        const st = body.decision === "confirm_match" ? "approved" : "unmatched";
        await q.query("UPDATE reconciliation_lines SET status = $2, match_rule = $3, note = $4 WHERE id = $1", [l.id, st, body.decision === "confirm_match" ? "manual_review" : l.match_rule, `${l.note ?? ""} · ${body.decision === "confirm_match" ? "Người kiểm tra xác nhận" : "Người kiểm tra loại"}: ${body.reason}`.slice(0, 1000)]);
        const u = await q.query("UPDATE reconciliation_batches SET version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [b.id, body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên đã thay đổi; tải lại", { currentVersion: b.version + 1 });
        await ctx.audit(q, { action: "reconciliation.line_reviewed", object_type: "reconciliation_batch", object_id: b.id, summary: `${body.decision === "confirm_match" ? "Xác nhận khớp" : "Loại"} dòng ứng viên ${l.label} (${b.code})`, reason: body.reason });
      });
      const [out] = await presentReconBatches(ctx, [await loadReconBatch(ctx, b.id)], true);
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { id: b.id } });
      return { status: 200, body: { data: out, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/reconciliation/batches/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /reconciliation/batches/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("reconcile.run");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const b = await loadReconBatch(ctx, id);
      assertVersion(b.version, body.expected_version, `Phiên ${b.code}`);
      assertTransition("reconciliation", b.status, "in_review");
      await ctx.tx(async (q) => {
        const cand = (await q.query("SELECT label FROM reconciliation_lines WHERE batch_id = $1 AND status = 'candidate'", [b.id])).rows;
        if (cand.length) throw new DomainError("GATE_FAILED", "Còn dòng ứng viên cần người kiểm tra quyết định trước khi gửi duyệt", { context: { missing: cand.map((c: any, i: number) => ({ key: `candidate_${i + 1}`, label: c.label })) } });
        const u = await q.query<any>("UPDATE reconciliation_batches SET status = 'in_review', version = version + 1 WHERE id = $1 AND version = $2 RETURNING *", [b.id, body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên đã thay đổi; tải lại", { currentVersion: b.version + 1 });
        const nb = u.rows[0];
        const lines = (await q.query<{ id: string; status: string; amount: string }>("SELECT id, status, amount FROM reconciliation_lines WHERE batch_id = $1", [b.id])).rows;
        await expirePendingFor(q, ctx, "reconciliation", b.id, "Phiên có nội dung mới");
        const ap = await createApprovalRequest(q, ctx, { object_type: "reconciliation", object_id: b.id, object_code: b.code, order_id: null, object_version: nb.version, content_hash: batchHash(nb, lines), title: `Duyệt khớp phiên đối soát ${b.code}`, summary: `${RECON_KIND[b.kind] ?? b.kind} · ${String(b.period_from_s).slice(0, 10)} → ${String(b.period_to_s).slice(0, 10)} · khớp ${money(b.matched_total)} · chênh lệch ${money(b.difference)}${body.note ? ` · ${body.note}` : ""}`, amount: money(b.matched_total), legal_entity_id: b.legal_entity_id, dataset: b.dataset });
        await ctx.audit(q, { action: "reconciliation.submitted", object_type: "reconciliation_batch", object_id: b.id, summary: `Gửi duyệt khớp phiên ${b.code} (${ap.code})` });
      });
      const [out] = await presentReconBatches(ctx, [await loadReconBatch(ctx, b.id)], true);
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { id: b.id } });
      return { status: 200, body: { data: out, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/reconciliation/batches/:id/close", async (req, reply) =>
    withIdempotency(req, reply, "POST /reconciliation/batches/:id/close", async () => {
      const ctx = req.ctx;
      ctx.requireAny("period.close", "reconcile.approve");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const b = await loadReconBatch(ctx, id);
      assertVersion(b.version, body.expected_version, `Phiên ${b.code}`);
      assertTransition("reconciliation", b.status, "closed");
      await ctx.tx(async (q) => {
        const lines = (await q.query<any>("SELECT id, layer, label, amount, status, match_rule, note, provider_transaction_id, receipt_id, payout_id FROM reconciliation_lines WHERE batch_id = $1 ORDER BY layer, id", [b.id])).rows;
        const snapshot = { closed_at: ctx.nowIso(), closed_by: ctx.member.id, period: [String(b.period_from_s).slice(0, 10), String(b.period_to_s).slice(0, 10)], totals: { opening: money(b.opening_total), closing: money(b.closing_total), matched: money(b.matched_total), unmatched: money(b.unmatched_total), fee: money(b.fee_total), difference: money(b.difference) }, content_hash: batchHash(b, lines), lines: lines.map((l) => ({ ...l, amount: money(l.amount) })), note: body.note ?? null };
        const u = await q.query("UPDATE reconciliation_batches SET status = 'closed', closed_at = $3, snapshot = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [b.id, body.expected_version, ctx.nowIso(), JSON.stringify(snapshot)]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên đã thay đổi; tải lại", { currentVersion: b.version + 1 });
        await ctx.audit(q, { action: "reconciliation.closed", object_type: "reconciliation_batch", object_id: b.id, summary: `Chốt kỳ phiên ${b.code}, lưu snapshot ${lines.length} dòng`, after: snapshot.totals });
        await ctx.outbox(q, { aggregate_type: "reconciliation_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "ReconciliationClosed", payload: { batch_id: b.id, code: b.code, ...snapshot.totals } });
      });
      const [out] = await presentReconBatches(ctx, [await loadReconBatch(ctx, b.id)], true);
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { id: b.id } });
      return { status: 200, body: { data: out, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  /**
   * Mở lại: phiên đã duyệt (chưa chốt) → "Đã mở lại" để làm lại và duyệt lại. Phiên đã chốt KHÔNG sửa: tạo phiên điều chỉnh kỳ mới
   * cùng kỳ (tham chiếu phiên gốc, giữ nguyên snapshot), có lý do và audit trên cả hai.
   */
  app.post("/api/v1/reconciliation/batches/:id/reopen", async (req, reply) =>
    withIdempotency(req, reply, "POST /reconciliation/batches/:id/reopen", async () => {
      const ctx = req.ctx;
      ctx.requireAny("period.close", "reconcile.approve");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), reason: zReason }).parse(req.body ?? {});
      const b = await loadReconBatch(ctx, id);
      assertVersion(b.version, body.expected_version, `Phiên ${b.code}`);
      let resultId = b.id;
      if (b.status === "closed") {
        resultId = await ctx.tx(async (q) => {
          const nid = await insertBatch(q, ctx, { kind: b.kind, le: b.legal_entity_id, dataset: b.dataset, from: String(b.period_from_s).slice(0, 10), to: String(b.period_to_s).slice(0, 10), snapshot: { adjusts: { id: b.id, code: b.code }, reason: body.reason, kind: "period_adjustment" } });
          await ctx.audit(q, { action: "reconciliation.period_adjustment", object_type: "reconciliation_batch", object_id: b.id, summary: `Mở điều chỉnh kỳ cho phiên đã chốt ${b.code}: snapshot gốc giữ nguyên`, reason: body.reason });
          return nid;
        });
      } else {
        assertTransition("reconciliation", b.status, "reopened");
        await ctx.tx(async (q) => {
          const u = await q.query("UPDATE reconciliation_batches SET status = 'reopened', approved_by = NULL, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [b.id, body.expected_version]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên đã thay đổi; tải lại", { currentVersion: b.version + 1 });
          await ctx.audit(q, { action: "reconciliation.reopened", object_type: "reconciliation_batch", object_id: b.id, summary: `Mở lại phiên ${b.code} đã duyệt (cần duyệt lại)`, reason: body.reason, before: { status: b.status, approved_by: b.approved_by }, after: { status: "reopened" } });
          await ctx.outbox(q, { aggregate_type: "reconciliation_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "ReconciliationReopened", payload: { batch_id: b.id, code: b.code } });
        });
      }
      const [out] = await presentReconBatches(ctx, [await loadReconBatch(ctx, resultId)], true);
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { id: resultId } });
      return { status: resultId === b.id ? 200 : 201, body: { data: { ...out, adjusts: resultId === b.id ? null : { id: b.id, code: b.code } }, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Nhập sao kê
  app.get("/api/v1/statements", async (req, reply) => {
    const ctx = req.ctx;
    requireFinanceRead(ctx);
    const params: unknown[] = [];
    const rows = await ctx.q(`SELECT b.* FROM import_batches b WHERE ${financeScopeSql(ctx, "b", params)} ORDER BY b.created_at DESC LIMIT 50`, params);
    const accounts = await ctx.q<{ provider: string; merchant_account: string; legal_entity_id: string }>("SELECT provider, merchant_account, legal_entity_id FROM provider_accounts WHERE tenant_id = $1 AND provider = 'bank_demo' AND status = 'active' AND legal_entity_id = ANY($2) ORDER BY legal_entity_id", [ctx.tenant.id, ctx.legalEntityIds]);
    const people = await membersLite(ctx, rows.map((r: any) => r.uploaded_by));
    return sendOk(reply, {
      items: rows.map((b: any) => ({ id: b.id, code: b.code, file_name: b.file_name, legal_entity_id: b.legal_entity_id, merchant_account: b.merchant_account, status: b.status, status_label: IMPORT_STATUS[b.status]?.label ?? b.status, status_tone: IMPORT_STATUS[b.status]?.tone ?? "neutral", counts: { total: b.rows_total, valid: b.rows_valid, duplicate: b.rows_duplicate, error: b.rows_error, collision: b.rows_collision }, dataset: b.dataset, uploaded_by: lite(people, b.uploaded_by), created_at: iso(b.created_at), committed_at: iso(b.committed_at) })),
      accounts,
      columns: ["Ngày", "Số tiền", "Nội dung", "Mã GD"],
      can_import: ctx.has("statement.import")
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/statements/import", async (req, reply) =>
    withIdempotency(req, reply, "POST /statements/import", async () => {
      const ctx = req.ctx;
      ctx.require("statement.import");
      const isText = typeof req.body === "string";
      const meta = isText
        ? z.object({ file_name: z.string().trim().min(1).max(200), legal_entity_id: z.string().max(64).optional(), merchant_account: z.string().max(80).optional(), dataset: zDataset.optional() }).parse(req.query ?? {})
        : z.strictObject({ file_name: z.string().trim().min(1).max(200), legal_entity_id: z.string().max(64).optional(), merchant_account: z.string().max(80).optional(), dataset: zDataset.optional(), csv: z.string().max(5_000_000).optional(), rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(5000).optional() }).parse(req.body ?? {});
      const csv = isText ? (req.body as string) : (meta as { csv?: string }).csv;
      const parsed = parseStatement({ csv: csv ?? null, rows: isText ? null : ((meta as { rows?: Record<string, unknown>[] }).rows ?? null) });
      const le = assertLegalEntity(ctx, meta.legal_entity_id);
      const accounts = await ctx.q<{ merchant_account: string }>("SELECT merchant_account FROM provider_accounts WHERE tenant_id = $1 AND provider = 'bank_demo' AND legal_entity_id = $2 AND status = 'active' ORDER BY merchant_account", [ctx.tenant.id, le]);
      const merchant = meta.merchant_account ?? accounts[0]?.merchant_account;
      if (!merchant || !accounts.some((a) => a.merchant_account === merchant)) throw new DomainError("VALIDATION_FAILED", "Tài khoản ngân hàng không thuộc pháp nhân đã chọn", { fieldErrors: { merchant_account: "Không hợp lệ" } });
      const dataset = meta.dataset ?? (ctx.isDemoTenant ? (le === "le_taki" ? "DEMO-A" : "SCENARIO") : "LIVE");
      const sha = fileHash(csv ?? JSON.stringify(parsed.rows.map((r) => r.raw)));
      const same = await ctx.q<{ code: string }>("SELECT code FROM import_batches WHERE file_sha = $1 AND merchant_account = $2 AND status <> 'rejected' ORDER BY created_at LIMIT 1", [sha, merchant]);
      const id = newId("imp");
      const out = await ctx.tx(async (q) => {
        const code = await freeCode(q, ctx.tenant.id, le, "import", prefixFor(le, "BATCH"), "import_batches");
        const batch: BatchRow = { id, code, legal_entity_id: le, provider: "bank_demo", merchant_account: merchant, file_name: meta.file_name, status: "uploaded", dataset, uploaded_by: ctx.member.id };
        await q.query("INSERT INTO import_batches (id, tenant_id, legal_entity_id, code, provider, merchant_account, file_name, file_sha, status, rows_total, mapping, uploaded_by, created_at, dataset) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'uploaded',$9,$10,$11,$12,$13)", [id, ctx.tenant.id, le, code, batch.provider, merchant, meta.file_name, sha, parsed.rows.length, JSON.stringify(parsed.mapping), ctx.member.id, ctx.nowIso(), dataset]);
        const c = await validateRows(q, ctx, batch, parsed.rows);
        await q.query("UPDATE import_batches SET status = 'validated', rows_valid = $2, rows_duplicate = $3, rows_error = $4, rows_collision = $5 WHERE id = $1", [id, c.valid, c.duplicate, c.error, c.collision]);
        await ctx.audit(q, { action: "statement.uploaded", object_type: "import_batch", object_id: id, summary: `Tải sao kê ${code} (${meta.file_name}): ${parsed.rows.length} dòng · hợp lệ ${c.valid} · trùng ${c.duplicate} · va chạm ${c.collision} · lỗi ${c.error}${same[0] ? ` · tệp giống ${same[0].code}` : ""}` });
        return { code, ...c };
      });
      const b = await loadBatch(ctx, id);
      const data = await presentBatch(ctx, b);
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { import_id: id } });
      if (out.exceptions.length) ctx.emit({ to: "tenant", type: "exception.updated", data: {} });
      return { status: 201, body: { data: { ...data, warnings: same[0] ? [`Tệp có cùng nội dung với ${same[0].code}: các dòng đã có sẽ không được cộng lại`] : [] }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.get("/api/v1/statements/:id", async (req, reply) => {
    const ctx = req.ctx;
    requireFinanceRead(ctx);
    const { id } = req.params as { id: string };
    const b = await loadBatch(ctx, id);
    return sendOk(reply, await presentBatch(ctx, b), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/statements/:id/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /statements/:id/commit", async () => {
      const ctx = req.ctx;
      ctx.require("statement.import");
      const { id } = req.params as { id: string };
      z.strictObject({ note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const b = await loadBatch(ctx, id);
      if (b.status === "committed") throw new DomainError("CONFLICT", `Lô ${b.code} đã ghi; không ghi lại lần hai`);
      if (b.status !== "validated") throw new DomainError("GATE_FAILED", "Lô chưa qua bước kiểm tra định dạng và ánh xạ", { context: { missing: [{ key: "validated", label: "Kiểm tra định dạng, ánh xạ, preview lỗi" }] } });
      const result = await ctx.tx(async (q) => {
        const lock = await q.query("UPDATE import_batches SET status = 'committed', committed_by = $2, committed_at = $3 WHERE id = $1 AND status = 'validated' RETURNING id", [b.id, ctx.member.id, ctx.nowIso()]);
        if (!lock.rows.length) throw new DomainError("CONFLICT", "Lô đang được ghi hoặc đã ghi");
        const refs = await controlledReferences(q, b.legal_entity_id);
        const rows = (await q.query<any>("SELECT id, line_no, txn_date::text AS txn_date, amount, description, external_id, fingerprint, status, provider_transaction_id FROM import_rows WHERE batch_id = $1 ORDER BY line_no FOR UPDATE", [b.id])).rows;
        const created: string[] = [];
        const linked: string[] = [];
        let skipped = 0;
        for (const r of rows) {
          const row = { id: r.id, line_no: r.line_no, txn_date: String(r.txn_date).slice(0, 10), amount: money(r.amount)!, description: r.description, external_id: r.external_id, fingerprint: r.fingerprint };
          if (r.status === "valid") {
            const res = await ingestRow(q, ctx, b, row, refs, null);
            await q.query("UPDATE import_rows SET status = 'committed', provider_transaction_id = $2 WHERE id = $1", [r.id, res.provider_transaction_id]);
            if (res.receipt_created) created.push(res.receipt_code!);
            else linked.push(`${b.code}#${r.line_no}`);
          } else if (r.status === "duplicate" && r.provider_transaction_id && r.external_id) {
            // Cùng giao dịch đã có (webhook/tệp khác): chỉ thêm bằng chứng sao kê, không tạo khoản thu thứ hai (AC20)
            const res = await ingestRow(q, ctx, b, row, refs, "Cùng giao dịch đã ghi: liên kết bằng chứng, không tạo khoản thu thứ hai");
            if (res.evidence_created) linked.push(`${b.code}#${r.line_no}`);
          } else skipped++;
        }
        await ctx.audit(q, { action: "statement.committed", object_type: "import_batch", object_id: b.id, summary: `Ghi lô sao kê ${b.code}: tạo ${created.length} khoản thu (${created.join(", ") || "không"}), liên kết ${linked.length} bằng chứng, bỏ qua ${skipped} dòng (lỗi/va chạm/trùng trong tệp)` });
        await ctx.outbox(q, { aggregate_type: "import_batch", aggregate_id: b.id, aggregate_version: 1, type: "StatementImported", payload: { import_batch_id: b.id, code: b.code, receipts_created: created.length, evidence_linked: linked.length } });
        return { created, linked, skipped };
      });
      const data = await presentBatch(ctx, await loadBatch(ctx, b.id));
      ctx.emit({ to: "tenant", type: "reconciliation.updated", data: { import_id: b.id } });
      ctx.emit({ to: "tenant", type: "receipt.updated", data: {} });
      ctx.emit({ to: "tenant", type: "exception.updated", data: {} });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      return { status: 200, body: { data: { ...data, result: { receipts_created: result.created, evidence_linked: result.linked, skipped: result.skipped } }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- M22 ngoại lệ
  app.get("/api/v1/reconciliation/exceptions", async (req, reply) => {
    const ctx = req.ctx;
    if (!hasAny(ctx, "exception.manage", "reconcile.run")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem ngoại lệ đối soát");
    const qy = z.object({ status: z.string().max(40).optional(), owner: z.string().max(80).optional(), kind: z.string().max(40).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), dataset: z.string().max(20).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = financeScopeSql(ctx, "e", params);
    if (qy.status === "open" || !qy.status) where += " AND e.status IN ('open','assigned','investigating')";
    else if (qy.status !== "all") {
      params.push(qy.status);
      where += ` AND e.status = $${params.length}`;
    }
    if (qy.owner === "none") where += " AND e.owner_member_id IS NULL";
    else if (qy.owner === "me") {
      params.push(ctx.member.id);
      where += ` AND e.owner_member_id = $${params.length}`;
    } else if (qy.owner && qy.owner !== "all") {
      params.push(qy.owner);
      where += ` AND e.owner_member_id = $${params.length}`;
    }
    if (qy.kind) {
      params.push(qy.kind);
      where += ` AND e.kind = $${params.length}`;
    }
    if (qy.dataset && qy.dataset !== "all") {
      params.push(qy.dataset);
      where += ` AND e.dataset = $${params.length}`;
    }
    if (qy.month) {
      params.push(qy.month);
      where += ` AND to_char(e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $${params.length}`;
    }
    const rows = await ctx.q(`${EXC_SELECT} WHERE ${where} ORDER BY (e.status IN ('open','assigned','investigating')) DESC, e.due_at NULLS LAST, e.created_at`, params);
    const items = await presentExceptions(ctx, rows);
    const owners = await ctx.q<{ id: string; display_name: string }>("SELECT DISTINCT m.id, m.display_name FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.status = 'active' AND ms.roles && ARRAY['finance','finance_lead','accountant']::text[] AND (m.legal_entity_ids IS NULL OR m.legal_entity_ids && $1::text[]) ORDER BY m.display_name", [ctx.legalEntityIds]);
    return sendOk(reply, {
      items,
      summary: { total: items.length, overdue: items.filter((i) => i.overdue).length, unassigned: items.filter((i) => !i.owner && ["open", "assigned", "investigating"].includes(i.status)).length, amount_known: dstr(dsum(items.filter((i) => i.amount).map((i) => i.amount!))), amount_unknown_count: items.filter((i) => !i.amount).length },
      owners,
      kinds: Object.entries(EXC_KIND).map(([key, label]) => ({ key, label })),
      statuses: Object.entries(EXC_STATUS).map(([key, v]) => ({ key, ...v })),
      rules: ["Không gán bằng tên gần giống: phân bổ chỉ qua màn phân bổ có khoá số dư.", "Trạng thái kết quả \"Chưa xác định\" giữ tới khi có bằng chứng; mỗi ngoại lệ có người phụ trách và hạn tra soát."]
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.get("/api/v1/reconciliation/exceptions/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    return sendOk(reply, await excResponse(ctx, id), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/exceptions/:id/assign", async (req, reply) =>
    withIdempotency(req, reply, "POST /exceptions/:id/assign", async () => {
      const ctx = req.ctx;
      ctx.require("exception.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ owner_member_id: z.string().max(80), due_at: z.string().datetime({ offset: true }), expected_version: z.number().int().min(1), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const e = await loadException(ctx, id);
      assertVersion(e.version, body.expected_version, `Ngoại lệ ${e.code}`);
      if (!["open", "assigned", "investigating"].includes(e.status)) throw new DomainError("CONFLICT", "Ngoại lệ đã đóng");
      if (Date.parse(body.due_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn tra soát phải sau thời điểm hiện tại", { fieldErrors: { due_at: "Hạn đã qua" } });
      const owner = (await ctx.q<{ id: string; display_name: string; legal_entity_ids: string[] | null; roles: string[] }>("SELECT m.id, m.display_name, m.legal_entity_ids, ms.roles FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.id = $1 AND m.status = 'active'", [body.owner_member_id]))[0];
      if (!owner || !owner.roles.some((r) => ["finance", "finance_lead", "accountant"].includes(r)) || (owner.legal_entity_ids && !owner.legal_entity_ids.includes(e.legal_entity_id))) throw new DomainError("VALIDATION_FAILED", "Người phụ trách phải là tài chính/kế toán có phạm vi pháp nhân của ngoại lệ", { fieldErrors: { owner_member_id: "Không hợp lệ" } });
      const next = "assigned";
      if (e.status !== "assigned") assertTransition("exception", e.status, next);
      await ctx.tx(async (q) => {
        const comments = [...(e.comments ?? []), { by: ctx.member.id, at: ctx.nowIso(), text: `Phân công cho ${owner.display_name}, hạn tra soát ${new Date(body.due_at).toISOString()}${body.note ? `: ${body.note}` : ""}`, system: true }];
        const u = await q.query("UPDATE recon_exceptions SET status = $3, owner_member_id = $4, owner_label = $5, due_at = $6, comments = $7, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [e.id, body.expected_version, next, owner.id, owner.display_name, body.due_at, JSON.stringify(comments)]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Ngoại lệ đã thay đổi; tải lại", { currentVersion: e.version + 1 });
        await ctx.audit(q, { action: "exception.assigned", object_type: "recon_exception", object_id: e.id, summary: `Phân công ${e.code} cho ${owner.display_name}, hạn ${body.due_at}`, before: { owner: e.owner_member_id, due_at: iso(e.due_at) }, after: { owner: owner.id, due_at: body.due_at } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner.id], category: "money", kind: "exception.assigned", title: `${e.code}: bạn được phân công xử lý ngoại lệ đối soát`, link: "/reconciliation/exceptions", object_type: "recon_exception", object_id: e.id, actor_member_id: ctx.member.id, at: ctx.nowIso(), dedupe_key: `exception.assigned:${e.id}:${e.version + 1}` });
      });
      ctx.emit({ to: "tenant", type: "exception.updated", data: { id: e.id } });
      return { status: 200, body: { data: await excResponse(ctx, e.id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/exceptions/:id/comment", async (req, reply) =>
    withIdempotency(req, reply, "POST /exceptions/:id/comment", async () => {
      const ctx = req.ctx;
      ctx.require("exception.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ text: z.string().trim().min(2).max(2000), start_investigation: z.boolean().optional(), expected_version: z.number().int().min(1).optional() }).parse(req.body ?? {});
      const e = await loadException(ctx, id);
      if (body.expected_version !== undefined) assertVersion(e.version, body.expected_version, `Ngoại lệ ${e.code}`);
      if (!["open", "assigned", "investigating"].includes(e.status)) throw new DomainError("CONFLICT", "Ngoại lệ đã đóng; không thêm trao đổi");
      const next = body.start_investigation && e.status === "assigned" ? "investigating" : e.status;
      if (next !== e.status) assertTransition("exception", e.status, next);
      const flags = detectPromptInjection(body.text);
      await ctx.tx(async (q) => {
        const comments = [...(e.comments ?? []), { by: ctx.member.id, at: ctx.nowIso(), text: body.text, ...(flags.length ? { flags: ["Có chỉ dẫn lạ: hiển thị văn bản thuần"] } : {}) }];
        const u = await q.query("UPDATE recon_exceptions SET comments = $3, status = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [e.id, e.version, JSON.stringify(comments), next]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Ngoại lệ đã thay đổi; tải lại", { currentVersion: e.version + 1 });
        await ctx.audit(q, { action: "exception.commented", object_type: "recon_exception", object_id: e.id, summary: `Trao đổi trên ${e.code}${next !== e.status ? " · bắt đầu tra soát" : ""}` });
      });
      ctx.emit({ to: "tenant", type: "exception.updated", data: { id: e.id } });
      return { status: 200, body: { data: await excResponse(ctx, e.id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/exceptions/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /exceptions/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("exception.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ resolution: z.string().trim().min(5, "Ghi kết quả xử lý tối thiểu 5 ký tự").max(2000), evidence_ref: z.string().trim().min(3, "Cần tham chiếu bằng chứng").max(200), expected_version: z.number().int().min(1), import_action: z.enum(["commit_as_new", "mark_duplicate"]).optional() }).parse(req.body ?? {});
      const e = await loadException(ctx, id);
      assertVersion(e.version, body.expected_version, `Ngoại lệ ${e.code}`);
      assertTransition("exception", e.status, "resolved");
      if (body.import_action && !(e.kind === "duplicate_suspect" && e.import_row_id)) throw new DomainError("VALIDATION_FAILED", "Lựa chọn dòng sao kê chỉ áp cho ngoại lệ trùng nghi vấn từ sao kê", { fieldErrors: { import_action: "Không áp dụng" } });
      if (e.kind === "duplicate_suspect" && e.import_row_id && e.row_status === "collision" && !body.import_action) throw new DomainError("VALIDATION_FAILED", "Chọn kết luận cho dòng va chạm: ghi là giao dịch mới hay đánh dấu trùng", { fieldErrors: { import_action: "Bắt buộc" } });
      const batch = e.import_row_id ? (await ctx.q<BatchRow & Record<string, any>>("SELECT b.* FROM import_batches b JOIN import_rows r ON r.batch_id = b.id WHERE r.id = $1", [e.import_row_id]))[0] : null;
      const created = await ctx.tx(async (q) => {
        let receiptCode: string | null = null;
        if (body.import_action && batch) {
          const r = (await q.query<any>("SELECT id, line_no, txn_date::text AS txn_date, amount, description, external_id, fingerprint, status FROM import_rows WHERE id = $1 FOR UPDATE", [e.import_row_id])).rows[0];
          if (!r || r.status !== "collision") throw new DomainError("CONFLICT", "Dòng sao kê đã được xử lý");
          if (body.import_action === "commit_as_new") {
            if (batch.status !== "committed") throw new DomainError("GATE_FAILED", "Ghi lô sao kê trước, sau đó mới kết luận dòng va chạm", { context: { missing: [{ key: "batch_committed", label: `Ghi lô ${batch.code}` }] } });
            const refs = await controlledReferences(q, batch.legal_entity_id);
            const res = await ingestRow(q, ctx, batch, { id: r.id, line_no: r.line_no, txn_date: String(r.txn_date).slice(0, 10), amount: money(r.amount)!, description: r.description, external_id: r.external_id, fingerprint: r.fingerprint }, refs, `Người kiểm tra xác nhận là giao dịch riêng (${e.code})`);
            await q.query("UPDATE import_rows SET status = 'committed', provider_transaction_id = $2, error = $3 WHERE id = $1", [r.id, res.provider_transaction_id, `Đã kiểm tra: giao dịch riêng (${e.code})`]);
            receiptCode = res.receipt_code;
          } else {
            await q.query("UPDATE import_rows SET status = 'duplicate', error = $2 WHERE id = $1", [r.id, `Đã kiểm tra: trùng, không ghi (${e.code})`]);
          }
          await q.query("UPDATE import_batches SET rows_collision = (SELECT count(*) FROM import_rows WHERE batch_id = $1 AND status = 'collision'), rows_duplicate = (SELECT count(*) FROM import_rows WHERE batch_id = $1 AND status = 'duplicate'), rows_valid = (SELECT count(*) FROM import_rows WHERE batch_id = $1 AND status IN ('valid','committed')) WHERE id = $1", [batch.id]);
        }
        const comments = [...(e.comments ?? []), { by: ctx.member.id, at: ctx.nowIso(), text: `Kết quả: ${body.resolution} (bằng chứng ${body.evidence_ref})`, system: true }];
        const evidence = [...(e.evidence ?? []), { label: "Bằng chứng xử lý", ref: body.evidence_ref }];
        const u = await q.query("UPDATE recon_exceptions SET status = 'resolved', resolution = $3, resolved_at = $4, resolved_by = $5, evidence = $6, comments = $7, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [e.id, body.expected_version, body.resolution, ctx.nowIso(), ctx.member.id, JSON.stringify(evidence), JSON.stringify(comments)]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Ngoại lệ đã thay đổi; tải lại", { currentVersion: e.version + 1 });
        await ctx.audit(q, { action: "exception.resolved", object_type: "recon_exception", object_id: e.id, summary: `Xử lý ${e.code}: ${body.resolution}${body.import_action ? ` · dòng sao kê: ${body.import_action === "commit_as_new" ? `ghi giao dịch riêng ${receiptCode ?? ""}` : "đánh dấu trùng"}` : ""}`, reason: body.evidence_ref, after: { status: "resolved" } });
        return receiptCode;
      });
      ctx.emit({ to: "tenant", type: "exception.updated", data: { id: e.id } });
      if (created) ctx.emit({ to: "tenant", type: "receipt.updated", data: {} });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      return { status: 200, body: { data: { ...(await excResponse(ctx, e.id)), receipt_created: created }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/exceptions/:id/dismiss", async (req, reply) =>
    withIdempotency(req, reply, "POST /exceptions/:id/dismiss", async () => {
      const ctx = req.ctx;
      ctx.require("exception.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const e = await loadException(ctx, id);
      assertVersion(e.version, body.expected_version, `Ngoại lệ ${e.code}`);
      assertTransition("exception", e.status, "dismissed");
      if (e.kind === "unknown_customer" && e.receipt_id) {
        const bal = await ctx.tx((q) => loadReceiptBalances(q, [e.receipt_id]));
        const b = bal.get(e.receipt_id);
        if (b && D(b.unallocated).gt(0)) throw new DomainError("GATE_FAILED", "Khoản thu vẫn còn tiền chưa phân bổ: không bỏ qua, cần phân bổ hoặc lập hoàn", { context: { missing: [{ key: "unallocated", label: `Còn ${b.unallocated} chưa phân bổ` }] } });
      }
      await ctx.tx(async (q) => {
        const comments = [...(e.comments ?? []), { by: ctx.member.id, at: ctx.nowIso(), text: `Bỏ qua: ${body.reason}`, system: true }];
        const u = await q.query("UPDATE recon_exceptions SET status = 'dismissed', resolution = $3, resolved_at = $4, resolved_by = $5, comments = $6, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [e.id, body.expected_version, `Bỏ qua: ${body.reason}`, ctx.nowIso(), ctx.member.id, JSON.stringify(comments)]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Ngoại lệ đã thay đổi; tải lại", { currentVersion: e.version + 1 });
        await ctx.audit(q, { action: "exception.dismissed", object_type: "recon_exception", object_id: e.id, summary: `Bỏ qua ${e.code}`, reason: body.reason });
      });
      ctx.emit({ to: "tenant", type: "exception.updated", data: { id: e.id } });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      return { status: 200, body: { data: await excResponse(ctx, e.id), meta: ctx.meta() } };
    }, { required: true })
  );
}

