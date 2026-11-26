/**
 * G2 · hợp đồng (M08, M10, M11, M15, tổng quan hợp đồng): danh sách, chi tiết, soạn từ đơn, lưu nháp/phiên bản mới,
 * kiểm tra, gửi duyệt, so sánh, hiệu lực, phụ lục, nghĩa vụ.
 * Bất biến: duyệt gắn hash; sửa sau gửi duyệt/duyệt/gửi ký tạo phiên bản mới (duyệt cũ không gắn lên nội dung mới, envelope cũ
 * bị thu hồi); bản đã ký không sửa (thay đổi bằng phụ lục); ký đủ KHÔNG tự bằng đang hiệu lực.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zDate, zMoney, zPeriod, zReason } from "@taki/contracts";
import { assertTransition, diffClauses, diffFields, fold, newId, type ContractContent } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { dateStr, iso, money, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { contractVisibilitySql, orderVisibilitySql, requireContract, requireOrder } from "../../lib/access";
import { createApprovalRequest, expirePendingFor } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { callExternal } from "../../lib/connectors";
import { withIdempotency } from "../../lib/idempotency";
import { nextChildCode, nextCode } from "../../lib/ledger";
import {
  ACTIVE_ENVELOPE,
  OBLIGATION_STATUS,
  appliesLabel,
  cq,
  dmy,
  documentHashOf,
  gateMissing,
  issuesOf,
  legalDetail,
  loadEnvelopes,
  loadOrdersOf,
  loadTemplateVersion,
  loadVersions,
  normalizeContent,
  presentContractCore,
  presentVersion,
  rq,
  signerCandidates,
  statusLabel,
  vnd,
  zAiSources,
  zContent,
  type ContractRow,
  type OrderLite,
  type Rq,
  type TemplateVersionRow,
  type VersionRow
} from "./g2-common";

// ---------------------------------------------------------------- Tải + trình bày chi tiết

export async function loadContract(ctx: Ctx, idOrCode: string): Promise<ContractRow> {
  // Thiếu quyền đọc hợp đồng (vd. quản trị kỹ thuật) → 404 như ngoài phạm vi, không lộ bản ghi tồn tại
  return (await requireContract(ctx, idOrCode)) as ContractRow;
}

function canFlags(ctx: Ctx, c: ContractRow, cur: VersionRow | null, envs: { active: boolean; status: string }[]) {
  const active = envs.find((e) => e.active) ?? null;
  const editable = Boolean(cur) && c.legal_status !== "signed" && cur!.status !== "signed" && cur!.status !== "superseded";
  return {
    edit: ctx.has("contract.draft") && editable && !(active && ["unknown", "creating"].includes(active.status)),
    edit_reason: !ctx.has("contract.draft") ? "Bạn không có quyền soạn hợp đồng" : !editable ? (cur?.status === "signed" ? "Bản đã ký đủ không sửa; thay đổi bằng phụ lục" : "Phiên bản không sửa được") : active && ["unknown", "creating"].includes(active.status) ? "Yêu cầu ký đang chưa rõ kết quả: tra soát trước khi sửa" : null,
    creates_new_version: Boolean(cur) && cur!.status !== "draft",
    submit: ctx.has("contract.draft") && cur?.status === "draft",
    review: ctx.has("contract.review"),
    send: ctx.has("signature.send") && cur?.status === "approved" && cur.approved_hash === cur.content_hash && !active,
    send_reason: !ctx.has("signature.send") ? "Chỉ pháp chế thiết lập luồng ký" : cur?.status !== "approved" ? "Chỉ gửi ký bản đã được duyệt (hash khớp bản duyệt)" : active ? "Đã có yêu cầu ký đang chạy cho hợp đồng này" : null,
    verify_signer: ctx.has("signature.verify"),
    set_effective: ctx.has("contract.effective.set") && c.legal_status === "signed" && c.effective_status !== "effective",
    set_effective_reason: !ctx.has("contract.effective.set") ? "Bạn không có quyền đặt hiệu lực" : c.legal_status !== "signed" ? "Chưa ký đủ: chưa đặt được hiệu lực" : c.effective_status === "effective" ? "Hợp đồng đã đang hiệu lực" : null,
    amend: ctx.has("contract.draft") && c.kind === "contract" && c.legal_status === "signed",
    amend_reason: !ctx.has("contract.draft") ? "Bạn không có quyền soạn phụ lục" : c.kind !== "contract" ? "Phụ lục không có phụ lục con" : c.legal_status !== "signed" ? "Chỉ tạo phụ lục cho hợp đồng đã ký đủ; bản chưa ký thì sửa bằng phiên bản mới" : null,
    manage_obligations: ctx.has("contract.draft") || ctx.has("fulfillment.execute")
  };
}

export async function contractDetail(ctx: Ctx, c: ContractRow) {
  const r = cq(ctx);
  const versions = await loadVersions(r, c.id);
  const cur = versions.find((v) => v.id === c.current_version_id) ?? versions[versions.length - 1] ?? null;
  const orders = await loadOrdersOf(r, c.id);
  const customer = (await r("SELECT id, code, display_name, legal_name, tax_code, kind FROM customers WHERE id = $1", [c.customer_id]))[0] ?? null;
  const parent = c.parent_contract_id ? (await r("SELECT id, code, title, legal_status, signed_version_id FROM contracts WHERE id = $1", [c.parent_contract_id]))[0] ?? null : null;
  const amendRows = c.kind === "contract" ? await r<ContractRow & { v_version: number | null; v_status: string | null; total: string | null }>("SELECT c.*, v.version AS v_version, v.status AS v_status, v.content->>'total' AS total FROM contracts c LEFT JOIN contract_versions v ON v.id = c.current_version_id WHERE c.parent_contract_id = $1 ORDER BY c.code", [c.id]) : [];
  const envs = await loadEnvelopes(r, versions.map((v) => v.id));
  const approvals = await r<{ id: string; code: string; object_id: string; object_version: number; content_hash: string; state: string; requested_by: string; decided_by: string | null; decided_at: unknown; created_at: unknown; due_at: unknown; version: number }>(
    "SELECT id, code, object_id, object_version, content_hash, state, requested_by, decided_by, decided_at, created_at, due_at, version FROM approval_requests WHERE object_type = 'contract_version' AND object_id = ANY($1) ORDER BY created_at DESC",
    [versions.map((v) => v.id)]
  );
  const tpl = await loadTemplateVersion(r, cur?.template_version_id ?? cur?.content?.template_version_id);
  const template = tpl ? (await r("SELECT id, code, name, deal_type, party_kind FROM contract_templates WHERE id = $1", [tpl.template_id]))[0] : null;
  const objIds = [c.id, ...versions.map((v) => v.id), ...envs.map((e) => e.id)];
  const docs = await r("SELECT id, kind, object_type, object_id, file_name, mime, sha256, quarantined, legal_hold, is_simulated, created_at FROM documents WHERE object_id = ANY($1) AND deleted_at IS NULL ORDER BY created_at DESC", [objIds]);
  const audit = await r("SELECT id, occurred_at, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, outcome FROM audit_events WHERE object_id = ANY($1) ORDER BY occurred_at DESC LIMIT 120", [objIds]);
  const obligations = await r("SELECT * FROM contract_obligations WHERE contract_id = $1 ORDER BY due_date NULLS LAST, created_at", [c.id]);
  const adjustments = await r("SELECT id, code, kind, delta, status, approval_id, effective_date, decided_at, reason FROM order_adjustments WHERE amendment_contract_id = $1 OR id = $2 ORDER BY created_at", [c.id, (cur?.content as any)?.amendment?.order_adjustment_id ?? ""]);
  const people = await membersLite(ctx, [c.owner_member_id, c.effective_set_by, ...versions.map((v) => v.created_by), ...approvals.flatMap((a) => [a.requested_by, a.decided_by]), ...envs.map((e) => e.created_by), ...obligations.map((o: any) => o.owner_member_id)]);
  const cands = await signerCandidates(r, c);
  const order = orders[0] ?? null;
  const vars = tpl?.variables ?? [];
  const check = cur ? issuesOf(cur.content, vars, { kind: c.kind, obligation: order?.current_obligation ?? null, cands }) : null;
  const apByVersion = new Map<string, (typeof approvals)[number]>();
  for (const a of approvals) if (!apByVersion.has(a.object_id)) apByVersion.set(a.object_id, a);
  const today = ctx.today();
  return {
    contract: { ...presentContractCore(c), owner: lite(people, c.owner_member_id), effective_set_by_member: lite(people, c.effective_set_by), legal_detail: legalDetail(c.legal_status, envs.find((e) => e.active) ?? null), signed_not_effective: c.legal_status === "signed" && c.effective_status !== "effective" },
    customer,
    orders,
    parent,
    amendments: amendRows.map((a) => ({ id: a.id, code: a.code, title: a.title, legal_status: a.legal_status, legal_status_label: statusLabel(a.legal_status), effective_status: a.effective_status, effective_from: dateStr(a.effective_from), current_version: a.v_version, current_status: a.v_status, total: money(a.total) })),
    template: tpl && template ? { id: template.id, code: template.code, name: template.name, applies: appliesLabel(template), version_id: tpl.id, version: tpl.version, status: tpl.status, variables: tpl.variables, clauses: tpl.clauses } : null,
    versions: versions.map((v) => presentVersion(v, people, { approval_code: apByVersion.get(v.id)?.code ?? null, approval_state: apByVersion.get(v.id)?.state ?? null })).reverse(),
    current: cur ? { ...presentVersion(cur, people, { approval_code: apByVersion.get(cur.id)?.code ?? null, approval_state: apByVersion.get(cur.id)?.state ?? null }), content: cur.content } : null,
    check,
    signer_candidates: cands,
    envelopes: envs.map((e) => ({ ...e, version_number: versions.find((v) => v.id === e.contract_version_id)?.version ?? null })),
    approvals: approvals.map((a) => ({ id: a.id, code: a.code, object_id: a.object_id, object_version: a.object_version, content_hash: a.content_hash, state: a.state, requested_by: lite(people, a.requested_by), decided_by: lite(people, a.decided_by), decided_at: iso(a.decided_at), created_at: iso(a.created_at), due_at: iso(a.due_at), version: a.version, hash_matches_current: cur ? a.content_hash === cur.content_hash && a.object_id === cur.id : false })),
    documents: docs.map((d: any) => ({ ...d, created_at: iso(d.created_at) })),
    obligations: obligations.map((o: any) => presentObligation(o, people, today)),
    adjustments: adjustments.map((a: any) => ({ ...a, delta: money(a.delta), effective_date: dateStr(a.effective_date), decided_at: iso(a.decided_at) })),
    timeline: audit.map((a: any) => ({ id: a.id, at: iso(a.occurred_at), actor_name: a.actor_name, actor_type: a.actor_type, action: a.action, object_type: a.object_type, object_id: a.object_id, summary: a.summary, reason: a.reason, outcome: a.outcome })),
    can: canFlags(ctx, c, cur, envs)
  };
}

export function presentObligation(o: any, people: Map<string, any>, today: string) {
  const due = dateStr(o.due_date);
  const overdue = due !== null && due < today && !["done", "waived"].includes(o.status);
  const display = overdue ? "overdue" : o.status;
  return { id: o.id, contract_id: o.contract_id, contract_version_id: o.contract_version_id, key: o.key, title: o.title, due_date: due, owner_label: o.owner_label, owner_member_id: o.owner_member_id, owner: lite(people, o.owner_member_id), status: o.status, display_status: display, display_label: OBLIGATION_STATUS[display]?.label ?? display, display_tone: OBLIGATION_STATUS[display]?.tone ?? "neutral", evidence_ref: o.evidence_ref, version: o.version ?? 1, updated_at: iso(o.updated_at), created_at: iso(o.created_at) };
}

// ---------------------------------------------------------------- Nội dung ban đầu từ đơn + mẫu đã duyệt

async function buildInitialContent(r: Rq, o: { order: OrderLite; tpl: TemplateVersionRow; legalEntityId: string; contract: { id: string; customer_id: string } }) {
  const le = (await r("SELECT id, name, short_name, tax_code, address FROM legal_entities WHERE id = $1", [o.legalEntityId]))[0];
  const customer = (await r("SELECT legal_name, display_name, tax_code, address FROM customers WHERE id = $1", [o.order.customer_id]))[0] ?? {};
  const lines = await r<{ name: string; quantity: string; unit: string }>("SELECT name, quantity, unit FROM order_lines WHERE order_id = $1 ORDER BY seq", [o.order.id]);
  const inst = await r<{ seq: number; label: string; due_date: unknown; amount: string }>("SELECT i.seq, i.label, i.due_date, i.amount FROM installments i JOIN payment_schedule_versions s ON s.id = i.schedule_version_id WHERE s.order_id = $1 AND s.status = 'active' ORDER BY i.seq", [o.order.id]);
  const cands = await signerCandidates(r, o.contract);
  const sellerRep = cands.find((x) => x.party_role === "seller" && x.authority_verified) ?? null;
  const buyerRep = cands.find((x) => x.party_role === "buyer" && x.authority_verified) ?? cands.find((x) => x.party_role === "buyer") ?? null;
  const b = o.order.buyer_snapshot ?? {};
  const seller = { role: "seller" as const, legal_name: le?.name ?? null, tax_code: le?.tax_code ?? null, address: le?.address ?? null, representative: sellerRep?.name ?? null, representative_title: sellerRep?.title ?? null };
  const buyer = { role: "buyer" as const, legal_name: b.legal_name ?? customer.legal_name ?? null, tax_code: b.tax_code ?? customer.tax_code ?? null, address: b.address ?? customer.address ?? null, representative: buyerRep?.name ?? null, representative_title: buyerRep?.title ?? null };
  const known: Record<string, string | null> = {
    "buyer.legal_name": buyer.legal_name,
    "buyer.representative": buyer.representative,
    "buyer.representative_title": buyer.representative_title,
    "buyer.tax_code": buyer.tax_code,
    "seller.legal_name": seller.legal_name,
    "seller.representative": seller.representative,
    "order.code": o.order.code,
    "scope.description": lines.length ? lines.map((l) => l.name).join("; ") : null,
    "delivery.start_date": null,
    "acceptance.contact": null
  };
  const variables: Record<string, string | null> = {};
  for (const v of o.tpl.variables) variables[v.key] = known[v.key] ?? null;
  const content: ContractContent = {
    template_version_id: o.tpl.id,
    parties: [seller, buyer],
    variables,
    clauses: o.tpl.clauses.map((c) => ({ key: c.key, title: c.title, text: c.text, locked: Boolean(c.locked) })),
    obligations: [
      { key: "kickoff", title: "Khởi động", due_date: null, owner: "Vận hành" },
      { key: "accept_1", title: "Nghiệm thu đợt 1", due_date: null, owner: "Khách hàng" }
    ],
    schedule: inst.map((i) => ({ seq: i.seq, label: i.label, due_date: dateStr(i.due_date), amount: money(i.amount)! })),
    total: o.order.current_obligation,
    currency: o.order.currency
  };
  content.parties = content.parties.map((p) => ({ ...p, authority_verified: Boolean(cands.find((x) => x.party_role === p.role && x.name === p.representative)?.authority_verified) }));
  return { content, cands };
}

async function approvedTemplate(r: Rq, templateId: string): Promise<{ template: any; tpl: TemplateVersionRow }> {
  const template = (await r("SELECT * FROM contract_templates WHERE id = $1 OR code = $1", [templateId]))[0];
  if (!template || template.status !== "active") throw new DomainError("NOT_FOUND", "Không tìm thấy mẫu hợp đồng đang dùng");
  const tpl = await loadTemplateVersion(r, template.current_version_id);
  if (!tpl || tpl.status !== "approved") throw new DomainError("GATE_FAILED", "Mẫu chưa có phiên bản đã duyệt; không soạn hợp đồng từ mẫu chưa duyệt", { context: { missing: [{ key: "template_approved", label: "Phiên bản mẫu đã duyệt" }] } });
  return { template, tpl };
}

async function orderForDraft(ctx: Ctx, orderId: string): Promise<OrderLite> {
  const lite0 = await requireOrder(ctx, orderId, "edit");
  const o = (await ctx.q<OrderLite & { tax_complete: boolean }>("SELECT id, code, status, legal_entity_id, customer_id, currency, current_obligation, owner_member_id, dataset, buyer_snapshot, contract_required, tax_complete FROM orders WHERE id = $1", [lite0.id]))[0];
  if (o.status === "cancelled") throw new DomainError("GATE_FAILED", "Đơn đã huỷ: không soạn hợp đồng", { context: { missing: [{ key: "order_active", label: "Đơn chưa huỷ" }] } });
  return { ...o, current_obligation: money(o.current_obligation) };
}

// ---------------------------------------------------------------- Ghi: phiên bản mới thay bản cũ (dùng cho sửa sau gửi duyệt/duyệt/gửi ký)

/** Thu hồi envelope đang chạy của bản cũ (void + lý do) trong transaction; trả số envelope đã thu hồi. */
export async function voidActiveEnvelopes(q: Queryable, ctx: Ctx, versionId: string, reason: string): Promise<string[]> {
  const envs = (await q.query<{ id: string; status: string; provider_request_key: string; external_id: string | null; version: number }>("SELECT id, status, provider_request_key, external_id, version FROM signature_envelopes WHERE contract_version_id = $1 AND status = ANY($2)", [versionId, ACTIVE_ENVELOPE])).rows;
  const out: string[] = [];
  for (const e of envs) {
    if (e.status === "unknown" || e.status === "creating") throw new DomainError("OUTCOME_UNKNOWN", "Yêu cầu ký đang chưa rõ kết quả. Tra soát theo mã yêu cầu trước khi sửa nội dung hoặc thu hồi.", { context: { envelope_id: e.id } });
    assertTransition("envelope", e.status, "voided");
    await callExternal(q, { tenantId: ctx.tenant.id, kind: "esign", operation: "void_envelope", requestKey: `${e.provider_request_key}:void`, object: { type: "signature_envelope", id: e.id }, actor: ctx.member.id, at: ctx.nowIso(), payload: { external_id: e.external_id, reason }, exec: () => ({ external_id: e.external_id ?? e.id, state: "voided", data: {} }) });
    await q.query("UPDATE sandbox_external SET state = 'voided', updated_at = $3 WHERE connector = 'esign' AND request_key = $1 AND tenant_id = $2", [e.provider_request_key, ctx.tenant.id, ctx.nowIso()]);
    await q.query("UPDATE signature_envelopes SET status = 'voided', voided_at = $2, void_reason = $3, version = version + 1 WHERE id = $1", [e.id, ctx.nowIso(), reason]);
    await ctx.audit(q, { action: "signature.envelope_voided", object_type: "signature_envelope", object_id: e.id, summary: `Thu hồi yêu cầu ký ${e.external_id ?? e.id}`, reason, before: { status: e.status }, after: { status: "voided" } });
    await ctx.outbox(q, { aggregate_type: "signature_envelope", aggregate_id: e.id, aggregate_version: e.version + 1, type: "SignatureEnvelopeVoided", payload: { envelope_id: e.id, contract_version_id: versionId, reason } });
    out.push(e.id);
  }
  return out;
}

// ---------------------------------------------------------------- Route

const zListQuery = z.object({
  status: z.string().max(40).optional(),
  effective: z.string().max(40).optional(),
  owner: z.string().max(80).optional(),
  kind: z.enum(["contract", "amendment", "all"]).optional(),
  period: zPeriod.optional(),
  q: z.string().max(200).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

export async function registerContractRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- M08 danh sách
  app.get("/api/v1/contracts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.read");
    const qy = zListQuery.parse(req.query ?? {});
    const params: unknown[] = [];
    let where = contractVisibilitySql(ctx, "c", params);
    if ((qy.kind ?? "contract") !== "all") {
      params.push(qy.kind ?? "contract");
      where += ` AND c.kind = $${params.length}`;
    }
    const rows = await ctx.q<ContractRow & { customer_name: string; customer_code: string; cur_version: number | null; cur_status: string | null; cur_content: ContractContent | null; parent_code: string | null }>(
      `SELECT c.*, cu.display_name AS customer_name, cu.code AS customer_code, v.version AS cur_version, v.status AS cur_status, v.content AS cur_content, p.code AS parent_code
       FROM contracts c JOIN customers cu ON cu.id = c.customer_id LEFT JOIN contract_versions v ON v.id = c.current_version_id LEFT JOIN contracts p ON p.id = c.parent_contract_id
       WHERE ${where}`,
      params
    );
    const ids = rows.map((r) => r.id);
    const ords = ids.length ? await ctx.q<{ contract_id: string; id: string; code: string; dataset: string }>("SELECT co.contract_id, o.id, o.code, o.dataset FROM contract_orders co JOIN orders o ON o.id = co.order_id WHERE co.contract_id = ANY($1) ORDER BY o.code", [ids]) : [];
    const verIds = rows.map((r) => r.current_version_id).filter(Boolean) as string[];
    const envs = await loadEnvelopes(cq(ctx), verIds);
    const people = await membersLite(ctx, rows.map((r) => r.owner_member_id));
    let items = rows.map((c) => {
      const env = envs.find((e) => e.contract_version_id === c.current_version_id && (e.active || e.status === "completed")) ?? null;
      const parties = (c.cur_content?.parties ?? []) as ContractContent["parties"];
      return {
        ...presentContractCore(c),
        customer: { id: c.customer_id, code: c.customer_code, name: c.customer_name },
        orders: ords.filter((o) => o.contract_id === c.id).map((o) => ({ id: o.id, code: o.code, dataset: o.dataset })),
        parent_code: c.parent_code,
        owner: lite(people, c.owner_member_id),
        current_version: c.cur_version ? { id: c.current_version_id, version: c.cur_version, status: c.cur_status, status_label: statusLabel(c.cur_status) } : null,
        signers: parties.filter((p) => p.representative).map((p) => ({ role: p.role, name: p.representative, title: p.representative_title ?? null, authority_verified: Boolean(p.authority_verified) })),
        envelope: env ? { id: env.id, status: env.status, status_label: env.status_label, signers: env.signers.map((s) => ({ party_role: s.party_role, name: s.name, status: s.status, signed_at: s.signed_at })) } : null,
        legal_detail: legalDetail(c.legal_status, env),
        signed_not_effective: c.legal_status === "signed" && c.effective_status !== "effective",
        total: money(c.cur_content?.total ?? null),
        search: fold(`${c.code} ${c.title} ${c.customer_name} ${ords.filter((o) => o.contract_id === c.id).map((o) => o.code).join(" ")}`)
      };
    });
    if (qy.status && qy.status !== "all") items = items.filter((i) => (qy.status === "signed_not_effective" ? i.signed_not_effective : i.legal_status === qy.status));
    if (qy.effective && qy.effective !== "all") items = items.filter((i) => i.effective_status === qy.effective);
    if (qy.owner && qy.owner !== "all") items = items.filter((i) => i.owner_member_id === qy.owner);
    if (qy.period) items = items.filter((i) => (i.created_at ?? "").slice(0, 7) === qy.period || (i.updated_at ?? "").slice(0, 7) === qy.period);
    if (qy.q?.trim()) {
      const f = fold(qy.q);
      items = items.filter((i) => i.search.includes(f));
    }
    const sort = pickSort(qy.sort, ["code", "customer_name", "updated_at", "effective_from", "legal_status"] as const, "code", "asc");
    const sorted = sortRows(items.map((i) => ({ ...i, customer_name: i.customer.name })), sort.key, sort.dir);
    const summary = {
      total: sorted.length,
      signed: sorted.filter((i) => i.legal_status === "signed").length,
      effective: sorted.filter((i) => i.effective_status === "effective").length,
      signed_not_effective: sorted.filter((i) => i.signed_not_effective).length,
      signing: sorted.filter((i) => i.legal_status === "signing").length,
      pending_approval: sorted.filter((i) => i.legal_status === "pending_approval").length,
      draft: sorted.filter((i) => ["draft", "changes_requested"].includes(i.legal_status)).length
    };
    const owners = [...new Map(items.filter((i) => i.owner).map((i) => [i.owner!.id, i.owner!])).values()];
    const { items: pageItems, page } = pageOf(sorted.map(({ search: _s, ...rest }) => rest), qy.cursor, qy.limit, `contracts:${ctx.member.id}:${JSON.stringify({ ...qy, cursor: undefined, limit: undefined })}`);
    return sendOk(reply, { items: pageItems, summary, owners, can_draft: ctx.has("contract.draft") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  // Đơn chưa có hợp đồng (nút "Soạn hợp đồng")
  app.get("/api/v1/contracts/draftable-orders", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.draft");
    const params: unknown[] = [];
    const cond = orderVisibilitySql(ctx, "o", params);
    const rows = await ctx.q(
      `SELECT o.id, o.code, o.status, o.current_obligation, o.currency, o.contract_required, o.dataset, o.owner_member_id, cu.display_name AS customer_name
       FROM orders o JOIN customers cu ON cu.id = o.customer_id
       WHERE ${cond} AND o.status <> 'cancelled' AND NOT EXISTS (SELECT 1 FROM contract_orders co JOIN contracts c ON c.id = co.contract_id WHERE co.order_id = o.id AND c.kind = 'contract')
       ORDER BY o.code`,
      params
    );
    const people = await membersLite(ctx, rows.map((r: any) => r.owner_member_id));
    const editable = ctx.scope !== "handoff";
    return sendOk(reply, { items: editable ? rows.map((r: any) => ({ ...r, current_obligation: money(r.current_obligation), owner: lite(people, r.owner_member_id) })) : [] }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  // Xem trước nội dung điền sẵn (chưa tạo gì)
  app.get("/api/v1/contracts/prefill", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.draft");
    const qy = z.object({ order_id: z.string().min(1).max(80), template_id: z.string().min(1).max(80) }).parse(req.query ?? {});
    const order = await orderForDraft(ctx, qy.order_id);
    const r = cq(ctx);
    const { template, tpl } = await approvedTemplate(r, qy.template_id);
    const { content, cands } = await buildInitialContent(r, { order, tpl, legalEntityId: order.legal_entity_id, contract: { id: "__new__", customer_id: order.customer_id } });
    const check = issuesOf(content, tpl.variables, { kind: "contract", obligation: order.current_obligation, cands });
    return sendOk(reply, { order: { id: order.id, code: order.code, status: order.status, current_obligation: order.current_obligation, currency: order.currency, contract_required: order.contract_required }, template: { id: template.id, name: template.name, version: tpl.version, version_id: tpl.id, applies: appliesLabel(template) }, content, check }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ---------------------------------------------------------------- Chi tiết
  app.get("/api/v1/contracts/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const c = await loadContract(ctx, id);
    const d = await contractDetail(ctx, c);
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: c.version }));
  });

  // ---------------------------------------------------------------- M10 soạn từ đơn
  app.post("/api/v1/contracts", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts", async () => {
      const ctx = req.ctx;
      ctx.require("contract.draft");
      const body = z.strictObject({ order_id: z.string().min(1).max(80), template_id: z.string().min(1).max(80), title: z.string().trim().min(3).max(200).optional() }).parse(req.body ?? {});
      const order = await orderForDraft(ctx, body.order_id);
      const existing = (await ctx.q<{ id: string; code: string }>("SELECT c.id, c.code FROM contract_orders co JOIN contracts c ON c.id = co.contract_id WHERE co.order_id = $1 AND c.kind = 'contract'", [order.id]))[0];
      if (existing) throw new DomainError("CONFLICT", `Đơn ${order.code} đã có hợp đồng ${existing.code}; mỗi đơn một hợp đồng (thay đổi bằng phiên bản mới hoặc phụ lục)`, { context: { contract_id: existing.id, code: existing.code } });
      const r = cq(ctx);
      const { template, tpl } = await approvedTemplate(r, body.template_id);
      const customer = (await r("SELECT display_name FROM customers WHERE id = $1", [order.customer_id]))[0];
      const contractId = newId("ctr");
      const { content } = await buildInitialContent(r, { order, tpl, legalEntityId: order.legal_entity_id, contract: { id: contractId, customer_id: order.customer_id } });
      const hash = contentHash(content);
      const versionId = newId("cv");
      const now = ctx.nowIso();
      const isDemo = (await r("SELECT is_demo FROM orders WHERE id = $1", [order.id]))[0]?.is_demo ?? false;
      const code = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, order.legal_entity_id, "contract", "HD-");
        const title = body.title ?? `Hợp đồng ${template.name} - ${customer?.display_name ?? order.code}`;
        await q.query(
          `INSERT INTO contracts (id, tenant_id, legal_entity_id, code, kind, parent_contract_id, customer_id, currency, title, owner_member_id, template_id, current_version_id, signed_version_id, legal_status, effective_status, effective_rule, dataset, is_demo, search_text, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,'contract',NULL,$5,$6,$7,$8,$9,$10,NULL,'draft','not_effective',$11,$12,$13,$14,$15,$15,1)`,
          [contractId, ctx.tenant.id, order.legal_entity_id, code, order.customer_id, order.currency, title, order.owner_member_id ?? ctx.member.id, template.id, versionId, JSON.stringify({ kind: "manual", text: "Hiệu lực theo ngày do pháp chế đặt sau khi ký đủ (Điều hiệu lực của hợp đồng)" }), order.dataset, isDemo, fold(`${code} ${title}`), now]
        );
        await q.query("INSERT INTO contract_orders (tenant_id, contract_id, order_id) VALUES ($1,$2,$3)", [ctx.tenant.id, contractId, order.id]);
        await q.query(
          `INSERT INTO contract_versions (id, tenant_id, contract_id, version, status, template_version_id, content, content_hash, ai_draft, edit_version, change_summary, created_by, created_at)
           VALUES ($1,$2,$3,1,'draft',$4,$5,$6,false,1,$7,$8,$9)`,
          [versionId, ctx.tenant.id, contractId, tpl.id, JSON.stringify(content), hash, `Soạn từ đơn ${order.code} và mẫu ${template.name} v${tpl.version}`, ctx.member.id, now]
        );
        await ctx.audit(q, { action: "contract.created", object_type: "contract", object_id: contractId, summary: `Soạn ${code} v1 từ đơn ${order.code}, mẫu ${template.name} v${tpl.version}`, after: { code, version: 1, content_hash: hash } });
        await ctx.outbox(q, { aggregate_type: "contract", aggregate_id: contractId, aggregate_version: 1, type: "ContractCreated", payload: { contract_id: contractId, code, order_id: order.id, version_id: versionId, version: 1, content_hash: hash } });
        return code;
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: contractId } });
      const c = await loadContract(ctx, contractId);
      return { status: 201, body: { data: { id: contractId, code, version_id: versionId, detail: await contractDetail(ctx, c) }, meta: ctx.meta({ version: c.version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Lưu nháp / phiên bản mới (đặc tả mục 15)
  app.post("/api/v1/contracts/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts/:id/versions", async () => {
      const ctx = req.ctx;
      ctx.require("contract.draft");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ base_version_id: z.string().max(80).optional(), expected_edit_version: z.number().int().min(1), content: zContent, change_summary: z.string().trim().max(500).optional(), ai_draft: z.boolean().optional(), ai_sources: zAiSources.optional() }).parse(req.body ?? {});
      const c = await loadContract(ctx, id);
      const r = cq(ctx);
      const versions = await loadVersions(r, c.id);
      const cur = versions.find((v) => v.id === c.current_version_id);
      if (!cur) throw new DomainError("NOT_FOUND");
      const orders = await loadOrdersOf(r, c.id);
      if (orders[0]) await requireOrder(ctx, orders[0].id, "edit");
      if (body.base_version_id && body.base_version_id !== cur.id) throw new DomainError("VERSION_CONFLICT", `Hợp đồng đã có phiên bản mới v${cur.version}; tải lại trước khi sửa`, { currentVersion: cur.edit_version, context: { current_version_id: cur.id, current_version: cur.version } });
      assertVersion(cur.edit_version, body.expected_edit_version, `Phiên bản v${cur.version}`);
      if (cur.status === "signed" || c.legal_status === "signed") throw new DomainError("CONFLICT", "Bản đã ký đủ không sửa và không ghi đè; thay đổi bằng phụ lục");
      if (cur.status === "superseded") throw new DomainError("APPROVAL_STALE", "Phiên bản đã bị thay thế; tải lại bản hiện hành");
      const tpl = await loadTemplateVersion(r, cur.template_version_id);
      const cands = await signerCandidates(r, c);
      const content = normalizeContent(body.content, { tpl, kind: c.kind, currency: c.currency, obligation: orders[0]?.current_obligation ?? null, prevTotal: cur.content.total ?? null, prevAmendment: (cur.content as any).amendment, cands });
      const hash = contentHash(content);
      const now = ctx.nowIso();
      const aiDraft = body.ai_draft ?? cur.ai_draft;
      const aiSources = body.ai_sources ?? cur.ai_sources ?? null;
      if (aiDraft && !(aiSources ?? []).length) throw new DomainError("VALIDATION_FAILED", "Nội dung do AI gợi ý phải ghi nguồn", { fieldErrors: { ai_sources: "Bắt buộc khi đánh dấu nội dung AI" } });
      let voided: string[] = [];
      const result = await ctx.tx(async (q) => {
        if (cur.status === "draft") {
          const u = await q.query<{ edit_version: number }>(
            "UPDATE contract_versions SET content = $3, content_hash = $4, edit_version = edit_version + 1, change_summary = COALESCE($5, change_summary), ai_draft = $6, ai_sources = $7, document_id = NULL, document_hash = NULL WHERE id = $1 AND edit_version = $2 AND status = 'draft' RETURNING edit_version",
            [cur.id, body.expected_edit_version, JSON.stringify(content), hash, body.change_summary ?? null, aiDraft, aiSources ? JSON.stringify(aiSources) : null]
          );
          if (!u.rows.length) {
            const now2 = (await q.query<{ edit_version: number }>("SELECT edit_version FROM contract_versions WHERE id = $1", [cur.id])).rows[0];
            throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa được người khác lưu; tải lại và so sánh trước khi lưu", { currentVersion: now2?.edit_version });
          }
          if (cur.document_id) await q.query("UPDATE documents SET deleted_at = $2 WHERE id = $1 AND legal_hold = false", [cur.document_id, now]);
          await q.query("UPDATE contracts SET updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
          await ctx.audit(q, { action: "contract.draft_saved", object_type: "contract_version", object_id: cur.id, summary: `Lưu nháp ${c.code} v${cur.version} (lần sửa ${u.rows[0].edit_version})`, before: { content_hash: cur.content_hash }, after: { content_hash: hash, ai_draft: aiDraft } });
          return { version_id: cur.id, version: cur.version, created: false };
        }
        // Bản đã khoá (gửi duyệt/duyệt/gửi ký/bị từ chối...): tạo phiên bản mới, hash mới; không gắn duyệt cũ lên nội dung mới (AC07)
        const nv = cur.version + 1;
        const newVid = newId("cv");
        const reason = body.change_summary?.trim() || `Sửa nội dung sau khi ${statusLabel(cur.status)?.toLowerCase()}: tạo phiên bản v${nv}`;
        if (cur.status === "signing") {
          voided = await voidActiveEnvelopes(q, ctx, cur.id, `Nội dung thay đổi sau khi gửi ký: thu hồi để thay bằng v${nv}`);
          assertTransition("contract_version", "signing", "revoked");
          assertTransition("contract_version", "revoked", "superseded");
        } else assertTransition("contract_version", cur.status, "superseded");
        if (cur.status === "pending_approval") await expirePendingFor(q, ctx, "contract_version", cur.id, `Nội dung đã sửa: thay bằng v${nv} (hash mới)`);
        await q.query(
          `INSERT INTO contract_versions (id, tenant_id, contract_id, version, status, template_version_id, content, content_hash, ai_draft, ai_sources, edit_version, change_summary, created_by, created_at)
           VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,1,$10,$11,$12)`,
          [newVid, ctx.tenant.id, c.id, nv, cur.template_version_id, JSON.stringify(content), hash, aiDraft, aiSources ? JSON.stringify(aiSources) : null, reason, ctx.member.id, now]
        );
        await q.query("UPDATE contract_versions SET status = 'superseded', superseded_by = $2 WHERE id = $1", [cur.id, newVid]);
        await q.query("UPDATE contracts SET current_version_id = $2, legal_status = 'draft', updated_at = $3, version = version + 1 WHERE id = $1", [c.id, newVid, now]);
        await ctx.audit(q, { action: "contract.version_created", object_type: "contract", object_id: c.id, summary: `${c.code}: tạo v${nv} thay v${cur.version} (${statusLabel(cur.status)}); hash mới, cần duyệt lại`, reason, before: { version: cur.version, status: cur.status, content_hash: cur.content_hash }, after: { version: nv, content_hash: hash, voided_envelopes: voided } });
        await ctx.outbox(q, { aggregate_type: "contract", aggregate_id: c.id, aggregate_version: c.version + 1, type: "ContractVersionCreated", payload: { contract_id: c.id, version_id: newVid, version: nv, content_hash: hash, supersedes: cur.id } });
        return { version_id: newVid, version: nv, created: true };
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      if (voided.length) ctx.emit({ to: "tenant", type: "signature.updated", data: { id: voided[0] } });
      const fresh = await loadContract(ctx, c.id);
      return { status: result.created ? 201 : 200, body: { data: { ...result, content_hash: hash, voided_envelopes: voided, detail: await contractDetail(ctx, fresh) }, meta: ctx.meta({ version: fresh.version }) } };
    }, { required: true })
  );

  // Kiểm tra bộ soạn thảo
  app.get("/api/v1/contracts/:id/issues", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const c = await loadContract(ctx, id);
    const r = cq(ctx);
    const versions = await loadVersions(r, c.id);
    const cur = versions.find((v) => v.id === c.current_version_id);
    if (!cur) throw new DomainError("NOT_FOUND");
    const tpl = await loadTemplateVersion(r, cur.template_version_id);
    const orders = await loadOrdersOf(r, c.id);
    const cands = await signerCandidates(r, c);
    const raw = issuesOf(cur.content, tpl?.variables ?? [], { kind: c.kind, obligation: orders[0]?.current_obligation ?? null, cands });
    // Bản đã ký: kiểm tra chỉ để tham khảo (nghĩa vụ đơn có thể đã đổi qua phụ lục; bản ký giữ nguyên)
    const check = cur.status === "signed" ? { ...raw, issues: raw.issues.map((i) => ({ ...i, blocking: false, message: `Tham khảo (bản đã ký giữ nguyên, thay đổi qua phụ lục): ${i.message}` })), blocking: [], can_submit: false } : raw;
    const order = orders[0] ? (await r("SELECT code, source_system, quote_ref, quote_version, tax_complete, status FROM orders WHERE id = $1", [orders[0].id]))[0] : null;
    const checks = [
      { key: "source", label: "Nguồn giao dịch", ok: Boolean(order), detail: order ? `Liên kết đơn ${order.code}${order.quote_ref ? ` · báo giá ${order.quote_ref} v${order.quote_version}` : ""} (nguồn ${order.source_system})` : "Chưa liên kết đơn" },
      { key: "required", label: "Thông tin bắt buộc", ok: check.missing_variables.length === 0 && check.authority_ok, detail: check.missing_variables.length ? `Thiếu ${check.missing_variables.length} biến: ${check.missing_variables.map((m) => m.label).join(", ")}` : check.authority_ok ? "Đủ biến bắt buộc, thẩm quyền ký đã xác minh" : "Cần xác minh thẩm quyền ký" },
      { key: "tax", label: "Thuế và giá cuối", ok: Boolean(order?.tax_complete), detail: order?.tax_complete ? `Tổng nghĩa vụ ${vnd(orders[0]?.current_obligation)} đã gồm thuế theo đơn đã xác nhận` : "Chờ kế toán xác định thuế suất" },
      { key: "version", label: "Phiên bản nội dung", ok: cur.status !== "draft", detail: `v${cur.version} · ${statusLabel(cur.status)}${cur.status === "draft" ? " · chưa phát hành" : ""}` }
    ];
    return sendOk(reply, { version_id: cur.id, version: cur.version, status: cur.status, ...check, checks, signer_candidates: cands }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  // Gửi duyệt nội dung (AC08: biến trống chặn, chỉ rõ biến thiếu)
  app.post("/api/v1/contracts/:id/versions/:vid/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts/:id/versions/:vid/submit", async () => {
      const ctx = req.ctx;
      ctx.require("contract.draft");
      const { id, vid } = req.params as { id: string; vid: string };
      const body = z.strictObject({ expected_edit_version: z.number().int().min(1), reviewed_full: z.boolean().optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const c = await loadContract(ctx, id);
      const r = cq(ctx);
      const versions = await loadVersions(r, c.id);
      const v = versions.find((x) => x.id === vid || String(x.version) === vid);
      if (!v) throw new DomainError("NOT_FOUND");
      if (v.id !== c.current_version_id) throw new DomainError("APPROVAL_STALE", "Đây không phải phiên bản hiện hành; mở lại bản mới nhất trước khi gửi duyệt");
      if (v.status !== "draft") throw new DomainError("CONFLICT", `Phiên bản v${v.version} đang ở trạng thái ${statusLabel(v.status)}; chỉ bản nháp được gửi duyệt`);
      assertVersion(v.edit_version, body.expected_edit_version, `Phiên bản v${v.version}`);
      const orders = await loadOrdersOf(r, c.id);
      if (orders[0]) await requireOrder(ctx, orders[0].id, "edit");
      const tpl = await loadTemplateVersion(r, v.template_version_id);
      const cands = await signerCandidates(r, c);
      const check = issuesOf(v.content, tpl?.variables ?? [], { kind: c.kind, obligation: orders[0]?.current_obligation ?? null, cands });
      if (!check.can_submit) throw new DomainError("GATE_FAILED", `Chưa gửi duyệt được: ${check.missing_variables.length ? `còn ${check.missing_variables.length} biến bắt buộc trống` : "còn lỗi chặn"}`, { context: { missing: gateMissing(check), missing_variables: check.missing_variables, issues: check.issues } });
      if (v.ai_draft && !body.reviewed_full) throw new DomainError("VALIDATION_FAILED", "Nội dung có phần AI gợi ý: người chịu trách nhiệm xác nhận đã đọc toàn bộ trước khi gửi duyệt", { fieldErrors: { reviewed_full: "Xác nhận đã đọc toàn bộ" } });
      const now = ctx.nowIso();
      const docId = newId("doc");
      const docHash = documentHashOf(v.content_hash);
      const apr = await ctx.tx(async (q) => {
        assertTransition("contract_version", "draft", "pending_approval");
        const u = await q.query("UPDATE contract_versions SET status = 'pending_approval', submitted_at = $3, document_id = $4, document_hash = $5 WHERE id = $1 AND status = 'draft' AND edit_version = $2 RETURNING id", [v.id, body.expected_edit_version, now, docId, docHash]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi; tải lại", { currentVersion: v.edit_version });
        // Gửi lại sau khi rút: bản kết xuất cũ (chưa duyệt) thay bằng bản khoá mới
        if (v.document_id && v.document_id !== docId) await q.query("UPDATE documents SET deleted_at = $2 WHERE id = $1 AND legal_hold = false", [v.document_id, now]);
        await q.query(
          `INSERT INTO documents (id, tenant_id, legal_entity_id, kind, object_type, object_id, file_name, mime, size_bytes, sha256, storage_key, scan_status, quarantined, legal_hold, is_simulated, uploaded_by, created_at)
           VALUES ($1,$2,$3,'contract_render','contract_version',$4,$5,'application/pdf',$6,$7,$8,'clean',false,false,true,$9,$10)`,
          [docId, ctx.tenant.id, c.legal_entity_id, v.id, `${c.code}_v${v.version}.pdf`, 48_000 + v.version * 1000, docHash, `generated:contract_version:${v.id}`, ctx.member.id, now]
        );
        const a = await createApprovalRequest(q, ctx, { object_type: "contract_version", object_id: v.id, object_code: `${c.code} v${v.version}`, order_id: orders[0]?.id ?? null, object_version: v.version, content_hash: v.content_hash, title: c.kind === "amendment" ? `Phụ lục ${c.code}` : `Hợp đồng ${c.code}`, summary: body.note ?? v.change_summary ?? (check.authority_ok ? "Duyệt nội dung; thẩm quyền ký đã xác minh" : "Duyệt nội dung; thẩm quyền người ký bên mua chưa xác minh"), amount: money(v.content.total ?? null), currency: c.currency, legal_entity_id: c.legal_entity_id, dataset: c.dataset });
        await q.query("UPDATE contract_versions SET approval_id = $2 WHERE id = $1", [v.id, a.id]);
        await q.query("UPDATE contracts SET legal_status = 'pending_approval', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
        await ctx.audit(q, { action: "contract.submitted", object_type: "contract_version", object_id: v.id, summary: `Gửi duyệt ${c.code} v${v.version} (${a.code}), hash ${v.content_hash.slice(0, 19)}…`, after: { status: "pending_approval", content_hash: v.content_hash, document_hash: docHash, approval: a.code } });
        await ctx.outbox(q, { aggregate_type: "contract", aggregate_id: c.id, aggregate_version: c.version + 1, type: "ContractVersionSubmitted", payload: { contract_id: c.id, version_id: v.id, version: v.version, content_hash: v.content_hash, approval_id: a.id } });
        return a;
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      const fresh = await loadContract(ctx, c.id);
      return { status: 200, body: { data: { approval: { id: apr.id, code: apr.code, state: apr.state }, detail: await contractDetail(ctx, fresh) }, meta: ctx.meta({ version: fresh.version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- M11 so sánh
  app.get("/api/v1/contracts/:id/compare", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = z.object({ from: z.string().max(80).optional(), to: z.string().max(80).optional() }).parse(req.query ?? {});
    const c = await loadContract(ctx, id);
    const r = cq(ctx);
    const versions = await loadVersions(r, c.id);
    if (!versions.length) throw new DomainError("NOT_FOUND");
    const pick = (x: string | undefined) => (x ? versions.find((v) => v.id === x || String(v.version) === x.replace(/^v/, "")) : undefined);
    const to = pick(qy.to) ?? versions.find((v) => v.id === c.current_version_id) ?? versions[versions.length - 1];
    const from = pick(qy.from) ?? versions.filter((v) => v.version < to.version).pop() ?? to;
    if ((qy.from && !pick(qy.from)) || (qy.to && !pick(qy.to))) throw new DomainError("NOT_FOUND", "Không có phiên bản cần so sánh");
    const tpl = await loadTemplateVersion(r, to.template_version_id);
    const labelOf = (k: string) => tpl?.variables.find((v) => v.key === k)?.label ?? k;
    const A = from.content;
    const B = to.content;
    const rows: { key: string; group: string; label: string; before: string | null; after: string | null; changed: boolean; kind: "date" | "money" | "text" }[] = [];
    for (const d of diffFields(A.variables ?? {}, B.variables ?? {})) rows.push({ key: `var:${d.key}`, group: "variable", label: labelOf(d.key), before: (d.before as string | null) ?? null, after: (d.after as string | null) ?? null, changed: true, kind: /date/.test(d.key) ? "date" : "text" });
    const seqs = [...new Set([...(A.schedule ?? []).map((s) => s.seq), ...(B.schedule ?? []).map((s) => s.seq)])].sort((a, b) => a - b);
    for (const s of seqs) {
      const a = A.schedule?.find((x) => x.seq === s);
      const b = B.schedule?.find((x) => x.seq === s);
      if ((a?.due_date ?? null) !== (b?.due_date ?? null)) rows.push({ key: `sch:${s}:due`, group: "schedule", label: `Đợt thanh toán ${s}${b?.label && b.label !== `Đợt ${s}` ? ` (${b.label})` : ""} · hạn`, before: a?.due_date ?? null, after: b?.due_date ?? null, changed: true, kind: "date" });
      if ((a?.amount ?? null) !== (b?.amount ?? null)) rows.push({ key: `sch:${s}:amount`, group: "schedule", label: `Đợt thanh toán ${s} · số tiền`, before: a?.amount ?? null, after: b?.amount ?? null, changed: true, kind: "money" });
    }
    for (const role of ["seller", "buyer"] as const) {
      const a = A.parties?.find((p) => p.role === role);
      const b = B.parties?.find((p) => p.role === role);
      const who = role === "seller" ? "bên bán" : "bên mua";
      if ((a?.representative ?? null) !== (b?.representative ?? null) || (a?.representative_title ?? null) !== (b?.representative_title ?? null)) rows.push({ key: `party:${role}`, group: "signer", label: `Người ký ${who}`, before: a?.representative ? `${a.representative}${a.representative_title ? ` · ${a.representative_title}` : ""}` : null, after: b?.representative ? `${b.representative}${b.representative_title ? ` · ${b.representative_title}` : ""}` : null, changed: true, kind: "text" });
      if ((a?.legal_name ?? null) !== (b?.legal_name ?? null)) rows.push({ key: `party:${role}:name`, group: "party", label: `Tên pháp lý ${who}`, before: a?.legal_name ?? null, after: b?.legal_name ?? null, changed: true, kind: "text" });
    }
    const obKeys = [...new Set([...(A.obligations ?? []).map((o) => o.key), ...(B.obligations ?? []).map((o) => o.key)])];
    for (const k of obKeys) {
      const a = A.obligations?.find((x) => x.key === k);
      const b = B.obligations?.find((x) => x.key === k);
      const fa = a ? `${a.title}${a.due_date ? ` · ${dmy(a.due_date)}` : ""}${a.owner ? ` · ${a.owner}` : ""}` : null;
      const fb = b ? `${b.title}${b.due_date ? ` · ${dmy(b.due_date)}` : ""}${b.owner ? ` · ${b.owner}` : ""}` : null;
      if (fa !== fb) rows.push({ key: `obl:${k}`, group: "obligation", label: `Mốc: ${(b ?? a)!.title}`, before: fa, after: fb, changed: true, kind: "text" });
    }
    rows.push({ key: "total", group: "value", label: "Giá trị hợp đồng", before: A.total ?? null, after: B.total ?? null, changed: (A.total ?? null) !== (B.total ?? null), kind: "money" });
    const clauses = diffClauses(A.clauses ?? [], B.clauses ?? []);
    const approvals = await r<{ id: string; code: string; object_id: string; content_hash: string; state: string; decided_by: string | null; decided_at: unknown; requested_by: string; created_at: unknown; version: number }>(
      "SELECT id, code, object_id, content_hash, state, decided_by, decided_at, requested_by, created_at, version FROM approval_requests WHERE object_type = 'contract_version' AND object_id = ANY($1) ORDER BY created_at",
      [[from.id, to.id]]
    );
    const people = await membersLite(ctx, [from.created_by, to.created_by, ...approvals.flatMap((a) => [a.decided_by, a.requested_by])]);
    const pv = (v: VersionRow) => ({ ...presentVersion(v, people), approvals: approvals.filter((a) => a.object_id === v.id).map((a) => ({ id: a.id, code: a.code, state: a.state, content_hash: a.content_hash, hash_matches: a.content_hash === v.content_hash, decided_by: lite(people, a.decided_by), decided_at: iso(a.decided_at), requested_by: lite(people, a.requested_by), created_at: iso(a.created_at), version: a.version })) });
    const cur = versions.find((v) => v.id === c.current_version_id)!;
    return sendOk(
      reply,
      {
        contract: { id: c.id, code: c.code, title: c.title, kind: c.kind, legal_status: c.legal_status, legal_status_label: statusLabel(c.legal_status), current_version_id: c.current_version_id },
        versions: versions.map((v) => ({ id: v.id, version: v.version, status: v.status, status_label: statusLabel(v.status) })),
        from: pv(from),
        to: pv(to),
        rows,
        changed_rows: rows.filter((x) => x.changed).length,
        clauses,
        old_approval_applies: from.id !== to.id && from.content_hash !== to.content_hash ? false : null,
        can_resubmit: ctx.has("contract.draft") && cur.id === to.id && to.status === "draft",
        resubmit_reason: !ctx.has("contract.draft") ? "Bạn không có quyền gửi duyệt" : cur.id !== to.id ? "Chỉ gửi duyệt phiên bản hiện hành" : to.status !== "draft" ? `Phiên bản v${to.version} đang ${statusLabel(to.status)?.toLowerCase()}` : null,
        current_edit_version: cur.edit_version
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: c.version })
    );
  });

  // ---------------------------------------------------------------- Hiệu lực (ký đủ ≠ đang hiệu lực)
  app.post("/api/v1/contracts/:id/effective", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts/:id/effective", async () => {
      const ctx = req.ctx;
      ctx.require("contract.effective.set");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ effective_from: zDate, reason: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const c = await loadContract(ctx, id);
      if (c.legal_status !== "signed" || !c.signed_version_id) throw new DomainError("GATE_FAILED", "Chưa ký đủ: không đặt hiệu lực (ký đủ là điều kiện cần, hiệu lực là trường riêng)", { context: { missing: [{ key: "contract_signed", label: "Hợp đồng ký đủ và bằng chứng hợp lệ" }] } });
      if (c.effective_status === "effective") throw new DomainError("CONFLICT", `Hợp đồng đã hiệu lực từ ${dateStr(c.effective_from)}`);
      assertVersion(c.version, body.expected_version, `Hợp đồng ${c.code}`);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE contracts SET effective_status = 'effective', effective_from = $3, effective_set_by = $4, effective_set_at = $5, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 AND legal_status = 'signed' RETURNING id", [c.id, body.expected_version, body.effective_from, ctx.member.id, now]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Hợp đồng vừa thay đổi; tải lại", { currentVersion: c.version });
        await ctx.audit(q, { action: "contract.effective_set", object_type: "contract", object_id: c.id, summary: `${c.code} đang hiệu lực từ ${body.effective_from}`, reason: body.reason, before: { effective_status: c.effective_status }, after: { effective_status: "effective", effective_from: body.effective_from, signed_version_id: c.signed_version_id } });
        await ctx.outbox(q, { aggregate_type: "contract", aggregate_id: c.id, aggregate_version: c.version + 1, type: "ContractEffective", payload: { contract_id: c.id, signed_version_id: c.signed_version_id, effective_from: body.effective_from } });
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      ctx.emit({ to: "tenant", type: "order.updated", data: { contract_id: c.id } });
      const fresh = await loadContract(ctx, c.id);
      return { status: 200, body: { data: await contractDetail(ctx, fresh), meta: ctx.meta({ version: fresh.version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- M15 phụ lục: tài liệu riêng có version + luồng duyệt/ký riêng
  app.post("/api/v1/contracts/:id/amendments", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts/:id/amendments", async () => {
      const ctx = req.ctx;
      ctx.require("contract.draft");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ description: z.string().trim().min(5).max(500), delta: zMoney.optional(), order_adjustment_id: z.string().max(80).optional() }).parse(req.body ?? {});
      const parent = await loadContract(ctx, id);
      if (parent.kind !== "contract") throw new DomainError("GATE_FAILED", "Chỉ tạo phụ lục cho hợp đồng gốc", { context: { missing: [{ key: "parent_contract", label: "Hợp đồng gốc" }] } });
      if (parent.legal_status !== "signed" || !parent.signed_version_id) throw new DomainError("GATE_FAILED", "Hợp đồng chưa ký đủ: sửa bằng phiên bản mới thay vì phụ lục", { context: { missing: [{ key: "contract_signed", label: "Hợp đồng gốc đã ký đủ" }] } });
      const r = cq(ctx);
      const orders = await loadOrdersOf(r, parent.id);
      const order = orders[0];
      if (!order) throw new DomainError("GATE_FAILED", "Hợp đồng chưa liên kết đơn");
      await requireOrder(ctx, order.id, "edit");
      let delta = body.delta ? money(body.delta) : null;
      let adj: { id: string; code: string; delta: string; status: string } | null = null;
      if (body.order_adjustment_id) {
        adj = (await r("SELECT id, code, delta, status FROM order_adjustments WHERE (id = $1 OR code = $1) AND order_id = $2", [body.order_adjustment_id, order.id]))[0] ?? null;
        if (!adj) throw new DomainError("NOT_FOUND", "Không tìm thấy điều chỉnh của đơn này");
        const ad = money(adj.delta);
        if (delta && delta !== ad) throw new DomainError("VALIDATION_FAILED", `Giá trị thay đổi khác điều chỉnh ${adj.code} (${vnd(ad)})`, { fieldErrors: { delta: "Không khớp điều chỉnh liên kết" } });
        delta = ad;
      }
      if (delta !== null && /^-?0+(\.0+)?$/.test(delta)) throw new DomainError("VALIDATION_FAILED", "Giá trị thay đổi phải khác 0", { fieldErrors: { delta: "Khác 0" } });
      const tplRow = (await r("SELECT id FROM contract_templates WHERE deal_type = 'amendment' AND status = 'active' ORDER BY code LIMIT 1"))[0];
      if (!tplRow) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có mẫu phụ lục được duyệt");
      const { template, tpl } = await approvedTemplate(r, tplRow.id);
      const signedV = (await loadVersions(r, parent.id)).find((v) => v.id === parent.signed_version_id)!;
      const buyerParty = signedV.content.parties?.find((p) => p.role === "buyer");
      const sellerParty = signedV.content.parties?.find((p) => p.role === "seller");
      const childId = newId("ctr");
      const cands = await signerCandidates(r, { id: childId, customer_id: parent.customer_id });
      const known: Record<string, string | null> = { "parent.code": parent.code, "change.description": body.description, "change.delta": delta ? vnd(delta) : null, "buyer.representative": buyerParty?.representative ?? null };
      const variables: Record<string, string | null> = {};
      for (const v of tpl.variables) variables[v.key] = known[v.key] ?? null;
      const content: ContractContent & { amendment: Record<string, unknown> } = {
        template_version_id: tpl.id,
        parties: [sellerParty, buyerParty].filter(Boolean).map((p) => ({ ...p!, authority_verified: Boolean(cands.find((x) => x.party_role === p!.role && x.name === p!.representative)?.authority_verified) })),
        variables,
        clauses: tpl.clauses.map((x) => ({ key: x.key, title: x.title, text: x.text, locked: Boolean(x.locked) })),
        obligations: [],
        schedule: [],
        total: delta,
        currency: parent.currency,
        amendment: { parent_contract_id: parent.id, parent_code: parent.code, parent_signed_version_id: signedV.id, parent_content_hash: signedV.content_hash, parent_document_hash: signedV.document_hash, order_adjustment_id: adj?.id ?? null, order_adjustment_code: adj?.code ?? null, delta }
      };
      const hash = contentHash(content);
      const vId = newId("cv");
      const now = ctx.nowIso();
      const code = await ctx.tx(async (q) => {
        const code = await nextChildCode(q, ctx.tenant.id, parent.legal_entity_id, "PL", order.code);
        const title = `Phụ lục: ${body.description.slice(0, 80)} - ${parent.code}`;
        await q.query(
          `INSERT INTO contracts (id, tenant_id, legal_entity_id, code, kind, parent_contract_id, customer_id, currency, title, owner_member_id, template_id, current_version_id, legal_status, effective_status, effective_rule, dataset, is_demo, search_text, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,'amendment',$5,$6,$7,$8,$9,$10,$11,'draft','not_effective',$12,$13,$14,$15,$16,$16,1)`,
          [childId, ctx.tenant.id, parent.legal_entity_id, code, parent.id, parent.customer_id, parent.currency, title, parent.owner_member_id ?? ctx.member.id, template.id, vId, JSON.stringify({ kind: "manual", text: "Hiệu lực theo ngày do pháp chế đặt sau khi phụ lục ký đủ" }), parent.dataset, parent.is_demo, fold(`${code} ${title}`), now]
        );
        await q.query("INSERT INTO contract_orders (tenant_id, contract_id, order_id) VALUES ($1,$2,$3)", [ctx.tenant.id, childId, order.id]);
        await q.query("INSERT INTO contract_versions (id, tenant_id, contract_id, version, status, template_version_id, content, content_hash, ai_draft, edit_version, change_summary, created_by, created_at) VALUES ($1,$2,$3,1,'draft',$4,$5,$6,false,1,$7,$8,$9)", [vId, ctx.tenant.id, childId, tpl.id, JSON.stringify(content), hash, `Phụ lục của ${parent.code}: ${body.description}`, ctx.member.id, now]);
        await ctx.audit(q, { action: "contract.amendment_created", object_type: "contract", object_id: childId, summary: `Tạo phụ lục ${code} cho ${parent.code}${adj ? ` (liên kết ${adj.code})` : ""}; bản gốc đã ký giữ nguyên`, after: { parent: parent.code, delta, content_hash: hash } });
        await ctx.outbox(q, { aggregate_type: "contract", aggregate_id: childId, aggregate_version: 1, type: "ContractAmendmentCreated", payload: { contract_id: childId, parent_contract_id: parent.id, code, delta, order_adjustment_id: adj?.id ?? null } });
        return code;
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: parent.id } });
      const child = await loadContract(ctx, childId);
      return { status: 201, body: { data: { id: childId, code, detail: await contractDetail(ctx, child) }, meta: ctx.meta({ version: child.version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Nghĩa vụ: hạn, chủ trì, trạng thái, bằng chứng
  app.get("/api/v1/contracts/:id/obligations", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const c = await loadContract(ctx, id);
    const d = await contractDetail(ctx, c);
    const signedDoc = d.documents.find((x: any) => x.kind === "signed_file" && !x.quarantined && d.envelopes.some((e) => e.id === x.object_id && e.contract_version_id === c.signed_version_id)) ?? null;
    const signedVersion = d.versions.find((v) => v.id === c.signed_version_id) ?? null;
    const fromContent = (d.current?.content?.obligations ?? []).filter((o) => !d.obligations.some((x) => x.key === o.key)).map((o) => ({ ...o, tracked: false }));
    // Điều chỉnh đơn (G1, chỉ đọc) để liên kết khi tạo phụ lục; trạng thái điều chỉnh hiển thị riêng với chữ ký phụ lục
    const orderAdjustments = d.orders[0] ? (await ctx.q("SELECT id, code, kind, delta, status, amendment_contract_id, created_at FROM order_adjustments WHERE order_id = $1 ORDER BY created_at", [d.orders[0].id])).map((a: any) => ({ ...a, delta: money(a.delta), created_at: iso(a.created_at) })) : [];
    const amendAdj = await ctx.q("SELECT c.id AS contract_id, a.id, a.code, a.status, a.delta FROM contracts c LEFT JOIN contract_versions v ON v.id = c.current_version_id LEFT JOIN order_adjustments a ON a.amendment_contract_id = c.id OR a.id = (v.content->'amendment'->>'order_adjustment_id') WHERE c.parent_contract_id = $1", [c.id]);
    const amendments = d.amendments.map((a) => {
      const x = amendAdj.find((y: any) => y.contract_id === a.id && y.id) as any;
      return { ...a, adjustment: x ? { id: x.id, code: x.code, status: x.status, delta: money(x.delta) } : null };
    });
    return sendOk(reply, { contract: d.contract, customer: d.customer, orders: d.orders, parent: d.parent, amendments, adjustments: d.adjustments, order_adjustments: orderAdjustments, obligations: d.obligations, untracked_from_content: fromContent, signed_version: signedVersion, signed_document: signedDoc, can: d.can }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: c.version }));
  });

  const zObl = z.strictObject({ key: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(), title: z.string().trim().min(2).max(200), due_date: zDate.nullable().optional(), owner_label: z.string().trim().min(1).max(120), owner_member_id: z.string().max(80).nullable().optional(), status: z.enum(["preparing", "not_due", "due", "done", "waived"]).optional(), evidence_ref: z.string().trim().max(300).nullable().optional() });

  app.post("/api/v1/contracts/:id/obligations", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts/:id/obligations", async () => {
      const ctx = req.ctx;
      ctx.require("contract.draft");
      const { id } = req.params as { id: string };
      const body = zObl.parse(req.body ?? {});
      const c = await loadContract(ctx, id);
      const orders = await loadOrdersOf(cq(ctx), c.id);
      if (orders[0]) await requireOrder(ctx, orders[0].id, "edit");
      if (body.status === "done" && !body.evidence_ref) throw new DomainError("VALIDATION_FAILED", "Nghĩa vụ hoàn thành cần bằng chứng", { fieldErrors: { evidence_ref: "Bắt buộc khi hoàn thành" } });
      if (body.owner_member_id) {
        const m = (await ctx.q("SELECT id FROM members WHERE id = $1 AND status = 'active'", [body.owner_member_id]))[0];
        if (!m) throw new DomainError("VALIDATION_FAILED", "Người chủ trì không hợp lệ", { fieldErrors: { owner_member_id: "Không tìm thấy" } });
      }
      const oid = newId("obl");
      const key = body.key ?? `obl_${oid.slice(-6).toLowerCase()}`;
      const dup = (await ctx.q("SELECT id FROM contract_obligations WHERE contract_id = $1 AND key = $2", [c.id, key]))[0];
      if (dup) throw new DomainError("CONFLICT", "Đã có nghĩa vụ cùng khoá", { fieldErrors: { key: "Trùng" } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO contract_obligations (id, tenant_id, contract_id, contract_version_id, key, title, due_date, owner_label, owner_member_id, status, evidence_ref, created_at, version, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$12,$13)", [oid, ctx.tenant.id, c.id, c.signed_version_id ?? c.current_version_id, key, body.title, body.due_date ?? null, body.owner_label, body.owner_member_id ?? null, body.status ?? "not_due", body.evidence_ref ?? null, now, ctx.member.id]);
        await ctx.audit(q, { action: "contract.obligation_created", object_type: "contract", object_id: c.id, summary: `${c.code}: thêm nghĩa vụ "${body.title}"${body.due_date ? ` hạn ${body.due_date}` : ""} · ${body.owner_label}`, after: body });
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      const row = (await ctx.q("SELECT * FROM contract_obligations WHERE id = $1", [oid]))[0];
      const people = await membersLite(ctx, [row.owner_member_id as string]);
      return { status: 201, body: { data: presentObligation(row, people, ctx.today()), meta: ctx.meta({ version: 1 }) } };
    }, { required: true })
  );

  app.patch("/api/v1/contracts/:id/obligations/:oid", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /contracts/:id/obligations/:oid", async () => {
      const ctx = req.ctx;
      ctx.requireAny("contract.draft", "fulfillment.execute");
      const { id, oid } = req.params as { id: string; oid: string };
      const body = zObl.partial().extend({ expected_version: z.number().int().min(1) }).strict().parse(req.body ?? {});
      const c = await loadContract(ctx, id);
      const o = (await ctx.q<any>("SELECT * FROM contract_obligations WHERE id = $1 AND contract_id = $2", [oid, c.id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      const opsOnly = !ctx.has("contract.draft");
      if (opsOnly && (body.title !== undefined || body.due_date !== undefined || body.owner_label !== undefined || body.owner_member_id !== undefined || body.key !== undefined)) throw new DomainError("SCOPE_DENIED", "Vận hành chỉ cập nhật trạng thái và bằng chứng của nghĩa vụ");
      if (!opsOnly) {
        const orders = await loadOrdersOf(cq(ctx), c.id);
        if (orders[0]) await requireOrder(ctx, orders[0].id, "edit");
      }
      assertVersion(o.version ?? 1, body.expected_version, "Nghĩa vụ");
      const next = { title: body.title ?? o.title, due_date: body.due_date === undefined ? dateStr(o.due_date) : body.due_date, owner_label: body.owner_label ?? o.owner_label, owner_member_id: body.owner_member_id === undefined ? o.owner_member_id : body.owner_member_id, status: body.status ?? o.status, evidence_ref: body.evidence_ref === undefined ? o.evidence_ref : body.evidence_ref };
      if (next.status === "done" && !next.evidence_ref) throw new DomainError("VALIDATION_FAILED", "Nghĩa vụ hoàn thành cần bằng chứng", { fieldErrors: { evidence_ref: "Bắt buộc khi hoàn thành" } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE contract_obligations SET title = $3, due_date = $4, owner_label = $5, owner_member_id = $6, status = $7, evidence_ref = $8, version = COALESCE(version, 1) + 1, updated_at = $9, updated_by = $10 WHERE id = $1 AND COALESCE(version, 1) = $2 RETURNING id", [o.id, body.expected_version, next.title, next.due_date, next.owner_label, next.owner_member_id, next.status, next.evidence_ref, now, ctx.member.id]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Nghĩa vụ vừa được người khác cập nhật; tải lại", { currentVersion: o.version ?? 1 });
        await ctx.audit(q, { action: "contract.obligation_updated", object_type: "contract", object_id: c.id, summary: `${c.code}: cập nhật nghĩa vụ "${next.title}" (${OBLIGATION_STATUS[next.status]?.label ?? next.status})`, before: { status: o.status, due_date: dateStr(o.due_date), owner_label: o.owner_label, evidence_ref: o.evidence_ref }, after: next });
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      const row = (await ctx.q("SELECT * FROM contract_obligations WHERE id = $1", [o.id]))[0];
      const people = await membersLite(ctx, [row.owner_member_id as string]);
      return { status: 200, body: { data: presentObligation(row, people, ctx.today()), meta: ctx.meta({ version: Number(row.version) }) } };
    }, { required: true })
  );
}

export { rq };
