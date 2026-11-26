/**
 * Cổng khách (M18, M28, M37; đặc tả mục 7, 11, 16; AC17, AC34).
 * - Định danh RIÊNG: portal_users + portal_grants theo quan hệ cụ thể với từng đơn (người mua / người trả / người học) và phạm vi
 *   (view_order, view_documents, pay, support). KHÔNG dùng vai trò nhân viên, không lộ menu hay dữ liệu nội bộ.
 * - Magic link ngắn hạn (30 phút, dùng một lần, thu hồi được), chỉ lưu HASH token. Phiên cookie "taki_portal_sid" ký HMAC, hạn ngắn.
 * - Mọi route /api/v1/portal/* (trừ auth) tự xác thực phiên, đặt tenant từ phiên (db.tenantTx) và lọc theo grant còn hiệu lực.
 *   Đổi ID sang hồ sơ khách khác → 404 giống hệt ID không tồn tại; không trả số lượng hồ sơ của người khác.
 * - "Tôi đã chuyển" chỉ tạo thông báo + khoản thu CHỜ KIỂM TRA (customer_notice, không có giao dịch nguồn) + ngoại lệ chờ nguồn cho
 *   tài chính. KHÔNG tạo khoản thu đã xác nhận, KHÔNG đổi trạng thái đã thu hay yêu cầu thu.
 * - Tài liệu: link ký 5 phút gắn người dùng cổng; tài liệu hợp đồng là nhạy cảm → xác thực tăng cường (mã demo 246810).
 * Nhân viên: POST /portal-links (admin.portal hoặc người phụ trách đơn) tạo link đăng nhập; bản demo hiển thị link, KHÔNG gửi email.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Queryable } from "@taki/db";
import { z } from "zod";
import { DomainError, zId, zPositiveMoney, type ResponseMeta } from "@taki/contracts";
import { D, decideIdempotency, detectPromptInjection, localParts, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { contentHash, newPortalToken, signUrl, tokenHash, verifySignedUrl } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { signSession, verifySessionCookie } from "../../context";
import { bigintReplacer, dateStr, iso, money, sendOk } from "../../http";
import { requireOrder } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { loadOrderMoney, nextCode } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import { putObject } from "../../lib/storage";
import { DEMO_STEP_UP_CODE } from "../auth";
import { realtime } from "../../realtime";
import type { ServerDeps } from "../../server";
import { renderContractForPortal, renderInvoiceDocument } from "./g5-shared";

export const PORTAL_COOKIE = "taki_portal_sid";
const LINK_TTL_MIN = 30;
const SESSION_TTL_MIN = 60;
const STEP_UP_TTL_MIN = 10;
const DOC_LINK_TTL_S = 300;
const INVALID_LINK = "Link đăng nhập không hợp lệ, đã dùng hoặc đã hết hạn. Hãy yêu cầu link mới.";
const SENSITIVE_KINDS = new Set(["contract_render", "signed_file", "signature_evidence"]);

interface PortalCtx {
  sessionId: string;
  tenantId: string;
  tenant: { id: string; name: string; short_name: string; is_demo: boolean; timezone: string };
  user: { id: string; customer_id: string; contact_id: string | null; email: string; display_name: string };
  customerName: string;
  stepUpAt: string | null;
  expiresAt: string;
  traceId: string;
  now: string;
  today: string;
}

interface Grant {
  relations: string[];
  scopes: Set<string>;
}

const RELATION_LABEL: Record<string, string> = { buyer: "Người mua", payer: "Người trả tiền", learner: "Người học" };
const PAY_LABEL: Record<string, string> = { no_obligation: "Không có khoản phải trả", unpaid: "Chưa thanh toán", partial: "Đã thanh toán một phần", paid: "Đã thanh toán đủ", credit: "Thanh toán dư" };
const PR_LABEL: Record<string, string> = { active: "Đang chờ thanh toán", fulfilled: "Đã thanh toán đủ (đã đối chiếu nguồn)", expired: "Hết hạn: liên hệ đầu mối để nhận yêu cầu mới" };
const NOTICE_LABEL: Record<string, string> = { pending_verification: "Đã gửi thông báo · chờ đối chiếu nguồn", confirmed: "Đã đối chiếu với nguồn", rejected: "Chưa khớp nguồn: đầu mối sẽ liên hệ", reversed: "Đã điều chỉnh" };
const RETURN_NOTICE = "Trang quay về thành công hoặc ảnh chuyển khoản không đủ xác nhận đã thu. Tiền chỉ được xác nhận sau khi đối chiếu với ngân hàng/cổng thu.";

function maskEmail(e: string | null | undefined): string | null {
  if (!e) return null;
  const [u, d] = e.split("@");
  if (!d) return "•••";
  return `${u.slice(0, 1)}${"•".repeat(Math.max(1, Math.min(4, u.length - 1)))}@${d}`;
}

function groupLabel(label: string | null): string {
  return String(label ?? "Đợt").replace(/\s*·\s*phần\s*\d+\s*$/i, "").trim();
}

// ---------------------------------------------------------------- Phiên cổng khách

async function loadPortal(req: FastifyRequest, deps: ServerDeps): Promise<PortalCtx> {
  const denied = () => new DomainError("AUTH_REQUIRED", "Phiên cổng khách đã hết hạn. Vui lòng đăng nhập lại bằng link mới.");
  const sid = verifySessionCookie(req.cookies[PORTAL_COOKIE], deps.config.sessionSecret);
  if (!sid) throw denied();
  const s = (await deps.db.system.query<{ id: string; tenant_id: string; portal_user_id: string; expires_at: Date; step_up_at: Date | null; revoked_at: Date | null }>("SELECT id, tenant_id, portal_user_id, expires_at, step_up_at, revoked_at FROM portal_sessions WHERE id = $1", [sid])).rows[0];
  const now = deps.clock.now();
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= now.getTime()) throw denied();
  const t = (await deps.db.system.query<{ id: string; name: string; short_name: string; is_demo: boolean; timezone: string; status: string; settings: any }>("SELECT id, name, short_name, is_demo, timezone, status, settings FROM tenants WHERE id = $1", [s.tenant_id])).rows[0];
  if (!t || t.status !== "active") throw denied();
  const u = (await deps.db.tq<any>(s.tenant_id, "SELECT u.id, u.customer_id, u.contact_id, u.email, u.display_name, u.status, c.display_name AS customer_name FROM portal_users u JOIN customers c ON c.id = u.customer_id WHERE u.id = $1", [s.portal_user_id]))[0];
  if (!u || u.status !== "active") throw denied();
  return {
    sessionId: s.id,
    tenantId: s.tenant_id,
    tenant: { id: t.id, name: t.name, short_name: t.short_name, is_demo: t.is_demo, timezone: t.timezone },
    user: { id: u.id, customer_id: u.customer_id, contact_id: u.contact_id, email: u.email, display_name: u.display_name },
    customerName: u.customer_name,
    stepUpAt: s.step_up_at ? new Date(s.step_up_at).toISOString() : null,
    expiresAt: new Date(s.expires_at).toISOString(),
    traceId: `trc_${String(req.id).replace(/^req_?/, "")}`,
    now: deps.clock.nowIso(),
    today: localParts(now, t.settings?.business_timezone || t.timezone).date
  };
}

function pmeta(p: PortalCtx, req: FastifyRequest, mode: "demo" | "live", extra: Partial<ResponseMeta> = {}): ResponseMeta {
  return { request_id: String(req.id), trace_id: p.traceId, mode, as_of: p.now, freshness: "fresh", completeness: "complete", definition_version: null, warnings: [], ...extra, scope: { tenant_id: p.tenantId, member_id: null, roles: ["portal_customer"] } };
}

function stepUpValid(p: PortalCtx): boolean {
  return Boolean(p.stepUpAt && Date.parse(p.now) - Date.parse(p.stepUpAt) <= STEP_UP_TTL_MIN * 60_000);
}

async function grantsOf(q: Queryable, userId: string, at: string): Promise<Map<string, Grant>> {
  const rows = (await q.query<{ order_id: string; relation: string; scopes: string[] }>("SELECT order_id, relation, scopes FROM portal_grants WHERE portal_user_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)", [userId, at])).rows;
  const out = new Map<string, Grant>();
  for (const r of rows) {
    const g = out.get(r.order_id) ?? { relations: [], scopes: new Set<string>() };
    g.relations.push(r.relation);
    for (const s of r.scopes ?? []) g.scopes.add(s);
    out.set(r.order_id, g);
  }
  return out;
}

/** Đơn trong grant với phạm vi yêu cầu; ngoài grant → NOT_FOUND giống hệt không tồn tại (AC34). */
async function grantedOrder(q: Queryable, grants: Map<string, Grant>, idOrCode: string, scope: string): Promise<{ id: string; grant: Grant }> {
  const ids = [...grants.entries()].filter(([, g]) => g.scopes.has(scope)).map(([id]) => id);
  if (!ids.length) throw new DomainError("NOT_FOUND");
  const row = (await q.query<{ id: string }>("SELECT id FROM orders WHERE id = ANY($1) AND (id = $2 OR code = $2)", [ids, idOrCode])).rows[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return { id: row.id, grant: grants.get(row.id)! };
}

/** Idempotency-Key cho thao tác ghi của cổng khách (phạm vi: tenant + người dùng cổng + route). */
async function portalIdem(req: FastifyRequest, reply: FastifyReply, deps: ServerDeps, p: PortalCtx, route: string, handler: () => Promise<{ status: number; body: unknown }>) {
  const k = req.headers["idempotency-key"];
  if (typeof k !== "string" || !/^[\w:.-]{8,128}$/.test(k)) throw new DomainError("VALIDATION_FAILED", "Thiếu hoặc sai header Idempotency-Key cho thao tác ghi");
  const key = `${p.tenantId}:portal:${p.user.id}:${k}`;
  const requestHash = hashPayload({ route, body: req.body ?? null, params: req.params ?? null, portal_user: p.user.id });
  const existing = (await deps.db.tq<{ request_hash: string; completed: boolean; status_code: number | null; response: unknown }>(p.tenantId, "SELECT request_hash, completed, status_code, response FROM idempotency_keys WHERE key = $1", [key]))[0];
  const d = decideIdempotency(existing ? { request_hash: existing.request_hash, completed: existing.completed } : null, requestHash);
  if (d.kind === "conflict") throw new DomainError("IDEMPOTENCY_CONFLICT");
  if (d.kind === "replay") return reply.status(existing!.status_code ?? 200).header("idempotent-replay", "true").send(existing!.response);
  if (d.kind === "in_progress") throw new DomainError("CONFLICT", "Yêu cầu đang được xử lý, vui lòng đợi");
  const ins = await deps.db.tq(p.tenantId, "INSERT INTO idempotency_keys (tenant_id, key, actor_id, route, request_hash, completed, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,false,$6,$7) ON CONFLICT DO NOTHING RETURNING key", [p.tenantId, key, p.user.id, route, requestHash, p.now, new Date(Date.parse(p.now) + 7 * 86_400_000).toISOString()]);
  if (!ins.length) throw new DomainError("CONFLICT", "Yêu cầu đang được xử lý, vui lòng đợi");
  try {
    const r = await handler();
    const body = JSON.parse(JSON.stringify(r.body, bigintReplacer));
    await deps.db.tq(p.tenantId, "UPDATE idempotency_keys SET completed = true, status_code = $2, response = $3 WHERE key = $1", [key, r.status, JSON.stringify(body)]);
    return reply.status(r.status).send(body);
  } catch (e) {
    await deps.db.tq(p.tenantId, "DELETE FROM idempotency_keys WHERE key = $1", [key]);
    throw e;
  }
}

function portalActor(p: PortalCtx) {
  return { actor_id: p.user.id, actor_name: `${p.user.display_name} (cổng khách)`, actor_type: "user" as const };
}

// ---------------------------------------------------------------- Dữ liệu đơn cho khách

interface PortalDoc { id: string; kind: string; label: string; file_name: string; sensitive: boolean; is_simulated: boolean; order_id: string; object_type: string; object_id: string; sha256: string }

async function contractsOf(q: Queryable, orderId: string) {
  const rows = (await q.query<any>(
    `SELECT c.id, c.code, c.kind, c.effective_status, c.effective_from::text AS effective_from, v.id AS version_id, v.version, v.status AS vstatus, v.document_id
     FROM contract_orders co JOIN contracts c ON c.id = co.contract_id LEFT JOIN contract_versions v ON v.id = c.current_version_id WHERE co.order_id = $1 ORDER BY c.kind, c.created_at`, [orderId]
  )).rows;
  const out = [];
  for (const c of rows) {
    const env = c.version_id ? (await q.query<any>("SELECT id, status, deadline FROM signature_envelopes WHERE contract_version_id = $1 ORDER BY created_at DESC LIMIT 1", [c.version_id])).rows[0] ?? null : null;
    const signers = env ? (await q.query<any>("SELECT party_role, status, signed_at FROM envelope_signers WHERE envelope_id = $1 ORDER BY seq", [env.id])).rows : [];
    const buyerPending = signers.some((s) => s.party_role === "buyer" && s.status !== "signed");
    const shared = ["signing", "signed"].includes(c.vstatus);
    const label = c.vstatus === "signed" ? (c.effective_status === "effective" ? "Đã ký đủ · đang hiệu lực" : "Đã ký đủ · chưa hiệu lực") : c.vstatus === "signing" ? (buyerPending ? "Đang chờ khách ký" : "Đang ký") : c.vstatus === "approved" ? "Chuẩn bị gửi ký" : "Đang soạn thảo";
    out.push({ id: c.id, code: c.code, kind: c.kind, version: c.version, version_id: c.version_id, status: c.vstatus, label, shared, sign_deadline: env && c.vstatus === "signing" ? iso(env.deadline) : null, envelope: env, document_id: shared ? c.document_id : null });
  }
  return out;
}

async function docsOf(q: Queryable, orderId: string): Promise<PortalDoc[]> {
  const out: PortalDoc[] = [];
  const contracts = await contractsOf(q, orderId);
  for (const c of contracts) {
    if (!c.shared) continue;
    if (c.document_id) {
      const d = (await q.query<any>("SELECT id, kind, file_name, is_simulated, object_type, object_id, sha256 FROM documents WHERE id = $1 AND deleted_at IS NULL AND NOT quarantined", [c.document_id])).rows[0];
      if (d) out.push({ id: d.id, kind: d.kind, label: `${c.code} v${c.version} · bản để xem/ký`, file_name: d.file_name, sensitive: true, is_simulated: d.is_simulated, order_id: orderId, object_type: d.object_type, object_id: d.object_id, sha256: d.sha256 });
    }
    if (c.envelope && c.envelope.status === "completed") {
      for (const d of (await q.query<any>("SELECT id, kind, file_name, is_simulated, object_type, object_id, sha256 FROM documents WHERE object_type = 'signature_envelope' AND object_id = $1 AND kind = 'signed_file' AND deleted_at IS NULL AND NOT quarantined", [c.envelope.id])).rows) {
        out.push({ id: d.id, kind: d.kind, label: `${c.code} v${c.version} · bản đã ký`, file_name: d.file_name, sensitive: true, is_simulated: d.is_simulated, order_id: orderId, object_type: d.object_type, object_id: d.object_id, sha256: d.sha256 });
      }
    }
  }
  const inv = (await q.query<any>(
    `SELECT doc.id, doc.kind, doc.file_name, doc.is_simulated, doc.object_type, doc.object_id, doc.sha256, d.invoice_no
     FROM invoice_documents d JOIN invoice_requests r ON r.id = d.invoice_request_id JOIN documents doc ON doc.object_type = 'invoice_document' AND doc.object_id = d.id
     WHERE r.order_id = $1 AND d.status <> 'cancelled' AND doc.deleted_at IS NULL AND NOT doc.quarantined ORDER BY d.received_at, doc.kind`, [orderId]
  )).rows;
  for (const d of inv) out.push({ id: d.id, kind: d.kind, label: `Hoá đơn ${d.invoice_no ?? ""} (${d.kind === "invoice_xml" ? "XML" : "bản đọc"})${d.is_simulated ? " · MÔ PHỎNG" : ""}`, file_name: d.file_name, sensitive: false, is_simulated: d.is_simulated, order_id: orderId, object_type: d.object_type, object_id: d.object_id, sha256: d.sha256 });
  return out;
}

function docOut(d: PortalDoc) {
  return { id: d.id, kind: d.kind, label: d.label, file_name: d.file_name, sensitive: d.sensitive, is_simulated: d.is_simulated };
}

async function installmentGroups(q: Queryable, orderId: string, today: string) {
  const m = (await loadOrderMoney(q, [orderId], today)).get(orderId)!;
  const ids = m.installments.map((i) => i.id);
  const gno = new Map((ids.length ? (await q.query<{ id: string; group_no: number }>("SELECT id, group_no FROM installments WHERE id = ANY($1)", [ids])).rows : []).map((r) => [r.id, r.group_no]));
  const groups = new Map<number, any>();
  for (const i of [...m.installments].sort((a, b) => a.seq - b.seq)) {
    const g = gno.get(i.id) ?? i.seq;
    const cur = groups.get(g) ?? { group_no: g, label: groupLabel(i.label), amount: D(0), paid: D(0), remaining: D(0), next_due: null as string | null, overdue_days: 0, no_due: false, installment_ids: [] as string[], parts: [] as any[] };
    cur.amount = cur.amount.plus(i.amount);
    cur.paid = cur.paid.plus(i.allocated_net);
    cur.remaining = cur.remaining.plus(i.remaining);
    cur.installment_ids.push(i.id);
    if (D(i.remaining).gt(0)) {
      if (i.due_date && (!cur.next_due || i.due_date < cur.next_due)) cur.next_due = i.due_date;
      if (!i.due_date) cur.no_due = true;
      if (i.days_overdue) cur.overdue_days = Math.max(cur.overdue_days, i.days_overdue);
    }
    cur.parts.push({ label: i.label, amount: i.amount, paid: i.allocated_net, remaining: i.remaining, due_date: i.due_date, days_overdue: i.days_overdue });
    groups.set(g, cur);
  }
  const list = [...groups.values()].map((g) => ({
    group_no: g.group_no,
    label: g.label,
    amount: money(g.amount.toFixed(2)),
    paid: money(g.paid.toFixed(2)),
    remaining: money(g.remaining.toFixed(2)),
    due_date: g.next_due,
    overdue_days: g.overdue_days || null,
    status_label: g.remaining.lte(0) ? "Đã thanh toán đủ" : g.overdue_days ? `Quá hạn ${g.overdue_days} ngày` : g.next_due ? `Hạn ${g.next_due.split("-").reverse().join("/")}` : "Chưa xác định hạn",
    tone: g.remaining.lte(0) ? "success" : g.overdue_days ? "danger" : "info",
    installment_ids: g.installment_ids,
    parts: g.parts
  }));
  return { money: m, groups: list };
}

async function supportContact(q: Queryable, orderId: string) {
  const r = (await q.query<any>("SELECT m.display_name, m.title FROM orders o JOIN members m ON m.id = o.owner_member_id WHERE o.id = $1", [orderId])).rows[0];
  return r ? { name: r.display_name, title: r.title, channel: "Gửi yêu cầu hỗ trợ trong cổng; đầu mối phản hồi trong giờ làm việc" } : { name: null, title: null, channel: "Gửi yêu cầu hỗ trợ trong cổng" };
}

async function paymentRequestsOf(q: Queryable, orderId: string) {
  return (await q.query<any>("SELECT id, code, installment_ids, amount, currency, reference, expires_at, status, receiving_account_version_id, legal_entity_id FROM payment_requests WHERE order_id = $1 AND status IN ('active','fulfilled','expired') ORDER BY created_at", [orderId])).rows;
}

async function noticesOf(q: Queryable, userId: string, filter: { order_id?: string; payment_request_id?: string }) {
  const params: unknown[] = [userId];
  let where = "n.portal_user_id = $1";
  if (filter.order_id) where += ` AND n.order_id = $${params.push(filter.order_id)}`;
  if (filter.payment_request_id) where += ` AND n.payment_request_id = $${params.push(filter.payment_request_id)}`;
  return (await q.query<any>(`SELECT n.id, n.payment_request_id, n.amount_claimed, n.note, n.created_at, r.status AS receipt_status FROM payment_notices n LEFT JOIN receipts r ON r.id = n.receipt_id WHERE ${where} ORDER BY n.created_at DESC`, params)).rows.map((n) => ({ id: n.id, payment_request_id: n.payment_request_id, amount_claimed: money(n.amount_claimed), note: n.note, created_at: iso(n.created_at), status: n.receipt_status ?? "pending_verification", status_label: NOTICE_LABEL[n.receipt_status ?? "pending_verification"] ?? "Đã gửi" }));
}

async function buildOrder(q: Queryable, p: PortalCtx, orderId: string, grant: Grant, detail: boolean) {
  const o = (await q.query<any>("SELECT o.id, o.code, o.status, o.currency, o.confirmed_at, o.legal_entity_id, c.display_name AS customer_name, le.short_name AS seller FROM orders o JOIN customers c ON c.id = o.customer_id JOIN legal_entities le ON le.id = o.legal_entity_id WHERE o.id = $1", [orderId])).rows[0];
  const { money: m, groups } = await installmentGroups(q, orderId, p.today);
  const prs = grant.scopes.has("pay") ? await paymentRequestsOf(q, orderId) : [];
  const prOut = prs.map((r) => {
    const gs = groups.filter((g) => g.installment_ids.some((x: string) => (r.installment_ids ?? []).includes(x)));
    const remaining = gs.reduce((a, g) => a.plus(g.remaining ?? "0"), D(0));
    return { id: r.id, code: r.code, amount: money(r.amount), currency: r.currency, reference: r.reference, expires_at: iso(r.expires_at), status: r.status, status_label: PR_LABEL[r.status] ?? r.status, group_label: gs.map((g) => g.label).join(", ") || null, group_remaining: money(remaining.toFixed(2)) };
  });
  const contracts = (await contractsOf(q, orderId)).map((c) => ({ id: c.id, code: c.code, kind: c.kind, version: c.version, label: c.label, shared: c.shared, sign_deadline: c.sign_deadline, document_id: grant.scopes.has("view_documents") ? c.document_id : null }));
  const nextGroup = groups.find((g) => D(g.remaining ?? "0").gt(0)) ?? null;
  const nextPr = nextGroup ? prOut.find((r) => r.status === "active" && prs.find((x) => x.id === r.id)?.installment_ids?.some((x: string) => nextGroup.installment_ids.includes(x))) ?? null : null;
  const base = {
    id: o.id,
    code: o.code,
    customer_name: o.customer_name,
    seller: o.seller,
    currency: o.currency,
    relations: grant.relations.map((r) => ({ key: r, label: RELATION_LABEL[r] ?? r })),
    scopes: [...grant.scopes],
    obligation: m.ledger.obligation,
    paid: m.ledger.net_allocated,
    remaining: m.ledger.receivable,
    payment_status: m.ledger.payment_status,
    payment_label: PAY_LABEL[m.ledger.payment_status] ?? m.ledger.payment_status,
    contract: contracts.find((c) => c.kind === "contract") ?? null,
    next_group: nextGroup ? { label: nextGroup.label, remaining: nextGroup.remaining, due_date: nextGroup.due_date, overdue_days: nextGroup.overdue_days, status_label: nextGroup.status_label, payment_request_id: nextPr?.id ?? null } : null,
    support: grant.scopes.has("support") ? await supportContact(q, orderId) : null
  };
  if (!detail) return base;
  const payments = (await q.query<any>("SELECT effective_date, amount, entry_type FROM allocations WHERE order_id = $1 AND status = 'posted' AND effective_date <= $2 ORDER BY effective_date, created_at", [orderId, p.today])).rows.map((a) => ({ date: dateStr(a.effective_date), amount: a.entry_type === "allocate" ? money(a.amount) : `-${money(a.amount)}`, label: a.entry_type === "allocate" ? "Khoản thanh toán đã đối chiếu" : a.entry_type === "refund" ? "Hoàn tiền" : "Điều chỉnh" }));
  const docs = grant.scopes.has("view_documents") ? (await docsOf(q, orderId)).map(docOut) : [];
  const support = grant.scopes.has("support") ? (await q.query<any>("SELECT id, subject, body, status, created_at FROM support_requests WHERE order_id = $1 AND portal_user_id = $2 ORDER BY created_at DESC", [orderId, p.user.id])).rows.map((s) => ({ id: s.id, subject: s.subject, body: s.body, status: s.status, status_label: s.status === "open" ? "Đã gửi · chờ phản hồi" : s.status === "answered" ? "Đã phản hồi" : "Đã đóng", created_at: iso(s.created_at) })) : [];
  return { ...base, confirmed_at: iso(o.confirmed_at), installments: groups.map(({ installment_ids: _x, ...g }) => g), payment_requests: prOut, contracts, documents: docs, payments, notices: grant.scopes.has("pay") ? await noticesOf(q, p.user.id, { order_id: orderId }) : [], support_requests: support };
}

// ---------------------------------------------------------------- Đăng ký route

export async function registerPortalRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock, config } = deps;

  async function issueLink(q: Queryable, tenantId: string, slug: string, portalUserId: string, createdBy: string, at: string) {
    const { token } = newPortalToken();
    const full = `${slug}.${token}`;
    const id = newId("plk");
    const expires = new Date(Date.parse(at) + LINK_TTL_MIN * 60_000).toISOString();
    await q.query("INSERT INTO portal_links (id, tenant_id, portal_user_id, token_hash, purpose, expires_at, created_by, created_at) VALUES ($1,$2,$3,$4,'login',$5,$6,$7)", [id, tenantId, portalUserId, tokenHash(full), expires, createdBy, at]);
    return { id, token: full, expires_at: expires, path: `/portal/login?token=${encodeURIComponent(full)}` };
  }

  // ------------------------------------------------------------ Nhân viên: link đăng nhập cổng khách, grant

  async function portalUserForStaff(ctx: Ctx, portalUserId: string) {
    const u = (await ctx.q<any>("SELECT u.id, u.email, u.display_name, u.status, u.customer_id, c.display_name AS customer_name FROM portal_users u JOIN customers c ON c.id = u.customer_id WHERE u.id = $1", [portalUserId]))[0];
    if (!u) throw new DomainError("NOT_FOUND");
    if (!ctx.has("admin.portal")) {
      const own = await ctx.q("SELECT 1 FROM portal_grants g JOIN orders o ON o.id = g.order_id WHERE g.portal_user_id = $1 AND g.revoked_at IS NULL AND o.owner_member_id = $2 AND o.legal_entity_id = ANY($3) LIMIT 1", [u.id, ctx.member.id, ctx.legalEntityIds]);
      if (!own.length) throw new DomainError("NOT_FOUND");
    }
    return u;
  }

  app.get("/api/v1/portal-users", async (req, reply) => {
    const ctx = req.ctx;
    const { order_id } = z.object({ order_id: zId }).parse(req.query ?? {});
    const o = await requireOrder(ctx, order_id, "read");
    const owner = (await ctx.q<{ owner_member_id: string | null }>("SELECT owner_member_id FROM orders WHERE id = $1", [o.id]))[0]?.owner_member_id;
    const canIssue = ctx.has("admin.portal") || owner === ctx.member.id;
    const rows = await ctx.q<any>("SELECT g.id, g.portal_user_id, g.relation, g.scopes, g.granted_at, g.expires_at, g.revoked_at, u.display_name, u.email, u.status FROM portal_grants g JOIN portal_users u ON u.id = g.portal_user_id WHERE g.order_id = $1 ORDER BY u.display_name, g.relation", [o.id]);
    const userIds = [...new Set(rows.map((r) => r.portal_user_id))];
    const links = userIds.length && canIssue ? await ctx.q<any>("SELECT id, portal_user_id, expires_at, used_at, revoked_at, created_by, created_at FROM portal_links WHERE portal_user_id = ANY($1) ORDER BY created_at DESC", [userIds]) : [];
    const people = await membersLite(ctx, links.map((l) => l.created_by));
    const now = ctx.now().getTime();
    const users = userIds.map((uid) => {
      const gs = rows.filter((r) => r.portal_user_id === uid);
      return {
        id: uid,
        display_name: gs[0].display_name,
        email_masked: maskEmail(gs[0].email),
        status: gs[0].status,
        grants: gs.map((g) => ({ id: g.id, relation: g.relation, relation_label: RELATION_LABEL[g.relation] ?? g.relation, scopes: g.scopes, granted_at: iso(g.granted_at), expires_at: iso(g.expires_at), revoked_at: iso(g.revoked_at), active: !g.revoked_at && (!g.expires_at || new Date(g.expires_at).getTime() > now) })),
        links: links.filter((l) => l.portal_user_id === uid).slice(0, 5).map((l) => ({ id: l.id, created_at: iso(l.created_at), expires_at: iso(l.expires_at), used_at: iso(l.used_at), revoked_at: iso(l.revoked_at), created_by: lite(people, l.created_by), state: l.revoked_at ? "revoked" : l.used_at ? "used" : new Date(l.expires_at).getTime() <= now ? "expired" : "active" }))
      };
    });
    return sendOk(reply, { order_id: o.id, can_issue: canIssue, users, note: "Bản demo hiển thị link đăng nhập để chuyển cho khách; không tự gửi email." }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/portal-links", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal-links", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ portal_user_id: zId }).parse(req.body ?? {});
      const u = await portalUserForStaff(ctx, body.portal_user_id);
      if (u.status !== "active") throw new DomainError("CONFLICT", "Tài khoản cổng khách đang bị khoá");
      const slug = (await db.system.query<{ slug: string }>("SELECT slug FROM tenants WHERE id = $1", [ctx.tenant.id])).rows[0].slug;
      const link = await ctx.tx(async (q) => {
        const l = await issueLink(q, ctx.tenant.id, slug, u.id, ctx.member.id, ctx.nowIso());
        await ctx.audit(q, { action: "portal.link_issued", object_type: "portal_user", object_id: u.id, summary: `Tạo link đăng nhập cổng khách cho ${u.display_name} (${u.customer_name}), hạn ${LINK_TTL_MIN} phút; không gửi email` });
        return l;
      });
      return { status: 201, body: { data: { id: link.id, url: `${config.webOrigin}${link.path}`, path: link.path, expires_at: link.expires_at, portal_user: { id: u.id, display_name: u.display_name, email_masked: maskEmail(u.email), customer_name: u.customer_name }, delivery: "Bản demo: link hiển thị để chuyển cho khách, hệ thống KHÔNG gửi email." }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/portal-links/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal-links/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      z.strictObject({}).parse(req.body ?? {});
      const l = (await ctx.q<any>("SELECT id, portal_user_id, revoked_at, used_at FROM portal_links WHERE id = $1", [id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      await portalUserForStaff(ctx, l.portal_user_id);
      if (!l.revoked_at) await ctx.tx(async (q) => {
        await q.query("UPDATE portal_links SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "portal.link_revoked", object_type: "portal_link", object_id: id, summary: "Thu hồi link đăng nhập cổng khách" });
      });
      return { status: 200, body: { data: { id, revoked: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/portal-grants/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal-grants/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(500) }).parse(req.body ?? {});
      const g = (await ctx.q<any>("SELECT g.id, g.order_id, g.portal_user_id, g.relation, g.revoked_at, o.owner_member_id, o.code FROM portal_grants g JOIN orders o ON o.id = g.order_id WHERE g.id = $1", [id]))[0];
      if (!g) throw new DomainError("NOT_FOUND");
      await requireOrder(ctx, g.order_id, "read");
      if (!ctx.has("admin.portal") && g.owner_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách đơn hoặc quản trị cổng khách được thu hồi quyền");
      if (!g.revoked_at) await ctx.tx(async (q) => {
        await q.query("UPDATE portal_grants SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND revoked_at IS NULL", [id, ctx.nowIso(), ctx.member.id]);
        await ctx.audit(q, { action: "portal.grant_revoked", object_type: "portal_grant", object_id: id, summary: `Thu hồi quyền cổng khách (${RELATION_LABEL[g.relation] ?? g.relation}) với ${g.code}`, reason: body.reason });
      });
      return { status: 200, body: { data: { id, revoked: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Cổng khách: đăng nhập

  /** Bản demo: lấy magic link cho khách minh hoạ (thay cho email). Chỉ APP_MODE=demo. */
  app.post("/api/v1/portal/auth/demo-link", async (req) => {
    if (config.appMode !== "demo") throw new DomainError("NOT_FOUND");
    const body = z.strictObject({ email: z.string().trim().email().max(200) }).parse(req.body ?? {});
    const tenants = (await db.system.query<{ id: string; slug: string }>("SELECT id, slug FROM tenants WHERE status = 'active' AND is_demo ORDER BY id")).rows;
    for (const t of tenants) {
      const u = (await db.tq<any>(t.id, "SELECT id, display_name, status FROM portal_users WHERE lower(email) = lower($1)", [body.email]))[0];
      if (!u || u.status !== "active") continue;
      const at = clock.nowIso();
      const link = await db.tenantTx(t.id, async (q) => {
        const l = await issueLink(q, t.id, t.slug, u.id, "system:demo", at);
        await writeAudit(q, { tenant_id: t.id, actor_id: "system:demo", actor_name: "Bản demo", actor_type: "system", action: "portal.link_issued_demo", object_type: "portal_user", object_id: u.id, summary: `Bản demo tạo link đăng nhập cổng khách cho ${u.display_name} (hiển thị thay email)`, trace_id: `trc_${req.id}`, at });
        return l;
      });
      return { data: { url: `${config.webOrigin}${link.path}`, path: link.path, expires_at: link.expires_at, display_name: u.display_name, delivery: "Bản demo: link hiển thị thay cho email, hệ thống KHÔNG gửi email." } };
    }
    throw new DomainError("NOT_FOUND", "Không có khách minh hoạ với email này");
  });

  /** Yêu cầu link qua email: luôn cùng phản hồi (không lộ email có quyền hay không). Chưa kết nối kênh email nên không gửi. */
  app.post("/api/v1/portal/auth/request-link", async (req) => {
    z.strictObject({ email: z.string().trim().max(200) }).parse(req.body ?? {});
    return { data: { accepted: true, message: "Nếu email này được cấp quyền, link đăng nhập sẽ được gửi tới hộp thư. Kênh email chưa kết nối trong bản này: liên hệ đầu mối phụ trách để nhận link.", email_channel: "not_connected" } };
  });

  app.post("/api/v1/portal/auth/magic", async (req, reply) => {
    const body = z.strictObject({ token: z.string().trim().min(10).max(300) }).parse(req.body ?? {});
    const dot = body.token.indexOf(".");
    const slug = dot > 0 ? body.token.slice(0, dot) : "";
    const t = slug ? (await db.system.query<{ id: string }>("SELECT id FROM tenants WHERE slug = $1 AND status = 'active'", [slug])).rows[0] : undefined;
    if (!t) throw new DomainError("AUTH_REQUIRED", INVALID_LINK);
    const at = clock.nowIso();
    const sid = newId("pses");
    const expires = new Date(Date.parse(at) + SESSION_TTL_MIN * 60_000).toISOString();
    const out = await db.tenantTx(t.id, async (q) => {
      const l = (await q.query<any>("SELECT l.id, l.portal_user_id, l.expires_at, l.used_at, l.revoked_at, l.purpose, u.status, u.display_name FROM portal_links l JOIN portal_users u ON u.id = l.portal_user_id WHERE l.token_hash = $1", [tokenHash(body.token)])).rows[0];
      if (!l || l.purpose !== "login" || l.used_at || l.revoked_at || new Date(l.expires_at).getTime() <= Date.parse(at) || l.status !== "active") return null;
      const used = await q.query("UPDATE portal_links SET used_at = $2 WHERE id = $1 AND used_at IS NULL RETURNING id", [l.id, at]);
      if (!used.rows.length) return null;
      await q.query("INSERT INTO portal_sessions (id, tenant_id, portal_user_id, created_at, expires_at) VALUES ($1,$2,$3,$4,$5)", [sid, t.id, l.portal_user_id, at, expires]);
      await writeAudit(q, { tenant_id: t.id, actor_id: l.portal_user_id, actor_name: `${l.display_name} (cổng khách)`, action: "portal.session_created", object_type: "portal_user", object_id: l.portal_user_id, summary: "Khách đăng nhập cổng bằng link một lần", trace_id: `trc_${req.id}`, at });
      return { portal_user_id: l.portal_user_id, display_name: l.display_name };
    });
    if (!out) throw new DomainError("AUTH_REQUIRED", INVALID_LINK);
    reply.setCookie(PORTAL_COOKIE, signSession(sid, config.sessionSecret), { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: SESSION_TTL_MIN * 60 });
    return { data: { display_name: out.display_name, expires_at: expires, next: "/portal" } };
  });

  app.post("/api/v1/portal/auth/logout", async (req, reply) => {
    const sid = verifySessionCookie(req.cookies[PORTAL_COOKIE], config.sessionSecret);
    if (sid) await db.system.query("UPDATE portal_sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL", [sid, clock.nowIso()]);
    reply.clearCookie(PORTAL_COOKIE, { path: "/" });
    return { data: { ok: true } };
  });

  /** Xác thực tăng cường cho tài liệu nhạy cảm (bản demo: mã 246810; bản thật: mã gửi qua kênh đã xác minh). */
  app.post("/api/v1/portal/auth/step-up", async (req) => {
    const p = await loadPortal(req, deps);
    const body = z.strictObject({ code: z.string().trim().min(6).max(8) }).parse(req.body ?? {});
    if (config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa kết nối kênh gửi mã xác thực cho cổng khách");
    if (body.code !== DEMO_STEP_UP_CODE) throw new DomainError("MFA_REQUIRED", "Mã xác thực không đúng");
    await db.system.query("UPDATE portal_sessions SET step_up_at = $2 WHERE id = $1", [p.sessionId, p.now]);
    return { data: { step_up_valid_until: new Date(Date.parse(p.now) + STEP_UP_TTL_MIN * 60_000).toISOString() } };
  });

  // ------------------------------------------------------------ Cổng khách: hồ sơ

  app.get("/api/v1/portal/me", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const n = await db.tenantTx(p.tenantId, async (q) => (await grantsOf(q, p.user.id, p.now)).size);
    return sendOk(reply, {
      user: { id: p.user.id, display_name: p.user.display_name, email_masked: maskEmail(p.user.email) },
      customer: { name: p.customerName },
      tenant: { short_name: p.tenant.short_name, is_demo: p.tenant.is_demo },
      session: { expires_at: p.expiresAt, step_up_valid_until: stepUpValid(p) ? new Date(Date.parse(p.stepUpAt!) + STEP_UP_TTL_MIN * 60_000).toISOString() : null },
      order_count: n,
      today: p.today,
      scope_note: "Phạm vi khách hàng · Không hiển thị dữ liệu nội bộ hoặc hồ sơ khách khác."
    }, pmeta(p, req, config.appMode));
  });

  app.get("/api/v1/portal/orders", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const items = await db.tenantTx(p.tenantId, async (q) => {
      const grants = await grantsOf(q, p.user.id, p.now);
      const out = [];
      const ids = [...grants.entries()].filter(([, g]) => g.scopes.has("view_order")).map(([id]) => id);
      const ordered = ids.length ? (await q.query<{ id: string }>("SELECT id FROM orders WHERE id = ANY($1) ORDER BY code", [ids])).rows : [];
      for (const o of ordered) out.push(await buildOrder(q, p, o.id, grants.get(o.id)!, false));
      return out;
    });
    return sendOk(reply, { items }, pmeta(p, req, config.appMode));
  });

  app.get("/api/v1/portal/orders/:id", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const { id } = req.params as { id: string };
    const data = await db.tenantTx(p.tenantId, async (q) => {
      const grants = await grantsOf(q, p.user.id, p.now);
      const g = await grantedOrder(q, grants, id, "view_order");
      return buildOrder(q, p, g.id, g.grant, true);
    });
    return sendOk(reply, data, pmeta(p, req, config.appMode));
  });

  app.get("/api/v1/portal/payment-requests/:id", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const { id } = req.params as { id: string };
    const data = await db.tenantTx(p.tenantId, async (q) => {
      const grants = await grantsOf(q, p.user.id, p.now);
      const payable = [...grants.entries()].filter(([, g]) => g.scopes.has("pay")).map(([oid]) => oid);
      const pr = payable.length ? (await q.query<any>("SELECT id, code, order_id, installment_ids, amount, currency, reference, expires_at, status, receiving_account_version_id, legal_entity_id FROM payment_requests WHERE (id = $1 OR code = $1) AND order_id = ANY($2) AND status IN ('active','fulfilled','expired')", [id, payable])).rows[0] : null;
      if (!pr) throw new DomainError("NOT_FOUND");
      const grant = grants.get(pr.order_id)!;
      const o = (await q.query<any>("SELECT o.code, c.display_name AS customer_name, le.short_name AS seller FROM orders o JOIN customers c ON c.id = o.customer_id JOIN legal_entities le ON le.id = o.legal_entity_id WHERE o.id = $1", [pr.order_id])).rows[0];
      const acc = (await q.query<any>("SELECT v.bank_name, v.account_name, v.account_no_masked, v.is_simulated, v.status FROM receiving_account_versions v WHERE v.id = $1", [pr.receiving_account_version_id])).rows[0];
      const { groups } = await installmentGroups(q, pr.order_id, p.today);
      const gs = groups.filter((g) => g.installment_ids.some((x: string) => (pr.installment_ids ?? []).includes(x)));
      const remaining = gs.reduce((a, g) => a.plus(g.remaining ?? "0"), D(0));
      const notices = await noticesOf(q, p.user.id, { payment_request_id: pr.id });
      const accountActive = acc?.status === "active";
      const simulated = Boolean(acc?.is_simulated);
      const pendingNotice = notices.some((n) => n.status === "pending_verification");
      return {
        id: pr.id,
        code: pr.code,
        order: { id: pr.order_id, code: o.code, customer_name: o.customer_name },
        group_label: gs.map((g) => g.label).join(", ") || "Đợt thanh toán",
        group_remaining: money(remaining.toFixed(2)),
        amount: money(pr.amount),
        currency: pr.currency,
        beneficiary: o.seller,
        reference: pr.reference,
        expires_at: iso(pr.expires_at),
        status: pr.status,
        status_label: PR_LABEL[pr.status] ?? pr.status,
        account: !accountActive
          ? { display: "Tài khoản nhận đã thay đổi: liên hệ đầu mối để nhận yêu cầu mới, không chuyển theo thông tin cũ", bank_name: null, account_name: null, masked: null, is_simulated: simulated, active: false }
          : simulated ? { display: "DEMO · không chuyển tiền", bank_name: acc.bank_name, account_name: acc.account_name, masked: acc.account_no_masked, is_simulated: true, active: true } : { display: `${acc.bank_name} · ${acc.account_no_masked}`, bank_name: acc.bank_name, account_name: acc.account_name, masked: acc.account_no_masked, is_simulated: false, active: true },
        qr: { scannable: false, label: simulated ? "KHUNG QR DEMO" : "Chưa có mã QR", note: simulated ? "Không quét được · không chuyển tiền" : "Chưa kết nối adapter tạo mã đã kiểm tra" },
        confirmation: pr.status === "fulfilled" ? { state: "confirmed", label: "Đã xác nhận sau đối chiếu nguồn" } : pendingNotice ? { state: "notice_pending", label: "Đã nhận thông báo của bạn · chờ đối chiếu nguồn" } : { state: "awaiting", label: "Chưa ghi nhận thanh toán cho yêu cầu này" },
        can_notify: pr.status !== "fulfilled" && accountActive,
        notify_reason: pr.status === "fulfilled" ? "Yêu cầu thu đã được thanh toán đủ" : !accountActive ? "Tài khoản nhận đã thay đổi" : null,
        documents: grant.scopes.has("view_documents") ? (await docsOf(q, pr.order_id)).map(docOut) : [],
        notices,
        support: grant.scopes.has("support") ? await supportContact(q, pr.order_id) : null,
        is_simulated: simulated,
        return_notice: RETURN_NOTICE,
        instructions: [
          `Chuyển đúng số tiền ${money(pr.amount)} VND tới người thụ hưởng ${o.seller}.`,
          `Ghi đúng nội dung chuyển khoản "${pr.reference}" để đối chiếu tự động.`,
          "Sau khi chuyển, bấm \"Tôi đã chuyển\" để báo cho đầu mối. Đây chỉ là thông báo, chưa phải xác nhận đã thu.",
          "Tiền được xác nhận khi đối chiếu khớp sao kê ngân hàng hoặc cổng thu. Trạng thái sẽ cập nhật tại trang này."
        ]
      };
    });
    return sendOk(reply, data, pmeta(p, req, config.appMode));
  });

  /** "Tôi đã chuyển": CHỈ tạo thông báo + khoản chờ kiểm tra + ngoại lệ chờ nguồn. Không tạo Receipt đã xác nhận (AC17). */
  app.post("/api/v1/portal/payment-requests/:id/notify-paid", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const { id } = req.params as { id: string };
    return portalIdem(req, reply, deps, p, "POST /portal/payment-requests/:id/notify-paid", async () => {
      const body = z.strictObject({
        amount: zPositiveMoney,
        note: z.string().trim().max(500).optional(),
        screenshot: z.strictObject({ file_name: z.string().trim().min(1).max(200), mime: z.enum(["image/jpeg", "image/png", "application/pdf"]), content_base64: z.string().max(1_400_000) }).optional()
      }).parse(req.body ?? {});
      const res = await db.tenantTx(p.tenantId, async (q) => {
        const grants = await grantsOf(q, p.user.id, p.now);
        const payable = [...grants.entries()].filter(([, g]) => g.scopes.has("pay")).map(([oid]) => oid);
        const pr = payable.length ? (await q.query<any>("SELECT pr.id, pr.code, pr.order_id, pr.amount, pr.currency, pr.status, pr.legal_entity_id, pr.receiving_account_version_id, pr.reference, o.code AS order_code, o.customer_id, o.dataset, o.owner_member_id FROM payment_requests pr JOIN orders o ON o.id = pr.order_id WHERE (pr.id = $1 OR pr.code = $1) AND pr.order_id = ANY($2) AND pr.status IN ('active','fulfilled','expired')", [id, payable])).rows[0] : null;
        if (!pr) throw new DomainError("NOT_FOUND");
        if (pr.status === "fulfilled") throw new DomainError("CONFLICT", "Yêu cầu thu này đã được thanh toán đủ (đã đối chiếu nguồn). Liên hệ đầu mối nếu bạn chuyển thêm.");
        if (D(body.amount).gt(pr.amount)) throw new DomainError("VALIDATION_FAILED", "Số tiền lớn hơn số của yêu cầu thu", { fieldErrors: { amount: `Tối đa ${money(pr.amount)} VND; chuyển nhiều hơn vui lòng gửi yêu cầu hỗ trợ` } });
        const flags = body.note ? detectPromptInjection(body.note) : [];
        const noticeId = newId("pn");
        const receiptId = newId("rcpt");
        const at = p.now;
        const code = await nextCode(q, p.tenantId, pr.legal_entity_id, "receipt");
        await q.query(
          `INSERT INTO receipts (id, tenant_id, legal_entity_id, code, provider_transaction_id, customer_id, order_hint_id, receiving_account_version_id, amount, currency, txn_date, status, source_kind, gateway_fee, notes, dataset, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9,$10,'pending_verification','customer_notice',0,$11,$12,NULL,$13,1)`,
          [receiptId, p.tenantId, pr.legal_entity_id, code, pr.customer_id, pr.order_id, pr.receiving_account_version_id, body.amount, pr.currency, p.today, `Khách báo đã chuyển qua cổng khách (${pr.code}); chưa có giao dịch ngân hàng tương ứng`, pr.dataset, at]
        );
        let docId: string | null = null;
        if (body.screenshot) {
          const bytes = Buffer.from(body.screenshot.content_base64, "base64");
          if (bytes.length > 1_000_000) throw new DomainError("VALIDATION_FAILED", "Ảnh tối đa 1 MB", { fieldErrors: { screenshot: "Tối đa 1 MB" } });
          docId = newId("doc");
          const key = `t/${p.tenantId}/portal/${docId}`;
          putObject(key, bytes);
          await q.query(
            "INSERT INTO documents (id, tenant_id, legal_entity_id, kind, object_type, object_id, file_name, mime, size_bytes, sha256, storage_key, scan_status, quarantined, legal_hold, is_simulated, uploaded_by, created_at) VALUES ($1,$2,$3,'transfer_screenshot','receipt',$4,$5,$6,$7,$8,$9,'pending',false,false,$10,NULL,$11)",
            [docId, p.tenantId, pr.legal_entity_id, receiptId, body.screenshot.file_name.slice(0, 200), body.screenshot.mime, bytes.length, contentHash(body.screenshot.content_base64), key, p.tenant.is_demo, at]
          );
          await q.query("INSERT INTO transaction_evidence (id, tenant_id, provider_transaction_id, receipt_id, source_kind, source_ref, trusted, note, received_at) VALUES ($1,$2,NULL,$3,'customer_screenshot',$4,false,$5,$6)", [newId("tev"), p.tenantId, receiptId, noticeId, "Ảnh do khách cung cấp: KHÔNG phải xác nhận ngân hàng", at]);
        }
        await q.query("INSERT INTO payment_notices (id, tenant_id, payment_request_id, order_id, portal_user_id, amount_claimed, note, evidence_document_id, receipt_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [noticeId, p.tenantId, pr.id, pr.order_id, p.user.id, body.amount, body.note ?? null, docId, receiptId, at]);
        const exCode = await nextCode(q, p.tenantId, pr.legal_entity_id, "exception");
        const exId = newId("exc");
        await q.query(
          `INSERT INTO recon_exceptions (id, tenant_id, legal_entity_id, code, kind, title, amount, receipt_id, status, owner_label, due_at, evidence, comments, created_at, dataset, version)
           VALUES ($1,$2,$3,$4,'pending_source',$5,$6,$7,'open','Tài chính',$8,$9,'[]'::jsonb,$10,$11,1)`,
          [exId, p.tenantId, pr.legal_entity_id, exCode, `${code} chờ xác nhận nguồn (khách báo đã chuyển cho ${pr.order_code})`, body.amount, receiptId, new Date(Date.parse(at) + 86_400_000).toISOString(), JSON.stringify([{ label: "Thông báo của khách qua cổng (không phải xác nhận ngân hàng)", ref: noticeId }, ...(docId ? [{ label: "Ảnh do khách cung cấp (không tin cậy)", ref: docId }] : []), ...(flags.length ? [{ label: "Ghi chú của khách có dấu hiệu chỉ dẫn lạ: chỉ đọc như văn bản", ref: "prompt_injection_flag" }] : [])]), at, pr.dataset]
        );
        await writeAudit(q, { tenant_id: p.tenantId, legal_entity_id: pr.legal_entity_id, ...portalActor(p), action: "portal.payment_notice_created", object_type: "payment_notice", object_id: noticeId, summary: `Khách báo đã chuyển ${money(body.amount)} đ cho ${pr.code}: ghi ${code} CHỜ KIỂM TRA (không tính thu) và ${exCode}`, after: { receipt_status: "pending_verification", amount: body.amount }, trace_id: p.traceId, at });
        await writeOutbox(q, { tenant_id: p.tenantId, legal_entity_id: pr.legal_entity_id, aggregate_type: "payment_notice", aggregate_id: noticeId, aggregate_version: 1, type: "PaymentNoticeReceived", payload: { payment_notice_id: noticeId, payment_request_id: pr.id, order_id: pr.order_id, receipt_id: receiptId, amount_claimed: body.amount, receipt_status: "pending_verification" }, correlation_id: p.traceId, actor_ref: p.user.id, at });
        const fin = (await q.query<{ member_id: string }>("SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.tenant_id = $1 AND ms.status = 'active' AND ms.roles && ARRAY['finance','finance_lead']::text[] AND (m.legal_entity_ids IS NULL OR $2 = ANY(m.legal_entity_ids))", [p.tenantId, pr.legal_entity_id])).rows.map((r) => r.member_id);
        await notify(q, { tenant_id: p.tenantId, member_ids: [...fin, ...(pr.owner_member_id ? [pr.owner_member_id] : [])], category: "money", kind: "payment_notice", title: `${code}: khách báo đã chuyển ${money(body.amount)} đ cho ${pr.order_code}, chờ đối chiếu nguồn`, link: `/payments?receipt=${receiptId}`, object_type: "receipt", object_id: receiptId, actor_member_id: null, at, priority: "high" });
        return { noticeId, receiptId, code, exCode, pr, amount: body.amount, note: body.note ?? null, at };
      });
      realtime.publish(p.tenantId, realtime.onlineMembers(p.tenantId), { type: "receipt.updated", data: { id: res.receiptId }, at: res.at });
      realtime.publish(p.tenantId, realtime.onlineMembers(p.tenantId), { type: "exception.updated", data: {}, at: res.at });
      return {
        status: 201,
        body: {
          data: {
            notice: { id: res.noticeId, payment_request_id: res.pr.id, amount_claimed: money(res.amount), note: res.note, created_at: res.at, status: "pending_verification", status_label: NOTICE_LABEL.pending_verification },
            payment_request_status: res.pr.status,
            message: "Đã gửi thông báo cho đầu mối. Đây CHƯA phải xác nhận đã thu: tiền chỉ được xác nhận sau khi đối chiếu với ngân hàng/cổng thu. Trạng thái yêu cầu thu không thay đổi."
          },
          meta: pmeta(p, req, config.appMode)
        }
      };
    });
  });

  // ------------------------------------------------------------ Cổng khách: tài liệu

  async function portalDoc(q: Queryable, p: PortalCtx, docId: string): Promise<PortalDoc> {
    const grants = await grantsOf(q, p.user.id, p.now);
    for (const [oid, g] of grants) {
      if (!g.scopes.has("view_documents")) continue;
      const d = (await docsOf(q, oid)).find((x) => x.id === docId);
      if (d) return d;
    }
    throw new DomainError("NOT_FOUND");
  }

  app.get("/api/v1/portal/documents/:id/link", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const { id } = req.params as { id: string };
    const data = await db.tenantTx(p.tenantId, async (q) => {
      const d = await portalDoc(q, p, id);
      if (d.sensitive && !stepUpValid(p)) throw new DomainError("STEP_UP_REQUIRED", "Tài liệu hợp đồng cần xác thực tăng cường trước khi tải");
      const exp = Math.floor(Date.parse(p.now) / 1000) + DOC_LINK_TTL_S;
      const sig = signUrl(config.signedUrlSecret, d.id, `portal:${p.user.id}`, exp);
      await writeAudit(q, { tenant_id: p.tenantId, ...portalActor(p), action: "portal.document_link_issued", object_type: "document", object_id: d.id, summary: `Khách lấy link tải ${d.file_name} (5 phút)`, trace_id: p.traceId, at: p.now });
      return { url: `/api/v1/portal/documents/${d.id}/download?exp=${exp}&sig=${sig}`, expires_at: new Date(exp * 1000).toISOString(), file_name: d.file_name, sensitive: d.sensitive, is_simulated: d.is_simulated };
    });
    return sendOk(reply, data, pmeta(p, req, config.appMode));
  });

  app.get("/api/v1/portal/documents/:id/download", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const { id } = req.params as { id: string };
    const { exp, sig } = z.object({ exp: z.coerce.number().int(), sig: z.string().max(200) }).parse(req.query ?? {});
    if (!verifySignedUrl(config.signedUrlSecret, id, `portal:${p.user.id}`, exp, sig, Math.floor(Date.parse(p.now) / 1000))) throw new DomainError("SCOPE_DENIED", "Link tải đã hết hạn hoặc không thuộc phiên của bạn");
    const out = await db.tenantTx(p.tenantId, async (q) => {
      const d = await portalDoc(q, p, id);
      if (d.sensitive && !stepUpValid(p)) throw new DomainError("STEP_UP_REQUIRED", "Tài liệu hợp đồng cần xác thực tăng cường trước khi tải");
      const r = d.kind.startsWith("invoice_") ? await renderInvoiceDocument(q, d) : await renderContractForPortal(q, d);
      await writeAudit(q, { tenant_id: p.tenantId, ...portalActor(p), action: "portal.document_downloaded", object_type: "document", object_id: d.id, summary: `Khách tải ${d.file_name}`, trace_id: p.traceId, at: p.now });
      return { ...r, file_name: d.file_name };
    });
    return reply.header("content-type", out.mime).header("content-disposition", `inline; filename="${encodeURIComponent(out.file_name.replace(/\.pdf$/, ".txt"))}"`).send(out.body);
  });

  // ------------------------------------------------------------ Cổng khách: hỗ trợ

  app.get("/api/v1/portal/support", async (req, reply) => {
    const p = await loadPortal(req, deps);
    const { order_id } = z.object({ order_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const items = await db.tenantTx(p.tenantId, async (q) => {
      const grants = await grantsOf(q, p.user.id, p.now);
      const ids = order_id ? [(await grantedOrder(q, grants, order_id, "support")).id] : [...grants.entries()].filter(([, g]) => g.scopes.has("support")).map(([oid]) => oid);
      if (!ids.length) return [];
      return (await q.query<any>("SELECT s.id, s.order_id, o.code AS order_code, s.subject, s.body, s.status, s.created_at FROM support_requests s JOIN orders o ON o.id = s.order_id WHERE s.portal_user_id = $1 AND s.order_id = ANY($2) ORDER BY s.created_at DESC", [p.user.id, ids])).rows.map((s) => ({ id: s.id, order_id: s.order_id, order_code: s.order_code, subject: s.subject, body: s.body, status: s.status, created_at: iso(s.created_at) }));
    });
    return sendOk(reply, { items }, pmeta(p, req, config.appMode));
  });

  app.post("/api/v1/portal/support", async (req, reply) => {
    const p = await loadPortal(req, deps);
    return portalIdem(req, reply, deps, p, "POST /portal/support", async () => {
      const body = z.strictObject({ order_id: z.string().trim().min(1).max(80), subject: z.string().trim().min(3, "Tiêu đề tối thiểu 3 ký tự").max(200), body: z.string().trim().min(5, "Nội dung tối thiểu 5 ký tự").max(4000) }).parse(req.body ?? {});
      const res = await db.tenantTx(p.tenantId, async (q) => {
        const grants = await grantsOf(q, p.user.id, p.now);
        const g = await grantedOrder(q, grants, body.order_id, "support");
        const o = (await q.query<any>("SELECT code, owner_member_id, legal_entity_id FROM orders WHERE id = $1", [g.id])).rows[0];
        const sid = newId("sup");
        const flags = detectPromptInjection(`${body.subject}\n${body.body}`);
        await q.query("INSERT INTO support_requests (id, tenant_id, portal_user_id, order_id, subject, body, status, assignee_member_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,'open',$7,$8)", [sid, p.tenantId, p.user.id, g.id, body.subject, body.body, o.owner_member_id, p.now]);
        await writeAudit(q, { tenant_id: p.tenantId, legal_entity_id: o.legal_entity_id, ...portalActor(p), action: "portal.support_created", object_type: "support_request", object_id: sid, summary: `Khách gửi yêu cầu hỗ trợ cho ${o.code}${flags.length ? " (có dấu hiệu chỉ dẫn lạ, chỉ đọc như văn bản)" : ""}`, trace_id: p.traceId, at: p.now });
        if (o.owner_member_id) await notify(q, { tenant_id: p.tenantId, member_ids: [o.owner_member_id], category: "system", kind: "support_request", title: `${o.code}: khách gửi yêu cầu hỗ trợ`, link: `/handoff?order=${g.id}`, object_type: "support_request", object_id: sid, actor_member_id: null, at: p.now });
        return { id: sid, order_id: g.id, order_code: o.code };
      });
      return { status: 201, body: { data: { id: res.id, order_id: res.order_id, order_code: res.order_code, subject: body.subject, status: "open", status_label: "Đã gửi · chờ phản hồi", created_at: p.now }, meta: pmeta(p, req, config.appMode) } };
    });
  });
}
