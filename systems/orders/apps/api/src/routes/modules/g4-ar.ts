/**
 * G4 · Công nợ và tuổi nợ (M23, M39), nhắc thanh toán (M24). Đặc tả mục 10, 12, 13, 19; AC15, AC30.
 * - Tuổi nợ tính từ hạn TỪNG ĐỢT của lịch đang hiệu lực và số dư tại ngày chốt (ngày kinh doanh theo timezone doanh nghiệp),
 *   dùng chung loadOrderMoney (thác nước FIFO, D06). Đợt chưa có hạn: "Chưa xác định hạn", không vào quá hạn (AC15).
 *   Không gọi toàn bộ dư nợ là quá hạn. Tranh chấp hiển thị riêng, KHÔNG tự giảm nợ.
 * - Nhắc thu: tạo → gửi duyệt (handler "reminder") → đã duyệt chờ giờ gửi → gửi (mô phỏng, không gửi email thật).
 *   Ngay trước gửi kiểm tra lại: số dư, người nhận + quyền liên hệ mục đích thanh toán, tranh chấp, tần suất, giờ yên lặng.
 *   Tranh chấp mở → tạm dừng theo chính sách (không xoá nợ, AC30). Khách trả đủ → dừng chuỗi. Retry không gửi lại (dedupe_key).
 *   Lịch tự động (scheduler tick) chỉ chạy khi chính sách nhắc đã được duyệt bật tự động và không có lệnh dừng tự động hoá.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { AGING_BUCKETS, DomainError, zReason } from "@taki/contracts";
import { addDays, agingTotals, assertTransition, D, daysBetween, dstr, dsum, fold, isIsoDate, localParts, localToUtc, newId } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { registerSchedulerTick, writeAudit, writeOutbox, type RuntimeDeps } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { orderVisibilitySql, requireOrder } from "../../lib/access";
import { createApprovalRequest, expirePendingFor, registerApprovalHandler, actorCanDecide, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { loadOrderMoney } from "../../lib/ledger";
import type { ServerDeps } from "../../server";
import { BUCKET_LABEL, CHANNEL_LABEL, freeCode, hasAny, orderChildVisibilitySql, prefixFor, REMINDER_STATUS, REMINDER_TEMPLATES } from "./g4-shared";

const TZ_FALLBACK = "Asia/Ho_Chi_Minh";

/** "20000000" → "20.000.000 đ" (xử lý chuỗi, không qua số thực). */
export function vnd(v: string | null | undefined): string {
  if (v === null || v === undefined) return "Chưa xác định";
  const s = String(v);
  const neg = s.startsWith("-");
  const [i, f] = s.replace(/^-/, "").split(".");
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "−" : ""}${g}${f && /[1-9]/.test(f) ? `,${f.replace(/0+$/, "")}` : ""} đ`;
}
const dmy = (d: string | null) => (d ? d.split("-").reverse().join("/") : "chưa xác định hạn");

export function dueLabel(due: string | null, asOf: string, remaining: string): string {
  if (D(remaining).lte(0)) return "Đã thu đủ";
  if (!due) return "Chưa xác định hạn";
  if (asOf > due) return `Quá hạn ${daysBetween(due, asOf)} ngày`;
  if (asOf === due) return "Đến hạn hôm nay";
  return `Hạn ${due.slice(8, 10)}/${due.slice(5, 7)}`;
}

// =====================================================================================================================
// Nhắc thu: kiểm tra lại ngay trước gửi (dùng chung cho route và scheduler)
// =====================================================================================================================

export interface ReminderRow {
  id: string;
  tenant_id: string;
  legal_entity_id: string;
  code: string;
  order_id: string;
  installment_ids: string[];
  amount_snapshot: string;
  channel: string;
  recipient_contact_id: string | null;
  template_key: string;
  scheduled_at: string;
  status: string;
  pause_reason: string | null;
  sent_at: string | null;
  dedupe_key: string;
  approval_id: string | null;
  created_by: string;
  created_at: string;
  dataset: string;
  version: number;
}

export interface Check { key: string; label: string; ok: boolean; detail: string; blocking: boolean }

export interface Evaluation {
  sendable: boolean;
  outcome: "send" | "pause" | "stop" | "block";
  block_reason: string | null;
  checks: Check[];
  remaining: string;
  snapshot_changed: boolean;
  installments: { id: string; label: string | null; due_date: string | null; amount: string; remaining: string; due_label: string; days_overdue: number | null }[];
  dispute: { id: string; code: string; status: string; amount: string } | null;
  recipient: { id: string; name: string; email_masked: string | null; can_contact_billing: boolean } | null;
  policy: Record<string, unknown> | null;
  message: { channel: string; channel_label: string; to: string | null; subject: string; body: string; content_hash: string };
}

function maskEmail(e: string | null | undefined): string | null {
  if (!e) return null;
  const [u, d] = e.split("@");
  return `${u.slice(0, 2)}•••@${d ?? ""}`;
}

function reminderHash(r: Pick<ReminderRow, "id" | "order_id" | "installment_ids" | "channel" | "recipient_contact_id" | "template_key" | "scheduled_at" | "amount_snapshot">): string {
  return contentHash({ reminder: r.id, order: r.order_id, installments: [...(r.installment_ids ?? [])].sort(), channel: r.channel, recipient: r.recipient_contact_id, template: r.template_key, scheduled_at: iso(r.scheduled_at), amount: money(r.amount_snapshot) });
}

async function activePolicy(q: Queryable) {
  return (await q.query<{ id: string; version: number; channels: string[]; max_per_week: number; min_days_between: number; stop_on_dispute: boolean; stop_on_paid: boolean; quiet_hours: string | null; auto_enabled: boolean; approved_by: string | null }>("SELECT id, version, channels, max_per_week, min_days_between, stop_on_dispute, stop_on_paid, quiet_hours, auto_enabled, approved_by FROM reminder_policies WHERE status = 'active' ORDER BY version DESC LIMIT 1")).rows[0] ?? null;
}

function inQuietHours(quiet: string | null, nowIso: string, tz: string): boolean {
  if (!quiet) return false;
  const m = quiet.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!m) return false;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  const cur = localParts(new Date(nowIso), tz).minutes;
  return start > end ? cur >= start || cur < end : cur >= start && cur < end;
}

export async function evaluateReminder(q: Queryable, r: ReminderRow, at: { nowIso: string; today: string; tz: string }, opts: { forSend: boolean }): Promise<Evaluation> {
  const checks: Check[] = [];
  const add = (key: string, label: string, ok: boolean, detail: string, blocking = true) => checks.push({ key, label, ok, detail, blocking });
  const order = (await q.query<{ id: string; code: string; customer_id: string; status: string; display_name: string; owner_member_id: string | null }>("SELECT o.id, o.code, o.customer_id, o.status, c.display_name, o.owner_member_id FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1", [r.order_id])).rows[0];
  const policy = await activePolicy(q);
  add("policy", "Chính sách nhắc đã duyệt", Boolean(policy?.approved_by), policy ? `Phiên bản ${policy.version}: tối đa ${policy.max_per_week} lần/tuần, cách nhau ≥ ${policy.min_days_between} ngày, giờ yên lặng ${policy.quiet_hours ?? "không"}` : "Chưa có chính sách nhắc đang áp dụng");
  add("channel", "Kênh được phép", Boolean(policy?.channels.includes(r.channel)), policy?.channels.includes(r.channel) ? `${CHANNEL_LABEL[r.channel] ?? r.channel} theo chính sách` : `Kênh ${CHANNEL_LABEL[r.channel] ?? r.channel} chưa được chính sách cho phép`);
  // Số dư mới nhất theo đợt (đọc lại ngay lúc kiểm tra)
  const m = (await loadOrderMoney(q, [r.order_id], at.today)).get(r.order_id);
  const items = (m?.installments ?? []).filter((i) => r.installment_ids.includes(i.id));
  const remaining = dstr(dsum(items.map((i) => i.remaining)));
  const paidAll = Boolean(m) && (items.length ? D(remaining).lte(0) : D(m!.ledger.receivable).lte(0));
  const changed = !D(remaining).eq(D(money(r.amount_snapshot)!));
  add("balance", "Số dư còn phải thu", !paidAll && items.length > 0, !items.length ? "Đợt nhắc không còn trong lịch thu đang hiệu lực: lập nhắc mới theo lịch hiện tại" : paidAll ? "Khách đã trả đủ các đợt: dừng chuỗi nhắc" : `Còn ${vnd(remaining)}${changed ? ` (khi lập là ${vnd(money(r.amount_snapshot))}; nội dung dùng số mới)` : ""}`);
  // Tranh chấp đang mở có yêu cầu tạm dừng nhắc
  const dispute = (await q.query<{ id: string; code: string; status: string; amount: string; pause_reminders: boolean }>("SELECT id, code, status, amount, pause_reminders FROM disputes WHERE order_id = $1 AND status IN ('open','reviewing') ORDER BY created_at LIMIT 1", [r.order_id])).rows[0] ?? null;
  const disputeBlocks = Boolean(dispute && (dispute.pause_reminders || policy?.stop_on_dispute));
  add("dispute", "Không có tranh chấp đang mở", !disputeBlocks, dispute ? `Tranh chấp ${dispute.code} ${dispute.status === "reviewing" ? "đang xem xét" : "đang mở"} (${vnd(money(dispute.amount))}): tạm dừng nhắc theo chính sách, không xoá nợ` : "Không có");
  // Người nhận và quyền liên hệ theo mục đích thanh toán
  const contact = r.recipient_contact_id ? (await q.query<{ id: string; customer_id: string; full_name: string; email: string | null; roles: string[]; can_contact_billing: boolean }>("SELECT id, customer_id, full_name, email, roles, can_contact_billing FROM customer_contacts WHERE id = $1", [r.recipient_contact_id])).rows[0] ?? null : null;
  const contactOk = Boolean(contact && order && contact.customer_id === order.customer_id && contact.can_contact_billing && contact.roles.some((x) => ["billing", "payer", "buyer"].includes(x)) && (r.channel !== "email" || contact.email));
  add("recipient", "Người nhận có quyền liên hệ mục đích thanh toán", contactOk, !contact ? "Chưa chọn người nhận" : contact.customer_id !== order?.customer_id ? "Người nhận không thuộc khách hàng của đơn" : !contact.can_contact_billing ? "Khách đã từ chối liên hệ về thanh toán" : r.channel === "email" && !contact.email ? "Thiếu email người nhận" : !contact.roles.some((x) => ["billing", "payer", "buyer"].includes(x)) ? "Người nhận không có vai trò mua/trả tiền/kế toán" : `${contact.full_name} · ${maskEmail(contact.email)}`);
  // Tần suất: khi gửi tính tại thời điểm hiện tại; khi xem trước/gửi duyệt tính tại thời điểm dự kiến gửi
  const refMs = opts.forSend ? Date.parse(at.nowIso) : Math.max(Date.parse(at.nowIso), Date.parse(String(iso(r.scheduled_at))));
  const weekAgo = new Date(refMs - 7 * 86_400_000).toISOString();
  const sent = (await q.query<{ sent_at: string }>("SELECT sent_at FROM reminders WHERE order_id = $1 AND status = 'sent' AND sent_at IS NOT NULL AND id <> $2 ORDER BY sent_at DESC", [r.order_id, r.id])).rows;
  const inWeek = sent.filter((s) => iso(s.sent_at)! >= weekAgo).length;
  const last = sent[0] ? iso(sent[0].sent_at) : null;
  const gapOk = !last || !policy || refMs - Date.parse(last) >= policy.min_days_between * 86_400_000;
  const freqOk = !policy || (inWeek < policy.max_per_week && gapOk);
  add("frequency", "Trong giới hạn tần suất", freqOk, policy ? `${inWeek}/${policy.max_per_week} lần trong 7 ngày${last ? `, lần gần nhất ${last.slice(0, 10)}` : ""}${gapOk ? "" : `; cần cách ≥ ${policy.min_days_between} ngày`}` : "Chưa có chính sách");
  if (opts.forSend) {
    const quiet = inQuietHours(policy?.quiet_hours ?? null, at.nowIso, at.tz);
    add("quiet_hours", "Ngoài giờ yên lặng", !quiet, quiet ? `Đang trong giờ yên lặng ${policy?.quiet_hours}: chờ tới giờ cho phép` : "Đạt");
    add("approved", "Đã được duyệt", r.status === "scheduled", r.status === "scheduled" ? "Đã duyệt, chờ gửi" : `Trạng thái ${REMINDER_STATUS[r.status]?.label ?? r.status}: chưa gửi được`);
  }
  const tpl = REMINDER_TEMPLATES[r.template_key] ?? REMINDER_TEMPLATES.overdue_first;
  if (r.template_key.startsWith("overdue") && items.length && !items.some((i) => i.days_overdue)) add("template", "Mẫu phù hợp tình trạng hạn", false, "Mẫu quá hạn nhưng đợt chưa quá hạn: nên dùng mẫu sắp đến hạn", false);
  const pr = items.length ? (await q.query<{ code: string; reference: string }>("SELECT code, reference FROM payment_requests WHERE order_id = $1 AND status = 'active' AND installment_ids && $2::text[] ORDER BY created_at DESC LIMIT 1", [r.order_id, r.installment_ids])).rows[0] : undefined;
  const lines = items.map((i) => `- ${i.label ?? `Đợt ${i.seq}`}: ${vnd(i.remaining)}, hạn ${dmy(i.due_date)} (${dueLabel(i.due_date, at.today, i.remaining).toLowerCase()})`);
  const body = [
    `Kính gửi ${contact?.full_name ?? "Quý khách"} (${order?.display_name ?? ""}),`,
    "",
    tpl.intro,
    `Đơn hàng ${order?.code ?? ""}:`,
    ...lines,
    `Tổng cần thanh toán: ${vnd(remaining)}.`,
    pr ? `Thông tin chuyển khoản theo yêu cầu thanh toán ${pr.code}, nội dung chuyển khoản: ${pr.reference}.` : "Vui lòng liên hệ để nhận thông tin chuyển khoản chính thức.",
    "Nếu Quý khách đã thanh toán, vui lòng bỏ qua thư này. Trân trọng."
  ].join("\n");
  const subject = `${tpl.subject} · ${order?.code ?? ""}`;
  const blocking = checks.filter((c) => c.blocking && !c.ok);
  let outcome: Evaluation["outcome"] = "send";
  if (checks.find((c) => c.key === "balance" && !c.ok) && paidAll && (policy?.stop_on_paid ?? true)) outcome = "stop";
  else if (checks.find((c) => c.key === "dispute" && !c.ok)) outcome = "pause";
  else if (blocking.length) outcome = "block";
  return {
    sendable: blocking.length === 0,
    outcome,
    block_reason: blocking.length ? blocking.map((b) => b.detail).join("; ") : null,
    checks,
    remaining,
    snapshot_changed: changed,
    installments: items.map((i) => ({ id: i.id, label: i.label, due_date: i.due_date, amount: i.amount, remaining: i.remaining, due_label: dueLabel(i.due_date, at.today, i.remaining), days_overdue: i.days_overdue })),
    dispute: dispute ? { id: dispute.id, code: dispute.code, status: dispute.status, amount: money(dispute.amount)! } : null,
    recipient: contact ? { id: contact.id, name: contact.full_name, email_masked: maskEmail(contact.email), can_contact_billing: contact.can_contact_billing } : null,
    policy: policy ? { ...policy } : null,
    message: { channel: r.channel, channel_label: CHANNEL_LABEL[r.channel] ?? r.channel, to: contact ? `${contact.full_name} <${maskEmail(contact.email)}>` : null, subject, body, content_hash: contentHash({ subject, body, to: contact?.id ?? null }) }
  };
}

export interface SendResult { outcome: "sent" | "paused" | "stopped" | "already_sent" | "blocked"; reason: string | null; stopped_others: string[] }

/** Thực hiện gửi (mô phỏng) sau khi kiểm tra lại toàn bộ. Gọi trong transaction; khoá dòng nhắc để retry/hai tiến trình không gửi lặp. */
export async function executeSend(q: Queryable, reminderId: string, a: { tenantId: string; actor: string; actorName?: string | null; nowIso: string; today: string; tz: string; traceId: string }): Promise<SendResult> {
  const r = (await q.query<ReminderRow>("SELECT * FROM reminders WHERE id = $1 FOR UPDATE", [reminderId])).rows[0];
  if (!r) throw new DomainError("NOT_FOUND");
  if (r.status === "sent") return { outcome: "already_sent", reason: `Đã gửi lúc ${iso(r.sent_at)} (mã chống lặp ${r.dedupe_key}); không gửi lại`, stopped_others: [] };
  const ev = await evaluateReminder(q, r, { nowIso: a.nowIso, today: a.today, tz: a.tz }, { forSend: true });
  const audit = (action: string, summary: string, reason: string | null = null) => writeAudit(q, { tenant_id: a.tenantId, legal_entity_id: r.legal_entity_id, actor_id: a.actor, actor_name: a.actorName ?? (a.actor.startsWith("system") ? "Lịch nhắc tự động" : null), actor_type: a.actor.startsWith("system") ? "system" : "user", action, object_type: "reminder", object_id: r.id, summary, reason, trace_id: a.traceId, at: a.nowIso });
  if (r.status === "scheduled" && ev.outcome === "pause") {
    assertTransition("reminder", r.status, "paused");
    const reason = `Tranh chấp ${ev.dispute?.code ?? ""} ${ev.dispute?.status === "reviewing" ? "đang xem xét" : "đang mở"}: tạm dừng nhắc theo chính sách`;
    await q.query("UPDATE reminders SET status = 'paused', pause_reason = $2, version = version + 1 WHERE id = $1", [r.id, reason]);
    await audit("reminder.paused", `Tạm dừng ${r.code} ngay trước gửi: ${reason}; số còn phải thu giữ nguyên ${ev.remaining}`, reason);
    return { outcome: "paused", reason, stopped_others: [] };
  }
  if (["scheduled", "paused"].includes(r.status) && ev.outcome === "stop") {
    const reason = "Khách đã trả đủ các đợt được nhắc: dừng chuỗi nhắc";
    await q.query("UPDATE reminders SET status = 'stopped', pause_reason = $2, version = version + 1 WHERE id = $1", [r.id, reason]);
    await audit("reminder.stopped", `Dừng ${r.code}: ${reason}`, reason);
    // Dừng cả chuỗi: các nhắc còn mở của cùng đơn mà các đợt đã thu đủ
    const others = (await q.query<ReminderRow>("SELECT * FROM reminders WHERE order_id = $1 AND id <> $2 AND status IN ('draft','pending_approval','scheduled','paused')", [r.order_id, r.id])).rows;
    const m = (await loadOrderMoney(q, [r.order_id], a.today)).get(r.order_id);
    const stopped: string[] = [];
    for (const o of others) {
      const its = (m?.installments ?? []).filter((i) => o.installment_ids.includes(i.id));
      if (its.length && its.every((i) => D(i.remaining).lte(0))) {
        const to = ["draft", "pending_approval"].includes(o.status) ? "cancelled" : "stopped";
        await q.query("UPDATE reminders SET status = $2, pause_reason = $3, version = version + 1 WHERE id = $1", [o.id, to, reason]);
        const exp = (await q.query<{ id: string; object_version: number; content_hash: string }>("UPDATE approval_requests SET state = 'expired', decided_at = $2, version = version + 1 WHERE object_type = 'reminder' AND object_id = $1 AND state = 'pending' RETURNING id, object_version, content_hash", [o.id, a.nowIso])).rows;
        for (const x of exp) await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, object_version, content_hash, created_at) VALUES ($1,$2,$3,'expired',$4,$5,$6,$7,$8)", [newId("apd"), a.tenantId, x.id, reason, a.actor, x.object_version, x.content_hash, a.nowIso]);
        stopped.push(o.code);
      }
    }
    return { outcome: "stopped", reason, stopped_others: stopped };
  }
  if (r.status !== "scheduled" || !ev.sendable) return { outcome: "blocked", reason: ev.block_reason ?? `Trạng thái ${REMINDER_STATUS[r.status]?.label ?? r.status}`, stopped_others: [] };
  const u = await q.query("UPDATE reminders SET status = 'sent', sent_at = $2, amount_snapshot = $3, version = version + 1 WHERE id = $1 AND status = 'scheduled' RETURNING id", [r.id, a.nowIso, ev.remaining]);
  if (!u.rows.length) return { outcome: "already_sent", reason: "Nhắc vừa được xử lý ở phiên khác", stopped_others: [] };
  await audit("reminder.sent", `Gửi ${r.code} qua ${CHANNEL_LABEL[r.channel] ?? r.channel} tới ${ev.recipient?.name ?? "?"}: ${ev.remaining} (MÔ PHỎNG, không gửi email thật; nội dung ${ev.message.content_hash.slice(0, 19)})`);
  await writeOutbox(q, { tenant_id: a.tenantId, legal_entity_id: r.legal_entity_id, aggregate_type: "reminder", aggregate_id: r.id, aggregate_version: r.version + 1, type: "PaymentReminderSent", payload: { reminder_id: r.id, order_id: r.order_id, amount: ev.remaining, channel: r.channel, dedupe_key: r.dedupe_key, simulated: true }, correlation_id: a.traceId, at: a.nowIso });
  return { outcome: "sent", reason: null, stopped_others: [] };
}

// =====================================================================================================================
// Trình bày
// =====================================================================================================================

async function loadReminder(ctx: Ctx, id: string): Promise<ReminderRow> {
  const params: unknown[] = [id];
  const row = (await ctx.q<ReminderRow>(`SELECT r.* FROM reminders r WHERE (r.id = $1 OR r.code = $1) AND ${orderChildVisibilitySql(ctx, "r", params, ["ar.read", "reminder.manage"])}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

function nowAt(ctx: Ctx) {
  return { nowIso: ctx.nowIso(), today: ctx.today(), tz: String(ctx.setting("business_timezone", ctx.tenant.timezone) || TZ_FALLBACK) };
}

async function presentReminders(ctx: Ctx, rows: ReminderRow[], withEval: boolean) {
  if (!rows.length) return [];
  const orders = await ctx.q<{ id: string; code: string; customer: string; dataset: string }>("SELECT o.id, o.code, c.display_name AS customer, o.dataset FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ANY($1)", [[...new Set(rows.map((r) => r.order_id))]]);
  const approvals = await ctx.q<ApprovalRow>("SELECT * FROM approval_requests WHERE object_type = 'reminder' AND object_id = ANY($1) ORDER BY created_at DESC", [rows.map((r) => r.id)]);
  const people = await membersLite(ctx, rows.map((r) => r.created_by));
  const at = nowAt(ctx);
  const evals = withEval ? await ctx.tx(async (q) => Promise.all(rows.map((r) => evaluateReminder(q, r, at, { forSend: r.status === "scheduled" })))) : [];
  const out = [];
  for (const [k, r] of rows.entries()) {
    const o = orders.find((x) => x.id === r.order_id);
    const ap = approvals.find((a) => a.object_id === r.id) ?? null;
    const right = ap && ap.state === "pending" ? await actorCanDecide(ctx, ap) : null;
    const ev = evals[k];
    const open = ["draft", "pending_approval", "scheduled", "paused"].includes(r.status);
    const canManage = ctx.has("reminder.manage");
    const hasPendingAp = Boolean(ap && ap.state === "pending");
    const firstDue = ev?.installments[0];
    out.push({
      id: r.id,
      code: r.code,
      order: o ? { id: o.id, code: o.code, customer: o.customer } : { id: r.order_id, code: r.order_id, customer: "" },
      dataset: r.dataset,
      installment_ids: r.installment_ids,
      amount_snapshot: money(r.amount_snapshot),
      remaining_now: ev?.remaining ?? null,
      due_label: firstDue ? firstDue.due_label : null,
      installments: ev?.installments ?? [],
      channel: r.channel,
      channel_label: CHANNEL_LABEL[r.channel] ?? r.channel,
      recipient: ev?.recipient ?? null,
      template_key: r.template_key,
      template_label: REMINDER_TEMPLATES[r.template_key]?.label ?? r.template_key,
      scheduled_at: iso(r.scheduled_at),
      status: r.status,
      status_label: REMINDER_STATUS[r.status]?.label ?? r.status,
      status_tone: REMINDER_STATUS[r.status]?.tone ?? "neutral",
      pause_reason: r.pause_reason,
      sent_at: iso(r.sent_at),
      dedupe_key: r.dedupe_key,
      version: r.version,
      created_by: lite(people, r.created_by),
      created_at: iso(r.created_at),
      approval: ap ? { id: ap.id, code: ap.code, state: ap.state, version: ap.version, content_hash: ap.content_hash, can_decide: Boolean(right?.ok), cannot_decide_reason: right?.reason ?? null } : null,
      live: ev ? { sendable: ev.sendable, outcome: ev.outcome, block_reason: ev.block_reason, dispute: ev.dispute, snapshot_changed: ev.snapshot_changed } : null,
      actions: {
        submit: { allowed: canManage && (r.status === "draft" || (r.status === "pending_approval" && !hasPendingAp)), reason: !canManage ? "Cần quyền quản lý nhắc thu" : r.status === "draft" || (r.status === "pending_approval" && !hasPendingAp) ? null : r.status === "pending_approval" ? "Đang chờ người duyệt" : "Chỉ gửi duyệt nhắc nháp" },
        send: { allowed: canManage && r.status === "scheduled", reason: !canManage ? "Cần quyền quản lý nhắc thu" : r.status === "scheduled" ? null : r.status === "sent" ? "Đã gửi; không gửi lại" : "Chỉ gửi nhắc đã được duyệt" },
        pause: { allowed: canManage && r.status === "scheduled", reason: r.status === "scheduled" ? (canManage ? null : "Cần quyền quản lý nhắc thu") : "Chỉ tạm dừng nhắc đã lên lịch" },
        resume: { allowed: canManage && r.status === "paused" && Boolean(r.approval_id), reason: r.status !== "paused" ? "Chỉ tiếp tục nhắc đang tạm dừng" : !r.approval_id ? "Nhắc chưa từng được duyệt: dừng và lập nhắc mới khi đủ điều kiện" : canManage ? null : "Cần quyền quản lý nhắc thu" },
        stop: { allowed: canManage && open, reason: open ? (canManage ? null : "Cần quyền quản lý nhắc thu") : "Nhắc đã kết thúc" }
      }
    });
  }
  return out;
}

// =====================================================================================================================
// Route
// =====================================================================================================================

export async function registerAr(app: FastifyInstance, _deps: ServerDeps) {
  registerApprovalHandler("reminder", {
    label: "Nhắc thanh toán",
    async snapshot(q, objectId) {
      const r = (await q.query<ReminderRow>("SELECT * FROM reminders WHERE id = $1", [objectId])).rows[0];
      if (!r) throw new DomainError("NOT_FOUND");
      const o = (await q.query<{ code: string }>("SELECT code FROM orders WHERE id = $1", [r.order_id])).rows[0];
      return { version: r.version, content_hash: reminderHash(r), amount: money(r.amount_snapshot), legal_entity_id: r.legal_entity_id, order_id: r.order_id, code: r.code, preview: { order_code: o?.code ?? null, channel: CHANNEL_LABEL[r.channel] ?? r.channel, template: REMINDER_TEMPLATES[r.template_key]?.label ?? r.template_key, scheduled_at: iso(r.scheduled_at), amount: money(r.amount_snapshot), recipient_contact_id: r.recipient_contact_id } };
    },
    async onApproved(q, req, d) {
      const r = (await q.query<ReminderRow>("SELECT * FROM reminders WHERE id = $1", [req.object_id])).rows[0];
      if (!r) throw new DomainError("NOT_FOUND");
      assertTransition("reminder", r.status, "scheduled");
      await q.query("UPDATE reminders SET status = 'scheduled', approval_id = $2, pause_reason = NULL, version = version + 1 WHERE id = $1", [r.id, req.id]);
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: r.legal_entity_id, actor_id: d.decided_by, action: "reminder.approved", object_type: "reminder", object_id: r.id, summary: `Duyệt nhắc ${r.code}: lên lịch gửi ${iso(r.scheduled_at)} (kiểm tra lại số dư, tranh chấp, tần suất ngay trước gửi)`, trace_id: d.trace_id, at: d.at });
      await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: r.legal_entity_id, aggregate_type: "reminder", aggregate_id: r.id, aggregate_version: r.version + 1, type: "PaymentReminderApproved", payload: { reminder_id: r.id, order_id: r.order_id }, correlation_id: d.trace_id, at: d.at });
    },
    async onRejected(q, req, d) {
      const r = (await q.query<ReminderRow>("SELECT * FROM reminders WHERE id = $1", [req.object_id])).rows[0];
      if (!r || r.status !== "pending_approval") return;
      await q.query("UPDATE reminders SET status = 'cancelled', pause_reason = $2, version = version + 1 WHERE id = $1", [r.id, `Không được duyệt: ${d.reason ?? ""}`.slice(0, 500)]);
      await writeAudit(q, { tenant_id: d.tenant_id, legal_entity_id: r.legal_entity_id, actor_id: d.decided_by, action: "reminder.rejected", object_type: "reminder", object_id: r.id, summary: `Nhắc ${r.code} không được duyệt`, reason: d.reason, trace_id: d.trace_id, at: d.at });
    },
    link: () => "/receivables/reminders"
  });

  // Lịch nhắc tự động: chỉ khi chính sách được duyệt bật tự động, không có lệnh dừng; cùng kiểm tra như gửi tay.
  registerSchedulerTick(async (deps: RuntimeDeps) => {
    const tenants = (await deps.db.system.query<{ id: string; timezone: string; settings: Record<string, any> }>("SELECT id, timezone, settings FROM tenants WHERE status = 'active'")).rows;
    for (const t of tenants) {
      const tz = String(t.settings?.business_timezone || t.timezone || TZ_FALLBACK);
      const nowIso = deps.clock.nowIso();
      const today = localParts(deps.clock.now(), tz).date;
      const due = await deps.db.tenantTx(t.id, async (q) => {
        const pol = await activePolicy(q);
        if (!pol?.auto_enabled || !pol.approved_by) return [];
        const frozen = (await q.query("SELECT 1 FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'rule' AND scope_id = 'reminder_auto')) LIMIT 1")).rows.length > 0;
        if (frozen) return [];
        return (await q.query<{ id: string }>("SELECT id FROM reminders WHERE status = 'scheduled' AND scheduled_at <= $1 ORDER BY scheduled_at LIMIT 50", [nowIso])).rows.map((r) => r.id);
      });
      for (const id of due) {
        await deps.db.tenantTx(t.id, (q) => executeSend(q, id, { tenantId: t.id, actor: "system:reminder_scheduler", nowIso, today, tz, traceId: `trc_sched_${id}` })).catch((e) => deps.log?.("Gửi nhắc tự động lỗi", { reminder: id, error: (e as Error).message }));
      }
    }
  });

  // ---------------------------------------------------------------- M23 / M39 công nợ và tuổi nợ
  app.get("/api/v1/receivables", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ar.read");
    const qy = z.object({ as_of: z.string().optional(), legal_entity: z.string().max(64).optional(), dataset: z.enum(["DEMO-A", "SCENARIO", "LIVE"]).optional(), bucket: z.string().max(20).optional(), q: z.string().max(100).optional() }).parse(req.query ?? {});
    const asOf = qy.as_of ?? ctx.today();
    if (!isIsoDate(asOf)) throw new DomainError("VALIDATION_FAILED", "Ngày chốt dạng YYYY-MM-DD", { fieldErrors: { as_of: "Không hợp lệ" } });
    const dataset = qy.dataset ?? (ctx.isDemoTenant ? "DEMO-A" : "LIVE");
    const tz = String(ctx.setting("business_timezone", ctx.tenant.timezone) || TZ_FALLBACK);
    const params: unknown[] = [];
    let where = orderVisibilitySql(ctx, "o", params);
    params.push(dataset);
    where += ` AND o.status IN ('confirmed','closed') AND o.dataset = $${params.length}`;
    params.push(tz);
    const tzP = params.length;
    params.push(asOf);
    where += ` AND (o.confirmed_at AT TIME ZONE $${tzP})::date <= $${params.length}::date`;
    if (qy.legal_entity) {
      if (!ctx.inLegalEntity(qy.legal_entity)) throw new DomainError("NOT_FOUND");
      params.push(qy.legal_entity);
      where += ` AND o.legal_entity_id = $${params.length}`;
    }
    const orders = await ctx.q<{ id: string; code: string; customer_id: string; customer: string; owner_member_id: string | null; legal_entity_id: string; currency: string }>(`SELECT o.id, o.code, o.customer_id, c.display_name AS customer, o.owner_member_id, o.legal_entity_id, o.currency FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${where} ORDER BY o.code`, params);
    const ids = orders.map((o) => o.id);
    const asOfEnd = new Date(localToUtc(addDays(asOf, 1), "00:00", tz) - 1).toISOString();
    const [moneyMap, disputes, reminders] = await ctx.tx(async (q) => [
      await loadOrderMoney(q, ids, asOf),
      ids.length ? (await q.query<any>("SELECT id, code, order_id, amount, status, pause_reminders, pause_fulfillment, owner_member_id, due_date::text AS due_date FROM disputes WHERE order_id = ANY($1) AND created_at <= $2 AND (resolved_at IS NULL OR resolved_at > $2) AND status NOT IN ('closed') ORDER BY created_at", [ids, asOfEnd])).rows : [],
      ids.length ? (await q.query<any>("SELECT id, code, order_id, installment_ids, status, scheduled_at, sent_at FROM reminders WHERE order_id = ANY($1) ORDER BY created_at DESC", [ids])).rows : []
    ] as const);
    const people = await membersLite(ctx, orders.map((o) => o.owner_member_id));
    const rows = orders.flatMap((o) => {
      const m = moneyMap.get(o.id)!;
      const dsp = disputes.filter((d: any) => d.order_id === o.id);
      return m.installments.filter((i) => D(i.remaining).gt(0)).map((i) => {
        const rm = reminders.find((r: any) => r.order_id === o.id && (r.installment_ids as string[]).includes(i.id));
        return {
          key: `${o.id}:${i.id}`,
          order_id: o.id,
          order_code: o.code,
          customer_id: o.customer_id,
          customer: o.customer,
          owner: lite(people, o.owner_member_id),
          installment_id: i.id,
          installment_label: i.label,
          due_date: i.due_date,
          amount: i.amount,
          allocated_net: i.allocated_net,
          remaining: i.remaining,
          bucket: i.bucket,
          bucket_label: BUCKET_LABEL[i.bucket] ?? i.bucket,
          overdue: ["d1_7", "d8_30", "d31_60", "d60p"].includes(i.bucket),
          days_overdue: i.days_overdue,
          due_label: dueLabel(i.due_date, asOf, i.remaining),
          dispute: dsp[0] ? { id: dsp[0].id, code: dsp[0].code, amount: money(dsp[0].amount), status: dsp[0].status, pause_reminders: dsp[0].pause_reminders, note: "Tranh chấp không tự giảm nợ" } : null,
          reminder: rm ? { id: rm.id, code: rm.code, status: rm.status, status_label: REMINDER_STATUS[rm.status]?.label ?? rm.status } : null
        };
      });
    });
    const aging = agingTotals(orders.flatMap((o) => moneyMap.get(o.id)!.installments));
    const buckets = AGING_BUCKETS.map((b) => {
      const its = rows.filter((r) => r.bucket === b.key);
      return { key: b.key, label: b.label, amount: aging[b.key], orders: [...new Set(its.map((r) => r.order_code))], installments: its.length, overdue: !["not_due", "no_due"].includes(b.key) };
    });
    const overdueOrders = [...new Set(rows.filter((r) => r.overdue).map((r) => r.order_code))];
    const openDisputes = disputes.filter((d: any) => ["open", "reviewing"].includes(d.status));
    const byCustomer = [...new Set(orders.map((o) => o.customer_id))].map((cid) => {
      const os = orders.filter((o) => o.customer_id === cid);
      return {
        customer_id: cid,
        customer: os[0].customer,
        receivable: dstr(dsum(os.map((o) => moneyMap.get(o.id)!.ledger.receivable))),
        overdue: dstr(dsum(os.map((o) => moneyMap.get(o.id)!.overdue))),
        orders: os.map((o) => ({ order_id: o.id, order_code: o.code, receivable: moneyMap.get(o.id)!.ledger.receivable, overdue: moneyMap.get(o.id)!.overdue, not_due: moneyMap.get(o.id)!.not_due, no_due: moneyMap.get(o.id)!.no_due }))
      };
    }).filter((c) => D(c.receivable).gt(0) || D(c.overdue).gt(0));
    let list = rows;
    if (qy.bucket === "overdue") list = rows.filter((r) => r.overdue);
    else if (qy.bucket && qy.bucket !== "all") list = rows.filter((r) => r.bucket === qy.bucket);
    if (qy.q?.trim()) {
      const f = fold(qy.q);
      list = list.filter((r) => fold(`${r.order_code} ${r.customer}`).includes(f));
    }
    list = [...list].sort((a, b) => (b.days_overdue ?? -1) - (a.days_overdue ?? -1) || (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") || a.order_code.localeCompare(b.order_code));
    return sendOk(reply, {
      as_of: asOf,
      dataset,
      timezone: tz,
      scope_note: `${dataset === "DEMO-A" ? "Bộ DEMO-A" : dataset === "SCENARIO" ? "Tình huống riêng" : "Dữ liệu thật"} · ngày chốt ${asOf.split("-").reverse().join("/")} theo giờ doanh nghiệp · ${ctx.scope === "legal_entity" ? "toàn pháp nhân được giao" : "chỉ đơn trong phạm vi của bạn"}`,
      summary: {
        receivable: aging.total,
        not_due: aging.not_due,
        overdue: aging.overdue,
        no_due: aging.no_due,
        overdue_orders: overdueOrders,
        overdue_order_count: overdueOrders.length,
        credit: dstr(dsum(orders.map((o) => moneyMap.get(o.id)!.ledger.credit))),
        disputed: { amount: dstr(dsum(openDisputes.map((d: any) => money(d.amount)!))), orders: [...new Set(openDisputes.map((d: any) => orders.find((o) => o.id === d.order_id)?.code).filter(Boolean))], items: openDisputes.map((d: any) => ({ id: d.id, code: d.code, order_code: orders.find((o) => o.id === d.order_id)?.code ?? null, amount: money(d.amount), status: d.status, pause_reminders: d.pause_reminders })), note: "Tranh chấp không tự giảm nợ; nhắc thu tạm dừng theo chính sách" }
      },
      buckets,
      rows: list,
      total_rows: rows.length,
      customers: byCustomer,
      rules: ["Tuổi nợ tính từ hạn từng đợt và số dư tại ngày chốt.", "Không gọi toàn bộ dư nợ chưa đến hạn là quá hạn.", "Đợt chưa có ngày hạn ở nhóm Chưa xác định hạn, không vào quá hạn.", "Tiền chưa phân bổ không tự giảm nợ đơn."]
    }, ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete" }));
  });

  // ---------------------------------------------------------------- M24 nhắc thanh toán
  app.get("/api/v1/reminders", async (req, reply) => {
    const ctx = req.ctx;
    if (!hasAny(ctx, "ar.read", "reminder.manage")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem nhắc thu");
    const qy = z.object({ status: z.string().max(40).optional(), order_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = orderChildVisibilitySql(ctx, "r", params, ["ar.read", "reminder.manage"]);
    if (qy.status === "open") where += " AND r.status IN ('draft','pending_approval','scheduled','paused')";
    else if (qy.status && qy.status !== "all") {
      params.push(qy.status);
      where += ` AND r.status = $${params.length}`;
    }
    if (qy.order_id) {
      params.push(qy.order_id);
      where += ` AND r.order_id = $${params.length}`;
    }
    const rows = await ctx.q<ReminderRow>(`SELECT r.* FROM reminders r WHERE ${where} ORDER BY (r.status IN ('draft','pending_approval','scheduled','paused')) DESC, r.scheduled_at`, params);
    const items = await presentReminders(ctx, rows, true);
    const policy = await ctx.tx((q) => activePolicy(q));
    const approver = policy?.approved_by ? (await membersLite(ctx, [policy.approved_by])).get(policy.approved_by) ?? null : null;
    return sendOk(reply, {
      items,
      policy: policy ? { ...policy, channels_label: policy.channels.map((c) => CHANNEL_LABEL[c] ?? c), approved_by_member: approver, status_label: policy.approved_by ? "Đang áp dụng" : "Chưa duyệt", auto_label: policy.auto_enabled && policy.approved_by ? "Tự động gửi nhắc đã duyệt khi tới giờ" : "Tự động gửi đang tắt: chỉ gửi khi người có quyền bấm gửi", rules: ["Theo quyền liên hệ mục đích thanh toán của từng người nhận.", `Tối đa ${policy.max_per_week} lần/tuần, cách nhau ít nhất ${policy.min_days_between} ngày.`, `Không gửi trong giờ yên lặng ${policy.quiet_hours ?? ""}.`, policy.stop_on_dispute ? "Tạm dừng khi có tranh chấp đang mở." : "Không tự dừng khi tranh chấp.", policy.stop_on_paid ? "Khách trả đủ thì dừng chuỗi nhắc." : ""].filter(Boolean) } : null,
      templates: Object.entries(REMINDER_TEMPLATES).map(([key, t]) => ({ key, label: t.label })),
      can_manage: ctx.has("reminder.manage"),
      note: "Bản demo mô phỏng việc gửi: không gửi email, Zalo hay SMS thật tới khách."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.get("/api/v1/reminders/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = await loadReminder(ctx, id);
    const [out] = await presentReminders(ctx, [r], true);
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), version: r.version }));
  });

  app.post("/api/v1/reminders", async (req, reply) =>
    withIdempotency(req, reply, "POST /reminders", async () => {
      const ctx = req.ctx;
      ctx.require("reminder.manage");
      const body = z.strictObject({ order_id: z.string().max(80), installment_ids: z.array(z.string().max(80)).min(1).max(20), channel: z.enum(["email", "zalo", "sms"]), recipient_contact_id: z.string().max(80), template_key: z.enum(["due_soon", "overdue_first", "overdue_second"]), scheduled_at: z.string().datetime({ offset: true }) }).parse(req.body ?? {});
      const order = await requireOrder(ctx, body.order_id, "read");
      if (Date.parse(body.scheduled_at) < ctx.now().getTime() - 60_000) throw new DomainError("VALIDATION_FAILED", "Thời điểm gửi phải từ bây giờ trở đi", { fieldErrors: { scheduled_at: "Đã qua" } });
      const ids = [...new Set(body.installment_ids)].sort();
      const tz = String(ctx.setting("business_timezone", ctx.tenant.timezone) || TZ_FALLBACK);
      const dedupe = `rem:${order.code}:${ids.join("+")}:${body.template_key}:${localParts(new Date(body.scheduled_at), tz).date}`;
      const dup = await ctx.q<{ code: string }>("SELECT code FROM reminders WHERE dedupe_key = $1", [dedupe]);
      if (dup[0]) throw new DomainError("CONFLICT", `Đã có nhắc cùng đợt, cùng mẫu, cùng ngày (${dup[0].code}); không tạo trùng`);
      const id = newId("rem");
      const code = await ctx.tx(async (q) => {
        const m = (await loadOrderMoney(q, [order.id], ctx.today())).get(order.id);
        const items = (m?.installments ?? []).filter((i) => ids.includes(i.id));
        if (items.length !== ids.length) throw new DomainError("VALIDATION_FAILED", "Đợt không thuộc lịch thu đang hiệu lực của đơn", { fieldErrors: { installment_ids: "Không hợp lệ" } });
        const remaining = dstr(dsum(items.map((i) => i.remaining)));
        if (D(remaining).lte(0)) throw new DomainError("GATE_FAILED", "Các đợt đã thu đủ: không cần nhắc", { context: { missing: [{ key: "balance", label: "Không còn số phải thu ở đợt đã chọn" }] } });
        const c = (await q.query<{ id: string; customer_id: string; email: string | null; roles: string[]; can_contact_billing: boolean }>("SELECT id, customer_id, email, roles, can_contact_billing FROM customer_contacts WHERE id = $1", [body.recipient_contact_id])).rows[0];
        if (!c || c.customer_id !== order.customer_id) throw new DomainError("VALIDATION_FAILED", "Người nhận không thuộc khách hàng của đơn", { fieldErrors: { recipient_contact_id: "Không hợp lệ" } });
        if (!c.can_contact_billing || !c.roles.some((x) => ["billing", "payer", "buyer"].includes(x))) throw new DomainError("VALIDATION_FAILED", "Người nhận chưa có quyền liên hệ mục đích thanh toán", { fieldErrors: { recipient_contact_id: "Không có quyền liên hệ thanh toán" } });
        if (body.channel === "email" && !c.email) throw new DomainError("VALIDATION_FAILED", "Người nhận thiếu email", { fieldErrors: { recipient_contact_id: "Thiếu email" } });
        const pol = await activePolicy(q);
        if (!pol?.channels.includes(body.channel)) throw new DomainError("VALIDATION_FAILED", "Kênh chưa được chính sách nhắc cho phép", { fieldErrors: { channel: "Không được phép" } });
        const code = await freeCode(q, ctx.tenant.id, order.legal_entity_id, "reminder", prefixFor(order.legal_entity_id, "RM"), "reminders");
        await q.query("INSERT INTO reminders (id, tenant_id, legal_entity_id, code, order_id, installment_ids, amount_snapshot, channel, recipient_contact_id, template_key, scheduled_at, status, dedupe_key, created_by, created_at, dataset, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',$12,$13,$14,$15,1)", [id, ctx.tenant.id, order.legal_entity_id, code, order.id, ids, remaining, body.channel, body.recipient_contact_id, body.template_key, body.scheduled_at, dedupe, ctx.member.id, ctx.nowIso(), order.dataset]);
        await ctx.audit(q, { action: "reminder.created", object_type: "reminder", object_id: id, summary: `Lập nhắc ${code} cho ${order.code}: ${remaining} qua ${CHANNEL_LABEL[body.channel]}, gửi ${body.scheduled_at}` });
        return code;
      });
      const [out] = await presentReminders(ctx, [await loadReminder(ctx, id)], true);
      ctx.emit({ to: "tenant", type: "reminder.updated", data: { id } });
      return { status: 201, body: { data: { ...out, code }, meta: ctx.meta({ version: 1 }) } };
    }, { required: true })
  );

  app.post("/api/v1/reminders/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /reminders/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("reminder.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = await loadReminder(ctx, id);
      assertVersion(r.version, body.expected_version, `Nhắc ${r.code}`);
      const pending = await ctx.q("SELECT 1 FROM approval_requests WHERE object_type = 'reminder' AND object_id = $1 AND state = 'pending'", [r.id]);
      if (!(r.status === "draft" || (r.status === "pending_approval" && !pending.length))) throw new DomainError("CONFLICT", r.status === "pending_approval" ? "Nhắc đang chờ duyệt" : "Chỉ gửi duyệt nhắc nháp");
      const at = nowAt(ctx);
      await ctx.tx(async (q) => {
        const ev = await evaluateReminder(q, r, at, { forSend: false });
        const miss = ev.checks.filter((c) => c.blocking && !c.ok);
        if (miss.length) throw new DomainError("GATE_FAILED", "Nhắc chưa đủ điều kiện gửi duyệt", { context: { missing: miss.map((c) => ({ key: c.key, label: c.label, detail: c.detail })) } });
        let version = r.version;
        if (r.status === "draft") {
          assertTransition("reminder", "draft", "pending_approval");
          const u = await q.query<{ version: number }>("UPDATE reminders SET status = 'pending_approval', amount_snapshot = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [r.id, body.expected_version, ev.remaining]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Nhắc đã thay đổi; tải lại", { currentVersion: r.version + 1 });
          version = u.rows[0].version;
        }
        const nr = (await q.query<ReminderRow>("SELECT * FROM reminders WHERE id = $1", [r.id])).rows[0];
        await expirePendingFor(q, ctx, "reminder", r.id, "Nhắc có nội dung mới");
        const o = (await q.query<{ code: string }>("SELECT code FROM orders WHERE id = $1", [r.order_id])).rows[0];
        const ap = await createApprovalRequest(q, ctx, { object_type: "reminder", object_id: r.id, object_code: r.code, order_id: r.order_id, object_version: version, content_hash: reminderHash(nr), title: `Nhắc thanh toán ${o?.code ?? ""} · ${REMINDER_TEMPLATES[r.template_key]?.label ?? r.template_key}`, summary: `${vnd(ev.remaining)} qua ${CHANNEL_LABEL[r.channel] ?? r.channel} tới ${ev.recipient?.name ?? "?"}, gửi ${iso(r.scheduled_at)}`, amount: ev.remaining, legal_entity_id: r.legal_entity_id, dataset: r.dataset });
        await q.query("UPDATE reminders SET approval_id = $2 WHERE id = $1", [r.id, ap.id]);
        await ctx.audit(q, { action: "reminder.submitted", object_type: "reminder", object_id: r.id, summary: `Gửi duyệt nhắc ${r.code} (${ap.code})` });
      });
      const [out] = await presentReminders(ctx, [await loadReminder(ctx, r.id)], true);
      ctx.emit({ to: "tenant", type: "reminder.updated", data: { id: r.id } });
      return { status: 200, body: { data: out, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  /** Xem trước: kiểm tra lại NGAY số dư, người nhận, quyền liên hệ, tranh chấp, tần suất → nội dung sẽ gửi hoặc lý do chặn. Không ghi gì. */
  app.post("/api/v1/reminders/:id/preview", async (req, reply) =>
    withIdempotency(req, reply, "POST /reminders/:id/preview", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const r = await loadReminder(ctx, id);
      const ev = await ctx.tx((q) => evaluateReminder(q, r, nowAt(ctx), { forSend: true }));
      return { status: 200, body: { data: { reminder_id: r.id, code: r.code, status: r.status, status_label: REMINDER_STATUS[r.status]?.label ?? r.status, checked_at: ctx.nowIso(), ...ev, note: "Kết quả kiểm tra tại thời điểm xem trước; khi gửi hệ thống kiểm tra lại toàn bộ." }, meta: ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }) } };
    })
  );

  app.post("/api/v1/reminders/:id/send", async (req, reply) =>
    withIdempotency(req, reply, "POST /reminders/:id/send", async () => {
      const ctx = req.ctx;
      ctx.require("reminder.manage");
      const { id } = req.params as { id: string };
      z.strictObject({ expected_version: z.number().int().min(1).optional() }).parse(req.body ?? {});
      const r = await loadReminder(ctx, id);
      const at = nowAt(ctx);
      const res = await ctx.tx((q) => executeSend(q, r.id, { tenantId: ctx.tenant.id, actor: ctx.member.id, actorName: ctx.member.full_name, nowIso: at.nowIso, today: at.today, tz: at.tz, traceId: ctx.traceId }));
      if (res.outcome === "blocked") throw new DomainError("GATE_FAILED", `Chưa gửi được: ${res.reason}`, { context: { missing: [{ key: "check", label: res.reason ?? "Không đạt kiểm tra trước gửi" }] } });
      const [out] = await presentReminders(ctx, [await loadReminder(ctx, r.id)], true);
      ctx.emit({ to: "tenant", type: "reminder.updated", data: { id: r.id } });
      return { status: 200, body: { data: { outcome: res.outcome, reason: res.reason, stopped_others: res.stopped_others, reminder: out, simulated: true }, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  const transition = (action: "pause" | "resume" | "stop") =>
    app.post(`/api/v1/reminders/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /reminders/:id/${action}`, async () => {
        const ctx = req.ctx;
        ctx.require("reminder.manage");
        const { id } = req.params as { id: string };
        const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
        const r = await loadReminder(ctx, id);
        assertVersion(r.version, body.expected_version, `Nhắc ${r.code}`);
        let to: string;
        if (action === "pause") to = "paused";
        else if (action === "resume") {
          to = "scheduled";
          if (!r.approval_id) throw new DomainError("GATE_FAILED", "Nhắc chưa từng được duyệt; dừng và lập nhắc mới", { context: { missing: [{ key: "approval", label: "Phê duyệt nhắc" }] } });
          const ev = await ctx.tx((q) => evaluateReminder(q, r, nowAt(ctx), { forSend: false }));
          if (ev.outcome === "pause" || ev.outcome === "stop") throw new DomainError("GATE_FAILED", ev.block_reason ?? "Chưa đủ điều kiện tiếp tục", { context: { missing: ev.checks.filter((c) => c.blocking && !c.ok).map((c) => ({ key: c.key, label: c.label, detail: c.detail })) } });
        } else to = ["draft", "pending_approval"].includes(r.status) ? "cancelled" : "stopped";
        assertTransition("reminder", r.status, to);
        await ctx.tx(async (q) => {
          const u = await q.query("UPDATE reminders SET status = $3, pause_reason = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [r.id, body.expected_version, to, to === "scheduled" ? null : body.reason]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Nhắc đã thay đổi; tải lại", { currentVersion: r.version + 1 });
          if (to === "cancelled") await expirePendingFor(q, ctx, "reminder", r.id, `Dừng nhắc: ${body.reason}`);
          await ctx.audit(q, { action: `reminder.${action === "stop" ? (to === "cancelled" ? "cancelled" : "stopped") : action === "pause" ? "paused" : "resumed"}`, object_type: "reminder", object_id: r.id, summary: `${action === "pause" ? "Tạm dừng" : action === "resume" ? "Tiếp tục" : "Dừng"} nhắc ${r.code}`, reason: body.reason, before: { status: r.status }, after: { status: to } });
        });
        const [out] = await presentReminders(ctx, [await loadReminder(ctx, r.id)], true);
        ctx.emit({ to: "tenant", type: "reminder.updated", data: { id: r.id } });
        return { status: 200, body: { data: out, meta: ctx.meta({ version: out.version }) } };
      }, { required: true })
    );
  transition("pause");
  transition("resume");
  transition("stop");

  /** Người nhận có thể chọn cho nhắc thu của một đơn (liên hệ của khách, kèm quyền liên hệ mục đích thanh toán). */
  app.get("/api/v1/receivables/orders/:id/contacts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ar.read");
    const { id } = req.params as { id: string };
    const order = await requireOrder(ctx, id, "read");
    const rows = await ctx.q<{ id: string; full_name: string; title: string | null; email: string | null; roles: string[]; can_contact_billing: boolean }>("SELECT id, full_name, title, email, roles, can_contact_billing FROM customer_contacts WHERE customer_id = $1 ORDER BY full_name", [order.customer_id]);
    const m = await ctx.tx((q) => loadOrderMoney(q, [order.id], ctx.today()));
    return sendOk(reply, {
      order: { id: order.id, code: order.code },
      contacts: rows.map((c) => ({ id: c.id, name: c.full_name, title: c.title, email_masked: maskEmail(c.email), allowed: c.can_contact_billing && c.roles.some((x) => ["billing", "payer", "buyer"].includes(x)) && Boolean(c.email), reason: !c.can_contact_billing ? "Từ chối liên hệ thanh toán" : !c.roles.some((x) => ["billing", "payer", "buyer"].includes(x)) ? "Không phải người mua/trả tiền/kế toán" : !c.email ? "Thiếu email" : null })),
      installments: (m.get(order.id)?.installments ?? []).filter((i) => D(i.remaining).gt(0)).map((i) => ({ id: i.id, label: i.label, due_date: i.due_date, remaining: i.remaining, due_label: dueLabel(i.due_date, ctx.today(), i.remaining) }))
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });
}
