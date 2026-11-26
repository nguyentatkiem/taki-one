/**
 * G3 · Lịch thu nhiều đợt (M16; đặc tả mục 7, 14; AC13-AC15; D06).
 * - Phiên bản lịch: Nháp → Chờ duyệt → Đang hiệu lực → Đã thay thế. Tổng các đợt = nghĩa vụ hiện tại (domain + DB trigger).
 * - Số đã thu theo đợt là thác nước FIFO của thu ròng phân bổ (loadOrderMoney); đổi lịch không ánh xạ lại bút toán,
 *   `mapping` ghi số đã thu tại lúc chuyển (không phân bổ cùng khoản tiền hai lần).
 * - Đợt chưa có hạn (gắn nghiệm thu/mốc) hiển thị "Chưa xác định hạn", không vào quá hạn (AC15). Khi mốc phát sinh: lưu mốc nguồn
 *   + ngày hạn đã tính bằng phiên bản lịch mới (tự kích hoạt nếu đúng quy tắc hạn đã duyệt, ngược lại gửi duyệt).
 * - Lịch do G1 tạo khi duyệt điều chỉnh (adjustment_id) hiển thị như các phiên bản khác.
 */
import type { FastifyInstance } from "fastify";
import type { Queryable } from "@taki/db";
import { z } from "zod";
import { DomainError, zDate, zPositiveMoney, zReason } from "@taki/contracts";
import { D, assertTransition, dstr, dsum, localParts, newId, validateSchedule } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, money, sendOk } from "../../http";
import { requireOrder } from "../../lib/access";
import { actorCanDecide, createApprovalRequest, expirePendingFor, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { loadOrderMoney } from "../../lib/ledger";
import { actorFromDecision, actorOf, audit, BUCKET_LABEL, businessDate, ddmm, emitBalanceChanged, INST_COLS, outbox, realignRequestsToSchedule, SCHEDULE_STATUS_LABEL, scheduleHash, TRIGGER_LABEL, vnd, waterfallOf, type Actor, type InstallmentRow } from "./g3-shared";

const zInstallment = z.strictObject({
  label: z.string().trim().min(1, "Cần tên đợt").max(80),
  amount: zPositiveMoney,
  due_date: zDate.nullable(),
  trigger_kind: z.enum(["date", "signing", "milestone", "acceptance"]).default("date"),
  trigger_ref: z.string().trim().max(200).nullable().optional(),
  group_no: z.number().int().min(1).max(50).optional(),
  due_rule: z.string().trim().max(120).nullable().optional()
});
type InstallmentIn = z.infer<typeof zInstallment>;

interface SvRow {
  id: string;
  order_id: string;
  version: number;
  status: string;
  total: string;
  reason: string | null;
  based_on_order_version: number | null;
  adjustment_id: string | null;
  mapping: Record<string, any> | null;
  created_by: string;
  created_at: string;
  approved_by: string | null;
  approval_id: string | null;
  activated_at: string | null;
}

/** Số ngày trong quy tắc hạn ("7 ngày sau nghiệm thu", "net:7"). Không có số → null (cần duyệt khi ghi mốc). */
export function ruleDays(rule: string | null | undefined): number | null {
  if (!rule) return null;
  const m = /(\d{1,3})/.exec(rule);
  return m ? Number(m[1]) : null;
}

function itemsOut(items: InstallmentRow[]) {
  return items.map((i) => ({
    id: i.id,
    seq: i.seq,
    group_no: i.group_no,
    label: i.label,
    amount: money(i.amount)!,
    due_date: dateStr(i.due_date),
    due_state: i.due_date ? "date" : "undetermined",
    due_label: i.due_date ? ddmm(i.due_date) : "Chưa xác định hạn",
    trigger_kind: i.trigger_kind,
    trigger_label: TRIGGER_LABEL[i.trigger_kind] ?? i.trigger_kind,
    trigger_ref: i.trigger_ref,
    trigger_met_at: iso(i.trigger_met_at),
    due_rule: i.due_rule
  }));
}

/**
 * Kích hoạt một phiên bản lịch (đã duyệt hoặc theo quy tắc): khoá, kiểm tra tổng = nghĩa vụ hiện tại, thay thế bản cũ,
 * ghi mapping {fifo_waterfall, allocated_net_at_switch}, audit + outbox PaymentScheduleActivated + PaymentBalanceChanged.
 */
export async function activateScheduleVersion(q: Queryable, a: Actor, svId: string, opts: { approvedBy: string | null; approvalId: string | null; note: string }) {
  const sv = (await q.query<SvRow>("SELECT * FROM payment_schedule_versions WHERE id = $1 FOR UPDATE", [svId])).rows[0];
  if (!sv) throw new DomainError("NOT_FOUND", "Không tìm thấy phiên bản lịch thu");
  assertTransition("schedule_version", sv.status, "active");
  const order = (await q.query<{ id: string; code: string; status: string; current_obligation: string | null; legal_entity_id: string; currency: string }>("SELECT id, code, status, current_obligation, legal_entity_id, currency FROM orders WHERE id = $1", [sv.order_id])).rows[0];
  const items = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE schedule_version_id = $1 ORDER BY seq`, [sv.id])).rows;
  const obligation = money(order.current_obligation) ?? "0";
  const v = validateSchedule(items.map((i) => ({ amount: money(i.amount)!, due_date: dateStr(i.due_date) })), obligation);
  if (!v.ok) throw new DomainError("SCHEDULE_MISMATCH", `Lịch v${sv.version} không còn khớp nghĩa vụ hiện tại ${vnd(obligation, order.currency)} của ${order.code} (tổng ${vnd(v.total, order.currency)}). Cần đề xuất lịch mới.`, { context: { diff: v } });
  const old = (await q.query<{ id: string; version: number }>("SELECT id, version FROM payment_schedule_versions WHERE order_id = $1 AND status = 'active' FOR UPDATE", [sv.order_id])).rows[0];
  const asOf = await businessDate(q, a.tenantId, a.at);
  const m = (await loadOrderMoney(q, [sv.order_id], asOf)).get(sv.order_id)!;
  const proj = waterfallOf(items, m.ledger.net_allocated, asOf);
  const mapping = { rule: "fifo_waterfall", from: old?.id ?? null, from_version: old?.version ?? null, allocated_net_at_switch: m.ledger.net_allocated, at: a.at, installments: proj.items.map((i) => ({ seq: i.seq, label: i.label, amount: i.amount, allocated_net: i.allocated_net, remaining: i.remaining })), note: opts.note };
  // Chỉ mục duy nhất "một lịch hiệu lực" không hoãn: thay thế bản cũ trước rồi mới kích hoạt bản mới
  if (old) await q.query("UPDATE payment_schedule_versions SET status = 'superseded' WHERE id = $1 AND status = 'active'", [old.id]);
  await q.query("UPDATE payment_schedule_versions SET status = 'active', approved_by = $2, approval_id = COALESCE($3, approval_id), activated_at = $4, mapping = $5 WHERE id = $1", [sv.id, opts.approvedBy, opts.approvalId, a.at, JSON.stringify(mapping)]);
  await audit(q, a, { action: "schedule.activated", object_type: "schedule_version", object_id: sv.id, legal_entity_id: order.legal_entity_id, summary: `Kích hoạt lịch thu ${order.code} v${sv.version}${old ? ` thay thế v${old.version}` : ""}; thu ròng tại lúc chuyển ${vnd(m.ledger.net_allocated, order.currency)} áp theo thác nước FIFO`, reason: opts.note, before: old ? { active_version: old.version } : null, after: { active_version: sv.version, total: money(sv.total) } });
  await outbox(q, a, { aggregate_type: "schedule_version", aggregate_id: sv.id, aggregate_version: sv.version, type: "PaymentScheduleActivated", legal_entity_id: order.legal_entity_id, payload: { schedule_version_id: sv.id, order_id: sv.order_id, version: sv.version, total: money(sv.total), superseded_id: old?.id ?? null } });
  await emitBalanceChanged(q, a, sv.order_id, { cause: "schedule_activated", schedule_version: sv.version });
  // Yêu cầu thu đang hiệu lực trỏ đợt của lịch cũ: nối/thay thế/thu hồi theo lịch mới
  const requests = await realignRequestsToSchedule(q, a, sv.order_id, `lịch v${sv.version}`);
  return { version: sv.version, order_code: order.code, superseded: old?.version ?? null, requests };
}

async function createScheduleVersion(q: Queryable, ctx: Ctx, order: { id: string; code: string; legal_entity_id: string; version: number; dataset: string; currency: string }, items: (InstallmentIn & { trigger_met_at?: string | null })[], reason: string, opts: { submit: boolean; adjustmentId?: string | null }) {
  // Đề xuất cũ đang chờ duyệt: huỷ và đóng phê duyệt (duyệt cũ không gắn lên nội dung mới)
  const pending = (await q.query<{ id: string; version: number }>("SELECT id, version FROM payment_schedule_versions WHERE order_id = $1 AND status IN ('pending_approval','draft') FOR UPDATE", [order.id])).rows;
  for (const p of pending) {
    await q.query("UPDATE payment_schedule_versions SET status = 'cancelled' WHERE id = $1", [p.id]);
    await expirePendingFor(q, ctx, "schedule_version", p.id, `Có đề xuất lịch mới thay thế lịch v${p.version}`);
    await ctx.audit(q, { action: "schedule.cancelled", object_type: "schedule_version", object_id: p.id, summary: `Huỷ đề xuất lịch ${order.code} v${p.version} vì có đề xuất mới`, reason });
  }
  const n = ((await q.query<{ v: number | null }>("SELECT max(version) AS v FROM payment_schedule_versions WHERE order_id = $1", [order.id])).rows[0]?.v ?? 0) + 1;
  const id = newId("sch");
  const total = dstr(dsum(items.map((i) => i.amount)));
  await q.query("INSERT INTO payment_schedule_versions (id, tenant_id, order_id, version, status, total, reason, based_on_order_version, adjustment_id, mapping, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,$10,$11)", [id, ctx.tenant.id, order.id, n, opts.submit ? "pending_approval" : "draft", total, reason, order.version, opts.adjustmentId ?? null, ctx.member.id, ctx.nowIso()]);
  const rows: { seq: number; amount: string; due_date: string | null }[] = [];
  for (const [k, i] of items.entries()) {
    const seq = k + 1;
    await q.query("INSERT INTO installments (id, tenant_id, schedule_version_id, order_id, seq, group_no, label, amount, due_date, trigger_kind, trigger_ref, trigger_met_at, due_rule) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)", [newId("inst"), ctx.tenant.id, id, order.id, seq, i.group_no ?? seq, i.label, i.amount, i.due_date, i.trigger_kind, i.trigger_ref ?? null, i.trigger_met_at ?? null, i.due_rule ?? null]);
    rows.push({ seq, amount: i.amount, due_date: i.due_date });
  }
  return { id, version: n, total, hash: scheduleHash(rows) };
}

function validateItems(items: InstallmentIn[], currency: string) {
  const fe: Record<string, string> = {};
  items.forEach((i, k) => {
    if (i.trigger_kind === "date" && !i.due_date) fe[`installments.${k}.due_date`] = "Đợt theo ngày cố định cần ngày đến hạn";
    if (currency === "VND" && !D(i.amount).isInteger()) fe[`installments.${k}.amount`] = "Số tiền VND phải là số nguyên đồng";
  });
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Lịch thu chưa hợp lệ", { fieldErrors: fe });
}

function mismatch(v: ReturnType<typeof validateSchedule>, currency: string, orderCode: string): DomainError {
  const d = D(v.diff);
  const msg = d.isZero() ? v.errors.join("; ") : `Tổng các đợt ${vnd(v.total, currency)} ${d.gt(0) ? "vượt" : "thiếu"} ${vnd(dstr(d.abs()), currency)} so với nghĩa vụ hiện tại ${vnd(v.obligation, currency)} của ${orderCode}`;
  return new DomainError("SCHEDULE_MISMATCH", msg, { context: { diff: { total: v.total, obligation: v.obligation, diff: v.diff, direction: d.gt(0) ? "over" : d.lt(0) ? "under" : "equal", errors: v.errors } } });
}

export function registerScheduleHandlers() {
  registerApprovalHandler("schedule_version", {
    label: "Lịch thu",
    async snapshot(q, objectId) {
      const sv = (await q.query<SvRow>("SELECT * FROM payment_schedule_versions WHERE id = $1", [objectId])).rows[0];
      if (!sv) throw new DomainError("NOT_FOUND");
      const order = (await q.query<{ code: string; legal_entity_id: string; current_obligation: string | null; currency: string }>("SELECT code, legal_entity_id, current_obligation, currency FROM orders WHERE id = $1", [sv.order_id])).rows[0];
      const items = (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE schedule_version_id = $1 ORDER BY seq`, [sv.id])).rows;
      const active = (await q.query<{ id: string }>("SELECT id FROM payment_schedule_versions WHERE order_id = $1 AND status = 'active'", [sv.order_id])).rows[0];
      const cur = active ? (await q.query<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE schedule_version_id = $1 ORDER BY seq`, [active.id])).rows : [];
      return {
        // Phiên bản không còn chờ duyệt (đã huỷ/kích hoạt/thay thế) → khác version để yêu cầu duyệt cũ thành "hết hiệu lực"
        version: sv.status === "pending_approval" ? sv.version : 0,
        content_hash: scheduleHash(items.map((i) => ({ seq: i.seq, amount: money(i.amount)!, due_date: dateStr(i.due_date) }))),
        amount: money(sv.total),
        legal_entity_id: order.legal_entity_id,
        order_id: sv.order_id,
        code: `Lịch thu ${order.code} v${sv.version}`,
        preview: {
          status: sv.status,
          reason: sv.reason,
          total: money(sv.total),
          obligation: money(order.current_obligation),
          matches_obligation: D(money(sv.total) ?? "0").eq(D(money(order.current_obligation) ?? "0")),
          installments: itemsOut(items),
          changes: items.map((i) => {
            const before = cur.find((c) => c.seq === i.seq);
            return { seq: i.seq, label: i.label, before_amount: before ? money(before.amount) : null, after_amount: money(i.amount), before_due: before ? dateStr(before.due_date) : null, after_due: dateStr(i.due_date), changed: !before || money(before.amount) !== money(i.amount) || dateStr(before.due_date) !== dateStr(i.due_date) };
          })
        }
      };
    },
    async onApproved(q, req: ApprovalRow, d) {
      const a = await actorFromDecision(q, d);
      await activateScheduleVersion(q, a, req.object_id, { approvedBy: d.decided_by, approvalId: req.id, note: `Duyệt ${req.code}` });
    },
    async onRejected(q, req, d) {
      const sv = (await q.query<{ status: string; order_id: string; version: number }>("SELECT status, order_id, version FROM payment_schedule_versions WHERE id = $1 FOR UPDATE", [req.object_id])).rows[0];
      if (!sv || sv.status !== "pending_approval") return;
      assertTransition("schedule_version", sv.status, "cancelled");
      await q.query("UPDATE payment_schedule_versions SET status = 'cancelled' WHERE id = $1", [req.object_id]);
      const a = await actorFromDecision(q, d);
      await audit(q, a, { action: "schedule.rejected", object_type: "schedule_version", object_id: req.object_id, legal_entity_id: req.legal_entity_id, summary: `Đề xuất lịch v${sv.version} không được áp dụng (${req.code}); lịch hiện hành giữ nguyên`, reason: d.reason });
    },
    link: (req) => `/orders/${req.order_id}/schedule`
  });
}

async function orderHeader(ctx: Ctx, id: string) {
  const o = await requireOrder(ctx, id);
  const row = (await ctx.q<{ code: string; status: string; version: number; currency: string; current_obligation: string | null; original_total: string | null; dataset: string; legal_entity_id: string; customer_name: string; customer_id: string }>("SELECT o.code, o.status, o.version, o.currency, o.current_obligation, o.original_total, o.dataset, o.legal_entity_id, o.customer_id, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1", [o.id]))[0];
  return { ...o, ...row };
}

export async function registerScheduleRoutes(app: FastifyInstance) {
  app.get("/api/v1/orders/:id/schedule", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const order = await orderHeader(ctx, id);
    const asOf = ctx.today();
    const versions = await ctx.q<SvRow>("SELECT * FROM payment_schedule_versions WHERE order_id = $1 ORDER BY version DESC", [order.id]);
    const insts = await ctx.q<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE order_id = $1 ORDER BY seq`, [order.id]);
    const m = (await ctx.tx((q) => loadOrderMoney(q, [order.id], asOf))).get(order.id)!;
    const approvals = versions.length ? await ctx.q<ApprovalRow & { decided_at: string | null; created_at: string }>("SELECT * FROM approval_requests WHERE object_type = 'schedule_version' AND object_id = ANY($1) ORDER BY created_at DESC", [versions.map((v) => v.id)]) : [];
    const adjustments = await ctx.q<{ id: string; code: string; delta: string; status: string; reason: string; effective_date: string | null }>("SELECT id, code, delta, status, reason, effective_date::text AS effective_date FROM order_adjustments WHERE order_id = $1 ORDER BY created_at", [order.id]);
    const people = await membersLite(ctx, [...versions.flatMap((v) => [v.created_by, v.approved_by]), ...approvals.flatMap((a) => [a.requested_by, (a as any).decided_by])]);
    const activeSv = versions.find((v) => v.status === "active") ?? null;
    const pendingSv = versions.find((v) => v.status === "pending_approval") ?? null;
    const apprOf = (svId: string) => approvals.find((a) => a.object_id === svId) ?? null;
    const adjCode = (aid: string | null) => (aid ? adjustments.find((x) => x.id === aid)?.code ?? null : null);
    const summary = (v: SvRow) => {
      const ap = (v.approval_id ? approvals.find((x) => x.id === v.approval_id) : null) ?? apprOf(v.id);
      const next = versions.find((w) => (w.mapping as any)?.from === v.id) ?? null;
      return {
        id: v.id,
        version: v.version,
        status: v.status,
        status_label: SCHEDULE_STATUS_LABEL[v.status] ?? v.status,
        total: money(v.total),
        reason: v.reason,
        based_on_order_version: v.based_on_order_version,
        adjustment_code: adjCode(v.adjustment_id),
        created_by: lite(people, v.created_by),
        created_at: iso(v.created_at),
        approved_by: lite(people, v.approved_by),
        activated_at: iso(v.activated_at),
        approval: ap ? { id: ap.id, code: ap.code, state: ap.state } : null,
        mapping: v.mapping ? { rule: v.mapping.rule ?? null, from_version: v.mapping.from_version ?? (v.mapping.from ? versions.find((w) => w.id === v.mapping!.from)?.version ?? null : null), allocated_net_at_switch: v.mapping.allocated_net_at_switch ?? null } : null,
        superseded_by_version: v.status === "superseded" && next ? next.version : null,
        allocated_net_at_supersede: v.status === "superseded" && next?.mapping ? next.mapping.allocated_net_at_switch ?? null : null
      };
    };
    let current: Record<string, unknown> | null = null;
    if (activeSv) {
      const rows = insts.filter((i) => i.schedule_version_id === activeSv.id);
      const items = itemsOut(rows).map((i) => {
        const w = m.installments.find((x) => x.id === i.id);
        return { ...i, allocated_net: w?.allocated_net ?? "0", remaining: w?.remaining ?? i.amount, days_overdue: w?.days_overdue ?? null, bucket: w?.bucket ?? "not_due", bucket_label: BUCKET_LABEL[w?.bucket ?? "not_due"] };
      });
      const total = dstr(dsum(items.map((i) => i.amount)));
      const groups = [...new Set(items.map((i) => i.group_no))].sort((a, b) => a - b).map((g) => {
        const gi = items.filter((i) => i.group_no === g);
        return { group_no: g, label: gi[0].label.split(" · ")[0], count: gi.length, amount: dstr(dsum(gi.map((i) => i.amount))), allocated_net: dstr(dsum(gi.map((i) => i.allocated_net))), remaining: dstr(dsum(gi.map((i) => i.remaining))) };
      });
      const obligationReadModel = money(order.current_obligation) ?? m.ledger.obligation;
      current = { ...summary(activeSv), items, groups, has_sub_milestones: groups.some((g) => g.count > 1), total, obligation: obligationReadModel, matches_obligation: D(total).eq(D(obligationReadModel)), diff: dstr(D(total).minus(D(obligationReadModel))) };
    }
    let pending: Record<string, unknown> | null = null;
    if (pendingSv) {
      const rows = insts.filter((i) => i.schedule_version_id === pendingSv.id);
      const proj = waterfallOf(rows, m.ledger.net_allocated, asOf).items;
      const curRows = activeSv ? insts.filter((i) => i.schedule_version_id === activeSv.id) : [];
      const items = itemsOut(rows).map((i) => {
        const w = proj.find((x) => x.id === i.id);
        const before = curRows.find((c) => c.seq === i.seq);
        return { ...i, projected_allocated_net: w?.allocated_net ?? "0", projected_remaining: w?.remaining ?? i.amount, projected_bucket: w?.bucket ?? null, before: before ? { amount: money(before.amount), due_date: dateStr(before.due_date), label: before.label } : null, changed: !before || money(before.amount) !== i.amount || dateStr(before.due_date) !== i.due_date || before.trigger_kind !== i.trigger_kind };
      });
      const removed = curRows.filter((c) => !rows.some((r) => r.seq === c.seq)).map((c) => ({ seq: c.seq, label: c.label, amount: money(c.amount), due_date: dateStr(c.due_date) }));
      const ap = apprOf(pendingSv.id);
      let approval: Record<string, unknown> | null = null;
      if (ap) {
        const right = ap.state === "pending" ? await actorCanDecide(ctx, { ...ap, amount: money(ap.amount) }) : { ok: false, reason: "Đã có quyết định" };
        approval = { id: ap.id, code: ap.code, state: ap.state, version: ap.version, content_hash: ap.content_hash, object_version: ap.object_version, due_at: iso(ap.due_at), require_step_up: ap.require_step_up, requested_by: lite(people, ap.requested_by), can_decide: right.ok, cannot_decide_reason: right.ok ? null : right.reason, overdue: ap.state === "pending" && ap.due_at ? Date.parse(String(iso(ap.due_at))) < ctx.now().getTime() : false };
      }
      pending = { ...summary(pendingSv), items, removed, approval, total_matches_obligation: D(money(pendingSv.total) ?? "0").eq(D(money(order.current_obligation) ?? m.ledger.obligation)) };
    }
    const canManage = ctx.has("schedule.manage");
    const confirmed = ["confirmed", "closed"].includes(order.status);
    return sendOk(
      reply,
      {
        order: { id: order.id, code: order.code, status: order.status, version: order.version, currency: order.currency, customer_name: order.customer_name, dataset: order.dataset, legal_entity_id: order.legal_entity_id },
        ledger: m.ledger,
        aging: { overdue: m.overdue, not_due: m.not_due, no_due: m.no_due, next_due: m.next_due },
        current,
        pending,
        versions: versions.map((v) => ({ ...summary(v), items: itemsOut(insts.filter((i) => i.schedule_version_id === v.id)) })),
        adjustments: adjustments.map((x) => ({ ...x, delta: money(x.delta) })),
        permissions: {
          can_propose: canManage && confirmed,
          can_propose_reason: !canManage ? "Cần quyền quản lý lịch thu (Tài chính)" : !confirmed ? "Đơn chưa xác nhận: lịch thu chính thức lập sau khi xác nhận đơn" : null,
          can_trigger: canManage && confirmed
        },
        as_of: asOf
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: order.version })
    );
  });

  app.post("/api/v1/orders/:id/schedule-versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/schedule-versions", async () => {
      const ctx = req.ctx;
      ctx.require("schedule.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ installments: z.array(zInstallment).min(1, "Cần ít nhất một đợt").max(24), reason: zReason, expected_order_version: z.number().int().min(1) }).parse(req.body ?? {});
      const order = await orderHeader(ctx, id);
      if (!["confirmed", "closed"].includes(order.status)) throw new DomainError("GATE_FAILED", "Đơn chưa xác nhận: lịch thu chính thức lập sau khi xác nhận đơn", { context: { missing: [{ key: "order_confirmed", label: "Đơn đã xác nhận" }] } });
      assertVersion(order.version, body.expected_order_version, `Đơn ${order.code}`);
      validateItems(body.installments, order.currency);
      const obligation = money(order.current_obligation) ?? "0";
      const v = validateSchedule(body.installments.map((i) => ({ amount: i.amount, due_date: i.due_date })), obligation);
      if (!v.ok) throw mismatch(v, order.currency, order.code);
      // Không có thay đổi so với lịch hiện hành → không tạo phiên bản
      const active = (await ctx.q<{ id: string }>("SELECT id FROM payment_schedule_versions WHERE order_id = $1 AND status = 'active'", [order.id]))[0];
      if (active) {
        const cur = await ctx.q<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE schedule_version_id = $1 ORDER BY seq`, [active.id]);
        const same = cur.length === body.installments.length && cur.every((c, k) => money(c.amount) === money(body.installments[k].amount) && dateStr(c.due_date) === body.installments[k].due_date && c.trigger_kind === body.installments[k].trigger_kind && c.label === body.installments[k].label);
        if (same) throw new DomainError("VALIDATION_FAILED", "Đề xuất giống lịch đang hiệu lực, không có gì để duyệt");
      }
      const out = await ctx.tx(async (q) => {
        const sv = await createScheduleVersion(q, ctx, order, body.installments, body.reason, { submit: true });
        const changes = body.installments.map((i) => `${i.label}: ${vnd(i.amount, order.currency)}, ${i.due_date ? `hạn ${ddmm(i.due_date)}` : "chưa xác định hạn"}`).join("; ");
        const ap = await createApprovalRequest(q, ctx, { object_type: "schedule_version", object_id: sv.id, object_code: `Lịch thu ${order.code} v${sv.version}`, order_id: order.id, object_version: sv.version, content_hash: sv.hash, title: `Duyệt lịch thu ${order.code} v${sv.version}`, summary: `${body.reason}. ${changes}. Tổng ${vnd(sv.total, order.currency)} bằng nghĩa vụ hiện tại.`, amount: sv.total, currency: order.currency, legal_entity_id: order.legal_entity_id, dataset: order.dataset });
        await q.query("UPDATE payment_schedule_versions SET approval_id = $2 WHERE id = $1", [sv.id, ap.id]);
        await ctx.audit(q, { action: "schedule.proposed", object_type: "schedule_version", object_id: sv.id, summary: `Đề xuất lịch thu ${order.code} v${sv.version} (${body.installments.length} đợt, tổng ${vnd(sv.total, order.currency)}) gửi duyệt ${ap.code}`, reason: body.reason, after: { installments: body.installments } });
        await ctx.outbox(q, { aggregate_type: "schedule_version", aggregate_id: sv.id, aggregate_version: sv.version, type: "PaymentScheduleProposed", payload: { schedule_version_id: sv.id, order_id: order.id, version: sv.version, total: sv.total, approval_id: ap.id } });
        return { ...sv, approval: { id: ap.id, code: ap.code, state: ap.state } };
      });
      ctx.emit({ to: "tenant", type: "schedule.updated", data: { id: out.id, order_id: order.id } });
      return { status: 201, body: { data: { id: out.id, version: out.version, status: "pending_approval", total: out.total, content_hash: out.hash, approval: out.approval }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/installments/:id/trigger", async (req, reply) =>
    withIdempotency(req, reply, "POST /installments/:id/trigger", async () => {
      const ctx = req.ctx;
      ctx.require("schedule.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ met_at: z.string().datetime({ offset: true }), due_in_days: z.number().int().min(0).max(365), source_ref: z.string().trim().min(2, "Cần mã/tên tài liệu nguồn của mốc").max(200), note: z.string().trim().max(500).nullable().optional() }).parse(req.body ?? {});
      const inst = (await ctx.q<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE id = $1`, [id]))[0];
      if (!inst) throw new DomainError("NOT_FOUND");
      const order = await orderHeader(ctx, inst.order_id);
      const sv = (await ctx.q<SvRow>("SELECT * FROM payment_schedule_versions WHERE id = $1", [inst.schedule_version_id]))[0];
      if (sv.status !== "active") throw new DomainError("CONFLICT", `Đợt thuộc lịch v${sv.version} không còn hiệu lực; mở lịch hiện hành`);
      if (inst.trigger_kind === "date") throw new DomainError("VALIDATION_FAILED", "Đợt theo ngày cố định không cần ghi nhận mốc");
      if (inst.trigger_met_at) throw new DomainError("CONFLICT", `Mốc của ${inst.label} đã được ghi nhận lúc ${iso(inst.trigger_met_at)}`);
      if (Date.parse(body.met_at) > ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời điểm mốc không được ở tương lai", { fieldErrors: { met_at: "Không được ở tương lai" } });
      const pendingOther = (await ctx.q<{ version: number }>("SELECT version FROM payment_schedule_versions WHERE order_id = $1 AND status = 'pending_approval'", [order.id]))[0];
      if (pendingOther) throw new DomainError("CONFLICT", `Đang có lịch v${pendingOther.version} chờ duyệt; xử lý đề xuất đó trước khi ghi nhận mốc`);
      const tz = ctx.setting("business_timezone", ctx.tenant.timezone);
      const due = (() => {
        const d = new Date(`${localParts(new Date(body.met_at), tz).date}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() + body.due_in_days);
        return d.toISOString().slice(0, 10);
      })();
      const rule = ruleDays(inst.due_rule);
      const auto = rule !== null && rule === body.due_in_days;
      const all = await ctx.q<InstallmentRow>(`SELECT ${INST_COLS} FROM installments WHERE schedule_version_id = $1 ORDER BY seq`, [sv.id]);
      const items = all.map((i) => ({ label: i.label, amount: money(i.amount)!, due_date: i.id === inst.id ? due : dateStr(i.due_date), trigger_kind: i.trigger_kind as InstallmentIn["trigger_kind"], trigger_ref: i.id === inst.id ? body.source_ref : i.trigger_ref, group_no: i.group_no, due_rule: i.due_rule, trigger_met_at: i.id === inst.id ? body.met_at : i.trigger_met_at ? iso(i.trigger_met_at) : null }));
      const reason = `${inst.label}: ${TRIGGER_LABEL[inst.trigger_kind] ?? inst.trigger_kind} đạt lúc ${body.met_at} (nguồn ${body.source_ref}); hạn tính ${ddmm(due)} (${body.due_in_days} ngày)${auto ? " theo quy tắc đã duyệt" : inst.due_rule ? `, khác quy tắc "${inst.due_rule}" nên cần duyệt` : ", chưa có quy tắc hạn nên cần duyệt"}`;
      const out = await ctx.tx(async (q) => {
        const created = await createScheduleVersion(q, ctx, order, items, reason, { submit: true });
        await ctx.audit(q, { action: "installment.trigger_recorded", object_type: "installment", object_id: inst.id, summary: reason, after: { met_at: body.met_at, source_ref: body.source_ref, due_date: due, schedule_version: created.version } });
        if (auto) {
          const r = await activateScheduleVersion(q, actorOf(ctx), created.id, { approvedBy: null, approvalId: null, note: `Kích hoạt theo quy tắc hạn "${inst.due_rule}" khi ghi nhận mốc ${body.source_ref}` });
          return { ...created, status: "active", approval: null, activated: r };
        }
        const ap = await createApprovalRequest(q, ctx, { object_type: "schedule_version", object_id: created.id, object_code: `Lịch thu ${order.code} v${created.version}`, order_id: order.id, object_version: created.version, content_hash: created.hash, title: `Duyệt hạn đợt ${inst.label} (${order.code} v${created.version})`, summary: reason, amount: created.total, currency: order.currency, legal_entity_id: order.legal_entity_id, dataset: order.dataset });
        await q.query("UPDATE payment_schedule_versions SET approval_id = $2 WHERE id = $1", [created.id, ap.id]);
        return { ...created, status: "pending_approval", approval: { id: ap.id, code: ap.code, state: ap.state }, activated: null };
      });
      ctx.emit({ to: "tenant", type: "schedule.updated", data: { id: out.id, order_id: order.id } });
      return { status: 201, body: { data: { schedule_version_id: out.id, version: out.version, status: out.status, due_date: due, auto_activated: auto, approval: out.approval }, meta: ctx.meta() } };
    }, { required: true })
  );
}
