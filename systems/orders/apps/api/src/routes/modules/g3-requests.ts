/**
 * G3 · Yêu cầu thu (M17) và tài khoản nhận (AC16; đặc tả mục 7, 21).
 * - Yêu cầu thu KHÔNG tạo tiền. Số tiền ≤ phần còn của các đợt (trừ yêu cầu đang hiệu lực khác). Tài khoản nhận lấy từ phiên bản
 *   đang áp dụng của pháp nhân (người dùng không nhập tài khoản tuỳ ý). Mã PR-xxx-nn, tham chiếu "DEMO DH202 DOT1" duy nhất.
 * - Thay số tiền/tài khoản → yêu cầu mới (supersedes_id) và yêu cầu cũ "Đã thay thế" (liên kết cũ hết hiệu lực).
 * - Tài khoản nhận: đề xuất → xác minh độc lập (người khác người đề nghị, có xác thực lại) → giám đốc duyệt có MFA → áp dụng;
 *   yêu cầu thu đang dùng bản cũ được thay thế bằng yêu cầu mới (mã mới, tham chiếu mới) và báo người lập.
 *   Chỉ lưu số tài khoản đã che + tham chiếu kho bí mật; không bao giờ lưu/trả số đầy đủ.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zPositiveMoney, zReason } from "@taki/contracts";
import { D, assertTransition, dstr, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, money, sendOk } from "../../http";
import { financeScopeSql, maskAccount, orderVisibilitySql, requireOrder } from "../../lib/access";
import { actorCanDecide, approversFor, createApprovalRequest, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { loadOrderMoney } from "../../lib/ledger";
import { ACCOUNT_STATUS_LABEL, accountHash, activeAccountVersion, actorFromDecision, actorOf, audit, businessDate, INST_COLS, issuePaymentRequest, mapToActive, notifyMembers, outbox, PR_STATUS_LABEL, realignRequestsToSchedule, requestableFor, vnd, type Actor, type InstallmentRow } from "./g3-shared";
import { registerConsumer } from "@taki/runtime";

const CHANNELS = ["portal", "email", "sms", "zalo"] as const;
const CHANNEL_LABEL: Record<string, string> = { portal: "Cổng khách", email: "Email", sms: "SMS", zalo: "Zalo" };

interface PrRow {
  id: string;
  code: string;
  legal_entity_id: string;
  order_id: string;
  installment_ids: string[];
  amount: string;
  currency: string;
  receiving_account_version_id: string;
  reference: string;
  expires_at: string;
  status: string;
  channels: string[];
  supersedes_id: string | null;
  revoke_reason: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  dataset: string;
  created_by: string;
  created_at: string;
  version: number;
}

function canSeeRequests(ctx: Ctx) {
  ctx.requireAny("payment_request.create", "payment_request.revoke", "receipt.read", "ar.read");
}

async function loadPr(ctx: Ctx, id: string): Promise<PrRow & { order_code: string; customer_name: string; order_currency: string }> {
  const params: unknown[] = [id];
  const cond = orderVisibilitySql(ctx, "o", params);
  const row = (await ctx.q<PrRow & { order_code: string; customer_name: string; order_currency: string }>(`SELECT p.*, o.code AS order_code, o.currency AS order_currency, c.display_name AS customer_name FROM payment_requests p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id WHERE (p.id = $1 OR p.code = $1) AND ${cond}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

function expiresAt(ctx: Ctx, days: number): string {
  return new Date(ctx.now().getTime() + days * 86_400_000).toISOString();
}

// ---------------------------------------------------------------- Tài khoản nhận: thay thế yêu cầu thu khi áp dụng bản mới

async function replaceRequestsForAccount(q: Parameters<typeof issuePaymentRequest>[0], a: Actor, newVersionId: string, oldVersionIds: string[]) {
  if (!oldVersionIds.length) return [] as { old: string; new: string | null }[];
  const prs = (await q.query<PrRow>("SELECT * FROM payment_requests WHERE receiving_account_version_id = ANY($1) AND status = 'active' ORDER BY code FOR UPDATE", [oldVersionIds])).rows;
  const asOf = await businessDate(q, a.tenantId, a.at);
  const out: { old: string; new: string | null }[] = [];
  for (const p of prs) {
    const order = (await q.query<{ id: string; code: string; legal_entity_id: string; currency: string; dataset: string }>("SELECT id, code, legal_entity_id, currency, dataset FROM orders WHERE id = $1", [p.order_id])).rows[0];
    const all = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1`, [p.order_id])).rows;
    const m = (await loadOrderMoney(q, [p.order_id], asOf)).get(p.order_id)!;
    const cur = mapToActive(p.installment_ids, all, m.schedule_version_id);
    const r = await requestableFor(q, p.order_id, cur.map((x) => x.id), asOf, [p.id]);
    const amount = D(money(p.amount)!).lte(D(r.available)) ? money(p.amount)! : r.available;
    assertTransition("payment_request", p.status, D(amount).gt(0) ? "superseded" : "revoked");
    if (D(amount).lte(0)) {
      await q.query("UPDATE payment_requests SET status = 'revoked', revoke_reason = $2, revoked_at = $3, revoked_by = $4, version = version + 1 WHERE id = $1", [p.id, "Đổi tài khoản nhận; các đợt đã thu đủ nên không tạo yêu cầu thay thế", a.at, a.memberId]);
      await audit(q, a, { action: "payment_request.revoked", object_type: "payment_request", object_id: p.id, legal_entity_id: p.legal_entity_id, summary: `Thu hồi ${p.code} khi áp dụng tài khoản nhận mới (không còn phần phải thu)` });
      out.push({ old: p.code, new: null });
      continue;
    }
    const installments = cur;
    await q.query("UPDATE payment_requests SET status = 'superseded', revoke_reason = $2, revoked_at = $3, revoked_by = $4, version = version + 1 WHERE id = $1", [p.id, "Tài khoản nhận đã đổi sang phiên bản mới; liên kết cũ hết hiệu lực", a.at, a.memberId]);
    const remainingMs = Math.max(Date.parse(iso(p.expires_at)!) - Date.parse(a.at), 3 * 86_400_000);
    const issued = await issuePaymentRequest(q, a, { order, installmentIds: installments.map((x) => x.id), groups: installments.map((x) => x.group_no), amount, channels: p.channels, expiresAt: new Date(Date.parse(a.at) + remainingMs).toISOString(), account: { version_id: newVersionId }, supersedesId: p.id, note: `Thay thế ${p.code} do đổi tài khoản nhận` });
    await audit(q, a, { action: "payment_request.superseded", object_type: "payment_request", object_id: p.id, legal_entity_id: p.legal_entity_id, summary: `${p.code} được thay bằng ${issued.code} (tham chiếu mới ${issued.reference}) do đổi tài khoản nhận`, before: { reference: p.reference, receiving_account_version_id: p.receiving_account_version_id }, after: { replacement: issued.code, reference: issued.reference, receiving_account_version_id: newVersionId } });
    await outbox(q, a, { aggregate_type: "payment_request", aggregate_id: p.id, aggregate_version: p.version + 1, type: "PaymentRequestSuperseded", legal_entity_id: p.legal_entity_id, payload: { payment_request_id: p.id, replacement_id: issued.id, reason: "receiving_account_changed" } });
    await notifyMembers(q, a, [p.created_by], { kind: "payment_request.replaced", title: `${p.code} đã được thay bằng ${issued.code} do đổi tài khoản nhận; gửi lại hướng dẫn cho khách`, link: "/payment-requests", object_type: "payment_request", object_id: issued.id });
    out.push({ old: p.code, new: issued.code });
  }
  return out;
}

export function registerRequestHandlers() {
  // G1 duyệt điều chỉnh đơn → lịch thu phiên bản mới (adjustment_id), lịch cũ "Đã thay thế": yêu cầu thu đang hiệu lực trỏ đợt cũ
  // được nối/thay thế/thu hồi theo lịch mới (idempotent theo inbox_receipts; chỉ xử lý yêu cầu còn "Đang hiệu lực").
  registerConsumer({
    name: "g3.payment_requests_on_order_adjusted",
    types: ["OrderAdjusted"],
    async handle(q, e, now) {
      const orderId = String(e.payload?.order_id ?? e.aggregate_id);
      const a: Actor = { tenantId: e.tenant_id, memberId: "system:g3", name: "Hệ thống (Thu tiền)", type: "system", traceId: e.correlation_id, at: now };
      await realignRequestsToSchedule(q, a, orderId, `điều chỉnh ${e.payload?.adjustment_code ?? "đơn"}`);
    }
  });
  registerApprovalHandler("receiving_account_version", {
    label: "Tài khoản nhận",
    async snapshot(q, objectId) {
      const v = (await q.query<any>("SELECT v.*, a.code AS account_code, a.legal_entity_id, a.current_version_id FROM receiving_account_versions v JOIN receiving_accounts a ON a.id = v.account_id WHERE v.id = $1", [objectId])).rows[0];
      if (!v) throw new DomainError("NOT_FOUND");
      const cur = v.current_version_id ? (await q.query<any>("SELECT version, bank_name, account_name, account_no_masked FROM receiving_account_versions WHERE id = $1", [v.current_version_id])).rows[0] : null;
      const affected = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM payment_requests WHERE receiving_account_version_id IN (SELECT id FROM receiving_account_versions WHERE account_id = $1 AND status = 'active') AND status = 'active'", [v.account_id])).rows[0]?.n ?? 0;
      return {
        version: ["proposed", "verified", "pending_approval"].includes(v.status) ? Number(v.version) : 0,
        content_hash: accountHash(v),
        amount: null,
        legal_entity_id: v.legal_entity_id,
        order_id: null,
        code: `${v.account_code} v${v.version}`,
        preview: {
          status: v.status,
          bank_name: v.bank_name,
          account_name: v.account_name,
          account_no_masked: v.account_no_masked,
          independently_verified: Boolean(v.verified_by),
          verification_method: v.verification?.method ?? null,
          current: cur ? { version: cur.version, bank_name: cur.bank_name, account_name: cur.account_name, account_no_masked: cur.account_no_masked } : null,
          active_requests_to_replace: affected,
          gate: v.verified_by ? null : "Chưa xác minh độc lập: không duyệt được cho tới khi người khác người đề nghị xác minh qua kênh độc lập"
        }
      };
    },
    async onApproved(q, req: ApprovalRow, d) {
      const v = (await q.query<any>("SELECT v.*, a.code AS account_code, a.legal_entity_id, a.current_version_id FROM receiving_account_versions v JOIN receiving_accounts a ON a.id = v.account_id WHERE v.id = $1 FOR UPDATE", [req.object_id])).rows[0];
      if (!v) throw new DomainError("NOT_FOUND");
      if (!v.verified_by) throw new DomainError("GATE_FAILED", `${v.account_code} v${v.version} chưa được xác minh độc lập; chưa thể duyệt áp dụng`, { context: { missing: [{ key: "independent_verification", label: "Xác minh độc lập bởi người khác người đề nghị (gọi lại số đã đăng ký, thư xác nhận ngân hàng...)" }] } });
      if (d.decided_by === v.verified_by) throw new DomainError("SEGREGATION_VIOLATION", "Người xác minh không đồng thời là người duyệt áp dụng tài khoản nhận");
      if (!["verified", "proposed", "pending_approval"].includes(v.status)) throw new DomainError("CONFLICT", `Phiên bản đang ở trạng thái ${ACCOUNT_STATUS_LABEL[v.status] ?? v.status}`);
      const a = await actorFromDecision(q, d);
      const olds = (await q.query<{ id: string; version: number }>("SELECT id, version FROM receiving_account_versions WHERE account_id = $1 AND status = 'active' AND id <> $2", [v.account_id, v.id])).rows;
      for (const o of olds) await q.query("UPDATE receiving_account_versions SET status = 'superseded' WHERE id = $1", [o.id]);
      await q.query("UPDATE receiving_account_versions SET status = 'active', approved_by = $2, approval_id = $3, activated_at = $4 WHERE id = $1", [v.id, d.decided_by, req.id, d.at]);
      await q.query("UPDATE receiving_accounts SET current_version_id = $2 WHERE id = $1", [v.account_id, v.id]);
      const replaced = await replaceRequestsForAccount(q, a, v.id, olds.map((o) => o.id));
      await audit(q, a, { action: "receiving_account.activated", object_type: "receiving_account_version", object_id: v.id, legal_entity_id: v.legal_entity_id, summary: `Áp dụng ${v.account_code} v${v.version} (${v.bank_name} ${v.account_no_masked}); ${replaced.length} yêu cầu thu dùng bản cũ đã được thay thế/thu hồi`, before: { versions: olds.map((o) => o.version) }, after: { version: v.version, replaced } });
      await outbox(q, a, { aggregate_type: "receiving_account", aggregate_id: v.account_id, aggregate_version: Number(v.version), type: "ReceivingAccountChanged", legal_entity_id: v.legal_entity_id, payload: { account_id: v.account_id, version_id: v.id, version: Number(v.version), replaced_requests: replaced } });
      const fin = await approversFor(q, ["finance", "finance_lead"], v.legal_entity_id, null);
      await notifyMembers(q, a, fin, { kind: "receiving_account.activated", title: `${v.account_code} v${v.version} đã áp dụng; ${replaced.length} yêu cầu thu được thay thế`, link: "/payments/accounts", object_type: "receiving_account_version", object_id: v.id });
    },
    async onRejected(q, req, d) {
      const v = (await q.query<{ status: string; version: number; account_id: string }>("SELECT status, version, account_id FROM receiving_account_versions WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
      if (!v || !["proposed", "verified", "pending_approval"].includes(v.status)) return;
      await q.query("UPDATE receiving_account_versions SET status = 'rejected' WHERE id = $1", [req.object_id]);
      const a = await actorFromDecision(q, d);
      await audit(q, a, { action: "receiving_account.rejected", object_type: "receiving_account_version", object_id: req.object_id, legal_entity_id: req.legal_entity_id, summary: `Không áp dụng phiên bản tài khoản nhận v${v.version} (${req.code}); bản hiện hành giữ nguyên`, reason: d.reason });
    },
    link: () => "/payments/accounts"
  });
}

// ---------------------------------------------------------------- Trình bày

async function presentRequests(ctx: Ctx, rows: (PrRow & { order_code: string; customer_name: string; order_currency: string })[]) {
  const asOf = ctx.today();
  const orderIds = [...new Set(rows.map((r) => r.order_id))];
  const moneyMap = orderIds.length ? await ctx.tx((q) => loadOrderMoney(q, orderIds, asOf)) : new Map();
  const insts = orderIds.length ? await ctx.q<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = ANY($1)`, [orderIds]) : [];
  const accVersions = rows.length ? await ctx.q<{ id: string; version: number; bank_name: string; account_name: string; account_no_masked: string; status: string; account_code: string }>("SELECT v.id, v.version, v.bank_name, v.account_name, v.account_no_masked, v.status, a.code AS account_code FROM receiving_account_versions v JOIN receiving_accounts a ON a.id = v.account_id WHERE v.id = ANY($1)", [[...new Set(rows.map((r) => r.receiving_account_version_id))]]) : [];
  const disputes = orderIds.length ? await ctx.q<{ order_id: string; code: string; amount: string; status: string }>("SELECT order_id, code, amount, status FROM disputes WHERE order_id = ANY($1) AND status IN ('open','reviewing')", [orderIds]) : [];
  const codes = rows.length ? await ctx.q<{ id: string; code: string; supersedes_id: string | null }>("SELECT id, code, supersedes_id FROM payment_requests WHERE id = ANY($1) OR supersedes_id = ANY($1)", [rows.map((r) => r.id).concat(rows.map((r) => r.supersedes_id).filter(Boolean) as string[])]) : [];
  const people = await membersLite(ctx, rows.flatMap((r) => [r.created_by, r.revoked_by]));
  const now = ctx.now().getTime();
  return rows.map((p) => {
    const m = moneyMap.get(p.order_id);
    const all = insts.filter((i) => i.order_id === p.order_id);
    const cur = mapToActive(p.installment_ids, all, m?.schedule_version_id ?? null);
    const states = cur.map((c) => m?.installments.find((x: any) => x.id === c.id)).filter(Boolean) as { id: string; label: string | null; remaining: string; due_date: string | null; days_overdue: number | null; bucket: string }[];
    const overdueDays = states.reduce((mx, s) => (s.days_overdue && D(s.remaining).gt(0) ? Math.max(mx, s.days_overdue) : mx), 0);
    const dispute = disputes.find((x) => x.order_id === p.order_id) ?? null;
    const expired = p.status === "active" && Date.parse(iso(p.expires_at)!) < now;
    const display = p.status !== "active" ? p.status : expired ? "expired" : overdueDays > 0 && !dispute ? "overdue" : "active";
    const acc = accVersions.find((v) => v.id === p.receiving_account_version_id) ?? null;
    const accOut = acc ? maskAccount(ctx, { account_code: acc.account_code, version: acc.version, bank_name: acc.bank_name, account_name: acc.account_name, account_no_masked: acc.account_no_masked, status: acc.status, current: acc.status === "active" }) : null;
    const groupsLabel = [...new Set(cur.map((c) => c.label.split(" · ")[0]))].join(", ");
    const remaining = states.reduce((s, x) => s.plus(D(x.remaining)), D(0));
    return {
      id: p.id,
      code: p.code,
      order: { id: p.order_id, code: p.order_code },
      customer_name: p.customer_name,
      installments: cur.map((c) => ({ id: c.id, seq: c.seq, label: c.label, due_date: dateStr(c.due_date), remaining: states.find((s) => s.id === c.id)?.remaining ?? null })),
      installments_label: groupsLabel || "Không gắn đợt",
      amount: money(p.amount),
      currency: p.currency,
      reference: p.reference,
      expires_at: iso(p.expires_at),
      status: p.status,
      display_status: display,
      display_label: PR_STATUS_LABEL[display] ?? display,
      overdue_days: overdueDays || null,
      remaining_of_installments: dstr(remaining),
      covered_by_ledger: p.status === "active" && cur.length > 0 && remaining.lte(0),
      dispute: dispute ? { code: dispute.code, amount: money(dispute.amount), status: dispute.status } : null,
      channels: p.channels.map((c) => ({ key: c, label: CHANNEL_LABEL[c] ?? c })),
      receiving_account: accOut,
      account_outdated: acc ? acc.status !== "active" : false,
      supersedes: p.supersedes_id ? codes.find((c) => c.id === p.supersedes_id)?.code ?? null : null,
      superseded_by: codes.find((c) => c.supersedes_id === p.id)?.code ?? null,
      revoke_reason: p.revoke_reason,
      revoked_at: iso(p.revoked_at),
      revoked_by: lite(people, p.revoked_by),
      created_by: lite(people, p.created_by),
      created_at: iso(p.created_at),
      dataset: p.dataset,
      version: p.version,
      can_revoke: ctx.has("payment_request.revoke") && ["active", "draft"].includes(p.status),
      can_replace: (ctx.has("payment_request.create") || ctx.has("payment_request.revoke")) && p.status === "active"
    };
  });
}

async function accountsFor(ctx: Ctx) {
  const params: unknown[] = [];
  const cond = financeScopeSql(ctx, "a", params);
  const accounts = await ctx.q<{ id: string; code: string; legal_entity_id: string; purpose: string; currency: string; current_version_id: string | null; status: string; le_name: string }>(`SELECT a.id, a.code, a.legal_entity_id, a.purpose, a.currency, a.current_version_id, a.status, l.short_name AS le_name FROM receiving_accounts a JOIN legal_entities l ON l.id = a.legal_entity_id WHERE ${cond} ORDER BY a.code`, params);
  if (!accounts.length) return [];
  const versions = await ctx.q<any>("SELECT id, account_id, version, bank_name, account_name, account_no_masked, secret_ref, is_simulated, status, proposed_by, proposed_at, verification, verified_by, verified_at, approved_by, approval_id, activated_at, reason FROM receiving_account_versions WHERE account_id = ANY($1) ORDER BY version DESC", [accounts.map((a) => a.id)]);
  const approvals = versions.length ? await ctx.q<ApprovalRow & { decided_at: string | null }>("SELECT * FROM approval_requests WHERE object_type = 'receiving_account_version' AND object_id = ANY($1) ORDER BY created_at DESC", [versions.map((v: any) => v.id)]) : [];
  const prCounts = await ctx.q<{ receiving_account_version_id: string; n: number }>("SELECT receiving_account_version_id, count(*)::int AS n FROM payment_requests WHERE status = 'active' AND receiving_account_version_id = ANY($1) GROUP BY receiving_account_version_id", [versions.map((v: any) => v.id)]);
  const people = await membersLite(ctx, versions.flatMap((v: any) => [v.proposed_by, v.verified_by, v.approved_by]).concat(approvals.map((a) => a.requested_by)));
  const out = [];
  for (const a of accounts) {
    const vs = [];
    for (const v of versions.filter((x: any) => x.account_id === a.id)) {
      const ap = approvals.find((x) => x.object_id === v.id) ?? null;
      const right = ap && ap.state === "pending" ? await actorCanDecide(ctx, { ...ap, amount: money(ap.amount) }) : null;
      const masked = maskAccount(ctx, { account_no_masked: v.account_no_masked, beneficiary_masked: null as string | null });
      vs.push({
        id: v.id,
        version: v.version,
        bank_name: v.bank_name,
        account_name: v.account_name,
        account_no_masked: masked.account_no_masked,
        has_secret_ref: Boolean(v.secret_ref),
        is_simulated: v.is_simulated,
        status: v.status,
        status_label: ACCOUNT_STATUS_LABEL[v.status] ?? v.status,
        reason: v.reason,
        proposed_by: lite(people, v.proposed_by),
        proposed_at: iso(v.proposed_at),
        verification: v.verification ? { method: v.verification.method ?? null, note: v.verification.note ?? null } : null,
        verified_by: lite(people, v.verified_by),
        verified_at: iso(v.verified_at),
        approved_by: lite(people, v.approved_by),
        activated_at: iso(v.activated_at),
        active_requests: prCounts.find((c) => c.receiving_account_version_id === v.id)?.n ?? 0,
        approval: ap ? { id: ap.id, code: ap.code, state: ap.state, version: ap.version, content_hash: ap.content_hash, require_step_up: ap.require_step_up, due_at: iso(ap.due_at), approver_roles: ap.approver_roles, can_decide: right?.ok ?? false, cannot_decide_reason: right ? (right.ok ? null : right.reason) : "Đã có quyết định" } : null,
        can_verify: ctx.has("bank_account.verify") && v.status === "proposed" && v.proposed_by !== ctx.member.id,
        cannot_verify_reason: !ctx.has("bank_account.verify") ? "Cần quyền xác minh tài khoản nhận" : v.status !== "proposed" ? "Phiên bản không ở bước chờ xác minh" : v.proposed_by === ctx.member.id ? "Người đề nghị không tự xác minh (cần người khác, qua kênh độc lập)" : null
      });
    }
    const open = vs.find((v) => ["proposed", "verified", "pending_approval"].includes(v.status)) ?? null;
    out.push({ id: a.id, code: a.code, purpose: a.purpose, currency: a.currency, status: a.status, legal_entity: { id: a.legal_entity_id, short_name: a.le_name }, current: vs.find((v) => v.id === a.current_version_id) ?? null, open_proposal: open, versions: vs, can_propose: ctx.has("bank_account.propose") && !open, cannot_propose_reason: !ctx.has("bank_account.propose") ? "Cần quyền đề xuất tài khoản nhận" : open ? `Đang có đề xuất v${open.version} chờ xử lý` : null });
  }
  return out;
}

async function requireAccountVersion(ctx: Ctx, versionId: string) {
  const params: unknown[] = [versionId];
  const cond = financeScopeSql(ctx, "a", params);
  const v = (await ctx.q<any>(`SELECT v.*, a.code AS account_code, a.legal_entity_id FROM receiving_account_versions v JOIN receiving_accounts a ON a.id = v.account_id WHERE v.id = $1 AND ${cond}`, params))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  return v;
}

export async function registerRequestRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------ Yêu cầu thu: danh sách
  app.get("/api/v1/payment-requests", async (req, reply) => {
    const ctx = req.ctx;
    canSeeRequests(ctx);
    const qy = z.object({ order_id: z.string().max(80).optional(), status: z.string().max(30).optional(), dataset: z.string().max(20).optional(), q: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = orderVisibilitySql(ctx, "o", params);
    if (qy.order_id) {
      params.push(qy.order_id);
      where += ` AND (o.id = $${params.length} OR o.code = $${params.length})`;
    }
    const ds = qy.dataset ?? "DEMO-A";
    if (ds !== "all") {
      params.push(ds);
      where += ` AND p.dataset = $${params.length}`;
    }
    if (qy.q) {
      params.push(`%${qy.q.trim().toLowerCase()}%`);
      where += ` AND (lower(p.code) LIKE $${params.length} OR lower(o.code) LIKE $${params.length} OR lower(p.reference) LIKE $${params.length})`;
    }
    const rows = await ctx.q<PrRow & { order_code: string; customer_name: string; order_currency: string }>(`SELECT p.*, o.code AS order_code, o.currency AS order_currency, c.display_name AS customer_name FROM payment_requests p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id WHERE ${where} ORDER BY (p.status = 'active') DESC, p.code`, params);
    let items = await presentRequests(ctx, rows);
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.display_status] = (counts[i.display_status] ?? 0) + 1;
    if (qy.status && qy.status !== "all") items = items.filter((i) => i.display_status === qy.status || (qy.status === "active" && i.status === "active"));
    const total = items.reduce((s, i) => s.plus(D(i.amount ?? "0")), D(0));
    return sendOk(reply, { items, counts, totals: { count: items.length, amount: dstr(total), note: "Tổng yêu cầu thu không phải số đã thu" }, dataset: ds, can_create: ctx.has("payment_request.create") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  // Đơn có thể lập yêu cầu thu (đã xác nhận, còn phải thu) trong phạm vi
  app.get("/api/v1/payment-requests/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payment_request.create");
    const qy = z.object({ dataset: z.string().max(20).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = `${orderVisibilitySql(ctx, "o", params)} AND o.status = 'confirmed'`;
    if (qy.dataset && qy.dataset !== "all") {
      params.push(qy.dataset);
      where += ` AND o.dataset = $${params.length}`;
    }
    const orders = await ctx.q<{ id: string; code: string; currency: string; customer_name: string; dataset: string }>(`SELECT o.id, o.code, o.currency, o.dataset, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${where} ORDER BY o.code`, params);
    const m = orders.length ? await ctx.tx((q) => loadOrderMoney(q, orders.map((o) => o.id), ctx.today())) : new Map();
    return sendOk(reply, { orders: orders.map((o) => ({ ...o, receivable: m.get(o.id)?.ledger.receivable ?? null, obligation: m.get(o.id)?.ledger.obligation ?? null })).filter((o) => o.receivable && D(o.receivable).gt(0)), validity_days: ctx.setting("payment_request_validity_days", 7), channels: CHANNELS.map((c) => ({ key: c, label: CHANNEL_LABEL[c] })) }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // Xem trước nội dung yêu cầu thu: đợt còn phải thu, yêu cầu đang mở, tài khoản nhận (bản che), tham chiếu dự kiến
  app.get("/api/v1/payment-requests/preview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payment_request.create");
    const qy = z.object({ order_id: z.string().min(1).max(80) }).parse(req.query ?? {});
    const order = await requireOrder(ctx, qy.order_id, "edit");
    const info = (await ctx.q<{ code: string; currency: string; status: string; dataset: string; legal_entity_id: string; customer_name: string }>("SELECT o.code, o.currency, o.status, o.dataset, o.legal_entity_id, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1", [order.id]))[0];
    const out = await ctx.tx(async (q) => {
      const r = await requestableFor(q, order.id, [], ctx.today());
      const rows = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1`, [order.id])).rows;
      const prs = (await q.query<{ id: string; code: string; amount: string; installment_ids: string[] }>("SELECT id, code, amount, installment_ids FROM payment_requests WHERE order_id = $1 AND status = 'active'", [order.id])).rows;
      let acc: Awaited<ReturnType<typeof activeAccountVersion>> | null = null;
      let accError: string | null = null;
      try {
        acc = await activeAccountVersion(q, info.legal_entity_id, info.currency);
      } catch (e) {
        accError = (e as Error).message;
      }
      return {
        installments: r.installments.map((i) => {
          const open = prs.filter((p) => mapToActive(p.installment_ids, rows, r.active_version_id).some((x) => x.id === i.id));
          return { id: i.id, seq: i.seq, group_no: i.group_no, label: i.label, amount: i.amount, due_date: i.due_date, remaining: i.remaining, bucket: i.bucket, days_overdue: i.days_overdue, open_requests: open.map((p) => ({ code: p.code, amount: money(p.amount) })) };
        }),
        account: acc,
        account_error: accError
      };
    });
    return sendOk(reply, { order: { id: order.id, code: info.code, currency: info.currency, status: info.status, dataset: info.dataset, customer_name: info.customer_name }, installments: out.installments, receiving_account: out.account ? maskAccount(ctx, { ...out.account, account_no_masked: out.account.account_no_masked }) : null, receiving_account_error: out.account_error, validity_days: ctx.setting("payment_request_validity_days", 7), channels: CHANNELS.map((c) => ({ key: c, label: CHANNEL_LABEL[c] })), support_channel: "Tài chính TAKI Demo (kênh hỗ trợ trong cổng khách)", note: "Yêu cầu thu không phải giao dịch đã thu; tiền chỉ được tính khi có giao dịch nguồn đã xác nhận." }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ Tạo yêu cầu thu
  app.post("/api/v1/payment-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /payment-requests", async () => {
      const ctx = req.ctx;
      ctx.require("payment_request.create");
      const body = z.strictObject({ order_id: z.string().min(1).max(80), installment_ids: z.array(z.string().min(1).max(80)).min(1, "Chọn ít nhất một đợt").max(24), amount: zPositiveMoney, channels: z.array(z.enum(CHANNELS)).min(1, "Chọn ít nhất một kênh").max(4), expires_in_days: z.number().int().min(1).max(60).optional(), receiving_account_id: z.string().max(80).nullable().optional(), note: z.string().trim().max(500).nullable().optional() }).parse(req.body ?? {});
      const order = await requireOrder(ctx, body.order_id, "edit");
      if (order.status !== "confirmed") throw new DomainError("GATE_FAILED", "Chỉ lập yêu cầu thu cho đơn đã xác nhận", { context: { missing: [{ key: "order_confirmed", label: "Đơn đã xác nhận" }] } });
      if (order.currency === "VND" && !D(body.amount).isInteger()) throw new DomainError("VALIDATION_FAILED", "Số tiền VND phải là số nguyên đồng", { fieldErrors: { amount: "Số nguyên đồng" } });
      const days = body.expires_in_days ?? ctx.setting("payment_request_validity_days", 7);
      const a = actorOf(ctx);
      const out = await ctx.tx(async (q) => {
        const r = await requestableFor(q, order.id, body.installment_ids, ctx.today());
        const chosen = r.installments.filter((i) => body.installment_ids.includes(i.id));
        if (chosen.length !== new Set(body.installment_ids).size) throw new DomainError("VALIDATION_FAILED", "Đợt không thuộc lịch thu đang hiệu lực của đơn", { fieldErrors: { installment_ids: "Chọn đợt của lịch hiện hành" } });
        if (D(body.amount).gt(D(r.available))) throw new DomainError("VALIDATION_FAILED", `Số tiền vượt phần còn có thể yêu cầu của các đợt: còn phải thu ${vnd(r.remaining, order.currency)}${D(r.open_requested).gt(0) ? `, đã có yêu cầu đang hiệu lực ${r.open.map((o) => o.code).join(", ")} ${vnd(r.open_requested, order.currency)}` : ""}; tối đa ${vnd(r.available, order.currency)}`, { fieldErrors: { amount: `Tối đa ${vnd(r.available, order.currency)}` }, context: { remaining: r.remaining, open_requested: r.open_requested, available: r.available, open: r.open } });
        const acc = await activeAccountVersion(q, order.legal_entity_id, order.currency, body.receiving_account_id ?? null);
        const issued = await issuePaymentRequest(q, a, { order, installmentIds: chosen.map((c) => c.id), groups: chosen.map((c) => c.group_no), amount: body.amount, channels: body.channels, expiresAt: expiresAt(ctx, days), account: acc, note: body.note ?? null });
        return { ...issued, account: acc };
      });
      ctx.emit({ to: "tenant", type: "payment_request.updated", data: { id: out.id } });
      const [item] = await presentRequests(ctx, [await loadPr(ctx, out.id)]);
      return { status: 201, body: { data: item, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Thu hồi
  app.post("/api/v1/payment-requests/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /payment-requests/:id/revoke", async () => {
      const ctx = req.ctx;
      ctx.require("payment_request.revoke");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const p = await loadPr(ctx, id);
      assertVersion(p.version, body.expected_version, p.code);
      assertTransition("payment_request", p.status, "revoked");
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE payment_requests SET status = 'revoked', revoke_reason = $3, revoked_at = $4, revoked_by = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [p.id, body.expected_version, body.reason, ctx.nowIso(), ctx.member.id]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `${p.code} vừa thay đổi; tải lại`, { currentVersion: p.version + 1 });
        await ctx.audit(q, { action: "payment_request.revoked", object_type: "payment_request", object_id: p.id, summary: `Thu hồi ${p.code} (${vnd(money(p.amount), p.currency)}, tham chiếu ${p.reference}); liên kết/QR cũ hết hiệu lực`, reason: body.reason, before: { status: p.status }, after: { status: "revoked" } });
        await ctx.outbox(q, { aggregate_type: "payment_request", aggregate_id: p.id, aggregate_version: p.version + 1, type: "PaymentRequestRevoked", payload: { payment_request_id: p.id, order_id: p.order_id, reason: body.reason } });
      });
      ctx.emit({ to: "tenant", type: "payment_request.updated", data: { id: p.id } });
      return { status: 200, body: { data: { id: p.id, code: p.code, status: "revoked", version: p.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Thay thế (đổi số tiền/hạn/kênh hoặc lấy tài khoản nhận mới)
  app.post("/api/v1/payment-requests/:id/replace", async (req, reply) =>
    withIdempotency(req, reply, "POST /payment-requests/:id/replace", async () => {
      const ctx = req.ctx;
      ctx.require("payment_request.create");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ amount: zPositiveMoney.optional(), expires_in_days: z.number().int().min(1).max(60).optional(), channels: z.array(z.enum(CHANNELS)).min(1).max(4).optional(), reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const p = await loadPr(ctx, id);
      await requireOrder(ctx, p.order_id, "edit");
      assertVersion(p.version, body.expected_version, p.code);
      assertTransition("payment_request", p.status, "superseded");
      const order = (await ctx.q<{ id: string; code: string; legal_entity_id: string; currency: string; dataset: string }>("SELECT id, code, legal_entity_id, currency, dataset FROM orders WHERE id = $1", [p.order_id]))[0];
      const a = actorOf(ctx);
      const out = await ctx.tx(async (q) => {
        const all = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1`, [p.order_id])).rows;
        const m = (await loadOrderMoney(q, [p.order_id], ctx.today())).get(p.order_id)!;
        const cur = mapToActive(p.installment_ids, all, m.schedule_version_id);
        const r = await requestableFor(q, p.order_id, cur.map((c) => c.id), ctx.today(), [p.id]);
        const amount = body.amount ?? money(p.amount)!;
        if (D(amount).gt(D(r.available))) throw new DomainError("VALIDATION_FAILED", `Số tiền vượt phần còn có thể yêu cầu (${vnd(r.available, p.currency)})`, { fieldErrors: { amount: `Tối đa ${vnd(r.available, p.currency)}` }, context: { available: r.available } });
        const acc = await activeAccountVersion(q, order.legal_entity_id, order.currency);
        const u = await q.query("UPDATE payment_requests SET status = 'superseded', revoke_reason = $3, revoked_at = $4, revoked_by = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [p.id, body.expected_version, body.reason, ctx.nowIso(), ctx.member.id]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `${p.code} vừa thay đổi; tải lại`, { currentVersion: p.version + 1 });
        const days = body.expires_in_days ?? ctx.setting("payment_request_validity_days", 7);
        const issued = await issuePaymentRequest(q, a, { order, installmentIds: cur.map((c) => c.id), groups: cur.map((c) => c.group_no), amount, channels: body.channels ?? p.channels, expiresAt: expiresAt(ctx, days), account: acc, supersedesId: p.id, note: body.reason });
        await ctx.audit(q, { action: "payment_request.superseded", object_type: "payment_request", object_id: p.id, summary: `${p.code} được thay bằng ${issued.code} (${vnd(amount, p.currency)}, tham chiếu ${issued.reference}); liên kết cũ hết hiệu lực`, reason: body.reason, before: { amount: money(p.amount), reference: p.reference }, after: { replacement: issued.code, amount, reference: issued.reference } });
        await ctx.outbox(q, { aggregate_type: "payment_request", aggregate_id: p.id, aggregate_version: p.version + 1, type: "PaymentRequestSuperseded", payload: { payment_request_id: p.id, replacement_id: issued.id } });
        return issued;
      });
      ctx.emit({ to: "tenant", type: "payment_request.updated", data: { id: out.id } });
      return { status: 201, body: { data: { id: out.id, code: out.code, reference: out.reference, supersedes: p.code }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Tài khoản nhận
  app.get("/api/v1/receiving-accounts", async (req, reply) => {
    const ctx = req.ctx;
    const items = await accountsFor(ctx);
    return sendOk(reply, { items, note: "Chỉ hiển thị số tài khoản đã che; số đầy đủ nằm trong kho bí mật, không lưu trong ứng dụng." }, ctx.meta({ as_of: ctx.nowIso(), completeness: ctx.scope === "legal_entity" ? "complete" : "partial", warnings: ctx.scope === "legal_entity" ? [] : ["Tài khoản nhận chỉ hiển thị cho vai trò có phạm vi pháp nhân (tài chính, giám đốc, kế toán)"] }));
  });

  app.post("/api/v1/receiving-accounts/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /receiving-accounts/:id/versions", async () => {
      const ctx = req.ctx;
      ctx.require("bank_account.propose");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ bank_name: z.string().trim().min(2).max(120), account_name: z.string().trim().min(2).max(160), account_no_last4: z.string().regex(/^\d{4}$/, "Nhập đúng 4 chữ số cuối"), secret_ref: z.string().trim().regex(/^vault:\/\/[\w./-]{3,200}$/, "Tham chiếu kho bí mật dạng vault://..."), reason: zReason }).parse(req.body ?? {});
      const params: unknown[] = [id];
      const cond = financeScopeSql(ctx, "a", params);
      const acc = (await ctx.q<{ id: string; code: string; legal_entity_id: string }>(`SELECT a.id, a.code, a.legal_entity_id FROM receiving_accounts a WHERE (a.id = $1 OR a.code = $1) AND ${cond}`, params))[0];
      if (!acc) throw new DomainError("NOT_FOUND");
      const out = await ctx.tx(async (q) => {
        const open = (await q.query<{ version: number }>("SELECT version FROM receiving_account_versions WHERE account_id = $1 AND status IN ('proposed','verified','pending_approval') FOR UPDATE", [acc.id])).rows[0];
        if (open) throw new DomainError("CONFLICT", `${acc.code} đang có đề xuất v${open.version} chờ xử lý; hoàn tất hoặc từ chối trước khi đề xuất bản mới`);
        const n = ((await q.query<{ v: number | null }>("SELECT max(version) AS v FROM receiving_account_versions WHERE account_id = $1", [acc.id])).rows[0]?.v ?? 0) + 1;
        const vid = newId("racv");
        const masked = `${ctx.isDemoTenant ? "DEMO " : ""}•••• ${body.account_no_last4}`;
        await q.query("INSERT INTO receiving_account_versions (id, tenant_id, account_id, version, bank_name, account_name, account_no_masked, secret_ref, is_simulated, status, proposed_by, proposed_at, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'proposed',$10,$11,$12)", [vid, ctx.tenant.id, acc.id, n, body.bank_name, body.account_name, masked, body.secret_ref, ctx.isDemoTenant, ctx.member.id, ctx.nowIso(), body.reason]);
        const hash = accountHash({ account_id: acc.id, version: n, bank_name: body.bank_name, account_no_masked: masked });
        const ap = await createApprovalRequest(q, ctx, { object_type: "receiving_account_version", object_id: vid, object_code: `${acc.code} v${n}`, order_id: null, object_version: n, content_hash: hash, title: `Đổi tài khoản nhận ${acc.code} v${n}`, summary: `${body.bank_name} ${masked}. Cần xác minh độc lập trước khi duyệt; yêu cầu thu cũ sẽ được thay thế khi áp dụng.`, amount: null, legal_entity_id: acc.legal_entity_id, due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString() });
        await q.query("UPDATE receiving_account_versions SET approval_id = $2 WHERE id = $1", [vid, ap.id]);
        await ctx.audit(q, { action: "receiving_account.proposed", object_type: "receiving_account_version", object_id: vid, summary: `Đề xuất ${acc.code} v${n}: ${body.bank_name} ${masked} (chỉ lưu bản che + tham chiếu kho bí mật)`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "receiving_account", aggregate_id: acc.id, aggregate_version: n, type: "ReceivingAccountProposed", payload: { account_id: acc.id, version_id: vid, version: n } });
        const verifiers = (await approversFor(q, ["finance", "finance_lead"], acc.legal_entity_id, ctx.member.id));
        await notifyMembers(q, actorOf(ctx), verifiers, { kind: "receiving_account.verify_needed", title: `${acc.code} v${n} cần xác minh độc lập trước khi giám đốc duyệt`, link: "/payments/accounts", object_type: "receiving_account_version", object_id: vid, category: "approval" });
        return { id: vid, version: n, approval: { id: ap.id, code: ap.code } };
      });
      return { status: 201, body: { data: { ...out, status: "proposed" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/receiving-account-versions/:id/verify", async (req, reply) =>
    withIdempotency(req, reply, "POST /receiving-account-versions/:id/verify", async () => {
      const ctx = req.ctx;
      ctx.require("bank_account.verify");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ method: z.string().trim().min(5, "Mô tả kênh xác minh độc lập").max(200), note: z.string().trim().max(1000).nullable().optional() }).parse(req.body ?? {});
      const v = await requireAccountVersion(ctx, id);
      if (v.proposed_by === ctx.member.id) {
        await ctx.tx((q) => ctx.audit(q, { action: "receiving_account.verify_denied", object_type: "receiving_account_version", object_id: v.id, summary: `Từ chối: người đề nghị tự xác minh ${v.account_code} v${v.version}`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", "Người đề nghị không tự xác minh tài khoản nhận; cần người khác xác minh qua kênh độc lập");
      }
      if (v.status !== "proposed") throw new DomainError("CONFLICT", `Phiên bản đang ở trạng thái "${ACCOUNT_STATUS_LABEL[v.status] ?? v.status}", không ở bước chờ xác minh`);
      const stepUpAt = ctx.requireStepUp();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE receiving_account_versions SET status = 'verified', verification = $2, verified_by = $3, verified_at = $4 WHERE id = $1 AND status = 'proposed' RETURNING id", [v.id, JSON.stringify({ method: body.method, note: body.note ?? null, step_up_at: stepUpAt }), ctx.member.id, ctx.nowIso()]);
        if (!u.rows.length) throw new DomainError("CONFLICT", "Phiên bản vừa thay đổi; tải lại");
        await ctx.audit(q, { action: "receiving_account.verified", object_type: "receiving_account_version", object_id: v.id, summary: `Xác minh độc lập ${v.account_code} v${v.version} (${v.bank_name} ${v.account_no_masked}) qua: ${body.method}`, reason: body.note ?? null });
        await ctx.outbox(q, { aggregate_type: "receiving_account", aggregate_id: v.account_id, aggregate_version: Number(v.version), type: "ReceivingAccountVerified", payload: { version_id: v.id } });
        const ap = v.approval_id ? (await q.query<{ approver_roles: string[] }>("SELECT approver_roles FROM approval_requests WHERE id = $1 AND state = 'pending'", [v.approval_id])).rows[0] : null;
        if (ap) {
          const who = await approversFor(q, ap.approver_roles, v.legal_entity_id, v.proposed_by);
          await notifyMembers(q, actorOf(ctx), who.filter((m) => m !== ctx.member.id), { kind: "receiving_account.verified", title: `${v.account_code} v${v.version} đã xác minh độc lập, có thể duyệt (cần MFA)`, link: `/approvals/${v.approval_id}`, object_type: "receiving_account_version", object_id: v.id, category: "approval" });
        }
      });
      return { status: 200, body: { data: { id: v.id, status: "verified", verified_by: ctx.member.id, verified_at: ctx.nowIso() }, meta: ctx.meta() } };
    }, { required: true })
  );
}
