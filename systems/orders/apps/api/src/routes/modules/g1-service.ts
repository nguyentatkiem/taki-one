/**
 * G1 Đơn hàng: lớp nghiệp vụ dùng chung cho route (g1.ts) và handler phê duyệt (order_confirm, order_adjustment).
 * - Snapshot đơn chuẩn hoá (số tiền là chuỗi decimal đã bỏ số 0 thừa) → hash nội dung gắn với phê duyệt và bản xác nhận.
 * - Kiểm tra điều kiện xác nhận: báo giá còn hiệu lực đúng phiên bản, thuế đủ, tổng dòng khớp tổng đơn, người mua đủ.
 * - Kế hoạch điều chỉnh: nghĩa vụ trước/sau, không giảm dưới số đã thu ròng, lịch thu mới (đề xuất hoặc rebalance từ đợt cuối).
 * Mọi hàm nhận `q` (Queryable) nên gọi được trong transaction; caller lọc quyền bản ghi trước (lib/access.ts).
 */
import type { Queryable } from "@taki/db";
import { DomainError, type ErrorCode } from "@taki/contracts";
import { D, applyWaterfall, calculateOrder, dstr, localParts, newId, rebalanceSchedule, totalsReconcile, validateSchedule, type LineInput, type OrderTotals, type TaxState } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { dateStr, iso, money } from "../../http";
import { loadOrderMoney, refreshObligation } from "../../lib/ledger";
import type { Gate, OrderAxes } from "../../lib/axes";
import { registerApprovalHandler, type ApprovalRow, type DecisionInfo, type ObjectSnapshot } from "../../lib/approvals";
import { notify } from "../../lib/notify";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface OrderRow {
  id: string;
  tenant_id: string;
  legal_entity_id: string;
  code: string;
  customer_id: string;
  buyer_snapshot: Record<string, any>;
  payer_snapshot: Record<string, any> | null;
  source_system: string;
  source_key: string;
  partner_ref?: string | null;
  opportunity_ref: string | null;
  quote_ref: string | null;
  quote_version: number | null;
  quote_hash: string | null;
  currency: string;
  channel: string;
  owner_member_id: string | null;
  team_id: string | null;
  status: string;
  version: number;
  contract_required: boolean;
  fulfillment_gate: Record<string, any>;
  subtotal: string | null;
  discount_total: string;
  order_discount: string;
  tax_total: string | null;
  fees_total: string;
  total: string | null;
  tax_complete: boolean;
  original_total: string | null;
  current_obligation: string | null;
  confirmed_at: unknown;
  confirmed_by: string | null;
  confirmed_version: number | null;
  confirmed_hash: string | null;
  cancelled_at: unknown;
  cancel_reason: string | null;
  notes: string | null;
  dataset: string;
  is_demo: boolean;
  created_by: string | null;
  created_at: unknown;
  updated_at: unknown;
}

export interface LineRow {
  id: string;
  seq: number;
  product_id: string | null;
  product_version: number | null;
  sku: string;
  name: string;
  description: string | null;
  quantity: string;
  unit: string;
  unit_price: string;
  line_discount: string;
  order_discount_share: string;
  net: string;
  tax_state: TaxState;
  tax_rate: string | null;
  tax_amount: string | null;
  total: string | null;
  entitlement: Record<string, unknown>;
}

/** Bọc ctx.q thành Queryable để gọi các hàm đọc nhận `q` NGOÀI transaction. */
export function qOf(ctx: Ctx): Queryable {
  return { query: async (sql, params) => ({ rows: (await ctx.q(sql, params)) as any[] }) };
}

export const ADJ_KIND_LABEL: Record<string, string> = { decrease: "Giảm phạm vi", increase: "Tăng phạm vi", cancel_partial: "Huỷ một phần", cancel_remaining: "Huỷ phần còn lại" };
export const ADJ_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_approval: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt, đã áp dụng", tone: "success" },
  rejected: { label: "Bị từ chối", tone: "danger" },
  withdrawn: { label: "Đã rút", tone: "neutral" }
};

export function dmy(d: string | null | undefined): string {
  if (!d) return "chưa có";
  const s = String(d).slice(0, 10);
  return s.split("-").reverse().join("/");
}

/** "120000000" → "120.000.000 đ" (xử lý chuỗi, không qua số thực). */
export function vnd(v: string | null | undefined): string {
  if (v === null || v === undefined) return "chưa xác định";
  const s = String(v);
  const neg = s.startsWith("-");
  const [i, f] = s.replace(/^[-+]/, "").split(".");
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "−" : ""}${g}${f && /[1-9]/.test(f) ? `,${f.replace(/0+$/, "")}` : ""} đ`;
}

// ---------------------------------------------------------------- Đọc đơn, dòng, snapshot

export async function loadOrderRow(q: Queryable, id: string, lock = false): Promise<OrderRow> {
  const r = (await q.query<OrderRow>(`SELECT * FROM orders WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id])).rows[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return normalizeOrder(r);
}

export function normalizeOrder(r: OrderRow): OrderRow {
  return {
    ...r,
    version: Number(r.version),
    subtotal: money(r.subtotal),
    discount_total: money(r.discount_total) ?? "0",
    order_discount: money(r.order_discount) ?? "0",
    tax_total: money(r.tax_total),
    fees_total: money(r.fees_total) ?? "0",
    total: money(r.total),
    original_total: money(r.original_total),
    current_obligation: money(r.current_obligation),
    confirmed_version: r.confirmed_version === null ? null : Number(r.confirmed_version)
  };
}

export async function loadLines(q: Queryable, orderId: string): Promise<LineRow[]> {
  const rows = (await q.query<LineRow>("SELECT id, seq, product_id, product_version, sku, name, description, quantity, unit, unit_price, line_discount, order_discount_share, net, tax_state, tax_rate, tax_amount, total, entitlement FROM order_lines WHERE order_id = $1 ORDER BY seq", [orderId])).rows;
  return rows.map(normalizeLine);
}

export function normalizeLine(l: LineRow): LineRow {
  return {
    ...l,
    seq: Number(l.seq),
    quantity: money(l.quantity)!,
    unit_price: money(l.unit_price)!,
    line_discount: money(l.line_discount) ?? "0",
    order_discount_share: money(l.order_discount_share) ?? "0",
    net: money(l.net)!,
    tax_rate: money(l.tax_rate),
    tax_amount: money(l.tax_amount),
    total: money(l.total),
    entitlement: (l.entitlement ?? {}) as Record<string, unknown>
  };
}

/** Phần nội dung của dòng đưa vào snapshot/hash (không gồm id nội bộ). */
export function lineContent(l: LineRow) {
  return { seq: l.seq, product_id: l.product_id, product_version: l.product_version, sku: l.sku, name: l.name, description: l.description ?? null, quantity: l.quantity, unit: l.unit, unit_price: l.unit_price, line_discount: l.line_discount, order_discount_share: l.order_discount_share, net: l.net, tax_state: l.tax_state, tax_rate: l.tax_rate, tax_amount: l.tax_amount, total: l.total, entitlement: l.entitlement };
}

/** Snapshot nội dung đơn (bất biến sau xác nhận). Không gồm trạng thái/phiên bản để hash ổn định giữa gửi duyệt và xác nhận. */
export function orderSnapshot(o: OrderRow, lines: LineRow[]) {
  return {
    code: o.code,
    legal_entity_id: o.legal_entity_id,
    customer_id: o.customer_id,
    currency: o.currency,
    buyer: o.buyer_snapshot,
    payer: o.payer_snapshot ?? null,
    lines: lines.map(lineContent),
    order_discount: o.order_discount,
    totals: { subtotal: o.subtotal, discount_total: o.discount_total, tax_total: o.tax_total, fees_total: o.fees_total, total: o.total },
    source_key: o.source_key,
    quote_ref: o.quote_ref,
    quote_version: o.quote_version,
    quote_hash: o.quote_hash
  };
}

export function lineInputs(lines: Pick<LineRow, "seq" | "quantity" | "unit_price" | "line_discount" | "tax_state" | "tax_rate">[]): LineInput[] {
  return lines.map((l) => ({ key: String(l.seq), quantity: l.quantity, unit_price: l.unit_price, line_discount: l.line_discount ?? "0", tax_state: l.tax_state, tax_rate: l.tax_rate }));
}

export function recalc(currency: string, lines: LineRow[], orderDiscount: string): OrderTotals {
  return calculateOrder({ currency, lines: lineInputs(lines), order_discount: orderDiscount });
}

/** Gán kết quả tính lại vào dòng (phần giảm toàn đơn, sau giảm, thuế, tổng). */
export function applyTotals(lines: LineRow[], t: OrderTotals): LineRow[] {
  return lines.map((l, i) => ({ ...l, order_discount_share: t.lines[i].order_discount_share, net: t.lines[i].net, tax_rate: t.lines[i].tax_rate ?? (l.tax_state === "configured" ? l.tax_rate : null), tax_amount: t.lines[i].tax_amount, total: t.lines[i].total }));
}

// ---------------------------------------------------------------- Báo giá nguồn và điều kiện xác nhận

export interface OppRow {
  id: string;
  source_system: string;
  opportunity_id: string;
  customer_id: string;
  owner_member_id: string | null;
  title: string;
  stage: string;
  won_at: unknown;
  won_occurrence_id: string | null;
  legal_entity_id: string;
  quote_code: string;
  quote_version: number;
  quote_status: string;
  quote_valid_until: unknown;
  quote_snapshot: { currency: string; legal_entity_id: string; order_discount: string; valid_until: string; lines: any[] };
  quote_hash: string;
  crm_version: number;
  received_at: unknown;
}

export interface QuoteProblem {
  message: string;
  context: Record<string, unknown>;
}

/**
 * Báo giá có dùng được để tạo/xác nhận đơn không (AC02). Chặn khi chưa chấp nhận, đang chờ duyệt, hết hạn (so với ngày kinh doanh),
 * hoặc phiên bản khác bản đã chấp nhận. Thông điệp nêu bản hợp lệ cần cung cấp.
 */
export function quoteProblem(opp: OppRow, requestedVersion: number | null, today: string): QuoteProblem | null {
  const until = dateStr(opp.quote_valid_until);
  const label = `${opp.quote_code} v${opp.quote_version}`;
  const base = { opportunity: opp.opportunity_id, quote_code: opp.quote_code, quote_version: Number(opp.quote_version), quote_status: opp.quote_status, valid_until: until, today };
  const expired = opp.quote_status === "expired" || (until !== null && until < today);
  const acceptedOk = opp.quote_status === "accepted" && !expired;
  const required = { quote_code: opp.quote_code, accepted_quote_version: acceptedOk ? Number(opp.quote_version) : null, must_be: "Báo giá đã được khách chấp nhận và còn hiệu lực tại ngày xác nhận" };
  if (opp.stage !== "won") return { message: `Cơ hội ${opp.opportunity_id} chưa ở trạng thái thắng; chưa tạo đơn từ báo giá ${label}.`, context: { ...base, required } };
  if (opp.quote_status === "pending_approval") return { message: `Báo giá ${label} đang chờ duyệt nội bộ, chưa phải bản khách chấp nhận. Cần cung cấp báo giá ${opp.quote_code} đã được khách chấp nhận và còn hiệu lực.`, context: { ...base, reason: "quote_pending_approval", required } };
  if (opp.quote_status === "draft" || opp.quote_status === "rejected") return { message: `Báo giá ${label} ở trạng thái ${opp.quote_status === "draft" ? "nháp" : "bị từ chối"}. Cần báo giá đã được khách chấp nhận.`, context: { ...base, reason: `quote_${opp.quote_status}`, required } };
  if (expired) return { message: `Báo giá ${label} đã hết hạn ngày ${dmy(until)} (ngày kinh doanh ${dmy(today)}). Cần CRM cấp lại báo giá được khách chấp nhận còn hiệu lực.`, context: { ...base, reason: "quote_expired", required } };
  if (requestedVersion !== null && Number(requestedVersion) !== Number(opp.quote_version)) return { message: `Bản báo giá được khách chấp nhận là ${label}; yêu cầu gửi v${requestedVersion}. Cung cấp đúng accepted_quote_version = ${opp.quote_version}.`, context: { ...base, reason: "quote_version_mismatch", requested_version: requestedVersion, required } };
  return null;
}

export function occurrenceOf(sourceKey: string): string | null {
  const p = sourceKey.split(":");
  return p.length >= 4 ? p[p.length - 1] : null;
}

export async function sourceOpportunity(q: Queryable, o: Pick<OrderRow, "source_system" | "opportunity_ref" | "source_key">): Promise<OppRow | null> {
  if (o.source_system !== "crm" || !o.opportunity_ref) return null;
  const occ = occurrenceOf(o.source_key);
  return (await q.query<OppRow>("SELECT * FROM crm_opportunities WHERE source_system = 'crm' AND opportunity_id = $1 AND won_occurrence_id IS NOT DISTINCT FROM $2 ORDER BY received_at DESC LIMIT 1", [o.opportunity_ref, occ])).rows[0] ?? null;
}

export interface ReadinessIssue {
  code: ErrorCode;
  key: string;
  label: string;
  detail: string;
}

export interface Readiness {
  ok: boolean;
  issues: ReadinessIssue[];
  totals: OrderTotals;
  quote: { code: string | null; version: number | null; status: string | null; valid_until: string | null; ok: boolean; message: string | null } | null;
}

/** Điều kiện xác nhận đơn (đặc tả mục 4, 19): báo giá hợp lệ, thuế đủ, tổng khớp, người mua đủ. */
export async function checkReadiness(q: Queryable, o: OrderRow, lines: LineRow[], today: string): Promise<Readiness> {
  const issues: ReadinessIssue[] = [];
  let quote: Readiness["quote"] = null;
  if (o.source_system === "crm") {
    const opp = await sourceOpportunity(q, o);
    if (!opp) {
      issues.push({ code: "QUOTE_NOT_ACCEPTED", key: "quote", label: "Báo giá nguồn", detail: `Không còn truy được báo giá ${o.quote_ref ?? ""} v${o.quote_version ?? "?"} ở CRM` });
    } else {
      const p = quoteProblem(opp, o.quote_version, today);
      const hashChanged = !p && o.quote_hash && opp.quote_hash !== o.quote_hash;
      quote = { code: opp.quote_code, version: Number(opp.quote_version), status: opp.quote_status, valid_until: dateStr(opp.quote_valid_until), ok: !p && !hashChanged, message: p?.message ?? (hashChanged ? "Nội dung báo giá ở CRM đã đổi so với bản dùng tạo đơn" : null) };
      if (p) issues.push({ code: "QUOTE_NOT_ACCEPTED", key: "quote", label: "Báo giá nguồn", detail: p.message });
      else if (hashChanged) issues.push({ code: "QUOTE_NOT_ACCEPTED", key: "quote", label: "Báo giá nguồn", detail: `Nội dung báo giá ${opp.quote_code} v${opp.quote_version} ở CRM đã đổi (hash khác bản tạo đơn); tạo lại đơn từ bản chấp nhận mới` });
    }
  }
  if (!lines.length) issues.push({ code: "VALIDATION_FAILED", key: "lines", label: "Dòng hàng", detail: "Đơn chưa có dòng hàng" });
  const t = recalc(o.currency, lines, o.order_discount);
  for (const b of t.blockers) {
    const line = lines.find((l) => String(l.seq) === b.line_key);
    if (b.code === "TAX_NOT_CONFIGURED") issues.push({ code: "TAX_NOT_CONFIGURED", key: `tax:${b.line_key}`, label: `Thuế dòng ${line?.sku ?? b.line_key}`, detail: "Thuế chưa được kế toán xác định (không mặc định 0%)" });
    else issues.push({ code: "VALIDATION_FAILED", key: `line:${b.line_key ?? "order"}`, label: line ? `Dòng ${line.sku}` : "Giảm toàn đơn", detail: b.message });
  }
  if (t.total !== null) {
    const stored = o.total;
    const lineMismatch = lines.some((l, i) => {
      const calc = t.lines[i]?.total ?? null;
      return l.total === null || calc === null ? l.total !== calc : !D(l.total).eq(D(calc));
    });
    if (!totalsReconcile(t) || stored === null || !D(stored).eq(D(t.total)) || lineMismatch) {
      issues.push({ code: "VALIDATION_FAILED", key: "totals", label: "Tổng đơn", detail: `Tổng dòng ${vnd(t.total)} không khớp tổng đơn đã lưu ${vnd(stored)}; lưu lại dòng hàng để tính lại` });
    }
  }
  const b = o.buyer_snapshot ?? {};
  if (!b.legal_name) issues.push({ code: "GATE_FAILED", key: "buyer.legal_name", label: "Tên pháp lý người mua", detail: "Thiếu tên pháp lý người mua" });
  if (!(b.contract_email || b.invoice_email)) issues.push({ code: "GATE_FAILED", key: "buyer.email", label: "Email nhận hợp đồng/hoá đơn", detail: "Thiếu email nhận hợp đồng hoặc hoá đơn" });
  return { ok: issues.length === 0, issues, totals: t, quote };
}

const ISSUE_ORDER: ErrorCode[] = ["QUOTE_NOT_ACCEPTED", "TAX_NOT_CONFIGURED", "VALIDATION_FAILED", "GATE_FAILED"];

export function assertReady(r: Readiness, action: string): void {
  if (r.ok) return;
  for (const code of ISSUE_ORDER) {
    const hits = r.issues.filter((i) => i.code === code);
    if (!hits.length) continue;
    const head = code === "TAX_NOT_CONFIGURED" ? `Chưa ${action}: thuế chưa được kế toán xác định (${hits.map((h) => h.label.replace(/^Thuế dòng /, "")).join(", ")}). Chỉ lưu được nháp.` : `Chưa ${action}: ${hits.map((h) => h.detail).join("; ")}`;
    throw new DomainError(code, head, { context: { issues: r.issues, missing: r.issues.map((i) => ({ key: i.key, label: `${i.label}: ${i.detail}` })), quote: r.quote } });
  }
}

export async function tenantTimezone(q: Queryable, tenantId: string): Promise<string> {
  const t = (await q.query<{ timezone: string; settings: Record<string, any> | null }>("SELECT timezone, settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
  return (t?.settings?.business_timezone as string) || t?.timezone || "Asia/Ho_Chi_Minh";
}

export async function businessDate(q: Queryable, tenantId: string, at: string): Promise<string> {
  return localParts(new Date(at), await tenantTimezone(q, tenantId)).date;
}

async function memberName(q: Queryable, id: string): Promise<string> {
  return (await q.query<{ full_name: string }>("SELECT full_name FROM members WHERE id = $1", [id])).rows[0]?.full_name ?? id;
}

/** Người tạo/người phụ trách không tự xác nhận đơn (tách người đề nghị, đặc tả mục 2). */
export function confirmSegregation(o: Pick<OrderRow, "created_by" | "owner_member_id">, memberId: string): string | null {
  if (o.created_by === memberId) return "Người tạo đơn không tự xác nhận đơn của mình";
  if (o.owner_member_id === memberId) return "Người phụ trách đơn không tự xác nhận đơn của mình";
  return null;
}

// ---------------------------------------------------------------- Kế hoạch điều chỉnh (AC13, AC26, AC27)

export interface ProposalItem {
  seq?: number;
  label: string;
  due_date: string | null;
  amount: string;
}

export interface AdjustmentPlan {
  ok: boolean;
  code: ErrorCode | null;
  error: string | null;
  as_of: string;
  obligation_before: string;
  obligation_after: string;
  delta: string;
  net_allocated: string;
  gross_allocated: string;
  refunded: string;
  receivable_before: string;
  receivable_after: string;
  credit_after: string;
  schedule_version_id: string | null;
  schedule_version: number | null;
  schedule_before: { id: string; seq: number; label: string | null; due_date: string | null; amount: string; allocated_net: string; remaining: string; bucket: string }[];
  schedule_after: { seq: number; label: string | null; due_date: string | null; amount: string; allocated_net: string; remaining: string; from_id: string | null; changed: boolean }[];
  rule: "rebalance_from_last" | "manual" | "none";
  changes: string[];
}

/**
 * Nghĩa vụ sau điều chỉnh không thấp hơn thu ròng phân bổ (giảm vượt số đã thu → chặn, hướng dẫn lập hoàn/dư có riêng).
 * Lịch thu mới: theo đề xuất (tổng phải bằng nghĩa vụ mới) hoặc giảm từ đợt cuối ngược lên, không thấp hơn phần đã thu của đợt.
 */
export async function adjustmentPlan(q: Queryable, orderId: string, delta: string, asOf: string, proposal: ProposalItem[] | null): Promise<AdjustmentPlan> {
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId);
  if (!m) throw new DomainError("NOT_FOUND");
  const L = m.ledger;
  const after = D(L.obligation).plus(D(delta));
  const net = D(L.net_allocated);
  const base: AdjustmentPlan = {
    ok: true, code: null, error: null, as_of: asOf,
    obligation_before: L.obligation, obligation_after: dstr(after), delta: dstr(D(delta)),
    net_allocated: L.net_allocated, gross_allocated: L.gross_allocated, refunded: L.refunded,
    receivable_before: L.receivable, receivable_after: dstr(after.minus(net).gt(0) ? after.minus(net) : D(0)), credit_after: dstr(net.minus(after).gt(0) ? net.minus(after) : D(0)),
    schedule_version_id: m.schedule_version_id, schedule_version: m.schedule_version,
    schedule_before: m.installments.map((i) => ({ id: i.id, seq: i.seq, label: i.label, due_date: i.due_date, amount: i.amount, allocated_net: i.allocated_net, remaining: i.remaining, bucket: i.bucket })),
    schedule_after: [], rule: "none", changes: []
  };
  if (D(delta).isZero()) return { ...base, ok: false, code: "VALIDATION_FAILED", error: "Số tiền điều chỉnh phải khác 0" };
  if (after.lt(0)) return { ...base, ok: false, code: "VALIDATION_FAILED", error: `Nghĩa vụ sau điều chỉnh âm (${vnd(dstr(after))})` };
  if (after.lt(net)) {
    return { ...base, ok: false, code: "INSUFFICIENT_AVAILABLE", error: `Giảm vượt số đã thu: nghĩa vụ sau ${vnd(dstr(after))} thấp hơn thu ròng phân bổ ${vnd(L.net_allocated)}. Điều chỉnh không tự chuyển tiền hoàn; lập yêu cầu hoàn tiền (Hoàn tiền) hoặc giữ dư có riêng, rồi điều chỉnh tối đa ${vnd(dstr(D(L.obligation).minus(net)))}.` };
  }
  const insts = m.schedule_version_id ? (await q.query<{ id: string; seq: number; label: string; amount: string; due_date: string | null }>("SELECT id, seq, label, amount, due_date::text FROM installments WHERE schedule_version_id = $1 ORDER BY seq", [m.schedule_version_id])).rows.map((i) => ({ id: i.id, seq: Number(i.seq), label: i.label, amount: money(i.amount)!, due_date: dateStr(i.due_date) })) : [];
  let items: { seq: number; label: string | null; due_date: string | null; amount: string; from_id: string | null }[] = [];
  let rule: AdjustmentPlan["rule"] = "none";
  if (proposal && proposal.length) {
    const v = validateSchedule(proposal.map((p) => ({ amount: p.amount, due_date: p.due_date })), dstr(after));
    if (!v.ok) return { ...base, ok: false, code: "SCHEDULE_MISMATCH", error: `Lịch đề xuất không khớp nghĩa vụ mới ${vnd(dstr(after))}: ${v.errors.join("; ")}` };
    items = proposal.map((p, i) => ({ seq: i + 1, label: p.label, due_date: p.due_date, amount: dstr(D(p.amount)), from_id: null }));
    rule = "manual";
  } else if (insts.length) {
    const r = rebalanceSchedule(insts, L.net_allocated, delta, asOf);
    if (!r.ok) return { ...base, ok: false, code: "INSUFFICIENT_AVAILABLE", error: r.error ?? "Không điều chỉnh được lịch thu" };
    items = r.items.map((i) => ({ seq: i.seq, label: i.label, due_date: i.due_date, amount: i.amount, from_id: i.id }));
    rule = "rebalance_from_last";
  }
  const w = items.length ? applyWaterfall(items.map((i, k) => ({ id: `n${k}`, seq: i.seq, label: i.label, amount: i.amount, due_date: i.due_date })), L.net_allocated, asOf).items : [];
  const after_ = items.map((i, k) => {
    const prev = i.from_id ? insts.find((x) => x.id === i.from_id) : null;
    const wf = w.find((x) => x.id === `n${k}`)!;
    return { seq: i.seq, label: i.label, due_date: i.due_date, amount: i.amount, allocated_net: wf.allocated_net, remaining: wf.remaining, from_id: i.from_id, changed: !prev || !D(prev.amount).eq(D(i.amount)) || prev.due_date !== i.due_date };
  });
  const changes: string[] = [];
  if (rule === "rebalance_from_last") {
    for (const prev of insts) {
      const n = after_.find((x) => x.from_id === prev.id);
      if (!n) changes.push(`${prev.label}: ${vnd(prev.amount)} → bỏ đợt (đã giảm hết)`);
      else if (!D(n.amount).eq(D(prev.amount))) changes.push(`${prev.label}: ${vnd(prev.amount)} → ${vnd(n.amount)}`);
    }
  } else if (rule === "manual") changes.push(`Lịch đề xuất ${after_.length} đợt, tổng ${vnd(dstr(after))}`);
  return { ...base, schedule_after: after_, rule, changes };
}

export function adjustmentHash(a: { order_id: string; base_version: number; delta: string; kind: string }): string {
  // Cùng công thức với dữ liệu minh hoạ AP-301 (fixtures): đơn + phiên bản gốc + delta + loại.
  return contentHash({ order: a.order_id, base_version: Number(a.base_version), delta: money(a.delta), kind: a.kind });
}

// ---------------------------------------------------------------- Handler phê duyệt

async function latestSnapshot(q: Queryable, orderId: string): Promise<Record<string, unknown> | null> {
  const r = (await q.query<{ snapshot: Record<string, unknown> }>("SELECT snapshot FROM order_versions WHERE order_id = $1 AND kind IN ('confirmed','adjusted') ORDER BY version DESC, created_at DESC LIMIT 1", [orderId])).rows[0];
  return r?.snapshot ?? null;
}

/** Xác nhận đơn (dùng chung cho onApproved của order_confirm). Kiểm tra lại mọi điều kiện ngay trong transaction quyết định. */
async function confirmOrderInTx(q: Queryable, req: ApprovalRow, d: DecisionInfo): Promise<void> {
  const o = await loadOrderRow(q, req.object_id, true);
  if (o.status !== "pending_approval") throw new DomainError("CONFLICT", `Đơn ${o.code} không ở trạng thái chờ duyệt (hiện: ${o.status})`);
  if (o.version !== Number(req.object_version)) throw new DomainError("APPROVAL_STALE", "Đơn đã có phiên bản mới sau khi gửi duyệt");
  const seg = confirmSegregation(o, d.decided_by);
  if (seg) throw new DomainError("SEGREGATION_VIOLATION", seg);
  const lines = await loadLines(q, o.id);
  const today = await businessDate(q, d.tenant_id, d.at);
  assertReady(await checkReadiness(q, o, lines, today), "xác nhận đơn");
  const snap = orderSnapshot(o, lines);
  const hash = contentHash(snap);
  if (hash !== req.content_hash) throw new DomainError("APPROVAL_STALE", "Nội dung đơn khác bản đã gửi duyệt (hash không khớp)");
  const newV = o.version + 1;
  const u = await q.query("UPDATE orders SET status = 'confirmed', version = version + 1, original_total = total, current_obligation = total, confirmed_at = $3, confirmed_by = $4, confirmed_version = $5, confirmed_hash = $6, updated_at = $3 WHERE id = $1 AND version = $2 AND status = 'pending_approval' RETURNING id", [o.id, o.version, d.at, d.decided_by, newV, hash]);
  if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đơn đã thay đổi", { currentVersion: o.version });
  await q.query("INSERT INTO order_versions (id, tenant_id, order_id, version, kind, snapshot, content_hash, reason, created_by, created_at) VALUES ($1,$2,$3,$4,'confirmed',$5,$6,$7,$8,$9)", [newId("ov"), d.tenant_id, o.id, newV, JSON.stringify(snap), hash, d.reason, d.decided_by, d.at]);
  await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, actor_id: d.decided_by, actor_name: await memberName(q, d.decided_by), action: "order.confirmed", object_type: "order", object_id: o.id, summary: `Xác nhận ${o.code}, tổng ${vnd(o.total)} (snapshot phiên bản ${newV}, ${hash.slice(0, 19)}…) qua ${req.code}`, reason: d.reason, before: { status: "pending_approval", version: o.version }, after: { status: "confirmed", version: newV, total: o.total, content_hash: hash }, trace_id: d.trace_id, at: d.at });
  await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderConfirmed", payload: { order_id: o.id, code: o.code, version: newV, total: o.total, currency: o.currency, content_hash: hash, approval_id: req.id }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
  const recipients = [o.owner_member_id, o.created_by].filter((x): x is string => Boolean(x));
  await notify(q, { tenant_id: d.tenant_id, member_ids: recipients, category: "approval", kind: "order.confirmed", title: `${o.code} đã được xác nhận · ${vnd(o.total)}`, link: `/orders/${o.id}`, object_type: "order", object_id: o.id, actor_member_id: d.decided_by, at: d.at });
}

async function applyAdjustmentInTx(q: Queryable, req: ApprovalRow, d: DecisionInfo): Promise<void> {
  const a = (await q.query<any>("SELECT * FROM order_adjustments WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
  if (!a) throw new DomainError("NOT_FOUND");
  if (a.status !== "pending_approval") throw new DomainError("ALREADY_DECIDED", `Điều chỉnh ${a.code} đã ở trạng thái ${a.status}`);
  const o = await loadOrderRow(q, a.order_id, true);
  if (o.status !== "confirmed") throw new DomainError("CONFLICT", `Đơn ${o.code} không còn ở trạng thái đã xác nhận`);
  if (o.version !== Number(a.base_version)) throw new DomainError("APPROVAL_STALE", `Đơn ${o.code} đã có phiên bản ${o.version} sau khi lập điều chỉnh (gốc ${a.base_version}); lập lại điều chỉnh`);
  const delta = money(a.delta)!;
  const today = await businessDate(q, d.tenant_id, d.at);
  const stored = a.schedule_proposal as { from_schedule?: string | null; rule?: string; installments?: ProposalItem[] } | null;
  const active = (await q.query<{ id: string; version: number }>("SELECT id, version FROM payment_schedule_versions WHERE order_id = $1 AND status = 'active'", [o.id])).rows[0] ?? null;
  // Lịch đề xuất tay chỉ dùng khi lịch đang hiệu lực chưa đổi; lịch tính tự động thì tính lại trên lịch hiện hành (cùng quy tắc, giữ liên kết đợt cũ)
  const manual = stored?.rule === "manual" && Boolean(stored.installments?.length);
  if (manual && (stored!.from_schedule ?? null) !== (active?.id ?? null)) throw new DomainError("APPROVAL_STALE", "Lịch thu đang hiệu lực đã đổi sau khi lập đề xuất lịch; lập lại điều chỉnh");
  const plan = await adjustmentPlan(q, o.id, delta, today, manual ? stored!.installments! : null);
  if (!plan.ok) throw new DomainError(plan.code ?? "VALIDATION_FAILED", plan.error ?? "Không áp dụng được điều chỉnh");
  await q.query("UPDATE order_adjustments SET status = 'approved', approval_id = $2, decided_at = $3, effective_date = $4 WHERE id = $1", [a.id, req.id, d.at, today]);
  const obligation = await refreshObligation(q, o.id);
  const newV = o.version + 1;
  await q.query("UPDATE orders SET version = version + 1, updated_at = $2 WHERE id = $1 AND version = $3", [o.id, d.at, o.version]);
  const amend = a.amendment_contract_id ? (await q.query<{ code: string }>("SELECT code FROM contracts WHERE id = $1", [a.amendment_contract_id])).rows[0]?.code ?? null : null;
  const prevSnap = (await latestSnapshot(q, o.id)) ?? orderSnapshot(o, await loadLines(q, o.id));
  const snap = { ...prevSnap, adjustment: { code: a.code, kind: a.kind, delta, amendment: amend, reason: a.reason, effective_date: today }, obligation };
  const hash = contentHash(snap);
  await q.query("INSERT INTO order_versions (id, tenant_id, order_id, version, kind, snapshot, content_hash, reason, created_by, created_at) VALUES ($1,$2,$3,$4,'adjusted',$5,$6,$7,$8,$9)", [newId("ov"), d.tenant_id, o.id, newV, JSON.stringify(snap), hash, a.reason, d.decided_by, d.at]);

  // Lịch thu mới (ngoại lệ có chủ đích: G1 ghi bảng lịch thu của G3 chỉ trong luồng điều chỉnh, để bất biến tổng đợt = nghĩa vụ đạt khi commit)
  let newSchedule: { id: string; version: number } | null = null;
  if (active && plan.schedule_after.length) {
    const cancelled = (await q.query<{ id: string }>("UPDATE payment_schedule_versions SET status = 'cancelled' WHERE order_id = $1 AND status IN ('draft','pending_approval') RETURNING id", [o.id])).rows.map((r) => r.id);
    if (cancelled.length) {
      const exp = (await q.query<{ id: string; object_version: number; content_hash: string }>("UPDATE approval_requests SET state = 'expired', decided_at = $2, version = version + 1 WHERE object_type = 'schedule_version' AND object_id = ANY($1) AND state = 'pending' RETURNING id, object_version, content_hash", [cancelled, d.at])).rows;
      for (const e of exp) await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, object_version, content_hash, created_at) VALUES ($1,$2,$3,'expired',$4,$5,$6,$7,$8)", [newId("apd"), d.tenant_id, e.id, `Nghĩa vụ đơn đổi theo ${a.code}; đề xuất lịch dựa trên nghĩa vụ cũ hết hiệu lực`, d.decided_by, e.object_version, e.content_hash, d.at]);
    }
    const nextVer = Number((await q.query<{ v: number }>("SELECT COALESCE(max(version), 0)::int + 1 AS v FROM payment_schedule_versions WHERE order_id = $1", [o.id])).rows[0].v);
    const oldInst = (await q.query<any>("SELECT id, group_no, trigger_kind, trigger_ref, due_rule FROM installments WHERE schedule_version_id = $1", [active.id])).rows;
    await q.query("UPDATE payment_schedule_versions SET status = 'superseded' WHERE id = $1", [active.id]);
    const svId = newId("sch");
    await q.query(
      "INSERT INTO payment_schedule_versions (id, tenant_id, order_id, version, status, total, reason, based_on_order_version, adjustment_id, mapping, created_by, created_at, approved_by, approval_id, activated_at) VALUES ($1,$2,$3,$4,'active',$5,$6,$7,$8,$9,$10,$11,$12,$13,$11)",
      [svId, d.tenant_id, o.id, nextVer, obligation, `Điều chỉnh theo ${a.code}${amend ? ` (${amend})` : ""}: ${plan.changes.join("; ") || "cập nhật tổng đợt"}`, newV, a.id, JSON.stringify({ rule: "fifo_waterfall", from: active.id, allocated_net_at_switch: plan.net_allocated, schedule_rule: plan.rule, cancelled_pending: cancelled }), a.requested_by, d.at, d.decided_by, req.id]
    );
    for (const [k, it] of plan.schedule_after.entries()) {
      const prev = it.from_id ? oldInst.find((x: any) => x.id === it.from_id) : null;
      await q.query("INSERT INTO installments (id, tenant_id, schedule_version_id, order_id, seq, group_no, label, amount, due_date, trigger_kind, trigger_ref, due_rule) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [newId("inst"), d.tenant_id, svId, o.id, k + 1, prev?.group_no ?? k + 1, it.label ?? `Đợt ${k + 1}`, it.amount, it.due_date, prev?.trigger_kind ?? (it.due_date ? "date" : "milestone"), prev?.trigger_ref ?? null, prev?.due_rule ?? null]);
    }
    newSchedule = { id: svId, version: nextVer };
  }
  const after = (await loadOrderMoney(q, [o.id], today)).get(o.id)!;
  const actor = await memberName(q, d.decided_by);
  await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, actor_id: d.decided_by, actor_name: actor, action: "order.adjusted", object_type: "order", object_id: o.id, summary: `${a.code} (${ADJ_KIND_LABEL[a.kind] ?? a.kind}) ${vnd(delta)} áp dụng: nghĩa vụ ${vnd(plan.obligation_before)} → ${vnd(obligation)}, phiên bản đơn ${newV}${newSchedule ? `, lịch thu v${newSchedule.version}` : ""}`, reason: a.reason, before: { obligation: plan.obligation_before, version: o.version }, after: { obligation, version: newV, schedule_version: newSchedule?.version ?? null }, trace_id: d.trace_id, at: d.at });
  await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderAdjusted", payload: { order_id: o.id, code: o.code, version: newV, adjustment_id: a.id, adjustment_code: a.code, kind: a.kind, delta, obligation, schedule_version_id: newSchedule?.id ?? null, content_hash: hash }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
  await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "PaymentBalanceChanged", payload: { order_id: o.id, version: newV, obligation: after.ledger.obligation, net_allocated: after.ledger.net_allocated, receivable: after.ledger.receivable, credit: after.ledger.credit, payment_status: after.ledger.payment_status }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
  const recipients = [o.owner_member_id, a.requested_by].filter((x): x is string => Boolean(x));
  await notify(q, { tenant_id: d.tenant_id, member_ids: recipients, category: "money", kind: "order.adjusted", title: `${o.code}: ${a.code} đã áp dụng, nghĩa vụ ${vnd(obligation)}`, link: `/orders/${o.id}/changes`, object_type: "order", object_id: o.id, actor_member_id: d.decided_by, at: d.at, dedupe_key: `order.adjusted:${a.id}` });
}

let registered = false;
export function registerG1ApprovalHandlers() {
  if (registered) return;
  registered = true;

  registerApprovalHandler("order_confirm", {
    label: "Xác nhận đơn hàng",
    async snapshot(q, objectId): Promise<ObjectSnapshot> {
      const o = await loadOrderRow(q, objectId);
      const lines = await loadLines(q, o.id);
      const confirmed = ["confirmed", "closed"].includes(o.status) && o.confirmed_hash;
      const version = confirmed && o.confirmed_version ? o.confirmed_version - 1 : o.version;
      const hash = confirmed ? o.confirmed_hash! : contentHash(orderSnapshot(o, lines));
      const customer = (await q.query<{ display_name: string }>("SELECT display_name FROM customers WHERE id = $1", [o.customer_id])).rows[0]?.display_name ?? o.customer_id;
      return {
        version, content_hash: hash, amount: o.total, legal_entity_id: o.legal_entity_id, order_id: o.id, code: o.code,
        preview: { "Đơn": o.code, "Khách hàng": customer, "Trạng thái": o.status, "Báo giá": o.quote_ref ? `${o.quote_ref} v${o.quote_version}` : "Không có", "Tổng đơn": vnd(o.total), "Thuế": o.tax_complete ? "Đã xác định" : "Chưa xác định", "Số dòng": lines.length, "Dòng hàng": lines.map((l) => `${l.sku} × ${l.quantity} ${l.unit}: ${vnd(l.total)}`).join("; ") }
      };
    },
    async onApproved(q, req, d) {
      await confirmOrderInTx(q, req, d);
    },
    async onRejected(q, req, d) {
      const o = await loadOrderRow(q, req.object_id, true);
      if (o.status !== "pending_approval") return;
      await q.query("UPDATE orders SET status = 'draft', version = version + 1, updated_at = $2 WHERE id = $1", [o.id, d.at]);
      const state = (await q.query<{ state: string }>("SELECT state FROM approval_requests WHERE id = $1", [req.id])).rows[0]?.state ?? d.decision;
      const what = state === "withdrawn" ? "Rút yêu cầu xác nhận" : state === "changes_requested" ? "Yêu cầu sửa đơn" : "Từ chối xác nhận";
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, actor_id: d.decided_by, actor_name: await memberName(q, d.decided_by), action: "order.returned_to_draft", object_type: "order", object_id: o.id, summary: `${what} ${o.code} (${req.code}); đơn trở về nháp`, reason: d.reason, before: { status: "pending_approval", version: o.version }, after: { status: "draft", version: o.version + 1 }, trace_id: d.trace_id, at: d.at });
      await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: o.legal_entity_id, aggregate_type: "order", aggregate_id: o.id, aggregate_version: o.version + 1, type: "OrderReturnedToDraft", payload: { order_id: o.id, version: o.version + 1, approval_id: req.id, state }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
    },
    link: (req) => `/orders/${req.order_id ?? req.object_id}`
  });

  registerApprovalHandler("order_adjustment", {
    label: "Điều chỉnh nghĩa vụ đơn",
    async snapshot(q, objectId): Promise<ObjectSnapshot> {
      const a = (await q.query<any>("SELECT * FROM order_adjustments WHERE id = $1", [objectId])).rows[0];
      if (!a) throw new DomainError("NOT_FOUND");
      const o = await loadOrderRow(q, a.order_id);
      const delta = money(a.delta)!;
      const version = a.status === "pending_approval" ? o.version : Number(a.base_version);
      const sp = a.schedule_proposal as { installments?: ProposalItem[] } | null;
      return {
        version, content_hash: adjustmentHash({ order_id: a.order_id, base_version: a.base_version, delta, kind: a.kind }), amount: dstr(D(delta).abs()), legal_entity_id: o.legal_entity_id, order_id: o.id, code: a.code,
        preview: { "Đơn": o.code, "Loại": ADJ_KIND_LABEL[a.kind] ?? a.kind, "Thay đổi nghĩa vụ": vnd(delta), "Nghĩa vụ hiện tại": vnd(o.current_obligation), "Nghĩa vụ sau": a.status === "pending_approval" && o.current_obligation ? vnd(dstr(D(o.current_obligation).plus(D(delta)))) : vnd(o.current_obligation), "Lý do": a.reason, "Lịch thu sau": sp?.installments?.map((i) => `${i.label}${i.due_date ? ` hạn ${dmy(i.due_date)}` : ""}: ${vnd(i.amount)}`).join("; ") ?? "Không đổi", "Hoàn tiền": "Không tự chuyển tiền hoàn; hoàn là nghiệp vụ riêng" }
      };
    },
    async onApproved(q, req, d) {
      await applyAdjustmentInTx(q, req, d);
    },
    async onRejected(q, req, d) {
      const a = (await q.query<any>("SELECT id, code, order_id, status FROM order_adjustments WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
      if (!a || a.status !== "pending_approval") return;
      const state = (await q.query<{ state: string }>("SELECT state FROM approval_requests WHERE id = $1", [req.id])).rows[0]?.state ?? d.decision;
      const next = state === "withdrawn" ? "withdrawn" : "rejected";
      await q.query("UPDATE order_adjustments SET status = $2, decided_at = $3 WHERE id = $1", [a.id, next, d.at]);
      await writeAudit(q, { tenant_id: d.tenant_id, actor_id: d.decided_by, actor_name: await memberName(q, d.decided_by), action: next === "withdrawn" ? "adjustment.withdrawn" : "adjustment.rejected", object_type: "order_adjustment", object_id: a.id, summary: `${a.code} ${next === "withdrawn" ? "đã rút" : "không được duyệt"}; nghĩa vụ đơn giữ nguyên`, reason: d.reason, trace_id: d.trace_id, at: d.at });
    },
    link: (req) => `/orders/${req.order_id ?? ""}/changes`
  });
}


export { iso };
