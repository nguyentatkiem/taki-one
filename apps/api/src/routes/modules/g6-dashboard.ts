/**
 * G6 · Tổng quan (M01) và Bàn làm việc (M02, M33).
 * Mọi tổng/đếm chỉ trên bản ghi trong quyền + pháp nhân được giao (lib/access.ts). Sales chỉ thấy số đơn của mình.
 * Giá trị đơn, thu tiền và doanh thu kế toán là ba chỉ tiêu khác nhau; doanh thu kế toán chỉ đọc từ nguồn kế toán.
 * Hoàn thành việc trong hàng chờ KHÔNG tự xác nhận ký hay ghi nhận tiền.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONNECTOR_STATUS, DomainError, zDate, type Tone } from "@taki/contracts";
import { D, dstr, dsum } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { contractVisibilitySql, orderVisibilitySql, receiptVisibilitySql, visibleOrderIds } from "../../lib/access";
import { actorCanDecide, type ApprovalRow } from "../../lib/approvals";
import { lite, membersLite, type MemberLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { loadBookTotals, loadReceiptBalances } from "../../lib/ledger";
import { DATASETS, DATASET_LABEL, DEFINITION_VERSION, SCOPE_LABEL, moneyWide, orderAxesSafe, roleLabel, scopeLegalEntities } from "./g6-common";

const TODAY_CUTOFF = "17:00";

function trieu(v: string): string {
  const d = D(v);
  if (d.abs().lt(1_000_000)) return `${d.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} đ`;
  return `${d.div(1_000_000).toDecimalPlaces(1).toString().replace(".", ",")} triệu`;
}

function joinVi(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} và ${xs[xs.length - 1]}`;
}

// ---------------------------------------------------------------- Tổng quan

export interface DashboardParams { as_of: string; dataset: string; legal_entity?: string | null }

export async function buildDashboard(ctx: Ctx, p: DashboardParams) {
  const les = scopeLegalEntities(ctx, p.legal_entity);
  const wide = moneyWide(ctx);
  const orderIds = ctx.scope === "legal_entity" ? null : await visibleOrderIds(ctx);
  const book = await ctx.tx((q) => loadBookTotals(q, { legalEntityIds: les, datasets: [p.dataset], asOf: p.as_of, orderIds }));
  const T = book.totals;
  const ds = encodeURIComponent(p.dataset);
  const leQ = p.legal_entity ? `&legal_entity=${encodeURIComponent(p.legal_entity)}` : "";

  // Khoản thu trong quyền (danh sách mã cho "Cần xử lý hôm nay"): theo ngày giao dịch ≤ ngày chốt
  const rp: unknown[] = [les, p.dataset, p.as_of];
  const rCond = receiptVisibilitySql(ctx, "r", rp);
  const rows = ctx.has("receipt.read") ? await ctx.q<{ id: string; code: string; amount: string; status: string; customer_id: string | null; txn_date: string }>(`SELECT r.id, r.code, r.amount, r.status, r.customer_id, r.txn_date::text FROM receipts r WHERE r.legal_entity_id = ANY($1) AND r.dataset = $2 AND r.txn_date <= $3::date AND r.status IN ('confirmed','pending_verification') AND ${rCond} ORDER BY r.code`, rp) : [];
  const bal = await ctx.tx((q) => loadReceiptBalances(q, rows.filter((r) => r.status === "confirmed").map((r) => r.id)));
  const unalloc = rows.filter((r) => r.status === "confirmed" && D(bal.get(r.id)?.unallocated ?? "0").gt(0)).map((r) => ({ id: r.id, code: r.code, amount: bal.get(r.id)!.unallocated, customer_known: Boolean(r.customer_id) }));
  const pending = rows.filter((r) => r.status === "pending_verification").map((r) => ({ id: r.id, code: r.code, amount: money(r.amount)! }));

  const overdueOrders = book.orders.filter((o) => D(o.overdue).gt(0));
  const today: { key: string; title: string; detail: string; amount: string; href: string; tone: Tone; codes: string[] }[] = [];
  if (D(T.overdue).gt(0)) today.push({ key: "overdue", title: `${trieu(T.overdue)} quá hạn`, detail: joinVi(overdueOrders.map((o) => o.code)), amount: T.overdue, href: `/receivables?dataset=${ds}&bucket=overdue${leQ}`, tone: "danger", codes: overdueOrders.map((o) => o.code) });
  if (unalloc.length) {
    const s = dstr(dsum(unalloc.map((u) => u.amount)));
    today.push({ key: "unallocated", title: `${trieu(s)} chưa phân bổ`, detail: unalloc.map((u) => `${u.code}${u.customer_known ? "" : " · chờ xác minh khách"}`).join("; "), amount: s, href: `/reconciliation/exceptions?dataset=${ds}`, tone: "warning", codes: unalloc.map((u) => u.code) });
  }
  if (pending.length) {
    const s = dstr(dsum(pending.map((u) => u.amount)));
    today.push({ key: "pending_verification", title: `${trieu(s)} chờ kiểm tra`, detail: pending.map((u) => `${u.code} · chưa tính thu`).join("; "), amount: s, href: `/payments?dataset=${ds}&status=pending_verification`, tone: "pending", codes: pending.map((u) => u.code) });
  }

  const acc = (await ctx.q<{ status: string; last_sync_at: Date | null; last_error: string | null; name: string }>("SELECT status, last_sync_at, last_error, name FROM integrations WHERE kind = 'accounting'"))[0];
  const accConnected = acc?.status === "connected";
  const oids = book.orders.map((o) => o.id);
  const upd = oids.length ? (await ctx.q<{ at: Date | null }>("SELECT max(x) AS at FROM (SELECT max(updated_at) AS x FROM orders WHERE id = ANY($1) UNION ALL SELECT max(created_at) FROM allocations WHERE order_id = ANY($1) UNION ALL SELECT max(created_at) FROM refund_requests WHERE order_id = ANY($1)) t", [oids]))[0]?.at : null;
  const missing: Record<string, string> = {};
  if (!wide) {
    missing.net_receipts_book = "Thu ròng toàn sổ và tiền chưa phân bổ chỉ hiển thị cho vai trò phạm vi pháp nhân có quyền xem khoản thu";
    missing.unallocated = missing.net_receipts_book;
  }
  missing.accounting_revenue = accConnected ? "" : "Doanh thu kế toán chỉ đọc từ hệ thống kế toán; chưa kết nối nguồn";
  return {
    as_of: p.as_of,
    dataset: p.dataset,
    dataset_label: DATASET_LABEL[p.dataset as keyof typeof DATASET_LABEL] ?? p.dataset,
    legal_entity_ids: les,
    scope: ctx.scope,
    scope_label: SCOPE_LABEL[ctx.scope] ?? ctx.scope,
    tiles: {
      obligation: { label: "Nghĩa vụ hiện tại", value: T.obligation, order_count: T.order_count, original: T.original, adjustments_down: T.adjustments_down, adjustments_up: T.adjustments_up, hint: `${T.order_count} đơn · ${p.dataset}`, href: `/orders?dataset=${ds}${leQ}` },
      net_allocated: { label: "Thu ròng phân bổ", value: T.net_allocated, gross_allocated: T.gross_allocated, refunded: T.refunded_allocated, hint: `${trieu(T.gross_allocated)} thu − ${trieu(T.refunded_allocated)} hoàn`, href: `/payments?dataset=${ds}${leQ}` },
      receivable: { label: "Còn phải thu", value: T.receivable, not_due: T.not_due, overdue: T.overdue, no_due: T.no_due, hint: "Chưa tới hạn + quá hạn", href: `/receivables?dataset=${ds}${leQ}` },
      overdue: { label: "Nợ quá hạn", value: T.overdue, orders: overdueOrders.map((o) => o.code), hint: "Theo từng mốc thanh toán", href: `/receivables?dataset=${ds}&bucket=overdue${leQ}` }
    },
    chart: {
      unit: "triệu VND",
      rows: book.orders.map((o) => ({ order_id: o.id, code: o.code, customer: o.display_name, obligation: o.ledger.obligation, net_allocated: o.ledger.net_allocated, receivable: o.ledger.receivable, overdue: o.overdue, payment_status: o.ledger.payment_status, href: `/orders/${o.id}` }))
    },
    aging: book.aging,
    today,
    money_vs_revenue: {
      order_value: { label: "Giá trị đơn (theo ngày xác nhận)", value: T.original },
      net_receipts_book: { label: "Thu ròng toàn sổ", value: wide ? T.net_receipts_book : null, reason: wide ? null : missing.net_receipts_book },
      confirmed_receipts: { label: "Thu xác nhận trước hoàn", value: wide ? T.confirmed_receipts : null },
      refunded_all: { label: "Hoàn xác nhận", value: wide ? T.refunded_all : null },
      unallocated: { label: "Tiền chưa phân bổ", value: wide ? T.unallocated : null, reason: wide ? null : missing.unallocated },
      pending_unconfirmed: { label: "Chờ kiểm tra (không tính thu)", value: wide ? T.pending_unconfirmed : null },
      accounting_revenue: { label: "Doanh thu kế toán", value: null, status: acc?.status ?? "not_connected", status_label: accConnected ? CONNECTOR_STATUS.connected.label : "Chưa kết nối", source: acc?.name ?? "Kế toán / sổ cái", last_sync_at: iso(acc?.last_sync_at), reason: accConnected ? "Nguồn kế toán đã kết nối nhưng bản này chưa có adapter đọc doanh thu" : missing.accounting_revenue },
      note: "Giá trị đơn, thu tiền và doanh thu kế toán là ba chỉ tiêu khác nhau. Thu ròng phân bổ không phải doanh thu kế toán."
    },
    excluded_note: p.dataset === "DEMO-A" ? "RF-205 và GATE-001 là fixture tình huống riêng (pháp nhân Đào tạo), không cộng vào DEMO-A." : null,
    data_updated_at: iso(upd),
    computed_at: ctx.nowIso(),
    definition_version: DEFINITION_VERSION,
    _missing: missing
  };
}

// ---------------------------------------------------------------- Bàn làm việc

export interface WorkItem {
  id: string;
  kind: "approval" | "exception" | "receipt_verify" | "signature_evidence" | "refund_execute" | "external_unknown" | "task";
  title: string;
  subtitle: string;
  object_code: string | null;
  order_id: string | null;
  due_at: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  assignee: { kind: "member" | "role"; label: string; member: MemberLite | null };
  status_label: string;
  status_tone: Tone;
  link: string;
  overdue: boolean;
  dataset: string | null;
  done_allowed: boolean;
}

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 } as const;

function priorityFor(due: string | null, nowMs: number, base: WorkItem["priority"] = "normal"): WorkItem["priority"] {
  if (!due) return base;
  const t = Date.parse(due);
  if (t < nowMs) return "urgent";
  if (t - nowMs < 24 * 3600_000) return base === "low" ? "normal" : "high";
  return base;
}

function endOfBusinessDay(date: string): string {
  return new Date(`${date}T${TODAY_CUTOFF}:00+07:00`).toISOString();
}

function timeHint(due: string | null, ctx: Ctx): string {
  if (!due) return "không có hạn";
  const d = new Date(due);
  const local = new Date(d.getTime() + 7 * 3600_000).toISOString();
  const date = local.slice(0, 10);
  const hm = local.slice(11, 16);
  if (d.getTime() < ctx.now().getTime()) return `quá hạn từ ${hm} ${date.split("-").reverse().join("/").slice(0, 5)}`;
  if (date === ctx.today()) return hm === TODAY_CUTOFF ? "trong ngày" : `trước ${hm}`;
  return `trước ${hm} ${date.split("-").reverse().join("/").slice(0, 5)}`;
}

const ROLE_LABEL_BY_KEY: Record<string, string> = { finance: "Tài chính", finance_lead: "Trưởng tài chính", legal: "Pháp chế", director: "Giám đốc", sales_manager: "Trưởng nhóm Sales", operations: "Vận hành", accountant: "Kế toán", sales: "Sales", tech_admin: "Quản trị kỹ thuật" };

function approvalWaitLabel(roles: string[]): string {
  if (roles.includes("legal")) return "Chờ pháp chế";
  if (roles.includes("director")) return "Chờ giám đốc";
  if (roles.some((r) => r.startsWith("finance"))) return "Chờ tài chính";
  if (roles.includes("sales_manager")) return "Chờ trưởng nhóm";
  return "Chờ duyệt";
}

/** Yêu cầu duyệt mà người dùng được quyết định (vai trò hoặc uỷ quyền còn hiệu lực; không gồm yêu cầu do chính mình đề nghị). */
export async function approvalsToDecide(ctx: Ctx): Promise<(ApprovalRow & { created_at: string })[]> {
  const rows = await ctx.q<ApprovalRow & { created_at: Date }>("SELECT * FROM approval_requests WHERE state = 'pending' AND legal_entity_id = ANY($1) AND requested_by <> $2 ORDER BY due_at NULLS LAST, created_at", [ctx.legalEntityIds, ctx.member.id]);
  const out: (ApprovalRow & { created_at: string })[] = [];
  for (const r of rows) {
    const a = { ...r, amount: money(r.amount), due_at: iso(r.due_at), created_at: iso(r.created_at)! };
    if ((await actorCanDecide(ctx, a)).ok) out.push(a);
  }
  return out;
}

export async function buildMyWork(ctx: Ctx) {
  const now = ctx.now().getTime();
  const me = ctx.member.id;
  const items: WorkItem[] = [];
  const people = await membersLite(ctx, [me]);
  const meLite = lite(people, me);
  const vis = ctx.scope === "none" ? [] : await visibleOrderIds(ctx);
  const visSet = new Set(vis);

  // 1. Phê duyệt chờ tôi
  const apps = await approvalsToDecide(ctx);
  for (const a of apps) {
    const due = a.due_at;
    items.push({ id: `approval:${a.id}`, kind: "approval", title: a.title, subtitle: `${a.code} · ${meLite?.display_name ?? "Tôi"} · ${timeHint(due, ctx)}`, object_code: a.code, order_id: a.order_id, due_at: due, priority: priorityFor(due, now, D(a.amount ?? "0").gte(10_000_000) ? "high" : "normal"), assignee: { kind: "member", label: meLite?.display_name ?? "Tôi", member: meLite }, status_label: "Chờ duyệt", status_tone: "pending", link: `/approvals/${a.id}`, overdue: Boolean(due && Date.parse(due) < now), dataset: a.dataset, done_allowed: false });
  }

  // 2. Ngoại lệ đối soát giao cho tôi / vai trò của tôi
  const exReceipts = new Set<string>();
  if (ctx.has("exception.manage") && ctx.scope === "legal_entity") {
    const labels = ctx.roles.map((r) => ROLE_LABEL_BY_KEY[r]).filter(Boolean);
    const ex = await ctx.q<any>("SELECT id, code, kind, title, amount, receipt_id, status, owner_member_id, owner_label, due_at, dataset FROM recon_exceptions WHERE status IN ('open','assigned','investigating') AND legal_entity_id = ANY($1) AND (owner_member_id = $2 OR (owner_member_id IS NULL AND owner_label = ANY($3))) ORDER BY due_at NULLS LAST", [ctx.legalEntityIds, me, labels]);
    for (const e of ex) {
      const due = iso(e.due_at);
      if (e.receipt_id) exReceipts.add(e.receipt_id);
      items.push({ id: `exception:${e.id}`, kind: "exception", title: e.title, subtitle: `${e.code} · ${e.owner_member_id ? meLite?.display_name : e.owner_label} · ${timeHint(due, ctx)}`, object_code: e.code, order_id: null, due_at: due, priority: priorityFor(due, now, "normal"), assignee: e.owner_member_id ? { kind: "member", label: meLite?.display_name ?? "Tôi", member: meLite } : { kind: "role", label: e.owner_label ?? "Vai trò của tôi", member: null }, status_label: e.status === "investigating" ? "Đang xử lý" : "Cần xử lý", status_tone: "warning", link: `/reconciliation/exceptions?id=${e.id}`, overdue: Boolean(due && Date.parse(due) < now), dataset: e.dataset, done_allowed: false });
    }
  }

  // 3. Khoản thu chờ kiểm tra nguồn (receipt.confirm)
  if (ctx.has("receipt.confirm")) {
    const p: unknown[] = [];
    const cond = receiptVisibilitySql(ctx, "r", p);
    const rc = await ctx.q<any>(`SELECT r.id, r.code, r.amount, r.created_at, r.dataset FROM receipts r WHERE r.status = 'pending_verification' AND ${cond} ORDER BY r.created_at`, p);
    for (const r of rc) {
      if (exReceipts.has(r.id)) continue;
      const due = endOfBusinessDay(ctx.today());
      items.push({ id: `receipt:${r.id}`, kind: "receipt_verify", title: `Xác minh giao dịch ${r.code}`, subtitle: `Tài chính · ${timeHint(due, ctx)} · ${trieu(money(r.amount)!)} chưa tính thu`, object_code: r.code, order_id: null, due_at: due, priority: priorityFor(due, now, "high"), assignee: { kind: "role", label: "Tài chính", member: null }, status_label: "Cần xử lý", status_tone: "warning", link: `/payments/${r.id}`, overdue: Date.parse(due) < now, dataset: r.dataset, done_allowed: false });
    }
  }

  // 4. Envelope cần kiểm tra bằng chứng (pháp chế) + 6a. envelope Unknown
  const taskObjects = new Set((await ctx.q<{ object_id: string }>("SELECT object_id FROM work_items WHERE status = 'open'")).map((r) => r.object_id));
  if (ctx.has("signature.verify") || ctx.has("signature.send")) {
    const p: unknown[] = [];
    const cond = contractVisibilitySql(ctx, "c", p);
    const env = await ctx.q<any>(`SELECT e.id, e.status, e.deadline, e.completed_at, e.created_at, c.id AS contract_id, c.code, cv.version, c.dataset FROM signature_envelopes e JOIN contract_versions cv ON cv.id = e.contract_version_id JOIN contracts c ON c.id = cv.contract_id WHERE ${cond} AND (e.status = 'unknown' OR (e.status = 'completed' AND NOT EXISTS (SELECT 1 FROM signature_evidence se WHERE se.envelope_id = e.id AND se.verification_status = 'valid')))`, p);
    for (const e of env) {
      if (taskObjects.has(e.id)) continue;
      const unknown = e.status === "unknown";
      if (unknown ? !ctx.has("signature.send") : !ctx.has("signature.verify")) continue;
      const due = unknown ? endOfBusinessDay(ctx.today()) : iso(e.deadline);
      items.push({ id: `envelope:${e.id}`, kind: unknown ? "external_unknown" : "signature_evidence", title: unknown ? `Tra soát yêu cầu ký ${e.code} v${e.version} (trạng thái chưa rõ)` : `Kiểm tra bằng chứng ký ${e.code}`, subtitle: `Pháp chế · ${timeHint(due, ctx)}`, object_code: `${e.code} v${e.version}`, order_id: null, due_at: due, priority: unknown ? "high" : priorityFor(due, now, "normal"), assignee: { kind: "role", label: "Pháp chế", member: null }, status_label: unknown ? "Chưa rõ kết quả" : "Chờ kiểm tra", status_tone: "warning", link: `/contracts/${e.contract_id}/signing`, overdue: Boolean(due && Date.parse(due) < now), dataset: e.dataset, done_allowed: false });
    }
  }

  // 5. Hoàn đã duyệt chờ thực hiện (không gồm hoàn do chính tôi duyệt) + 6b. hoàn Unknown
  if (ctx.has("refund.execute")) {
    const rf = await ctx.q<any>("SELECT id, code, amount, status, order_id, approved_by, created_at, dataset, beneficiary_masked FROM refund_requests WHERE status IN ('approved','unknown') AND legal_entity_id = ANY($1) AND (approved_by IS NULL OR approved_by <> $2)", [ctx.legalEntityIds, me]);
    for (const r of rf) {
      if (r.order_id && !visSet.has(r.order_id) && ctx.scope !== "legal_entity") continue;
      const unknown = r.status === "unknown";
      const due = endOfBusinessDay(ctx.today());
      items.push({ id: `refund:${r.id}`, kind: unknown ? "external_unknown" : "refund_execute", title: unknown ? `Tra soát hoàn ${r.code} (kết quả chưa rõ)` : `Thực hiện hoàn ${r.code} đã duyệt`, subtitle: `Tài chính · ${trieu(money(r.amount)!)} · ${r.beneficiary_masked}`, object_code: r.code, order_id: r.order_id, due_at: due, priority: "high", assignee: { kind: "role", label: "Tài chính (người thực hiện)", member: null }, status_label: unknown ? "Chưa rõ kết quả" : "Đã duyệt, chưa hoàn", status_tone: "warning", link: `/refunds/${r.id}`, overdue: false, dataset: r.dataset, done_allowed: false });
    }
  }

  // 6c. Hoá đơn Unknown (kế toán) · 6d. Bàn giao Unknown (vận hành)
  if (ctx.has("invoice.manage") && vis.length) {
    const inv = await ctx.q<any>("SELECT id, code, order_id, dataset FROM invoice_requests WHERE status = 'unknown' AND order_id = ANY($1)", [vis]);
    for (const r of inv) items.push({ id: `invoice:${r.id}`, kind: "external_unknown", title: `Tra soát hoá đơn ${r.code} (kết quả chưa rõ)`, subtitle: "Kế toán · tra theo mã yêu cầu trước khi gửi lại", object_code: r.code, order_id: r.order_id, due_at: endOfBusinessDay(ctx.today()), priority: "high", assignee: { kind: "role", label: "Kế toán", member: null }, status_label: "Chưa rõ kết quả", status_tone: "warning", link: `/invoices?id=${r.id}`, overdue: false, dataset: r.dataset, done_allowed: false });
  }
  if (ctx.has("fulfillment.execute") && vis.length) {
    const ful = await ctx.q<any>("SELECT id, code, order_id, dataset FROM fulfillment_requests WHERE status = 'unknown' AND order_id = ANY($1)", [vis]);
    for (const r of ful) items.push({ id: `fulfillment:${r.id}`, kind: "external_unknown", title: `Tra soát bàn giao ${r.code} (kết quả chưa rõ)`, subtitle: "Vận hành · tra theo mã yêu cầu, không cấp quyền trùng", object_code: r.code, order_id: r.order_id, due_at: endOfBusinessDay(ctx.today()), priority: "high", assignee: { kind: "role", label: "Vận hành", member: null }, status_label: "Chưa rõ kết quả", status_tone: "warning", link: `/handoff?order=${r.order_id}`, overdue: false, dataset: r.dataset, done_allowed: false });
  }

  // 7. Việc mở (work_items) giao cho tôi hoặc vai trò của tôi, trên đơn trong quyền
  const wi = await ctx.q<any>("SELECT * FROM work_items WHERE status = 'open' AND (assignee_member_id = $1 OR (assignee_member_id IS NULL AND assignee_role = ANY($2))) AND (legal_entity_id IS NULL OR legal_entity_id = ANY($3)) ORDER BY due_at NULLS LAST", [me, ctx.roles, ctx.legalEntityIds]);
  const wiPeople = await membersLite(ctx, wi.map((w: any) => w.assignee_member_id));
  for (const w of wi) {
    if (w.order_id && !visSet.has(w.order_id)) continue;
    const due = iso(w.due_at);
    const who = lite(wiPeople, w.assignee_member_id);
    items.push({ id: `task:${w.id}`, kind: "task", title: w.title, subtitle: `${roleLabel(w.assignee_role ?? "")} · ${timeHint(due, ctx)}`, object_code: w.object_code, order_id: w.order_id, due_at: due, priority: (Date.parse(due ?? "") < now ? "urgent" : w.priority) as WorkItem["priority"], assignee: who ? { kind: "member", label: who.display_name, member: who } : { kind: "role", label: roleLabel(w.assignee_role ?? ""), member: null }, status_label: w.status_label ?? "Đang mở", status_tone: "info", link: w.link ?? "/my-work", overdue: Boolean(due && Date.parse(due) < now), dataset: null, done_allowed: true });
  }

  items.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"));

  // Cảnh báo "Cần xử lý hôm nay" (M33): quá hạn theo đơn trong quyền, hợp đồng chờ khách ký
  const alerts: { key: string; code: string; title: string; detail: string; tone: Tone; link: string; days?: number }[] = [];
  const axes = await orderAxesSafe(ctx, (ctx.has("ar.read") || ctx.has("fulfillment.read")) ? vis : [], ctx.today());
  if (ctx.has("ar.read") && vis.length) {
    const codes = new Map((await ctx.q<{ id: string; code: string; status: string }>("SELECT id, code, status FROM orders WHERE id = ANY($1)", [vis])).map((r) => [r.id, r]));
    const od = [...axes.values()].map((a) => ({ a, days: Math.max(0, ...a.money.installments.map((i) => i.days_overdue ?? 0)) })).filter((x) => x.days > 0).sort((x, y) => y.days - x.days);
    for (const x of od) alerts.push({ key: `overdue:${x.a.order_id}`, code: codes.get(x.a.order_id)?.code ?? x.a.order_id, title: codes.get(x.a.order_id)?.code ?? "", detail: `Quá hạn ${x.days} ngày · ${trieu(x.a.money.overdue)}`, tone: "danger", link: `/orders/${x.a.order_id}`, days: x.days });
  }
  if (ctx.has("contract.read")) {
    const p: unknown[] = [];
    const cond = contractVisibilitySql(ctx, "c", p);
    const waiting = await ctx.q<any>(`SELECT e.id, e.deadline, c.id AS contract_id, c.code FROM signature_envelopes e JOIN contract_versions cv ON cv.id = e.contract_version_id JOIN contracts c ON c.id = cv.contract_id WHERE ${cond} AND e.status IN ('sent','partially_signed') AND EXISTS (SELECT 1 FROM envelope_signers s WHERE s.envelope_id = e.id AND s.party_role = 'buyer' AND s.required AND s.status IN ('pending','sent')) ORDER BY e.deadline NULLS LAST`, p);
    for (const w of waiting) alerts.push({ key: `sign:${w.id}`, code: w.code, title: w.code, detail: `Chờ khách ký${w.deadline ? ` · hạn ${new Date(new Date(w.deadline).getTime() + 7 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join("/").slice(0, 5)}` : ""}`, tone: "pending", link: `/contracts/${w.contract_id}/signing`, });
  }

  // Bàn giao sẵn sàng (đủ cổng, chưa có yêu cầu)
  let handoffReady = 0;
  if (ctx.has("fulfillment.read") && vis.length) {
    handoffReady = [...axes.values()].filter((a) => a.fulfillment_status === "ready").length;
  }

  // Cần phối hợp: việc mở của người khác trên đơn trong quyền (chỉ phạm vi pháp nhân/đội)
  let watch: { id: string; title: string; assignee: string; due_at: string | null; status_label: string | null; link: string | null }[] = [];
  if (["legal_entity", "team"].includes(ctx.scope)) {
    const ow = await ctx.q<any>("SELECT id, title, assignee_member_id, assignee_role, due_at, status_label, link, order_id FROM work_items WHERE status = 'open' AND (assignee_member_id IS DISTINCT FROM $1) AND NOT (assignee_member_id IS NULL AND assignee_role = ANY($2)) AND (legal_entity_id IS NULL OR legal_entity_id = ANY($3)) ORDER BY due_at NULLS LAST LIMIT 20", [me, ctx.roles, ctx.legalEntityIds]);
    const pp = await membersLite(ctx, ow.map((w: any) => w.assignee_member_id));
    watch = ow.filter((w: any) => !w.order_id || visSet.has(w.order_id)).slice(0, 8).map((w: any) => ({ id: w.id, title: w.title, assignee: lite(pp, w.assignee_member_id)?.display_name ?? roleLabel(w.assignee_role ?? ""), due_at: iso(w.due_at), status_label: w.status_label, link: w.link }));
  }

  const toVerify = items.filter((i) => i.kind === "receipt_verify" || (i.kind === "exception")).length;
  return {
    member: meLite,
    today: ctx.today(),
    tenant: ctx.tenant.short_name,
    scope: ctx.scope,
    scope_label: SCOPE_LABEL[ctx.scope] ?? ctx.scope,
    roles: ctx.roles.map((r) => ({ key: r, label: roleLabel(r) })),
    counts: {
      approvals: items.filter((i) => i.kind === "approval").length,
      to_verify: toVerify,
      handoff_ready: handoffReady,
      overdue: items.filter((i) => i.overdue).length,
      total: items.length
    },
    items,
    alerts,
    watch,
    coordinate: [...new Set(watch.map((w) => w.assignee))],
    priority_item: items[0] ?? null
  };
}

// ---------------------------------------------------------------- Đăng ký route

export async function registerDashboardRoutes(app: FastifyInstance) {
  app.get("/api/v1/dashboard", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dashboard.read");
    if (ctx.scope === "none") throw new DomainError("SCOPE_DENIED", "Vai trò của bạn không xem số liệu giao dịch");
    const qy = z.object({ as_of: zDate.optional(), dataset: z.enum(DATASETS).optional(), legal_entity: z.string().max(80).optional() }).parse(req.query ?? {});
    const asOf = qy.as_of ?? ctx.today();
    if (asOf > ctx.today()) throw new DomainError("VALIDATION_FAILED", "Ngày chốt không được sau hôm nay", { fieldErrors: { as_of: "Ngày trong tương lai" } });
    const d = await buildDashboard(ctx, { as_of: asOf, dataset: qy.dataset ?? "DEMO-A", legal_entity: qy.legal_entity ?? null });
    const { _missing, ...data } = d;
    const warnings = [`Phạm vi: ${d.scope_label}`, ...(d.excluded_note ? [d.excluded_note] : [])];
    const missing = Object.fromEntries(Object.entries(_missing).filter(([, v]) => v));
    return sendOk(reply, data, ctx.meta({ as_of: asOf, freshness: asOf === ctx.today() ? "fresh" : "unknown", completeness: moneyWide(ctx) ? "complete" : "partial", definition_version: DEFINITION_VERSION, warnings, missing_reasons: missing }));
  });

  app.get("/api/v1/my-work", async (req, reply) => {
    const ctx = req.ctx;
    const d = await buildMyWork(ctx);
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: [`Phạm vi: ${d.scope_label}`] }));
  });

  /** Đánh dấu xong một việc trong hàng chờ. CHỈ đóng việc; không xác nhận ký, không ghi nhận tiền, không đổi đối tượng. */
  app.post("/api/v1/work-items/:id/done", async (req, reply) =>
    withIdempotency(req, reply, "POST /work-items/:id/done", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const w = (await ctx.q<any>("SELECT * FROM work_items WHERE id = $1", [id]))[0];
      if (!w || (w.legal_entity_id && !ctx.inLegalEntity(w.legal_entity_id))) throw new DomainError("NOT_FOUND");
      const mine = w.assignee_member_id === ctx.member.id || (!w.assignee_member_id && ctx.roles.includes(w.assignee_role));
      if (!mine) throw new DomainError("NOT_FOUND");
      if (w.order_id) {
        const vis = await visibleOrderIds(ctx);
        if (!vis.includes(w.order_id)) throw new DomainError("NOT_FOUND");
      }
      if (w.status !== "open") throw new DomainError("ALREADY_DECIDED", "Việc này đã đóng");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE work_items SET status = 'done', done_at = $2, done_by = $3 WHERE id = $1 AND status = 'open' RETURNING id", [id, ctx.nowIso(), ctx.member.id]);
        if (!u.rows.length) throw new DomainError("ALREADY_DECIDED", "Việc này đã đóng");
        await ctx.audit(q, { action: "work_item.done", object_type: "work_item", object_id: id, summary: `Đóng việc "${w.title}" (không tự xác nhận ký hay ghi nhận tiền)`, reason: body.note ?? null });
      });
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { id, status: "done", note: "Đã đóng việc. Trạng thái ký, tiền và đối tượng gốc không thay đổi." }, meta: ctx.meta() } };
    }, { required: true })
  );
}
