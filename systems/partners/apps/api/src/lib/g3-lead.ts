/**
 * G3 · LEAD GIỚI THIỆU VÀ TRA TRÙNG (đặc tả mục 6; AC14). Hàm nhận q của transaction (gọi được trong ctx.tx, job, handler nguồn).
 *
 * - Liên hệ khách (số điện thoại/email) chỉ đi qua máy chủ: chuẩn hoá → hash (contact_hash); KHÔNG lưu liên hệ gốc, chỉ bản che cho nhân viên.
 * - Tra trùng phía máy chủ: crm_customers (phone_hash/email_hash/customer_ref) + referrals còn hiệu lực. Đối tác CHỈ nhận một trong ba kết quả
 *   receivable / needs_check / ineligible; chi tiết (sales owner, khách CRM, lead trùng) chỉ trả cho nhân viên có quyền lead.review.
 * - Hai đối tác cùng gửi lead cho một khách → mở hồ sơ LD (lead_cases) để người xét độc lập quyết định; KHÔNG gộp khách, KHÔNG đổi người hưởng
 *   chỉ vì số điện thoại trùng. CRM quyết định trùng người và phân công sales; sales owner là nhân viên, khác đối tác được hưởng.
 * - Tiếp nhận lead (accept) mô phỏng CRM khi chưa kết nối: đặt hạn bảo vệ theo policy của chương trình. Lead tới muộn sau khi đơn đã khoá
 *   attribution chỉ mở yêu cầu xem xét (attribution_reviews), không sửa quyết định đã khoá.
 */
import type { Queryable, Row } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { detectPromptInjection, maskEmail, maskPhone, newId } from "@taki/domain";
import { fileHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import { nextCode } from "./codes";
import { policyAt } from "./engine";
import { registerSourceHandler } from "./source-events";

export type Read = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
export const readOf = (q: Queryable): Read => async <T extends Row = Row>(sql: string, params?: unknown[]) => (await q.query<T>(sql, params)).rows;

const DAY = 86_400_000;

// ---------------------------------------------------------------- Liên hệ: chuẩn hoá, hash, che

export interface NormalizedContact {
  kind: "phone" | "email";
  value: string;
}

/** Chuẩn hoá liên hệ: email chữ thường; điện thoại chỉ số, +84/84 → 0. Sai định dạng → null. */
export function normalizeContact(raw: string | null | undefined): NormalizedContact | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.includes("@")) {
    const e = s.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? { kind: "email", value: e } : null;
  }
  let d = s.replace(/[\s.\-()]/g, "");
  if (d.startsWith("+84")) d = `0${d.slice(3)}`;
  else if (/^84\d{9,10}$/.test(d)) d = `0${d.slice(2)}`;
  return /^0\d{9,10}$/.test(d) ? { kind: "phone", value: d } : null;
}

/** Hash liên hệ (cùng cách băm với crm_customers.phone_hash/email_hash). */
export function contactHash(c: NormalizedContact): string {
  return fileHash(c.value);
}

export function maskContact(c: NormalizedContact): string | null {
  return c.kind === "phone" ? maskPhone(c.value) : maskEmail(c.value);
}

// ---------------------------------------------------------------- Tra trùng

export type PublicResult = "receivable" | "needs_check" | "ineligible";

export interface DuplicateCheck {
  result: PublicResult;
  state: "submitted" | "needs_review";
  crm: { customer_ref: string; display_masked: string; sales_owner_member_id: string | null; existing_customer: boolean } | null;
  open: { id: string; code: string; partner_id: string; state: string; protected_until: string | null; occurred_at: string }[];
  /** Lý do chi tiết: CHỈ cho nhân viên có quyền. */
  reasons: string[];
}

export async function checkDuplicate(read: Read, i: { contactHash: string | null; customerRef: string | null; partnerId: string; at: string; excludeReferralId?: string | null }): Promise<DuplicateCheck> {
  const crm = i.contactHash || i.customerRef
    ? (await read<{ customer_ref: string; display_masked: string; sales_owner_member_id: string | null; existing_customer: boolean }>(
        "SELECT customer_ref, display_masked, sales_owner_member_id, existing_customer FROM crm_customers WHERE ($1::text IS NOT NULL AND (phone_hash = $1 OR email_hash = $1)) OR ($2::text IS NOT NULL AND customer_ref = $2) ORDER BY customer_ref LIMIT 1",
        [i.contactHash, i.customerRef]
      ))[0] ?? null
    : null;
  const refs = [...new Set([crm?.customer_ref, i.customerRef].filter(Boolean) as string[])];
  const open = (await read<{ id: string; code: string; partner_id: string; state: string; protected_until: Date | null; occurred_at: Date }>(
    "SELECT id, code, partner_id, state, protected_until, occurred_at FROM referrals WHERE (($1::text IS NOT NULL AND contact_hash = $1) OR customer_ref = ANY($2::text[])) AND state IN ('submitted','accepted','needs_review') AND (protected_until IS NULL OR protected_until > $3) AND id <> $4 ORDER BY occurred_at, code",
    [i.contactHash, refs, i.at, i.excludeReferralId ?? ""]
  )).map((r) => ({ id: r.id, code: r.code, partner_id: r.partner_id, state: r.state, protected_until: r.protected_until ? new Date(r.protected_until).toISOString() : null, occurred_at: new Date(r.occurred_at).toISOString() }));
  const reasons: string[] = [];
  if (crm) reasons.push(crm.existing_customer ? "Khách đã có trong CRM: CRM quyết định trùng người và phân công sales" : "Liên hệ đã có hồ sơ trong CRM");
  if (open.some((r) => r.partner_id !== i.partnerId)) reasons.push("Khách đang có lead còn hiệu lực của đối tác khác");
  if (open.some((r) => r.partner_id === i.partnerId)) reasons.push("Đối tác đã gửi lead cho khách này và lead còn hiệu lực");
  const hit = reasons.length > 0;
  return { result: hit ? "needs_check" : "receivable", state: hit ? "needs_review" : "submitted", crm, open, reasons };
}

// ---------------------------------------------------------------- Tạo lead

export interface CreateReferralInput {
  tenantId: string;
  actorId: string;
  via: "portal" | "staff";
  partnerId: string;
  membershipId: string;
  customerRef: string | null;
  contact: NormalizedContact | null;
  customerName: string | null;
  need: string;
  channel: string;
  evidenceRef: string;
  consentRef: string;
  note: string | null;
  occurredAt: string;
  at: string;
}

export interface CreatedReferral {
  id: string;
  code: string;
  state: string;
  public_result: PublicResult;
  customer_code: string;
  duplicate: DuplicateCheck;
  lead_case: { id: string; code: string; created: boolean } | null;
}

export async function createReferral(q: Queryable, i: CreateReferralInput): Promise<CreatedReferral> {
  const read = readOf(q);
  const hash = i.contact ? contactHash(i.contact) : null;
  const dup = await checkDuplicate(read, { contactHash: hash, customerRef: i.customerRef, partnerId: i.partnerId, at: i.at });
  const id = newId("ref");
  const code = await nextCode(q, i.tenantId, "RF");
  // Mã khách hiển thị cho đối tác sinh từ mã lead (KHÔNG suy từ CRM để không lộ khách đã có)
  const customerCode = `KH-***${code.slice(-2)}`;
  // Tham chiếu CRM: khách đã có → customer_ref CRM (chỉ máy chủ); chưa có → tham chiếu tạm, CRM gán khi tiếp nhận (LeadAccepted)
  const customerRef = dup.crm?.customer_ref ?? i.customerRef ?? `CRM-PENDING-${code}`;
  const own = dup.open.find((r) => r.partner_id === i.partnerId);
  const other = dup.open.find((r) => r.partner_id !== i.partnerId);
  const flags = i.note ? detectPromptInjection(i.note) : [];
  await q.query(
    `INSERT INTO referrals (id, tenant_id, code, partner_id, membership_id, customer_ref, customer_code, contact_masked, organization, need, channel, consent_ref, evidence_ref, state, public_result, crm_lead_ref, sales_owner_member_id, duplicate_of, protected_until, occurred_at, received_at, decided_by, decided_at, version, contact_hash, note, injection_flags, created_via, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NULL,$16,$17,NULL,$18,$19,NULL,NULL,1,$20,$21,$22,$23,$24)`,
    [id, i.tenantId, code, i.partnerId, i.membershipId, customerRef, customerCode, i.contact ? maskContact(i.contact) : null, i.customerName, i.need, i.channel, i.consentRef, i.evidenceRef, dup.state, dup.result, dup.crm?.sales_owner_member_id ?? null, (other ?? own)?.id ?? null, i.occurredAt, i.at, hash, i.note, flags, i.via, i.actorId]
  );
  let leadCase: CreatedReferral["lead_case"] = null;
  const others = dup.open.filter((r) => r.partner_id !== i.partnerId);
  if (others.length) {
    const existing = (await q.query<{ id: string; code: string }>("SELECT id, code FROM lead_cases WHERE state = 'open' AND referral_ids && $1::text[] ORDER BY created_at LIMIT 1", [others.map((o) => o.id)])).rows[0];
    if (existing) {
      await q.query("UPDATE lead_cases SET referral_ids = array_append(referral_ids, $2), version = version + 1 WHERE id = $1", [existing.id, id]);
      leadCase = { id: existing.id, code: existing.code, created: false };
    } else {
      const lcId = newId("lc");
      const lcCode = await nextCode(q, i.tenantId, "LD");
      await q.query(
        "INSERT INTO lead_cases (id, tenant_id, code, referral_ids, order_line_id, signal, protection_note, state, created_at, version) VALUES ($1,$2,$3,$4,NULL,$5,$6,'open',$7,1)",
        [lcId, i.tenantId, lcCode, [...others.map((o) => o.id), id], "Nhiều đối tác gửi lead cho cùng một khách hàng", others.some((o) => o.state === "accepted") ? "Lead trước đó đã được tiếp nhận và còn trong cửa sổ bảo vệ" : "Lead trước đó đang chờ CRM kiểm tra", i.at]
      );
      leadCase = { id: lcId, code: lcCode, created: true };
    }
  }
  return { id, code, state: dup.state, public_result: dup.result, customer_code: customerCode, duplicate: dup, lead_case: leadCase };
}

// ---------------------------------------------------------------- Quyết định tiếp nhận lead (CRM mô phỏng)

const LEAD_NEXT: Record<string, string[]> = {
  submitted: ["accepted", "needs_review", "rejected"],
  needs_review: ["accepted", "rejected"],
  accepted: ["expired"],
  rejected: [],
  expired: []
};

export function assertLeadTransition(from: string, to: string) {
  if (!LEAD_NEXT[from]?.includes(to)) throw new DomainError("CONFLICT", `Không thể chuyển lead từ "${from}" sang "${to}"`, { context: { from, to, machine: "lead" } });
}

export interface LeadDecisionInput {
  tenantId: string;
  referralId: string;
  decision: "accept" | "reject" | "needs_review";
  reason: string;
  actorId: string;
  at: string;
  expectedVersion: number | null;
  customerRef?: string | null;
  crmLeadRef?: string | null;
  salesOwnerId?: string | null;
}

export interface LeadDecisionResult {
  id: string;
  code: string;
  from: string;
  to: string;
  public_result: PublicResult;
  protected_until: string | null;
  version: number;
  reviews_opened: { code: string; order_line_id: string }[];
  partner_id: string;
}

/** Tiếp nhận / từ chối / chuyển kiểm tra lead. Gọi trong transaction. Lead đang trong hồ sơ LD mở → quyết định tại hồ sơ. */
export async function decideLead(q: Queryable, i: LeadDecisionInput): Promise<LeadDecisionResult> {
  const r = (await q.query<Row>("SELECT * FROM referrals WHERE id = $1 FOR UPDATE", [i.referralId])).rows[0];
  if (!r) throw new DomainError("NOT_FOUND");
  if (i.expectedVersion !== null && Number(r.version) !== i.expectedVersion) throw new DomainError("VERSION_CONFLICT", `Lead ${r.code} đã thay đổi (phiên bản hiện tại ${r.version})`, { currentVersion: Number(r.version) });
  const openCase = (await q.query<{ code: string }>("SELECT code FROM lead_cases WHERE state = 'open' AND $1 = ANY(referral_ids) LIMIT 1", [r.id])).rows[0];
  if (openCase && i.decision !== "needs_review") throw new DomainError("CONFLICT", `Lead ${r.code} đang trong hồ sơ ${openCase.code}: quyết định tại hồ sơ bởi người xét độc lập`, { context: { lead_case: openCase.code } });
  const to = i.decision === "accept" ? "accepted" : i.decision === "reject" ? "rejected" : "needs_review";
  assertLeadTransition(String(r.state), to);
  let protectedUntil: string | null = null;
  const publicResult: PublicResult = to === "accepted" ? "receivable" : to === "rejected" ? "ineligible" : "needs_check";
  let customerRef = String(r.customer_ref);
  if (to === "accepted") {
    if (i.customerRef && customerRef.startsWith("CRM-PENDING-")) customerRef = i.customerRef;
    const m = (await q.query<{ program_id: string }>("SELECT program_id FROM partner_memberships WHERE id = $1", [r.membership_id])).rows[0];
    const occurred = new Date(r.occurred_at).toISOString();
    const pol = m ? await policyAt(q, m.program_id, occurred) : null;
    const days = pol?.rule_json?.lead_protection_days;
    // Thiếu cấu hình bảo vệ → để trống (engine dùng thời hạn của policy tại thời điểm xác nhận đơn), không tự điền
    protectedUntil = typeof days === "number" ? new Date(Date.parse(occurred) + days * DAY).toISOString() : null;
  }
  const salesOwner = i.salesOwnerId ?? (r.sales_owner_member_id as string | null);
  await q.query(
    "UPDATE referrals SET state = $2, public_result = $3, protected_until = COALESCE($4, protected_until), customer_ref = $5, crm_lead_ref = COALESCE($6, crm_lead_ref), sales_owner_member_id = $7, decided_by = $8, decided_at = $9, decision_reason = $10, version = version + 1 WHERE id = $1",
    [r.id, to, publicResult, protectedUntil, customerRef, to === "accepted" ? i.crmLeadRef ?? `CRM-LEAD-${r.code}` : null, salesOwner, i.actorId, i.at, i.reason]
  );
  const reviews: { code: string; order_line_id: string }[] = [];
  if (to === "accepted") reviews.push(...(await openLateLeadReviews(q, i.tenantId, { ...r, customer_ref: customerRef, protected_until: protectedUntil }, i.actorId, i.at)));
  return { id: String(r.id), code: String(r.code), from: String(r.state), to, public_result: publicResult, protected_until: protectedUntil, version: Number(r.version) + 1, reviews_opened: reviews, partner_id: String(r.partner_id) };
}

/**
 * Lead tới muộn: đơn của cùng khách đã có quyết định attribution trước khi lead được ghi nhận, xác nhận trong cửa sổ bảo vệ của lead,
 * người hưởng khác đối tác này → mở attribution_reviews (KHÔNG sửa quyết định đã khoá).
 */
async function openLateLeadReviews(q: Queryable, tenantId: string, r: Row, actorId: string, at: string): Promise<{ code: string; order_line_id: string }[]> {
  const occurred = new Date(r.occurred_at).toISOString();
  const received = new Date(r.received_at).toISOString();
  const until = r.protected_until ? String(r.protected_until) : null;
  const lines = (await q.query<{ id: string; partner_id: string | null; attribution_state: string; confirmed_at: Date; decided_at: Date | null }>(
    "SELECT ol.id, ol.partner_id, ol.attribution_state, ol.confirmed_at, ad.decided_at FROM order_lines ol LEFT JOIN attribution_decisions ad ON ad.id = ol.attribution_decision_id WHERE ol.customer_ref = $1 AND ol.confirmed_at >= $2 AND ($3::timestamptz IS NULL OR ol.confirmed_at <= $3) AND ol.attribution_state IN ('locked','none') AND ol.order_status = 'confirmed'",
    [r.customer_ref, occurred, until]
  )).rows;
  const out: { code: string; order_line_id: string }[] = [];
  for (const l of lines) {
    if (l.partner_id === r.partner_id) continue;
    if (l.decided_at && new Date(l.decided_at).getTime() > Date.parse(received)) continue;
    const dup = (await q.query("SELECT 1 FROM attribution_reviews WHERE order_line_id = $1 AND state = 'open' AND evidence @> $2::jsonb", [l.id, JSON.stringify([{ id: r.code }])])).rows[0];
    if (dup) continue;
    const code = await nextCode(q, tenantId, "AR");
    const evidence = [{ id: String(r.code), kind: "lead", partner_id: String(r.partner_id), occurred_at: occurred, received_at: received, late: true, eligible: null, reason: "Lead được tiếp nhận sau khi dòng đã có quyết định attribution (bằng chứng đến muộn)" }];
    await q.query("INSERT INTO attribution_reviews (id, tenant_id, code, order_line_id, requested_partner_id, evidence, reason, state, outcome, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',NULL,$8,$9,1)", [newId("arv"), tenantId, code, l.id, r.partner_id, JSON.stringify(evidence), "Bằng chứng lead đến muộn sau khi khoá attribution: mở xem xét, không tự đổi người hưởng", actorId, at]);
    out.push({ code, order_line_id: l.id });
  }
  return out;
}

/** Lead của khách này có đang thuộc hồ sơ LD mở nào không. */
export async function openLeadCaseOf(read: Read, referralId: string): Promise<{ id: string; code: string } | null> {
  return (await read<{ id: string; code: string }>("SELECT id, code FROM lead_cases WHERE state = 'open' AND $1 = ANY(referral_ids) LIMIT 1", [referralId]))[0] ?? null;
}

// ---------------------------------------------------------------- Sự kiện CRM (LeadAccepted / LeadRejected)

/**
 * CRM gửi kết quả tiếp nhận lead (adapter thật ánh xạ theo hợp đồng sự kiện của CRM thực tế).
 * Payload mô phỏng: LeadAccepted { referral_code, customer_ref?, crm_lead_ref?, sales_owner_member_id? }, LeadRejected { referral_code, reason? }.
 * Payload sai → rejected (không ném lỗi, không đổi dữ liệu).
 */
async function handleCrmLead(q: Queryable, ev: { event_id: string; event_type: string; payload: Record<string, any>; producer: string }, d: { tenantId: string; at: string }) {
  const p = ev.payload ?? {};
  const code = typeof p.referral_code === "string" ? p.referral_code : null;
  if (!code) return { status: "rejected" as const, result: { reason: "Thiếu referral_code" } };
  const r = (await q.query<{ id: string; state: string }>("SELECT id, state FROM referrals WHERE code = $1 OR id = $1", [code])).rows[0];
  if (!r) return { status: "rejected" as const, result: { reason: `Không có lead ${code}` } };
  const to = ev.event_type === "LeadAccepted" ? "accepted" : "rejected";
  if (r.state === to) return { status: "processed" as const, result: { referral: code, note: "Đã ở trạng thái này" } };
  if (!LEAD_NEXT[r.state]?.includes(to)) return { status: "rejected" as const, result: { reason: `Lead ${code} đang ${r.state}, không chuyển sang ${to}` } };
  const openCase = (await q.query<{ code: string }>("SELECT code FROM lead_cases WHERE state = 'open' AND $1 = ANY(referral_ids) LIMIT 1", [r.id])).rows[0];
  if (openCase) return { status: "exception" as const, result: { reason: `Lead đang trong hồ sơ ${openCase.code}; cần người xét độc lập quyết định` } };
  const res = await decideLead(q, { tenantId: d.tenantId, referralId: r.id, decision: to === "accepted" ? "accept" : "reject", reason: typeof p.reason === "string" ? p.reason.slice(0, 500) : to === "accepted" ? "CRM tiếp nhận lead" : "CRM từ chối lead", actorId: `system:${ev.producer}`, at: d.at, expectedVersion: null, customerRef: typeof p.customer_ref === "string" ? p.customer_ref : null, crmLeadRef: typeof p.crm_lead_ref === "string" ? p.crm_lead_ref : null, salesOwnerId: typeof p.sales_owner_member_id === "string" ? p.sales_owner_member_id : null });
  await writeAudit(q, { tenant_id: d.tenantId, actor_id: `system:${ev.producer}`, actor_name: "CRM", actor_type: "system", action: `lead.${to}`, object_type: "referral", object_id: res.id, summary: `${res.code}: ${res.from} → ${res.to} theo sự kiện ${ev.event_type}`, trace_id: `corr_${ev.event_id}`, at: d.at });
  await writeOutbox(q, { tenant_id: d.tenantId, aggregate_type: "referral", aggregate_id: res.id, aggregate_version: res.version, type: to === "accepted" ? "LeadAcceptedApplied" : "LeadRejectedApplied", payload: { id: res.id, version: res.version }, correlation_id: `corr_${ev.event_id}`, at: d.at });
  return { status: "processed" as const, result: { referral: res.code, state: res.to, reviews_opened: res.reviews_opened.map((x) => x.code) } };
}

registerSourceHandler("LeadAccepted", (q, ev, d) => handleCrmLead(q, ev, d));
registerSourceHandler("LeadRejected", (q, ev, d) => handleCrmLead(q, ev, d));
