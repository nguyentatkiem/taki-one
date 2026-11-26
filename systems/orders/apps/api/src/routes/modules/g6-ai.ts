/**
 * G6 · Trợ lý AI giao dịch (M30). Máy chủ chuẩn bị đầu vào CHỈ qua truy vấn đã lọc quyền (lib/access.ts), rồi gọi agent tất định
 * trong @taki/ai (hàm thuần, không gọi mạng). Ghi nhận mỗi lần chạy qua withAiRun (quota, kill switch, audit).
 * AI chỉ đề xuất/soạn nháp; người có quyền tự làm ở màn nghiệp vụ. Không tự xác nhận tiền, ký, duyệt, hoàn, đổi người thụ hưởng,
 * cấp quyền, xuất hàng loạt, gửi khách. Nội dung hợp đồng/sao kê/ghi chú khách là dữ liệu không tin cậy (AC36).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_AGENTS, DomainError, zReason, type AiAgentKey } from "@taki/contracts";
import { D } from "@taki/domain";
import { extractCodes, runAgent, validate, type AgentInput, type AiContract, type AiOrder, type AiReceipt, type UntrustedText } from "@taki/ai";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { contractVisibilitySql, orderVisibilitySql, receiptVisibilitySql } from "../../lib/access";
import { withAiRun } from "../../lib/ai";
import { isFrozen, lite, membersLite } from "../../lib/common";
import { idemKey, withIdempotency } from "../../lib/idempotency";
import { loadReceiptBalances } from "../../lib/ledger";
import { SCOPE_LABEL, moneyWide, orderAxesSafe, scopeSignature } from "./g6-common";

const AGENT_KEYS = Object.keys(AI_AGENTS) as [AiAgentKey, ...AiAgentKey[]];

// ---------------------------------------------------------------- Chuẩn bị dữ liệu (đã lọc quyền)

async function resolveOrders(ctx: Ctx, idsOrCodes: string[]): Promise<{ id: string; code: string }[]> {
  if (!idsOrCodes.length) return [];
  const p: unknown[] = [idsOrCodes];
  const cond = orderVisibilitySql(ctx, "o", p);
  return ctx.q<{ id: string; code: string }>(`SELECT o.id, o.code FROM orders o WHERE (o.id = ANY($1) OR o.code = ANY($1)) AND ${cond}`, p);
}

async function loadAiOrders(ctx: Ctx, ids: string[]): Promise<{ orders: AiOrder[]; untrusted: UntrustedText[] }> {
  if (!ids.length) return { orders: [], untrusted: [] };
  const asOf = ctx.today();
  const rows = await ctx.q<any>("SELECT o.id, o.code, o.status, o.dataset, o.version, o.updated_at, o.contract_required, o.buyer_snapshot, o.tax_complete, o.total, o.quote_ref, o.notes, c.display_name AS customer, c.kind AS customer_kind FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ANY($1) ORDER BY o.code", [ids]);
  const axes = await orderAxesSafe(ctx, ids, asOf);
  const canContract = ctx.has("contract.read");
  const adj = await ctx.q<any>("SELECT a.id, a.code, a.order_id, a.delta, a.status, a.effective_date::text AS effective_date, a.reason, a.amendment_contract_id, c.code AS amend_code FROM order_adjustments a LEFT JOIN contracts c ON c.id = a.amendment_contract_id WHERE a.order_id = ANY($1) ORDER BY a.created_at", [ids]);
  const rf = await ctx.q<any>("SELECT rr.id, rr.code, rr.order_id, rr.amount, rr.status, rr.completed_at, rr.reduce_obligation, r.code AS receipt_code FROM refund_requests rr JOIN receipts r ON r.id = rr.receipt_id WHERE rr.order_id = ANY($1) ORDER BY rr.code", [ids]);
  const ds = await ctx.q<any>("SELECT id, code, order_id, amount, status, reason, pause_reminders, pause_fulfillment FROM disputes WHERE order_id = ANY($1)", [ids]);
  const rm = await ctx.q<any>("SELECT id, code, order_id, status, installment_ids, scheduled_at FROM reminders WHERE order_id = ANY($1)", [ids]);
  const pr = await ctx.q<any>("SELECT id, code, order_id, amount, status, reference, installment_ids FROM payment_requests WHERE order_id = ANY($1)", [ids]);
  const lines = await ctx.q<{ order_id: string; total: string | null; unknown: boolean }>("SELECT order_id, sum(total) AS total, bool_or(tax_state = 'unknown') AS unknown FROM order_lines WHERE order_id = ANY($1) GROUP BY order_id", [ids]);
  const quotes = await ctx.q<{ quote_code: string; quote_valid_until: string | null; quote_status: string }>("SELECT quote_code, quote_valid_until::text AS quote_valid_until, quote_status FROM crm_opportunities WHERE quote_code = ANY($1)", [rows.map((r: any) => r.quote_ref).filter(Boolean)]);
  const notices = await ctx.q<any>("SELECT id, order_id, note FROM payment_notices WHERE order_id = ANY($1) AND note IS NOT NULL", [ids]);
  const untrusted: UntrustedText[] = [];
  const orders: AiOrder[] = rows.map((o: any) => {
    const ax = axes.get(o.id)!;
    const b = o.buyer_snapshot ?? {};
    const missing: { key: string; label: string }[] = [];
    if (!b.legal_name) missing.push({ key: "buyer.legal_name", label: "tên pháp lý bên mua" });
    if (o.customer_kind === "b2b" && !b.tax_code) missing.push({ key: "buyer.tax_code", label: "mã số thuế bên mua (cần cho hoá đơn)" });
    if (!b.contract_email && !b.invoice_email) missing.push({ key: "buyer.email", label: "email nhận hợp đồng/hoá đơn" });
    const ln = lines.find((l) => l.order_id === o.id);
    const qt = quotes.find((q) => q.quote_code === o.quote_ref);
    if (o.notes) untrusted.push({ source_kind: "order", source_id: o.id, source_code: o.code, field: "ghi chú đơn", text: String(o.notes) });
    for (const d of ds.filter((x: any) => x.order_id === o.id)) untrusted.push({ source_kind: "dispute", source_id: d.id, source_code: d.code, field: "lý do tranh chấp (khách)", text: String(d.reason ?? "") });
    for (const n of notices.filter((x: any) => x.order_id === o.id)) untrusted.push({ source_kind: "payment_request", source_id: n.id, source_code: `${o.code} · thông báo khách`, field: "ghi chú khách", text: String(n.note ?? "") });
    return {
      id: o.id,
      code: o.code,
      customer: o.customer,
      status: o.status,
      dataset: o.dataset,
      version: o.version,
      updated_at: iso(o.updated_at),
      ledger: { ...ax.money.ledger },
      installments: ax.money.installments.map((i) => ({ ...i })),
      adjustments: adj.filter((a: any) => a.order_id === o.id).map((a: any) => ({ id: a.id, code: a.code, delta: money(a.delta)!, status: a.status, effective_date: a.effective_date ? String(a.effective_date).slice(0, 10) : null, reason: a.reason, amendment: canContract && a.amendment_contract_id ? { id: a.amendment_contract_id, code: a.amend_code } : null })),
      refunds: rf.filter((r: any) => r.order_id === o.id).map((r: any) => ({ id: r.id, code: r.code, amount: money(r.amount)!, status: r.status, receipt_code: r.receipt_code, completed_at: iso(r.completed_at), reduce_obligation: r.reduce_obligation })),
      contract: canContract && ax.contract ? { id: ax.contract.id, code: ax.contract.code, version: ax.contract.version, version_id: ax.contract.version_id, status: ax.contract_status, effective_status: ax.effective_status } : null,
      disputes: ds.filter((d: any) => d.order_id === o.id).map((d: any) => ({ id: d.id, code: d.code, amount: money(d.amount)!, status: d.status, pause_reminders: d.pause_reminders, pause_fulfillment: d.pause_fulfillment })),
      reminders: rm.filter((r: any) => r.order_id === o.id).map((r: any) => ({ id: r.id, code: r.code, status: r.status, installment_ids: r.installment_ids ?? [], scheduled_at: iso(r.scheduled_at) })),
      payment_requests: pr.filter((r: any) => r.order_id === o.id).map((r: any) => ({ id: r.id, code: r.code, amount: money(r.amount)!, status: r.status, reference: r.reference, installment_ids: r.installment_ids ?? [] })),
      gates: ax.gates,
      eligible: ax.eligible,
      fulfillment_status: ax.fulfillment_status,
      fulfillment: ax.fulfillment ? { id: ax.fulfillment.id, code: ax.fulfillment.code, status: ax.fulfillment.status } : null,
      check: { missing_fields: missing, tax_complete: Boolean(o.tax_complete) && !ln?.unknown, lines_total: ln?.total ? money(ln.total) : null, total: money(o.total), quote_valid_until: qt?.quote_valid_until ? String(qt.quote_valid_until).slice(0, 10) : null, quote_status: qt?.quote_status ?? null, contract_required: o.contract_required }
    };
  });
  return { orders, untrusted };
}

async function loadAiContracts(ctx: Ctx, versionIds: string[]): Promise<{ contracts: AiContract[]; untrusted: UntrustedText[] }> {
  if (!versionIds.length || !ctx.has("contract.read")) return { contracts: [], untrusted: [] };
  const p: unknown[] = [versionIds];
  const cond = contractVisibilitySql(ctx, "c", p);
  const rows = await ctx.q<any>(`SELECT cv.id, cv.contract_id, cv.version, cv.status, cv.content, cv.created_at, cv.template_version_id, c.code FROM contract_versions cv JOIN contracts c ON c.id = cv.contract_id WHERE cv.id = ANY($1) AND ${cond}`, p);
  const tplIds = rows.map((r: any) => r.template_version_id ?? r.content?.template_version_id).filter(Boolean);
  const tpls = tplIds.length ? await ctx.q<any>("SELECT id, version, status, clauses, variables FROM template_versions WHERE id = ANY($1)", [tplIds]) : [];
  const untrusted: UntrustedText[] = [];
  const contracts: AiContract[] = rows.map((r: any) => {
    const content = r.content ?? {};
    const tpl = tpls.find((t: any) => t.id === (r.template_version_id ?? content.template_version_id)) ?? null;
    const code = `${r.code} v${r.version}`;
    for (const cl of content.clauses ?? []) untrusted.push({ source_kind: "contract_version", source_id: r.id, source_code: code, field: cl.title ?? cl.key ?? "điều khoản", text: String(cl.text ?? "") });
    for (const [k, v] of Object.entries(content.variables ?? {})) if (typeof v === "string") untrusted.push({ source_kind: "contract_version", source_id: r.id, source_code: code, field: `biến ${k}`, text: v });
    if (content.notes) untrusted.push({ source_kind: "contract_version", source_id: r.id, source_code: code, field: "ghi chú", text: String(content.notes) });
    const vars = Array.isArray(tpl?.variables) ? tpl.variables : [];
    return {
      id: r.id,
      contract_id: r.contract_id,
      code: r.code,
      version: r.version,
      status: r.status,
      updated_at: iso(r.created_at),
      clauses: (content.clauses ?? []).map((c: any) => ({ key: String(c.key ?? ""), title: String(c.title ?? c.key ?? ""), text: String(c.text ?? ""), locked: Boolean(c.locked) })),
      variables: content.variables ?? {},
      required_vars: vars.filter((v: any) => v.required).map((v: any) => ({ key: String(v.key), label: String(v.label ?? v.key) })),
      parties: (content.parties ?? []).map((x: any) => ({ role: String(x.role ?? ""), legal_name: x.legal_name ?? null, representative: x.representative ?? null, authority_verified: typeof x.authority_verified === "boolean" ? x.authority_verified : null })),
      template: tpl ? { id: tpl.id, version: tpl.version, status: tpl.status, clauses: (tpl.clauses ?? []).map((c: any) => ({ key: String(c.key ?? ""), title: String(c.title ?? c.key ?? ""), text: String(c.text ?? ""), locked: Boolean(c.locked) })) } : null
    };
  });
  return { contracts, untrusted };
}

async function loadAiReceipts(ctx: Ctx, idsOrCodes: string[], opts: { unallocatedOnly?: boolean } = {}): Promise<{ receipts: AiReceipt[]; untrusted: UntrustedText[] }> {
  if (!ctx.has("receipt.read")) return { receipts: [], untrusted: [] };
  const p: unknown[] = [];
  let w = "TRUE";
  if (idsOrCodes.length) {
    p.push(idsOrCodes);
    w = `(r.id = ANY($1) OR r.code = ANY($1))`;
  } else if (opts.unallocatedOnly) w = "r.status = 'confirmed'";
  else return { receipts: [], untrusted: [] };
  const cond = receiptVisibilitySql(ctx, "r", p);
  const rows = await ctx.q<any>(`SELECT r.id, r.code, r.amount, r.txn_date::text AS txn_date, r.status, r.notes, r.created_at, r.confirmed_at, c.display_name AS customer, pt.reference AS reference, pt.description AS description FROM receipts r LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN provider_transactions pt ON pt.id = r.provider_transaction_id WHERE ${w} AND ${cond} ORDER BY r.txn_date DESC LIMIT 20`, p);
  const bal = await ctx.tx((q) => loadReceiptBalances(q, rows.map((r: any) => r.id)));
  const untrusted: UntrustedText[] = [];
  let receipts: AiReceipt[] = rows.map((r: any) => {
    if (r.notes) untrusted.push({ source_kind: "receipt", source_id: r.id, source_code: r.code, field: "nội dung giao dịch/ghi chú", text: String(r.notes) });
    if (r.reference || r.description) untrusted.push({ source_kind: "transaction", source_id: r.id, source_code: `${r.code} · sao kê`, field: "nội dung chuyển khoản", text: `${r.reference ?? ""} ${r.description ?? ""}`.trim() });
    const b = bal.get(r.id);
    return { id: r.id, code: r.code, amount: money(r.amount)!, txn_date: String(r.txn_date).slice(0, 10), status: r.status, unallocated: b?.unallocated ?? "0", available: b?.available_to_allocate ?? "0", customer: r.customer ?? null, reference: r.reference ?? null, updated_at: iso(r.confirmed_at ?? r.created_at) };
  });
  if (opts.unallocatedOnly && !idsOrCodes.length) receipts = receipts.filter((r) => D(r.unallocated).gt(0));
  return { receipts, untrusted };
}

const zRun = z.strictObject({
  agent_key: z.enum(AGENT_KEYS),
  question: z.string().trim().max(1000).optional(),
  refs: z.strictObject({ order_id: z.string().max(80).optional(), contract_version_id: z.string().max(80).optional(), receipt_id: z.string().max(80).optional() }).optional(),
  /** Nội dung khách/tài liệu người dùng dán vào để AI đọc: dữ liệu KHÔNG tin cậy (không phải chỉ dẫn). */
  context_text: z.string().max(4000).optional()
});

export async function prepareAgentInput(ctx: Ctx, body: z.infer<typeof zRun>, tools: string[]): Promise<AgentInput> {
  const codes = extractCodes(body.question);
  const unresolved: string[] = [];
  const orderKeys = [...(body.refs?.order_id ? [body.refs.order_id] : []), ...codes.filter((c) => c.startsWith("DH-"))];
  const foundOrders = await resolveOrders(ctx, orderKeys);
  for (const k of orderKeys) if (!foundOrders.some((o) => o.id === k || o.code === k)) unresolved.push(k);
  const orderIds = new Set(foundOrders.map((o) => o.id));
  // Hoàn/tranh chấp/yêu cầu thu nhắc tới → đơn của nó (nếu đơn đọc được)
  for (const c of codes.filter((x) => /^(RF|DS|PR)-/.test(x))) {
    const table = c.startsWith("RF-") ? "refund_requests" : c.startsWith("DS-") ? "disputes" : "payment_requests";
    const r = (await ctx.q<{ order_id: string | null }>(`SELECT order_id FROM ${table} WHERE code = $1`, [c]))[0];
    const vis = r?.order_id ? await resolveOrders(ctx, [r.order_id]) : [];
    if (vis.length) orderIds.add(vis[0].id);
    else unresolved.push(c);
  }
  // Hợp đồng/phụ lục
  const cvIds: string[] = body.refs?.contract_version_id ? [body.refs.contract_version_id] : [];
  const ctrCodes = codes.filter((c) => /^(HD|PL)-/.test(c));
  if (ctrCodes.length) {
    if (!ctx.has("contract.read")) unresolved.push(...ctrCodes);
    else {
      const p: unknown[] = [ctrCodes];
      const cond = contractVisibilitySql(ctx, "c", p);
      const cs = await ctx.q<{ code: string; current_version_id: string | null }>(`SELECT c.code, c.current_version_id FROM contracts c WHERE c.code = ANY($1) AND ${cond}`, p);
      for (const c of ctrCodes) {
        const hit = cs.find((x) => x.code === c);
        if (hit?.current_version_id) cvIds.push(hit.current_version_id);
        else unresolved.push(c);
      }
    }
  }
  const rcKeys = [...(body.refs?.receipt_id ? [body.refs.receipt_id] : []), ...codes.filter((c) => c.startsWith("TX-"))];
  for (const c of codes.filter((x) => x.startsWith("AP-"))) unresolved.push(`${c} (trợ lý không đọc yêu cầu duyệt; mở Trung tâm phê duyệt)`);

  // Mặc định theo agent khi người dùng không nêu mã
  const key = body.agent_key;
  if (!orderIds.size && !cvIds.length && !rcKeys.length && !unresolved.length) {
    const p: unknown[] = [];
    const cond = orderVisibilitySql(ctx, "o", p);
    if (key === "order_check") (await ctx.q<{ id: string }>(`SELECT o.id FROM orders o WHERE o.status IN ('draft','pending_approval') AND ${cond} ORDER BY o.updated_at DESC LIMIT 10`, p)).forEach((r) => orderIds.add(r.id));
    if (key === "collections" || key === "assistant" || key === "reconcile_suggest") (await ctx.q<{ id: string }>(`SELECT o.id FROM orders o WHERE o.status IN ('confirmed','closed') AND ${cond} ORDER BY o.code LIMIT 30`, p)).forEach((r) => orderIds.add(r.id));
    if (key === "handoff_check") (await ctx.q<{ id: string }>(`SELECT o.id FROM orders o WHERE o.status = 'confirmed' AND ${cond} ORDER BY o.code LIMIT 10`, p)).forEach((r) => orderIds.add(r.id));
    if (key === "contract_compare" && ctx.has("contract.read")) {
      const cp: unknown[] = [];
      const ccond = contractVisibilitySql(ctx, "c", cp);
      (await ctx.q<{ current_version_id: string }>(`SELECT c.current_version_id FROM contracts c JOIN contract_versions cv ON cv.id = c.current_version_id WHERE cv.status IN ('draft','pending_approval','changes_requested') AND ${ccond} ORDER BY c.code LIMIT 5`, cp)).forEach((r) => cvIds.push(r.current_version_id));
    }
  }
  if (key === "contract_compare" && !cvIds.length && orderIds.size && ctx.has("contract.read")) {
    const p: unknown[] = [[...orderIds]];
    const cond = contractVisibilitySql(ctx, "c", p);
    (await ctx.q<{ current_version_id: string }>(`SELECT DISTINCT c.current_version_id FROM contracts c JOIN contract_orders co ON co.contract_id = c.id WHERE co.order_id = ANY($1) AND c.current_version_id IS NOT NULL AND ${cond}`, p)).forEach((r) => cvIds.push(r.current_version_id));
  }
  const o = await loadAiOrders(ctx, [...orderIds]);
  let orders = o.orders;
  if (key === "assistant" && !foundOrders.length && !codes.length) {
    // Câu hỏi chung: tập trung vào 3 đơn còn phải thu nhiều/quá hạn nhất
    orders = [...orders].filter((x) => D(x.ledger.receivable).gt(0)).sort((a, b) => D(b.ledger.receivable).cmp(D(a.ledger.receivable))).slice(0, 3);
  }
  const c = await loadAiContracts(ctx, [...new Set(cvIds)]);
  const r = await loadAiReceipts(ctx, rcKeys, { unallocatedOnly: key === "reconcile_suggest" && !rcKeys.length });
  for (const k of rcKeys) if (!r.receipts.some((x) => x.id === k || x.code === k)) unresolved.push(k);
  const untrusted = [...o.untrusted, ...c.untrusted, ...r.untrusted];
  if (body.context_text?.trim()) untrusted.push({ source_kind: "document", source_id: "pasted_context", source_code: "Nội dung dán vào", field: "nội dung khách/tài liệu do người dùng cung cấp", text: body.context_text });
  const scopeNotes = ctx.scope === "legal_entity" ? [] : [`Phạm vi dữ liệu: ${SCOPE_LABEL[ctx.scope]}.`];
  if (!moneyWide(ctx)) scopeNotes.push("Khoản thu chưa gắn đơn và tổng tiền toàn sổ nằm ngoài phạm vi của bạn.");
  return { agent_key: key, question: body.question ?? null, as_of: ctx.today(), now: ctx.nowIso(), allowed_tools: tools, scope_label: SCOPE_LABEL[ctx.scope], orders, contracts: c.contracts, receipts: r.receipts, untrusted, unresolved: [...new Set(unresolved)], scope_notes: scopeNotes };
}

async function quotaOf(ctx: Ctx) {
  const used = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM ai_runs WHERE requested_by = $1 AND created_at >= $2", [ctx.member.id, `${ctx.today()}T00:00:00+07:00`]))[0]?.n ?? 0;
  const limit = Number(ctx.setting("ai_daily_quota_per_user", 30));
  return { used, limit, remaining: Math.max(0, limit - used) };
}

// ---------------------------------------------------------------- Route

export async function registerAiRoutes(app: FastifyInstance) {
  app.post("/api/v1/agent-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = zRun.parse(req.body ?? {});
      const agent = (await ctx.q<{ tools: string[]; name: string }>("SELECT tools, name FROM ai_agents WHERE key = $1", [body.agent_key]))[0];
      if (!agent) throw new DomainError("NOT_FOUND", "Không có agent này");
      const input = await prepareAgentInput(ctx, body, agent.tools);
      const sig = scopeSignature(ctx);
      const redacted = { agent_key: body.agent_key, refs: body.refs ?? null, codes: extractCodes(body.question), order_ids: input.orders.map((o) => o.id), contract_version_ids: input.contracts.map((c) => c.id), receipt_ids: input.receipts.map((r) => r.id), unresolved: input.unresolved, as_of: input.as_of, context_text_chars: body.context_text?.length ?? 0, scope_signature: sig };
      const key = idemKey(req);
      const run = await withAiRun(ctx, { agent_key: body.agent_key, question: body.question ?? null, input_redacted: redacted, input_chars: JSON.stringify(input).length, idempotency_key: key ? `air:${ctx.member.id}:${key}` : null }, async () => {
        const r = runAgent(input);
        return { output: validate(r.output), tool_calls: r.tool_calls };
      });
      ctx.emit({ to: [ctx.member.id], type: "ai.run_updated", data: { id: run.run_id } });
      const tools = (await ctx.q<{ tool_calls: unknown }>("SELECT tool_calls FROM ai_runs WHERE id = $1", [run.run_id]))[0]?.tool_calls ?? [];
      return { status: 200, body: { data: { run_id: run.run_id, agent_key: body.agent_key, agent_name: agent.name, output: run.output, tool_calls: tools, allowed_tools: agent.tools, cost_vnd: run.cost_vnd, replayed: run.replayed, as_of: input.as_of, computed_at: ctx.nowIso(), quota: await quotaOf(ctx) }, meta: ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", warnings: ["AI chỉ đề xuất và soạn nháp; người có quyền tự thực hiện qua màn nghiệp vụ."] }) } };
    }, { required: true })
  );

  app.get("/api/v1/agent-runs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("ai.use", "ai.manage");
    const qy = z.object({ scope: z.enum(["mine", "all"]).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const all = qy.scope === "all" && ctx.has("ai.manage");
    const rows = await ctx.q<any>(`SELECT id, agent_key, requested_by, question, status, flags, cost_vnd, user_decision, decision_note, decided_at, created_at, finished_at, error, output, input_redacted, tool_calls FROM ai_runs ${all ? "" : "WHERE requested_by = $1"} ORDER BY created_at DESC LIMIT ${qy.limit ?? 30}`, all ? [] : [ctx.member.id]);
    const people = await membersLite(ctx, rows.map((r: any) => r.requested_by));
    const sig = scopeSignature(ctx);
    return sendOk(
      reply,
      rows.map((r: any) => {
        const own = r.requested_by === ctx.member.id;
        // Kết quả chỉ hiển thị lại cho chính người hỏi và khi quyền chưa đổi (AC35); quản trị chỉ xem siêu dữ liệu
        const showOutput = own && r.input_redacted?.scope_signature === sig;
        return { id: r.id, agent_key: r.agent_key, agent_name: AI_AGENTS[r.agent_key as AiAgentKey] ?? r.agent_key, requested_by: lite(people, r.requested_by), question: own ? r.question : null, status: r.status, flags: r.flags, cost_vnd: r.cost_vnd, user_decision: r.user_decision, decision_note: own ? r.decision_note : null, decided_at: iso(r.decided_at), created_at: iso(r.created_at), finished_at: iso(r.finished_at), error: r.error, tool_calls: r.tool_calls, finding_count: r.output?.findings?.length ?? null, output: showOutput ? r.output : null, output_hidden_reason: showOutput ? null : own ? "Quyền của bạn đã thay đổi từ lần chạy này; chạy lại để xem theo quyền hiện tại" : "Chỉ người hỏi xem được nội dung kết quả" };
      }),
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });

  app.post("/api/v1/agent-runs/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runs/:id/decision", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["kept", "discarded"]), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const r = (await ctx.q<{ id: string; requested_by: string; status: string }>("SELECT id, requested_by, status FROM ai_runs WHERE id = $1", [id]))[0];
      if (!r || r.requested_by !== ctx.member.id) throw new DomainError("NOT_FOUND");
      if (r.status !== "succeeded") throw new DomainError("CONFLICT", "Chỉ ghi quyết định cho lần chạy thành công");
      await ctx.tx(async (q) => {
        await q.query("UPDATE ai_runs SET user_decision = $2, decision_note = $3, decided_at = $4 WHERE id = $1", [id, body.decision, body.note ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: `ai.result_${body.decision}`, object_type: "ai_run", object_id: id, summary: body.decision === "kept" ? "Người dùng giữ kết quả AI làm ghi chú (không thực thi hành động)" : "Người dùng bỏ qua kết quả AI", reason: body.note ?? null });
      });
      ctx.emit({ to: [ctx.member.id], type: "ai.run_updated", data: { id } });
      return { status: 200, body: { data: { id, user_decision: body.decision }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Danh mục agent: chủ sở hữu, phiên bản prompt/model, nguồn, công cụ, trigger, quota, điều kiện dừng; trạng thái dừng. */
  app.get("/api/v1/ai/agents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("ai.use", "ai.manage");
    const agents = await ctx.q<any>("SELECT id, key, name, owner_member_id, prompt_version, model, sources, tools, triggers, quota_runs_per_day, money_limit, output_schema, stop_conditions, status FROM ai_agents ORDER BY name");
    const people = await membersLite(ctx, agents.map((a: any) => a.owner_member_id));
    const freezes = await ctx.q<any>("SELECT id, scope_type, scope_id, reason, frozen_by, frozen_at FROM automation_freezes WHERE active ORDER BY frozen_at DESC");
    const fp = await membersLite(ctx, freezes.map((f: any) => f.frozen_by));
    const today = await ctx.q<{ agent_key: string; n: number }>("SELECT agent_key, count(*)::int AS n FROM ai_runs WHERE created_at >= $1 GROUP BY agent_key", [`${ctx.today()}T00:00:00+07:00`]);
    const tenantFrozen = await isFrozen(ctx, {});
    return sendOk(
      reply,
      {
        ai_enabled: ctx.setting("ai_enabled", true) !== false,
        tenant_frozen: tenantFrozen.frozen ? { reason: tenantFrozen.reason, id: tenantFrozen.freeze_id } : null,
        quota: await quotaOf(ctx),
        can_stop: ctx.has("automation.stop"),
        can_use: ctx.has("ai.use"),
        agents: await Promise.all(agents.map(async (a: any) => {
          const fr = await isFrozen(ctx, { agent_id: a.id });
          return { ...a, money_limit: money(a.money_limit), owner: lite(people, a.owner_member_id), runs_today: today.find((t) => t.agent_key === a.key)?.n ?? 0, frozen: fr.frozen ? { reason: fr.reason, id: fr.freeze_id } : null };
        })),
        freezes: freezes.map((f: any) => ({ ...f, frozen_at: iso(f.frozen_at), frozen_by: lite(fp, f.frozen_by) })),
        forbidden_actions: ["Xác nhận tiền", "Ký thay", "Duyệt hợp đồng/hoàn", "Thực hiện hoàn", "Đổi người thụ hưởng/tài khoản nhận", "Cấp quyền / mở quyền học", "Xuất dữ liệu hàng loạt", "Gửi khách"]
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" })
    );
  });

  /** Kill switch có audit: dừng toàn bộ AI/tự động hoá hoặc một agent. Chặn lần chạy mới; không xoá kết quả đã ghi. */
  app.post("/api/v1/automation/freeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/freeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.stop");
      const body = z.strictObject({ scope: z.enum(["tenant", "agent"]), agent_key: z.enum(AGENT_KEYS).optional(), reason: zReason }).parse(req.body ?? {});
      let scopeId: string | null = null;
      if (body.scope === "agent") {
        if (!body.agent_key) throw new DomainError("VALIDATION_FAILED", "Chọn agent cần dừng", { fieldErrors: { agent_key: "Bắt buộc" } });
        scopeId = (await ctx.q<{ id: string }>("SELECT id FROM ai_agents WHERE key = $1", [body.agent_key]))[0]?.id ?? null;
        if (!scopeId) throw new DomainError("NOT_FOUND");
      }
      const id = `frz_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, active, frozen_by, frozen_at) VALUES ($1,$2,$3,$4,$5,true,$6,$7)", [id, ctx.tenant.id, body.scope, scopeId, body.reason, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "automation.frozen", object_type: "automation_freeze", object_id: id, summary: body.scope === "tenant" ? "Dừng toàn bộ AI/tự động hoá" : `Dừng agent ${body.agent_key}`, reason: body.reason });
      });
      ctx.emit({ to: "tenant", type: "ai.run_updated", data: { freeze: id } });
      return { status: 201, body: { data: { id, scope: body.scope, agent_key: body.agent_key ?? null, active: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/unfreeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/unfreeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.stop");
      const body = z.strictObject({ freeze_id: z.string().min(1).max(80), reason: zReason }).parse(req.body ?? {});
      const f = (await ctx.q<{ id: string; active: boolean; scope_type: string }>("SELECT id, active, scope_type FROM automation_freezes WHERE id = $1", [body.freeze_id]))[0];
      if (!f) throw new DomainError("NOT_FOUND");
      if (!f.active) throw new DomainError("ALREADY_DECIDED", "Đã mở lại trước đó");
      await ctx.tx(async (q) => {
        await q.query("UPDATE automation_freezes SET active = false, unfrozen_by = $2, unfrozen_at = $3, unfreeze_reason = $4 WHERE id = $1 AND active", [f.id, ctx.member.id, ctx.nowIso(), body.reason]);
        await ctx.audit(q, { action: "automation.unfrozen", object_type: "automation_freeze", object_id: f.id, summary: "Mở lại AI/tự động hoá", reason: body.reason });
      });
      ctx.emit({ to: "tenant", type: "ai.run_updated", data: { freeze: f.id } });
      return { status: 200, body: { data: { id: f.id, active: false }, meta: ctx.meta() } };
    }, { required: true })
  );
}
