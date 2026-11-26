/**
 * M27 Bàn giao và nghiệm thu (đặc tả mục 3, 11, 19; AC32, AC33).
 * - Cổng bàn giao có phiên bản (lib/axes): hợp đồng ký đủ + hiệu lực khi bắt buộc, thu ròng đạt ngưỡng, không bị giữ do tranh chấp,
 *   thông tin người nhận đầy đủ. Kiểm tra lại quyền và cổng NGAY trước khi gửi (trong cùng transaction ghi yêu cầu).
 * - Chỉ MỘT yêu cầu cho cùng order version + target (unique ở DB). request_key ổn định lưu TRƯỚC khi gọi hệ thống đích.
 * - Gửi thành công ≠ cấp quyền thành công: "Đã tiếp nhận" chỉ khi hệ thống đích trả external_id; timeout → Chưa rõ kết quả,
 *   tra soát theo khoá trước khi gửi lại, không cấp quyền trùng, không giả "đã cấp".
 * - Sales đề nghị (tạo yêu cầu "Sẵn sàng"); vận hành thực hiện gửi theo cổng (fulfillment.execute). Quản trị kỹ thuật không có quyền.
 * - Consumer outbox: khi đơn vừa đủ cổng → việc "Sẵn sàng bàn giao" cho vận hành (dedupe) + sự kiện FulfillmentEligible.
 */
import type { FastifyInstance } from "fastify";
import type { Queryable } from "@taki/db";
import { z } from "zod";
import { CONTRACT_STATUS, DomainError, EFFECTIVE_STATUS, PAYMENT_STATUS, zExpectedVersion, zId } from "@taki/contracts";
import { D, assertTransition, fold, newId } from "@taki/domain";
import { registerConsumer, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { orderVisibilitySql, requireOrder } from "../../lib/access";
import { loadOrderAxes, type OrderAxes } from "../../lib/axes";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { callExternal, lookupExternal } from "../../lib/connectors";
import { withIdempotency } from "../../lib/idempotency";
import { nextCode } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import { registerWebhookProcessor } from "../../lib/webhook";
import type { ServerDeps } from "../../server";
import { FULFILLMENT_LABEL, FULFILLMENT_TONE, TARGET_LABEL, applyFulfillmentState, legalEntityCode, tenantToday, type FulfillmentRow, type WriteMeta } from "./g5-shared";

export const CHECKLIST_TEMPLATE: { key: string; label: string }[] = [
  { key: "recipient_confirmed", label: "Người nhận và kênh liên hệ đã xác nhận với khách" },
  { key: "kickoff_plan", label: "Lịch khởi động / khai giảng đã thống nhất" },
  { key: "entitlement_configured", label: "Quyền lợi đã cấu hình trên hệ thống đích" },
  { key: "acceptance_minutes", label: "Biên bản nghiệm thu" }
];

const FUL_COLS = "f.id, f.code, f.order_id, f.order_version, f.legal_entity_id, f.target, f.entitlement_lines, f.recipient, f.gates, f.status, f.request_key, f.external_id, f.accepted_at, f.completed_at, f.last_checked_at, f.error, f.requested_by, f.executed_by, f.dataset, f.created_at, f.version";

function cap(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Nhãn "Điều kiện ký và thu" (M27): đơn đủ cổng nêu phần đạt; đơn bị chặn nêu phần chưa đạt. */
export function gatesLabel(a: OrderAxes): string {
  const g = Object.fromEntries(a.gates.map((x) => [x.key, x]));
  const net = D(a.money.ledger.net_allocated);
  const paidFull = net.gte(a.money.ledger.obligation) && D(a.money.ledger.obligation).gt(0);
  const contractText = a.contract_status === "not_required" ? "không cần hợp đồng riêng" : g.contract_signed?.ok ? "ký đủ" : a.contract_status === "signed" ? "ký đủ, chưa hiệu lực" : a.contract_status === "none" ? "chưa có hợp đồng" : "chưa ký đủ";
  const payText = net.lte(0) ? "chưa thu" : paidFull ? "thu đủ" : g.paid_threshold?.ok ? "thu đạt ngưỡng" : "thu chưa đạt ngưỡng";
  if (a.eligible) return cap(paidFull ? `${payText} · ${contractText}` : `${contractText} · ${payText}`);
  const fail: string[] = [];
  const contractFail = !g.contract_signed?.ok;
  const payFail = !g.paid_threshold?.ok;
  if (payFail && net.lte(0)) fail.push(payText);
  if (contractFail) fail.push(contractText);
  if (payFail && net.gt(0)) fail.push(payText);
  if (!g.no_dispute_hold?.ok) fail.push("tranh chấp tạm dừng bàn giao");
  if (!g.recipient_complete?.ok) fail.push("thiếu thông tin người nhận");
  return cap(fail.join(" · "));
}

function writeMeta(ctx: Ctx): WriteMeta {
  return { tenantId: ctx.tenant.id, at: ctx.nowIso(), traceId: ctx.traceId, actor: { id: ctx.member.id, name: ctx.member.full_name, type: "user" } };
}

function asFul(r: Record<string, any>): FulfillmentRow {
  return { id: r.id, code: r.code, order_id: r.order_id, order_version: r.order_version, legal_entity_id: r.legal_entity_id, target: r.target, status: r.status, version: r.version, request_key: r.request_key, external_id: r.external_id, accepted_at: iso(r.accepted_at), requested_by: r.requested_by, dataset: r.dataset };
}

function missingOf(a: OrderAxes) {
  return a.gates.filter((g) => !g.ok).map((g) => ({ key: g.key, label: g.label, detail: g.detail }));
}

async function loadFulfillment(ctx: Ctx, id: string): Promise<Record<string, any>> {
  ctx.require("fulfillment.read");
  const params: unknown[] = [id];
  const cond = orderVisibilitySql(ctx, "o", params);
  const row = (await ctx.q(`SELECT ${FUL_COLS}, o.code AS order_code, o.version AS current_order_version, o.owner_member_id FROM fulfillment_requests f JOIN orders o ON o.id = f.order_id WHERE (f.id = $1 OR f.code = $1) AND ${cond}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

async function entitlementsOf(q: Queryable, orderId: string) {
  return (await q.query<any>("SELECT seq, sku, name, quantity, unit, entitlement FROM order_lines WHERE order_id = $1 ORDER BY seq", [orderId])).rows.map((l) => ({ seq: l.seq, sku: l.sku, name: l.name, quantity: money(l.quantity), unit: l.unit, entitlement: l.entitlement ?? {} }));
}

async function recipientOf(q: Queryable, order: { customer_id: string; channel: string; buyer_snapshot: any }) {
  const contacts = (await q.query<any>("SELECT id, full_name, title, email, phone_masked, roles FROM customer_contacts WHERE customer_id = $1 ORDER BY created_at, id", [order.customer_id])).rows;
  const prefer = order.channel === "b2c" ? "learner" : "buyer";
  const c = contacts.find((x) => (x.roles ?? []).includes(prefer)) ?? contacts.find((x) => (x.roles ?? []).includes("buyer")) ?? null;
  const b = order.buyer_snapshot ?? {};
  return { name: c?.full_name ?? b.legal_name ?? null, title: c?.title ?? null, org: b.display_name ?? b.legal_name ?? null, email: c?.email ?? b.contract_email ?? null, phone_masked: c?.phone_masked ?? null, contact_id: c?.id ?? null, role: prefer === "learner" ? "Người học" : "Người nhận bàn giao", complete: Boolean(b.legal_name && (b.contract_email || b.invoice_email)) };
}

/** Gửi yêu cầu tới hệ thống đích trong transaction; trả kết quả cho người dùng. */
async function sendInTx(q: Queryable, ctx: Ctx, f: FulfillmentRow, orderCode: string, entCount: number) {
  const m = writeMeta(ctx);
  if (f.status === "failed") assertTransition("fulfillment", "failed", "ready");
  assertTransition("fulfillment", "ready", "sent");
  const u = await q.query<{ version: number }>("UPDATE fulfillment_requests SET status = 'sent', executed_by = $3, error = NULL, last_checked_at = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [f.id, f.version, ctx.member.id, m.at]);
  if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Yêu cầu bàn giao vừa được người khác cập nhật", { currentVersion: f.version + 1 });
  await ctx.audit(q, { action: "fulfillment.sent", object_type: "fulfillment_request", object_id: f.id, summary: `${f.code}: gửi ${TARGET_LABEL[f.target]} cho ${orderCode} v${f.order_version} với khoá ${f.request_key}` });
  await q.query("UPDATE work_items SET status = 'done', done_at = $2, done_by = $3 WHERE order_id = $1 AND kind = 'fulfillment_ready' AND status = 'open'", [f.order_id, m.at, ctx.member.id]);
  const prefix = f.target === "lms" ? "LMS" : "OPS";
  const call = await callExternal(q, { tenantId: ctx.tenant.id, kind: f.target === "lms" ? "lms" : "operations", operation: "fulfill", requestKey: f.request_key, object: { type: "fulfillment_request", id: f.id }, actor: ctx.member.id, at: m.at, payload: { code: f.code, order: orderCode, order_version: f.order_version, target: f.target, entitlement_lines: entCount }, exec: () => ({ external_id: `${prefix}-EXT-${f.code.replace(/^[A-Z]+-/, "")}`, state: "accepted", data: { accepted_at: m.at } }) });
  const cur: FulfillmentRow = { ...f, status: "sent", version: u.rows[0].version };
  if (call.outcome === "ok") {
    await applyFulfillmentState(q, m, cur, call.state === "completed" ? "completed" : "accepted", { external_id: call.external_id, at: (call.data as any)?.accepted_at ?? m.at });
    const owner = (await q.query<{ owner_member_id: string | null }>("SELECT owner_member_id FROM orders WHERE id = $1", [f.order_id])).rows[0]?.owner_member_id;
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: [f.requested_by, owner].filter(Boolean) as string[], category: "fulfillment", kind: "fulfillment_accepted", title: `${f.code}: ${TARGET_LABEL[f.target]} đã tiếp nhận bàn giao ${orderCode}`, link: `/handoff?order=${f.order_id}`, object_type: "fulfillment_request", object_id: f.id, actor_member_id: ctx.member.id, at: m.at });
    return { outcome: "accepted", message: f.target === "lms" ? "LMS đã tiếp nhận yêu cầu (có mã nguồn). Quyền học chỉ coi là đã cấp khi LMS báo hoàn tất." : "Bộ phận thực hiện đã tiếp nhận (có mã nguồn). Hoàn tất khi có biên bản nghiệm thu." };
  }
  if (call.outcome === "timeout") {
    assertTransition("fulfillment", "sent", "unknown");
    await q.query("UPDATE fulfillment_requests SET status = 'unknown', last_checked_at = $2, version = version + 1 WHERE id = $1", [f.id, m.at]);
    await ctx.audit(q, { action: "fulfillment.outcome_unknown", object_type: "fulfillment_request", object_id: f.id, summary: `${f.code}: hết thời gian chờ phản hồi; chưa rõ đã cấp/nhận hay chưa. Không gửi lại khi chưa tra soát` });
    return { outcome: "unknown", message: "Hết thời gian chờ phản hồi. Gửi đi không đồng nghĩa đã cấp quyền: trạng thái giữ Chưa rõ kết quả, bấm Tra soát để tra theo khoá trước khi gửi lại." };
  }
  assertTransition("fulfillment", "sent", "failed");
  await q.query("UPDATE fulfillment_requests SET status = 'failed', error = $2, last_checked_at = $3, version = version + 1 WHERE id = $1", [f.id, (call.error ?? "Hệ thống đích trả lỗi").slice(0, 500), m.at]);
  await ctx.audit(q, { action: "fulfillment.failed", object_type: "fulfillment_request", object_id: f.id, summary: `${f.code}: hệ thống đích trả lỗi (${call.error ?? "không rõ"})` });
  return { outcome: "failed", message: `Hệ thống đích trả lỗi: ${call.error ?? "không rõ"}. Có thể gửi lại cùng khoá sau khi kiểm tra.` };
}

async function gateDenied(ctx: Ctx, orderId: string, orderCode: string, missing: { label: string }[]) {
  await ctx.tx((q) => ctx.audit(q, { action: "fulfillment.gate_failed", object_type: "order", object_id: orderId, summary: `Chặn gửi bàn giao ${orderCode}: ${missing.map((x) => x.label).join("; ")}`, outcome: "denied" }));
}

function gateError(orderCode: string, a: OrderAxes) {
  const missing = missingOf(a);
  return new DomainError("GATE_FAILED", `Chưa đủ điều kiện bàn giao ${orderCode}: ${missing.map((x) => x.label.toLowerCase()).join("; ")}. Không gửi yêu cầu, không cấp quyền.`, { context: { missing } });
}

export async function registerHandoffRoutes(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------ Webhook LMS / vận hành (sandbox)
  registerWebhookProcessor("lms_sandbox", async (q, ev, deps) => {
    const d = ev.payload.data ?? {};
    const key = String(d.request_key ?? "");
    const row = key ? (await q.query<any>("SELECT id, code, order_id, order_version, legal_entity_id, target, status, version, request_key, external_id, accepted_at, requested_by, dataset FROM fulfillment_requests WHERE request_key = $1", [key])).rows[0] : null;
    if (!row) return "ignored_unknown_request";
    if (row.status === "ready") return "ignored_not_sent";
    const m: WriteMeta = { tenantId: ev.tenant_id, at: deps.clock.nowIso(), traceId: `trc_${ev.id}`, actor: { id: "system:lms_sandbox", name: "Hệ thống đích (mô phỏng)", type: "system" } };
    const map: Record<string, "accepted" | "in_progress" | "completed" | "failed"> = { "fulfillment.accepted": "accepted", "fulfillment.in_progress": "in_progress", "fulfillment.completed": "completed", "fulfillment.failed": "failed" };
    const next = map[ev.event_type];
    if (!next) return "ignored_event_type";
    if (next !== "failed" && !d.external_id && !row.external_id) return "rejected_missing_external_id";
    return applyFulfillmentState(q, m, asFul(row), next, { external_id: d.external_id ? String(d.external_id) : null, at: d.at ? String(d.at) : null, error: d.reason ? String(d.reason) : null });
  });

  // ------------------------------------------------------------ Consumer: đơn vừa đủ cổng → việc "Sẵn sàng bàn giao" cho vận hành
  registerConsumer({
    name: "g5.fulfillment_ready",
    types: ["PaymentBalanceChanged", "ContractEffective", "ContractSignatureCompleted", "AllocationChanged"],
    async handle(q, e, now) {
      const p = (e.payload ?? {}) as Record<string, any>;
      const orderIds = new Set<string>();
      const add = (v: unknown) => { if (typeof v === "string" && v) orderIds.add(v); };
      add(p.order_id);
      if (Array.isArray(p.order_ids)) p.order_ids.forEach(add);
      if (e.aggregate_type === "order") add(e.aggregate_id);
      const contractIds = new Set<string>();
      if (typeof p.contract_id === "string") contractIds.add(p.contract_id);
      if (e.aggregate_type === "contract") contractIds.add(e.aggregate_id);
      const versionId = typeof p.contract_version_id === "string" ? p.contract_version_id : e.aggregate_type === "contract_version" ? e.aggregate_id : null;
      if (versionId) for (const r of (await q.query<{ contract_id: string }>("SELECT contract_id FROM contract_versions WHERE id = $1", [versionId])).rows) contractIds.add(r.contract_id);
      if (contractIds.size) for (const r of (await q.query<{ order_id: string }>("SELECT order_id FROM contract_orders WHERE contract_id = ANY($1)", [[...contractIds]])).rows) orderIds.add(r.order_id);
      if (!orderIds.size) return;
      const orders = (await q.query<{ id: string; code: string; version: number; legal_entity_id: string; owner_member_id: string | null }>("SELECT id, code, version, legal_entity_id, owner_member_id FROM orders WHERE id = ANY($1) AND status IN ('confirmed','closed')", [[...orderIds]])).rows;
      if (!orders.length) return;
      const today = await tenantToday(q, e.tenant_id, now);
      const axes = await loadOrderAxes(q, orders.map((o) => o.id), today);
      for (const o of orders) {
        const a = axes.get(o.id);
        if (!a?.eligible) continue;
        // Kiểm tra lại ngay trước khi tạo việc: đã có yêu cầu bàn giao còn hiệu lực cho phiên bản hiện tại thì không tạo
        const has = (await q.query("SELECT 1 FROM fulfillment_requests WHERE order_id = $1 AND order_version = $2 AND status NOT IN ('cancelled','failed') LIMIT 1", [o.id, o.version])).rows.length;
        if (has) continue;
        const wi = await q.query<{ id: string }>(
          `INSERT INTO work_items (id, tenant_id, legal_entity_id, kind, title, object_type, object_id, object_code, order_id, assignee_member_id, assignee_role, priority, due_at, status, status_label, link, dedupe_key, created_at)
           VALUES ($1,$2,$3,'fulfillment_ready',$4,'order',$5,$6,$5,NULL,'operations','normal',$7,'open','Sẵn sàng bàn giao',$8,$9,$10) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING RETURNING id`,
          [newId("wi"), e.tenant_id, o.legal_entity_id, `Sẵn sàng bàn giao ${o.code} (v${o.version})`, o.id, o.code, new Date(Date.parse(now) + 86_400_000).toISOString(), `/handoff?order=${o.id}`, `g5:ful_ready:${o.id}:v${o.version}`, now]
        );
        if (!wi.rows.length) continue;
        await writeOutbox(q, { tenant_id: e.tenant_id, legal_entity_id: o.legal_entity_id, aggregate_type: "order", aggregate_id: o.id, aggregate_version: o.version, type: "FulfillmentEligible", payload: { order_id: o.id, order_version: o.version, code: o.code, gates: a.gates.map((g) => ({ key: g.key, ok: g.ok })) }, correlation_id: e.correlation_id, causation_id: e.id, actor_ref: "system:g5", at: now });
        const ops = (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE tenant_id = $1 AND status = 'active' AND 'operations' = ANY(roles)", [e.tenant_id])).rows.map((r) => r.member_id);
        await notify(q, { tenant_id: e.tenant_id, member_ids: [...ops, ...(o.owner_member_id ? [o.owner_member_id] : [])], category: "fulfillment", kind: "fulfillment_ready", title: `${o.code} đủ điều kiện bàn giao: kiểm tra checklist và gửi`, link: `/handoff?order=${o.id}`, object_type: "order", object_id: o.id, actor_member_id: null, at: now, dedupe_key: `g5:ful_ready:${o.id}:v${o.version}` });
      }
    }
  });

  // ------------------------------------------------------------ Danh sách M27

  app.get("/api/v1/handoff", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("fulfillment.read");
    const f = z.object({ status: z.enum(["all", "blocked", "ready", "unknown", "active", "completed", "failed"]).optional(), owner: z.string().max(80).optional(), dataset: z.enum(["DEMO-A", "SCENARIO", "LIVE", "all"]).optional(), q: z.string().max(200).optional() }).parse(req.query ?? {});
    const dataset = f.dataset ?? (ctx.isDemoTenant ? "DEMO-A" : "all");
    const params: unknown[] = [];
    const cond = orderVisibilitySql(ctx, "o", params);
    let where = `${cond} AND o.status IN ('confirmed','closed')`;
    if (dataset !== "all") where += ` AND o.dataset = $${params.push(dataset)}`;
    const orders = await ctx.q<any>(`SELECT o.id, o.code, o.version, o.status, o.channel, o.dataset, o.legal_entity_id, o.owner_member_id, c.display_name AS customer_name, le.short_name AS legal_entity_name FROM orders o JOIN customers c ON c.id = o.customer_id JOIN legal_entities le ON le.id = o.legal_entity_id WHERE ${where} ORDER BY o.code`, params);
    const ids = orders.map((o) => o.id);
    const today = ctx.today();
    const axes = ids.length ? await ctx.tx((q) => loadOrderAxes(q, ids, today)) : new Map<string, OrderAxes>();
    const checklist = ids.length ? await ctx.q<{ order_id: string; total: number; done: number }>("SELECT order_id, count(*)::int AS total, count(*) FILTER (WHERE done)::int AS done FROM fulfillment_checklist WHERE order_id = ANY($1) GROUP BY order_id", [ids]) : [];
    const reqs = ids.length ? await ctx.q<any>("SELECT id, order_id, order_version, target, status, code, external_id, accepted_at FROM fulfillment_requests WHERE order_id = ANY($1) AND status <> 'cancelled' ORDER BY created_at DESC", [ids]) : [];
    const people = await membersLite(ctx, orders.map((o) => o.owner_member_id));
    const qf = f.q ? fold(f.q) : null;
    const rows = orders.map((o) => {
      const a = axes.get(o.id)!;
      const fr = a.fulfillment ? reqs.find((r) => r.id === a.fulfillment!.id) ?? null : null;
      const ck = checklist.find((c) => c.order_id === o.id);
      const forVersion = reqs.filter((r) => r.order_id === o.id && r.order_version === o.version);
      const state = a.fulfillment_status;
      const group = state === "not_eligible" ? "blocked" : state === "ready" ? "ready" : ["unknown", "sent"].includes(state) ? "unknown" : ["accepted", "in_progress"].includes(state) ? "active" : state;
      const contractCode = a.contract ? `${a.contract.code}${a.contract.version ? ` v${a.contract.version}` : ""}` : null;
      const need = a.gates.find((g) => g.key === "paid_threshold");
      return {
        order: { id: o.id, code: o.code, version: o.version, status: o.status, channel: o.channel, dataset: o.dataset, customer_name: o.customer_name, legal_entity_id: o.legal_entity_id, legal_entity_name: o.legal_entity_name },
        owner: lite(people, o.owner_member_id),
        gates: a.gates,
        eligible: a.eligible,
        gates_label: gatesLabel(a),
        blocking: missingOf(a),
        contract: a.contract ? { code: contractCode, status: a.contract_status, status_label: CONTRACT_STATUS[a.contract_status]?.label ?? a.contract_status, effective_status: a.effective_status, effective_label: a.effective_status ? EFFECTIVE_STATUS[a.effective_status]?.label ?? a.effective_status : null } : { code: null, status: a.contract_status, status_label: CONTRACT_STATUS[a.contract_status]?.label ?? a.contract_status, effective_status: null, effective_label: null },
        payment: { status: a.payment_status, label: PAYMENT_STATUS[a.payment_status]?.label ?? a.payment_status, obligation: a.money.ledger.obligation, net_allocated: a.money.ledger.net_allocated, receivable: a.money.ledger.receivable, detail: need?.detail ?? null },
        fulfillment: fr ? { id: fr.id, code: fr.code, status: fr.status, target: fr.target, target_label: TARGET_LABEL[fr.target], order_version: fr.order_version, external_id: fr.external_id, accepted_at: iso(fr.accepted_at) } : null,
        fulfillment_status: state,
        fulfillment_label: FULFILLMENT_LABEL[state] ?? state,
        fulfillment_tone: FULFILLMENT_TONE[state] ?? "neutral",
        group,
        source_code: fr ? fr.code : "Chưa gửi",
        version_note: fr && fr.order_version < o.version ? `Yêu cầu theo đơn v${fr.order_version}; đơn hiện v${o.version} (đã điều chỉnh): cần gửi cập nhật quyền lợi` : null,
        checklist: { done: ck?.done ?? 0, total: ck?.total ?? CHECKLIST_TEMPLATE.length },
        needs_reconcile: Boolean(fr && fr.status === "unknown"),
        can_send_new: a.eligible && forVersion.length === 0
      };
    }).filter((r) => (!f.status || f.status === "all" || r.group === f.status) && (!f.owner || r.owner?.id === f.owner) && (!qf || fold(`${r.order.code} ${r.order.customer_name} ${r.source_code}`).includes(qf)));
    const summary = { total: rows.length, blocked: rows.filter((r) => r.group === "blocked").length, ready: rows.filter((r) => r.group === "ready" || r.can_send_new).length, unknown: rows.filter((r) => r.group === "unknown").length, active: rows.filter((r) => r.group === "active").length, completed: rows.filter((r) => r.group === "completed").length };
    const integ = (await ctx.q<any>("SELECT status, sandbox_enabled, last_sync_at FROM integrations WHERE kind = 'lms'"))[0];
    return sendOk(reply, {
      items: rows,
      summary,
      dataset,
      owners: [...people.values()].map((m) => ({ id: m.id, name: m.display_name })),
      integration: integ ? { status: integ.status, label: integ.status === "connected" ? "Đã kết nối" : integ.sandbox_enabled ? "Chưa kết nối thật · đang dùng mô phỏng" : "Chưa kết nối", last_sync_at: iso(integ.last_sync_at) } : null,
      permissions: { can_request: ctx.has("fulfillment.request"), can_execute: ctx.has("fulfillment.execute") },
      rule: "Bàn giao khi đủ điều kiện ký và thanh toán. Chỉ một yêu cầu cho cùng phiên bản đơn; phản hồi từ LMS/vận hành mới là đã cấp hoặc đã nhận."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: dataset !== "all" ? [`Phạm vi dữ liệu: ${dataset === "DEMO-A" ? "bộ DEMO-A" : dataset}`] : [] }));
  });

  app.get("/api/v1/handoff/:orderId", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("fulfillment.read");
    const { orderId } = req.params as { orderId: string };
    const ol = await requireOrder(ctx, orderId, "read");
    const order = (await ctx.q<any>("SELECT o.id, o.code, o.version, o.status, o.channel, o.dataset, o.legal_entity_id, o.owner_member_id, o.customer_id, o.buyer_snapshot, c.display_name AS customer_name, le.short_name AS legal_entity_name FROM orders o JOIN customers c ON c.id = o.customer_id JOIN legal_entities le ON le.id = o.legal_entity_id WHERE o.id = $1", [ol.id]))[0];
    const today = ctx.today();
    const data = await ctx.tx(async (q) => {
      const a = (await loadOrderAxes(q, [order.id], today)).get(order.id)!;
      const ent = await entitlementsOf(q, order.id);
      const recipient = await recipientOf(q, order);
      const reqs = (await q.query<any>(`SELECT ${FUL_COLS} FROM fulfillment_requests f WHERE f.order_id = $1 ORDER BY f.created_at DESC`, [order.id])).rows;
      const calls = reqs.length ? (await q.query<any>("SELECT request_key, operation, outcome, external_id, error, actor_id, created_at FROM connector_calls WHERE request_key = ANY($1) ORDER BY created_at, id", [reqs.map((r) => r.request_key)])).rows : [];
      const ck = (await q.query<any>("SELECT key, label, done, done_by, done_at, evidence_ref FROM fulfillment_checklist WHERE order_id = $1 ORDER BY id", [order.id])).rows;
      const ctrIds = a.contract ? [a.contract.id] : [];
      const obligations = ctrIds.length ? (await q.query<any>("SELECT key, title, due_date::text AS due_date, status, owner_label, evidence_ref FROM contract_obligations WHERE contract_id = ANY($1) ORDER BY due_date NULLS LAST, key", [ctrIds])).rows : [];
      let content: any = null;
      if (!obligations.length && a.contract?.version_id) content = (await q.query<any>("SELECT content FROM contract_versions WHERE id = $1", [a.contract.version_id])).rows[0]?.content ?? null;
      const support = (await q.query<any>("SELECT s.id, s.subject, s.body, s.status, s.created_at, u.display_name AS customer_contact FROM support_requests s JOIN portal_users u ON u.id = s.portal_user_id WHERE s.order_id = $1 ORDER BY s.created_at DESC", [order.id])).rows;
      return { a, ent, recipient, reqs, calls, ck, obligations, content, support };
    });
    const people = await membersLite(ctx, [order.owner_member_id, ...data.reqs.flatMap((r) => [r.requested_by, r.executed_by]), ...data.ck.map((c) => c.done_by), ...data.calls.map((c) => c.actor_id)]);
    const canExec = ctx.has("fulfillment.execute");
    const canReq = canExec || ctx.has("fulfillment.request");
    const byKey = new Map(data.ck.map((c) => [c.key, c]));
    const checklist = (data.ck.length ? data.ck : CHECKLIST_TEMPLATE).map((c: any) => {
      const row = byKey.get(c.key);
      return { key: c.key, label: row?.label ?? c.label, done: Boolean(row?.done), done_by: lite(people, row?.done_by), done_at: iso(row?.done_at), evidence_ref: row?.evidence_ref ?? null, persisted: Boolean(row) };
    });
    const milestones = data.obligations.length
      ? data.obligations.map((o) => ({ key: o.key, title: o.title, due_date: o.due_date, status: o.status, owner_label: o.owner_label, evidence_ref: o.evidence_ref, source: "Nghĩa vụ hợp đồng" }))
      : (Array.isArray(data.content?.obligations) ? data.content.obligations : []).map((o: any) => ({ key: o.key, title: o.title, due_date: o.due_date ?? null, status: o.due_date ? (o.due_date < today ? "due" : "not_due") : "not_due", owner_label: o.owner ?? null, evidence_ref: null, source: "Phụ lục nghĩa vụ trong hợp đồng" }));
    const forVersion = (t: string) => data.reqs.find((r) => r.order_version === order.version && r.target === t && r.status !== "cancelled") ?? null;
    const suggested = order.channel === "b2c" || data.ent.some((e) => e.entitlement?.access_days || e.entitlement?.seats) ? "lms" : "operations";
    const sendReason = !canReq ? "Bạn không có quyền đề nghị hoặc thực hiện bàn giao" : !data.a.eligible ? `Chưa đủ điều kiện: ${missingOf(data.a).map((x) => x.label.toLowerCase()).join("; ")}` : forVersion(suggested) ? `Đã có ${forVersion(suggested).code} cho phiên bản đơn v${order.version}` : null;
    const acc = checklist.find((c) => c.key === "acceptance_minutes");
    return sendOk(reply, {
      order: { id: order.id, code: order.code, version: order.version, status: order.status, channel: order.channel, dataset: order.dataset, customer_name: order.customer_name, legal_entity_name: order.legal_entity_name, buyer_legal_name: order.buyer_snapshot?.legal_name ?? null },
      owner: lite(people, order.owner_member_id),
      axes: { status: data.a.status, contract_status: data.a.contract_status, effective_status: data.a.effective_status, payment_status: data.a.payment_status, fulfillment_status: data.a.fulfillment_status },
      contract: data.a.contract ? { ...data.a.contract, label: `${data.a.contract.code}${data.a.contract.version ? ` v${data.a.contract.version}` : ""}` } : null,
      money: { obligation: data.a.money.ledger.obligation, net_allocated: data.a.money.ledger.net_allocated, receivable: data.a.money.ledger.receivable },
      gates: data.a.gates,
      eligible: data.a.eligible,
      gates_label: gatesLabel(data.a),
      entitlements: data.ent,
      recipient: data.recipient,
      milestones,
      checklist,
      minutes: { done: Boolean(acc?.done), evidence_ref: acc?.evidence_ref ?? null, done_at: acc?.done_at ?? null },
      requests: data.reqs.map((r) => {
        const st = r.status;
        const stale = r.order_version !== order.version;
        return {
          id: r.id, code: r.code, target: r.target, target_label: TARGET_LABEL[r.target], order_version: r.order_version, stale_version: stale, status: st, label: FULFILLMENT_LABEL[st] ?? st, tone: FULFILLMENT_TONE[st] ?? "neutral",
          request_key: r.request_key, external_id: r.external_id, accepted_at: iso(r.accepted_at), completed_at: iso(r.completed_at), last_checked_at: iso(r.last_checked_at), error: r.error,
          entitlement_lines: r.entitlement_lines, recipient: r.recipient, gates_snapshot: r.gates,
          requested_by: lite(people, r.requested_by), executed_by: lite(people, r.executed_by), created_at: iso(r.created_at), version: r.version,
          calls: data.calls.filter((c) => c.request_key === r.request_key).map((c) => ({ operation: c.operation, outcome: c.outcome, external_id: c.external_id, error: c.error, actor: lite(people, c.actor_id), at: iso(c.created_at) })),
          actions: {
            can_send: canExec && ["ready", "failed"].includes(st) && !stale && data.a.eligible,
            send_reason: !canExec ? "Chỉ vận hành thực hiện gửi theo cổng" : !["ready", "failed"].includes(st) ? null : stale ? "Đơn đã đổi phiên bản: tạo yêu cầu cho phiên bản mới" : !data.a.eligible ? "Cổng bàn giao chưa đạt" : null,
            can_reconcile: canExec && ["unknown", "sent", "accepted", "in_progress"].includes(st),
            can_complete: canExec && ["accepted", "in_progress"].includes(st)
          }
        };
      }),
      support_requests: data.support.map((s) => ({ id: s.id, subject: s.subject, body: s.body, status: s.status, customer_contact: s.customer_contact, created_at: iso(s.created_at) })),
      next: { suggested_target: suggested, existing: { lms: forVersion("lms")?.code ?? null, operations: forVersion("operations")?.code ?? null }, send_reason: sendReason, will_execute: canExec },
      permissions: { can_request: canReq, can_execute: canExec, can_issue_portal_link: ctx.has("admin.portal") || order.owner_member_id === ctx.member.id }
    }, ctx.meta({ as_of: ctx.nowIso(), version: order.version }));
  });

  // ------------------------------------------------------------ Tạo / gửi yêu cầu bàn giao

  app.post("/api/v1/fulfillment-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /fulfillment-requests", async () => {
      const ctx = req.ctx;
      ctx.requireAny("fulfillment.request", "fulfillment.execute");
      const body = z.strictObject({ order_id: zId, target: z.enum(["lms", "operations"]), expected_order_version: z.number().int().min(1).optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const ol = await requireOrder(ctx, body.order_id, "read");
      if (!ctx.inLegalEntity(ol.legal_entity_id)) throw new DomainError("NOT_FOUND");
      const order = (await ctx.q<any>("SELECT id, code, version, status, channel, legal_entity_id, customer_id, buyer_snapshot, dataset FROM orders WHERE id = $1", [ol.id]))[0];
      if (body.expected_order_version !== undefined && body.expected_order_version !== order.version) throw new DomainError("VERSION_CONFLICT", `Đơn ${order.code} đã sang phiên bản v${order.version}`, { currentVersion: order.version });
      const dup = (await ctx.q<any>("SELECT id, code, status FROM fulfillment_requests WHERE order_id = $1 AND order_version = $2 AND target = $3", [order.id, order.version, body.target]))[0];
      if (dup) throw new DomainError("CONFLICT", `Đơn ${order.code} v${order.version} đã có yêu cầu bàn giao ${dup.code} (${FULFILLMENT_LABEL[dup.status] ?? dup.status}). Chỉ một yêu cầu cho cùng phiên bản đơn; dùng Tra soát nếu chưa rõ kết quả.`, { context: { existing: { id: dup.id, code: dup.code, status: dup.status } } });
      const execute = ctx.has("fulfillment.execute");
      const id = newId("ful");
      const at = ctx.nowIso();
      let result: { code: string; outcome: string; message: string };
      try {
        result = await ctx.tx(async (q) => {
          // Kiểm tra cổng NGAY trước khi ghi/gửi, trong cùng transaction
          const a = (await loadOrderAxes(q, [order.id], ctx.today())).get(order.id)!;
          if (!a.eligible) throw gateError(order.code, a);
          const ent = await entitlementsOf(q, order.id);
          const recipient = await recipientOf(q, order);
          const leCode = await legalEntityCode(q, order.legal_entity_id);
          const seq = (await q.query<{ prefix: string }>("SELECT prefix FROM doc_sequences WHERE tenant_id = $1 AND legal_entity_id = $2 AND doc_type = 'fulfillment'", [ctx.tenant.id, order.legal_entity_id])).rows[0];
          const want = body.target === "lms" ? "LMS-" : "OPS-";
          const code = seq && seq.prefix === want ? await nextCode(q, ctx.tenant.id, order.legal_entity_id, "fulfillment") : await nextCode(q, ctx.tenant.id, order.legal_entity_id, `fulfillment_${body.target}`, `${want.slice(0, -1)}-${leCode}-`);
          const gates = { ...Object.fromEntries(a.gates.map((g) => [g.key, { ok: g.ok, detail: g.detail }])), checked_at: at, order_version: order.version, checked_by: ctx.member.id };
          await q.query(
            `INSERT INTO fulfillment_requests (id, tenant_id, legal_entity_id, code, order_id, order_version, target, entitlement_lines, recipient, gates, status, request_key, requested_by, dataset, created_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ready',$11,$12,$13,$14,1)`,
            [id, ctx.tenant.id, order.legal_entity_id, code, order.id, order.version, body.target, JSON.stringify(ent), JSON.stringify(recipient), JSON.stringify(gates), `fulk_${order.id}_v${order.version}_${body.target}`, ctx.member.id, order.dataset, at]
          );
          await ctx.audit(q, { action: "fulfillment.requested", object_type: "fulfillment_request", object_id: id, summary: `Lập ${code}: bàn giao ${order.code} v${order.version} tới ${TARGET_LABEL[body.target]}${body.note ? ` (${body.note})` : ""}`, after: { status: "ready", gates } });
          if (!execute) {
            const ops = (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE tenant_id = $1 AND status = 'active' AND 'operations' = ANY(roles)", [ctx.tenant.id])).rows.map((r) => r.member_id);
            await notify(q, { tenant_id: ctx.tenant.id, member_ids: ops, category: "fulfillment", kind: "fulfillment_requested", title: `${code}: đề nghị bàn giao ${order.code}, chờ vận hành gửi`, link: `/handoff?order=${order.id}`, object_type: "fulfillment_request", object_id: id, actor_member_id: ctx.member.id, at });
            return { code, outcome: "requested", message: "Đã lập yêu cầu bàn giao (Sẵn sàng). Vận hành kiểm tra lại cổng và gửi tới hệ thống đích." };
          }
          const r = await sendInTx(q, ctx, { id, code, order_id: order.id, order_version: order.version, legal_entity_id: order.legal_entity_id, target: body.target, status: "ready", version: 1, request_key: `fulk_${order.id}_v${order.version}_${body.target}`, external_id: null, accepted_at: null, requested_by: ctx.member.id, dataset: order.dataset }, order.code, ent.length);
          return { code, ...r };
        });
      } catch (e) {
        if (e instanceof DomainError && e.code === "GATE_FAILED") await gateDenied(ctx, order.id, order.code, (e.context?.missing as { label: string }[]) ?? []);
        throw e;
      }
      ctx.emit({ to: "tenant", type: "fulfillment.updated", data: { id, order_id: order.id } });
      const row = await loadFulfillment(ctx, id);
      return { status: 201, body: { data: { request: { id: row.id, code: row.code, status: row.status, label: FULFILLMENT_LABEL[row.status], external_id: row.external_id, accepted_at: iso(row.accepted_at), order_version: row.order_version, target: row.target, request_key: row.request_key, version: row.version }, outcome: result.outcome, message: result.message }, meta: ctx.meta({ version: row.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/fulfillment-requests/:id/send", async (req, reply) =>
    withIdempotency(req, reply, "POST /fulfillment-requests/:id/send", async () => {
      const ctx = req.ctx;
      ctx.require("fulfillment.execute");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      const row = await loadFulfillment(ctx, id);
      if (row.status === "unknown" || row.status === "sent") throw new DomainError("OUTCOME_UNKNOWN", `${row.code}: kết quả lần gửi trước chưa rõ. Tra soát theo khoá trước khi gửi lại`);
      if (!["ready", "failed"].includes(row.status)) throw new DomainError("CONFLICT", `${row.code} đang ở trạng thái ${FULFILLMENT_LABEL[row.status] ?? row.status}`);
      if (row.current_order_version !== row.order_version) throw new DomainError("CONFLICT", `Đơn ${row.order_code} đã sang phiên bản v${row.current_order_version}; yêu cầu này theo v${row.order_version}. Tạo yêu cầu cho phiên bản mới.`);
      assertVersion(row.version, body.expected_version, "Yêu cầu bàn giao");
      let result: { outcome: string; message: string };
      try {
        result = await ctx.tx(async (q) => {
          const a = (await loadOrderAxes(q, [row.order_id], ctx.today())).get(row.order_id)!;
          if (!a.eligible) throw gateError(row.order_code, a);
          const ent = Array.isArray(row.entitlement_lines) ? row.entitlement_lines.length : 0;
          return sendInTx(q, ctx, asFul(row), row.order_code, ent);
        });
      } catch (e) {
        if (e instanceof DomainError && e.code === "GATE_FAILED") await gateDenied(ctx, row.order_id, row.order_code, (e.context?.missing as { label: string }[]) ?? []);
        throw e;
      }
      ctx.emit({ to: "tenant", type: "fulfillment.updated", data: { id: row.id, order_id: row.order_id } });
      const cur = await loadFulfillment(ctx, row.id);
      return { status: 200, body: { data: { request: { id: cur.id, code: cur.code, status: cur.status, label: FULFILLMENT_LABEL[cur.status], external_id: cur.external_id, accepted_at: iso(cur.accepted_at), version: cur.version }, ...result }, meta: ctx.meta({ version: cur.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/fulfillment-requests/:id/reconcile", async (req, reply) =>
    withIdempotency(req, reply, "POST /fulfillment-requests/:id/reconcile", async () => {
      const ctx = req.ctx;
      ctx.require("fulfillment.execute");
      const { id } = req.params as { id: string };
      z.strictObject({}).parse(req.body ?? {});
      const row = await loadFulfillment(ctx, id);
      if (!["unknown", "sent", "accepted", "in_progress"].includes(row.status)) throw new DomainError("CONFLICT", `${row.code} chưa gửi hoặc đã kết thúc; không cần tra soát`);
      const m = writeMeta(ctx);
      const result = await ctx.tx(async (q) => {
        const look = await lookupExternal<Record<string, any>>(q, { tenantId: ctx.tenant.id, kind: row.target === "lms" ? "lms" : "operations", operation: "fulfill", requestKey: row.request_key, object: { type: "fulfillment_request", id: row.id }, actor: ctx.member.id, at: m.at });
        await ctx.audit(q, { action: "fulfillment.reconciled", object_type: "fulfillment_request", object_id: row.id, summary: `${row.code}: tra soát theo khoá ${row.request_key}: ${look.found ? `hệ thống đích có ${look.external_id} (${look.state})` : "hệ thống đích chưa nhận"}` });
        if (look.found) {
          const st = look.state === "completed" ? "completed" : look.state === "in_progress" ? "in_progress" : look.state === "failed" ? "failed" : "accepted";
          const out = await applyFulfillmentState(q, m, asFul(row), st, { external_id: look.external_id, at: look.data?.accepted_at ?? null, error: look.data?.error ?? null });
          return { outcome: out === "duplicate" ? "unchanged" : st, found: true, message: out === "duplicate" ? "Trạng thái đã khớp hệ thống đích; không gửi lại, không cấp quyền trùng." : `Hệ thống đích đã nhận (${look.external_id}): cập nhật ${FULFILLMENT_LABEL[st].toLowerCase()}, không gửi lại.` };
        }
        if (!["unknown", "sent"].includes(row.status)) return { outcome: "unchanged", found: false, message: "Không tra được bản ghi ở hệ thống đích; giữ trạng thái hiện tại để kiểm tra thủ công." };
        assertTransition("fulfillment", row.status, "failed");
        await q.query("UPDATE fulfillment_requests SET status = 'failed', error = $2, last_checked_at = $3, version = version + 1 WHERE id = $1", [row.id, `Tra soát theo khoá: hệ thống đích chưa nhận yêu cầu. Có thể gửi lại với cùng khoá ${row.request_key}`, m.at]);
        return { outcome: "not_found", found: false, message: "Hệ thống đích chưa nhận yêu cầu. Có thể gửi lại: dùng lại cùng khoá nên không cấp quyền trùng." };
      });
      ctx.emit({ to: "tenant", type: "fulfillment.updated", data: { id: row.id, order_id: row.order_id } });
      const cur = await loadFulfillment(ctx, row.id);
      return { status: 200, body: { data: { request: { id: cur.id, code: cur.code, status: cur.status, label: FULFILLMENT_LABEL[cur.status], external_id: cur.external_id, accepted_at: iso(cur.accepted_at), version: cur.version }, ...result }, meta: ctx.meta({ version: cur.version }) } };
    }, { required: true })
  );

  /** Nghiệm thu: biên bản + bằng chứng; chỉ sau khi hệ thống đích đã tiếp nhận; checklist phải xong. */
  app.post("/api/v1/fulfillment-requests/:id/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /fulfillment-requests/:id/complete", async () => {
      const ctx = req.ctx;
      ctx.require("fulfillment.execute");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion, minutes_ref: z.string().trim().min(3, "Ghi số/tên biên bản nghiệm thu").max(300), evidence_ref: z.string().trim().max(500).optional(), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const row = await loadFulfillment(ctx, id);
      if (!["accepted", "in_progress"].includes(row.status)) throw new DomainError("GATE_FAILED", `${row.code} chưa được hệ thống đích tiếp nhận; chưa nghiệm thu được`, { context: { missing: [{ key: "accepted", label: "Hệ thống đích đã tiếp nhận (có mã nguồn)" }] } });
      assertVersion(row.version, body.expected_version, "Yêu cầu bàn giao");
      const pending = (await ctx.q<{ key: string; label: string }>("SELECT key, label FROM fulfillment_checklist WHERE order_id = $1 AND NOT done AND key <> 'acceptance_minutes'", [row.order_id]));
      if (pending.length) throw new DomainError("GATE_FAILED", "Checklist bàn giao còn mục chưa xong", { context: { missing: pending.map((p) => ({ key: p.key, label: p.label })) } });
      const m = writeMeta(ctx);
      await ctx.tx(async (q) => {
        if (row.status === "accepted") assertTransition("fulfillment", "accepted", "completed");
        else assertTransition("fulfillment", "in_progress", "completed");
        const u = await q.query("UPDATE fulfillment_requests SET status = 'completed', completed_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [row.id, body.expected_version, m.at]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Yêu cầu bàn giao vừa thay đổi", { currentVersion: row.version + 1 });
        await q.query(
          `INSERT INTO fulfillment_checklist (id, tenant_id, order_id, key, label, done, done_by, done_at, evidence_ref) VALUES ($1,$2,$3,'acceptance_minutes','Biên bản nghiệm thu',true,$4,$5,$6)
           ON CONFLICT (order_id, key) DO UPDATE SET done = true, done_by = $4, done_at = $5, evidence_ref = $6`,
          [newId("fck"), ctx.tenant.id, row.order_id, ctx.member.id, m.at, `${body.minutes_ref}${body.evidence_ref ? ` · ${body.evidence_ref}` : ""}`]
        );
        await ctx.audit(q, { action: "fulfillment.completed", object_type: "fulfillment_request", object_id: row.id, summary: `${row.code}: nghiệm thu hoàn tất theo biên bản ${body.minutes_ref}`, reason: body.note ?? null, before: { status: row.status }, after: { status: "completed", minutes_ref: body.minutes_ref } });
        await ctx.outbox(q, { aggregate_type: "fulfillment_request", aggregate_id: row.id, aggregate_version: row.version + 1, type: "FulfillmentCompleted", payload: { fulfillment_request_id: row.id, order_id: row.order_id, order_version: row.order_version, code: row.code, minutes_ref: body.minutes_ref } });
      });
      ctx.emit({ to: "tenant", type: "fulfillment.updated", data: { id: row.id, order_id: row.order_id } });
      const cur = await loadFulfillment(ctx, row.id);
      return { status: 200, body: { data: { request: { id: cur.id, code: cur.code, status: cur.status, label: FULFILLMENT_LABEL[cur.status], completed_at: iso(cur.completed_at), version: cur.version } }, meta: ctx.meta({ version: cur.version }) } };
    }, { required: true })
  );

  app.patch("/api/v1/handoff/:orderId/checklist/:key", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /handoff/:orderId/checklist/:key", async () => {
      const ctx = req.ctx;
      ctx.require("fulfillment.execute");
      const { orderId, key } = req.params as { orderId: string; key: string };
      if (!/^[a-z_]{2,40}$/.test(key)) throw new DomainError("NOT_FOUND");
      const body = z.strictObject({ done: z.boolean(), evidence_ref: z.string().trim().max(500).nullable().optional() }).parse(req.body ?? {});
      const ol = await requireOrder(ctx, orderId, "read");
      const existing = (await ctx.q<any>("SELECT id, label, done, evidence_ref FROM fulfillment_checklist WHERE order_id = $1 AND key = $2", [ol.id, key]))[0];
      const label = existing?.label ?? CHECKLIST_TEMPLATE.find((t) => t.key === key)?.label;
      if (!label) throw new DomainError("NOT_FOUND");
      if (key === "acceptance_minutes" && body.done && !(body.evidence_ref ?? existing?.evidence_ref)) throw new DomainError("VALIDATION_FAILED", "Biên bản nghiệm thu cần số/tên biên bản làm bằng chứng", { fieldErrors: { evidence_ref: "Bắt buộc với biên bản nghiệm thu" } });
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO fulfillment_checklist (id, tenant_id, order_id, key, label, done, done_by, done_at, evidence_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (order_id, key) DO UPDATE SET done = $6, done_by = $7, done_at = $8, evidence_ref = COALESCE($9, fulfillment_checklist.evidence_ref)`,
          [newId("fck"), ctx.tenant.id, ol.id, key, label, body.done, body.done ? ctx.member.id : null, body.done ? at : null, body.evidence_ref === undefined ? null : body.evidence_ref]
        );
        await ctx.audit(q, { action: "fulfillment.checklist_updated", object_type: "order", object_id: ol.id, summary: `${ol.code}: ${body.done ? "đánh dấu xong" : "bỏ đánh dấu"} "${label}"${body.evidence_ref ? ` · bằng chứng ${body.evidence_ref}` : ""}`, before: existing ? { done: existing.done } : null, after: { done: body.done } });
      });
      ctx.emit({ to: "tenant", type: "fulfillment.updated", data: { order_id: ol.id } });
      const row = (await ctx.q<any>("SELECT key, label, done, done_by, done_at, evidence_ref FROM fulfillment_checklist WHERE order_id = $1 AND key = $2", [ol.id, key]))[0];
      return { status: 200, body: { data: { key: row.key, label: row.label, done: row.done, done_at: iso(row.done_at), evidence_ref: row.evidence_ref }, meta: ctx.meta() } };
    }, { required: true })
  );
}


