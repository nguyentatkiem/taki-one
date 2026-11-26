/**
 * G5 thương mại: tiện ích dùng chung giữa các file route g5-*.ts (chỉ nhóm G5 sửa).
 * - Đọc bảng giá đang hiệu lực, chính sách giảm giá đang dùng, trạng thái kết nối.
 * - Hệ thống đơn hàng MÔ PHỎNG (không gọi mạng): tạo đơn KHÔNG idempotent ở phía nguồn, nên CRM luôn tra theo business key
 *   trước khi thử lại (AC16). Có thể giả lập hết thời gian chờ (đơn đã tạo nhưng CRM không nhận phản hồi).
 * - Tính lại bản đọc thanh toán từ sổ sự kiện (foldPaymentLedger) và xét điều kiện ghi danh (không tự cấp quyền học, AC13).
 */
import type { Queryable, Row } from "@taki/db";
import { D, DEFAULT_DISCOUNT_TIERS, collectionLabel, dstr, foldPaymentLedger, localParts, newId, type DiscountTier, type PaymentEventIn, type PaymentState } from "@taki/domain";
import { hashPayload, sha256 } from "@taki/domain/hash";
import { APPROVAL_STATUS_LABELS, HANDOFF_STATUS_LABELS, QUOTE_STATUS_LABELS } from "@taki/contracts";
import { enqueueJob, writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { dateStr, iso, money } from "../../http";

/** Queryable chạy từng câu trong phạm vi doanh nghiệp của request (dùng NGOÀI ctx.tx). */
export function ctxQ(ctx: Ctx): Queryable {
  return { query: (async (sql: string, params?: unknown[]) => ({ rows: await ctx.q(sql, params) })) as Queryable["query"] };
}

export async function tenantToday(q: Queryable, tenantId: string, now: string): Promise<string> {
  const tz = (await q.query<{ timezone: string }>("SELECT timezone FROM tenants WHERE id = $1", [tenantId])).rows[0]?.timezone ?? "Asia/Ho_Chi_Minh";
  return localParts(new Date(now), tz).date;
}

export async function tenantSettings(q: Queryable, tenantId: string): Promise<Record<string, unknown>> {
  return ((await q.query<{ settings: Record<string, unknown> }>("SELECT settings FROM tenants WHERE id = $1", [tenantId])).rows[0]?.settings ?? {}) as Record<string, unknown>;
}

/** Hash nội dung đề xuất giá (khớp priceChangeHash trong packages/fixtures/src/modules/g5.ts). */
export function priceChangeHash(p: { product_id: string; proposed_price: string; currency: string; effective_from: string }): string {
  return hashPayload({ p: p.product_id, price: dstr(p.proposed_price), cur: p.currency, from: p.effective_from });
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- Bảng giá, chính sách

export interface PriceRow { id: string; product_id: string; price_version: number; price: string; currency: string; tax_state: "configured" | "not_configured"; tax_rate: string | null; tax_note: string | null; effective_from: string; effective_to: string | null; status: string }

const PRICE_COLS = "pp.id, pp.product_id, pp.price_version, pp.price::text AS price, pp.currency, pp.tax_state, pp.tax_rate::text AS tax_rate, pp.tax_note, pp.effective_from::text AS effective_from, pp.effective_to::text AS effective_to, pp.status";

/** Giá đang hiệu lực tại ngày `today` (status active, trong khoảng hiệu lực). */
export async function activePrices(q: Queryable, productIds: string[] | null, today: string): Promise<Map<string, PriceRow>> {
  const params: unknown[] = [today];
  let where = "pp.status = 'active' AND pp.effective_from <= $1 AND (pp.effective_to IS NULL OR pp.effective_to > $1)";
  if (productIds) {
    params.push(productIds);
    where += " AND pp.product_id = ANY($2)";
  }
  const rows = (await q.query<PriceRow>(`SELECT ${PRICE_COLS} FROM product_prices pp WHERE ${where} ORDER BY pp.product_id, pp.price_version DESC`, params)).rows;
  const out = new Map<string, PriceRow>();
  for (const r of rows) if (!out.has(r.product_id)) out.set(r.product_id, priceDto(r));
  return out;
}

export function priceDto(r: Row): PriceRow {
  return { id: r.id, product_id: r.product_id, price_version: Number(r.price_version), price: money(r.price)!, currency: r.currency, tax_state: r.tax_state, tax_rate: money(r.tax_rate), tax_note: r.tax_note ?? null, effective_from: dateStr(r.effective_from)!, effective_to: dateStr(r.effective_to), status: r.status };
}

export async function allPrices(q: Queryable): Promise<PriceRow[]> {
  return (await q.query(`SELECT ${PRICE_COLS} FROM product_prices pp ORDER BY pp.product_id, pp.price_version DESC`)).rows.map(priceDto);
}

export interface PolicyInfo { id: string | null; version: number | null; tiers: DiscountTier[]; is_illustrative: boolean; effective_from: string | null; fallback: boolean }

export async function activePolicy(q: Queryable): Promise<PolicyInfo> {
  const r = (await q.query<{ id: string; version: number; tiers: DiscountTier[]; is_illustrative: boolean; effective_from: unknown }>("SELECT id, version, tiers, is_illustrative, effective_from FROM discount_policies WHERE status = 'active' ORDER BY version DESC LIMIT 1")).rows[0];
  if (!r) return { id: null, version: null, tiers: DEFAULT_DISCOUNT_TIERS, is_illustrative: true, effective_from: null, fallback: true };
  return { id: r.id, version: Number(r.version), tiers: r.tiers, is_illustrative: r.is_illustrative, effective_from: dateStr(r.effective_from), fallback: false };
}

export const TIER_LABELS: Record<string, string> = { none: "Trong hạn mức tự quyết", team_lead: "Trưởng nhóm duyệt", sales_director: "Giám đốc kinh doanh duyệt" };

// ---------------------------------------------------------------- Kết nối

export interface IntegrationInfo { key: string; name: string; status: string; capabilities: Record<string, unknown>; last_sync_at: string | null; last_error: string | null; note: string | null }

export async function integration(q: Queryable, key: string): Promise<IntegrationInfo | null> {
  const r = (await q.query("SELECT key, name, status, capabilities, last_sync_at, last_error, note FROM integrations WHERE key = $1", [key])).rows[0];
  return r ? { key: r.key, name: r.name, status: r.status, capabilities: r.capabilities ?? {}, last_sync_at: iso(r.last_sync_at), last_error: r.last_error ?? null, note: r.note ?? null } : null;
}

// ---------------------------------------------------------------- DTO báo giá

export function versionDto(v: Row) {
  return {
    id: v.id as string,
    quote_id: v.quote_id as string,
    version_no: Number(v.version_no),
    status: v.status as string,
    status_label: QUOTE_STATUS_LABELS[v.status] ?? v.status,
    currency: v.currency as string,
    order_discount_pct: money(v.order_discount_pct),
    order_discount_amount: money(v.order_discount_amount),
    subtotal: money(v.subtotal),
    discount_total: money(v.discount_total),
    discount_pct: money(v.discount_pct),
    net_before_tax: money(v.net_before_tax),
    tax_state: v.tax_state as string,
    tax_amount: money(v.tax_amount),
    total: money(v.total),
    valid_until: dateStr(v.valid_until),
    payment_terms: v.payment_terms ?? null,
    terms: v.terms ?? null,
    discount_reason: v.discount_reason ?? null,
    approval_tier: v.approval_tier as string,
    approval_tier_label: TIER_LABELS[v.approval_tier] ?? v.approval_tier,
    content_hash: v.content_hash as string,
    prepared_by: v.prepared_by as string,
    submitted_at: iso(v.submitted_at),
    approved_at: iso(v.approved_at),
    issued_at: iso(v.issued_at),
    issued_by: v.issued_by ?? null,
    accepted_at: iso(v.accepted_at),
    acceptance_evidence: v.acceptance_evidence ?? null,
    cancelled_reason: v.cancelled_reason ?? null,
    supersedes_version_id: v.supersedes_version_id ?? null,
    created_at: iso(v.created_at),
    updated_at: iso(v.updated_at),
    version: Number(v.version)
  };
}

export function lineDto(l: Row) {
  return {
    id: l.id as string,
    line_no: Number(l.line_no),
    product_id: l.product_id as string,
    product_version: Number(l.product_version),
    product_name: l.product_name as string,
    unit: l.unit ?? null,
    quantity: money(l.quantity),
    unit_price: money(l.unit_price),
    line_discount_pct: money(l.line_discount_pct),
    line_discount_amount: money(l.line_discount_amount),
    line_subtotal: money(l.line_subtotal),
    line_discount: money(l.line_discount),
    order_discount_alloc: money(l.order_discount_alloc),
    line_net: money(l.line_net),
    tax_state: l.tax_state as string,
    tax_rate: money(l.tax_rate),
    line_tax: money(l.line_tax)
  };
}

export function approvalDto(a: Row) {
  return {
    id: a.id as string,
    object_type: a.object_type as string,
    object_id: a.object_id as string,
    quote_id: a.quote_id ?? null,
    opportunity_id: a.opportunity_id ?? null,
    entity_version: Number(a.entity_version),
    content_hash: a.content_hash ?? null,
    tier: a.tier as string,
    tier_label: TIER_LABELS[a.tier] ?? a.tier,
    title: a.title as string,
    summary: (a.summary ?? {}) as Record<string, unknown>,
    reason: a.reason ?? null,
    requested_by: a.requested_by as string,
    requested_at: iso(a.requested_at),
    approver_member_ids: (a.approver_member_ids ?? []) as string[],
    approver_role: a.approver_role ?? null,
    status: a.status as string,
    status_label: APPROVAL_STATUS_LABELS[a.status] ?? a.status,
    decided_by: a.decided_by ?? null,
    decided_at: iso(a.decided_at),
    decision_reason: a.decision_reason ?? null,
    invalidated_reason: a.invalidated_reason ?? null,
    due_at: iso(a.due_at),
    version: Number(a.version)
  };
}

export function handoffLabel(status: string): string {
  return HANDOFF_STATUS_LABELS[status] ?? status;
}

export const ENROLLMENT_LABELS: Record<string, string> = {
  not_applicable: "Không áp dụng",
  waiting_payment: "Chờ thanh toán đạt điều kiện",
  requested: "Đã gửi yêu cầu ghi danh (chờ đào tạo xác nhận)",
  granted: "Đào tạo đã cấp quyền học",
  blocked: "Bị chặn"
};

export const COLLECTION_LABELS: Record<string, string> = { not_linked: "Chưa liên kết đơn", unpaid: "Chưa thu", partial: "Thu một phần", paid: "Đã thu đủ", overpaid: "Thu vượt (cần đối soát)", no_finance_data: "Chưa có xác nhận từ tài chính" };

// ---------------------------------------------------------------- Hệ thống đơn hàng mô phỏng

export class ConnectorTimeout extends Error {}
export class ConnectorFailure extends Error {}

export interface SimOrder { external_order_id: string; business_key: string; order_total: string | null; currency: string; due_date: string; created_at: string }

/**
 * Hệ thống đơn hàng MÔ PHỎNG trong bộ nhớ (connector "orders" ở trạng thái connected mô phỏng). Không gọi API bên ngoài.
 * Nguồn tạo đơn KHÔNG chống trùng: gọi tạo hai lần sinh hai đơn. Vì vậy CRM tra theo business key trước mỗi lần thử lại.
 */
export class OrderSystemSim {
  private orders = new Map<string, SimOrder[]>();
  private failures: ("timeout" | "error")[] = [];
  private nonce = sha256(`${Date.now()}-${Math.random()}`).slice(0, 6);
  createCalls = 0;

  /** Giả lập lỗi cho lần tạo kế tiếp: timeout = đơn ĐÃ tạo ở nguồn nhưng CRM không nhận phản hồi; error = nguồn từ chối. */
  failNext(kind: "timeout" | "error") {
    this.failures.push(kind);
  }

  reset() {
    this.orders.clear();
    this.failures = [];
    this.createCalls = 0;
  }

  lookup(tenantId: string, businessKey: string): SimOrder[] {
    return [...(this.orders.get(`${tenantId}:${businessKey}`) ?? [])];
  }

  create(tenantId: string, input: { business_key: string; order_total: string | null; currency: string; due_date: string; now: string }): SimOrder {
    this.createCalls++;
    const key = `${tenantId}:${input.business_key}`;
    const list = this.orders.get(key) ?? [];
    const fail = this.failures.shift();
    if (fail === "error") throw new ConnectorFailure("Hệ thống đơn hàng (mô phỏng) từ chối yêu cầu tạo đơn");
    const year = input.now.slice(0, 4);
    const order: SimOrder = { external_order_id: `ORD-${year}-S${sha256(`${key}:${list.length + 1}:${this.nonce}`).slice(0, 6).toUpperCase()}`, business_key: input.business_key, order_total: input.order_total, currency: input.currency, due_date: input.due_date, created_at: input.now };
    list.push(order);
    this.orders.set(key, list);
    if (fail === "timeout") throw new ConnectorTimeout("Hệ thống đơn hàng không phản hồi trong thời gian chờ (mô phỏng); đơn có thể đã được tạo ở nguồn");
    return order;
  }
}

export const orderSystemSim = new OrderSystemSim();

const MAX_ORDER_ATTEMPTS = 5;

/**
 * Tạo hoặc liên kết đơn cho một order_link theo business key. Luôn TRA CỨU trước rồi mới tạo (đối soát trước khi thử lại).
 * Timeout → needs_reconcile + hẹn job đối soát; nguồn trả nhiều đơn cho cùng khoá → needs_reconcile (không tự chọn).
 */
export async function placeOrReconcileOrder(q: Queryable, a: { tenant_id: string; now: string; trace_id: string; actor_id: string }, linkId: string): Promise<{ status: string; external_order_id: string | null; message: string }> {
  const link = (await q.query("SELECT id, business_key, status, external_order_id, order_total::text AS order_total, currency, due_date, attempts, version FROM order_links WHERE id = $1", [linkId])).rows[0];
  if (!link) return { status: "missing", external_order_id: null, message: "Không thấy liên kết đơn" };
  if (link.status === "linked" || link.status === "cancelled") return { status: link.status, external_order_id: link.external_order_id, message: "Đơn đã liên kết, không tạo thêm" };
  const conn = await integration(q, "orders");
  if (!conn || conn.status !== "connected") {
    const msg = "Hệ thống đơn hàng chưa kết nối; giữ yêu cầu chờ đối soát";
    await q.query("UPDATE order_links SET status = 'needs_reconcile', last_error = $2, version = version + 1 WHERE id = $1", [linkId, msg]);
    return { status: "needs_reconcile", external_order_id: null, message: msg };
  }
  const link1 = async (o: SimOrder, note: string) => {
    await q.query(
      "UPDATE order_links SET status = 'linked', external_order_id = $2, order_total = COALESCE(order_total, $3::numeric), due_date = COALESCE(due_date, $4::date), linked_at = $5, last_error = NULL, version = version + 1 WHERE id = $1",
      [linkId, o.external_order_id, o.order_total, o.due_date, a.now]
    );
    await writeAudit(q, { tenant_id: a.tenant_id, actor_id: a.actor_id, actor_type: a.actor_id.startsWith("mem_") ? "user" : "system", action: "order.linked", object_type: "order_link", object_id: linkId, summary: `Liên kết đơn ${o.external_order_id} theo business key ${link.business_key} (${note})`, trace_id: a.trace_id, at: a.now });
    await writeOutbox(q, { tenant_id: a.tenant_id, aggregate_type: "order_link", aggregate_id: linkId, aggregate_version: Number(link.version) + 1, type: "OrderLinked", payload: { order_link_id: linkId, external_order_id: o.external_order_id }, correlation_id: a.trace_id, actor_ref: a.actor_id, at: a.now });
    return { status: "linked", external_order_id: o.external_order_id, message: note };
  };
  const found = orderSystemSim.lookup(a.tenant_id, link.business_key);
  if (found.length > 1) {
    const msg = `Nguồn có ${found.length} đơn cùng business key; cần xử lý ở hệ thống đơn hàng, CRM không tự chọn`;
    await q.query("UPDATE order_links SET status = 'needs_reconcile', last_error = $2, version = version + 1 WHERE id = $1", [linkId, msg]);
    return { status: "needs_reconcile", external_order_id: null, message: msg };
  }
  if (found.length === 1) return link1(found[0], "đối soát tìm thấy đơn đã tạo ở nguồn");
  const attempts = Number(link.attempts) + 1;
  try {
    const order = orderSystemSim.create(a.tenant_id, { business_key: link.business_key, order_total: link.order_total ? dstr(link.order_total) : null, currency: link.currency, due_date: addDays(a.now.slice(0, 10), 7), now: a.now });
    await q.query("UPDATE order_links SET attempts = $2 WHERE id = $1", [linkId, attempts]);
    return link1(order, "tạo đơn mới");
  } catch (e) {
    const timeout = e instanceof ConnectorTimeout;
    const msg = (e as Error).message;
    await q.query("UPDATE order_links SET status = $2, attempts = $3, last_error = $4, version = version + 1 WHERE id = $1", [linkId, timeout || attempts < MAX_ORDER_ATTEMPTS ? "needs_reconcile" : "failed", attempts, msg]);
    await writeAudit(q, { tenant_id: a.tenant_id, actor_id: a.actor_id, actor_type: a.actor_id.startsWith("mem_") ? "user" : "system", action: "order.create_failed", object_type: "order_link", object_id: linkId, summary: `Tạo đơn lần ${attempts} chưa xác nhận: ${msg}`, trace_id: a.trace_id, at: a.now, outcome: "denied" });
    if (attempts < MAX_ORDER_ATTEMPTS) {
      await enqueueJob(q, { tenant_id: a.tenant_id, queue: "integration", kind: "g5.order_reconcile", payload: { order_link_id: linkId }, dedupe_key: `g5.order_reconcile:${linkId}:${attempts}`, correlation_id: a.trace_id, run_after: new Date(Date.parse(a.now) + 60_000 * attempts).toISOString() });
    }
    return { status: timeout || attempts < MAX_ORDER_ATTEMPTS ? "needs_reconcile" : "failed", external_order_id: null, message: msg };
  }
}

// ---------------------------------------------------------------- Thanh toán

export interface LedgerRow { id: string; event_id: string; aggregate_version: number; kind: PaymentEventIn["kind"]; amount: string | null; gross_received: string | null; refunded: string | null; order_total: string | null; occurred_at: string; received_at: string; source_system: string }

export async function ledgerOf(q: Queryable, linkId: string): Promise<LedgerRow[]> {
  return (await q.query("SELECT id, event_id, aggregate_version, kind, amount::text AS amount, gross_received::text AS gross_received, refunded::text AS refunded, order_total::text AS order_total, occurred_at, received_at, source_system FROM payment_events WHERE order_link_id = $1 ORDER BY aggregate_version, event_id", [linkId])).rows.map((r) => ({
    id: r.id, event_id: r.event_id, aggregate_version: Number(r.aggregate_version), kind: r.kind, amount: money(r.amount), gross_received: money(r.gross_received), refunded: money(r.refunded), order_total: money(r.order_total), occurred_at: iso(r.occurred_at)!, received_at: iso(r.received_at)!, source_system: r.source_system
  }));
}

export function foldLedger(rows: LedgerRow[]): PaymentState {
  return foldPaymentLedger(rows.map((r) => ({ event_id: r.event_id, aggregate_version: r.aggregate_version, kind: r.kind, amount: r.amount, gross_received: r.gross_received, refunded: r.refunded, order_total: r.order_total, occurred_at: r.occurred_at })));
}

/** Tính lại bản đọc từ toàn bộ sổ (event trùng không cộng, event cũ không ghi đè version mới) và ghi payment_snapshots. */
export async function recomputeSnapshot(q: Queryable, tenantId: string, linkId: string, now: string): Promise<PaymentState & { as_of: string | null }> {
  const rows = await ledgerOf(q, linkId);
  const s = foldLedger(rows);
  const asOf = rows.length ? rows.map((r) => r.occurred_at).sort().at(-1)! : null;
  if (rows.length) {
    await q.query(
      `INSERT INTO payment_snapshots (order_link_id, tenant_id, source_system, aggregate_version, order_total, gross_received, refunded, net_received, outstanding, cancelled, gaps, as_of, updated_at)
       VALUES ($1,$2,'finance',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (order_link_id) DO UPDATE SET aggregate_version = EXCLUDED.aggregate_version, order_total = EXCLUDED.order_total, gross_received = EXCLUDED.gross_received, refunded = EXCLUDED.refunded,
         net_received = EXCLUDED.net_received, outstanding = EXCLUDED.outstanding, cancelled = EXCLUDED.cancelled, gaps = EXCLUDED.gaps, as_of = EXCLUDED.as_of, updated_at = EXCLUDED.updated_at`,
      [linkId, tenantId, s.aggregate_version, s.order_total, s.gross_received, s.refunded, s.net_received, s.outstanding, s.cancelled, s.gaps, asOf, now]
    );
  }
  return { ...s, as_of: asOf };
}

/**
 * Điều kiện ghi danh (đặc tả mục 12, AC13): chỉ khi tài chính xác nhận thu ròng ≥ tổng đơn × tỷ lệ chính sách (mặc định 100%)
 * thì handoffs.enrollment_state chuyển waiting_payment → requested. LMS đang "evaluating" nên dừng ở requested; CRM KHÔNG cấp quyền học.
 */
export async function evaluateEnrollment(q: Queryable, a: { tenant_id: string; now: string; trace_id: string }, linkId: string, s: PaymentState, linkTotal: string | null): Promise<{ handoff_id: string | null; requested: boolean }> {
  const h = (await q.query("SELECT id, enrollment_state, opportunity_id, package, version FROM handoffs WHERE order_link_id = $1", [linkId])).rows[0];
  if (!h || h.enrollment_state !== "waiting_payment") return { handoff_id: h?.id ?? null, requested: false };
  const settings = await tenantSettings(q, a.tenant_id);
  const ratio = typeof settings.enrollment_min_paid_ratio === "string" || typeof settings.enrollment_min_paid_ratio === "number" ? String(settings.enrollment_min_paid_ratio) : "1";
  const total = s.order_total ?? linkTotal;
  if (!total || s.cancelled || D(total).lte(0)) return { handoff_id: h.id, requested: false };
  if (D(s.net_received).lt(D(total).mul(D(ratio)))) return { handoff_id: h.id, requested: false };
  const pkg = h.package ?? {};
  const checklist = Array.isArray(pkg.checklist) ? pkg.checklist.map((c: any) => (c.key === "payment_condition" ? { ...c, done: true } : c)) : [];
  const r = await q.query("UPDATE handoffs SET enrollment_state = 'requested', package = $2, version = version + 1 WHERE id = $1 AND enrollment_state = 'waiting_payment' RETURNING version", [h.id, JSON.stringify({ ...pkg, checklist })]);
  if (!r.rows.length) return { handoff_id: h.id, requested: false };
  const lms = await integration(q, "lms");
  await writeAudit(q, { tenant_id: a.tenant_id, actor_id: "system:finance", actor_name: "Đối soát tài chính", actor_type: "system", action: "handoff.enrollment_requested", object_type: "handoff", object_id: h.id, summary: `Thanh toán đạt điều kiện chính sách; gửi yêu cầu ghi danh (LMS: ${lms?.status ?? "chưa kết nối"}). Không tự cấp quyền học.`, trace_id: a.trace_id, at: a.now });
  await writeOutbox(q, { tenant_id: a.tenant_id, aggregate_type: "handoff", aggregate_id: h.id, aggregate_version: Number(r.rows[0].version), type: "EnrollmentRequested", payload: { handoff_id: h.id, order_link_id: linkId, opportunity_id: h.opportunity_id, lms_status: lms?.status ?? null }, correlation_id: a.trace_id, actor_ref: "system:finance", at: a.now });
  return { handoff_id: h.id, requested: true };
}

/** Bản đọc thanh toán trả cho giao diện (M24): null giữ nguyên null, không thay bằng 0. */
export function paymentDto(link: Row, snap: Row | null, today: string) {
  const orderTotal = snap?.order_total !== null && snap?.order_total !== undefined ? money(snap.order_total) : money(link.order_total);
  const hasSnap = Boolean(snap);
  const net = hasSnap ? money(snap!.net_received) : null;
  const outstanding = hasSnap ? (snap!.outstanding !== null && snap!.outstanding !== undefined ? money(snap!.outstanding) : orderTotal && net ? dstr(D(orderTotal).minus(D(net))) : null) : null;
  const gaps = (snap?.gaps ?? []) as number[];
  const collection = hasSnap ? collectionLabel({ order_total: orderTotal, net_received: net ?? "0" }) : link.external_order_id ? "unpaid" : "not_linked";
  const due = dateStr(link.due_date);
  return {
    order_link_id: link.id as string,
    source: hasSnap ? "finance" : null,
    source_label: hasSnap ? "Hệ thống tài chính (kết nối mô phỏng)" : null,
    order_total: orderTotal,
    order_total_source: snap?.order_total !== null && snap?.order_total !== undefined ? "finance" : link.order_total !== null && link.order_total !== undefined ? "order_system" : null,
    currency: (link.currency ?? "VND") as string,
    gross_received: hasSnap ? money(snap!.gross_received) : null,
    refunded: hasSnap ? money(snap!.refunded) : null,
    net_received: net,
    outstanding,
    due_date: due,
    overdue: Boolean(due && due < today && outstanding && D(outstanding).gt(0)),
    cancelled: Boolean(snap?.cancelled),
    aggregate_version: hasSnap ? Number(snap!.aggregate_version) : null,
    as_of: hasSnap ? iso(snap!.as_of) : null,
    gaps,
    completeness: !hasSnap ? "no_data" : gaps.length ? "partial" : "complete",
    collection,
    collection_label: hasSnap ? COLLECTION_LABELS[collection] : link.external_order_id ? `${COLLECTION_LABELS.unpaid} (tài chính chưa gửi xác nhận)` : COLLECTION_LABELS.not_linked,
    missing_reason: hasSnap ? (gaps.length ? `Thiếu sự kiện phiên bản ${gaps.join(", ")} từ tài chính; số liệu chưa đầy đủ` : null) : "Tài chính chưa gửi xác nhận thu/hoàn cho đơn này"
  };
}

export { newId };
