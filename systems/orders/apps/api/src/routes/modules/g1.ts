/**
 * Nhóm G1 Đơn hàng (M03-M07, M34, M35). Đặc tả mục 3, 4, 10, 14-16, 19-23; AC01-AC05, AC06/AC13 phía đơn, AC26/AC27 giải thích.
 *
 * GET  /orders                         danh sách đọc được + bộ lọc nhiều chiều độc lập + dòng tổng theo bộ lọc + ngày chốt
 * GET  /crm/opportunities              cơ hội thắng từ nguồn CRM mô phỏng (chỉ đọc) trong phạm vi quyền
 * POST /orders/from-opportunity        tạo đơn nháp từ báo giá đã chấp nhận (source key chống trùng, log nhận lặp)
 * GET  /orders/:id                     chi tiết: bốn trục, sổ tiền, giải thích còn phải thu, hợp đồng, điều chỉnh, phiên bản, timeline
 * PUT  /orders/:id/lines               sửa dòng + giảm toàn đơn (chỉ nháp, optimistic concurrency)
 * PUT  /orders/:id/lines/:seq/tax      kế toán xác định thuế dòng (chỉ nháp)
 * PATCH /orders/:id                    người mua (liên hệ), người trả, ghi chú (chỉ nháp)
 * POST /orders/:id/submit              nháp → chờ duyệt, tạo phê duyệt order_confirm gắn hash snapshot
 * POST /orders/:id/confirm             xác nhận (người có quyền, khác người tạo/phụ trách) qua đúng yêu cầu duyệt đang chờ
 * POST /orders/:id/cancel              huỷ khi chưa có tiền (có lý do + audit)
 * GET  /orders/:id/adjustment-preview  xem trước điều chỉnh: nghĩa vụ trước/sau, lịch thu mới, hoàn liên quan
 * POST /order-adjustments              lập điều chỉnh chờ duyệt (order_adjustment)
 * Mọi mutation: withIdempotency(required) + audit + outbox cùng transaction; quyền bản ghi qua lib/access.ts.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { APPROVAL_STATUS, CONTRACT_STATUS, DomainError, EFFECTIVE_STATUS, FULFILLMENT_STATUS, ORDER_STATUS, PAYMENT_STATUS, zDate, zExpectedVersion, zMoney, zPositiveMoney, zReason } from "@taki/contracts";
import { D, assertTransition, calculateOrder, dstr, dsum, fold, newId, type TaxState } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { dateStr, iso, money, pageOf, sendOk } from "../../http";
import { orderVisibilitySql, requireOrder } from "../../lib/access";
import { loadOrderAxes, type OrderAxes } from "../../lib/axes";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { nextChildCode, nextCode } from "../../lib/ledger";
import { actorCanDecide, createApprovalRequest, decideApproval, expirePendingFor, type ApprovalRow } from "../../lib/approvals";
import {
  ADJ_KIND_LABEL, ADJ_STATUS, adjustmentHash, adjustmentPlan, applyTotals, assertReady, checkReadiness, confirmSegregation, dmy, lineContent, loadLines, loadOrderRow, normalizeOrder,
  orderSnapshot, qOf, quoteProblem, recalc, registerG1ApprovalHandlers, vnd, type LineRow, type OppRow, type OrderRow, type ProposalItem
} from "./g1-service";

// ---------------------------------------------------------------- Schema

const zCsv = z.string().max(400).optional();
const zListQuery = z.object({
  q: z.string().max(200).optional(),
  status: zCsv,
  contract_status: zCsv,
  payment_status: zCsv,
  fulfillment_status: zCsv,
  overdue: z.enum(["1", "0", "true", "false"]).optional(),
  legal_entity: z.string().max(80).optional(),
  owner: z.string().max(80).optional(),
  dataset: zCsv,
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  as_of: zDate.optional()
});

const zQty = z.string().trim().regex(/^\d{1,10}(\.\d{1,4})?$/, "Số lượng dạng số thập phân, tối đa 4 chữ số lẻ");
const zRate = z.string().trim().regex(/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/, "Thuế suất dạng tỉ lệ 0..1 (ví dụ 0.1 = 10%)");
const zNonNegMoney = zMoney.refine((v) => !v.startsWith("-"), "Số tiền không được âm");
const zEntitlement = z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]));
const zLine = z.strictObject({
  seq: z.number().int().min(1).max(999).optional(),
  product_id: z.string().max(80).nullable().optional(),
  sku: z.string().trim().min(1, "Nhập SKU").max(60),
  name: z.string().trim().min(1, "Nhập tên tại giao dịch").max(300),
  description: z.string().max(2000).nullable().optional(),
  quantity: zQty,
  unit: z.string().trim().min(1, "Nhập đơn vị").max(30),
  unit_price: zNonNegMoney,
  line_discount: zNonNegMoney.optional(),
  tax_state: z.enum(["configured", "exempt", "unknown"]).optional(),
  tax_rate: zRate.nullable().optional(),
  entitlement: zEntitlement.optional()
});
const zEmail = z.string().trim().email("Email chưa đúng định dạng").max(200);
const zProposal = z.strictObject({ installments: z.array(z.strictObject({ seq: z.number().int().min(1).max(99).optional(), label: z.string().trim().min(1).max(120), due_date: zDate.nullable(), amount: zPositiveMoney })).min(1).max(24) });

// ---------------------------------------------------------------- Tiện ích

const ORDER_SORTS = ["code", "customer", "obligation", "net_allocated", "receivable", "overdue", "created_at", "confirmed_at", "status", "total"] as const;
const MONEY_SORTS = new Set(["obligation", "net_allocated", "receivable", "overdue", "total"]);

function csv(v: string | undefined): string[] {
  return (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

function emitOrder(ctx: Ctx, id: string) {
  ctx.emit({ to: "tenant", type: "order.updated", data: { id } });
}

/** Cơ hội CRM đọc được: Sales của mình; trưởng nhóm theo đội; vai trò phạm vi pháp nhân theo pháp nhân; vận hành/kỹ thuật không. */
function oppVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (!ctx.has("order.read") || ctx.scope === "none" || ctx.scope === "handoff") return "false";
  params.push(ctx.legalEntityIds);
  const le = `${alias}.legal_entity_id = ANY($${params.length})`;
  if (ctx.scope === "legal_entity") return le;
  params.push(ctx.member.id);
  const me = params.length;
  if (ctx.scope === "own") return `(${le} AND ${alias}.owner_member_id = $${me})`;
  params.push(ctx.teamIds);
  return `(${le} AND (${alias}.owner_member_id = $${me} OR ${alias}.owner_member_id IN (SELECT id FROM members WHERE team_id = ANY($${params.length}))))`;
}

function asOfCond(params: unknown[], asOf: string, tz: string): string {
  params.push(asOf);
  const a = params.length;
  params.push(tz);
  const z_ = params.length;
  return `((o.status IN ('confirmed','closed') AND (o.confirmed_at AT TIME ZONE $${z_}::text)::date <= $${a}::date) OR (o.status NOT IN ('confirmed','closed') AND (o.created_at AT TIME ZONE $${z_}::text)::date <= $${a}::date))`;
}

/** Bốn trục qua lib/axes.ts (nguồn dùng chung). */
async function axesFor(ctx: Ctx, ids: string[], asOf: string): Promise<Map<string, OrderAxes>> {
  return ctx.tx((tq) => loadOrderAxes(tq, ids, asOf));
}

function labelOf(map: Record<string, { label: string }>, v: string | null | undefined): string | null {
  return v ? map[v]?.label ?? v : null;
}

// ---------------------------------------------------------------- Danh sách

interface ListRow {
  id: string;
  code: string;
  status: string;
  version: number;
  legal_entity_id: string;
  le_code: string;
  le_name: string;
  customer_id: string;
  customer_code: string;
  display_name: string;
  owner_member_id: string | null;
  currency: string;
  dataset: string;
  total: string | null;
  tax_complete: boolean;
  created_at: unknown;
  confirmed_at: unknown;
  updated_at: unknown;
  opportunity_ref: string | null;
  quote_ref: string | null;
  quote_version: number | null;
}

function listItem(r: ListRow, ax: OrderAxes, owner: unknown) {
  const L = ax.money.ledger;
  const confirmed = ["confirmed", "closed"].includes(r.status);
  return {
    id: r.id,
    code: r.code,
    status: r.status,
    status_label: labelOf(ORDER_STATUS, r.status),
    version: Number(r.version),
    customer: { id: r.customer_id, code: r.customer_code, display_name: r.display_name },
    legal_entity: { id: r.legal_entity_id, code: r.le_code, short_name: r.le_name },
    owner,
    currency: r.currency,
    dataset: r.dataset,
    total: money(r.total),
    tax_complete: r.tax_complete,
    // Nghĩa vụ chỉ có sau xác nhận; nháp hiển thị "Chưa xác nhận" (null), không thay bằng 0
    obligation: confirmed ? L.obligation : null,
    original: confirmed ? L.original : null,
    adjustments_down: L.adjustments_down,
    adjustments_up: L.adjustments_up,
    gross_allocated: L.gross_allocated,
    refunded: L.refunded,
    net_allocated: L.net_allocated,
    receivable: confirmed ? L.receivable : null,
    credit: L.credit,
    overdue: ax.money.overdue,
    not_due: ax.money.not_due,
    no_due: ax.money.no_due,
    next_due: ax.money.next_due,
    contract_status: ax.contract_status,
    contract_status_label: labelOf(CONTRACT_STATUS, ax.contract_status),
    effective_status: ax.effective_status,
    contract: ax.contract ? { id: ax.contract.id, code: ax.contract.code, version: ax.contract.version } : null,
    payment_status: ax.payment_status,
    payment_status_label: labelOf(PAYMENT_STATUS, ax.payment_status),
    fulfillment_status: ax.fulfillment_status,
    fulfillment_status_label: labelOf(FULFILLMENT_STATUS, ax.fulfillment_status),
    opportunity_ref: r.opportunity_ref,
    quote_ref: r.quote_ref,
    quote_version: r.quote_version,
    created_at: iso(r.created_at),
    confirmed_at: iso(r.confirmed_at),
    updated_at: iso(r.updated_at)
  };
}

type ListItem = ReturnType<typeof listItem>;

function sumTotals(items: ListItem[]) {
  const s = (f: (i: ListItem) => string | null) => dstr(dsum(items.map((i) => f(i) ?? "0")));
  return {
    count: items.length,
    confirmed_count: items.filter((i) => i.obligation !== null).length,
    original: s((i) => i.original),
    adjustments_down: s((i) => i.adjustments_down),
    adjustments_up: s((i) => i.adjustments_up),
    obligation: s((i) => i.obligation),
    gross_allocated: s((i) => i.gross_allocated),
    refunded: s((i) => i.refunded),
    net_allocated: s((i) => i.net_allocated),
    receivable: s((i) => i.receivable),
    credit: s((i) => i.credit),
    overdue: s((i) => i.overdue),
    not_due: s((i) => i.not_due),
    no_due: s((i) => i.no_due),
    draft_total: s((i) => (i.obligation === null && i.status !== "cancelled" ? i.total : null)),
    draft_total_unknown: items.filter((i) => i.obligation === null && i.status !== "cancelled" && i.total === null).length
  };
}

// ---------------------------------------------------------------- Chi tiết

async function orderDetail(ctx: Ctx, idOrCode: string) {
  const liteRow = await requireOrder(ctx, idOrCode, "read");
  const o = normalizeOrder((await ctx.q<OrderRow>("SELECT * FROM orders WHERE id = $1", [liteRow.id]))[0]);
  const q = qOf(ctx);
  const lines = await loadLines(q, o.id);
  const today = ctx.today();
  const [customer] = await ctx.q("SELECT id, code, kind, legal_name, display_name, tax_code, crm_version, synced_at FROM customers WHERE id = $1", [o.customer_id]);
  const [le] = await ctx.q("SELECT id, code, name, short_name, currency FROM legal_entities WHERE id = $1", [o.legal_entity_id]);
  const axes = (await axesFor(ctx, [o.id], today)).get(o.id)!;
  const L = axes.money.ledger;
  const redacted: string[] = [];

  // Nguồn CRM + log nhận (AC01)
  const opp = o.source_system === "crm" && o.opportunity_ref ? (await ctx.q<OppRow>("SELECT * FROM crm_opportunities WHERE opportunity_id = $1 ORDER BY received_at", [o.opportunity_ref])) : [];
  const occ = o.source_key.split(":").pop();
  const srcOpp = opp.find((x) => x.won_occurrence_id === occ) ?? null;
  const sourceReceipts = await ctx.q("SELECT id, outcome, payload_hash, received_by, received_at FROM order_source_receipts WHERE order_id = $1 ORDER BY received_at", [o.id]);

  const adjustments = await ctx.q<any>(
    `SELECT a.*, c.code AS amendment_code, c.legal_status AS amendment_status, ap.code AS approval_code, ap.state AS approval_state
     FROM order_adjustments a LEFT JOIN contracts c ON c.id = a.amendment_contract_id LEFT JOIN approval_requests ap ON ap.id = a.approval_id
     WHERE a.order_id = $1 ORDER BY a.created_at`, [o.id]
  );
  const versions = await ctx.q<any>("SELECT id, version, kind, snapshot, content_hash, reason, created_by, created_at FROM order_versions WHERE order_id = $1 ORDER BY version, created_at", [o.id]);
  const approvals = await ctx.q<ApprovalRow & { created_at: unknown; decided_at: unknown; decided_by: string | null }>("SELECT * FROM approval_requests WHERE order_id = $1 AND object_type IN ('order_confirm','order_adjustment') ORDER BY created_at DESC", [o.id]);

  const canMoneyDetail = ctx.has("receipt.read") || ctx.has("refund.request") || ctx.has("refund.execute");
  const refunds = canMoneyDetail
    ? await ctx.q<any>("SELECT r.id, r.code, r.amount, r.status, r.reason, r.reduce_obligation, r.adjustment_id, r.completed_at, rc.code AS receipt_code FROM refund_requests r LEFT JOIN receipts rc ON rc.id = r.receipt_id WHERE r.order_id = $1 ORDER BY r.created_at", [o.id])
    : (redacted.push("refunds"), []);
  const allocations = canMoneyDetail
    ? await ctx.q<any>("SELECT a.id, a.code, a.amount, a.entry_type, a.status, a.effective_date::text, rc.code AS receipt_code FROM allocations a LEFT JOIN receipts rc ON rc.id = a.receipt_id WHERE a.order_id = $1 ORDER BY a.effective_date, a.created_at", [o.id])
    : (redacted.push("allocations"), []);
  const paymentRequests = ctx.has("payment_request.create") || ctx.has("receipt.read") || ctx.has("ar.read")
    ? await ctx.q<any>("SELECT id, code, amount, currency, status, reference, expires_at, installment_ids, created_at FROM payment_requests WHERE order_id = $1 ORDER BY created_at", [o.id])
    : (redacted.push("payment_requests"), []);
  const contracts = ctx.has("contract.read")
    ? await ctx.q<any>(
        `SELECT c.id, c.code, c.kind, c.title, c.legal_status, c.effective_status, c.effective_from::text, c.parent_contract_id, v.version, v.status AS version_status, v.content_hash, sv.version AS signed_version
         FROM contract_orders co JOIN contracts c ON c.id = co.contract_id LEFT JOIN contract_versions v ON v.id = c.current_version_id LEFT JOIN contract_versions sv ON sv.id = c.signed_version_id
         WHERE co.order_id = $1 ORDER BY (c.kind = 'contract') DESC, c.created_at`, [o.id])
    : (redacted.push("contracts"), []);

  // Timeline: audit của đơn và đối tượng con trong quyền
  const childIds = [
    o.id,
    ...adjustments.map((a) => a.id),
    ...approvals.map((a) => a.id),
    ...versions.map((v) => v.id),
    ...(axes.money.schedule_version_id ? [axes.money.schedule_version_id] : []),
    ...paymentRequests.map((p) => p.id),
    ...(axes.fulfillment ? [axes.fulfillment.id] : []),
    ...(canMoneyDetail ? [...allocations.map((a) => a.id), ...refunds.map((r) => r.id)] : []),
    ...contracts.map((c) => c.id)
  ];
  const sched = await ctx.q<{ id: string }>("SELECT id FROM payment_schedule_versions WHERE order_id = $1", [o.id]);
  childIds.push(...sched.map((s) => s.id));
  const timeline = await ctx.q<any>("SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, outcome, occurred_at FROM audit_events WHERE object_id = ANY($1) ORDER BY occurred_at DESC LIMIT 120", [[...new Set(childIds)]]);

  const people = await membersLite(ctx, [o.owner_member_id, o.created_by, o.confirmed_by, ...adjustments.map((a) => a.requested_by), ...versions.map((v) => v.created_by), ...approvals.flatMap((a) => [a.requested_by, a.decided_by]), ...sourceReceipts.map((r: any) => r.received_by)]);
  const pendingConfirm = approvals.find((a) => a.object_type === "order_confirm" && a.state === "pending") ?? null;
  const approvalsOut = await Promise.all(approvals.map(async (a) => {
    const right = a.state === "pending" ? await actorCanDecide(ctx, { ...a, amount: money(a.amount) }) : null;
    return { id: a.id, code: a.code, object_type: a.object_type, object_id: a.object_id, object_code: a.object_code, object_version: Number(a.object_version), content_hash: a.content_hash, title: a.title, amount: money(a.amount), state: a.state, state_label: APPROVAL_STATUS[a.state]?.label ?? a.state, version: Number(a.version), requested_by: lite(people, a.requested_by), decided_by: lite(people, a.decided_by), created_at: iso(a.created_at), decided_at: iso(a.decided_at), due_at: iso(a.due_at), can_decide: right?.ok ?? false, cannot_decide_reason: right ? right.reason : "Đã có quyết định" };
  }));

  const t = recalc(o.currency, lines, o.order_discount);
  const readiness = o.status === "draft" || o.status === "pending_approval" ? await checkReadiness(q, o, lines, today) : null;

  // Quyền thao tác (UI ẩn/khoá nút; server vẫn kiểm tra lại)
  const editScope = ctx.scope !== "handoff" && ctx.scope !== "none";
  const seg = confirmSegregation(o, ctx.member.id);
  const hasMoney = allocations.some((a) => a.status !== "rejected") || refunds.length > 0 || L.gross_allocated !== "0";
  const pendingAdj = adjustments.find((a) => a.status === "pending_approval");
  const deny = (cond: boolean, reason: string) => (cond ? null : reason);
  const actions = {
    edit: deny(o.status === "draft", "Chỉ sửa trực tiếp đơn nháp; đơn đã gửi duyệt/xác nhận dùng yêu cầu điều chỉnh") ?? deny(ctx.has("order.edit_draft") && editScope, "Bạn không có quyền sửa đơn nháp"),
    set_tax: deny(o.status === "draft", "Chỉ xác định thuế trên đơn nháp") ?? deny(ctx.has("invoice.manage"), "Thuế do kế toán xác định"),
    submit: deny(o.status === "draft", "Chỉ gửi duyệt đơn nháp") ?? deny(ctx.has("order.submit") && editScope, "Bạn không có quyền gửi duyệt đơn") ?? (readiness && !readiness.ok ? `Chưa đủ điều kiện: ${readiness.issues.map((i) => i.label).join(", ")}` : null),
    confirm: deny(o.status === "pending_approval", o.status === "draft" ? "Đơn cần gửi duyệt trước khi xác nhận" : "Đơn không ở trạng thái chờ duyệt") ?? deny(ctx.has("order.confirm"), "Bạn không có quyền xác nhận đơn") ?? seg ?? deny(Boolean(pendingConfirm), "Không có yêu cầu duyệt đang chờ; gửi duyệt lại") ?? (pendingConfirm ? approvalsOut.find((a) => a.id === pendingConfirm.id)?.cannot_decide_reason ?? null : null) ?? (readiness && !readiness.ok ? `Chưa đủ điều kiện: ${readiness.issues.map((i) => i.label).join(", ")}` : null),
    adjust: deny(o.status === "confirmed", "Chỉ điều chỉnh đơn đã xác nhận") ?? deny(ctx.has("order.adjust.request") && editScope, "Bạn không có quyền đề nghị điều chỉnh") ?? (pendingAdj ? `Đang có ${pendingAdj.code} chờ duyệt` : null),
    cancel: deny(["draft", "pending_approval", "confirmed"].includes(o.status), "Đơn đã đóng hoặc đã huỷ") ?? deny(editScope && (o.status === "confirmed" ? ctx.has("order.confirm") : ctx.has("order.cancel.request")), o.status === "confirmed" ? "Huỷ đơn đã xác nhận cần quyền xác nhận đơn" : "Bạn không có quyền huỷ đơn") ?? (hasMoney ? "Đơn đã có khoản thu/phân bổ: không huỷ/xoá; dùng điều chỉnh Huỷ phần còn lại" : null)
  };

  const approvedAdj = adjustments.filter((a) => ["approved", "effective"].includes(a.status));
  const explain = {
    formula: "Còn phải thu = Nghĩa vụ hiện tại − Thu ròng phân bổ; Nghĩa vụ hiện tại = Tổng đơn đã xác nhận + điều chỉnh tăng − điều chỉnh giảm; Thu ròng phân bổ = Thu đã phân bổ − Hoàn đã ghi",
    original: L.original,
    adjustments: approvedAdj.map((a) => ({ code: a.code, kind: a.kind, kind_label: ADJ_KIND_LABEL[a.kind] ?? a.kind, delta: money(a.delta), effective_date: dateStr(a.effective_date), amendment_code: a.amendment_code, reason: a.reason })),
    pending_adjustments: adjustments.filter((a) => a.status === "pending_approval").map((a) => ({ code: a.code, delta: money(a.delta) })),
    adjustments_up: L.adjustments_up,
    adjustments_down: L.adjustments_down,
    obligation: L.obligation,
    gross_allocated: L.gross_allocated,
    refunds: refunds.map((r) => ({ code: r.code, amount: money(r.amount), status: r.status, receipt_code: r.receipt_code, reduce_obligation: r.reduce_obligation, linked_adjustment: approvedAdj.find((a) => a.id === r.adjustment_id)?.code ?? null })),
    refunded: L.refunded,
    refunds_hidden: !canMoneyDetail,
    net_allocated: L.net_allocated,
    receivable: L.receivable,
    credit: L.credit,
    // AC26: nếu chỉ hoàn mà không giảm nghĩa vụ (bỏ qua điều chỉnh giảm) thì còn phải thu bao nhiêu
    without_adjustment_receivable: ["confirmed", "closed"].includes(o.status) ? dstr(D(L.original).plus(D(L.adjustments_up)).minus(D(L.net_allocated))) : null,
    steps: ["confirmed", "closed"].includes(o.status)
      ? [
          `Nghĩa vụ gốc ${vnd(L.original)}${D(L.adjustments_down).gt(0) ? ` − điều chỉnh giảm ${vnd(L.adjustments_down)}` : ""}${D(L.adjustments_up).gt(0) ? ` + điều chỉnh tăng ${vnd(L.adjustments_up)}` : ""} = nghĩa vụ hiện tại ${vnd(L.obligation)}`,
          `Thu đã phân bổ ${vnd(L.gross_allocated)}${D(L.refunded).gt(0) ? ` − hoàn đã ghi ${vnd(L.refunded)}` : ""} = thu ròng phân bổ ${vnd(L.net_allocated)}`,
          `Còn phải thu = ${vnd(L.obligation)} − ${vnd(L.net_allocated)} = ${vnd(L.receivable)}${D(L.credit).gt(0) ? `; dư có ${vnd(L.credit)}` : ""}`,
          ...(D(L.refunded).gt(0) && D(L.adjustments_down).gt(0) ? [`Nếu chỉ hoàn mà không giảm nghĩa vụ: ${vnd(dstr(D(L.original).plus(D(L.adjustments_up))))} − ${vnd(L.net_allocated)} = ${vnd(dstr(D(L.original).plus(D(L.adjustments_up)).minus(D(L.net_allocated))))} còn phải thu`] : [])
        ]
      : ["Đơn chưa xác nhận: chưa phát sinh nghĩa vụ thanh toán"],
    note: "Hoàn tiền và giảm nghĩa vụ là hai nghiệp vụ riêng: hoàn làm giảm thu ròng của đơn; giảm nghĩa vụ là điều chỉnh đơn có duyệt. Tiền chưa phân bổ không tự giảm nợ đơn."
  };

  const data = {
    id: o.id,
    code: o.code,
    status: o.status,
    status_label: labelOf(ORDER_STATUS, o.status),
    version: o.version,
    legal_entity: le ?? { id: o.legal_entity_id },
    customer: customer ? { ...customer, synced_at: iso(customer.synced_at) } : { id: o.customer_id },
    buyer: o.buyer_snapshot,
    payer: o.payer_snapshot,
    currency: o.currency,
    channel: o.channel,
    owner: lite(people, o.owner_member_id),
    created_by: lite(people, o.created_by),
    created_at: iso(o.created_at),
    updated_at: iso(o.updated_at),
    confirmed_at: iso(o.confirmed_at),
    confirmed_by: lite(people, o.confirmed_by),
    confirmed_version: o.confirmed_version,
    confirmed_hash: o.confirmed_hash,
    cancelled_at: iso(o.cancelled_at),
    cancel_reason: o.cancel_reason,
    notes: o.notes,
    dataset: o.dataset,
    is_demo: o.is_demo,
    contract_required: o.contract_required,
    fulfillment_gate: o.fulfillment_gate,
    partner_ref: o.partner_ref ?? null,
    source: {
      system: o.source_system,
      source_key: o.source_key,
      opportunity_ref: o.opportunity_ref,
      quote_ref: o.quote_ref,
      quote_version: o.quote_version,
      quote_hash: o.quote_hash,
      opportunity: srcOpp ? { id: srcOpp.id, title: srcOpp.title, stage: srcOpp.stage, won_at: iso(srcOpp.won_at), won_occurrence_id: srcOpp.won_occurrence_id, quote_status: srcOpp.quote_status, quote_valid_until: dateStr(srcOpp.quote_valid_until), crm_version: srcOpp.crm_version, received_at: iso(srcOpp.received_at) } : null,
      other_occurrences: opp.filter((x) => x.won_occurrence_id !== occ).map((x) => ({ id: x.id, won_occurrence_id: x.won_occurrence_id, quote_code: x.quote_code, quote_version: x.quote_version, won_at: iso(x.won_at) })),
      receipts: sourceReceipts.map((r: any) => ({ id: r.id, outcome: r.outcome, payload_hash: r.payload_hash, received_by: lite(people, r.received_by) ?? (r.received_by ? { id: r.received_by, display_name: "Hệ thống CRM", full_name: "Hệ thống CRM" } : null), received_at: iso(r.received_at) }))
    },
    lines: lines.map((l) => ({ ...lineContent(l), id: l.id, tax_label: l.tax_state === "unknown" ? "Cần kế toán xác định" : l.tax_state === "exempt" ? "Không chịu thuế" : `${D(l.tax_rate ?? 0).mul(100).toFixed()}%` })),
    totals: { order_discount: o.order_discount, subtotal_gross: t.subtotal_gross, discount_total: o.discount_total, subtotal: o.subtotal, tax_total: o.tax_total, fees_total: o.fees_total, total: o.total, tax_complete: o.tax_complete, reconciled: t.total === null || (o.total !== null && D(o.total).eq(D(t.total))), blockers: t.blockers },
    axes: {
      status: o.status,
      contract_status: axes.contract_status,
      effective_status: axes.effective_status,
      payment_status: axes.payment_status,
      fulfillment_status: axes.fulfillment_status,
      contract: axes.contract,
      fulfillment: axes.fulfillment,
      gates: axes.gates,
      eligible: axes.eligible,
      labels: { status: labelOf(ORDER_STATUS, o.status), contract: labelOf(CONTRACT_STATUS, axes.contract_status), effective: labelOf(EFFECTIVE_STATUS, axes.effective_status), payment: labelOf(PAYMENT_STATUS, axes.payment_status), fulfillment: labelOf(FULFILLMENT_STATUS, axes.fulfillment_status) }
    },
    money: {
      as_of: today,
      ledger: L,
      confirmed_received: L.gross_allocated,
      schedule_version_id: axes.money.schedule_version_id,
      schedule_version: axes.money.schedule_version,
      installments: axes.money.installments,
      overdue: axes.money.overdue,
      not_due: axes.money.not_due,
      no_due: axes.money.no_due,
      next_due: axes.money.next_due,
      aging: axes.money.aging
    },
    explain,
    readiness,
    contracts: contracts.map((c) => ({ ...c, version: c.version === null ? null : Number(c.version), signed_version: c.signed_version === null ? null : Number(c.signed_version), legal_status_label: labelOf(CONTRACT_STATUS, c.version_status ?? c.legal_status), effective_status_label: labelOf(EFFECTIVE_STATUS, c.effective_status) })),
    adjustments: adjustments.map((a) => ({ id: a.id, code: a.code, kind: a.kind, kind_label: ADJ_KIND_LABEL[a.kind] ?? a.kind, base_version: Number(a.base_version), delta: money(a.delta), reason: a.reason, amendment_contract_id: a.amendment_contract_id, amendment_code: a.amendment_code, amendment_status: a.amendment_status, schedule_proposal: a.schedule_proposal, impact: a.impact, status: a.status, status_label: ADJ_STATUS[a.status]?.label ?? a.status, status_tone: ADJ_STATUS[a.status]?.tone ?? "neutral", approval_id: a.approval_id, approval_code: a.approval_code, approval_state: a.approval_state, requested_by: lite(people, a.requested_by), effective_date: dateStr(a.effective_date), created_at: iso(a.created_at), decided_at: iso(a.decided_at) })),
    refunds: refunds.map((r) => ({ id: r.id, code: r.code, amount: money(r.amount), status: r.status, reason: r.reason, reduce_obligation: r.reduce_obligation, receipt_code: r.receipt_code, completed_at: iso(r.completed_at) })),
    allocations: allocations.map((a) => ({ id: a.id, code: a.code, amount: money(a.amount), entry_type: a.entry_type, status: a.status, effective_date: dateStr(a.effective_date), receipt_code: a.receipt_code })),
    payment_requests: paymentRequests.map((p) => ({ id: p.id, code: p.code, amount: money(p.amount), currency: p.currency, status: p.status, reference: p.reference, expires_at: iso(p.expires_at), installment_ids: p.installment_ids, created_at: iso(p.created_at) })),
    versions: versions.map((v) => ({ id: v.id, version: Number(v.version), kind: v.kind, content_hash: v.content_hash, reason: v.reason, created_by: lite(people, v.created_by), created_at: iso(v.created_at), snapshot: v.snapshot })),
    approvals: approvalsOut,
    pending_confirm: pendingConfirm ? approvalsOut.find((a) => a.id === pendingConfirm.id) ?? null : null,
    timeline: timeline.map((e) => ({ id: e.id, at: iso(e.occurred_at), actor: e.actor_name ?? e.actor_id, actor_type: e.actor_type, action: e.action, object_type: e.object_type, object_id: e.object_id, summary: e.summary, reason: e.reason, outcome: e.outcome })),
    actions
  };
  return { data, redacted, version: o.version };
}

// ---------------------------------------------------------------- Đăng ký route

/**
 * Tạo đơn NHÁP từ cơ hội CRM đã thắng (AC01, AC02). Dùng chung cho POST /orders/from-opportunity và cầu nối TAKI ONE
 * (sự kiện opportunity.won). Cùng source key → trả cùng đơn (replayed), không tạo trùng.
 */
/** Mã giới thiệu đối tác (coupon/mã link của hệ Đối tác), tuỳ chọn; phát trong sự kiện order.confirmed của cầu nối TAKI ONE. */
export const zPartnerRef = z.string().trim().min(2, "Mã giới thiệu tối thiểu 2 ký tự").max(60).regex(/^[A-Za-z0-9._-]+$/, "Mã chỉ gồm chữ, số, dấu chấm, gạch dưới, gạch ngang");

export async function createOrderFromOpportunity(ctx: Ctx, body: { opportunity_id: string; accepted_quote_version: number; customer_id: string; won_occurrence_id?: string; force_new_transaction?: boolean; reason?: string; partner_ref?: string | null }): Promise<{ status: number; body: any }> {
  const params: unknown[] = [body.opportunity_id];
  const vis = oppVisibilitySql(ctx, "co", params);
  const cands = await ctx.q<OppRow>(`SELECT co.* FROM crm_opportunities co WHERE (co.id = $1 OR co.opportunity_id = $1) AND ${vis} ORDER BY co.received_at DESC`, params);
  if (!cands.length) throw new DomainError("NOT_FOUND", "Không tìm thấy cơ hội trong phạm vi của bạn");
  let opp: OppRow | undefined;
  if (body.won_occurrence_id) {
    opp = cands.find((c) => c.won_occurrence_id === body.won_occurrence_id);
    if (!opp) throw new DomainError("VALIDATION_FAILED", `CRM không có lần thắng ${body.won_occurrence_id} của ${cands[0].opportunity_id}`, { fieldErrors: { won_occurrence_id: `Lần thắng hiện có: ${cands.map((c) => c.won_occurrence_id ?? "chưa thắng").join(", ")}` } });
  } else opp = cands.find((c) => c.id === body.opportunity_id) ?? cands[0];
  if (opp.customer_id !== body.customer_id) throw new DomainError("VALIDATION_FAILED", "Khách hàng không khớp cơ hội CRM", { fieldErrors: { customer_id: `Cơ hội ${opp.opportunity_id} thuộc khách ${opp.customer_id}` } });
  if (!ctx.inLegalEntity(opp.legal_entity_id)) throw new DomainError("NOT_FOUND");
  const sourceKey = `${ctx.tenant.id}:crm:${opp.opportunity_id}:${opp.won_occurrence_id}`;
  const payloadHash = contentHash({ opportunity: opp.id, quote: opp.quote_code, quote_version: body.accepted_quote_version, quote_hash: opp.quote_hash, customer: body.customer_id });
  const now = ctx.nowIso();

  // AC01: cùng source key → trả CÙNG đơn, giữ log nhận lặp
  const existing = (await ctx.q<{ id: string; code: string; status: string; version: number; quote_version: number | null }>("SELECT id, code, status, version, quote_version FROM orders WHERE source_key = $1", [sourceKey]))[0];
  if (existing) {
    const sameVersion = existing.quote_version === null || Number(existing.quote_version) === body.accepted_quote_version;
    await ctx.tx(async (q) => {
      await q.query("INSERT INTO order_source_receipts (id, tenant_id, source_key, order_id, payload_hash, outcome, received_by, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("osr"), ctx.tenant.id, sourceKey, existing.id, payloadHash, sameVersion ? "replayed" : "conflict", ctx.member.id, now]);
      await ctx.audit(q, { action: sameVersion ? "order.source_replayed" : "order.source_conflict", object_type: "order", object_id: existing.id, summary: sameVersion ? `Nhận lại ${opp!.opportunity_id} (${opp!.won_occurrence_id}): trả cùng đơn ${existing.code}, không tạo trùng` : `Nhận ${opp!.opportunity_id} với báo giá v${body.accepted_quote_version} khác bản đã tạo đơn ${existing.code} (v${existing.quote_version})` });
    });
    if (!sameVersion) throw new DomainError("CONFLICT", `Cơ hội ${opp.opportunity_id} đã tạo đơn ${existing.code} từ báo giá v${existing.quote_version}; không tạo đơn thứ hai cho cùng lần thắng`, { context: { existing_order: { id: existing.id, code: existing.code, status: existing.status } } });
    return { status: 200, body: { data: { order_id: existing.id, id: existing.id, code: existing.code, status: existing.status, version: Number(existing.version), replayed: true, source_key: sourceKey }, meta: ctx.meta({ version: Number(existing.version) }) } };
  }

  // Mở lại rồi chốt lại: đã có đơn của lần thắng trước → người dùng chọn điều chỉnh hay giao dịch mới
  const prior = await ctx.q<{ id: string; code: string; status: string; source_key: string }>("SELECT id, code, status, source_key FROM orders WHERE source_system = 'crm' AND opportunity_ref = $1 AND status <> 'cancelled' ORDER BY created_at", [opp.opportunity_id]);
  if (prior.length && !body.force_new_transaction) {
    await ctx.tx(async (q) => {
      await q.query("INSERT INTO order_source_receipts (id, tenant_id, source_key, order_id, payload_hash, outcome, received_by, received_at) VALUES ($1,$2,$3,$4,$5,'conflict',$6,$7)", [newId("osr"), ctx.tenant.id, sourceKey, prior[prior.length - 1].id, payloadHash, ctx.member.id, now]);
    });
    throw new DomainError("CONFLICT", `Cơ hội ${opp.opportunity_id} được mở lại và chốt lại (lần thắng ${opp.won_occurrence_id}) nhưng đã có đơn ${prior.map((p) => p.code).join(", ")}. Chọn điều chỉnh đơn hiện có hoặc tạo giao dịch mới (force_new_transaction + lý do).`, { context: { existing_orders: prior.map((p) => ({ id: p.id, code: p.code, status: p.status })), options: ["adjust_existing", "new_transaction"], won_occurrence_id: opp.won_occurrence_id } });
  }
  if (prior.length && body.force_new_transaction && (body.reason ?? "").trim().length < 5) throw new DomainError("VALIDATION_FAILED", "Tạo giao dịch mới cho cơ hội đã có đơn cần ghi lý do", { fieldErrors: { reason: "Cần ghi lý do tối thiểu 5 ký tự" } });

  // AC02: chỉ nhận snapshot báo giá đã chấp nhận, còn hiệu lực, đúng phiên bản
  const problem = quoteProblem(opp, body.accepted_quote_version, ctx.today());
  if (problem) throw new DomainError("QUOTE_NOT_ACCEPTED", problem.message, { context: problem.context });

  const snap = opp.quote_snapshot;
  const productIds = snap.lines.map((l: any) => l.product_id).filter(Boolean);
  const products = productIds.length ? await ctx.q<{ id: string; version: number }>("SELECT id, version FROM products WHERE id = ANY($1)", [productIds]) : [];
  const t = calculateOrder({ currency: snap.currency, lines: snap.lines.map((l: any, i: number) => ({ key: String(i + 1), quantity: l.quantity, unit_price: l.unit_price, line_discount: l.line_discount ?? "0", tax_state: l.tax_state, tax_rate: l.tax_rate })), order_discount: snap.order_discount });
  const bad = t.blockers.filter((b) => b.code !== "TAX_NOT_CONFIGURED");
  if (bad.length) throw new DomainError("VALIDATION_FAILED", `Snapshot báo giá không hợp lệ: ${bad.map((b) => b.message).join("; ")}`);
  const [cus] = await ctx.q<any>("SELECT * FROM customers WHERE id = $1", [opp.customer_id]);
  const [contact] = await ctx.q<any>("SELECT full_name, title, email FROM customer_contacts WHERE customer_id = $1 AND 'buyer' = ANY(roles) ORDER BY authority_verified DESC, created_at LIMIT 1", [opp.customer_id]);
  const [owner] = opp.owner_member_id ? await ctx.q<{ team_id: string | null }>("SELECT team_id FROM members WHERE id = $1", [opp.owner_member_id]) : [];
  const buyer = { customer_id: cus.id, legal_name: cus.legal_name, display_name: cus.display_name, tax_code: cus.tax_code, address: cus.address, contract_email: cus.contract_email, invoice_email: cus.billing_email, contact_name: contact?.full_name ?? null, contact_title: contact?.title ?? null, contact_email: contact?.email ?? null, crm_version: cus.crm_version };
  const id = newId("ord");
  const b2b = cus.kind === "b2b";
  const out = await ctx.tx(async (q) => {
    const code = await nextCode(q, ctx.tenant.id, opp!.legal_entity_id, "order", "DH-");
    await q.query(
      `INSERT INTO orders (id, tenant_id, legal_entity_id, code, customer_id, buyer_snapshot, payer_snapshot, source_system, source_key, opportunity_ref, quote_ref, quote_version, quote_hash, currency, channel, owner_member_id, team_id, status, version, contract_required, fulfillment_gate,
         subtotal, discount_total, order_discount, tax_total, fees_total, total, tax_complete, notes, dataset, is_demo, search_text, created_by, created_at, updated_at, partner_ref)
       VALUES ($1,$2,$3,$4,$5,$6,NULL,'crm',$7,$8,$9,$10,$11,$12,$13,$14,$15,'draft',1,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,'LIVE',$26,$27,$28,$29,$29,$30)`,
      [id, ctx.tenant.id, opp!.legal_entity_id, code, cus.id, JSON.stringify(buyer), sourceKey, opp!.opportunity_id, opp!.quote_code, Number(opp!.quote_version), opp!.quote_hash, snap.currency, b2b ? "b2b" : "b2c", opp!.owner_member_id, owner?.team_id ?? null, b2b, JSON.stringify({ require_contract_signed: b2b, min_paid_amount: null }),
        t.subtotal, t.discount_total, dstr(D(snap.order_discount ?? "0")), t.tax_total, t.fees_total, t.total, t.tax_complete, prior.length ? `Giao dịch mới cho ${opp!.opportunity_id} (lần thắng ${opp!.won_occurrence_id}): ${body.reason}` : null, ctx.isDemoTenant,
        fold(`${code} ${cus.display_name} ${cus.legal_name} ${opp!.opportunity_id} ${opp!.quote_code}`), ctx.member.id, now, body.partner_ref ?? null]
    );
    for (const [i, l] of snap.lines.entries()) {
      const r = t.lines[i];
      await q.query(
        "INSERT INTO order_lines (id, tenant_id, order_id, seq, product_id, product_version, sku, name, description, quantity, unit, unit_price, line_discount, order_discount_share, net, tax_state, tax_rate, tax_amount, total, entitlement) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)",
        [newId("ol"), ctx.tenant.id, id, i + 1, l.product_id ?? null, l.product_version ?? products.find((p) => p.id === l.product_id)?.version ?? null, l.sku, l.name, l.description ?? null, l.quantity, l.unit, l.unit_price, l.line_discount ?? "0", r.order_discount_share, r.net, l.tax_state, l.tax_state === "configured" ? l.tax_rate : null, r.tax_amount, r.total, JSON.stringify(l.entitlement ?? {})]
      );
    }
    await q.query("INSERT INTO order_source_receipts (id, tenant_id, source_key, order_id, payload_hash, outcome, received_by, received_at) VALUES ($1,$2,$3,$4,$5,'created',$6,$7)", [newId("osr"), ctx.tenant.id, sourceKey, id, payloadHash, ctx.member.id, now]);
    await ctx.audit(q, { action: "order.created_from_crm", object_type: "order", object_id: id, summary: `Tạo đơn nháp ${code} từ ${opp!.opportunity_id} / ${opp!.quote_code} v${opp!.quote_version}${t.tax_complete ? `, tổng ${vnd(t.total)}` : ", thuế chưa xác định (chỉ lưu nháp)"}${prior.length ? `; giao dịch mới, đã có ${prior.map((p) => p.code).join(", ")}` : ""}`, reason: prior.length ? body.reason ?? null : null, after: { status: "draft", total: t.total, tax_complete: t.tax_complete } });
    await ctx.outbox(q, { aggregate_type: "order", aggregate_id: id, aggregate_version: 1, type: "OrderCreated", payload: { order_id: id, code, version: 1, source_key: sourceKey, quote_ref: opp!.quote_code, quote_version: Number(opp!.quote_version), total: t.total, tax_complete: t.tax_complete } });
    return { code };
  });
  emitOrder(ctx, id);
  return { status: 201, body: { data: { order_id: id, id, code: out.code, status: "draft", version: 1, replayed: false, tax_complete: t.tax_complete, total: t.total, source_key: sourceKey, blockers: t.blockers }, meta: ctx.meta({ version: 1, warnings: t.tax_complete ? [] : ["Thuế chưa được kế toán xác định: đơn chỉ lưu nháp, chưa có tổng thanh toán cuối"] }) } };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  registerG1ApprovalHandlers();

  // ---------------- M03 / M34: danh sách đơn
  app.get("/api/v1/orders", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("order.read");
    const qy = zListQuery.parse(req.query ?? {});
    const asOf = qy.as_of ?? ctx.today();
    const tz = ctx.setting("business_timezone", ctx.tenant.timezone);
    const params: unknown[] = [];
    let where = orderVisibilitySql(ctx, "o", params);
    where += ` AND ${asOfCond(params, asOf, tz)}`;
    const baseParams = [...params];
    const baseWhere = where;
    const statuses = csv(qy.status);
    if (statuses.length) {
      params.push(statuses);
      where += ` AND o.status = ANY($${params.length})`;
    }
    if (qy.legal_entity) {
      params.push(qy.legal_entity);
      where += ` AND (o.legal_entity_id = $${params.length} OR le.code = $${params.length})`;
    }
    if (qy.owner) {
      params.push(qy.owner === "me" ? ctx.member.id : qy.owner);
      where += ` AND o.owner_member_id = $${params.length}`;
    }
    const datasets = csv(qy.dataset);
    if (datasets.length) {
      params.push(datasets);
      where += ` AND o.dataset = ANY($${params.length})`;
    }
    for (const w of fold(qy.q ?? "").split(" ").filter(Boolean).slice(0, 6)) {
      params.push(`%${w.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      where += ` AND o.search_text LIKE $${params.length}`;
    }
    const SELECT = `SELECT o.id, o.code, o.status, o.version, o.legal_entity_id, le.code AS le_code, le.short_name AS le_name, o.customer_id, c.code AS customer_code, c.display_name, o.owner_member_id, o.currency, o.dataset, o.total, o.tax_complete, o.created_at, o.confirmed_at, o.updated_at, o.opportunity_ref, o.quote_ref, o.quote_version
      FROM orders o JOIN customers c ON c.id = o.customer_id JOIN legal_entities le ON le.id = o.legal_entity_id`;
    const rows = await ctx.q<ListRow>(`${SELECT} WHERE ${where}`, params);
    // Danh mục cho bộ lọc: theo phạm vi quyền (không theo bộ lọc đang chọn)
    const facetRows = await ctx.q<{ legal_entity_id: string; le_code: string; le_name: string; owner_member_id: string | null; dataset: string }>(`SELECT DISTINCT o.legal_entity_id, le.code AS le_code, le.short_name AS le_name, o.owner_member_id, o.dataset FROM orders o JOIN legal_entities le ON le.id = o.legal_entity_id WHERE ${baseWhere}`, baseParams);
    const people = await membersLite(ctx, [...rows.map((r) => r.owner_member_id), ...facetRows.map((r) => r.owner_member_id)]);
    const axes = await axesFor(ctx, rows.map((r) => r.id), asOf);
    let items = rows.map((r) => listItem(r, axes.get(r.id)!, lite(people, r.owner_member_id)));
    const cs = csv(qy.contract_status);
    if (cs.length) items = items.filter((i) => cs.includes(i.contract_status));
    const ps = csv(qy.payment_status);
    if (ps.length) items = items.filter((i) => ps.includes(i.payment_status));
    const fs = csv(qy.fulfillment_status);
    if (fs.length) items = items.filter((i) => fs.includes(i.fulfillment_status));
    if (qy.overdue === "1" || qy.overdue === "true") items = items.filter((i) => D(i.overdue).gt(0));
    const sort = (() => {
      const raw = (qy.sort ?? "code").trim();
      const desc = raw.startsWith("-");
      const key = (desc ? raw.slice(1) : raw) as (typeof ORDER_SORTS)[number];
      return ORDER_SORTS.includes(key) ? { key, dir: desc ? -1 : 1 } : { key: "code" as const, dir: 1 };
    })();
    items.sort((a, b) => {
      const k = sort.key;
      const va = k === "customer" ? a.customer.display_name : (a as any)[k];
      const vb = k === "customer" ? b.customer.display_name : (b as any)[k];
      if (va === null || va === undefined) return vb === null || vb === undefined ? a.code.localeCompare(b.code) : 1;
      if (vb === null || vb === undefined) return -1;
      const c = MONEY_SORTS.has(k) ? D(va).cmp(D(vb)) : String(va).localeCompare(String(vb), "vi");
      return c !== 0 ? c * sort.dir : a.code.localeCompare(b.code);
    });
    const currencies = [...new Set(items.map((i) => i.currency))];
    const byCurrency = currencies.map((cur) => ({ currency: cur, ...sumTotals(items.filter((i) => i.currency === cur)) }));
    const datasetsInView = [...new Set(items.map((i) => i.dataset))];
    const filtersKey = contentHash({ m: ctx.member.id, q: qy.q ?? "", status: qy.status ?? "", cs: qy.contract_status ?? "", ps: qy.payment_status ?? "", fs: qy.fulfillment_status ?? "", od: qy.overdue ?? "", le: qy.legal_entity ?? "", ow: qy.owner ?? "", ds: qy.dataset ?? "", sort: qy.sort ?? "", as_of: asOf }).slice(7, 23);
    const { items: pageItems, page } = pageOf(items, qy.cursor, qy.limit ?? 25, `orders:${filtersKey}`);
    const warnings: string[] = [];
    if (currencies.length > 1) warnings.push("Danh sách có nhiều tiền tệ: tổng tách theo từng tiền tệ, không cộng chung");
    if (datasetsInView.length > 1) warnings.push(`Bộ lọc gồm nhiều bộ dữ liệu (${datasetsInView.join(", ")}): dashboard DEMO-A không cộng tình huống riêng hay dữ liệu thật`);
    const leFacet = [...new Map(facetRows.map((r) => [r.legal_entity_id, { id: r.legal_entity_id, code: r.le_code, short_name: r.le_name }])).values()];
    const ownerFacet = [...new Set(facetRows.map((r) => r.owner_member_id).filter(Boolean) as string[])].map((id) => lite(people, id)).filter(Boolean);
    const dsFacet = [...new Set(facetRows.map((r) => r.dataset))].sort();
    return sendOk(
      reply,
      {
        items: pageItems,
        totals: byCurrency.length === 1 ? byCurrency[0] : byCurrency.length === 0 ? { currency: "VND", ...sumTotals([]) } : null,
        totals_by_currency: byCurrency,
        as_of: asOf,
        generated_at: ctx.nowIso(),
        applied: { q: qy.q ?? null, status: statuses, contract_status: cs, payment_status: ps, fulfillment_status: fs, overdue: qy.overdue === "1" || qy.overdue === "true", legal_entity: qy.legal_entity ?? null, owner: qy.owner ?? null, dataset: datasets, sort: `${sort.dir < 0 ? "-" : ""}${sort.key}` },
        filters: { legal_entities: leFacet, owners: ownerFacet, datasets: dsFacet, statuses: Object.entries(ORDER_STATUS).map(([k, v]) => ({ key: k, label: v.label })), contract_statuses: Object.entries(CONTRACT_STATUS).map(([k, v]) => ({ key: k, label: v.label })), payment_statuses: Object.entries(PAYMENT_STATUS).map(([k, v]) => ({ key: k, label: v.label })), fulfillment_statuses: Object.entries(FULFILLMENT_STATUS).map(([k, v]) => ({ key: k, label: v.label })) },
        definitions: { obligation: "Nghĩa vụ hiện tại = tổng đơn đã xác nhận ± điều chỉnh đã duyệt (tính tới ngày chốt)", net_allocated: "Thu ròng phân bổ = thu đã phân bổ − hoàn đã ghi", receivable: "Còn phải thu = max(nghĩa vụ − thu ròng phân bổ, 0)", overdue: "Quá hạn = phần còn lại của các đợt đã qua hạn tại ngày chốt", unallocated: "Tiền chưa phân bổ không trừ nợ đơn" }
      },
      ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete", warnings }),
      { page }
    );
  });

  // ---------------- M04: cơ hội thắng từ CRM mô phỏng (chỉ đọc)
  app.get("/api/v1/crm/opportunities", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("order.read");
    const qy = z.object({ q: z.string().max(200).optional(), stage: z.enum(["won", "all"]).optional(), id: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = oppVisibilitySql(ctx, "co", params);
    if ((qy.stage ?? "won") === "won") where += " AND co.stage = 'won'";
    if (qy.id) {
      params.push(qy.id);
      where += ` AND (co.id = $${params.length} OR co.opportunity_id = $${params.length})`;
    }
    for (const w of fold(qy.q ?? "").split(" ").filter(Boolean).slice(0, 6)) {
      params.push(`%${w}%`);
      where += ` AND (lower(co.opportunity_id) LIKE $${params.length} OR lower(co.quote_code) LIKE $${params.length} OR c.search_text LIKE $${params.length})`;
    }
    const rows = await ctx.q<OppRow & { display_name: string; legal_name: string; customer_code: string; customer_kind: string; tax_code: string | null; le_code: string; le_name: string }>(
      `SELECT co.*, c.display_name, c.legal_name, c.code AS customer_code, c.kind AS customer_kind, c.tax_code, le.code AS le_code, le.short_name AS le_name
       FROM crm_opportunities co JOIN customers c ON c.id = co.customer_id JOIN legal_entities le ON le.id = co.legal_entity_id
       WHERE ${where} ORDER BY co.won_at DESC NULLS LAST, co.received_at DESC`, params
    );
    // Đơn đã tạo từ cơ hội (theo source key hoặc cùng mã cơ hội ở lần thắng khác)
    const codes = [...new Set(rows.map((r) => r.opportunity_id))];
    const op: unknown[] = [codes];
    const vis = orderVisibilitySql(ctx, "o", op);
    const orders = codes.length ? await ctx.q<{ id: string; code: string; status: string; source_key: string; opportunity_ref: string; visible: boolean }>(`SELECT o.id, o.code, o.status, o.source_key, o.opportunity_ref, (${vis}) AS visible FROM orders o WHERE o.source_system = 'crm' AND o.opportunity_ref = ANY($1) AND o.status <> 'cancelled' ORDER BY o.created_at`, op) : [];
    const people = await membersLite(ctx, rows.map((r) => r.owner_member_id));
    const integ = (await ctx.q<{ status: string; sandbox_enabled: boolean; last_sync_at: unknown }>("SELECT status, sandbox_enabled, last_sync_at FROM integrations WHERE kind = 'crm'"))[0] ?? null;
    const today = ctx.today();
    const items = rows.map((r) => {
      const key = `${ctx.tenant.id}:crm:${r.opportunity_id}:${r.won_occurrence_id}`;
      const snap = r.quote_snapshot;
      const t = calculateOrder({ currency: snap.currency, lines: snap.lines.map((l: any, i: number) => ({ key: String(i + 1), quantity: l.quantity, unit_price: l.unit_price, line_discount: l.line_discount ?? "0", tax_state: l.tax_state, tax_rate: l.tax_rate })), order_discount: snap.order_discount });
      const problem = quoteProblem(r, null, today);
      const same = orders.filter((o) => o.opportunity_ref === r.opportunity_id);
      const exact = same.find((o) => o.source_key === key) ?? null;
      const others = same.filter((o) => o.source_key !== key);
      const show = (o: (typeof orders)[number]) => (o.visible ? { id: o.id, code: o.code, status: o.status, status_label: labelOf(ORDER_STATUS, o.status) } : { id: null, code: "Ngoài phạm vi xem", status: o.status, status_label: labelOf(ORDER_STATUS, o.status) });
      const eligibility = exact
        ? { ok: false, code: "ORDER_EXISTS", reason: `Đã có đơn ${exact.visible ? exact.code : "(ngoài phạm vi xem)"} từ lần thắng này; gửi lại trả cùng đơn` }
        : problem
          ? { ok: false, code: "QUOTE_NOT_ACCEPTED", reason: problem.message }
          : others.length
            ? { ok: false, code: "REOPENED", reason: `Cơ hội đã có đơn ${others.map((o) => (o.visible ? o.code : "ngoài phạm vi")).join(", ")} ở lần thắng trước; chọn điều chỉnh đơn hiện có hoặc tạo giao dịch mới có lý do` }
            : { ok: true, code: null, reason: null };
      return {
        id: r.id,
        opportunity_id: r.opportunity_id,
        title: r.title,
        stage: r.stage,
        won_at: iso(r.won_at),
        won_occurrence_id: r.won_occurrence_id,
        source_key: key,
        customer: { id: r.customer_id, code: r.customer_code, display_name: r.display_name, legal_name: r.legal_name, kind: r.customer_kind, tax_code: r.tax_code },
        legal_entity: { id: r.legal_entity_id, code: r.le_code, short_name: r.le_name },
        owner: lite(people, r.owner_member_id),
        currency: snap.currency,
        quote: { code: r.quote_code, version: Number(r.quote_version), status: r.quote_status, valid_until: dateStr(r.quote_valid_until), hash: r.quote_hash },
        lines: snap.lines.map((l: any, i: number) => ({ seq: l.seq ?? i + 1, product_id: l.product_id, sku: l.sku, name: l.name, quantity: l.quantity, unit: l.unit, unit_price: l.unit_price, line_discount: l.line_discount ?? "0", tax_state: l.tax_state as TaxState, tax_rate: l.tax_rate, tax_label: l.tax_state === "unknown" ? "Cần kế toán xác định" : l.tax_state === "exempt" ? "Không chịu thuế" : `${D(l.tax_rate ?? 0).mul(100).toFixed()}%`, net: t.lines[i].net, tax_amount: t.lines[i].tax_amount, total: t.lines[i].total, entitlement: l.entitlement ?? {} })),
        order_discount: snap.order_discount,
        totals: { subtotal: t.subtotal, discount_total: t.discount_total, tax_total: t.tax_total, total: t.total, tax_complete: t.tax_complete },
        scope: snap.lines.map((l: any) => l.entitlement?.scope).filter(Boolean)[0] ?? r.title,
        crm_version: r.crm_version,
        received_at: iso(r.received_at),
        eligibility,
        existing_order: exact ? show(exact) : null,
        other_orders: others.map(show)
      };
    });
    const warnings = [integ?.status !== "connected" ? "CRM chưa kết nối thật · đang đọc nguồn CRM mô phỏng trong app (chỉ đọc)" : null].filter(Boolean) as string[];
    return sendOk(reply, { items, source: { kind: "crm", status: integ?.status ?? "not_connected", sandbox: integ?.sandbox_enabled ?? true, last_sync_at: iso(integ?.last_sync_at) }, today }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings }));
  });

  // ---------------- M04: tạo đơn nháp từ cơ hội thắng (AC01, AC02, AC03)
  app.post("/api/v1/orders/from-opportunity", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/from-opportunity", async () => {
      const ctx = req.ctx;
      ctx.require("order.create");
      const body = z.strictObject({ opportunity_id: z.string().trim().min(1).max(80), accepted_quote_version: z.number().int().min(1), customer_id: z.string().trim().min(1).max(80), won_occurrence_id: z.string().trim().min(1).max(40).optional(), force_new_transaction: z.boolean().optional(), reason: z.string().trim().max(2000).optional(), partner_ref: zPartnerRef.optional() }).parse(req.body ?? {});
      return createOrderFromOpportunity(ctx, body);
    }, { required: true })
  );

  // ---------------- M05 / M35: chi tiết đơn
  app.get("/api/v1/orders/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const d = await orderDetail(ctx, id);
    return sendOk(reply, d.data, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: d.redacted.length ? "partial" : "complete", version: d.version, redacted_fields: d.redacted.length ? d.redacted : undefined }));
  });

  // ---------------- M06: sửa dòng hàng nháp (AC04, AC05)
  app.put("/api/v1/orders/:id/lines", async (req, reply) =>
    withIdempotency(req, reply, "PUT /orders/:id/lines", async () => {
      const ctx = req.ctx;
      ctx.require("order.edit_draft");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion, lines: z.array(zLine).min(1, "Đơn cần ít nhất một dòng").max(50), order_discount: zNonNegMoney.optional() }).parse(req.body ?? {});
      const liteRow = await requireOrder(ctx, id, "edit");
      const o = await loadOrderRow(qOf(ctx), liteRow.id);
      if (o.status !== "draft") throw new DomainError("CONFLICT", "Chỉ sửa được dòng của đơn nháp; đơn đã gửi duyệt/xác nhận dùng yêu cầu điều chỉnh");
      const current = await loadLines(qOf(ctx), o.id);
      const conflict = (v: number, cur: LineRow[], disc: string, total: string | null) => new DomainError("VERSION_CONFLICT", `Đơn ${o.code} đã được người khác sửa (phiên bản hiện tại ${v}, bạn sửa từ ${body.expected_version}). Thay đổi của bạn chưa được lưu; xem bản hiện tại để so sánh.`, { currentVersion: v, context: { current_version: v, current: { lines: cur.map(lineContent), order_discount: disc, total } } });
      if (o.version !== body.expected_version) throw conflict(o.version, current, o.order_discount, o.total);
      const productIds = body.lines.map((l) => l.product_id).filter(Boolean) as string[];
      const products = productIds.length ? await ctx.q<{ id: string; sku: string; version: number; unit: string; default_tax_state: TaxState; default_tax_rate: string | null; entitlement_template: Record<string, unknown> }>("SELECT id, sku, version, unit, default_tax_state, default_tax_rate, entitlement_template FROM products WHERE id = ANY($1)", [productIds]) : [];
      const canTax = ctx.has("invoice.manage");
      const warnings: string[] = [];
      const next: LineRow[] = body.lines.map((l, i) => {
        if (l.product_id && !products.find((p) => p.id === l.product_id)) throw new DomainError("VALIDATION_FAILED", `Sản phẩm ${l.product_id} không có trong danh mục`, { fieldErrors: { [`lines.${i}.product_id`]: "Không có trong danh mục" } });
        const prod = l.product_id ? products.find((p) => p.id === l.product_id)! : null;
        const prev = current.find((c) => (l.seq && c.seq === l.seq && c.sku === l.sku) || (l.product_id ? c.product_id === l.product_id && c.sku === l.sku : c.sku === l.sku));
        // Thuế do kế toán xác định: người không có quyền kế toán giữ thuế của dòng cũ hoặc cấu hình sản phẩm, không tự đặt 0%
        let taxState: TaxState = prev?.tax_state ?? prod?.default_tax_state ?? "unknown";
        let taxRate: string | null = prev ? prev.tax_rate : prod?.default_tax_rate !== undefined && prod?.default_tax_rate !== null ? money(prod!.default_tax_rate) : null;
        if (l.tax_state !== undefined) {
          if (canTax) {
            taxState = l.tax_state;
            taxRate = l.tax_state === "configured" ? l.tax_rate ?? null : null;
          } else if (l.tax_state !== taxState || (l.tax_state === "configured" && (l.tax_rate ?? null) !== taxRate)) warnings.push(`Dòng ${l.sku}: thuế do kế toán xác định, giữ nguyên ${taxState === "unknown" ? "trạng thái chưa xác định" : taxState === "exempt" ? "không chịu thuế" : `thuế suất ${taxRate}`}`);
        }
        if (taxState === "configured" && taxRate === null) taxState = "unknown";
        return { id: newId("ol"), seq: i + 1, product_id: l.product_id ?? null, product_version: prod ? Number(prod.version) : prev?.product_version ?? null, sku: l.sku, name: l.name, description: l.description ?? null, quantity: dstr(D(l.quantity)), unit: l.unit, unit_price: dstr(D(l.unit_price)), line_discount: dstr(D(l.line_discount ?? "0")), order_discount_share: "0", net: "0", tax_state: taxState, tax_rate: taxState === "configured" ? taxRate : null, tax_amount: null, total: null, entitlement: (l.entitlement ?? prev?.entitlement ?? prod?.entitlement_template ?? {}) as Record<string, unknown> };
      });
      const disc = dstr(D(body.order_discount ?? o.order_discount));
      const t = recalc(o.currency, next, disc);
      const bad = t.blockers.filter((b) => b.code !== "TAX_NOT_CONFIGURED");
      if (bad.length) throw new DomainError("VALIDATION_FAILED", bad.map((b) => b.message).join("; "), { fieldErrors: Object.fromEntries(bad.map((b) => [b.line_key ? `lines.${Number(b.line_key) - 1}` : "order_discount", b.message])) });
      const rows = applyTotals(next, t);
      const newV = o.version + 1;
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE orders SET subtotal = $3, discount_total = $4, order_discount = $5, tax_total = $6, fees_total = $7, total = $8, tax_complete = $9, version = version + 1, updated_at = $10 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [o.id, body.expected_version, t.subtotal, t.discount_total, disc, t.tax_total, t.fees_total, t.total, t.tax_complete, ctx.nowIso()]);
        if (!u.rows.length) {
          const cur = (await q.query<{ version: number; order_discount: string; total: string | null }>("SELECT version, order_discount, total FROM orders WHERE id = $1", [o.id])).rows[0];
          throw conflict(Number(cur.version), await loadLines(q, o.id), money(cur.order_discount) ?? "0", money(cur.total));
        }
        await q.query("DELETE FROM order_lines WHERE order_id = $1", [o.id]);
        for (const l of rows) {
          await q.query("INSERT INTO order_lines (id, tenant_id, order_id, seq, product_id, product_version, sku, name, description, quantity, unit, unit_price, line_discount, order_discount_share, net, tax_state, tax_rate, tax_amount, total, entitlement) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)", [l.id, ctx.tenant.id, o.id, l.seq, l.product_id, l.product_version, l.sku, l.name, l.description, l.quantity, l.unit, l.unit_price, l.line_discount, l.order_discount_share, l.net, l.tax_state, l.tax_rate, l.tax_amount, l.total, JSON.stringify(l.entitlement)]);
        }
        await ctx.audit(q, { action: "order.lines_updated", object_type: "order", object_id: o.id, summary: `Sửa dòng hàng ${o.code}: ${rows.length} dòng, giảm toàn đơn ${vnd(disc)}, tổng ${t.total === null ? "chưa xác định (thuế chưa xác định)" : vnd(t.total)} (phiên bản ${newV})`, before: { version: o.version, total: o.total, lines: current.length }, after: { version: newV, total: t.total, lines: rows.length } });
        await ctx.outbox(q, { aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderDraftUpdated", payload: { order_id: o.id, version: newV, total: t.total, tax_complete: t.tax_complete } });
      });
      emitOrder(ctx, o.id);
      return { status: 200, body: { data: { order_id: o.id, version: newV, lines: rows.map(lineContent), totals: { subtotal_gross: t.subtotal_gross, discount_total: t.discount_total, order_discount: disc, subtotal: t.subtotal, tax_total: t.tax_total, fees_total: t.fees_total, total: t.total, tax_complete: t.tax_complete, blockers: t.blockers } }, meta: ctx.meta({ version: newV, warnings }) } };
    }, { required: true })
  );

  // ---------------- M06: kế toán xác định thuế dòng (AC03 gỡ chặn)
  app.put("/api/v1/orders/:id/lines/:seq/tax", async (req, reply) =>
    withIdempotency(req, reply, "PUT /orders/:id/lines/:seq/tax", async () => {
      const ctx = req.ctx;
      ctx.require("invoice.manage");
      const { id, seq } = req.params as { id: string; seq: string };
      const body = z.strictObject({ expected_version: zExpectedVersion, tax_state: z.enum(["configured", "exempt"]), tax_rate: zRate.nullable().optional(), note: zReason }).parse(req.body ?? {});
      if (body.tax_state === "configured" && !body.tax_rate) throw new DomainError("VALIDATION_FAILED", "Thuế suất bắt buộc khi chọn chịu thuế", { fieldErrors: { tax_rate: "Bắt buộc" } });
      const liteRow = await requireOrder(ctx, id, "read");
      const o = await loadOrderRow(qOf(ctx), liteRow.id);
      if (o.status !== "draft") throw new DomainError("CONFLICT", "Chỉ xác định thuế trên đơn nháp; đơn đã xác nhận dùng điều chỉnh và hoá đơn điều chỉnh");
      assertVersion(o.version, body.expected_version, "Đơn");
      const lines = await loadLines(qOf(ctx), o.id);
      const line = lines.find((l) => l.seq === Number(seq));
      if (!line) throw new DomainError("NOT_FOUND", `Không có dòng ${seq}`);
      const next = lines.map((l) => (l.seq === line.seq ? { ...l, tax_state: body.tax_state as TaxState, tax_rate: body.tax_state === "configured" ? dstr(D(body.tax_rate!)) : null } : l));
      const t = recalc(o.currency, next, o.order_discount);
      const rows = applyTotals(next, t);
      const newV = o.version + 1;
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE orders SET subtotal = $3, discount_total = $4, tax_total = $5, total = $6, tax_complete = $7, version = version + 1, updated_at = $8 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [o.id, body.expected_version, t.subtotal, t.discount_total, t.tax_total, t.total, t.tax_complete, ctx.nowIso()]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đơn đã thay đổi; tải lại", { currentVersion: o.version + 1 });
        for (const l of rows) await q.query("UPDATE order_lines SET tax_state = $3, tax_rate = $4, order_discount_share = $5, net = $6, tax_amount = $7, total = $8 WHERE order_id = $1 AND seq = $2", [o.id, l.seq, l.tax_state, l.tax_rate, l.order_discount_share, l.net, l.tax_amount, l.total]);
        await ctx.audit(q, { action: "order.tax_set", object_type: "order", object_id: o.id, summary: `Kế toán xác định thuế dòng ${line.sku} của ${o.code}: ${body.tax_state === "exempt" ? "không chịu thuế" : `${D(body.tax_rate!).mul(100).toFixed()}%`}; tổng ${t.total === null ? "chưa xác định" : vnd(t.total)}`, reason: body.note, before: { tax_state: line.tax_state, tax_rate: line.tax_rate }, after: { tax_state: body.tax_state, tax_rate: body.tax_state === "configured" ? body.tax_rate : null, total: t.total } });
        await ctx.outbox(q, { aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderDraftUpdated", payload: { order_id: o.id, version: newV, total: t.total, tax_complete: t.tax_complete } });
      });
      emitOrder(ctx, o.id);
      return { status: 200, body: { data: { order_id: o.id, version: newV, tax_complete: t.tax_complete, total: t.total }, meta: ctx.meta({ version: newV }) } };
    }, { required: true })
  );

  // ---------------- M05: người mua (liên hệ), người trả, ghi chú (nháp)
  app.patch("/api/v1/orders/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /orders/:id", async () => {
      const ctx = req.ctx;
      ctx.require("order.edit_draft");
      const { id } = req.params as { id: string };
      const body = z.strictObject({
        expected_version: zExpectedVersion,
        notes: z.string().trim().max(2000).nullable().optional(),
        buyer: z.strictObject({ contract_email: zEmail.nullable().optional(), invoice_email: zEmail.nullable().optional(), address: z.string().trim().max(500).nullable().optional(), tax_code: z.string().trim().max(40).nullable().optional(), contact_name: z.string().trim().max(200).nullable().optional(), contact_title: z.string().trim().max(200).nullable().optional() }).optional(),
        payer_snapshot: z.strictObject({ name: z.string().trim().min(1).max(300), relation: z.string().trim().max(100).optional(), tax_code: z.string().trim().max(40).nullable().optional(), email: zEmail.nullable().optional() }).nullable().optional(),
        partner_ref: zPartnerRef.nullable().optional()
      }).parse(req.body ?? {});
      const liteRow = await requireOrder(ctx, id, "edit");
      const o = await loadOrderRow(qOf(ctx), liteRow.id);
      if (o.status !== "draft") throw new DomainError("CONFLICT", "Chỉ sửa thông tin người mua/người trả trên đơn nháp; đơn đã xác nhận giữ snapshot bất biến");
      assertVersion(o.version, body.expected_version, "Đơn");
      const buyer = body.buyer ? { ...o.buyer_snapshot, ...Object.fromEntries(Object.entries(body.buyer).filter(([, v]) => v !== undefined)) } : o.buyer_snapshot;
      const payer = body.payer_snapshot === undefined ? o.payer_snapshot : body.payer_snapshot;
      const notes = body.notes === undefined ? o.notes : body.notes;
      const partnerRef = body.partner_ref === undefined ? o.partner_ref ?? null : body.partner_ref;
      const newV = o.version + 1;
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE orders SET buyer_snapshot = $3, payer_snapshot = $4, notes = $5, partner_ref = $7, version = version + 1, updated_at = $6 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [o.id, body.expected_version, JSON.stringify(buyer), payer === null ? null : JSON.stringify(payer), notes, ctx.nowIso(), partnerRef]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đơn đã thay đổi; tải lại", { currentVersion: o.version + 1 });
        await ctx.audit(q, { action: "order.draft_updated", object_type: "order", object_id: o.id, summary: `Cập nhật ${[body.buyer ? "người mua" : null, body.payer_snapshot !== undefined ? "người trả" : null, body.notes !== undefined ? "ghi chú" : null, body.partner_ref !== undefined ? "mã giới thiệu đối tác" : null].filter(Boolean).join(", ")} của ${o.code}`, before: { buyer: o.buyer_snapshot, payer: o.payer_snapshot, partner_ref: o.partner_ref ?? null }, after: { buyer, payer, partner_ref: partnerRef } });
        await ctx.outbox(q, { aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderDraftUpdated", payload: { order_id: o.id, version: newV } });
      });
      emitOrder(ctx, o.id);
      return { status: 200, body: { data: { order_id: o.id, version: newV }, meta: ctx.meta({ version: newV }) } };
    }, { required: true })
  );

  // ---------------- Gửi duyệt xác nhận
  app.post("/api/v1/orders/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("order.submit");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion, note: z.string().trim().max(2000).optional() }).parse(req.body ?? {});
      const liteRow = await requireOrder(ctx, id, "edit");
      const q0 = qOf(ctx);
      const o = await loadOrderRow(q0, liteRow.id);
      if (o.status !== "draft") throw new DomainError("CONFLICT", `Chỉ gửi duyệt đơn nháp (hiện: ${labelOf(ORDER_STATUS, o.status)})`);
      assertVersion(o.version, body.expected_version, "Đơn");
      const lines = await loadLines(q0, o.id);
      assertReady(await checkReadiness(q0, o, lines, ctx.today()), "gửi duyệt đơn");
      assertTransition("order", "draft", "pending_approval");
      const newV = o.version + 1;
      const hash = contentHash(orderSnapshot(o, lines));
      const [cus] = await ctx.q<{ display_name: string }>("SELECT display_name FROM customers WHERE id = $1", [o.customer_id]);
      const ap = await ctx.tx(async (q) => {
        const u = await q.query("UPDATE orders SET status = 'pending_approval', version = version + 1, updated_at = $3 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [o.id, body.expected_version, ctx.nowIso()]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đơn đã thay đổi; tải lại", { currentVersion: o.version + 1 });
        const a = await createApprovalRequest(q, ctx, { object_type: "order_confirm", object_id: o.id, object_code: o.code, order_id: o.id, object_version: newV, content_hash: hash, title: `Xác nhận đơn ${o.code}`, summary: `${cus?.display_name ?? o.customer_id} · ${vnd(o.total)} · báo giá ${o.quote_ref ?? "không có"}${o.quote_version ? ` v${o.quote_version}` : ""}${body.note ? ` · ${body.note}` : ""}`, amount: o.total, currency: o.currency, legal_entity_id: o.legal_entity_id, dataset: o.dataset });
        await ctx.audit(q, { action: "order.submitted", object_type: "order", object_id: o.id, summary: `Gửi duyệt xác nhận ${o.code} (${a.code}), tổng ${vnd(o.total)}, snapshot ${hash.slice(0, 19)}…`, reason: body.note ?? null, before: { status: "draft", version: o.version }, after: { status: "pending_approval", version: newV } });
        await ctx.outbox(q, { aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderSubmitted", payload: { order_id: o.id, version: newV, approval_id: a.id, content_hash: hash, total: o.total } });
        return a;
      });
      emitOrder(ctx, o.id);
      return { status: 200, body: { data: { order_id: o.id, status: "pending_approval", version: newV, content_hash: hash, approval: { id: ap.id, code: ap.code, approver_roles: ap.approver_roles } }, meta: ctx.meta({ version: newV }) } };
    }, { required: true })
  );

  // ---------------- Xác nhận đơn (tách người đề nghị; đúng phiên bản; kiểm tra tổng/thuế/báo giá)
  app.post("/api/v1/orders/:id/confirm", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/confirm", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion, reason: z.string().trim().max(2000).optional() }).parse(req.body ?? {});
      const liteRow = await requireOrder(ctx, id, "read");
      ctx.require("order.confirm");
      const q0 = qOf(ctx);
      const o = await loadOrderRow(q0, liteRow.id);
      const seg = confirmSegregation(o, ctx.member.id);
      if (seg) {
        await ctx.tx((q) => ctx.audit(q, { action: "order.confirm_denied", object_type: "order", object_id: o.id, summary: `Từ chối xác nhận ${o.code}: ${seg}`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", seg);
      }
      if (!["draft", "pending_approval"].includes(o.status)) throw new DomainError("CONFLICT", `Đơn ${o.code} đang ở trạng thái ${labelOf(ORDER_STATUS, o.status)}; không xác nhận lại`);
      const lines = await loadLines(q0, o.id);
      assertReady(await checkReadiness(q0, o, lines, ctx.today()), "xác nhận đơn");
      if (o.status === "draft") throw new DomainError("CONFLICT", `Đơn ${o.code} đang là nháp: gửi duyệt trước khi xác nhận`);
      assertVersion(o.version, body.expected_version, "Đơn");
      const pending = (await ctx.q<{ id: string; version: number; content_hash: string }>("SELECT id, version, content_hash FROM approval_requests WHERE object_type = 'order_confirm' AND object_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [o.id]))[0];
      if (!pending) throw new DomainError("CONFLICT", "Không có yêu cầu duyệt xác nhận đang chờ cho đơn này; rút về nháp và gửi duyệt lại");
      const decided = await decideApproval(ctx, pending.id, { decision: "approved", reason: body.reason ?? null, expected_version: Number(pending.version), content_hash: pending.content_hash });
      emitOrder(ctx, o.id);
      const d = await orderDetail(ctx, o.id);
      return { status: 200, body: { data: { ...d.data, approval: { id: decided.id, code: decided.code, state: decided.state } }, meta: ctx.meta({ version: d.version }) } };
    }, { required: true })
  );

  // ---------------- Huỷ đơn (chỉ khi chưa có tiền)
  app.post("/api/v1/orders/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      const liteRow = await requireOrder(ctx, id, "edit");
      const o = await loadOrderRow(qOf(ctx), liteRow.id);
      if (o.status === "confirmed") ctx.require("order.confirm");
      else if (o.status === "draft" || o.status === "pending_approval") ctx.require("order.cancel.request");
      else throw new DomainError("CONFLICT", `Đơn đang ở trạng thái ${labelOf(ORDER_STATUS, o.status)}; không huỷ`);
      assertVersion(o.version, body.expected_version, "Đơn");
      const [m] = await ctx.q<{ alloc: number; refunds: number; prs: string[] }>(
        `SELECT (SELECT count(*)::int FROM allocations WHERE order_id = $1 AND status <> 'rejected') AS alloc,
                (SELECT count(*)::int FROM refund_requests WHERE order_id = $1) AS refunds,
                (SELECT COALESCE(array_agg(code), '{}') FROM payment_requests WHERE order_id = $1 AND status = 'active') AS prs`, [o.id]
      );
      if (m.alloc > 0 || m.refunds > 0) throw new DomainError("CONFLICT", `Đơn ${o.code} đã có khoản thu/phân bổ: không huỷ hay xoá giao dịch đã có tiền. Dùng điều chỉnh "Huỷ phần còn lại" (cancel_remaining) để giảm nghĩa vụ chưa thực hiện.`, { context: { allocations: m.alloc, refunds: m.refunds, use: "cancel_remaining" } });
      if (m.prs.length) throw new DomainError("CONFLICT", `Đơn ${o.code} còn yêu cầu thu đang hiệu lực (${m.prs.join(", ")}): thu hồi trước khi huỷ đơn`, { context: { payment_requests: m.prs } });
      assertTransition("order", o.status, "cancelled");
      const newV = o.version + 1;
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE orders SET status = 'cancelled', cancelled_at = $3, cancel_reason = $4, version = version + 1, updated_at = $3 WHERE id = $1 AND version = $2 RETURNING id", [o.id, body.expected_version, ctx.nowIso(), body.reason]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đơn đã thay đổi; tải lại", { currentVersion: o.version + 1 });
        await expirePendingFor(q, ctx, "order_confirm", o.id, `Đơn bị huỷ: ${body.reason}`);
        const pendAdj = (await q.query<{ id: string }>("UPDATE order_adjustments SET status = 'withdrawn', decided_at = $2 WHERE order_id = $1 AND status = 'pending_approval' RETURNING id", [o.id, ctx.nowIso()])).rows;
        for (const a of pendAdj) await expirePendingFor(q, ctx, "order_adjustment", a.id, `Đơn bị huỷ: ${body.reason}`);
        if (o.status === "confirmed") {
          const prev = (await q.query<{ snapshot: Record<string, unknown> }>("SELECT snapshot FROM order_versions WHERE order_id = $1 ORDER BY version DESC LIMIT 1", [o.id])).rows[0]?.snapshot ?? {};
          const snap = { ...prev, cancelled: { reason: body.reason, at: ctx.nowIso(), by: ctx.member.id } };
          await q.query("INSERT INTO order_versions (id, tenant_id, order_id, version, kind, snapshot, content_hash, reason, created_by, created_at) VALUES ($1,$2,$3,$4,'cancelled',$5,$6,$7,$8,$9)", [newId("ov"), ctx.tenant.id, o.id, newV, JSON.stringify(snap), contentHash(snap), body.reason, ctx.member.id, ctx.nowIso()]);
        }
        await ctx.audit(q, { action: "order.cancelled", object_type: "order", object_id: o.id, summary: `Huỷ ${o.code} (${labelOf(ORDER_STATUS, o.status)} → Đã huỷ); chưa có khoản thu/phân bổ`, reason: body.reason, before: { status: o.status, version: o.version }, after: { status: "cancelled", version: newV } });
        await ctx.outbox(q, { aggregate_type: "order", aggregate_id: o.id, aggregate_version: newV, type: "OrderCancelled", payload: { order_id: o.id, code: o.code, version: newV, previous_status: o.status } });
      });
      emitOrder(ctx, o.id);
      return { status: 200, body: { data: { order_id: o.id, status: "cancelled", version: newV }, meta: ctx.meta({ version: newV }) } };
    }, { required: true })
  );

  // ---------------- M07: xem trước điều chỉnh
  app.get("/api/v1/orders/:id/adjustment-preview", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = z.object({ kind: z.enum(["decrease", "increase", "cancel_partial", "cancel_remaining"]).optional(), delta: zMoney.optional() }).parse(req.query ?? {});
    const liteRow = await requireOrder(ctx, id, "read");
    if (!["confirmed", "closed"].includes(liteRow.status)) throw new DomainError("CONFLICT", "Chỉ điều chỉnh đơn đã xác nhận; đơn nháp sửa trực tiếp ở dòng hàng");
    const q0 = qOf(ctx);
    const today = ctx.today();
    let delta = qy.delta ?? "0";
    if (qy.kind === "cancel_remaining") {
      const base = await adjustmentPlan(q0, liteRow.id, "0", today, null);
      delta = dstr(D(base.receivable_before).neg());
    }
    const plan = D(delta).isZero() ? { ...(await adjustmentPlan(q0, liteRow.id, "0", today, null)), ok: false, code: "VALIDATION_FAILED" as const, error: qy.kind === "cancel_remaining" ? "Đơn không còn phần phải thu để huỷ" : "Nhập số tiền điều chỉnh" } : await adjustmentPlan(q0, liteRow.id, delta, today, null);
    const kindErr = qy.kind && !D(delta).isZero() && (qy.kind === "increase") !== D(delta).gt(0) ? (qy.kind === "increase" ? "Tăng phạm vi cần số tiền dương" : "Giảm/huỷ cần số tiền âm") : null;
    const refunds = ctx.has("receipt.read") || ctx.has("refund.request") ? await ctx.q<any>("SELECT code, amount, status, reason FROM refund_requests WHERE order_id = $1 ORDER BY created_at", [liteRow.id]) : [];
    const lines = await loadLines(q0, liteRow.id);
    return sendOk(reply, { ...plan, ok: plan.ok && !kindErr, error: kindErr ?? plan.error, kind: qy.kind ?? null, refunds: refunds.map((r) => ({ code: r.code, amount: money(r.amount), status: r.status, reason: r.reason })), entitlements: lines.map((l) => ({ sku: l.sku, name: l.name, quantity: l.quantity, unit: l.unit, entitlement: l.entitlement })), refund_note: "Điều chỉnh không tự chuyển tiền hoàn; hoàn tiền là nghiệp vụ riêng (màn Hoàn tiền)" }, ctx.meta({ as_of: today, freshness: "fresh", completeness: "complete" }));
  });

  // ---------------- M07: lập điều chỉnh chờ duyệt (AC13 phía đơn)
  app.post("/api/v1/order-adjustments", async (req, reply) =>
    withIdempotency(req, reply, "POST /order-adjustments", async () => {
      const ctx = req.ctx;
      ctx.require("order.adjust.request");
      const body = z.strictObject({
        order_id: z.string().trim().min(1).max(80),
        kind: z.enum(["decrease", "increase", "cancel_partial", "cancel_remaining"]),
        delta: zMoney,
        reason: zReason,
        amendment_contract_id: z.string().trim().max(80).nullable().optional(),
        schedule_proposal: zProposal.nullable().optional(),
        impact: z.strictObject({ schedule: z.string().max(1000).optional(), invoice: z.string().max(1000).optional(), entitlement: z.string().max(1000).optional(), refund: z.string().max(1000).optional(), contract: z.string().max(1000).optional() }).optional(),
        expected_version: zExpectedVersion
      }).parse(req.body ?? {});
      const liteRow = await requireOrder(ctx, body.order_id, "edit");
      const q0 = qOf(ctx);
      const o = await loadOrderRow(q0, liteRow.id);
      if (o.status !== "confirmed") throw new DomainError("CONFLICT", o.status === "draft" ? "Đơn nháp sửa trực tiếp ở dòng hàng; điều chỉnh chỉ áp dụng cho đơn đã xác nhận" : `Không điều chỉnh đơn ở trạng thái ${labelOf(ORDER_STATUS, o.status)}`);
      assertVersion(o.version, body.expected_version, "Đơn");
      const delta = dstr(D(body.delta));
      if (D(delta).isZero()) throw new DomainError("VALIDATION_FAILED", "Số tiền điều chỉnh phải khác 0", { fieldErrors: { delta: "Khác 0" } });
      if ((body.kind === "increase") !== D(delta).gt(0)) throw new DomainError("VALIDATION_FAILED", body.kind === "increase" ? "Tăng phạm vi cần số tiền dương" : "Giảm/huỷ cần số tiền âm (ví dụ -6000000)", { fieldErrors: { delta: "Dấu không khớp loại điều chỉnh" } });
      const pendingAdj = (await ctx.q<{ code: string }>("SELECT code FROM order_adjustments WHERE order_id = $1 AND status = 'pending_approval'", [o.id]))[0];
      if (pendingAdj) throw new DomainError("CONFLICT", `Đơn ${o.code} đang có điều chỉnh ${pendingAdj.code} chờ duyệt; chờ quyết định hoặc rút trước khi lập điều chỉnh mới`);
      let amendmentCode: string | null = null;
      if (body.amendment_contract_id) {
        const [c] = await ctx.q<{ code: string; kind: string }>("SELECT c.code, c.kind FROM contracts c WHERE (c.id = $1 OR c.code = $1) AND (EXISTS (SELECT 1 FROM contract_orders co WHERE co.contract_id = c.id AND co.order_id = $2) OR EXISTS (SELECT 1 FROM contract_orders co WHERE co.contract_id = c.parent_contract_id AND co.order_id = $2))", [body.amendment_contract_id, o.id]);
        if (!c || c.kind !== "amendment") throw new DomainError("VALIDATION_FAILED", "Phụ lục không thuộc đơn này", { fieldErrors: { amendment_contract_id: "Chọn phụ lục của hợp đồng gắn với đơn" } });
        amendmentCode = c.code;
      }
      const today = ctx.today();
      const plan = await adjustmentPlan(q0, o.id, delta, today, body.schedule_proposal?.installments ?? null);
      if (body.kind === "cancel_remaining" && !D(delta).neg().eq(D(plan.receivable_before))) throw new DomainError("VALIDATION_FAILED", `Huỷ phần còn lại phải bằng −${vnd(plan.receivable_before)} (toàn bộ phần còn phải thu)`, { fieldErrors: { delta: `-${plan.receivable_before}` } });
      if (!plan.ok) throw new DomainError(plan.code ?? "VALIDATION_FAILED", plan.error ?? "Không lập được điều chỉnh", { context: { plan } });
      const amendRow = body.amendment_contract_id ? (await ctx.q<{ id: string }>("SELECT id FROM contracts WHERE id = $1 OR code = $1", [body.amendment_contract_id]))[0] : null;
      const proposal = plan.schedule_after.length ? { from_schedule: plan.schedule_version_id, rule: plan.rule, installments: plan.schedule_after.map((i) => ({ seq: i.seq, label: i.label ?? "", due_date: i.due_date, amount: i.amount })) as ProposalItem[] } : null;
      const impact = {
        schedule: body.impact?.schedule ?? (plan.changes.length ? plan.changes.join("; ") : plan.schedule_version_id ? "Lịch thu không đổi" : "Đơn chưa có lịch thu đang hiệu lực"),
        receivable: `Còn phải thu ${vnd(plan.receivable_before)} → ${vnd(plan.receivable_after)}`,
        refund: body.impact?.refund ?? "Không tự chuyển tiền hoàn; hoàn tiền là nghiệp vụ riêng",
        invoice: body.impact?.invoice ?? "Kế toán kiểm tra nhu cầu hoá đơn điều chỉnh",
        entitlement: body.impact?.entitlement ?? null,
        contract: body.impact?.contract ?? (amendmentCode ? `Theo phụ lục ${amendmentCode}` : null)
      };
      const adjId = newId("adj");
      const hash = adjustmentHash({ order_id: o.id, base_version: o.version, delta, kind: body.kind });
      const out = await ctx.tx(async (q) => {
        const code = await nextChildCode(q, ctx.tenant.id, o.legal_entity_id, "ADJ", o.code);
        await q.query("INSERT INTO order_adjustments (id, tenant_id, order_id, code, kind, base_version, delta, reason, amendment_contract_id, schedule_proposal, impact, status, requested_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending_approval',$12,$13)", [adjId, ctx.tenant.id, o.id, code, body.kind, o.version, delta, body.reason, amendRow?.id ?? null, proposal ? JSON.stringify(proposal) : null, JSON.stringify(impact), ctx.member.id, ctx.nowIso()]);
        const a = await createApprovalRequest(q, ctx, { object_type: "order_adjustment", object_id: adjId, object_code: code, order_id: o.id, object_version: o.version, content_hash: hash, title: `${ADJ_KIND_LABEL[body.kind]} ${o.code} ${vnd(dstr(D(delta).abs()))}`, summary: `Nghĩa vụ ${vnd(plan.obligation_before)} → ${vnd(plan.obligation_after)}${amendmentCode ? ` theo ${amendmentCode}` : ""}; ${impact.schedule}`, amount: dstr(D(delta).abs()), currency: o.currency, legal_entity_id: o.legal_entity_id, dataset: o.dataset });
        await q.query("UPDATE order_adjustments SET approval_id = $2 WHERE id = $1", [adjId, a.id]);
        await ctx.audit(q, { action: "adjustment.requested", object_type: "order_adjustment", object_id: adjId, summary: `Đề nghị ${code} (${ADJ_KIND_LABEL[body.kind]}) ${vnd(delta)} cho ${o.code}: nghĩa vụ ${vnd(plan.obligation_before)} → ${vnd(plan.obligation_after)} (${a.code})`, reason: body.reason, before: { obligation: plan.obligation_before }, after: { obligation: plan.obligation_after } });
        await ctx.outbox(q, { aggregate_type: "order", aggregate_id: o.id, aggregate_version: o.version, type: "OrderAdjustmentRequested", payload: { order_id: o.id, adjustment_id: adjId, code, kind: body.kind, delta, approval_id: a.id } });
        return { code, approval: a };
      });
      emitOrder(ctx, o.id);
      return { status: 201, body: { data: { id: adjId, code: out.code, order_id: o.id, kind: body.kind, delta, status: "pending_approval", base_version: o.version, content_hash: hash, approval: { id: out.approval.id, code: out.approval.code, approver_roles: out.approval.approver_roles, version: Number(out.approval.version) }, impact, plan }, meta: ctx.meta({ version: o.version }) } };
    }, { required: true })
  );
}

export { dmy };
