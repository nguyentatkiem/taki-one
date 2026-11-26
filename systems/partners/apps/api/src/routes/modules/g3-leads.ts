/**
 * G3 · Lead giới thiệu (M14) và hồ sơ trùng/tranh chấp lead (M15). Đặc tả mục 6, 17; AC14.
 *  POST /referrals                    nhân viên đăng ký lead thay đối tác (ReferralCreate; consent + bằng chứng bắt buộc; membership dùng được)
 *  GET  /referrals/options            membership dùng được + gợi ý nhu cầu/kênh (form M14)
 *  GET  /leads, GET /leads/:code      danh sách/chi tiết lead trong phạm vi (chi tiết tra trùng chỉ cho lead.review)
 *  POST /leads/:code/decisions        tiếp nhận / từ chối / chuyển kiểm tra (CRM mô phỏng khi chưa kết nối)
 *  GET  /lead-cases, /lead-cases/:code, POST /lead-cases (mở hồ sơ cho dòng chờ xem xét),
 *  POST /lead-cases/:code/assign      phân công người xét độc lập (không giao người đang tranh chấp)
 *  POST /lead-cases/:code/decisions   người xét được phân công ghi quyết định (lý do + revision); không gộp khách vì điện thoại trùng
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zEvidenceRefs, zIsoTime, zReason } from "@taki/contracts";
import { newId } from "@taki/domain";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { canSeePartner } from "../../lib/access";
import { membersLite, lite } from "../../lib/common";
import { nextCode } from "../../lib/codes";
import { withIdempotency } from "../../lib/idempotency";
import { assertMembershipUsable, membershipBlocker, type MembershipRow } from "../../lib/membership";
import { notify } from "../../lib/notify";
import { checkDuplicate, contactHash, createReferral, decideLead, normalizeContact } from "../../lib/g3-lead";
import { applyAttributionDecision, conflictedMembers, decisionContext } from "../../lib/g3-attribution";
import type { ServerDeps } from "../../server";
import { leadScope, leadStateLabel, memberHasPerms, partnerByRef, partnersLite, plite, portalMembersOf, publicResultLabel, readCtx } from "./g3-common";
import type { Ctx } from "../../context";

const DEFAULT_CHANNELS = ["Trao đổi trực tiếp", "Hội thảo khách hàng", "Kênh nội dung cá nhân", "Giới thiệu qua điện thoại", "Khác"];

export const zReferralFields = {
  customer_name: z.string().trim().max(200).optional(),
  contact: z.string().trim().max(200).optional(),
  need: z.string().trim().max(300).optional(),
  channel: z.string().trim().max(120).optional(),
  evidence_ref: z.string().trim().max(200).optional(),
  consent: z.boolean().optional(),
  note: z.string().max(2000).optional()
};

const zStaffReferral = z.strictObject({
  membership_id: z.string().trim().min(1, "Chọn đối tác và chương trình").max(80),
  customer_ref: z.string().trim().max(120).optional(),
  consent_ref: z.string().trim().max(200).optional(),
  occurred_at: zIsoTime.optional(),
  ...zReferralFields
});

/** Kiểm tra trường bắt buộc của lead (dùng chung nhân viên và cổng). Trả lỗi theo trường; thiếu duy nhất consent → CONSENT_REQUIRED. */
export function validateReferralFields(b: { contact?: string; customer_ref?: string; need?: string; channel?: string; evidence_ref?: string; consent?: boolean; consent_ref?: string }, opts: { allowCustomerRef: boolean }) {
  const fe: Record<string, string> = {};
  const contact = b.contact ? normalizeContact(b.contact) : null;
  if (b.contact && !contact) fe.contact = "Liên hệ chưa đúng định dạng (số điện thoại Việt Nam hoặc email)";
  if (!b.contact && !(opts.allowCustomerRef && b.customer_ref)) fe.contact = opts.allowCustomerRef ? "Nhập liên hệ của khách hoặc mã khách CRM" : "Nhập số điện thoại hoặc email của khách";
  if (!b.need || b.need.length < 2) fe.need = "Nhập nhu cầu của khách";
  if (!b.channel || b.channel.length < 2) fe.channel = "Chọn nguồn giới thiệu";
  if (!b.evidence_ref) fe.evidence_ref = "Cần bằng chứng giới thiệu (mã biên bản, ảnh chụp trao đổi...)";
  const consentOk = b.consent === true || Boolean(b.consent_ref);
  if (Object.keys(fe).length) {
    if (!consentOk) fe.consent = "Cần xác nhận thông tin và mục đích xử lý dữ liệu";
    throw new DomainError("VALIDATION_FAILED", "Còn trường chưa hoàn thiện; bản nháp được giữ nguyên", { fieldErrors: fe });
  }
  if (!consentOk) throw new DomainError("CONSENT_REQUIRED", "Cần xác nhận thông tin và mục đích xử lý dữ liệu trước khi gửi", { fieldErrors: { consent: "Bắt buộc" } });
  return { contact };
}

export async function loadMembershipRow(ctx: Ctx, ref: string): Promise<MembershipRow | null> {
  return (await ctx.q<MembershipRow>("SELECT m.id, m.code, m.partner_id, m.program_id, m.state, m.agreement_code, m.agreement_version_required, m.agreement_version_accepted, m.valid_from::text, m.valid_to::text, p.status AS partner_status, m.version FROM partner_memberships m JOIN partners p ON p.id = m.partner_id WHERE m.id = $1 OR m.code = $1", [ref]))[0] ?? null;
}

/** Gợi ý nhu cầu/kênh: từ chương trình và lead đã có (nhãn, không phải số liệu). */
export async function referralSuggestions(ctx: Ctx) {
  const needs = (await ctx.q<{ v: string }>("SELECT DISTINCT need AS v FROM referrals WHERE need IS NOT NULL ORDER BY 1 LIMIT 20")).map((r) => r.v);
  const programs = (await ctx.q<{ name: string }>("SELECT name FROM programs WHERE state = 'active' ORDER BY code")).map((r) => r.name);
  const channels = (await ctx.q<{ v: string }>("SELECT DISTINCT channel AS v FROM referrals WHERE channel IS NOT NULL ORDER BY 1 LIMIT 20")).map((r) => r.v);
  return { need_options: [...new Set([...needs, ...programs])], channel_options: [...new Set([...channels, ...DEFAULT_CHANNELS])] };
}

function leadRow(r: Record<string, any>) {
  return {
    id: r.id,
    code: r.code,
    partner_id: r.partner_id,
    membership_id: r.membership_id,
    customer_code: r.customer_code,
    contact_masked: r.contact_masked ?? null,
    organization: r.organization ?? null,
    need: r.need ?? null,
    channel: r.channel ?? null,
    evidence_ref: r.evidence_ref,
    consent_ref: r.consent_ref,
    state: r.state,
    state_label: leadStateLabel(r.state),
    public_result: r.public_result,
    public_result_label: publicResultLabel(r.public_result),
    crm_lead_ref: r.crm_lead_ref ?? null,
    sales_owner_member_id: r.sales_owner_member_id ?? null,
    duplicate_of: r.duplicate_of ?? null,
    protected_until: iso(r.protected_until),
    occurred_at: iso(r.occurred_at),
    received_at: iso(r.received_at),
    decided_by: r.decided_by ?? null,
    decided_at: iso(r.decided_at),
    decision_reason: r.decision_reason ?? null,
    created_via: r.created_via ?? null,
    created_by: r.created_by ?? null,
    note: r.note ?? null,
    injection_flags: r.injection_flags ?? [],
    version: Number(r.version)
  };
}

async function requireLead(ctx: Ctx, code: string) {
  ctx.require("lead.read");
  const scope = await leadScope(ctx, "r", 2);
  const r = (await ctx.q(`SELECT r.* FROM referrals r WHERE (r.code = $1 OR r.id = $1) AND ${scope.sql}`, [code, ...scope.params]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return r;
}

async function requireCase(ctx: Ctx, code: string) {
  ctx.require("lead.read");
  const c = (await ctx.q("SELECT * FROM lead_cases WHERE code = $1 OR id = $1", [code]))[0];
  if (!c) throw new DomainError("NOT_FOUND");
  const refs = await ctx.q<{ partner_id: string }>("SELECT partner_id FROM referrals WHERE id = ANY($1::text[])", [c.referral_ids ?? []]);
  for (const r of refs) if (!(await canSeePartner(ctx, r.partner_id))) throw new DomainError("NOT_FOUND");
  return c;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------ M14: đăng ký lead (nhân viên thay đối tác)

  app.get("/api/v1/referrals/options", async (req, reply) => {
    const ctx = req.ctx;
    // Cần ghép: thêm quyền lead.create cho vai trò quản lý kênh; tạm chấp nhận lead.review (quản lý kênh) để M14 dùng được
    ctx.requireAny("lead.create", "lead.review");
    const rows = await ctx.q<MembershipRow & { partner_code: string; partner_name: string; partner_kind: string; program_code: string; program_name: string }>(
      "SELECT m.id, m.code, m.partner_id, m.program_id, m.state, m.agreement_code, m.agreement_version_required, m.agreement_version_accepted, m.valid_from::text, m.valid_to::text, p.status AS partner_status, m.version, p.code AS partner_code, p.name AS partner_name, p.kind AS partner_kind, pr.code AS program_code, pr.name AS program_name FROM partner_memberships m JOIN partners p ON p.id = m.partner_id JOIN programs pr ON pr.id = m.program_id ORDER BY p.code, pr.code"
    );
    const visible = [];
    for (const m of rows) if (await canSeePartner(ctx, m.partner_id)) visible.push(m);
    const memberships = visible.map((m) => {
      const b = membershipBlocker(m, ctx.nowIso());
      return { id: m.id, code: m.code, partner: { id: m.partner_id, code: m.partner_code, name: m.partner_name, kind: m.partner_kind }, program: { id: m.program_id, code: m.program_code, name: m.program_name }, state: m.state, usable: !b, blocker: b ? { code: b.code, message: b.message } : null };
    });
    return sendOk(reply, { memberships, ...(await referralSuggestions(ctx)), contact_rule: "Liên hệ chỉ dùng để máy chủ kiểm tra trùng (lưu dạng hash và bản che), không lưu bản gốc" }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/referrals", async (req, reply) =>
    withIdempotency(req, reply, "POST /referrals", async () => {
      const ctx = req.ctx;
      ctx.requireAny("lead.create", "lead.review");
      const body = zStaffReferral.parse(req.body ?? {});
      const m = await loadMembershipRow(ctx, body.membership_id);
      if (!m || !(await canSeePartner(ctx, m.partner_id))) throw new DomainError("NOT_FOUND", "Không tìm thấy membership trong phạm vi của bạn");
      const { contact } = validateReferralFields(body, { allowCustomerRef: true });
      const now = ctx.nowIso();
      const occurredAt = body.occurred_at ? new Date(body.occurred_at).toISOString() : now;
      if (Date.parse(occurredAt) > Date.parse(now) + 60_000) throw new DomainError("VALIDATION_FAILED", "Thời điểm giới thiệu không được ở tương lai", { fieldErrors: { occurred_at: "Không được sau thời điểm hiện tại" } });
      if (Date.parse(occurredAt) < Date.parse(now) - 90 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Thời điểm giới thiệu quá cũ (tối đa 90 ngày)", { fieldErrors: { occurred_at: "Quá 90 ngày" } });
      const created = await ctx.tx(async (q) => {
        await assertMembershipUsable(q, m.id, now, m.partner_id);
        const c = await createReferral(q, { tenantId: ctx.tenant.id, actorId: ctx.member.id, via: "staff", partnerId: m.partner_id, membershipId: m.id, customerRef: body.customer_ref ?? null, contact, customerName: body.customer_name || null, need: body.need!, channel: body.channel!, evidenceRef: body.evidence_ref!, consentRef: body.consent_ref || `CONSENT-STAFF-${newId("cs").slice(-10)}`, note: body.note || null, occurredAt, at: now });
        await ctx.audit(q, { action: "referral.create", object_type: "referral", object_id: c.id, summary: `Đăng ký lead ${c.code} thay đối tác (kết quả ${c.public_result})`, after: { code: c.code, state: c.state, public_result: c.public_result, partner_id: m.partner_id, lead_case: c.lead_case?.code ?? null } });
        await ctx.outbox(q, { aggregate_type: "referral", aggregate_id: c.id, aggregate_version: 1, type: "ReferralSubmitted", payload: { id: c.id, version: 1 } });
        if (c.lead_case?.created) await ctx.outbox(q, { aggregate_type: "lead_case", aggregate_id: c.lead_case.id, type: "LeadCaseOpened", payload: { id: c.lead_case.id, version: 1 } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await portalMembersOf(q, [m.partner_id]), category: "lead", kind: "lead.submitted", title: `Lead ${c.code} đã được ghi nhận gửi kiểm tra`, link: "/p/referrals", object_type: "referral", object_id: c.id, actor_member_id: ctx.member.id, at: now });
        return c;
      });
      ctx.emit({ to: "tenant", type: "lead.updated", data: { id: created.id } });
      const pl = await partnersLite(ctx, [m.partner_id, ...created.duplicate.open.map((o) => o.partner_id)]);
      const staffDetail = ctx.has("lead.review");
      const owners = staffDetail ? await membersLite(ctx, [created.duplicate.crm?.sales_owner_member_id]) : new Map();
      return {
        status: 202,
        body: {
          data: {
            referral: { id: created.id, code: created.code, state: created.state, state_label: leadStateLabel(created.state), public_result: created.public_result, public_result_label: publicResultLabel(created.public_result), customer_code: created.customer_code, partner: plite(pl, m.partner_id), membership: m.code, lead_case: created.lead_case ? { code: created.lead_case.code } : null },
            check: staffDetail
              ? { result: created.duplicate.result, reasons: created.duplicate.reasons, crm: created.duplicate.crm ? { display_masked: created.duplicate.crm.display_masked, existing_customer: created.duplicate.crm.existing_customer, sales_owner: lite(owners, created.duplicate.crm.sales_owner_member_id) } : null, duplicates: created.duplicate.open.map((o) => ({ code: o.code, partner: plite(pl, o.partner_id), state: o.state, state_label: leadStateLabel(o.state), protected_until: o.protected_until })) }
              : null
          },
          meta: ctx.meta({ as_of: now, warnings: ["CRM chưa kết nối: kiểm tra trùng dùng dữ liệu CRM mô phỏng; CRM quyết định trùng người và phân công sales khi kết nối"] })
        }
      };
    }, { required: true })
  );

  // ------------------------------------------------------------ danh sách / chi tiết lead

  app.get("/api/v1/leads", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("lead.read");
    const qp = z.object({ state: z.string().max(30).optional(), partner: z.string().max(40).optional(), q: z.string().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), sort: z.string().max(40).optional() }).parse(req.query ?? {});
    const scope = await leadScope(ctx, "r", 1);
    const params: unknown[] = [...scope.params];
    let where = scope.sql;
    if (qp.state) {
      params.push(qp.state);
      where += ` AND r.state = $${params.length}`;
    }
    if (qp.partner) {
      params.push(qp.partner);
      where += ` AND (p.code = $${params.length} OR p.id = $${params.length})`;
    }
    if (qp.q?.trim()) {
      params.push(`%${qp.q.trim().toUpperCase()}%`);
      where += ` AND (upper(r.code) LIKE $${params.length} OR upper(p.code) LIKE $${params.length} OR upper(r.customer_code) LIKE $${params.length})`;
    }
    const rows = await ctx.q(`SELECT r.*, p.code AS partner_code, p.name AS partner_name, (SELECT lc.code FROM lead_cases lc WHERE r.id = ANY(lc.referral_ids) ORDER BY lc.created_at DESC LIMIT 1) AS lead_case_code FROM referrals r JOIN partners p ON p.id = r.partner_id WHERE ${where}`, params);
    const review = ctx.has("lead.review");
    const owners = await membersLite(ctx, rows.map((r) => r.sales_owner_member_id));
    const items = rows.map((r) => {
      const l = leadRow(r);
      return { ...l, contact_masked: review ? l.contact_masked : null, organization: review ? l.organization : null, note: review ? l.note : null, partner: { id: r.partner_id, code: r.partner_code, name: r.partner_name }, sales_owner: lite(owners, r.sales_owner_member_id), lead_case_code: r.lead_case_code ?? null };
    });
    const sort = pickSort(qp.sort, ["code", "occurred_at", "state", "protected_until"] as const, "occurred_at", "desc");
    const sorted = sortRows(items, sort.key, sort.dir);
    const pg = pageOf(sorted, qp.cursor, qp.limit ?? 50, `leads:${ctx.member.id}:${qp.state ?? ""}:${qp.partner ?? ""}:${qp.q ?? ""}:${qp.sort ?? ""}`);
    const counts: Record<string, number> = {};
    for (const r of items) counts[r.state] = (counts[r.state] ?? 0) + 1;
    return sendOk(reply, { items: pg.items, counts, total: items.length }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", redacted_fields: review ? [] : ["contact_masked", "organization", "note"] }), { page: pg.page });
  });

  app.get("/api/v1/leads/:code", async (req, reply) => {
    const ctx = req.ctx;
    const r = await requireLead(ctx, (req.params as { code: string }).code);
    const review = ctx.has("lead.review");
    const l = leadRow(r);
    const pl = await partnersLite(ctx, [r.partner_id]);
    const cases = await ctx.q<{ code: string; state: string; order_line_id: string | null }>("SELECT code, state, order_line_id FROM lead_cases WHERE $1 = ANY(referral_ids) ORDER BY created_at DESC", [r.id]);
    let check = null;
    if (review) {
      const dup = await checkDuplicate(readCtx(ctx), { contactHash: r.contact_hash ?? null, customerRef: r.customer_ref, partnerId: r.partner_id, at: ctx.nowIso(), excludeReferralId: r.id });
      const dpl = await partnersLite(ctx, dup.open.map((o) => o.partner_id));
      const owners = await membersLite(ctx, [dup.crm?.sales_owner_member_id]);
      check = { result: dup.result, reasons: dup.reasons, crm: dup.crm ? { display_masked: dup.crm.display_masked, existing_customer: dup.crm.existing_customer, sales_owner: lite(owners, dup.crm.sales_owner_member_id) } : null, duplicates: dup.open.map((o) => ({ code: o.code, partner: plite(dpl, o.partner_id), state: o.state, state_label: leadStateLabel(o.state), protected_until: o.protected_until })) };
    }
    const people = await membersLite(ctx, [r.sales_owner_member_id, r.decided_by, r.created_by]);
    const orders = await ctx.q<{ order_id: string; attribution_state: string; partner_id: string | null }>("SELECT order_id, attribution_state, partner_id FROM order_lines WHERE customer_ref = $1 ORDER BY confirmed_at", [r.customer_ref]);
    return sendOk(reply, {
      ...l,
      contact_masked: review ? l.contact_masked : null,
      organization: review ? l.organization : null,
      note: review ? l.note : null,
      partner: plite(pl, r.partner_id),
      sales_owner: lite(people, r.sales_owner_member_id),
      decided_by_member: lite(people, r.decided_by),
      created_by_member: lite(people, r.created_by),
      lead_cases: cases,
      orders: orders.map((o) => ({ order_id: o.order_id, attribution_state: o.attribution_state, attributed_to_this_partner: o.partner_id === r.partner_id })),
      check,
      can: { decide: review && ["submitted", "needs_review"].includes(r.state) && !cases.some((c) => c.state === "open"), decide_reason: !review ? "Cần quyền kiểm tra lead" : cases.some((c) => c.state === "open") ? "Lead đang trong hồ sơ tranh chấp: quyết định tại hồ sơ" : !["submitted", "needs_review"].includes(r.state) ? "Lead đã có quyết định" : null }
    }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: review ? [] : ["contact_masked", "organization", "note", "check"] }));
  });

  const zLeadDecision = z.strictObject({ decision: z.enum(["accept", "reject", "needs_review"]), reason: zReason, expected_version: z.number().int().min(0), sales_owner_member_id: z.string().max(80).optional(), customer_ref: z.string().trim().max(120).optional() });

  app.post("/api/v1/leads/:code/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/:code/decisions", async () => {
      const ctx = req.ctx;
      ctx.require("lead.review");
      const body = zLeadDecision.parse(req.body ?? {});
      const r = await requireLead(ctx, (req.params as { code: string }).code);
      if (body.sales_owner_member_id) {
        const ok = await memberHasPerms(ctx, body.sales_owner_member_id, ["lead.read"]);
        if (!ok.ok) throw new DomainError("VALIDATION_FAILED", "Sales phụ trách phải là nhân viên đang hoạt động có quyền xem lead", { fieldErrors: { sales_owner_member_id: "Không hợp lệ" } });
      }
      const now = ctx.nowIso();
      const res = await ctx.tx(async (q) => {
        const d = await decideLead(q, { tenantId: ctx.tenant.id, referralId: r.id, decision: body.decision, reason: body.reason, actorId: ctx.member.id, at: now, expectedVersion: body.expected_version, customerRef: body.customer_ref ?? null, salesOwnerId: body.sales_owner_member_id ?? null });
        await ctx.audit(q, { action: `lead.${d.to}`, object_type: "referral", object_id: d.id, summary: `${d.code}: ${d.from} → ${d.to} (ghi thay CRM mô phỏng; CRM chưa kết nối)`, reason: body.reason, before: { state: d.from }, after: { state: d.to, protected_until: d.protected_until, reviews_opened: d.reviews_opened.map((x) => x.code) } });
        await ctx.outbox(q, { aggregate_type: "referral", aggregate_id: d.id, aggregate_version: d.version, type: d.to === "accepted" ? "LeadAcceptedApplied" : d.to === "rejected" ? "LeadRejectedApplied" : "LeadNeedsReview", payload: { id: d.id, version: d.version } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await portalMembersOf(q, [d.partner_id]), category: "lead", kind: "lead.decided", title: `Lead ${d.code}: ${publicResultLabel(d.public_result)}`, link: "/p/referrals", object_type: "referral", object_id: d.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `lead.decided:${d.id}:${d.version}` });
        return d;
      });
      ctx.emit({ to: "tenant", type: "lead.updated", data: { id: res.id } });
      if (res.reviews_opened.length) ctx.emit({ to: "tenant", type: "attribution.updated", data: { ids: res.reviews_opened.map((x) => x.order_line_id) } });
      return { status: 200, body: { data: { ...res, state_label: leadStateLabel(res.to), public_result_label: publicResultLabel(res.public_result) }, meta: ctx.meta({ as_of: now, warnings: ["CRM chưa kết nối: quyết định được ghi thay CRM (mô phỏng) và cần đối chiếu khi kết nối"] }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ M15: hồ sơ trùng / tranh chấp lead

  app.get("/api/v1/lead-cases", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("lead.read");
    const qp = z.object({ state: z.enum(["open", "resolved", "rejected"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q(`SELECT * FROM lead_cases ${qp.state ? "WHERE state = $1" : ""} ORDER BY created_at DESC`, qp.state ? [qp.state] : []);
    const refs = await ctx.q<{ id: string; code: string; partner_id: string }>("SELECT id, code, partner_id FROM referrals WHERE id = ANY($1::text[])", [rows.flatMap((r) => r.referral_ids ?? [])]);
    const pl = await partnersLite(ctx, refs.map((r) => r.partner_id));
    const people = await membersLite(ctx, rows.map((r) => r.reviewer_member_id));
    const lines = await ctx.q<{ id: string; order_id: string; attribution_state: string }>("SELECT id, order_id, attribution_state FROM order_lines WHERE id = ANY($1::text[])", [rows.map((r) => r.order_line_id).filter(Boolean)]);
    const out = [];
    for (const c of rows) {
      const claims = refs.filter((r) => (c.referral_ids ?? []).includes(r.id));
      let visible = true;
      for (const r of claims) if (!(await canSeePartner(ctx, r.partner_id))) visible = false;
      if (!visible) continue;
      const line = lines.find((l) => l.id === c.order_line_id);
      out.push({ id: c.id, code: c.code, state: c.state, signal: c.signal, created_at: iso(c.created_at), decided_at: iso(c.decided_at), decision: c.decision ?? null, reviewer: lite(people, c.reviewer_member_id), order: line ? { order_id: line.order_id, line_id: line.id, attribution_state: line.attribution_state } : null, claims: claims.map((r) => ({ code: r.code, partner: plite(pl, r.partner_id) })), version: Number(c.version) });
    }
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/lead-cases/:code", async (req, reply) => {
    const ctx = req.ctx;
    const c = await requireCase(ctx, (req.params as { code: string }).code);
    const review = ctx.has("lead.review");
    const refs = await ctx.q("SELECT * FROM referrals WHERE id = ANY($1::text[]) ORDER BY occurred_at, code", [c.referral_ids ?? []]);
    const pl = await partnersLite(ctx, refs.map((r) => r.partner_id));
    const line = c.order_line_id ? (await ctx.q("SELECT ol.*, (SELECT revision FROM attribution_decisions ad WHERE ad.id = ol.attribution_decision_id) AS attribution_revision, COALESCE((SELECT sum(amount_minor) FROM receipt_allocations ra WHERE ra.order_line_id = ol.id),0)::text AS collected, COALESCE((SELECT sum(earned_net_minor) FROM line_balances lb WHERE lb.order_line_id = ol.id),0)::text AS earned_net FROM order_lines ol WHERE ol.id = $1", [c.order_line_id]))[0] : null;
    const pol = line?.policy_version_id ? (await ctx.q<{ policy_code: string; version: number; rule_json: any }>("SELECT policy_code, version, rule_json FROM policy_versions WHERE id = $1", [line.policy_version_id]))[0] : null;
    const confirmed = line ? Date.parse(iso(line.confirmed_at)!) : null;
    const protDays = Number(pol?.rule_json?.lead_protection_days ?? NaN);
    const claims = refs.map((r, i) => {
      const occ = Date.parse(iso(r.occurred_at)!);
      const until = r.protected_until ? Date.parse(iso(r.protected_until)!) : Number.isFinite(protDays) ? occ + protDays * 86_400_000 : null;
      const protectedAtConfirm = confirmed !== null && r.state === "accepted" && occ <= confirmed && (until === null || confirmed <= until);
      return { r, i, occ, protectedAtConfirm };
    });
    const sameTime = claims.length > 1 && claims.every((x) => x.occ === claims[0].occ);
    const earliest = Math.min(...claims.map((x) => x.occ));
    const samePriority = claims.length > 1 && claims.every((x) => x.protectedAtConfirm === claims[0].protectedAtConfirm);
    const people = await membersLite(ctx, [c.reviewer_member_id, c.assigned_by, ...refs.map((r) => r.created_by), ...refs.map((r) => r.sales_owner_member_id)]);
    const read = readCtx(ctx);
    const conflicts = await conflictedMembers(read, { lineId: c.order_line_id ?? null, partnerIds: refs.map((r) => r.partner_id), referralIds: refs.map((r) => r.id) });
    const meConflict = conflicts.get(ctx.member.id) ?? null;
    const canAssign = review && c.state === "open";
    const decideBlock = !review ? "Cần quyền kiểm tra lead" : c.state !== "open" ? "Hồ sơ đã có quyết định" : !c.reviewer_member_id ? "Chưa phân công người xét độc lập" : c.reviewer_member_id !== ctx.member.id ? `Chỉ người xét được phân công (${lite(people, c.reviewer_member_id)?.display_name ?? "khác"}) ghi quyết định` : meConflict ? meConflict : c.order_line_id && !ctx.has("attribution.decide") ? "Cần quyền quyết định attribution" : null;
    return sendOk(reply, {
      id: c.id,
      code: c.code,
      state: c.state,
      signal: c.signal,
      protection_note: c.protection_note ?? null,
      created_at: iso(c.created_at),
      decision: c.decision ?? null,
      decision_reason: c.decision_reason ?? null,
      decided_at: iso(c.decided_at),
      reviewer: lite(people, c.reviewer_member_id),
      assigned_by: lite(people, c.assigned_by),
      assigned_at: iso(c.assigned_at),
      winner_referral_code: refs.find((r) => r.id === c.winner_referral_id)?.code ?? null,
      attribution_revision: c.attribution_revision === null || c.attribution_revision === undefined ? null : Number(c.attribution_revision),
      version: Number(c.version),
      policy: pol ? { code: pol.policy_code, version: Number(pol.version), label: `${pol.policy_code} v${pol.version}`, lead_protection_days: Number.isFinite(protDays) ? protDays : null, demo_only: true } : null,
      order: line ? { order_id: line.order_id, line_id: line.id, confirmed_at: iso(line.confirmed_at), attribution_state: line.attribution_state, attribution_revision: line.attribution_revision === null ? null : Number(line.attribution_revision), collected: line.collected, earned_net: line.earned_net, partner: plite(pl, line.partner_id) ?? (line.partner_id ? (await partnersLite(ctx, [line.partner_id])).get(line.partner_id) ?? null : null) } : null,
      claims: claims.map(({ r, i, occ, protectedAtConfirm }) => ({
        label: `Claim ${String.fromCharCode(65 + i)}`,
        referral: { id: r.id, code: r.code, state: r.state, state_label: leadStateLabel(r.state), occurred_at: iso(r.occurred_at), received_at: iso(r.received_at), protected_until: iso(r.protected_until), evidence_ref: r.evidence_ref, consent_ref: r.consent_ref, need: r.need, channel: r.channel, created_via: r.created_via ?? null, contact_masked: review ? r.contact_masked ?? null : null, organization: review ? r.organization ?? null : null },
        partner: plite(pl, r.partner_id),
        comparison: sameTime ? "Giới thiệu cùng thời điểm" : occ === earliest ? "Giới thiệu sớm nhất" : "Giới thiệu sau nguồn khác",
        priority_note: line ? (samePriority ? "Mức ưu tiên tương đương" : protectedAtConfirm ? "Lead còn bảo vệ tại xác nhận đơn" : "Không còn bảo vệ tại xác nhận đơn") : "Chưa gắn đơn",
        protected_at_confirmation: line ? protectedAtConfirm : null,
        outcome: c.state === "open" ? "pending" : c.winner_referral_id === r.id ? "winner" : "not_selected"
      })),
      conflicts: [...conflicts.entries()].map(([member_id, reason]) => ({ member_id, reason })),
      can: { assign: canAssign, assign_reason: canAssign ? null : !review ? "Cần quyền kiểm tra lead" : "Hồ sơ đã có quyết định", decide: !decideBlock, decide_reason: decideBlock, view_contact: review },
      contact_note: "Dữ liệu liên hệ đầy đủ chỉ dành cho nhân viên có quyền CRM."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", redacted_fields: review ? [] : ["claims.referral.contact_masked", "claims.referral.organization"] }));
  });

  const zCaseCreate = z.strictObject({ order: z.string().trim().min(1).max(80), reason: zReason });
  app.post("/api/v1/lead-cases", async (req, reply) =>
    withIdempotency(req, reply, "POST /lead-cases", async () => {
      const ctx = req.ctx;
      ctx.require("lead.review");
      const body = zCaseCreate.parse(req.body ?? {});
      const line = (await ctx.q("SELECT * FROM order_lines WHERE id = $1 OR order_id = $1 ORDER BY line_no LIMIT 1", [body.order]))[0];
      if (!line || !ctx.has("order.read")) throw new DomainError("NOT_FOUND");
      if (line.attribution_state !== "pending_review") throw new DomainError("CONFLICT", "Chỉ mở hồ sơ tranh chấp lead cho dòng đang chờ xem xét attribution");
      const open = (await ctx.q<{ code: string }>("SELECT code FROM lead_cases WHERE order_line_id = $1 AND state = 'open'", [line.id]))[0];
      if (open) throw new DomainError("CONFLICT", `Dòng đã có hồ sơ ${open.code} đang mở`, { context: { lead_case: open.code } });
      const dec = (await ctx.q<{ evidence: any[] }>("SELECT evidence FROM attribution_decisions WHERE id = $1", [line.attribution_decision_id]))[0];
      const leadCodes = (Array.isArray(dec?.evidence) ? dec.evidence : []).filter((e: any) => e?.kind === "lead" && e?.eligible).map((e: any) => String(e.id));
      const refs = await ctx.q<{ id: string; partner_id: string }>("SELECT id, partner_id FROM referrals WHERE code = ANY($1::text[])", [leadCodes]);
      if (new Set(refs.map((r) => r.partner_id)).size < 2) throw new DomainError("GATE_FAILED", "Tranh chấp không phải giữa hai lead hợp lệ: quyết định trực tiếp ở dòng thời gian ghi nhận (M16)");
      const now = ctx.nowIso();
      const created = await ctx.tx(async (q) => {
        const id = newId("lc");
        const code = await nextCode(q, ctx.tenant.id, "LD");
        await q.query("INSERT INTO lead_cases (id, tenant_id, code, referral_ids, order_line_id, signal, protection_note, state, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,1)", [id, ctx.tenant.id, code, refs.map((r) => r.id), line.id, "Hai nguồn đề nghị cùng mức ưu tiên cho một dòng hàng", body.reason, now]);
        await ctx.audit(q, { action: "lead_case.open", object_type: "lead_case", object_id: id, summary: `Mở hồ sơ ${code} cho ${line.order_id}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "lead_case", aggregate_id: id, type: "LeadCaseOpened", payload: { id, version: 1 } });
        return { id, code };
      });
      ctx.emit({ to: "tenant", type: "lead.updated", data: { id: created.id } });
      return { status: 201, body: { data: created, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  const zAssign = z.strictObject({ reviewer_member_id: z.string().min(1).max(80), expected_version: z.number().int().min(0), reason: z.string().trim().max(500).optional() });
  app.post("/api/v1/lead-cases/:code/assign", async (req, reply) =>
    withIdempotency(req, reply, "POST /lead-cases/:code/assign", async () => {
      const ctx = req.ctx;
      ctx.require("lead.review");
      const body = zAssign.parse(req.body ?? {});
      const c = await requireCase(ctx, (req.params as { code: string }).code);
      if (c.state !== "open") throw new DomainError("CONFLICT", "Hồ sơ đã có quyết định");
      if (Number(c.version) !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ ${c.code} đã thay đổi (phiên bản hiện tại ${c.version})`, { currentVersion: Number(c.version) });
      const need = c.order_line_id ? ["lead.review", "attribution.decide"] : ["lead.review"];
      const ok = await memberHasPerms(ctx, body.reviewer_member_id, need);
      if (!ok.ok) throw new DomainError("VALIDATION_FAILED", "Người xét phải là nhân viên đang hoạt động có quyền kiểm tra lead và quyết định attribution", { fieldErrors: { reviewer_member_id: "Không đủ quyền" } });
      const refs = await ctx.q<{ id: string; partner_id: string }>("SELECT id, partner_id FROM referrals WHERE id = ANY($1::text[])", [c.referral_ids ?? []]);
      const conflicts = await conflictedMembers(readCtx(ctx), { lineId: c.order_line_id ?? null, partnerIds: refs.map((r) => r.partner_id), referralIds: refs.map((r) => r.id) });
      const why = conflicts.get(body.reviewer_member_id);
      if (why) throw new DomainError("SEGREGATION_VIOLATION", `Không giao người đang tranh chấp: ${why}`, { context: { reason: why } });
      const now = ctx.nowIso();
      const people = await membersLite(ctx, [body.reviewer_member_id]);
      const res = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE lead_cases SET reviewer_member_id = $3, assigned_by = $4, assigned_at = $5, version = version + 1 WHERE id = $1 AND version = $2 AND state = 'open' RETURNING version", [c.id, body.expected_version, body.reviewer_member_id, ctx.member.id, now]);
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi", { currentVersion: Number(c.version) });
        await ctx.audit(q, { action: "lead_case.assign", object_type: "lead_case", object_id: c.id, summary: `Phân công ${people.get(body.reviewer_member_id)?.display_name ?? body.reviewer_member_id} xét ${c.code}`, reason: body.reason ?? null, before: { reviewer: c.reviewer_member_id ?? null }, after: { reviewer: body.reviewer_member_id } });
        await ctx.outbox(q, { aggregate_type: "lead_case", aggregate_id: c.id, aggregate_version: Number(u.rows[0].version), type: "LeadCaseAssigned", payload: { id: c.id, version: Number(u.rows[0].version) } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.reviewer_member_id], category: "lead", kind: "lead_case.assigned", title: `Bạn được phân công xét ${c.code}`, link: `/lead-cases/${c.code}`, object_type: "lead_case", object_id: c.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `lead_case.assigned:${c.id}:${u.rows[0].version}` });
        return { version: Number(u.rows[0].version) };
      });
      ctx.emit({ to: "tenant", type: "lead.updated", data: { id: c.id } });
      return { status: 200, body: { data: { code: c.code, reviewer: lite(people, body.reviewer_member_id), version: res.version }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  const zCaseDecision = z.strictObject({ decision: z.enum(["award", "no_attribution"]), winner_referral: z.string().trim().max(80).optional(), reason: zReason, expected_version: z.number().int().min(0), evidence_refs: zEvidenceRefs.optional() });
  app.post("/api/v1/lead-cases/:code/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /lead-cases/:code/decisions", async () => {
      const ctx = req.ctx;
      ctx.require("lead.review");
      const body = zCaseDecision.parse(req.body ?? {});
      const c = await requireCase(ctx, (req.params as { code: string }).code);
      if (c.state !== "open") throw new DomainError("ALREADY_DECIDED", `Hồ sơ ${c.code} đã có quyết định`);
      if (Number(c.version) !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ ${c.code} đã thay đổi (phiên bản hiện tại ${c.version})`, { currentVersion: Number(c.version) });
      if (!c.reviewer_member_id) throw new DomainError("GATE_FAILED", "Chưa phân công người xét độc lập cho hồ sơ");
      if (c.reviewer_member_id !== ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Chỉ người xét được phân công mới ghi quyết định hồ sơ này");
      const refs = await ctx.q("SELECT id, code, partner_id, state FROM referrals WHERE id = ANY($1::text[])", [c.referral_ids ?? []]);
      const conflicts = await conflictedMembers(readCtx(ctx), { lineId: c.order_line_id ?? null, partnerIds: refs.map((r) => r.partner_id), referralIds: refs.map((r) => r.id) });
      const why = conflicts.get(ctx.member.id);
      if (why) throw new DomainError("SEGREGATION_VIOLATION", `Người quyết định không độc lập: ${why}`);
      let winner: Record<string, any> | null = null;
      if (body.decision === "award") {
        winner = refs.find((r) => r.code === body.winner_referral || r.id === body.winner_referral) ?? null;
        if (!winner) throw new DomainError("VALIDATION_FAILED", "Chọn một nguồn trong hồ sơ để ghi nhận", { fieldErrors: { winner_referral: "Bắt buộc, thuộc hồ sơ" } });
      }
      if (c.order_line_id) ctx.require("attribution.decide");
      const lineRev = c.order_line_id ? Number((await ctx.q<{ revision: number }>("SELECT revision FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision DESC LIMIT 1", [c.order_line_id]))[0]?.revision ?? 0) : null;
      const now = ctx.nowIso();
      const result = await ctx.tx(async (q) => {
        const lock = await q.query<{ version: number }>("SELECT version FROM lead_cases WHERE id = $1 AND version = $2 AND state = 'open' FOR UPDATE", [c.id, body.expected_version]);
        if (!lock.rows[0]) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi", { currentVersion: Number(c.version) });
        let attribution: Awaited<ReturnType<typeof applyAttributionDecision>> | null = null;
        const loserIds = refs.filter((r) => r.id !== winner?.id).map((r) => r.id);
        if (c.order_line_id) {
          attribution = await applyAttributionDecision(q, { tenantId: ctx.tenant.id, lineId: c.order_line_id, expectedRevision: lineRev, winnerPartnerId: winner ? winner.partner_id : null, evidenceRefs: winner ? [...new Set([winner.code, ...(body.evidence_refs ?? [])])] : body.evidence_refs ?? [], reason: body.reason, reasonCode: "lead_case_decision", decidedBy: ctx.member.id, at: now, requireReviewWhenLocked: true });
          // Không gộp khách, không đổi lead của bên còn lại: chỉ ghi liên kết tới lead được chọn
          if (winner) await q.query("UPDATE referrals SET duplicate_of = $2, version = version + 1 WHERE id = ANY($1::text[])", [loserIds, winner.id]);
        } else {
          await q.query("UPDATE lead_cases SET state = 'resolved', decision = $2, decision_reason = $3, decided_at = $4, winner_referral_id = $5, version = version + 1 WHERE id = $1", [c.id, body.decision, body.reason, now, winner?.id ?? null]);
          if (winner && winner.state !== "accepted") await decideLead(q, { tenantId: ctx.tenant.id, referralId: winner.id, decision: "accept", reason: `Theo quyết định ${c.code}: ${body.reason}`, actorId: ctx.member.id, at: now, expectedVersion: null });
          for (const r of refs.filter((x) => x.id !== winner?.id && ["submitted", "needs_review"].includes(x.state))) {
            await decideLead(q, { tenantId: ctx.tenant.id, referralId: r.id, decision: "reject", reason: `Theo quyết định ${c.code}: ${body.reason}`, actorId: ctx.member.id, at: now, expectedVersion: null });
            if (winner) await q.query("UPDATE referrals SET duplicate_of = $2 WHERE id = $1", [r.id, winner.id]);
          }
        }
        const after = (await q.query<{ version: number; state: string }>("SELECT version, state FROM lead_cases WHERE id = $1", [c.id])).rows[0];
        await ctx.audit(q, { action: "lead_case.decide", object_type: "lead_case", object_id: c.id, summary: `${c.code}: ${body.decision === "award" ? `ghi nhận ${winner!.code}` : "không ghi nhận nguồn nào"}${attribution ? ` · attribution ${attribution.order_id} revision ${attribution.decision.revision}` : ""}`, reason: body.reason, before: { state: "open" }, after: { state: after.state, winner: winner?.code ?? null, attribution_revision: attribution?.decision.revision ?? null } });
        await ctx.outbox(q, { aggregate_type: "lead_case", aggregate_id: c.id, aggregate_version: Number(after.version), type: "LeadCaseDecided", payload: { id: c.id, version: Number(after.version) } });
        if (attribution) {
          await ctx.audit(q, { action: "attribution.decide", object_type: "order_line", object_id: attribution.order_line_id, summary: `Quyết định attribution ${attribution.order_id} revision ${attribution.decision.revision}: ${attribution.decision.state}`, reason: body.reason, before: attribution.previous, after: { revision: attribution.decision.revision, state: attribution.decision.state, partner_id: attribution.decision.partner_id, entries: [...attribution.reversal, ...(attribution.recompute?.entries ?? [])].map((e) => e.code) } });
          await ctx.outbox(q, { aggregate_type: "order_line", aggregate_id: attribution.order_line_id, aggregate_version: attribution.line_version, type: attribution.decision.state === "locked" ? "AttributionLocked" : "AttributionDecided", payload: { id: attribution.order_line_id, version: attribution.line_version, revision: attribution.decision.revision } });
          const posted = attribution.recompute?.entries.filter((e) => !e.duplicate) ?? [];
          if (posted.length) await ctx.outbox(q, { aggregate_type: "order_line", aggregate_id: attribution.order_line_id, aggregate_version: attribution.line_version, type: "CommissionPosted", payload: { id: attribution.order_line_id, entries: posted.map((e) => e.code) } });
          if (winner) await notify(q, { tenant_id: ctx.tenant.id, member_ids: await portalMembersOf(q, [winner.partner_id]), category: "attribution", kind: "attribution.decided", title: `Đơn ${attribution.order_id} được ghi nhận cho bạn`, link: `/p/referrals/${attribution.order_id}`, object_type: "order_line", object_id: attribution.order_line_id, actor_member_id: ctx.member.id, at: now, dedupe_key: `attribution.decided:${attribution.order_line_id}:${attribution.decision.revision}` });
        }
        return { version: Number(after.version), state: after.state, attribution };
      });
      ctx.emit({ to: "tenant", type: "lead.updated", data: { id: c.id } });
      if (result.attribution) {
        ctx.emit({ to: "tenant", type: "attribution.updated", data: { id: result.attribution.order_line_id } });
        ctx.emit({ to: "tenant", type: "commission.updated", data: { id: result.attribution.order_line_id } });
      }
      const a = result.attribution;
      return {
        status: 200,
        body: {
          data: {
            code: c.code,
            state: result.state,
            version: result.version,
            winner_referral: winner?.code ?? null,
            attribution: a ? { order_id: a.order_id, line_id: a.order_line_id, revision: a.decision.revision, state: a.decision.state, partner_id: a.decision.partner_id, entries: [...a.reversal, ...(a.recompute?.entries ?? [])].map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, to_bucket: e.to_bucket, from_bucket: e.from_bucket })), recompute: a.recompute ? { status: a.recompute.status, target: a.recompute.target, delta: a.recompute.delta, reason: a.recompute.reason } : null } : null
          },
          meta: ctx.meta({ as_of: now })
        }
      };
    }, { required: true })
  );

  void decisionContext;
  void contactHash;
  void partnerByRef;
}
