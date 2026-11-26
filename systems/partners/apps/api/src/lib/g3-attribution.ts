/**
 * G3 · QUYẾT ĐỊNH ATTRIBUTION THỦ CÔNG VÀ YÊU CẦU XEM XÉT (đặc tả mục 6, 15; master prompt "ATTRIBUTION"; AC12, AC18).
 *
 * - Một người hưởng mỗi dòng. Quyết định mới = revision mới bất biến (writeAttribution); KHÔNG sửa revision cũ.
 * - Đổi người hưởng: đảo phần đã ghi cho người hưởng cũ (Holding → Available; Paid → Recover + recoverable, không tự rút tiền;
 *   đang giữ cho lệnh chi → chặn, xử lý lệnh chi trước) rồi recomputeLine cho người hưởng mới: một cơ sở doanh thu không trả hai lần.
 * - Dòng đã khoá chỉ đổi qua yêu cầu xem xét đang mở (bằng chứng đến muộn, coupon gắn sau khoá, khiếu nại). Không có yêu cầu → ATTRIBUTION_LOCKED.
 * - Người quyết định độc lập: không phải người đề nghị xem xét, người gửi lead đang tranh chấp, người phụ trách đối tác đang đề nghị, sales owner;
 *   nếu hồ sơ LD đã phân công người xét thì chỉ người đó quyết định.
 * - Khoá theo transaction trên order_lines (SELECT ... FOR UPDATE) + expected_revision: revision cũ → VERSION_CONFLICT.
 * Hàm nhận q của transaction.
 */
import type { Queryable, Row } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { assertTransition, newId, planReversal } from "@taki/domain";
import { nextCode } from "./codes";
import { lineBalances, postEntry, recomputeLine, type PostedEntry, type RecomputeResult } from "./ledger";
import { writeAttribution } from "./engine";
import { readOf, type Read } from "./g3-lead";

export interface EvidenceItem {
  id: string;
  kind: string;
  partner_id: string | null;
  eligible: boolean | null;
  reason: string | null;
  source: "decision" | "review" | "lead_case";
  source_ref: string | null;
  late: boolean;
  occurred_at: string | null;
  received_at: string | null;
}

function asArray(v: unknown): Record<string, any>[] {
  if (Array.isArray(v)) return v as Record<string, any>[];
  if (v && typeof v === "object" && Array.isArray((v as any).considered)) return (v as any).considered;
  return [];
}

/** Mọi bằng chứng đã biết của dòng: tập đã xét ở các revision, bằng chứng của yêu cầu xem xét, lead trong hồ sơ LD. */
export async function knownEvidence(read: Read, lineId: string): Promise<Map<string, EvidenceItem>> {
  const out = new Map<string, EvidenceItem>();
  const put = (e: EvidenceItem) => {
    if (!out.has(e.id)) out.set(e.id, e);
  };
  for (const d of await read<{ revision: number; evidence: unknown }>("SELECT revision, evidence FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision", [lineId])) {
    for (const e of asArray(d.evidence)) if (e?.id) put({ id: String(e.id), kind: String(e.kind ?? ""), partner_id: e.partner_id ?? null, eligible: typeof e.eligible === "boolean" ? e.eligible : null, reason: e.reason ?? null, source: "decision", source_ref: `r${d.revision}`, late: Boolean(e.late), occurred_at: e.occurred_at ?? null, received_at: e.received_at ?? null });
  }
  for (const r of await read<{ code: string; evidence: unknown }>("SELECT code, evidence FROM attribution_reviews WHERE order_line_id = $1 ORDER BY created_at", [lineId])) {
    for (const e of asArray(r.evidence)) if (e?.id) put({ id: String(e.id), kind: String(e.kind ?? ""), partner_id: e.partner_id ?? null, eligible: typeof e.eligible === "boolean" ? e.eligible : null, reason: e.reason ?? null, source: "review", source_ref: r.code, late: Boolean(e.late ?? true), occurred_at: e.occurred_at ?? null, received_at: e.received_at ?? null });
  }
  const cases = await read<{ code: string; referral_ids: string[] }>("SELECT code, referral_ids FROM lead_cases WHERE order_line_id = $1", [lineId]);
  const ids = cases.flatMap((c) => c.referral_ids ?? []);
  if (ids.length) {
    for (const r of await read<{ id: string; code: string; partner_id: string; state: string; occurred_at: Date; received_at: Date }>("SELECT id, code, partner_id, state, occurred_at, received_at FROM referrals WHERE id = ANY($1::text[])", [ids])) {
      const c = cases.find((x) => x.referral_ids.includes(r.id));
      put({ id: r.code, kind: "lead", partner_id: r.partner_id, eligible: r.state === "accepted", reason: r.state === "accepted" ? "Lead được CRM chấp nhận" : `Lead ${r.state}`, source: "lead_case", source_ref: c?.code ?? null, late: false, occurred_at: new Date(r.occurred_at).toISOString(), received_at: new Date(r.received_at).toISOString() });
    }
  }
  return out;
}

/** Người không được quyết định (đang là một bên của đề nghị/tranh chấp) kèm lý do. */
export async function conflictedMembers(read: Read, i: { lineId: string | null; partnerIds: string[]; referralIds: string[] }): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const partnerIds = [...new Set(i.partnerIds.filter(Boolean))];
  if (partnerIds.length) for (const p of await read<{ code: string; owner_member_id: string | null }>("SELECT code, owner_member_id FROM partners WHERE id = ANY($1::text[])", [partnerIds])) if (p.owner_member_id) out.set(p.owner_member_id, `Người phụ trách đối tác ${p.code} đang đề nghị`);
  if (i.referralIds.length) {
    for (const r of await read<{ code: string; created_by: string | null; sales_owner_member_id: string | null }>("SELECT code, created_by, sales_owner_member_id FROM referrals WHERE id = ANY($1::text[])", [i.referralIds])) {
      if (r.created_by && !out.has(r.created_by)) out.set(r.created_by, `Người gửi lead ${r.code} đang tranh chấp`);
      if (r.sales_owner_member_id && !out.has(r.sales_owner_member_id)) out.set(r.sales_owner_member_id, `Sales phụ trách khách của lead ${r.code}`);
    }
  }
  if (i.lineId) for (const r of await read<{ code: string; created_by: string }>("SELECT code, created_by FROM attribution_reviews WHERE order_line_id = $1 AND state = 'open'", [i.lineId])) if (!out.has(r.created_by)) out.set(r.created_by, `Người đề nghị xem xét ${r.code}`);
  return out;
}

/** Bối cảnh quyết định của một dòng (đọc trước transaction để kiểm quyền và độc lập). */
export async function decisionContext(read: Read, lineId: string) {
  const reviews = await read<{ id: string; code: string; requested_partner_id: string | null; created_by: string }>("SELECT id, code, requested_partner_id, created_by FROM attribution_reviews WHERE order_line_id = $1 AND state = 'open' ORDER BY created_at", [lineId]);
  const cases = await read<{ id: string; code: string; referral_ids: string[]; reviewer_member_id: string | null; version: number }>("SELECT id, code, referral_ids, reviewer_member_id, version FROM lead_cases WHERE order_line_id = $1 AND state = 'open' ORDER BY created_at", [lineId]);
  const known = await knownEvidence(read, lineId);
  const referralIds = cases.flatMap((c) => c.referral_ids);
  const claimantPartners = [...new Set([...reviews.map((r) => r.requested_partner_id), ...[...known.values()].filter((e) => e.source !== "decision" || e.eligible).map((e) => e.partner_id)].filter(Boolean) as string[])];
  const conflicts = await conflictedMembers(read, { lineId, partnerIds: claimantPartners, referralIds });
  return { reviews, cases, known, conflicts, claimantPartners };
}

export interface ApplyDecisionInput {
  tenantId: string;
  lineId: string;
  expectedRevision: number | null;
  winnerPartnerId: string | null;
  evidenceRefs: string[];
  reason: string;
  reasonCode: string;
  decidedBy: string;
  at: string;
  /** Quyết định trên dòng đã khoá chỉ được phép khi có yêu cầu xem xét đang mở. */
  requireReviewWhenLocked?: boolean;
}

export interface ApplyDecisionResult {
  order_line_id: string;
  order_id: string;
  previous: { revision: number; state: string; partner_id: string | null };
  decision: { id: string; revision: number; state: string; rule: string; partner_id: string | null; membership_id: string | null };
  reversal: PostedEntry[];
  recoverables: string[];
  recompute: RecomputeResult | null;
  reviews: { code: string; state: string; outcome: string }[];
  lead_cases: string[];
  line_version: number;
}

/** Áp quyết định attribution thủ công trong transaction (đã kiểm quyền, độc lập ở route). */
export async function applyAttributionDecision(q: Queryable, i: ApplyDecisionInput): Promise<ApplyDecisionResult> {
  const read = readOf(q);
  const line = (await q.query<Row>("SELECT * FROM order_lines WHERE id = $1 FOR UPDATE", [i.lineId])).rows[0];
  if (!line) throw new DomainError("NOT_FOUND");
  const cur = (await q.query<{ id: string; revision: number; state: string; winner_partner_id: string | null; evidence: unknown }>("SELECT id, revision, state, winner_partner_id, evidence FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision DESC LIMIT 1", [i.lineId])).rows[0];
  const curRevision = cur ? Number(cur.revision) : 0;
  if (i.expectedRevision !== null && curRevision !== i.expectedRevision) throw new DomainError("VERSION_CONFLICT", `Attribution dòng ${i.lineId} đã có revision ${curRevision} (bạn quyết định trên revision ${i.expectedRevision})`, { currentVersion: curRevision, context: { current_revision: curRevision } });
  const fromState = String(line.attribution_state);
  if (fromState === "risk_review") throw new DomainError("CONFLICT", "Dòng đang kiểm tra rủi ro: quyết định tại hồ sơ rủi ro, không đổi attribution ở đây");
  const openReviews = (await q.query<{ id: string; code: string; requested_partner_id: string | null }>("SELECT id, code, requested_partner_id FROM attribution_reviews WHERE order_line_id = $1 AND state = 'open' ORDER BY created_at", [i.lineId])).rows;
  if ((fromState === "locked" || fromState === "none") && (i.requireReviewWhenLocked ?? true) && !openReviews.length) throw new DomainError("ATTRIBUTION_LOCKED", "Attribution đã khoá; thay đổi chỉ đi qua yêu cầu xem xét có bằng chứng (bằng chứng đến muộn, coupon sau khoá hoặc khiếu nại)");
  const toState = i.winnerPartnerId ? "locked" : "none";
  if (toState !== fromState) assertTransition("attribution", fromState, toState);

  // Bằng chứng tham chiếu phải thuộc tập đã biết của dòng; người hưởng mới phải có ít nhất một bằng chứng của chính mình
  const known = await knownEvidence(read, i.lineId);
  const missing = i.evidenceRefs.filter((r) => !known.has(r));
  if (missing.length) throw new DomainError("VALIDATION_FAILED", `Bằng chứng không thuộc dòng ${i.lineId}: ${missing.join(", ")}`, { fieldErrors: { evidence_refs: `Không có trong tập bằng chứng của dòng: ${missing.join(", ")}` } });
  let membershipId: string | null = null;
  if (i.winnerPartnerId) {
    const own = i.evidenceRefs.map((r) => known.get(r)!).filter((e) => e.partner_id === i.winnerPartnerId);
    if (!own.length) throw new DomainError("VALIDATION_FAILED", "Người hưởng phải có ít nhất một bằng chứng của chính mình trong evidence_refs", { fieldErrors: { evidence_refs: "Thiếu bằng chứng của người hưởng" } });
    membershipId = await winnerMembership(q, i.winnerPartnerId, own.map((e) => e.id), line.policy_version_id as string | null, line.membership_id as string | null, line.partner_id as string | null);
  }
  const newRevision = curRevision + 1;
  const key = `attr:${i.lineId}:r${newRevision}`;

  // Đổi người hưởng hoặc bỏ người hưởng: đảo phần đã ghi cho người hưởng cũ
  const oldPartner = (line.partner_id as string | null) ?? null;
  const reversal: PostedEntry[] = [];
  const recoverables: string[] = [];
  if (oldPartner && oldPartner !== i.winnerPartnerId) {
    const bal = await lineBalances(q, i.lineId, oldPartner);
    if (bal.earned_net > 0n) {
      const plan = planReversal(bal, bal.earned_net);
      if (plan.blocked_reserved > 0n) throw new DomainError("CONFLICT", "Hoa hồng của dòng đang được giữ cho lệnh chi: xử lý lệnh chi (huỷ giữ hoặc có kết quả xác định) trước khi đổi người hưởng", { context: { reserved_minor: plan.blocked_reserved.toString() } });
      for (const p of plan.entries) {
        const e = await postEntry(q, i.tenantId, { partner_id: oldPartner, order_line_id: i.lineId, policy_version_id: line.policy_version_id, type: p.type, amount: p.amount, from_bucket: p.from_bucket, to_bucket: p.to_bucket, source_key: `${key}:${oldPartner}:${p.type}:${p.from_bucket ?? p.to_bucket}`, source_ref: `ATTR-${line.order_id}-r${newRevision}`, target_after: 0, reason: p.type === "Recover" ? "Đổi người hưởng sau khi đã chi: khoản phải thu hồi hoặc bù trừ theo thoả thuận; không tự rút tiền" : "Đổi người hưởng theo quyết định attribution: đảo phần đã ghi cho người hưởng cũ", actor_id: i.decidedBy, occurred_at: i.at });
        reversal.push(e);
        if (p.type === "Recover" && !e.duplicate) {
          const code = await nextCode(q, i.tenantId, "RCV");
          await q.query("INSERT INTO recoverables (id, tenant_id, code, partner_id, order_line_id, refund_ref, entry_id, amount_minor, treatment, state, note, created_at) VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,'pending_decision','open',$8,$9)", [newId("rcv"), i.tenantId, code, oldPartner, i.lineId, e.id, p.amount.toString(), "Đổi người hưởng sau khi đã chi: chờ quyết định thu hồi/bù trừ theo thoả thuận", i.at]);
          recoverables.push(code);
        }
      }
    }
  }

  const prevEvidence = asArray(cur?.evidence);
  const reviewEvidence = [...known.values()].filter((e) => e.source !== "decision").map((e) => ({ id: e.id, kind: e.kind, partner_id: e.partner_id, eligible: e.eligible, reason: e.reason, late: e.late, source: e.source, source_ref: e.source_ref }));
  const evidence = [...prevEvidence.map((e) => ({ ...e })), ...reviewEvidence.filter((e) => !prevEvidence.some((p) => p.id === e.id))].map((e) => ({ ...e, selected: i.evidenceRefs.includes(String(e.id)) }));
  const written = await writeAttribution(q, i.tenantId, i.lineId, { state: toState, rule: toState === "locked" ? "manual" : "none", winner_partner_id: i.winnerPartnerId, winner_membership_id: membershipId, winner_evidence_id: i.winnerPartnerId ? i.evidenceRefs.find((r) => known.get(r)?.partner_id === i.winnerPartnerId) ?? null : null, policy_version_id: (line.policy_version_id as string | null) ?? null, evidence, reason_code: i.reasonCode, reason: i.reason, decided_by: i.decidedBy, at: i.at });

  const recompute = i.winnerPartnerId ? await recomputeLine(q, i.tenantId, i.lineId, { sourceKey: key, sourceRef: `ATTR-${line.order_id}-r${written.revision}`, actorId: i.decidedBy, at: i.at, originAt: i.at }) : null;

  const reviews: ApplyDecisionResult["reviews"] = [];
  for (const r of openReviews) {
    const changed = oldPartner !== i.winnerPartnerId;
    const accepted = changed && r.requested_partner_id === i.winnerPartnerId;
    const outcome = accepted ? `Chấp nhận: người hưởng mới theo revision ${written.revision}` : i.winnerPartnerId ? `Giữ người hưởng theo revision ${written.revision}` : `Không ghi nhận người hưởng (revision ${written.revision})`;
    const st = accepted ? "resolved" : "rejected";
    await q.query("UPDATE attribution_reviews SET state = $2, outcome = $3, decided_by = $4, decided_at = $5, version = version + 1 WHERE id = $1", [r.id, st, outcome, i.decidedBy, i.at]);
    reviews.push({ code: r.code, state: st, outcome });
  }
  const winnerRef = i.winnerPartnerId ? (await q.query<{ id: string }>("SELECT id FROM referrals WHERE code = ANY($1::text[]) AND partner_id = $2 ORDER BY occurred_at LIMIT 1", [i.evidenceRefs, i.winnerPartnerId])).rows[0]?.id ?? null : null;
  const cases = (await q.query<{ code: string }>("UPDATE lead_cases SET state = 'resolved', decision = $2, decision_reason = $3, decided_at = $4, winner_referral_id = $5, attribution_revision = $6, reviewer_member_id = COALESCE(reviewer_member_id, $7), version = version + 1 WHERE order_line_id = $1 AND state = 'open' RETURNING code", [i.lineId, toState === "locked" ? "award" : "no_attribution", i.reason, i.at, winnerRef, written.revision, i.decidedBy])).rows.map((r) => r.code);
  const lineVersion = (await q.query<{ version: number }>("SELECT version FROM order_lines WHERE id = $1", [i.lineId])).rows[0]?.version ?? 0;
  return {
    order_line_id: i.lineId,
    order_id: String(line.order_id),
    previous: { revision: curRevision, state: fromState, partner_id: oldPartner },
    decision: { id: written.id, revision: written.revision, state: toState, rule: toState === "locked" ? "manual" : "none", partner_id: i.winnerPartnerId, membership_id: membershipId },
    reversal,
    recoverables,
    recompute,
    reviews,
    lead_cases: cases,
    line_version: Number(lineVersion)
  };
}

/** Membership của người hưởng: theo bằng chứng (lead/touchpoint) → membership hiện có của dòng → membership cùng chương trình của policy. */
async function winnerMembership(q: Queryable, partnerId: string, refs: string[], policyVersionId: string | null, lineMembership: string | null, linePartner: string | null): Promise<string> {
  const fromLead = (await q.query<{ membership_id: string }>("SELECT membership_id FROM referrals WHERE code = ANY($1::text[]) AND partner_id = $2 LIMIT 1", [refs, partnerId])).rows[0];
  if (fromLead) return fromLead.membership_id;
  const tpIds = refs.map((r) => (r.includes("@") ? r.split("@")[1] : null)).filter(Boolean) as string[];
  if (tpIds.length) {
    const tp = (await q.query<{ membership_id: string | null }>("SELECT membership_id FROM touchpoints WHERE id = ANY($1::text[]) AND partner_id = $2 AND membership_id IS NOT NULL LIMIT 1", [tpIds, partnerId])).rows[0];
    if (tp?.membership_id) return tp.membership_id;
    const cp = (await q.query<{ membership_id: string }>("SELECT membership_id FROM coupons WHERE code = ANY($1::text[]) AND partner_id = $2 LIMIT 1", [refs.map((r) => r.split("@")[0]), partnerId])).rows[0];
    if (cp) return cp.membership_id;
  }
  if (lineMembership && linePartner === partnerId) return lineMembership;
  const m = (await q.query<{ id: string }>("SELECT m.id FROM partner_memberships m WHERE m.partner_id = $1 AND ($2::text IS NULL OR m.program_id = (SELECT program_id FROM policy_versions WHERE id = $2)) ORDER BY (m.state = 'active') DESC, m.created_at LIMIT 1", [partnerId, policyVersionId])).rows[0];
  if (!m) throw new DomainError("VALIDATION_FAILED", "Người hưởng không có membership trong chương trình của dòng", { fieldErrors: { winner_id: "Không có membership phù hợp" } });
  return m.id;
}

// ---------------------------------------------------------------- Yêu cầu xem xét (coupon gắn sau khoá, bằng chứng đến muộn)

export async function openReview(q: Queryable, i: { tenantId: string; lineId: string; requestedPartnerId: string | null; evidence: Record<string, unknown>[]; reason: string; createdBy: string; at: string }): Promise<{ id: string; code: string }> {
  const id = newId("arv");
  const code = await nextCode(q, i.tenantId, "AR");
  await q.query("INSERT INTO attribution_reviews (id, tenant_id, code, order_line_id, requested_partner_id, evidence, reason, state, outcome, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',NULL,$8,$9,1)", [id, i.tenantId, code, i.lineId, i.requestedPartnerId, JSON.stringify(i.evidence), i.reason, i.createdBy, i.at]);
  return { id, code };
}
