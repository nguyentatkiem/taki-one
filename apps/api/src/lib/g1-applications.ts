/**
 * Logic nhóm G1: hồ sơ đăng ký (revision bất biến, kiểm tra trước khi gửi, tín hiệu trùng), hiệu ứng khi duyệt hồ sơ
 * (tạo đối tác Pending + membership Pending, CHƯA Active), thoả thuận đang hiệu lực của chương trình.
 * Đặc tả mục 3, 15, 16; AC04, AC05, AC06. Các hàm nhận `q` gọi được trong transaction (không dùng ctx.q bên trong).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { fold, maskEmail, maskPhone, newId } from "@taki/domain";
import { contentHash, fileHash } from "@taki/domain/server";
import type { Ctx } from "../context";
import { nextCode } from "./codes";

export const LIVE_MEMBERSHIP_STATES = ["invited", "pending", "active", "suspended"] as const;

export interface ApplicationRow {
  id: string;
  code: string;
  kind: string;
  partner_type: string;
  applicant_name: string;
  contact_ref: string | null;
  contact_masked: string | null;
  channel: string | null;
  channels: string[];
  purpose: string | null;
  program_id: string | null;
  consent_ref: string | null;
  consent_at: Date | string | null;
  state: string;
  revision: number;
  sensitive: boolean;
  source: string;
  author_member_id: string | null;
  reviewer_member_id: string | null;
  decision: string | null;
  decision_reason: string | null;
  decided_at: Date | string | null;
  duplicate_signals: { signal: string; detail: string; source?: string }[];
  info_request: string | null;
  partner_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
}

export const APPLICATION_COLUMNS = "id, code, kind, partner_type, applicant_name, contact_ref, contact_masked, channel, channels, purpose, program_id, consent_ref, consent_at, state, revision, sensitive, source, author_member_id, reviewer_member_id, decision, decision_reason, decided_at, duplicate_signals, info_request, partner_id, created_at, updated_at, version";

/** Tên chủ thể chưa nhập (bản nháp được lưu khi còn thiếu trường). Cột applicant_name NOT NULL nên dùng chuỗi rỗng. */
export const EMPTY_NAME = "";

/** Chuẩn hoá liên hệ: số điện thoại Việt Nam hoặc email. Trả null nếu không nhận ra (không lưu bản thô). */
export function normalizeContact(raw: string): { kind: "phone" | "email" | "crm"; normalized: string } | null {
  const s = raw.trim();
  if (/^CRM-[A-Za-z0-9-]{3,60}$/.test(s)) return { kind: "crm", normalized: s };
  if (s.includes("@")) {
    const e = s.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? { kind: "email", normalized: e } : null;
  }
  let d = s.replace(/[\s.()-]/g, "");
  if (d.startsWith("+84")) d = `0${d.slice(3)}`;
  else if (/^84\d{9}$/.test(d)) d = `0${d.slice(2)}`;
  return /^0\d{9,10}$/.test(d) ? { kind: "phone", normalized: d } : null;
}

/**
 * Liên hệ → tham chiếu hash (so trùng với CRM phone_hash/email_hash ở máy chủ) + bản che để hiển thị.
 * Không lưu, không trả bản thô (đặc tả mục 2: tối thiểu PII).
 */
export function contactToRef(raw: string): { ref: string; masked: string } {
  const n = normalizeContact(raw);
  if (!n) throw new DomainError("VALIDATION_FAILED", "Liên hệ chưa đúng định dạng", { fieldErrors: { contact_ref: "Nhập số điện thoại (10 số) hoặc email hợp lệ" } });
  if (n.kind === "crm") return { ref: n.normalized, masked: "Tham chiếu CRM" };
  return { ref: fileHash(n.normalized), masked: (n.kind === "phone" ? maskPhone(n.normalized) : maskEmail(n.normalized)) ?? "•••" };
}

/** Ảnh chụp nội dung một revision (không chứa liên hệ thô). Hash dùng để duyệt đúng bản (AC05). */
export function snapshotOf(a: Pick<ApplicationRow, "kind" | "partner_type" | "applicant_name" | "contact_ref" | "contact_masked" | "channel" | "channels" | "purpose" | "program_id" | "consent_ref" | "reviewer_member_id">) {
  return {
    kind: a.kind,
    partner_type: a.partner_type,
    applicant_name: a.applicant_name || null,
    contact_ref: a.contact_ref,
    contact_masked: a.contact_masked,
    channel: a.channel,
    channels: a.channels ?? [],
    purpose: a.purpose,
    program_id: a.program_id,
    consent: Boolean(a.consent_ref),
    reviewer_member_id: a.reviewer_member_id
  };
}

export function snapshotHash(a: Parameters<typeof snapshotOf>[0]): string {
  return contentHash(snapshotOf(a));
}

/** Trường bắt buộc trước khi gửi thẩm định (M03, M34). Hồ sơ từ cổng đã có chủ thể nên không cần tên/liên hệ. */
export function missingForSubmit(a: Pick<ApplicationRow, "partner_type" | "applicant_name" | "contact_ref" | "channel" | "program_id" | "consent_ref" | "source" | "partner_id">): { field: string; label: string }[] {
  const out: { field: string; label: string }[] = [];
  const portal = a.source === "portal" && a.partner_id;
  if (!a.partner_type) out.push({ field: "partner_type", label: "Chọn loại chủ thể" });
  if (!portal && !a.applicant_name?.trim()) out.push({ field: "applicant_name", label: "Nhập họ và tên hoặc tên doanh nghiệp" });
  if (!portal && !a.contact_ref) out.push({ field: "contact_ref", label: "Nhập liên hệ (số điện thoại hoặc email)" });
  if (!a.channel?.trim()) out.push({ field: "channel", label: "Nhập kênh hoạt động" });
  if (!a.program_id) out.push({ field: "program_id", label: "Chọn chương trình" });
  if (!a.consent_ref) out.push({ field: "consent_ref", label: "Cần xác nhận thông tin và mục đích xử lý dữ liệu" });
  return out;
}

/** Ném lỗi 422 rõ ràng khi chưa đủ điều kiện gửi; hồ sơ giữ nguyên Draft (AC04). */
export function assertSubmittable(a: Parameters<typeof missingForSubmit>[0]): void {
  const missing = missingForSubmit(a);
  if (!missing.length) return;
  const fieldErrors = Object.fromEntries(missing.map((m) => [m.field, m.label]));
  const consentMissing = missing.some((m) => m.field === "consent_ref");
  const msg = consentMissing
    ? `Chưa gửi được: thiếu chấp thuận mục đích xử lý dữ liệu${missing.length > 1 ? ` và ${missing.length - 1} trường bắt buộc khác` : ""}. Hồ sơ vẫn là bản nháp.`
    : `Chưa gửi được: còn ${missing.length} trường bắt buộc chưa hoàn thiện. Hồ sơ vẫn là bản nháp.`;
  throw new DomainError(consentMissing ? "CONSENT_REQUIRED" : "VALIDATION_FAILED", msg, { fieldErrors, context: { missing: missing.map((m) => m.field) } });
}

export function isSensitive(a: { kind: string; partner_type: string }): boolean {
  return a.kind === "company" || a.partner_type === "company";
}

/**
 * Tín hiệu trùng (chỉ để người duyệt xem xét; KHÔNG tự gộp chủ thể hay mở quyền, đặc tả mục 3).
 * Không trả hồ sơ khách CRM: chỉ nói "liên hệ trùng một hồ sơ CRM".
 */
export async function duplicateSignals(q: Queryable, a: Pick<ApplicationRow, "id" | "contact_ref" | "channel" | "applicant_name" | "partner_id">): Promise<{ signal: string; detail: string; source: string }[]> {
  const out: { signal: string; detail: string; source: string }[] = [];
  if (a.contact_ref) {
    const apps = (await q.query<{ code: string }>("SELECT code FROM partner_applications WHERE contact_ref = $1 AND id <> $2 ORDER BY code LIMIT 5", [a.contact_ref, a.id])).rows;
    if (apps.length) out.push({ signal: "Liên hệ trùng hồ sơ đăng ký khác", detail: apps.map((x) => x.code).join(", "), source: "App 10" });
    const crm = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM crm_customers WHERE phone_hash = $1 OR email_hash = $1 OR customer_ref = $1", [a.contact_ref])).rows[0]?.n ?? 0;
    if (crm) out.push({ signal: "Liên hệ trùng một hồ sơ CRM", detail: "Chỉ là tín hiệu; không hiển thị hồ sơ khách hay người phụ trách", source: "CRM (mô phỏng)" });
  }
  if (a.channel?.trim()) {
    const ch = a.channel.trim();
    const partners = (await q.query<{ code: string }>("SELECT code FROM partners WHERE $1 = ANY(channels) AND ($2::text IS NULL OR id <> $2) ORDER BY code LIMIT 5", [ch, a.partner_id])).rows;
    if (partners.length) out.push({ signal: "Kênh đã khai báo bởi đối tác khác", detail: partners.map((x) => x.code).join(", "), source: "App 10" });
  }
  if (a.applicant_name?.trim() && !a.partner_id) {
    const name = fold(a.applicant_name);
    const partners = (await q.query<{ code: string }>("SELECT code FROM partners WHERE search_text LIKE $1 ORDER BY code LIMIT 5", [`%${name}%`])).rows;
    if (partners.length) out.push({ signal: "Tên chủ thể gần trùng đối tác hiện có", detail: partners.map((x) => x.code).join(", "), source: "App 10" });
  }
  return out;
}

export interface AgreementRow {
  id: string;
  code: string;
  version: number;
  program_id: string | null;
  title: string;
  body: string;
  content_hash: string;
  material_change: boolean;
  state: string;
  effective_from: Date | string | null;
  source_ref: string | null;
  created_at: Date | string;
}

export const AGREEMENT_COLUMNS = "id, code, version, program_id, title, body, content_hash, material_change, state, effective_from, source_ref, created_at";

/** Thoả thuận đang hiệu lực mới nhất của chương trình (null = chưa có, membership chưa tạo được). */
export async function activeAgreementFor(q: Queryable, programId: string): Promise<AgreementRow | null> {
  return (await q.query<AgreementRow>(`SELECT ${AGREEMENT_COLUMNS} FROM agreements WHERE program_id = $1 AND state = 'active' ORDER BY version DESC LIMIT 1`, [programId])).rows[0] ?? null;
}

/** Phiên bản cao nhất đối tác đã chấp thuận của một mã thoả thuận (null = chưa chấp thuận). */
export async function acceptedVersion(q: Queryable, partnerId: string, agreementCode: string): Promise<number | null> {
  const r = (await q.query<{ v: number | null }>("SELECT max(agreement_version)::int AS v FROM agreement_acceptances WHERE partner_id = $1 AND agreement_code = $2", [partnerId, agreementCode])).rows[0];
  return r?.v ?? null;
}

/**
 * Hiệu ứng duyệt hồ sơ (trong transaction): tạo đối tác Pending nếu chưa có, membership Pending theo thoả thuận đang hiệu lực.
 * Duyệt hồ sơ KHÔNG kích hoạt: kích hoạt cần chấp thuận đúng phiên bản (POST /memberships/:id/activate).
 */
export async function applyApproval(q: Queryable, ctx: Ctx, a: ApplicationRow): Promise<{ partner: { id: string; code: string; created: boolean }; membership: { id: string; code: string; state: string } | null; blockers: string[] }> {
  const now = ctx.nowIso();
  const blockers: string[] = [];
  let partnerId = a.partner_id;
  let partnerCode: string;
  let created = false;
  if (partnerId) {
    partnerCode = (await q.query<{ code: string }>("SELECT code FROM partners WHERE id = $1", [partnerId])).rows[0]?.code ?? partnerId;
  } else {
    partnerId = newId("ptn");
    partnerCode = await nextCode(q, ctx.tenant.id, "P");
    const channels = [...new Set([...(a.channels ?? []), ...(a.channel ? [a.channel] : [])])];
    await q.query(
      "INSERT INTO partners (id, tenant_id, code, name, kind, legal_name, owner_member_id, status, identity_ref, contact_masked, channels, display_consent, application_id, search_text, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',NULL,$8,$9,false,$10,$11,$12,$12,1)",
      [partnerId, ctx.tenant.id, partnerCode, a.applicant_name, a.partner_type, a.partner_type === "company" ? a.applicant_name : null, a.reviewer_member_id ?? ctx.member.id, a.contact_masked, channels, a.id, fold(`${partnerCode} ${a.applicant_name}`), now]
    );
    created = true;
    await ctx.audit(q, { action: "partner.created", object_type: "partner", object_id: partnerId, summary: `Tạo đối tác ${partnerCode} (Chờ kích hoạt) từ hồ sơ ${a.code}`, after: { code: partnerCode, status: "pending", application: a.code } });
    await ctx.outbox(q, { aggregate_type: "partner", aggregate_id: partnerId, aggregate_version: 1, type: "PartnerCreated", payload: { id: partnerId, code: partnerCode, status: "pending", application_id: a.id, version: 1 } });
  }
  let membership: { id: string; code: string; state: string } | null = null;
  if (!a.program_id) blockers.push("Hồ sơ chưa có chương trình");
  else {
    const live = (await q.query<{ id: string; code: string; state: string }>("SELECT id, code, state FROM partner_memberships WHERE partner_id = $1 AND program_id = $2 AND state = ANY($3)", [partnerId, a.program_id, [...LIVE_MEMBERSHIP_STATES]])).rows[0];
    if (live) {
      membership = live;
      blockers.push(`Đối tác đã có membership ${live.code} trong chương trình; không tạo thêm`);
    } else {
      const agr = await activeAgreementFor(q, a.program_id);
      if (!agr) blockers.push("Chương trình chưa có thoả thuận hiệu lực; chưa tạo được membership. Phát hành thoả thuận rồi mời đối tác vào chương trình.");
      else {
        const id = newId("mb");
        const code = await nextCode(q, ctx.tenant.id, "MB");
        const accepted = await acceptedVersion(q, partnerId, agr.code);
        await q.query(
          "INSERT INTO partner_memberships (id, tenant_id, code, partner_id, program_id, state, agreement_code, agreement_version_required, agreement_version_accepted, valid_from, valid_to, tier, owner_member_id, state_reason, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8,NULL,NULL,NULL,$9,$10,$11,$11,1)",
          [id, ctx.tenant.id, code, partnerId, a.program_id, agr.code, agr.version, accepted, a.reviewer_member_id ?? ctx.member.id, `Hồ sơ ${a.code} đã duyệt; chờ chấp thuận ${agr.code} v${agr.version} và kích hoạt`, now]
        );
        await q.query("INSERT INTO membership_events (id, tenant_id, membership_id, from_state, to_state, reason, actor_id, occurred_at) VALUES ($1,$2,$3,NULL,'pending',$4,$5,$6)", [newId("mbe"), ctx.tenant.id, id, `Tạo từ hồ sơ ${a.code} đã duyệt (chưa Active)`, ctx.member.id, now]);
        await ctx.audit(q, { action: "membership.created", object_type: "membership", object_id: id, summary: `Tạo membership ${code} (Chờ điều kiện) cho ${partnerCode}`, after: { state: "pending", agreement: `${agr.code} v${agr.version}`, accepted } });
        membership = { id, code, state: "pending" };
        if ((accepted ?? 0) < agr.version) blockers.push(`Cần đối tác chấp thuận ${agr.code} v${agr.version} trước khi kích hoạt`);
      }
    }
  }
  return { partner: { id: partnerId, code: partnerCode, created }, membership, blockers };
}

/** Thành viên cổng của đối tác (để gửi thông báo). Gọi được trong transaction. */
export async function portalMembersOf(q: Queryable, partnerIds: string[]): Promise<string[]> {
  if (!partnerIds.length) return [];
  return (await q.query<{ id: string }>("SELECT id FROM members WHERE kind = 'partner' AND status = 'active' AND partner_id = ANY($1)", [partnerIds])).rows.map((r) => r.id);
}

/** Nhân viên có vai trò (để gửi thông báo hàng chờ). Gọi được trong transaction. */
export async function staffWithRole(q: Queryable, role: string): Promise<string[]> {
  return (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE kind = 'employee' AND status = 'active' AND $1 = ANY(roles)", [role])).rows.map((r) => r.member_id);
}
