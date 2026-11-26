/**
 * G1 · Hồ sơ đăng ký hợp tác (M03) và thẩm định (M04). Đặc tả mục 3, 15, 16; AC04, AC05.
 * - POST /partner-applications (ApplicationCreate) → 201 Draft, KHÔNG tự Active; bản nháp được thiếu trường.
 * - PUT /partner-applications/:id (expected_revision) → revision mới bất biến (application_revisions + hash).
 * - POST /partner-applications/:id/submit → thiếu chấp thuận/trường bắt buộc: 422 rõ từng trường, vẫn Draft.
 * - GET /applications, GET /applications/:id (bằng chứng, tín hiệu trùng chỉ để xem xét).
 * - POST /applications/:id/decisions (ApplicationDecision) → revision cũ: 409 APPROVAL_STALE; hồ sơ nhạy cảm: người lập không tự duyệt;
 *   approve → đối tác Pending + membership Pending (chưa Active).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as E from "@taki/contracts";
import { DomainError, zId } from "@taki/contracts";
import { assertTransition, canTransition, fold, newId } from "@taki/domain";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import { nextCode } from "../../lib/codes";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import {
  APPLICATION_COLUMNS,
  EMPTY_NAME,
  type ApplicationRow,
  activeAgreementFor,
  applyApproval,
  assertSubmittable,
  contactToRef,
  duplicateSignals,
  isSensitive,
  missingForSubmit,
  portalMembersOf,
  snapshotHash,
  snapshotOf,
  staffWithRole
} from "../../lib/g1-applications";

const zPartnerType = z.enum(["company", "collaborator", "affiliate"]);
const zText = (max: number) => z.string().trim().max(max);

/** ApplicationCreate (api_contract) + trường form M03. Bản nháp cho phép thiếu: kiểm đủ khi gửi thẩm định. */
const appFields = {
  kind: z.enum(["individual", "company"]).optional(),
  partner_type: zPartnerType.optional(),
  applicant_name: zText(160).nullable().optional(),
  contact_ref: zText(160).nullable().optional(),
  channel: zText(200).nullable().optional(),
  channels: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  purpose: zText(2000).nullable().optional(),
  program_id: zId.nullable().optional(),
  reviewer_member_id: zId.nullable().optional(),
  consent: z.boolean().optional(),
  consent_ref: zText(160).nullable().optional()
};
export const zApplicationCreate = z.strictObject(appFields);
export const zApplicationUpdate = z.strictObject({ ...appFields, expected_revision: z.number().int().min(1) });
export const zApplicationSubmit = z.strictObject({ expected_revision: z.number().int().min(1) });
export const zApplicationDecision = z.strictObject({
  decision: z.enum(["approve", "reject", "request_info"]),
  expected_revision: z.number().int().min(0),
  reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000)
});

const DECISION_TARGET = { approve: "approved", reject: "rejected", request_info: "needs_info" } as const;
const DECISION_LABEL = { approve: "Duyệt hồ sơ", reject: "Từ chối", request_info: "Yêu cầu bổ sung" } as const;

export async function loadApplication(ctx: Ctx, idOrCode: string): Promise<ApplicationRow> {
  const row = (await ctx.q<ApplicationRow>(`SELECT ${APPLICATION_COLUMNS} FROM partner_applications WHERE id = $1 OR code = $1`, [idOrCode]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

export async function resolveProgram(ctx: Ctx, idOrCode: string | null | undefined): Promise<{ id: string; code: string; name: string; state: string } | null> {
  if (!idOrCode) return null;
  const p = (await ctx.q<{ id: string; code: string; name: string; state: string }>("SELECT id, code, name, state FROM programs WHERE id = $1 OR code = $1", [idOrCode]))[0];
  if (!p) throw new DomainError("VALIDATION_FAILED", "Chương trình không tồn tại", { fieldErrors: { program_id: "Chọn chương trình trong danh sách" } });
  if (p.state === "ended") throw new DomainError("VALIDATION_FAILED", "Chương trình đã kết thúc", { fieldErrors: { program_id: "Chương trình đã kết thúc, không nhận hồ sơ mới" } });
  return p;
}

async function approverRoles(ctx: Ctx): Promise<{ roles: string[]; sensitive_only: boolean; separate: boolean }> {
  const p = (await ctx.q<{ approver_roles: string[]; sensitive_only: boolean; require_separate_maker: boolean }>("SELECT approver_roles, sensitive_only, require_separate_maker FROM approval_policies WHERE object_type = 'application'"))[0];
  return { roles: p?.approver_roles ?? ["channel_manager"], sensitive_only: p?.sensitive_only ?? true, separate: p?.require_separate_maker ?? true };
}

async function resolveReviewer(ctx: Ctx, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const pol = await approverRoles(ctx);
  const ok = await ctx.q("SELECT 1 FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.id = $1 AND m.kind = 'employee' AND m.status = 'active' AND ms.status = 'active' AND ms.roles && $2::text[]", [id, pol.roles]);
  if (!ok.length) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không có vai trò thẩm định hồ sơ", { fieldErrors: { reviewer_member_id: "Chọn người có vai trò quản lý kênh đối tác" } });
  return id;
}

/** Người đã lập hoặc sửa nội dung hồ sơ (maker): tác giả + mọi người tạo revision. */
async function makersOf(ctx: Ctx, a: ApplicationRow): Promise<Set<string>> {
  const rows = await ctx.q<{ actor_id: string }>("SELECT DISTINCT actor_id FROM application_revisions WHERE application_id = $1", [a.id]);
  const s = new Set(rows.map((r) => r.actor_id));
  if (a.author_member_id) s.add(a.author_member_id);
  return s;
}

/** Quyết định được phép cho người xem + lý do khoá từng nút (hiển thị disabledReason ở M04). */
export async function decisionOptions(ctx: Ctx, a: ApplicationRow): Promise<Record<"approve" | "reject" | "request_info", string | null>> {
  const out: Record<"approve" | "reject" | "request_info", string | null> = { approve: null, reject: null, request_info: null };
  const pol = await approverRoles(ctx);
  const roleOk = ctx.has("application.review") && ctx.roles.some((r) => pol.roles.includes(r));
  const makers = await makersOf(ctx, a);
  const selfBlocked = pol.separate && (!pol.sensitive_only || a.sensitive) && makers.has(ctx.member.id);
  for (const d of ["approve", "reject", "request_info"] as const) {
    if (!roleOk) out[d] = "Bạn không thuộc vai trò được thẩm định hồ sơ";
    else if (!canTransition("application", a.state, DECISION_TARGET[d])) out[d] = a.state === "needs_info" ? "Hồ sơ đang chờ người gửi bổ sung; chỉ có thể từ chối" : `Hồ sơ đang ở trạng thái ${E.APPLICATION_STATE[a.state]?.label ?? a.state}`;
    else if (selfBlocked) out[d] = "Hồ sơ nhạy cảm: người lập hoặc sửa hồ sơ không tự quyết định";
  }
  return out;
}

async function presentApplication(ctx: Ctx, a: ApplicationRow, opts: { detail?: boolean } = {}) {
  const program = a.program_id ? (await ctx.q<{ id: string; code: string; name: string; state: string }>("SELECT id, code, name, state FROM programs WHERE id = $1", [a.program_id]))[0] ?? null : null;
  const partner = a.partner_id ? (await ctx.q<{ id: string; code: string; name: string; status: string }>("SELECT id, code, name, status FROM partners WHERE id = $1", [a.partner_id]))[0] ?? null : null;
  const people = await membersLite(ctx, [a.author_member_id, a.reviewer_member_id]);
  const base = {
    id: a.id,
    code: a.code,
    kind: a.kind,
    partner_type: a.partner_type,
    partner_type_label: E.PARTNER_KIND[a.partner_type]?.label ?? a.partner_type,
    applicant_name: a.applicant_name || null,
    contact_masked: a.contact_masked,
    has_contact: Boolean(a.contact_ref),
    channel: a.channel,
    channels: a.channels ?? [],
    purpose: a.purpose,
    program,
    consent: Boolean(a.consent_ref),
    consent_at: iso(a.consent_at),
    state: a.state,
    state_label: E.APPLICATION_STATE[a.state]?.label ?? a.state,
    state_tone: E.APPLICATION_STATE[a.state]?.tone ?? "neutral",
    revision: a.revision,
    sensitive: a.sensitive,
    source: a.source,
    source_label: a.source === "portal" ? "Cổng đối tác" : a.source === "public" ? "Trang tuyển đối tác" : "Nhân viên lập",
    author: a.author_member_id ? lite(people, a.author_member_id) : null,
    /** Người đề nghị: nhân viên lập, đối tác (cổng) hoặc ứng viên (trang công khai). */
    requester_label: a.source === "staff" ? (lite(people, a.author_member_id)?.display_name ?? "Nhân viên") : partner ? `${partner.code} · ${partner.name}` : a.applicant_name || "Ứng viên",
    reviewer: lite(people, a.reviewer_member_id),
    decision: a.decision,
    decision_reason: a.decision_reason,
    decided_at: iso(a.decided_at),
    info_request: a.info_request,
    partner,
    created_at: iso(a.created_at),
    updated_at: iso(a.updated_at),
    version: a.version
  };
  if (!opts.detail) return base;
  const revisions = (await ctx.q<{ revision: number; content_hash: string; actor_id: string; created_at: Date; snapshot: Record<string, unknown> }>("SELECT revision, content_hash, actor_id, created_at, snapshot FROM application_revisions WHERE application_id = $1 ORDER BY revision DESC", [a.id]));
  const actors = await membersLite(ctx, revisions.map((r) => r.actor_id));
  const current = revisions.find((r) => r.revision === a.revision) ?? null;
  // Điều khoản chương trình: bằng chứng chấp thuận của đối tác (nếu đã là đối tác); ứng viên mới chưa có
  let terms: { label: string; ok: boolean; detail: string };
  const agr = a.program_id ? (await ctx.q<{ code: string; version: number; content_hash: string }>("SELECT code, version, content_hash FROM agreements WHERE program_id = $1 AND state = 'active' ORDER BY version DESC LIMIT 1", [a.program_id]))[0] : null;
  if (!agr) terms = { label: "Điều khoản chương trình", ok: false, detail: "Chương trình chưa có thoả thuận hiệu lực" };
  else {
    const acc = a.partner_id ? (await ctx.q<{ agreement_version: number; accepted_at: Date }>("SELECT agreement_version, accepted_at FROM agreement_acceptances WHERE partner_id = $1 AND agreement_code = $2 ORDER BY agreement_version DESC LIMIT 1", [a.partner_id, agr.code]))[0] : null;
    terms = acc && acc.agreement_version >= agr.version ? { label: "Điều khoản chương trình", ok: true, detail: `Đã chấp thuận ${agr.code} v${acc.agreement_version}` } : { label: "Điều khoản chương trình", ok: false, detail: `Chưa có bằng chứng chấp thuận ${agr.code} v${agr.version} (chấp thuận sau khi duyệt, trước khi kích hoạt)` };
  }
  const signals = a.duplicate_signals ?? [];
  const checked = a.state !== "draft" || signals.length > 0;
  const checks = [
    { key: "channel", label: "Thông tin kênh đã khai báo", ok: false, detail: a.channel ? `${a.channel} · Cần xác minh quyền quản lý kênh` : "Chưa khai báo kênh hoạt động" },
    terms,
    { key: "duplicates", label: "Kết quả kiểm tra trùng", ok: checked && signals.length === 0, detail: !checked ? "Chưa có kết luận" : signals.length ? `${signals.length} tín hiệu cần xem xét (không tự gộp chủ thể)` : "Không phát hiện tín hiệu trùng" }
  ];
  const history = (await ctx.q<{ action: string; actor_name: string | null; summary: string; reason: string | null; outcome: string; occurred_at: Date }>("SELECT action, actor_name, summary, reason, outcome, occurred_at FROM audit_events WHERE object_type = 'application' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 30", [a.id])).map((h) => ({ ...h, occurred_at: iso(h.occurred_at) }));
  const membership = a.partner_id && a.program_id ? (await ctx.q<{ id: string; code: string; state: string; agreement_code: string; agreement_version_required: number; agreement_version_accepted: number | null }>("SELECT id, code, state, agreement_code, agreement_version_required, agreement_version_accepted FROM partner_memberships WHERE partner_id = $1 AND program_id = $2 ORDER BY created_at DESC LIMIT 1", [a.partner_id, a.program_id]))[0] ?? null : null;
  return {
    ...base,
    current_hash: current?.content_hash ?? null,
    revisions: revisions.map((r) => ({ revision: r.revision, content_hash: r.content_hash, actor: lite(actors, r.actor_id) ?? { id: r.actor_id, display_name: r.actor_id.startsWith("public:") ? "Ứng viên (trang công khai)" : r.actor_id, full_name: r.actor_id }, created_at: iso(r.created_at), snapshot: r.snapshot })),
    checks,
    duplicate_signals: signals,
    missing: missingForSubmit(a),
    allowed_decisions: await decisionOptions(ctx, a),
    can_edit: a.source === "staff" && ["draft", "submitted", "needs_info"].includes(a.state) && ctx.has("application.create"),
    can_submit: a.source === "staff" && canTransition("application", a.state, "submitted") && ctx.has("application.create"),
    membership: membership ? { ...membership, state_label: E.MEMBERSHIP_STATE[membership.state]?.label ?? membership.state } : null,
    history
  };
}

/** Áp dữ liệu form vào bản ghi (chỉ trường được gửi; undefined = giữ nguyên, null = xoá). */
async function mergeFields(ctx: Ctx, base: Partial<ApplicationRow>, b: z.infer<typeof zApplicationCreate>, code: string, opts: { portal?: boolean } = {}): Promise<Partial<ApplicationRow>> {
  const next: Partial<ApplicationRow> = { ...base };
  if (b.partner_type !== undefined) next.partner_type = b.partner_type;
  if (b.kind !== undefined) next.kind = b.kind;
  else if (b.partner_type !== undefined) next.kind = b.partner_type === "company" ? "company" : "individual";
  if (b.applicant_name !== undefined) next.applicant_name = b.applicant_name ?? EMPTY_NAME;
  if (b.contact_ref !== undefined) {
    if (b.contact_ref) {
      const c = contactToRef(b.contact_ref);
      next.contact_ref = c.ref;
      next.contact_masked = c.masked;
    } else {
      next.contact_ref = null;
      next.contact_masked = null;
    }
  }
  if (b.channel !== undefined) next.channel = b.channel || null;
  if (b.channels !== undefined) next.channels = b.channels;
  if (b.purpose !== undefined) next.purpose = b.purpose || null;
  if (b.program_id !== undefined) next.program_id = (await resolveProgram(ctx, b.program_id))?.id ?? null;
  if (!opts.portal && b.reviewer_member_id !== undefined) next.reviewer_member_id = await resolveReviewer(ctx, b.reviewer_member_id);
  const consentGiven = b.consent === true || Boolean(b.consent_ref);
  if (b.consent === false || (b.consent === undefined && b.consent_ref === null)) {
    next.consent_ref = null;
    next.consent_at = null;
  } else if (consentGiven && !next.consent_ref) {
    // Bằng chứng chấp thuận: ai, lúc nào, qua kênh nào (không chứa PII)
    next.consent_ref = b.consent_ref || `CONSENT-${code}-${ctx.actorKind === "partner" ? "cong-doi-tac" : "nhan-vien"}-${ctx.nowIso()}`;
    next.consent_at = ctx.nowIso();
  }
  next.sensitive = isSensitive({ kind: next.kind ?? "individual", partner_type: next.partner_type ?? "collaborator" });
  return next;
}

export async function createApplication(ctx: Ctx, b: z.infer<typeof zApplicationCreate>, opts: { source: "staff" | "portal"; partnerId?: string | null; applicantName?: string | null }) {
  const now = ctx.nowIso();
  const draftCode = "AP-?";
  const fields = await mergeFields(ctx, { kind: "individual", partner_type: "collaborator", applicant_name: opts.applicantName ?? EMPTY_NAME, channels: [], contact_ref: null, contact_masked: null, channel: null, purpose: null, program_id: null, consent_ref: null, consent_at: null, reviewer_member_id: null }, b, draftCode, { portal: opts.source === "portal" });
  const id = newId("app");
  return ctx.tx(async (q) => {
    const code = await nextCode(q, ctx.tenant.id, "AP");
    if (fields.consent_ref?.startsWith("CONSENT-AP-?")) fields.consent_ref = fields.consent_ref.replace("AP-?", code);
    const row = { ...fields, id, code } as ApplicationRow;
    const snap = snapshotOf(row);
    const hash = snapshotHash(row);
    await q.query(
      `INSERT INTO partner_applications (id, tenant_id, code, kind, partner_type, applicant_name, contact_ref, contact_masked, channel, channels, purpose, program_id, consent_ref, consent_at, state, revision, sensitive, source, author_member_id, reviewer_member_id, decision, decision_reason, decided_at, duplicate_signals, info_request, partner_id, created_at, updated_at, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',1,$15,$16,$17,$18,NULL,NULL,NULL,'[]'::jsonb,NULL,$19,$20,$20,1)`,
      [id, ctx.tenant.id, code, row.kind, row.partner_type, row.applicant_name ?? EMPTY_NAME, row.contact_ref, row.contact_masked, row.channel, row.channels ?? [], row.purpose, row.program_id, row.consent_ref, row.consent_at, row.sensitive, opts.source, ctx.member.id, row.reviewer_member_id, opts.partnerId ?? null, now]
    );
    await q.query("INSERT INTO application_revisions (id, tenant_id, application_id, revision, snapshot, content_hash, actor_id, created_at) VALUES ($1,$2,$3,1,$4,$5,$6,$7)", [newId("aprv"), ctx.tenant.id, id, JSON.stringify(snap), hash, ctx.member.id, now]);
    await ctx.audit(q, { action: "application.created", object_type: "application", object_id: id, summary: `Lưu bản nháp hồ sơ ${code} (revision 1)`, after: { state: "draft", revision: 1, hash, source: opts.source } });
    await ctx.outbox(q, { aggregate_type: "application", aggregate_id: id, aggregate_version: 1, type: "ApplicationDrafted", payload: { id, code, revision: 1, version: 1 } });
    ctx.emit({ to: "tenant", type: "application.updated", data: { id } });
    return { id, code, revision: 1, hash };
  });
}

/** Sửa hồ sơ → revision mới (bất biến). Không đổi nội dung → giữ revision. Quyết định trên revision cũ sẽ 409 (AC05). */
export async function updateApplication(ctx: Ctx, a: ApplicationRow, b: z.infer<typeof zApplicationUpdate>, opts: { portal?: boolean } = {}) {
  if (!["draft", "submitted", "needs_info"].includes(a.state)) throw new DomainError("CONFLICT", `Hồ sơ ${a.code} đã ${E.APPLICATION_STATE[a.state]?.label ?? a.state}; không sửa được`);
  if (b.expected_revision !== a.revision) throw new DomainError("VERSION_CONFLICT", `Hồ sơ đã có revision ${a.revision} (bạn đang sửa từ revision ${b.expected_revision}). Tải lại trước khi lưu.`, { currentVersion: a.revision, context: { current_revision: a.revision } });
  const { expected_revision: _e, ...fields } = b;
  const next = { ...a, ...(await mergeFields(ctx, a, fields, a.code, opts)) } as ApplicationRow;
  const oldHash = snapshotHash(a);
  const newHash = snapshotHash(next);
  if (oldHash === newHash) return { id: a.id, code: a.code, revision: a.revision, hash: oldHash, changed: false };
  const now = ctx.nowIso();
  return ctx.tx(async (q) => {
    const rev = a.revision + 1;
    const r = await q.query("UPDATE partner_applications SET kind = $3, partner_type = $4, applicant_name = $5, contact_ref = $6, contact_masked = $7, channel = $8, channels = $9, purpose = $10, program_id = $11, consent_ref = $12, consent_at = $13, sensitive = $14, reviewer_member_id = $15, revision = $16, updated_at = $17, version = version + 1 WHERE id = $1 AND revision = $2 RETURNING id", [a.id, a.revision, next.kind, next.partner_type, next.applicant_name ?? EMPTY_NAME, next.contact_ref, next.contact_masked, next.channel, next.channels ?? [], next.purpose, next.program_id, next.consent_ref, next.consent_at, next.sensitive, next.reviewer_member_id, rev, now]);
    if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa được sửa ở nơi khác. Tải lại trước khi lưu.");
    await q.query("INSERT INTO application_revisions (id, tenant_id, application_id, revision, snapshot, content_hash, actor_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("aprv"), ctx.tenant.id, a.id, rev, JSON.stringify(snapshotOf(next)), newHash, ctx.member.id, now]);
    await ctx.audit(q, { action: "application.revised", object_type: "application", object_id: a.id, summary: `Sửa hồ sơ ${a.code}: revision ${a.revision} → ${rev}${a.state === "submitted" ? " (quyết định trên revision cũ sẽ bị từ chối)" : ""}`, before: { revision: a.revision, hash: oldHash }, after: { revision: rev, hash: newHash } });
    await ctx.outbox(q, { aggregate_type: "application", aggregate_id: a.id, aggregate_version: a.version + 1, type: "ApplicationRevised", payload: { id: a.id, revision: rev, version: a.version + 1 } });
    if (a.state === "submitted" && a.reviewer_member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [a.reviewer_member_id], category: "application", kind: "application.revised", title: `Hồ sơ ${a.code} có revision ${rev}: tải lại trước khi quyết định`, link: `/applications/${a.code}`, object_type: "application", object_id: a.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `application.revised:${a.id}:${rev}` });
    ctx.emit({ to: "tenant", type: "application.updated", data: { id: a.id } });
    return { id: a.id, code: a.code, revision: rev, hash: newHash, changed: true };
  });
}

/** Gửi thẩm định: kiểm đủ trường + chấp thuận (AC04), tính tín hiệu trùng, Draft/NeedsInfo → Submitted. */
export async function submitApplication(ctx: Ctx, a: ApplicationRow, expectedRevision: number) {
  if (expectedRevision !== a.revision) throw new DomainError("VERSION_CONFLICT", `Hồ sơ đã có revision ${a.revision}. Tải lại trước khi gửi.`, { currentVersion: a.revision, context: { current_revision: a.revision } });
  assertSubmittable(a);
  assertTransition("application", a.state, "submitted");
  if (a.program_id) {
    const p = (await ctx.q<{ state: string }>("SELECT state FROM programs WHERE id = $1", [a.program_id]))[0];
    if (p?.state === "ended") throw new DomainError("GATE_FAILED", "Chương trình đã kết thúc, không nhận hồ sơ");
  }
  const reviewers = a.reviewer_member_id ? [a.reviewer_member_id] : null;
  const now = ctx.nowIso();
  return ctx.tx(async (q) => {
    const signals = await duplicateSignals(q, a);
    const r = await q.query("UPDATE partner_applications SET state = 'submitted', duplicate_signals = $3, info_request = NULL, updated_at = $4, version = version + 1 WHERE id = $1 AND revision = $2 AND state = $5 RETURNING version", [a.id, a.revision, JSON.stringify(signals), now, a.state]);
    if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa thay đổi. Tải lại trước khi gửi.");
    await ctx.audit(q, { action: "application.submitted", object_type: "application", object_id: a.id, summary: `Gửi thẩm định hồ sơ ${a.code} (revision ${a.revision})`, before: { state: a.state }, after: { state: "submitted", revision: a.revision, duplicate_signals: signals.length } });
    await ctx.outbox(q, { aggregate_type: "application", aggregate_id: a.id, aggregate_version: a.version + 1, type: "ApplicationSubmitted", payload: { id: a.id, revision: a.revision, version: a.version + 1 } });
    const to = reviewers ?? (await staffWithRole(q, "channel_manager"));
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: to, category: "application", kind: "application.submitted", title: `Hồ sơ ${a.code} chờ thẩm định (revision ${a.revision})`, link: `/applications/${a.code}`, object_type: "application", object_id: a.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `application.submitted:${a.id}:${a.revision}` });
    ctx.emit({ to: "tenant", type: "application.updated", data: { id: a.id } });
    ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
    return { id: a.id, code: a.code, state: "submitted", revision: a.revision, duplicate_signals: signals };
  });
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ lập hồ sơ (M03)
  app.post("/api/v1/partner-applications", async (req, reply) =>
    withIdempotency(req, reply, "POST /partner-applications", async () => {
      const ctx = req.ctx;
      ctx.require("application.create");
      const body = zApplicationCreate.parse(req.body ?? {});
      const r = await createApplication(ctx, body, { source: "staff" });
      const a = await loadApplication(ctx, r.id);
      return { status: 201, body: { data: { id: a.id, code: a.code, state: a.state, revision: a.revision, as_of: ctx.nowIso(), correlation_id: ctx.traceId, application: await presentApplication(ctx, a, { detail: true }) }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.put("/api/v1/partner-applications/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /partner-applications/:id", async () => {
      const ctx = req.ctx;
      ctx.require("application.create");
      const body = zApplicationUpdate.parse(req.body ?? {});
      const a = await loadApplication(ctx, (req.params as { id: string }).id);
      if (a.source !== "staff") throw new DomainError("SCOPE_DENIED", "Hồ sơ do ứng viên hoặc đối tác gửi; chỉ người gửi sửa được nội dung");
      const r = await updateApplication(ctx, a, body);
      const after = await loadApplication(ctx, a.id);
      return { status: 200, body: { data: { id: after.id, code: after.code, state: after.state, revision: after.revision, changed: r.changed, as_of: ctx.nowIso(), correlation_id: ctx.traceId, application: await presentApplication(ctx, after, { detail: true }) }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.post("/api/v1/partner-applications/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /partner-applications/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("application.create");
      const body = zApplicationSubmit.parse(req.body ?? {});
      const a = await loadApplication(ctx, (req.params as { id: string }).id);
      if (a.source !== "staff") throw new DomainError("SCOPE_DENIED", "Hồ sơ do ứng viên hoặc đối tác gửi; người gửi tự gửi lại");
      const r = await submitApplication(ctx, a, body.expected_revision);
      return { status: 200, body: { data: { ...r, as_of: ctx.nowIso(), correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ hàng chờ + chi tiết (M04)
  app.get("/api/v1/applications", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("application.review", "application.create");
    const qy = z.object({ state: z.string().max(40).optional(), program: z.string().max(40).optional(), q: z.string().max(100).optional(), source: z.enum(["staff", "portal", "public"]).optional(), sort: z.string().max(40).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const where: string[] = ["TRUE"];
    if (qy.state && qy.state !== "all") {
      params.push(qy.state.split(",").filter((s) => s in E.APPLICATION_STATE));
      where.push(`a.state = ANY($${params.length})`);
    }
    if (qy.program) {
      params.push(qy.program);
      where.push(`(p.code = $${params.length} OR p.id = $${params.length})`);
    }
    if (qy.source) {
      params.push(qy.source);
      where.push(`a.source = $${params.length}`);
    }
    const rows = await ctx.q<ApplicationRow & { program_code: string | null; program_name: string | null; partner_code: string | null }>(`SELECT ${APPLICATION_COLUMNS.split(", ").map((c) => `a.${c}`).join(", ")}, p.code AS program_code, p.name AS program_name, pt.code AS partner_code FROM partner_applications a LEFT JOIN programs p ON p.id = a.program_id LEFT JOIN partners pt ON pt.id = a.partner_id WHERE ${where.join(" AND ")}`, params);
    const term = qy.q?.trim() ? fold(qy.q) : null;
    const filtered = term ? rows.filter((r) => fold(`${r.code} ${r.applicant_name} ${r.channel ?? ""} ${r.partner_code ?? ""}`).includes(term)) : rows;
    const people = await membersLite(ctx, filtered.flatMap((r) => [r.author_member_id, r.reviewer_member_id]));
    const items = filtered.map((r) => ({
      id: r.id,
      code: r.code,
      applicant_name: r.applicant_name || null,
      partner_code: r.partner_code,
      partner_type: r.partner_type,
      partner_type_label: E.PARTNER_KIND[r.partner_type]?.label ?? r.partner_type,
      channel: r.channel,
      program_code: r.program_code,
      program_name: r.program_name,
      state: r.state,
      state_label: E.APPLICATION_STATE[r.state]?.label ?? r.state,
      state_tone: E.APPLICATION_STATE[r.state]?.tone ?? "neutral",
      revision: r.revision,
      sensitive: r.sensitive,
      source: r.source,
      consent: Boolean(r.consent_ref),
      author: lite(people, r.author_member_id),
      reviewer: lite(people, r.reviewer_member_id),
      updated_at: iso(r.updated_at)
    }));
    const s = pickSort(qy.sort, ["updated_at", "code", "state", "revision"] as const, "updated_at", "desc");
    const sorted = sortRows(items, s.key, s.dir);
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.state] = (counts[r.state] ?? 0) + 1;
    const { items: pageItems, page } = pageOf(sorted, qy.cursor, qy.limit ?? 50, `apps:${qy.state ?? ""}:${qy.program ?? ""}:${qy.q ?? ""}:${qy.source ?? ""}:${s.key}:${s.dir}`);
    return sendOk(reply, { items: pageItems, counts, total_in_scope: rows.length }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  app.get("/api/v1/applications/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("application.review", "application.create");
    const a = await loadApplication(ctx, (req.params as { id: string }).id);
    return sendOk(reply, await presentApplication(ctx, a, { detail: true }), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  // ------------------------------------------------------------------ quyết định thẩm định (ApplicationDecision)
  app.post("/api/v1/applications/:id/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /applications/:id/decisions", async () => {
      const ctx = req.ctx;
      ctx.require("application.review");
      const body = zApplicationDecision.parse(req.body ?? {});
      const a = await loadApplication(ctx, (req.params as { id: string }).id);
      const pol = await approverRoles(ctx);
      if (!ctx.roles.some((r) => pol.roles.includes(r))) throw new DomainError("SCOPE_DENIED", "Bạn không thuộc vai trò được thẩm định hồ sơ");
      // Duyệt đúng revision: tác giả đã sửa sau khi reviewer mở → 409, yêu cầu xem lại (AC05)
      if (body.expected_revision !== a.revision) {
        await ctx.tx((q) => ctx.audit(q, { action: "application.decision_stale", object_type: "application", object_id: a.id, summary: `Quyết định trên revision ${body.expected_revision} bị từ chối: hồ sơ đã có revision ${a.revision}`, outcome: "denied" }));
        throw new DomainError("APPROVAL_STALE", `Hồ sơ ${a.code} đã có revision ${a.revision}; bạn đang xem revision ${body.expected_revision}. Tải lại và xem bản mới trước khi quyết định.`, { currentVersion: a.revision, context: { current_revision: a.revision, your_revision: body.expected_revision } });
      }
      const makers = await makersOf(ctx, a);
      if (pol.separate && (!pol.sensitive_only || a.sensitive) && makers.has(ctx.member.id)) {
        await ctx.tx((q) => ctx.audit(q, { action: "application.self_review_denied", object_type: "application", object_id: a.id, summary: `Người lập/sửa hồ sơ nhạy cảm ${a.code} tự quyết định bị chặn`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", "Hồ sơ nhạy cảm: người lập hoặc sửa hồ sơ không được tự quyết định. Chuyển cho người thẩm định khác.");
      }
      const target = DECISION_TARGET[body.decision];
      assertTransition("application", a.state, target);
      const now = ctx.nowIso();
      const authorIsStaff = a.source === "staff" && a.author_member_id ? [a.author_member_id] : [];
      const result = await ctx.tx(async (q) => {
        const cur = (await q.query<ApplicationRow>(`SELECT ${APPLICATION_COLUMNS} FROM partner_applications WHERE id = $1 FOR UPDATE`, [a.id])).rows[0];
        if (cur.revision !== body.expected_revision) throw new DomainError("APPROVAL_STALE", `Hồ sơ đã có revision ${cur.revision}. Tải lại trước khi quyết định.`, { currentVersion: cur.revision, context: { current_revision: cur.revision } });
        if (cur.state !== a.state) throw new DomainError("ALREADY_DECIDED", "Hồ sơ vừa được xử lý ở nơi khác. Tải lại để xem kết quả.");
        let effects: Awaited<ReturnType<typeof applyApproval>> | null = null;
        if (body.decision === "approve") effects = await applyApproval(q, ctx, cur);
        await q.query("UPDATE partner_applications SET state = $2, decision = $3, decision_reason = $4, decided_at = $5, reviewer_member_id = $6, info_request = $7, partner_id = COALESCE($8, partner_id), updated_at = $5, version = version + 1 WHERE id = $1", [a.id, target, body.decision, body.reason, now, ctx.member.id, body.decision === "request_info" ? body.reason : null, effects?.partner.id ?? null]);
        await ctx.audit(q, { action: `application.${body.decision}`, object_type: "application", object_id: a.id, summary: `${DECISION_LABEL[body.decision]} hồ sơ ${a.code} trên revision ${cur.revision}${effects ? ` · ${effects.partner.code} Chờ kích hoạt${effects.membership ? ` · ${effects.membership.code} ${E.MEMBERSHIP_STATE[effects.membership.state]?.label ?? effects.membership.state}` : ""}` : ""}`, reason: body.reason, before: { state: cur.state, revision: cur.revision }, after: { state: target, revision: cur.revision, partner: effects?.partner.code ?? null, membership: effects?.membership?.code ?? null } });
        await ctx.outbox(q, { aggregate_type: "application", aggregate_id: a.id, aggregate_version: cur.version + 1, type: "ApplicationDecided", payload: { id: a.id, decision: body.decision, revision: cur.revision, partner_id: effects?.partner.id ?? null, version: cur.version + 1 } });
        const partnerMembers = effects ? await portalMembersOf(q, [effects.partner.id]) : cur.partner_id ? await portalMembersOf(q, [cur.partner_id]) : [];
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [...authorIsStaff, ...partnerMembers], category: "application", kind: `application.${body.decision}`, title: `Hồ sơ ${a.code}: ${DECISION_LABEL[body.decision]}`, body: body.decision === "approve" ? "Duyệt hồ sơ chưa kích hoạt hợp tác: cần chấp thuận điều khoản và kích hoạt membership." : null, link: partnerMembers.length ? "/p/join" : `/applications/${a.code}`, object_type: "application", object_id: a.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `application.decided:${a.id}:${cur.revision}` });
        return effects;
      });
      ctx.emit({ to: "tenant", type: "application.updated", data: { id: a.id } });
      ctx.emit({ to: "tenant", type: "badge.changed", data: {} });
      if (result) ctx.emit({ to: "tenant", type: "partner.updated", data: { id: result.partner.id } });
      const after = await loadApplication(ctx, a.id);
      return {
        status: 200,
        body: {
          data: {
            id: after.id,
            state: after.state,
            revision: after.revision,
            as_of: ctx.nowIso(),
            correlation_id: ctx.traceId,
            partner: result?.partner ?? null,
            membership: result?.membership ?? null,
            blockers: result?.blockers ?? [],
            note: body.decision === "approve" ? "Hồ sơ đã duyệt nhưng membership CHƯA hoạt động: cần chấp thuận đúng phiên bản điều khoản rồi kích hoạt." : null
          },
          meta: ctx.meta({ as_of: ctx.nowIso() })
        }
      };
    }, { required: true })
  );

  /** Thoả thuận áp dụng khi duyệt (hiển thị ở M04 trước khi bấm duyệt). */
  app.get("/api/v1/applications/:id/terms", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("application.review", "application.create");
    const a = await loadApplication(ctx, (req.params as { id: string }).id);
    const agr = a.program_id ? await ctx.tx((q) => activeAgreementFor(q, a.program_id!)) : null;
    return sendOk(reply, agr ? { code: agr.code, version: agr.version, title: agr.title, content_hash: agr.content_hash, body: agr.body, effective_from: iso(agr.effective_from) } : null, ctx.meta({ as_of: ctx.nowIso(), ...(agr ? {} : { missing_reasons: { agreement: "Chương trình chưa có thoả thuận hiệu lực" } }) }));
  });
}
