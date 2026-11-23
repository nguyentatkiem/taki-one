/**
 * G3 · tiện ích dùng chung trong nhóm Thu tiền (lịch thu, yêu cầu thu, tài khoản nhận, khoản thu, phân bổ).
 * Hàm nhận `q` (Queryable) gọi được trong transaction; KHÔNG gọi ctx.q bên trong ctx.tx.
 * Ghi audit/outbox qua `Actor` để dùng chung giữa request (ctx) và hiệu lực phê duyệt (DecisionInfo, không có ctx).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { D, addDays, applyWaterfall, dstr, dsum, localParts, newId, type InstallmentOut } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { dateStr, money } from "../../http";
import { loadOrderMoney, nextChildCode } from "../../lib/ledger";
import { notify } from "../../lib/notify";

// ---------------------------------------------------------------- Người thực hiện (ctx hoặc quyết định duyệt)

export interface Actor {
  tenantId: string;
  memberId: string;
  name: string | null;
  type: "user" | "system";
  traceId: string;
  at: string;
}

export function actorOf(ctx: Ctx): Actor {
  return { tenantId: ctx.tenant.id, memberId: ctx.member.id, name: ctx.member.full_name, type: "user", traceId: ctx.traceId, at: ctx.nowIso() };
}

export async function actorFromDecision(q: Queryable, d: { tenant_id: string; decided_by: string; trace_id: string; at: string }): Promise<Actor> {
  const m = (await q.query<{ full_name: string }>("SELECT full_name FROM members WHERE id = $1", [d.decided_by])).rows[0];
  return { tenantId: d.tenant_id, memberId: d.decided_by, name: m?.full_name ?? null, type: "user", traceId: d.trace_id, at: d.at };
}

export async function audit(q: Queryable, a: Actor, e: { action: string; object_type: string; object_id: string; summary: string; reason?: string | null; before?: unknown; after?: unknown; legal_entity_id?: string | null; outcome?: "allowed" | "denied" }) {
  await writeAudit(q, { tenant_id: a.tenantId, legal_entity_id: e.legal_entity_id ?? null, actor_id: a.memberId, actor_name: a.name, actor_type: a.type, action: e.action, object_type: e.object_type, object_id: e.object_id, summary: e.summary, reason: e.reason ?? null, before: e.before, after: e.after, trace_id: a.traceId, at: a.at, outcome: e.outcome });
}

export async function outbox(q: Queryable, a: Actor, e: { aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown; legal_entity_id?: string | null }) {
  await writeOutbox(q, { tenant_id: a.tenantId, legal_entity_id: e.legal_entity_id ?? null, aggregate_type: e.aggregate_type, aggregate_id: e.aggregate_id, aggregate_version: e.aggregate_version ?? 1, type: e.type, payload: e.payload, correlation_id: a.traceId, actor_ref: a.memberId, at: a.at });
}

// ---------------------------------------------------------------- Ngày kinh doanh, định dạng

/** Ngày kinh doanh (YYYY-MM-DD) theo múi giờ doanh nghiệp tại thời điểm `at`. Bảng tenants là bảng hệ thống, đọc được trong tenantTx. */
export async function businessDate(q: Queryable, tenantId: string, at: string): Promise<string> {
  const t = (await q.query<{ timezone: string; settings: Record<string, unknown> | null }>("SELECT timezone, settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
  const tz = (t?.settings?.business_timezone as string | undefined) || t?.timezone || "Asia/Ho_Chi_Minh";
  return localParts(new Date(at), tz).date;
}

/** "5000000" → "5.000.000 đ" (xử lý chuỗi, không qua số thực). Dùng trong thông điệp lỗi tiếng Việt. */
export function vnd(v: string | null | undefined, currency = "VND"): string {
  if (v === null || v === undefined || v === "") return "chưa xác định";
  const s = dstr(v);
  const neg = s.startsWith("-");
  const [int, frac] = s.replace(/^-/, "").split(".");
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "−" : ""}${g}${frac ? `,${frac}` : ""} ${currency === "VND" ? "đ" : currency}`;
}

export function ddmm(date: string | null | undefined): string {
  if (!date) return "chưa xác định hạn";
  const [y, m, d] = date.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

// ---------------------------------------------------------------- Nhãn

export const TRIGGER_LABEL: Record<string, string> = { date: "Theo ngày cố định", signing: "Khi ký đủ hợp đồng", milestone: "Theo mốc triển khai", acceptance: "Khi nghiệm thu" };
export const SCHEDULE_STATUS_LABEL: Record<string, string> = { draft: "Nháp", pending_approval: "Chờ duyệt", active: "Đang hiệu lực", superseded: "Đã thay thế", cancelled: "Đã huỷ" };
export const BUCKET_LABEL: Record<InstallmentOut["bucket"], string> = { paid: "Đã thu đủ", not_due: "Chưa đến hạn", d1_7: "Quá hạn 1-7 ngày", d8_30: "Quá hạn 8-30 ngày", d31_60: "Quá hạn 31-60 ngày", d60p: "Quá hạn trên 60 ngày", no_due: "Chưa xác định hạn" };
export const RECEIPT_STATUS_LABEL: Record<string, string> = { pending_verification: "Chờ kiểm tra", confirmed: "Đã xác nhận", reversed: "Đã đảo", rejected: "Đã loại" };
export const SOURCE_KIND_LABEL: Record<string, string> = { bank_statement: "Ngân hàng", gateway: "Cổng thu", customer_notice: "Khách báo đã chuyển", cash_voucher: "Phiếu thu tiền mặt", manual: "Tài chính ghi nhận" };
export const EVIDENCE_LABEL: Record<string, string> = { webhook: "Webhook ngân hàng/cổng thu đã xác thực chữ ký", statement: "Dòng sao kê ngân hàng", api_query: "Tra cứu trực tiếp ngân hàng", cash_voucher: "Phiếu thu tiền mặt", customer_screenshot: "Ảnh do khách cung cấp", redirect_return: "Trang quay về sau thanh toán" };
export const PR_STATUS_LABEL: Record<string, string> = { draft: "Nháp", active: "Đang hiệu lực", overdue: "Quá hạn", fulfilled: "Đã thanh toán", expired: "Hết hạn", revoked: "Đã thu hồi", superseded: "Đã thay thế" };
export const ACCOUNT_STATUS_LABEL: Record<string, string> = { proposed: "Đề xuất, chờ xác minh độc lập", verified: "Đã xác minh, chờ duyệt", pending_approval: "Chờ duyệt", active: "Đang áp dụng", superseded: "Đã thay thế", rejected: "Bị từ chối" };
/** Bằng chứng đủ để xác nhận tiền (nguồn có thẩm quyền). Ảnh chuyển khoản / trang quay về KHÔNG đủ. */
export const TRUSTED_SOURCE_KINDS = new Set(["webhook", "statement", "api_query"]);
export const SUCCESS_STATES = new Set(["succeeded", "captured", "settled"]);

// ---------------------------------------------------------------- Hash nội dung (khớp với fixtures AP-304, AP-305)

/** Hash lịch thu: đúng công thức fixtures AP-305 ({seq, amount, due_date} theo thứ tự đợt). */
export function scheduleHash(items: { seq: number; amount: string; due_date: string | null }[]): string {
  return contentHash([...items].sort((a, b) => a.seq - b.seq).map((i) => ({ seq: i.seq, amount: money(i.amount), due_date: i.due_date ? i.due_date.slice(0, 10) : null })));
}

/** Hash phiên bản tài khoản nhận: đúng công thức fixtures AP-304. */
export function accountHash(v: { account_id: string; version: number; bank_name: string; account_no_masked: string }): string {
  return contentHash({ account: v.account_id, version: Number(v.version), bank: v.bank_name, masked: v.account_no_masked });
}

export function allocationHash(a: { receipt_id: string; order_id: string; amount: string; installment_id: string | null }): string {
  return contentHash({ receipt: a.receipt_id, order: a.order_id, amount: money(a.amount), installment: a.installment_id ?? null });
}

// ---------------------------------------------------------------- Dataset

/**
 * Phạm vi dữ liệu cho bản ghi tiền mới: theo đơn liên quan nếu có; doanh nghiệp demo → DEMO-A (để không trộn với dữ liệu thật);
 * doanh nghiệp thật → LIVE.
 */
export async function datasetFor(q: Queryable, tenantId: string, orderDataset?: string | null): Promise<string> {
  if (orderDataset) return orderDataset;
  const t = (await q.query<{ is_demo: boolean }>("SELECT is_demo FROM tenants WHERE id = $1", [tenantId])).rows[0];
  return t?.is_demo ? "DEMO-A" : "LIVE";
}

// ---------------------------------------------------------------- Yêu cầu thu

export interface InstallmentRow {
  id: string;
  schedule_version_id: string;
  order_id: string;
  seq: number;
  group_no: number;
  label: string;
  amount: string;
  due_date: string | null;
  trigger_kind: string;
  trigger_ref: string | null;
  trigger_met_at: string | null;
  due_rule: string | null;
}

export const INST_COLS = "id, schedule_version_id, order_id, seq, group_no, label, amount, due_date::text AS due_date, trigger_kind, trigger_ref, trigger_met_at, due_rule";

/**
 * Ánh xạ đợt của yêu cầu thu sang lịch đang hiệu lực: đợt thuộc lịch cũ (đã thay thế) được nối theo số thứ tự đợt.
 * Trả danh sách đợt hiện hành tương ứng (giữ thứ tự, bỏ trùng).
 */
export function mapToActive(ids: string[], all: InstallmentRow[], activeVersionId: string | null): InstallmentRow[] {
  const out: InstallmentRow[] = [];
  for (const id of ids) {
    const i = all.find((x) => x.id === id);
    if (!i) continue;
    const cur = i.schedule_version_id === activeVersionId ? i : all.find((x) => x.schedule_version_id === activeVersionId && x.seq === i.seq);
    if (cur && !out.some((o) => o.id === cur.id)) out.push(cur);
  }
  return out;
}

/** Mã tham chiếu chuyển khoản dạng "DEMO DH202 DOT1", duy nhất trong pháp nhân (thêm hậu tố L2, L3... nếu đã dùng). */
export async function uniqueReference(q: Queryable, legalEntityId: string, orderCode: string, groups: number[], dataset: string): Promise<string> {
  const g = [...new Set(groups)].sort((a, b) => a - b);
  const dot = g.length === 0 ? "" : g.length === 1 ? ` DOT${g[0]}` : ` DOT${g[0]}-${g[g.length - 1]}`;
  const base = `${dataset === "LIVE" ? "" : "DEMO "}${orderCode.replace(/[^A-Za-z0-9]/g, "")}${dot}`.toUpperCase();
  const used = new Set((await q.query<{ reference: string }>("SELECT reference FROM payment_requests WHERE legal_entity_id = $1 AND (reference = $2 OR reference LIKE $3)", [legalEntityId, base, `${base} L%`])).rows.map((r) => r.reference));
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n++) if (!used.has(`${base} L${n}`)) return `${base} L${n}`;
  throw new DomainError("CONFLICT", "Không cấp được mã tham chiếu duy nhất");
}

/** Phiên bản tài khoản nhận đang áp dụng của pháp nhân (đã xác minh + duyệt). Không có → chặn tạo yêu cầu thu. */
export async function activeAccountVersion(q: Queryable, legalEntityId: string, currency: string, accountId?: string | null): Promise<{ account_id: string; account_code: string; version_id: string; version: number; bank_name: string; account_name: string; account_no_masked: string }> {
  const rows = (await q.query<any>(
    `SELECT a.id AS account_id, a.code AS account_code, v.id AS version_id, v.version, v.bank_name, v.account_name, v.account_no_masked
     FROM receiving_accounts a JOIN receiving_account_versions v ON v.id = a.current_version_id
     WHERE a.legal_entity_id = $1 AND a.currency = $2 AND a.status = 'active' AND v.status = 'active' ${accountId ? "AND a.id = $3" : ""} ORDER BY a.code`,
    accountId ? [legalEntityId, currency, accountId] : [legalEntityId, currency]
  )).rows;
  if (!rows[0]) throw new DomainError("GATE_FAILED", "Pháp nhân chưa có tài khoản nhận đang áp dụng (đã xác minh độc lập và được duyệt)", { context: { missing: [{ key: "receiving_account", label: "Tài khoản nhận đã xác minh và được duyệt" }] } });
  return rows[0];
}

export interface IssueInput {
  order: { id: string; code: string; legal_entity_id: string; currency: string; dataset: string };
  installmentIds: string[];
  groups: number[];
  amount: string;
  channels: string[];
  expiresAt: string;
  account: { version_id: string };
  supersedesId?: string | null;
  note?: string | null;
}

/** Tạo yêu cầu thu đang hiệu lực (mã PR-xxx-nn, tham chiếu duy nhất) + audit + outbox PaymentRequestIssued. KHÔNG tạo tiền. */
export async function issuePaymentRequest(q: Queryable, a: Actor, i: IssueInput): Promise<{ id: string; code: string; reference: string }> {
  const id = newId("pr");
  const code = await nextChildCode(q, a.tenantId, i.order.legal_entity_id, "PR", i.order.code);
  const reference = await uniqueReference(q, i.order.legal_entity_id, i.order.code, i.groups, i.order.dataset);
  await q.query(
    `INSERT INTO payment_requests (id, tenant_id, legal_entity_id, code, order_id, installment_ids, amount, currency, receiving_account_version_id, reference, expires_at, status, channels, supersedes_id, dataset, created_by, created_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active',$12,$13,$14,$15,$16,1)`,
    [id, a.tenantId, i.order.legal_entity_id, code, i.order.id, i.installmentIds, i.amount, i.order.currency, i.account.version_id, reference, i.expiresAt, i.channels, i.supersedesId ?? null, i.order.dataset, a.memberId, a.at]
  );
  await audit(q, a, { action: "payment_request.issued", object_type: "payment_request", object_id: id, legal_entity_id: i.order.legal_entity_id, summary: `Tạo yêu cầu thu ${code} cho ${i.order.code}: ${vnd(i.amount, i.order.currency)}, tham chiếu ${reference}${i.supersedesId ? " (thay thế yêu cầu cũ)" : ""}`, reason: i.note ?? null, after: { amount: money(i.amount), reference, receiving_account_version_id: i.account.version_id } });
  await outbox(q, a, { aggregate_type: "payment_request", aggregate_id: id, type: "PaymentRequestIssued", legal_entity_id: i.order.legal_entity_id, payload: { payment_request_id: id, code, order_id: i.order.id, installment_ids: i.installmentIds, amount: money(i.amount), currency: i.order.currency, reference, receiving_account_version_id: i.account.version_id, expires_at: i.expiresAt, supersedes_id: i.supersedesId ?? null } });
  return { id, code, reference };
}

/**
 * Phần còn có thể yêu cầu cho các đợt: Σ còn phải thu (thác nước FIFO trên lịch hiện hành) − Σ yêu cầu thu đang hiệu lực
 * có đợt giao nhau (trừ yêu cầu `exclude`). Bảo thủ: yêu cầu cũ phủ nhiều đợt bị trừ toàn bộ.
 */
export async function requestableFor(q: Queryable, orderId: string, installmentIds: string[], asOf: string, exclude: string[] = []): Promise<{ remaining: string; open_requested: string; available: string; open: { id: string; code: string; amount: string }[]; installments: (InstallmentOut & { group_no: number; label: string | null })[]; active_version_id: string | null }> {
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId)!;
  const all = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1`, [orderId])).rows;
  const groupOf = new Map(all.map((x) => [x.id, x.group_no]));
  const chosen = m.installments.filter((x) => installmentIds.includes(x.id));
  const prs = (await q.query<{ id: string; code: string; amount: string; installment_ids: string[] }>("SELECT id, code, amount, installment_ids FROM payment_requests WHERE order_id = $1 AND status = 'active'", [orderId])).rows.filter((p) => !exclude.includes(p.id));
  const open = prs.filter((p) => mapToActive(p.installment_ids, all, m.schedule_version_id).some((x) => installmentIds.includes(x.id)));
  const remaining = dsum(chosen.map((x) => x.remaining));
  const openSum = dsum(open.map((p) => money(p.amount)!));
  const avail = remaining.minus(openSum);
  return {
    remaining: dstr(remaining),
    open_requested: dstr(openSum),
    available: dstr(avail.gt(0) ? avail : 0),
    open: open.map((p) => ({ id: p.id, code: p.code, amount: money(p.amount)! })),
    installments: m.installments.map((x) => ({ ...x, group_no: groupOf.get(x.id) ?? x.seq })),
    active_version_id: m.schedule_version_id
  };
}

/**
 * Sau khi ghi phân bổ: yêu cầu thu đang hiệu lực mà mọi đợt đã thu đủ (theo sổ) → "Đã thanh toán". Không tạo/sửa tiền.
 */
export async function settlePaymentRequests(q: Queryable, a: Actor, orderId: string): Promise<string[]> {
  const asOf = await businessDate(q, a.tenantId, a.at);
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId)!;
  const all = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1`, [orderId])).rows;
  const prs = (await q.query<{ id: string; code: string; installment_ids: string[]; legal_entity_id: string; version: number }>("SELECT id, code, installment_ids, legal_entity_id, version FROM payment_requests WHERE order_id = $1 AND status = 'active'", [orderId])).rows;
  const done: string[] = [];
  for (const p of prs) {
    const cur = mapToActive(p.installment_ids, all, m.schedule_version_id);
    if (!cur.length) continue;
    const paid = cur.every((c) => D(m.installments.find((x) => x.id === c.id)?.remaining ?? "1").lte(0));
    if (!paid) continue;
    const u = await q.query("UPDATE payment_requests SET status = 'fulfilled', version = version + 1 WHERE id = $1 AND status = 'active' RETURNING id", [p.id]);
    if (!u.rows.length) continue;
    done.push(p.code);
    await audit(q, a, { action: "payment_request.fulfilled", object_type: "payment_request", object_id: p.id, legal_entity_id: p.legal_entity_id, summary: `${p.code} đã được đáp ứng theo sổ phân bổ (các đợt đã thu đủ)` });
    await outbox(q, a, { aggregate_type: "payment_request", aggregate_id: p.id, aggregate_version: p.version + 1, type: "PaymentRequestFulfilled", legal_entity_id: p.legal_entity_id, payload: { payment_request_id: p.id, order_id: orderId } });
  }
  return done;
}

/**
 * Đối chiếu yêu cầu thu đang hiệu lực với lịch thu đang hiệu lực (sau khi lịch đổi: G3 duyệt lịch mới, ghi mốc, hoặc G1 duyệt điều chỉnh
 * đơn tạo lịch có adjustment_id). Yêu cầu trỏ đợt của lịch cũ được nối theo số thứ tự đợt:
 *  - các đợt đã thu đủ theo sổ → "Đã thanh toán";
 *  - không còn phần phải thu → thu hồi (không còn nghĩa vụ để yêu cầu);
 *  - phần còn lại nhỏ hơn số tiền đã yêu cầu → "Đã thay thế" + yêu cầu mới (mã, tham chiếu mới) với số còn lại, báo người lập;
 *  - số tiền vẫn đúng → giữ nguyên (khách không phải nhận tham chiếu mới), chỉ ghi nhật ký nối đợt.
 * Gọi trong transaction đã khoá/ghi lịch.
 */
export async function realignRequestsToSchedule(q: Queryable, a: Actor, orderId: string, cause: string) {
  const fulfilled = await settlePaymentRequests(q, a, orderId);
  const asOf = await businessDate(q, a.tenantId, a.at);
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId)!;
  const activeIds = new Set(m.installments.map((i) => i.id));
  const all = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1`, [orderId])).rows;
  const order = (await q.query<{ id: string; code: string; legal_entity_id: string; currency: string; dataset: string }>("SELECT id, code, legal_entity_id, currency, dataset FROM orders WHERE id = $1", [orderId])).rows[0];
  const prs = (await q.query<{ id: string; code: string; installment_ids: string[]; amount: string; channels: string[]; expires_at: string; created_by: string; legal_entity_id: string; version: number; receiving_account_version_id: string }>("SELECT id, code, installment_ids, amount, channels, expires_at, created_by, legal_entity_id, version, receiving_account_version_id FROM payment_requests WHERE order_id = $1 AND status = 'active' ORDER BY code FOR UPDATE", [orderId])).rows;
  const out = { fulfilled, kept: [] as string[], replaced: [] as { old: string; new: string; amount: string }[], revoked: [] as string[] };
  for (const p of prs) {
    if (p.installment_ids.every((id) => activeIds.has(id))) continue;
    const cur = mapToActive(p.installment_ids, all, m.schedule_version_id);
    const avail = cur.length ? (await requestableFor(q, orderId, cur.map((x) => x.id), asOf, [p.id])).available : "0";
    const amt = money(p.amount)!;
    if (D(avail).lte(0)) {
      await q.query("UPDATE payment_requests SET status = 'revoked', revoke_reason = $2, revoked_at = $3, revoked_by = $4, version = version + 1 WHERE id = $1 AND status = 'active'", [p.id, "Lịch thu đổi: các đợt của yêu cầu không còn phần phải thu", a.at, a.memberId]);
      await audit(q, a, { action: "payment_request.revoked", object_type: "payment_request", object_id: p.id, legal_entity_id: p.legal_entity_id, summary: `Thu hồi ${p.code} do lịch thu ${order.code} đổi (${cause}); không còn phần phải thu cho các đợt` });
      await outbox(q, a, { aggregate_type: "payment_request", aggregate_id: p.id, aggregate_version: p.version + 1, type: "PaymentRequestRevoked", legal_entity_id: p.legal_entity_id, payload: { payment_request_id: p.id, order_id: orderId, reason: cause } });
      await notifyMembers(q, a, [p.created_by], { kind: "payment_request.revoked", title: `${p.code} đã thu hồi: lịch thu ${order.code} đổi, không còn phần phải thu`, link: "/payment-requests", object_type: "payment_request", object_id: p.id });
      out.revoked.push(p.code);
      continue;
    }
    if (D(amt).gt(D(avail))) {
      let accountVersion = p.receiving_account_version_id;
      try {
        accountVersion = (await activeAccountVersion(q, order.legal_entity_id, order.currency)).version_id;
      } catch {
        // Không có tài khoản đang áp dụng: giữ tài khoản cũ của yêu cầu (đã được duyệt trước đó)
      }
      await q.query("UPDATE payment_requests SET status = 'superseded', revoke_reason = $2, revoked_at = $3, revoked_by = $4, version = version + 1 WHERE id = $1 AND status = 'active'", [p.id, `Lịch thu đổi (${cause}): số còn phải thu của các đợt là ${vnd(avail, order.currency)}`, a.at, a.memberId]);
      const remainingMs = Math.max(Date.parse(new Date(p.expires_at).toISOString()) - Date.parse(a.at), 3 * 86_400_000);
      const issued = await issuePaymentRequest(q, a, { order, installmentIds: cur.map((x) => x.id), groups: cur.map((x) => x.group_no), amount: avail, channels: p.channels, expiresAt: new Date(Date.parse(a.at) + remainingMs).toISOString(), account: { version_id: accountVersion }, supersedesId: p.id, note: `Thay ${p.code} theo lịch thu mới (${cause})` });
      await audit(q, a, { action: "payment_request.superseded", object_type: "payment_request", object_id: p.id, legal_entity_id: p.legal_entity_id, summary: `${p.code} (${vnd(amt, order.currency)}) được thay bằng ${issued.code} (${vnd(avail, order.currency)}, tham chiếu ${issued.reference}) do lịch thu ${order.code} đổi`, before: { amount: amt }, after: { replacement: issued.code, amount: avail } });
      await outbox(q, a, { aggregate_type: "payment_request", aggregate_id: p.id, aggregate_version: p.version + 1, type: "PaymentRequestSuperseded", legal_entity_id: p.legal_entity_id, payload: { payment_request_id: p.id, replacement_id: issued.id, reason: cause } });
      await notifyMembers(q, a, [p.created_by], { kind: "payment_request.replaced", title: `${p.code} được thay bằng ${issued.code} (${vnd(avail, order.currency)}) do lịch thu ${order.code} đổi; gửi lại hướng dẫn cho khách`, link: "/payment-requests", object_type: "payment_request", object_id: issued.id });
      out.replaced.push({ old: p.code, new: issued.code, amount: avail });
      continue;
    }
    await audit(q, a, { action: "payment_request.realigned", object_type: "payment_request", object_id: p.id, legal_entity_id: p.legal_entity_id, summary: `${p.code} nối đợt theo số thứ tự sang lịch thu mới của ${order.code} (${cause}); số tiền ${vnd(amt, order.currency)} và tham chiếu giữ nguyên` });
    out.kept.push(p.code);
  }
  return out;
}

/** Sự kiện số dư đơn thay đổi (đặc tả mục 15): nghĩa vụ, thu ròng, phải thu dạng chuỗi decimal. */
export async function emitBalanceChanged(q: Queryable, a: Actor, orderId: string, cause: Record<string, unknown>) {
  const asOf = await businessDate(q, a.tenantId, a.at);
  const m = (await loadOrderMoney(q, [orderId], asOf)).get(orderId)!;
  const o = (await q.query<{ legal_entity_id: string; version: number }>("SELECT legal_entity_id, version FROM orders WHERE id = $1", [orderId])).rows[0];
  await outbox(q, a, { aggregate_type: "order", aggregate_id: orderId, aggregate_version: o?.version ?? 1, type: "PaymentBalanceChanged", legal_entity_id: o?.legal_entity_id ?? null, payload: { order_id: orderId, obligation: m.ledger.obligation, net_allocated: m.ledger.net_allocated, receivable: m.ledger.receivable, credit: m.ledger.credit, payment_status: m.ledger.payment_status, schedule_version_id: m.schedule_version_id, ...cause } });
  return m;
}

export async function notifyMembers(q: Queryable, a: Actor, members: string[], n: { kind: string; title: string; link: string; object_type: string; object_id: string; category?: "money" | "approval" | "system"; dedupe?: string }) {
  await notify(q, { tenant_id: a.tenantId, member_ids: members, category: n.category ?? "money", kind: n.kind, title: n.title, link: n.link, object_type: n.object_type, object_id: n.object_id, actor_member_id: a.memberId, at: a.at, dedupe_key: n.dedupe ?? null });
}

/** Thành viên đang hoạt động có quyền tài chính (để báo tin nội bộ). */
export async function financeMembers(q: Queryable, legalEntityId: string): Promise<string[]> {
  return (await q.query<{ member_id: string }>("SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status = 'active' AND ms.roles && ARRAY['finance','finance_lead']::text[] AND (m.legal_entity_ids IS NULL OR $1 = ANY(m.legal_entity_ids))", [legalEntityId])).rows.map((r) => r.member_id);
}

export function plusDays(date: string, n: number): string {
  return addDays(date, n);
}

export function waterfallOf(items: { id: string; seq: number; label: string; amount: string; due_date: string | null }[], net: string, asOf: string) {
  return applyWaterfall(items.map((i) => ({ id: i.id, seq: i.seq, label: i.label, amount: money(i.amount)!, due_date: dateStr(i.due_date) })), net, asOf);
}
