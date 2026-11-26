/**
 * S06 Hợp đồng và hồ sơ lao động: revision, phụ lục kế thừa bản đang có (có diff), ngày ký/hiệu lực, người ký, nguồn ký.
 * - Bản nháp không thay điều khoản payroll (T016): không tạo/sửa compensation_revisions.
 * - Ký điện tử chưa cấu hình/chưa xác minh → chỉ nháp/chờ ký, không bao giờ "đã ký" (T021): POST /signature-jobs → CAPABILITY_UNAVAILABLE.
 * - Tệp đính kèm: metadata + quét mã độc giả lập + URL tải ngắn hạn một lần (kiểm tra lại quyền khi tải).
 * - Điều khoản lương chỉ trả về khi có quyền comp; nhập lương vào phụ lục cần quyền C&B.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, daysBetween, newId, proposalHash } from "@taki/domain";
import { registerJobHandler } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob } from "../../lib/scope";
import { createApproval, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { assertNotLocked, decideVia, readerOf, userNames, vnDate, zDate, zDecision, zId, zMoney, zReason, type Src } from "./g1-shared";

interface ContractRow {
  id: string;
  employment_id: string;
  contract_no: string;
  kind: string;
  revision: number;
  parent_contract_id: string | null;
  status: string;
  effective_from: string;
  effective_to: string | null;
  signed_at: string | null;
  signature_provider: string | null;
  signature_ref: string | null;
  signer_name: string | null;
  document_file_id: string | null;
  terms_hash: string;
  terms_summary: { base?: string; position?: string; fte?: string; note?: string };
  created_by: string;
  created_at: string;
  version: number;
}

const COLS = "cr.id, cr.employment_id, cr.contract_no, cr.kind, cr.revision, cr.parent_contract_id, cr.status, cr.effective_from::text AS effective_from, cr.effective_to::text AS effective_to, cr.signed_at, cr.signature_provider, cr.signature_ref, cr.signer_name, cr.document_file_id, cr.terms_hash, cr.terms_summary, cr.created_by, cr.created_at, cr.version";
const KIND_LABEL: Record<string, string> = { probation: "Hợp đồng thử việc", fixed_term: "Hợp đồng xác định thời hạn", indefinite: "Hợp đồng không xác định thời hạn", service: "Hợp đồng dịch vụ", appendix: "Phụ lục hợp đồng" };

export function contractHash(c: { id: string; version: number; terms_hash: string; effective_from: string; effective_to: string | null }): string {
  return proposalHash({ id: c.id, version: Number(c.version), terms_hash: c.terms_hash, effective_from: c.effective_from, effective_to: c.effective_to });
}

async function loadContract(src: Src, id: string, entityId?: string): Promise<(ContractRow & { legal_entity_id: string }) | null> {
  return (await readerOf(src)<ContractRow & { legal_entity_id: string }>(`SELECT ${COLS}, em.legal_entity_id FROM contract_revisions cr JOIN employments em ON em.id = cr.employment_id WHERE cr.id = $1 ${entityId ? "AND em.legal_entity_id = $2" : ""}`, entityId ? [id, entityId] : [id]))[0] ?? null;
}

async function esignConnector(ctx: Ctx, entityId: string) {
  const c = (await ctx.q<{ id: string; name: string; provider: string; status: string; verified: boolean; mode: string; capability: Record<string, unknown> }>("SELECT id, name, provider, status, verified, mode, capability FROM connectors WHERE kind = 'e_sign' AND (legal_entity_id = $1 OR legal_entity_id IS NULL) ORDER BY verified DESC LIMIT 1", [entityId]))[0];
  const usable = Boolean(c && c.verified && c.status === "healthy" && c.capability?.sign === true);
  return { id: c?.id ?? null, name: c?.name ?? "Ký điện tử", provider: c?.provider ?? null, status: c?.status ?? "not_configured", verified: Boolean(c?.verified), usable, reason: usable ? null : "Kết nối ký điện tử chưa cấu hình hoặc chưa xác minh; chỉ xuất bản nháp/chờ ký, không gửi ký và không ghi nhận đã ký" };
}

/** Trạng thái hiển thị: không bao giờ suy ra "đã ký" từ việc đã gửi; nháp đang chờ duyệt là "đang xem xét". */
function displayState(c: ContractRow, reviewPending: boolean): string {
  if (c.status === "draft") return reviewPending ? "in_review" : "draft";
  return c.status;
}

function view(ctx: Ctx, c: ContractRow & { employee_code?: string; full_name?: string; unit_name?: string | null }, today: string, extra: { review?: { id: string; state: string; subject_hash: string } | null; positionTitle?: string | null } = {}) {
  const canComp = ctx.canSeeField("comp");
  const days = c.effective_to ? daysBetween(today, c.effective_to) : null;
  const live = ["active", "signed"].includes(c.status);
  return {
    id: c.id, employment_id: c.employment_id, employee_code: c.employee_code ?? null, full_name: c.full_name ?? null, unit_name: c.unit_name ?? null,
    contract_no: c.contract_no, kind: c.kind, kind_label: KIND_LABEL[c.kind] ?? c.kind, revision: Number(c.revision), parent_contract_id: c.parent_contract_id,
    status: c.status, display_state: displayState(c, extra.review?.state === "pending"),
    effective_from: c.effective_from, effective_to: c.effective_to, days_to_expiry: live ? days : null,
    expiring: live && days !== null && days <= 30 && days >= 0, expired_unrenewed: live && days !== null && days < 0,
    signed_at: iso(c.signed_at), signature_provider: c.signature_provider, signer_name: c.signer_name,
    terms: { base: canComp ? money(c.terms_summary?.base ?? null) : null, position_id: c.terms_summary?.position ?? null, position_title: extra.positionTitle ?? null, fte: c.terms_summary?.fte ?? null, note: c.terms_summary?.note ?? null },
    review: extra.review ?? null, version: Number(c.version), created_at: iso(c.created_at)
  };
}

registerApprovalHandler("contract", {
  permission: "approval.decide",
  async currentHash(_ctx, q, a) {
    const c = await loadContract(q, a.subject_id);
    if (!c || c.status !== "draft" || Number(c.version) !== Number(a.subject_version)) return `stale:${c?.status ?? "missing"}:${c?.version ?? 0}`;
    return contractHash(c);
  },
  async apply(ctx, q, a, d) {
    const c = await loadContract(q, a.subject_id);
    if (!c) throw new DomainError("NOT_FOUND");
    if (d.decision === "rejected") return { status: "draft" };
    // Duyệt nội dung → chờ ký. Không ghi signed_at, không đổi điều khoản lương đang hiệu lực (T016, T021).
    assertTransition("contract", c.status, "pending_signature");
    await q.query("UPDATE contract_revisions SET status = 'pending_signature', version = version + 1 WHERE id = $1", [c.id]);
    await ctx.outbox(q, { aggregate_type: "contract_revision", aggregate_id: c.id, type: "ContractReadyForSignature", payload: { contract_id: c.id, employment_id: c.employment_id } });
    return { status: "pending_signature" };
  }
});

// Gửi ký điện tử chỉ khi connector đã xác minh; chưa có adapter live → job bị chặn, không bao giờ báo đã ký.
registerJobHandler("notify", "g1.esign_send", async () => ({ state: "blocked", error: "Chưa có bộ chuyển đổi ký điện tử được xác minh; không gửi live" }));

const ALLOWED_MIME = ["application/pdf", "image/jpeg", "image/png"];

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh sách hợp đồng theo phạm vi; tab sắp hết hạn ≤ 30 ngày loại hợp đồng không xác định thời hạn không có ngày kết thúc. */
  app.get("/api/v1/contracts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.read");
    const e = ctx.requireEntity();
    const f = z.object({ tab: z.enum(["expiring", "active", "draft", "all"]).default("expiring"), q: z.string().trim().max(100).optional(), cursor: z.string().max(500).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query ?? {});
    const today = ctx.today();
    const params: unknown[] = [e.id, today];
    const filter = await ctx.empFilter("cr.employment_id", params);
    const rows = await ctx.q<ContractRow & { employee_code: string; full_name: string; unit_name: string | null }>(
      `SELECT ${COLS}, em.employee_code, p.full_name, ur.name AS unit_name
         FROM contract_revisions cr JOIN employments em ON em.id = cr.employment_id JOIN persons p ON p.id = em.person_id
         LEFT JOIN LATERAL (SELECT unit_id FROM assignments x WHERE x.employment_id = em.id ORDER BY (x.valid_from <= $2) DESC, x.valid_from DESC LIMIT 1) a ON true
         LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id AND r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2) LIMIT 1) ur ON true
        WHERE em.legal_entity_id = $1 ${filter} ORDER BY em.employee_code, cr.revision`, params);
    const reviews = await ctx.q<{ id: string; subject_id: string; state: string; subject_hash: string }>("SELECT id, subject_id, state, subject_hash FROM approval_requests WHERE kind = 'contract' AND subject_id = ANY($1) ORDER BY created_at DESC", [rows.map((r) => r.id)]);
    const views = rows.map((r) => view(ctx, r, today, { review: reviews.find((x) => x.subject_id === r.id) ?? null }));
    const q = f.q?.toLowerCase();
    const byTab = (tab: string) => views.filter((v) => (tab === "expiring" ? v.expiring || v.expired_unrenewed : tab === "active" ? ["active", "signed"].includes(v.status) : tab === "draft" ? ["draft", "pending_signature"].includes(v.status) : true));
    let list = byTab(f.tab).filter((v) => !q || `${v.contract_no} ${v.employee_code} ${v.full_name} ${v.unit_name ?? ""}`.toLowerCase().includes(q));
    list = f.tab === "expiring" ? list.sort((a, b) => (a.effective_to ?? "").localeCompare(b.effective_to ?? "")) : list;
    const page = pageOf(list, f.cursor, f.limit, `${e.id}:${f.tab}:${q ?? ""}`);
    return sendOk(reply, { items: page.items, counts: { expiring: byTab("expiring").length, active: byTab("active").length, draft: byTab("draft").length, all: views.length }, esign: await esignConnector(ctx, e.id) }, ctx.meta({ as_of: today, freshness: "fresh", completeness: ctx.scope.mode === "entity" ? "complete" : "partial", redacted_fields: ctx.canSeeField("comp") ? [] : ["terms.base"] }), { page: page.page });
  });

  app.get("/api/v1/contracts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("contract.read", "approval.decide");
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const c = await loadContract(ctx, id, e.id);
    if (!c) throw new DomainError("NOT_FOUND");
    if (!ctx.has("contract.read")) {
      // Người duyệt không có quyền hợp đồng chỉ xem được bản đang được giao duyệt cho mình
      const assigned = await ctx.q<{ id: string }>("SELECT id FROM approval_requests WHERE kind = 'contract' AND subject_id = $1 AND (assignee_id = $2 OR assignee_role = ANY($3))", [id, ctx.user.id, ctx.roles]);
      if (!assigned.length) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem hợp đồng này");
    }
    await ctx.assertEmploymentVisible(c.employment_id);
    const today = ctx.today();
    const emp = (await ctx.q<{ employee_code: string; full_name: string; unit_name: string | null }>(`SELECT em.employee_code, p.full_name, ur.name AS unit_name FROM employments em JOIN persons p ON p.id = em.person_id
        LEFT JOIN LATERAL (SELECT unit_id FROM assignments x WHERE x.employment_id = em.id ORDER BY (x.valid_from <= $2) DESC, x.valid_from DESC LIMIT 1) a ON true
        LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id ORDER BY r.valid_from DESC LIMIT 1) ur ON true WHERE em.id = $1`, [c.employment_id, today]))[0];
    const chain = await ctx.q<ContractRow>(`SELECT ${COLS} FROM contract_revisions cr WHERE cr.employment_id = $1 ORDER BY cr.revision`, [c.employment_id]);
    const reviews = await ctx.q<{ id: string; subject_id: string; state: string; subject_hash: string; requested_by: string; created_at: string; title: string }>("SELECT id, subject_id, state, subject_hash, requested_by, created_at, title FROM approval_requests WHERE kind = 'contract' AND subject_id = ANY($1) ORDER BY created_at DESC", [chain.map((x) => x.id)]);
    const decisions = await ctx.q<{ request_id: string; decided_by: string; decision: string; decided_at: string }>("SELECT request_id, decided_by, decision, decided_at FROM approval_decisions WHERE request_id = ANY($1)", [reviews.map((r) => r.id)]);
    const positions = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM positions WHERE id = ANY($1)", [chain.map((x) => x.terms_summary?.position).filter(Boolean)]);
    const pt = (x: ContractRow) => positions.find((p) => p.id === x.terms_summary?.position)?.title ?? null;
    const base = c.parent_contract_id ? chain.find((x) => x.id === c.parent_contract_id) : [...chain].reverse().find((x) => x.revision < c.revision && !["draft", "cancelled"].includes(x.status));
    const canComp = ctx.canSeeField("comp");
    const fields: { key: string; label: string; before: string | null; after: string | null; restricted: boolean; changed?: boolean }[] = base ? [
      { key: "kind", label: "Loại", before: KIND_LABEL[base.kind] ?? base.kind, after: KIND_LABEL[c.kind] ?? c.kind, restricted: false },
      { key: "effective", label: "Hiệu lực", before: `${vnDate(base.effective_from)} - ${base.effective_to ? vnDate(base.effective_to) : "không xác định"}`, after: `${vnDate(c.effective_from)} - ${c.effective_to ? vnDate(c.effective_to) : "không xác định"}`, restricted: false },
      { key: "base", label: "Lương cơ bản", before: canComp ? money(base.terms_summary?.base ?? null) : null, after: canComp ? money(c.terms_summary?.base ?? null) : null, restricted: !canComp },
      { key: "position", label: "Vị trí", before: pt(base), after: pt(c), restricted: false },
      { key: "fte", label: "Tỷ lệ làm việc (FTE)", before: base.terms_summary?.fte ?? null, after: c.terms_summary?.fte ?? null, restricted: false },
      { key: "note", label: "Ghi chú điều khoản", before: base.terms_summary?.note ?? null, after: c.terms_summary?.note ?? null, restricted: false }
    ].map((x) => ({ ...x, changed: !x.restricted && x.before !== x.after })) : [];
    const files = await ctx.q<{ id: string; name: string; mime: string; size_bytes: string; scan_status: string; classification: string; created_at: string }>("SELECT id, name, mime, size_bytes::text AS size_bytes, scan_status, classification, created_at FROM files WHERE owner_type = 'contract_revision' AND owner_id = $1 ORDER BY created_at DESC", [id]);
    const names = await userNames(ctx, [c.created_by, ...reviews.map((r) => r.requested_by), ...decisions.map((d) => d.decided_by)]);
    const review = reviews.find((r) => r.subject_id === c.id) ?? null;
    const dec = review ? decisions.find((d) => d.request_id === review.id) : undefined;
    const st = c.status;
    const timeline = [
      { key: "draft", label: "Bản nháp", done: true, at: iso(c.created_at), by: names.get(c.created_by) ?? null },
      { key: "review", label: "Đang xem xét", done: Boolean(dec && dec.decision === "approved") || ["pending_signature", "signed", "active", "superseded", "terminated"].includes(st), current: review?.state === "pending", at: iso(dec?.decided_at ?? review?.created_at ?? null), by: dec ? names.get(dec.decided_by) ?? null : null },
      { key: "signature", label: "Chờ ký", done: ["signed", "active", "superseded", "terminated"].includes(st), current: st === "pending_signature", at: iso(c.signed_at), by: c.signer_name },
      { key: "effective", label: "Có hiệu lực", done: ["active", "superseded", "terminated"].includes(st), current: st === "active", at: c.effective_from, by: null }
    ];
    return sendOk(reply, {
      contract: view(ctx, { ...c, ...emp }, today, { review: review ? { id: review.id, state: review.state, subject_hash: review.subject_hash } : null, positionTitle: pt(c) }),
      base: base ? view(ctx, { ...base, ...emp }, today, { positionTitle: pt(base) }) : null,
      diff: fields,
      chain: chain.map((x) => ({ id: x.id, contract_no: x.contract_no, kind: x.kind, kind_label: KIND_LABEL[x.kind] ?? x.kind, revision: Number(x.revision), status: x.status, effective_from: x.effective_from, effective_to: x.effective_to, parent_contract_id: x.parent_contract_id, signed_at: iso(x.signed_at), signature_provider: x.signature_provider })),
      attachments: files.map((f) => ({ ...f, size_bytes: Number(f.size_bytes), created_at: iso(f.created_at) })),
      timeline,
      review: review ? { id: review.id, state: review.state, subject_hash: review.subject_hash, title: review.title, requested_by: review.requested_by, requested_by_name: names.get(review.requested_by) ?? null, decided_by_name: dec ? names.get(dec.decided_by) ?? null : null, decision: dec?.decision ?? null } : null,
      esign: await esignConnector(ctx, e.id),
      payroll_effect: st === "draft" || st === "pending_signature" ? "Bản nháp/chờ ký không thay điều khoản lương đang hiệu lực; thay đổi lương đi qua đề xuất cơ cấu thu nhập riêng" : null
    }, ctx.meta({ as_of: today, freshness: "fresh", completeness: "complete", redacted_fields: canComp ? [] : ["terms.base"] }));
  });

  /** Tạo bản mới/phụ lục kế thừa bản đang có. Không tạo đổi lương (T016). */
  app.post("/api/v1/contract-versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-versions", async () => {
      const ctx = req.ctx;
      ctx.require("contract.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({
        parent_contract_id: zId,
        kind: z.enum(["appendix", "fixed_term", "indefinite"]),
        effective_from: zDate,
        effective_to: zDate.optional().nullable(),
        terms: z.strictObject({ base: zMoney.optional(), position_id: zId.optional(), fte: z.enum(["1", "0.75", "0.5", "0.25"]).optional(), note: z.string().trim().max(500).optional() }).default({}),
        reason: zReason
      }).parse(req.body ?? {});
      if (b.terms.base !== undefined && !(ctx.has("comp.propose") && ctx.canSeeField("comp"))) throw new DomainError("SCOPE_DENIED", "Điều khoản lương trong hợp đồng cần quyền C&B (đề xuất thu nhập)", { fieldErrors: { "terms.base": "Không có quyền" } });
      const parent = await loadContract(ctx, b.parent_contract_id, e.id);
      if (!parent) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(parent.employment_id);
      if (["draft", "cancelled", "terminated"].includes(parent.status)) throw new DomainError("CONFLICT", "Chỉ kế thừa từ hợp đồng đang/đã có hiệu lực");
      if (b.kind === "fixed_term" && (!b.effective_to || b.effective_to <= b.effective_from)) throw new DomainError("VALIDATION_FAILED", "Hợp đồng xác định thời hạn cần ngày kết thúc sau ngày bắt đầu", { fieldErrors: { effective_to: "Bắt buộc, sau ngày bắt đầu" } });
      if (b.kind === "indefinite" && b.effective_to) throw new DomainError("VALIDATION_FAILED", "Hợp đồng không xác định thời hạn không có ngày kết thúc", { fieldErrors: { effective_to: "Bỏ trống" } });
      if (b.effective_from < parent.effective_from) throw new DomainError("VALIDATION_FAILED", "Ngày hiệu lực phải từ ngày hiệu lực của hợp đồng gốc", { fieldErrors: { effective_from: `Từ ${vnDate(parent.effective_from)}` } });
      await assertNotLocked(ctx, e.id, b.effective_from);
      const open = await ctx.q<{ id: string; contract_no: string }>("SELECT id, contract_no FROM contract_revisions WHERE employment_id = $1 AND status IN ('draft','pending_signature')", [parent.employment_id]);
      if (open.length) throw new DomainError("CONFLICT", `Đã có bản ${open[0].contract_no} đang nháp/chờ ký; hoàn tất hoặc huỷ trước khi tạo bản mới`, { context: { contract_id: open[0].id } });
      if (b.terms.position_id) { const p = await ctx.q("SELECT id FROM positions WHERE id = $1 AND legal_entity_id = $2", [b.terms.position_id, e.id]); if (!p.length) throw new DomainError("VALIDATION_FAILED", "Vị trí không hợp lệ", { fieldErrors: { "terms.position_id": "Không hợp lệ" } }); }
      const emp = (await ctx.q<{ employee_code: string }>("SELECT employee_code FROM employments WHERE id = $1", [parent.employment_id]))[0];
      const terms = { ...parent.terms_summary, ...(b.terms.base !== undefined ? { base: b.terms.base } : {}), ...(b.terms.position_id ? { position: b.terms.position_id } : {}), ...(b.terms.fte ? { fte: b.terms.fte } : {}), note: b.terms.note ?? b.reason };
      const id = newId("ctr");
      await ctx.tx(async (q) => {
        const rev = Number((await q.query<{ r: number }>("SELECT coalesce(max(revision),0)::int AS r FROM contract_revisions WHERE employment_id = $1", [parent.employment_id])).rows[0].r) + 1;
        const no = b.kind === "appendix" ? `PL-${emp.employee_code}-${b.effective_from.slice(0, 4)}-${String(rev).padStart(2, "0")}` : `HĐ-${emp.employee_code}-${b.effective_from.slice(0, 4)}-R${rev}`;
        await q.query("INSERT INTO contract_revisions (id, tenant_id, employment_id, contract_no, kind, revision, parent_contract_id, status, effective_from, effective_to, terms_hash, terms_summary, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10,$11,$12,$13,1)", [id, ctx.tenant.id, parent.employment_id, no, b.kind, rev, parent.id, b.effective_from, b.effective_to ?? null, proposalHash(terms), JSON.stringify(terms), ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "contract.draft_created", object_type: "contract_revision", object_id: id, summary: `Tạo ${b.kind === "appendix" ? "phụ lục" : "hợp đồng"} nháp ${no} kế thừa ${parent.contract_no} (không đổi điều khoản lương đang hiệu lực)`, reason: b.reason });
      });
      const c = (await loadContract(ctx, id, e.id))!;
      return { status: 201, body: { data: view(ctx, c, ctx.today()), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi xem xét nội dung (approval contract): duyệt xong chỉ chuyển "chờ ký". */
  app.post("/api/v1/contract-versions/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-versions/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("contract.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const c = await loadContract(ctx, id, e.id);
      if (!c) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(c.employment_id);
      if (c.status !== "draft") throw new DomainError("CONFLICT", "Chỉ gửi xem xét bản nháp");
      if (Number(c.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Bản nháp đã thay đổi", { currentVersion: Number(c.version) });
      const pending = await ctx.q("SELECT id FROM approval_requests WHERE kind = 'contract' AND subject_id = $1 AND state = 'pending'", [id]);
      if (pending.length) throw new DomainError("CONFLICT", "Bản nháp đang chờ xem xét");
      const emp = (await ctx.q<{ employee_code: string }>("SELECT employee_code FROM employments WHERE id = $1", [c.employment_id]))[0];
      await ctx.tx(async (q) => {
        const g = await q.query("UPDATE contract_revisions SET version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, b.expected_version]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp đã thay đổi");
        const v = Number(g.rows[0].version);
        await createApproval(ctx, q, { kind: "contract", subject_type: "contract_revision", subject_id: id, subject_version: v, subject_hash: contractHash({ ...c, version: v }), title: `${c.kind === "appendix" ? "Phụ lục" : "Hợp đồng"} ${c.contract_no} (${emp.employee_code}) từ ${vnDate(c.effective_from)}`, summary: c.terms_summary?.note ?? null, requested_for_employment_id: c.employment_id, assignee_role: "final_approver", due_at: new Date(ctx.now().getTime() + 7 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "contract.submitted", object_type: "contract_revision", object_id: id, summary: `Gửi xem xét ${c.contract_no}` });
      });
      const after = (await loadContract(ctx, id, e.id))!;
      return { status: 200, body: { data: view(ctx, after, ctx.today(), { review: { id: "pending", state: "pending", subject_hash: "" } }), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/contract-versions/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-versions/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("approval.decide");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = zDecision.parse(req.body ?? {});
      const c = await loadContract(ctx, id, e.id);
      if (!c) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(c.employment_id);
      const apr = (await ctx.q<{ id: string }>("SELECT id FROM approval_requests WHERE kind = 'contract' AND subject_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [id]))[0];
      const r = await decideVia(ctx, apr?.id ?? null, b);
      const after = (await loadContract(ctx, id, e.id))!;
      return { status: 200, body: { data: { contract: view(ctx, after, ctx.today()), approval: { id: r.approval.id, state: r.approval.state } }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Trình ký điện tử: chỉ khi connector đã xác minh và có khả năng ký. Chưa cấu hình → 422, hợp đồng giữ nguyên (T021). */
  app.post("/api/v1/signature-jobs", async (req, reply) =>
    withIdempotency(req, reply, "POST /signature-jobs", async () => {
      const ctx = req.ctx;
      ctx.require("contract.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ contract_id: zId }).parse(req.body ?? {});
      const c = await loadContract(ctx, b.contract_id, e.id);
      if (!c) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(c.employment_id);
      const con = await esignConnector(ctx, e.id);
      if (!con.usable) throw new DomainError("CAPABILITY_UNAVAILABLE", con.reason ?? undefined, { context: { connector_id: con.id, connector_status: con.status, verified: con.verified, contract_status: c.status } });
      if (c.status !== "pending_signature") throw new DomainError("CONFLICT", "Chỉ trình ký bản đã duyệt nội dung (chờ ký)");
      return ctx.tx(async (q) => {
        await ctx.audit(q, { action: "contract.signature_requested", object_type: "contract_revision", object_id: c.id, summary: `Yêu cầu gửi ký điện tử ${c.contract_no} qua ${con.provider}` });
        return acceptJob(reply, ctx, q, { queue: "notify", kind: "g1.esign_send", payload: { contract_id: c.id }, dedupe_key: `esign:${c.id}:${c.version}` }, { contract_id: c.id });
      });
    }, { required: true })
  );

  /** Đính kèm: kiểm tra loại tệp, kích thước, quét mã độc (giả lập); tệp nhiễm bị chặn tải. */
  app.post("/api/v1/contract-versions/:id/attachments", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-versions/:id/attachments", async () => {
      const ctx = req.ctx;
      ctx.require("contract.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ name: z.string().trim().min(1).max(200).regex(/^[^/\\]+$/, "Tên tệp không hợp lệ"), mime: z.string().max(100), size_bytes: z.number().int().min(1), checksum: z.string().regex(/^sha256:[a-f0-9]{64}$/, "Checksum sha256 không hợp lệ") }).parse(req.body ?? {});
      if (!ALLOWED_MIME.includes(b.mime)) throw new DomainError("VALIDATION_FAILED", "Chỉ nhận PDF, JPG, PNG", { fieldErrors: { mime: "Loại tệp không hỗ trợ" } });
      if (b.size_bytes > 10 * 1024 * 1024) throw new DomainError("VALIDATION_FAILED", "Tệp vượt 10 MB", { fieldErrors: { size_bytes: "Tối đa 10 MB" } });
      const c = await loadContract(ctx, id, e.id);
      if (!c) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(c.employment_id);
      const scan = /eicar|virus/i.test(b.name) ? "infected" : "clean";
      const fid = newId("file");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO files (id, tenant_id, legal_entity_id, owner_type, owner_id, name, mime, size_bytes, checksum, classification, retention_policy, storage_key, scan_status, encrypted, created_by, created_at) VALUES ($1,$2,$3,'contract_revision',$4,$5,$6,$7,$8,'restricted','hr_contract_10y',$9,$10,true,$11,$12)", [fid, ctx.tenant.id, e.id, id, b.name, b.mime, b.size_bytes, b.checksum, `demo/contracts/${fid}`, scan, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "contract.attachment_added", object_type: "contract_revision", object_id: id, summary: `Đính kèm tệp (${b.mime}, ${b.size_bytes} byte), quét: ${scan}` });
      });
      return { status: 201, body: { data: { id: fid, name: b.name, mime: b.mime, size_bytes: b.size_bytes, scan_status: scan, classification: "restricted", blocked: scan !== "clean" }, meta: ctx.meta({ warnings: scan !== "clean" ? ["Tệp không qua quét mã độc; đã chặn tải xuống"] : [] }) } };
    }, { required: true })
  );

  /** URL tải ngắn hạn (5 phút, dùng một lần); quyền kiểm tra lại khi tải. */
  app.post("/api/v1/contract-files/:id/link", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-files/:id/link", async () => {
      const ctx = req.ctx;
      ctx.require("contract.read");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const f = (await ctx.q<{ id: string; owner_id: string; scan_status: string; owner_type: string }>("SELECT id, owner_id, scan_status, owner_type FROM files WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!f || f.owner_type !== "contract_revision") throw new DomainError("NOT_FOUND");
      const c = await loadContract(ctx, f.owner_id, e.id);
      if (!c) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(c.employment_id);
      if (f.scan_status !== "clean") throw new DomainError("CONFLICT", "Tệp chưa qua quét mã độc hoặc bị nhiễm; không cấp đường dẫn tải");
      const token = newId("sgn");
      const expires = new Date(ctx.now().getTime() + 5 * 60_000).toISOString();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO signed_urls (id, tenant_id, file_id, created_by, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,'contract_download',$5,$6)", [token, ctx.tenant.id, id, ctx.user.id, expires, ctx.nowIso()]);
        await ctx.audit(q, { action: "file.link_issued", object_type: "file", object_id: id, summary: "Cấp URL tải ngắn hạn tệp hợp đồng (5 phút, một lần)" });
      });
      return { status: 201, body: { data: { url: `/api/v1/contract-files/download?token=${token}`, expires_at: expires }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/contract-files/download", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.read");
    const e = ctx.requireEntity();
    const { token } = z.object({ token: z.string().max(80) }).parse(req.query ?? {});
    const s = (await ctx.q<{ id: string; file_id: string; created_by: string; expires_at: string; used_at: string | null }>("SELECT id, file_id, created_by, expires_at, used_at FROM signed_urls WHERE id = $1", [token]))[0];
    if (!s || s.created_by !== ctx.user.id) throw new DomainError("NOT_FOUND");
    if (s.used_at || new Date(s.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("CONFLICT", "Đường dẫn đã hết hạn hoặc đã dùng; tạo đường dẫn mới");
    const f = (await ctx.q<{ id: string; owner_id: string; name: string; mime: string; checksum: string }>("SELECT id, owner_id, name, mime, checksum FROM files WHERE id = $1 AND legal_entity_id = $2", [s.file_id, e.id]))[0];
    if (!f) throw new DomainError("NOT_FOUND");
    const c = await loadContract(ctx, f.owner_id, e.id);
    if (!c) throw new DomainError("NOT_FOUND");
    await ctx.assertEmploymentVisible(c.employment_id);
    await ctx.tx(async (q) => {
      await q.query("UPDATE signed_urls SET used_at = $2 WHERE id = $1", [token, ctx.nowIso()]);
      await ctx.audit(q, { action: "file.downloaded", object_type: "file", object_id: f.id, summary: "Tải tệp hợp đồng qua URL ngắn hạn" });
    });
    return reply.header("content-type", "text/plain; charset=utf-8").header("content-disposition", `attachment; filename="${f.id}.txt"`).send(`Tệp minh hoạ (môi trường demo không lưu nội dung thật).\nTên: ${f.name}\nLoại: ${f.mime}\nChecksum: ${f.checksum}\n`);
  });
}
