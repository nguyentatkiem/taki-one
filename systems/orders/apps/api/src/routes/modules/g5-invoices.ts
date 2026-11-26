/**
 * M26 Hoá đơn và chứng từ (đặc tả mục 11, 14, 15; AC31).
 * - InvoiceRequest chỉ là YÊU CẦU phát hành (snapshot người mua, dòng hàng, cấu hình thuế, tham chiếu đơn); InvoiceDocument là
 *   KẾT QUẢ từ nguồn có thẩm quyền (mã nguồn, số/ký hiệu, XML/PDF). Không dựng PDF thay hoá đơn chính thức.
 * - Không mặc định phải thu đủ mới lập hoá đơn. Thuế chưa xác định → chặn (TAX_NOT_CONFIGURED), không đưa vào 0.
 * - Gửi phát hành có provider_request_key ổn định lưu TRƯỚC khi gọi; timeout → Unknown; tra soát theo khoá trước khi gửi lại;
 *   không bao giờ tạo hai hoá đơn cho một yêu cầu.
 * - Bản demo chỉ có nhà cung cấp MÔ PHỎNG: mọi chứng từ is_simulated, giao diện ghi rõ "MÔ PHỎNG", không hiển thị như chính thức.
 * Quyền: invoice.request (lập/bổ sung), invoice.manage (gửi phát hành, tra soát). Phạm vi bản ghi theo đơn (lib/access);
 * kế toán chỉ pháp nhân được giao.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, INVOICE_STATUS, zExpectedVersion, zId } from "@taki/contracts";
import { assertTransition, fold, localParts, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, money, pageOf, sendOk } from "../../http";
import { orderVisibilitySql, requireOrder } from "../../lib/access";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { callExternal, lookupExternal } from "../../lib/connectors";
import { registerDocumentAccess, registerDocumentRenderer } from "../../lib/documents";
import { withIdempotency } from "../../lib/idempotency";
import { nextCode } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import { registerWebhookProcessor } from "../../lib/webhook";
import type { ServerDeps } from "../../server";
import {
  INVOICE_ISSUE_LABEL, INVOICE_KIND_LABEL, INVOICE_TONE, MISSING_FIELD_LABEL, applyInvoiceIssued, invoiceContentLabel, legalEntityCode, linesTotal, markInvoiceFailed,
  renderInvoiceDocument, simulatedInvoiceNumber, type InvoiceRequestRow, type WriteMeta
} from "./g5-shared";

const REQ_COLS = `r.id, r.code, r.order_id, r.legal_entity_id, r.kind, r.related_invoice_id, r.buyer_snapshot, r.lines_snapshot, r.tax_snapshot, r.order_version, r.status, r.missing_fields,
  r.provider, r.provider_request_key, r.requested_by, r.submitted_by, r.submitted_at, r.last_checked_at, r.failure_reason, r.note, r.dataset, r.created_at, r.version,
  o.code AS order_code, o.version AS current_order_version, o.channel, o.status AS order_status, c.display_name AS customer_name, le.short_name AS legal_entity_name`;
const REQ_FROM = "invoice_requests r JOIN orders o ON o.id = r.order_id JOIN customers c ON c.id = o.customer_id JOIN legal_entities le ON le.id = r.legal_entity_id";

function requireInvoiceAccess(ctx: Ctx) {
  ctx.requireAny("invoice.request", "invoice.manage");
}

async function loadRequest(ctx: Ctx, id: string): Promise<Record<string, any>> {
  requireInvoiceAccess(ctx);
  const params: unknown[] = [id];
  const cond = orderVisibilitySql(ctx, "o", params);
  const row = (await ctx.q(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE (r.id = $1 OR r.code = $1) AND r.legal_entity_id = ANY($${params.push(ctx.legalEntityIds)}) AND ${cond}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

function missingOf(buyer: Record<string, any>, channel: string, lines: unknown[]): string[] {
  const m: string[] = [];
  const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === "";
  if (blank(buyer.legal_name)) m.push("buyer.legal_name");
  if (channel === "b2b" && blank(buyer.tax_code)) m.push("buyer.tax_code");
  if (blank(buyer.address)) m.push("buyer.address");
  if (blank(buyer.invoice_email)) m.push("buyer.invoice_email");
  if (!lines.length) m.push("lines");
  return m;
}

function submitBlockers(row: Record<string, any>): { key: string; label: string }[] {
  const b: { key: string; label: string }[] = [];
  for (const f of row.missing_fields ?? []) b.push({ key: f, label: `Thiếu ${MISSING_FIELD_LABEL[f] ?? f}` });
  if ((row.kind === "adjustment" || row.kind === "replacement") && !row.related_invoice_id) b.push({ key: "related_invoice", label: "Chưa có hoá đơn gốc đã phát hành để điều chỉnh/thay thế; kế toán xác định cách xử lý theo quy định áp dụng" });
  if (row.tax_snapshot?.state === "unknown") b.push({ key: "tax", label: "Thuế chưa được kế toán xác định" });
  return b;
}

function invoiceOut(ctx: Ctx, r: Record<string, any>, docs: Record<string, any>[], related: Map<string, Record<string, any>>, people: Map<string, any>) {
  const doc = docs.find((d) => d.invoice_request_id === r.id && d.status !== "cancelled") ?? null;
  const rel = r.related_invoice_id ? related.get(r.related_invoice_id) ?? null : null;
  const lines: any[] = Array.isArray(r.lines_snapshot) ? r.lines_snapshot : [];
  const blockers = submitBlockers(r);
  const canManage = ctx.has("invoice.manage");
  const canRequest = ctx.has("invoice.request") || canManage;
  const submitReason = !canManage ? "Chỉ kế toán (quyền quản lý hoá đơn) gửi phát hành" : !["pending_accounting", "failed"].includes(r.status) ? (r.status === "unknown" ? "Kết quả lần gửi trước chưa rõ: tra soát theo khoá trước khi gửi lại" : `Trạng thái ${INVOICE_STATUS[r.status]?.label ?? r.status} không gửi phát hành được`) : blockers.length ? blockers.map((b) => b.label).join("; ") : null;
  return {
    id: r.id,
    code: r.code,
    kind: r.kind,
    kind_label: INVOICE_KIND_LABEL[r.kind] ?? r.kind,
    order: { id: r.order_id, code: r.order_code, customer_name: r.customer_name, version: r.order_version, current_version: r.current_order_version, legal_entity_id: r.legal_entity_id, legal_entity_name: r.legal_entity_name },
    dataset: r.dataset,
    content_label: invoiceContentLabel(r.kind, r.status),
    status: r.status,
    status_label: INVOICE_STATUS[r.status]?.label ?? r.status,
    issue_label: INVOICE_ISSUE_LABEL[r.status] ?? r.status,
    tone: INVOICE_TONE[r.status] ?? "neutral",
    missing_fields: (r.missing_fields ?? []).map((f: string) => ({ key: f, label: MISSING_FIELD_LABEL[f] ?? f })),
    buyer: { legal_name: r.buyer_snapshot?.legal_name ?? null, tax_code: r.buyer_snapshot?.tax_code ?? null, address: r.buyer_snapshot?.address ?? null, invoice_email: r.buyer_snapshot?.invoice_email ?? null },
    lines: lines.map((l, i) => ({ seq: i + 1, sku: l.sku ?? null, name: l.name, quantity: l.quantity ?? null, unit_price: money(l.unit_price), net: money(l.net), tax_rate: l.tax_rate === undefined ? null : money(l.tax_rate), tax_amount: money(l.tax_amount), total: money(l.total ?? l.amount), is_adjustment: l.amount !== undefined })),
    totals: linesTotal(lines),
    tax: { state: r.tax_snapshot?.state ?? "unknown", rates: r.tax_snapshot?.rates ?? (r.tax_snapshot?.rate ? [r.tax_snapshot.rate] : []), note: r.tax_snapshot?.note ?? "Thuế suất, thời điểm lập do kế toán cấu hình theo quy định áp dụng" },
    related_invoice: rel ? { id: rel.id, invoice_no: rel.invoice_no, request_code: rel.request_code, status: rel.status } : null,
    document: doc ? { id: doc.id, external_id: doc.external_id, invoice_no: doc.invoice_no, series: doc.series, status: doc.status, issued_at: iso(doc.issued_at), received_at: iso(doc.received_at), is_simulated: doc.is_simulated, official: !doc.is_simulated, source_label: doc.is_simulated ? "MÔ PHỎNG · không phải hoá đơn chính thức" : "Từ hệ thống hoá đơn có thẩm quyền", xml_document_id: doc.xml_document_id, pdf_document_id: doc.pdf_document_id } : null,
    provider: r.provider,
    provider_request_key: r.provider_request_key,
    requested_by: lite(people, r.requested_by),
    submitted_by: lite(people, r.submitted_by),
    submitted_at: iso(r.submitted_at),
    last_checked_at: iso(r.last_checked_at),
    failure_reason: r.failure_reason,
    note: r.note,
    created_at: iso(r.created_at),
    version: r.version,
    actions: {
      can_submit: !submitReason,
      submit_reason: submitReason,
      submit_blockers: blockers,
      can_reconcile: canManage && ["unknown", "submitted"].includes(r.status),
      reconcile_reason: !canManage ? "Chỉ kế toán tra soát" : ["unknown", "submitted"].includes(r.status) ? null : "Chỉ tra soát khi kết quả gửi chưa rõ",
      can_supplement: canRequest && ["needs_info", "pending_accounting"].includes(r.status),
      resend_same_key: r.status === "failed"
    }
  };
}

async function hydrate(ctx: Ctx, rows: Record<string, any>[]) {
  const ids = rows.map((r) => r.id);
  const docs = ids.length ? await ctx.q("SELECT id, invoice_request_id, external_id, invoice_no, series, status, issued_at, received_at, is_simulated, xml_document_id, pdf_document_id FROM invoice_documents WHERE invoice_request_id = ANY($1)", [ids]) : [];
  const relIds = rows.map((r) => r.related_invoice_id).filter(Boolean);
  const related = new Map<string, Record<string, any>>();
  if (relIds.length) for (const d of await ctx.q("SELECT d.id, d.invoice_no, d.status, r.code AS request_code FROM invoice_documents d JOIN invoice_requests r ON r.id = d.invoice_request_id WHERE d.id = ANY($1)", [relIds])) related.set(d.id, d);
  const people = await membersLite(ctx, rows.flatMap((r) => [r.requested_by, r.submitted_by]));
  return rows.map((r) => invoiceOut(ctx, r, docs, related, people));
}

async function integrationInfo(ctx: Ctx) {
  const i = (await ctx.q<{ status: string; sandbox_enabled: boolean; last_sync_at: Date | null; note: string | null; mapping_status: string }>("SELECT status, sandbox_enabled, last_sync_at, note, mapping_status FROM integrations WHERE kind = 'invoice'"))[0];
  return i ? { status: i.status, sandbox: i.sandbox_enabled, last_sync_at: iso(i.last_sync_at), note: i.note, mapping_status: i.mapping_status, label: i.status === "connected" ? "Đã kết nối" : i.sandbox_enabled ? "Chưa kết nối thật · đang dùng mô phỏng" : "Chưa kết nối" } : { status: "not_connected", sandbox: false, last_sync_at: null, note: null, mapping_status: "designed", label: "Chưa kết nối" };
}

function writeMeta(ctx: Ctx): WriteMeta {
  return { tenantId: ctx.tenant.id, at: ctx.nowIso(), traceId: ctx.traceId, actor: { id: ctx.member.id, name: ctx.member.full_name, type: "user" } };
}

function asReq(r: Record<string, any>): InvoiceRequestRow {
  return { id: r.id, code: r.code, order_id: r.order_id, legal_entity_id: r.legal_entity_id, kind: r.kind, related_invoice_id: r.related_invoice_id, status: r.status, version: r.version, provider_request_key: r.provider_request_key, lines_snapshot: r.lines_snapshot, buyer_snapshot: r.buyer_snapshot, tax_snapshot: r.tax_snapshot, dataset: r.dataset };
}

const zBuyerPatch = z.strictObject({
  legal_name: z.string().trim().min(2).max(300).optional(),
  tax_code: z.string().trim().min(3).max(40).regex(/^[\w.-]+$/, "Mã số thuế chỉ gồm chữ, số, dấu chấm, gạch nối").optional(),
  address: z.string().trim().min(3).max(500).optional(),
  invoice_email: z.string().trim().email("Email không hợp lệ").max(200).optional()
});

export async function registerInvoiceRoutes(app: FastifyInstance, _deps: ServerDeps) {
  // Quyền tải chứng từ hoá đơn: theo đơn (lib/access) + quyền hoá đơn; kiểm tra lại mỗi lần cấp link và mỗi lần tải.
  registerDocumentAccess("invoice_document", async (ctx, objectId) => {
    if (!ctx.has("invoice.request") && !ctx.has("invoice.manage")) return false;
    const params: unknown[] = [objectId];
    const cond = orderVisibilitySql(ctx, "o", params);
    return (await ctx.q(`SELECT 1 FROM invoice_documents d JOIN invoice_requests r ON r.id = d.invoice_request_id JOIN orders o ON o.id = r.order_id WHERE d.id = $1 AND ${cond}`, params)).length > 0;
  });
  registerDocumentRenderer("invoice", async (ctx, doc) => {
    // Đọc trong một transaction ngắn của tenant (chỉ dùng q bên trong)
    return ctx.tx((q) => renderInvoiceDocument(q, doc));
  });

  /** Webhook nhà cung cấp hoá đơn (sandbox): invoice.issued / invoice.failed; idempotent, không lùi trạng thái. */
  registerWebhookProcessor("invoice_sandbox", async (q, ev, deps) => {
    const d = ev.payload.data ?? {};
    const key = String(d.request_key ?? "");
    const row = key ? (await q.query<any>("SELECT id, code, order_id, legal_entity_id, kind, related_invoice_id, status, version, provider_request_key, lines_snapshot, buyer_snapshot, tax_snapshot, dataset FROM invoice_requests WHERE provider_request_key = $1", [key])).rows[0] : null;
    if (!row) return "ignored_unknown_request";
    const m: WriteMeta = { tenantId: ev.tenant_id, at: deps.clock.nowIso(), traceId: `trc_${ev.id}`, actor: { id: "system:invoice_sandbox", name: "Hệ thống hoá đơn (mô phỏng)", type: "system" } };
    if (ev.event_type === "invoice.issued") {
      if (row.status === "issued") return "duplicate";
      if (!["submitted", "unknown", "failed"].includes(row.status)) return "ignored_unexpected_state";
      if (!d.external_id) return "rejected_missing_external_id";
      await applyInvoiceIssued(q, m, row, { external_id: String(d.external_id), invoice_no: d.invoice_no ? String(d.invoice_no) : null, series: d.series ? String(d.series) : null, issued_at: d.issued_at ? String(d.issued_at) : null });
      return "applied";
    }
    if (ev.event_type === "invoice.failed") {
      if (row.status === "issued") return "ignored_stale";
      if (row.status === "failed") return "duplicate";
      if (!["submitted", "unknown"].includes(row.status)) return "ignored_unexpected_state";
      await markInvoiceFailed(q, m, row, `Nhà cung cấp báo lỗi: ${String(d.reason ?? "không rõ").slice(0, 200)}`, "invoice.failed");
      return "applied";
    }
    return "ignored_event_type";
  });

  // ------------------------------------------------------------ Danh sách M26

  app.get("/api/v1/invoices", async (req, reply) => {
    const ctx = req.ctx;
    requireInvoiceAccess(ctx);
    const f = z.object({ status: z.string().max(40).optional(), requested_by: z.string().max(80).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), order_id: z.string().max(80).optional(), q: z.string().max(200).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const cond = orderVisibilitySql(ctx, "o", params);
    let where = `${cond} AND r.legal_entity_id = ANY($${params.push(ctx.legalEntityIds)})`;
    if (f.order_id) where += ` AND (o.id = $${params.push(f.order_id)} OR o.code = $${params.length})`;
    const all = await ctx.q(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE ${where} ORDER BY r.created_at DESC, r.code DESC`, params);
    const tz = ctx.setting("business_timezone", ctx.tenant.timezone);
    const monthOf = (v: unknown) => localParts(new Date(iso(v)!), tz).date.slice(0, 7);
    const qf = f.q ? fold(f.q) : null;
    const filtered = all.filter((r) => (!f.status || f.status === "all" || r.status === f.status) && (!f.requested_by || r.requested_by === f.requested_by) && (!f.month || monthOf(r.created_at) === f.month) && (!qf || fold(`${r.code} ${r.order_code} ${r.customer_name}`).includes(qf)));
    const { items, page } = pageOf(filtered, f.cursor, f.limit ?? 50, `invoices:${ctx.member.id}:${JSON.stringify({ ...f, cursor: undefined })}`);
    const out = await hydrate(ctx, items);
    const counts: Record<string, number> = {};
    for (const r of filtered) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const requesters = await membersLite(ctx, [...new Set(all.map((r) => r.requested_by))]);
    const months = [...new Set(all.map((r) => monthOf(r.created_at)))].sort().reverse();
    let create_options: unknown = null;
    if (ctx.has("invoice.request")) {
      const p2: unknown[] = [];
      const c2 = orderVisibilitySql(ctx, "o", p2);
      const orders = await ctx.q(`SELECT o.id, o.code, o.channel, o.legal_entity_id, o.status, c.display_name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${c2} AND o.status IN ('confirmed','closed') AND o.legal_entity_id = ANY($${p2.push(ctx.legalEntityIds)}) ORDER BY o.code`, p2);
      const oids = orders.map((o) => o.id);
      const reqs = oids.length ? await ctx.q("SELECT id, order_id, kind, status, code FROM invoice_requests WHERE order_id = ANY($1)", [oids]) : [];
      const issued = oids.length ? await ctx.q("SELECT d.id, d.invoice_no, d.status, r.order_id, r.code FROM invoice_documents d JOIN invoice_requests r ON r.id = d.invoice_request_id WHERE r.order_id = ANY($1) AND d.status = 'issued'", [oids]) : [];
      const unknownTax = oids.length ? await ctx.q<{ order_id: string; n: number }>("SELECT order_id, count(*)::int AS n FROM order_lines WHERE order_id = ANY($1) AND tax_state = 'unknown' GROUP BY order_id", [oids]) : [];
      create_options = {
        orders: orders.map((o) => {
          const orig = reqs.find((x) => x.order_id === o.id && x.kind === "original" && x.status !== "cancelled");
          return { id: o.id, code: o.code, customer_name: o.customer_name, channel: o.channel, legal_entity_id: o.legal_entity_id, existing_original: orig ? { id: orig.id, code: orig.code, status: orig.status } : null, issued_invoices: issued.filter((d) => d.order_id === o.id).map((d) => ({ id: d.id, invoice_no: d.invoice_no, request_code: d.code })), tax_unknown_lines: unknownTax.find((x) => x.order_id === o.id)?.n ?? 0 };
        })
      };
    }
    return sendOk(reply, {
      items: out,
      summary: { total: filtered.length, by_status: Object.entries(counts).map(([status, n]) => ({ status, label: INVOICE_ISSUE_LABEL[status] ?? status, count: n })) },
      filters: { requesters: [...requesters.values()].map((m) => ({ id: m.id, name: m.display_name })), months },
      integration: await integrationInfo(ctx),
      rule: "Đề nghị hoá đơn khác hoá đơn đã phát hành. Chỉ trạng thái từ hệ thống hoá đơn có thẩm quyền mới được hiển thị chính thức.",
      permissions: { can_request: ctx.has("invoice.request"), can_manage: ctx.has("invoice.manage") },
      create_options
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  app.get("/api/v1/invoices/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const row = await loadRequest(ctx, id);
    const [out] = await hydrate(ctx, [row]);
    const calls = await ctx.q("SELECT operation, outcome, external_id, error, actor_id, created_at FROM connector_calls WHERE connector = 'invoice' AND request_key = $1 ORDER BY created_at, id", [row.provider_request_key]);
    const people = await membersLite(ctx, calls.map((c) => c.actor_id));
    const audit = await ctx.q("SELECT action, summary, actor_name, occurred_at FROM audit_events WHERE object_type = 'invoice_request' AND object_id = $1 ORDER BY occurred_at, id", [row.id]);
    return sendOk(reply, {
      ...out,
      connector_calls: calls.map((c) => ({ operation: c.operation, outcome: c.outcome, external_id: c.external_id, error: c.error, actor: lite(people, c.actor_id), at: iso(c.created_at) })),
      timeline: audit.map((a) => ({ action: a.action, summary: a.summary, actor_name: a.actor_name, at: iso(a.occurred_at) })),
      integration: await integrationInfo(ctx)
    }, ctx.meta({ as_of: ctx.nowIso(), version: row.version }));
  });

  // ------------------------------------------------------------ Lập yêu cầu

  app.post("/api/v1/invoice-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /invoice-requests", async () => {
      const ctx = req.ctx;
      ctx.require("invoice.request");
      const body = z.strictObject({ order_id: zId, kind: z.enum(["original", "adjustment", "replacement"]), related_invoice_id: zId.nullable().optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const lite0 = await requireOrder(ctx, body.order_id, "read");
      if (!ctx.inLegalEntity(lite0.legal_entity_id)) throw new DomainError("NOT_FOUND");
      const order = (await ctx.q<any>("SELECT id, code, status, version, channel, legal_entity_id, buyer_snapshot, payer_snapshot, dataset, currency FROM orders WHERE id = $1", [lite0.id]))[0];
      const lines = await ctx.q<any>("SELECT seq, sku, name, quantity, unit, unit_price, net, tax_state, tax_rate, tax_amount, total FROM order_lines WHERE order_id = $1 ORDER BY seq", [order.id]);
      // Thuế chưa xác định là trạng thái CHẶN (không đưa vào 0 để tiếp tục)
      const unknownTax = lines.filter((l) => l.tax_state === "unknown");
      if (unknownTax.length) throw new DomainError("TAX_NOT_CONFIGURED", `Đơn ${order.code} có ${unknownTax.length} dòng thuế chưa được kế toán xác định; chưa lập được yêu cầu hoá đơn`, { context: { missing: unknownTax.map((l) => ({ key: `line_${l.seq}`, label: `Dòng ${l.seq} · ${l.name}: thuế chưa xác định` })) } });
      if (!["confirmed", "closed"].includes(order.status)) throw new DomainError("GATE_FAILED", "Đơn chưa xác nhận: chưa lập yêu cầu hoá đơn từ snapshot bất biến", { context: { missing: [{ key: "order_confirmed", label: "Đơn hàng đã xác nhận" }] } });
      let related: Record<string, any> | null = null;
      if (body.kind === "original") {
        if (body.related_invoice_id) throw new DomainError("VALIDATION_FAILED", "Hoá đơn gốc không tham chiếu hoá đơn khác", { fieldErrors: { related_invoice_id: "Chỉ dùng cho điều chỉnh/thay thế" } });
        const dup = (await ctx.q("SELECT id, code, status FROM invoice_requests WHERE order_id = $1 AND kind = 'original' AND status <> 'cancelled' LIMIT 1", [order.id]))[0];
        if (dup) throw new DomainError("CONFLICT", `Đơn ${order.code} đã có yêu cầu hoá đơn gốc ${dup.code} (${INVOICE_STATUS[dup.status]?.label ?? dup.status}); không lập yêu cầu thứ hai`, { context: { existing: { id: dup.id, code: dup.code, status: dup.status } } });
      } else {
        if (!body.related_invoice_id) throw new DomainError("VALIDATION_FAILED", "Điều chỉnh/thay thế phải chọn hoá đơn đã phát hành từ nguồn", { fieldErrors: { related_invoice_id: "Bắt buộc" } });
        related = (await ctx.q("SELECT d.id, d.invoice_no, d.status FROM invoice_documents d JOIN invoice_requests r ON r.id = d.invoice_request_id WHERE d.id = $1 AND r.order_id = $2", [body.related_invoice_id, order.id]))[0] ?? null;
        if (!related) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy hoá đơn đã phát hành của đơn này", { fieldErrors: { related_invoice_id: "Không thuộc đơn hoặc chưa phát hành" } });
        if (related.status !== "issued") throw new DomainError("CONFLICT", `Hoá đơn ${related.invoice_no} đang ở trạng thái ${related.status}; không điều chỉnh/thay thế tiếp`);
      }
      let linesSnap: any[];
      if (body.kind === "adjustment") {
        const adjs = await ctx.q<any>("SELECT code, delta, reason, effective_date::text AS effective_date FROM order_adjustments WHERE order_id = $1 AND status = 'approved' ORDER BY created_at", [order.id]);
        if (!adjs.length) throw new DomainError("GATE_FAILED", "Đơn chưa có điều chỉnh đã duyệt để lập hoá đơn điều chỉnh", { context: { missing: [{ key: "approved_adjustment", label: "Điều chỉnh đơn đã duyệt" }] } });
        linesSnap = adjs.map((a) => ({ kind: "adjustment", sku: a.code, name: `Điều chỉnh ${a.code}: ${a.reason}`, amount: money(a.delta), effective_date: a.effective_date }));
      } else {
        linesSnap = lines.map((l) => ({ sku: l.sku, name: l.name, quantity: money(l.quantity), unit: l.unit, unit_price: money(l.unit_price), net: money(l.net), tax_state: l.tax_state, tax_rate: money(l.tax_rate), tax_amount: money(l.tax_amount), total: money(l.total) }));
      }
      const b = order.buyer_snapshot ?? {};
      const buyer = { customer_id: b.customer_id ?? null, legal_name: b.legal_name ?? null, display_name: b.display_name ?? null, tax_code: b.tax_code ?? null, address: b.address ?? null, invoice_email: b.invoice_email ?? b.contract_email ?? null, payer: order.payer_snapshot ?? null };
      const missing = missingOf(buyer, order.channel, linesSnap);
      const rates = [...new Set(lines.map((l) => (l.tax_rate === null ? null : money(l.tax_rate))).filter(Boolean))];
      const tax = { state: lines.every((l) => l.tax_state === "exempt") ? "exempt" : "configured", rates, lines: lines.map((l) => ({ seq: l.seq, tax_state: l.tax_state, tax_rate: money(l.tax_rate) })), note: "Thuế suất theo cấu hình đơn; thời điểm lập và cách điều chỉnh do kế toán xác nhận theo quy định áp dụng" };
      const status = missing.length ? "needs_info" : "pending_accounting";
      const id = newId("invreq");
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const leCode = await legalEntityCode(q, order.legal_entity_id);
        const code = await nextCode(q, ctx.tenant.id, order.legal_entity_id, "invoice", leCode === "TAKI" ? "INVREQ-" : `INVREQ-${leCode}-`);
        await q.query(
          `INSERT INTO invoice_requests (id, tenant_id, legal_entity_id, code, order_id, kind, related_invoice_id, buyer_snapshot, lines_snapshot, tax_snapshot, order_version, status, missing_fields, provider, provider_request_key, requested_by, note, dataset, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'invoice_sandbox',$14,$15,$16,$17,$18,1)`,
          [id, ctx.tenant.id, order.legal_entity_id, code, order.id, body.kind, related?.id ?? null, JSON.stringify(buyer), JSON.stringify(linesSnap), JSON.stringify(tax), order.version, status, missing, `invk_${id}`, ctx.member.id, body.note ?? null, order.dataset, at]
        );
        await ctx.audit(q, { action: "invoice.requested", object_type: "invoice_request", object_id: id, summary: `Lập ${code} (${INVOICE_KIND_LABEL[body.kind]}) cho ${order.code}${missing.length ? `; thiếu ${missing.map((x) => MISSING_FIELD_LABEL[x] ?? x).join(", ")}` : ""}`, after: { status, kind: body.kind, order_version: order.version } });
        await ctx.outbox(q, { aggregate_type: "invoice_request", aggregate_id: id, aggregate_version: 1, type: "InvoiceRequested", payload: { invoice_request_id: id, code, order_id: order.id, order_version: order.version, kind: body.kind, status } });
        if (status === "pending_accounting") {
          const accountants = (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE tenant_id = $1 AND status = 'active' AND 'accountant' = ANY(roles)", [ctx.tenant.id])).rows.map((r) => r.member_id);
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: accountants, category: "system", kind: "invoice_request", title: `${code}: yêu cầu ${INVOICE_KIND_LABEL[body.kind].toLowerCase()} ${order.code} chờ kế toán`, link: `/invoices?id=${id}`, object_type: "invoice_request", object_id: id, actor_member_id: ctx.member.id, at });
        }
        return code;
      });
      ctx.emit({ to: "tenant", type: "invoice.updated", data: { id } });
      const [row] = await hydrate(ctx, [await loadRequest(ctx, id)]);
      return { status: 201, body: { data: { ...row, code: out }, meta: ctx.meta({ warnings: missing.length ? ["Yêu cầu cần bổ sung thông tin trước khi gửi phát hành"] : [] }) } };
    }, { required: true })
  );

  /** Bổ sung thông tin người mua trên snapshot của yêu cầu (nguồn chuẩn vẫn là CRM: cần cập nhật cả ở CRM). */
  app.post("/api/v1/invoice-requests/:id/supplement", async (req, reply) =>
    withIdempotency(req, reply, "POST /invoice-requests/:id/supplement", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion, buyer: zBuyerPatch, note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const row = await loadRequest(ctx, id);
      if (!["needs_info", "pending_accounting"].includes(row.status)) throw new DomainError("CONFLICT", `Yêu cầu đang ở trạng thái ${INVOICE_STATUS[row.status]?.label ?? row.status}, không sửa thông tin được`);
      assertVersion(row.version, body.expected_version, "Yêu cầu hoá đơn");
      const buyer = { ...(row.buyer_snapshot ?? {}), ...body.buyer };
      const missing = missingOf(buyer, row.channel, Array.isArray(row.lines_snapshot) ? row.lines_snapshot : []);
      const next = missing.length ? "needs_info" : "pending_accounting";
      if (next !== row.status) assertTransition("invoice_request", row.status, next);
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE invoice_requests SET buyer_snapshot = $3, missing_fields = $4, status = $5, note = COALESCE($6, note), version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [row.id, body.expected_version, JSON.stringify(buyer), missing, next, body.note ?? null]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Yêu cầu hoá đơn vừa được người khác cập nhật", { currentVersion: row.version + 1 });
        await ctx.audit(q, { action: "invoice.supplemented", object_type: "invoice_request", object_id: row.id, summary: `${row.code}: bổ sung ${Object.keys(body.buyer).map((k) => MISSING_FIELD_LABEL[`buyer.${k}`] ?? k).join(", ")}`, before: { status: row.status, missing: row.missing_fields }, after: { status: next, missing } });
      });
      ctx.emit({ to: "tenant", type: "invoice.updated", data: { id: row.id } });
      const [out] = await hydrate(ctx, [await loadRequest(ctx, row.id)]);
      return { status: 200, body: { data: out, meta: ctx.meta({ warnings: ["Thông tin người mua chuẩn nằm ở CRM: cập nhật thêm tại CRM để lần sau không thiếu"] }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Gửi phát hành (kế toán) và tra soát

  app.post("/api/v1/invoice-requests/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /invoice-requests/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("invoice.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      const row = await loadRequest(ctx, id);
      if (row.status === "issued") throw new DomainError("CONFLICT", `${row.code} đã có chứng từ từ nguồn; không gửi lại`);
      if (row.status === "unknown" || row.status === "submitted") throw new DomainError("OUTCOME_UNKNOWN", `${row.code}: kết quả lần gửi trước chưa rõ. Tra soát theo khoá ${row.provider_request_key} trước khi gửi lại`);
      if (row.status === "needs_info") throw new DomainError("GATE_FAILED", `${row.code} còn thiếu thông tin bắt buộc`, { context: { missing: submitBlockers(row) } });
      if (!["pending_accounting", "failed"].includes(row.status)) throw new DomainError("CONFLICT", `Trạng thái ${INVOICE_STATUS[row.status]?.label ?? row.status} không gửi phát hành được`);
      const blockers = submitBlockers(row);
      if (row.tax_snapshot?.state === "unknown") throw new DomainError("TAX_NOT_CONFIGURED", undefined, { context: { missing: blockers } });
      if (blockers.length) throw new DomainError("GATE_FAILED", `${row.code} chưa đủ điều kiện gửi phát hành`, { context: { missing: blockers } });
      assertVersion(row.version, body.expected_version, "Yêu cầu hoá đơn");
      const m = writeMeta(ctx);
      const sim = simulatedInvoiceNumber(row.code);
      const lines: any[] = Array.isArray(row.lines_snapshot) ? row.lines_snapshot : [];
      const result = await ctx.tx(async (q) => {
        if (row.status === "failed") assertTransition("invoice_request", "failed", "pending_accounting");
        assertTransition("invoice_request", "pending_accounting", "submitted");
        const u = await q.query<{ version: number }>("UPDATE invoice_requests SET status = 'submitted', submitted_by = $3, submitted_at = $4, failure_reason = NULL, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [row.id, body.expected_version, ctx.member.id, m.at]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Yêu cầu hoá đơn vừa được người khác cập nhật", { currentVersion: row.version + 1 });
        await ctx.audit(q, { action: "invoice.submitted", object_type: "invoice_request", object_id: row.id, summary: `${row.code}: gửi phát hành tới nhà cung cấp (mô phỏng) với khoá ${row.provider_request_key}${row.status === "failed" ? " (gửi lại cùng khoá sau tra soát)" : ""}` });
        const call = await callExternal(q, { tenantId: ctx.tenant.id, kind: "invoice", operation: "issue", requestKey: row.provider_request_key, object: { type: "invoice_request", id: row.id }, actor: ctx.member.id, at: m.at, payload: { code: row.code, order: row.order_code, kind: row.kind, total: linesTotal(lines).total }, exec: () => ({ external_id: sim.external_id, state: "issued", data: { invoice_no: sim.invoice_no, series: sim.series, issued_at: m.at } }) });
        const cur: InvoiceRequestRow = { ...asReq(row), status: "submitted", version: u.rows[0].version };
        if (call.outcome === "ok") {
          const d = call.data as Record<string, any>;
          const r = await applyInvoiceIssued(q, m, cur, { external_id: call.external_id!, invoice_no: d?.invoice_no ?? null, series: d?.series ?? null, issued_at: d?.issued_at ?? m.at });
          return { outcome: "issued", document_id: r.document_id, message: "Nhà cung cấp (mô phỏng) đã phát hành. Chứng từ ghi MÔ PHỎNG, không phải hoá đơn chính thức." };
        }
        if (call.outcome === "timeout") {
          assertTransition("invoice_request", "submitted", "unknown");
          await q.query("UPDATE invoice_requests SET status = 'unknown', last_checked_at = $2, version = version + 1 WHERE id = $1", [row.id, m.at]);
          await ctx.audit(q, { action: "invoice.outcome_unknown", object_type: "invoice_request", object_id: row.id, summary: `${row.code}: hết thời gian chờ phản hồi, kết quả chưa rõ. Không tự gửi lại; tra soát theo khoá trước` });
          return { outcome: "unknown", document_id: null, message: "Hết thời gian chờ phản hồi. Trạng thái giữ Chưa rõ kết quả: bấm Tra soát để tra cứu theo khoá trước khi gửi lại." };
        }
        await markInvoiceFailed(q, m, cur, `Nhà cung cấp trả lỗi: ${call.error ?? "không rõ"}`, "invoice.failed");
        return { outcome: "failed", document_id: null, message: `Nhà cung cấp trả lỗi: ${call.error ?? "không rõ"}. Có thể gửi lại cùng khoá sau khi kiểm tra.` };
      });
      ctx.emit({ to: "tenant", type: "invoice.updated", data: { id: row.id } });
      const [out] = await hydrate(ctx, [await loadRequest(ctx, row.id)]);
      return { status: 200, body: { data: { request: out, outcome: result.outcome, message: result.message }, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/invoice-requests/:id/reconcile", async (req, reply) =>
    withIdempotency(req, reply, "POST /invoice-requests/:id/reconcile", async () => {
      const ctx = req.ctx;
      ctx.require("invoice.manage");
      const { id } = req.params as { id: string };
      z.strictObject({}).parse(req.body ?? {});
      const row = await loadRequest(ctx, id);
      if (row.status === "issued") {
        const [out] = await hydrate(ctx, [row]);
        return { status: 200, body: { data: { request: out, outcome: "already_issued", found: true, message: "Đã có chứng từ từ nguồn; không tạo hoá đơn thứ hai." }, meta: ctx.meta() } };
      }
      if (!["unknown", "submitted"].includes(row.status)) throw new DomainError("CONFLICT", "Chỉ tra soát khi kết quả gửi phát hành chưa rõ");
      const m = writeMeta(ctx);
      const result = await ctx.tx(async (q) => {
        const look = await lookupExternal<Record<string, any>>(q, { tenantId: ctx.tenant.id, kind: "invoice", operation: "issue", requestKey: row.provider_request_key, object: { type: "invoice_request", id: row.id }, actor: ctx.member.id, at: m.at });
        await ctx.audit(q, { action: "invoice.reconciled", object_type: "invoice_request", object_id: row.id, summary: `${row.code}: tra soát theo khoá ${row.provider_request_key}: ${look.found ? `nguồn có bản ghi ${look.external_id} (${look.state})` : "nguồn chưa nhận yêu cầu"}` });
        if (look.found && look.state === "issued") {
          const r = await applyInvoiceIssued(q, m, asReq(row), { external_id: look.external_id!, invoice_no: look.data?.invoice_no ?? null, series: look.data?.series ?? null, issued_at: look.data?.issued_at ?? null });
          return { outcome: "issued", found: true, document_id: r.document_id, message: "Nguồn đã phát hành trước đó: ghi nhận chứng từ, không gửi lại." };
        }
        if (look.found) {
          await markInvoiceFailed(q, m, asReq(row), `Nguồn báo trạng thái ${look.state}`, "invoice.failed");
          return { outcome: "failed", found: true, document_id: null, message: `Nguồn báo trạng thái ${look.state}.` };
        }
        await markInvoiceFailed(q, m, asReq(row), `Tra soát theo khoá: nhà cung cấp chưa nhận yêu cầu. Có thể gửi lại với cùng khoá ${row.provider_request_key}`, "invoice.lookup_not_found");
        return { outcome: "not_found", found: false, document_id: null, message: "Nhà cung cấp chưa nhận yêu cầu. Có thể gửi lại: hệ thống dùng lại cùng khoá nên không tạo hoá đơn trùng." };
      });
      ctx.emit({ to: "tenant", type: "invoice.updated", data: { id: row.id } });
      const [out] = await hydrate(ctx, [await loadRequest(ctx, row.id)]);
      return { status: 200, body: { data: { request: out, ...result }, meta: ctx.meta({ version: out.version }) } };
    }, { required: true })
  );
}

