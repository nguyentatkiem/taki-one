/**
 * BỘ XỬ LÝ SỰ KIỆN NGUỒN của engine hoa hồng (đặc tả mục 6, 7, 13; AC15-AC24, AC28):
 *  - OrderConfirmed: snapshot dòng hàng, GHIM policy hiệu lực tại order_confirmed_at, membership và attribution (decideAttribution với
 *    toàn bộ bằng chứng: lead CRM chấp nhận còn bảo vệ → coupon hợp lệ → click cuối trong cửa sổ; đồng hạng → pending_review).
 *  - ReceiptReconciled: phân bổ tiền thu theo dòng (unique event+line); thiếu phân bổ dòng → PendingData, KHÔNG chia đều (AC23).
 *  - LineAllocationChanged: bổ sung/điều chỉnh phân bổ cho dòng PendingData.
 *  - RefundConfirmed: phân bổ hoàn theo dòng → đảo theo target mới (Holding → Available → Reserved: ngoại lệ → Paid: Recover).
 * Mọi bút toán dùng event_id làm business key → replay không tạo tiền trùng. Thời điểm gốc (occurred_at) quyết định kỳ;
 * kỳ đã chốt → ghi kỳ mở kế tiếp với period_of_origin (AC28).
 * Payload mô phỏng (adapter thật cần schema theo hệ thống thực tế):
 *   OrderConfirmed { order_id, customer_ref, customer_code?, confirmed_at?, program_code?, lines: [{ line_id, product_code, product_name?, eligible_value_minor, service_eligible?, hold_until? }] }
 *   ReceiptReconciled { payment_ref, amount_minor?, allocations?: [{ line_id, amount_minor }] }
 *   LineAllocationChanged { payment_ref, allocations: [{ line_id, amount_minor }] }
 *   RefundConfirmed { refund_ref, allocations: [{ line_id, amount_minor }] }
 */
import type { Queryable } from "@taki/db";
import { decideAttribution, localParts, newId, type AttributionPolicy, type EvidenceCandidate } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";
import { nextCode } from "./codes";
import { recomputeLine, type RecomputeResult } from "./ledger";
import { registerSourceHandler, type InboxEvent } from "./source-events";

/** Policy hiệu lực của chương trình tại thời điểm (ghim vào đơn). */
export async function policyAt(q: Queryable, programId: string, atIso: string): Promise<{ id: string; policy_code: string; version: number; rule_json: any } | null> {
  return (await q.query<{ id: string; policy_code: string; version: number; rule_json: any }>("SELECT id, policy_code, version, rule_json FROM policy_versions WHERE program_id = $1 AND state IN ('active','scheduled','retired') AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2) ORDER BY effective_from DESC LIMIT 1", [programId, atIso])).rows[0] ?? null;
}

export function attributionPolicyOf(rule: any): AttributionPolicy {
  return {
    priority: rule?.attribution_priority ?? ["accepted_protected_lead", "valid_coupon", "last_eligible_click"],
    lead_protection_days: Number(rule?.lead_protection_days ?? 14),
    click_window_days: Number(rule?.click_window_days ?? 30),
    max_recipients_per_line: Number(rule?.max_recipients_per_line ?? 1)
  };
}

/** Bằng chứng cho một khách: lead (referrals), coupon áp dụng, click/UTM (touchpoints). Membership kiểm tại thời điểm xác nhận. */
export async function gatherEvidence(q: Queryable, customerRef: string, confirmedAt: string, couponCode?: string | null): Promise<EvidenceCandidate[]> {
  const out: EvidenceCandidate[] = [];
  const refs = (await q.query<{ code: string; partner_id: string; membership_id: string; occurred_at: Date; received_at: Date; state: string; protected_until: Date | null; m_state: string; p_status: string }>(
    "SELECT r.code, r.partner_id, r.membership_id, r.occurred_at, r.received_at, r.state, r.protected_until, m.state AS m_state, p.status AS p_status FROM referrals r JOIN partner_memberships m ON m.id = r.membership_id JOIN partners p ON p.id = r.partner_id WHERE r.customer_ref = $1", [customerRef])).rows;
  for (const r of refs) out.push({ id: r.code, kind: "lead", partner_id: r.partner_id, membership_id: r.membership_id, occurred_at: new Date(r.occurred_at).toISOString(), received_at: new Date(r.received_at).toISOString(), valid: r.state === "accepted", invalid_reason: r.state === "accepted" ? null : `Lead chưa được CRM chấp nhận (${r.state})`, protected_until: r.protected_until ? new Date(r.protected_until).toISOString() : null, membership_active: r.m_state === "active" && r.p_status === "active" });
  const tps = (await q.query<{ id: string; kind: string; partner_id: string; membership_id: string | null; occurred_at: Date; received_at: Date; valid: boolean; invalid_reason: string | null; consent: boolean; label: string | null; m_state: string | null }>(
    "SELECT t.id, t.kind, t.partner_id, t.membership_id, t.occurred_at, t.received_at, t.valid, t.invalid_reason, t.consent, COALESCE(c.code, l.code) AS label, m.state AS m_state FROM touchpoints t LEFT JOIN coupons c ON c.id = t.coupon_id LEFT JOIN referral_links l ON l.id = t.link_id LEFT JOIN partner_memberships m ON m.id = t.membership_id WHERE t.customer_ref = $1", [customerRef])).rows;
  for (const t of tps) {
    const kind = t.kind === "coupon_applied" ? "coupon" : t.kind === "click" ? "click" : "utm";
    out.push({ id: `${t.label ?? "UTM"}@${t.id}`, kind: kind as EvidenceCandidate["kind"], partner_id: t.partner_id, membership_id: t.membership_id, occurred_at: new Date(t.occurred_at).toISOString(), received_at: new Date(t.received_at).toISOString(), valid: t.valid && (kind !== "click" || t.consent), invalid_reason: t.invalid_reason ?? (kind === "click" && !t.consent ? "Thiếu consent tracking: ghi thiếu căn cứ" : null), membership_active: t.m_state ? t.m_state === "active" : undefined });
  }
  if (couponCode) {
    const c = (await q.query<{ code: string; partner_id: string; membership_id: string; state: string; valid_from: Date; valid_to: Date }>("SELECT code, partner_id, membership_id, state, valid_from, valid_to FROM coupons WHERE code = $1", [couponCode])).rows[0];
    if (c && !out.some((e) => e.id.startsWith(`${c.code}@`))) {
      const okTime = Date.parse(confirmedAt) >= new Date(c.valid_from).getTime() && Date.parse(confirmedAt) <= new Date(c.valid_to).getTime();
      out.push({ id: `${c.code}@order`, kind: "coupon", partner_id: c.partner_id, membership_id: c.membership_id, occurred_at: confirmedAt, valid: c.state === "active" && okTime, invalid_reason: c.state !== "active" ? `Coupon ${c.state}` : okTime ? null : "Coupon ngoài thời gian hiệu lực" });
    }
  }
  return out;
}

/** Ghi quyết định attribution (revision mới, bất biến) và trỏ dòng tới revision đó. Gọi trong transaction. */
export async function writeAttribution(q: Queryable, tenantId: string, lineId: string, d: { state: string; rule: string; winner_partner_id: string | null; winner_membership_id: string | null; winner_evidence_id: string | null; policy_version_id: string | null; evidence: unknown; reason_code: string; reason: string | null; decided_by: string; at: string }): Promise<{ id: string; revision: number }> {
  const prev = (await q.query<{ id: string; revision: number }>("SELECT id, revision FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision DESC LIMIT 1", [lineId])).rows[0];
  const revision = (prev?.revision ?? 0) + 1;
  const id = newId("atd");
  await q.query("INSERT INTO attribution_decisions (id, tenant_id, order_line_id, revision, state, rule, winner_partner_id, winner_membership_id, winner_evidence_id, policy_version_id, evidence, reason_code, reason, decided_by, decided_at, supersedes_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)", [id, tenantId, lineId, revision, d.state, d.rule, d.winner_partner_id, d.winner_membership_id, d.winner_evidence_id, d.policy_version_id, JSON.stringify(d.evidence), d.reason_code, d.reason, d.decided_by, d.at, prev?.id ?? null]);
  await q.query("UPDATE order_lines SET attribution_state = $2, attribution_decision_id = $3, partner_id = $4, membership_id = $5, updated_at = $6, version = version + 1 WHERE id = $1", [lineId, d.state, id, d.winner_partner_id, d.winner_membership_id, d.at]);
  return { id, revision };
}

async function recomputeMany(q: Queryable, tenantId: string, lineIds: string[], ev: InboxEvent, sourceRef: string | null, at: string): Promise<RecomputeResult[]> {
  const out: RecomputeResult[] = [];
  for (const id of lineIds) out.push(await recomputeLine(q, tenantId, id, { sourceKey: ev.event_id, sourceRef, actorId: `system:${ev.producer}`, at, originAt: ev.occurred_at }));
  return out;
}

registerSourceHandler("OrderConfirmed", async (q, ev, d) => {
  const p = ev.payload as { order_id: string; customer_ref: string; customer_code?: string; confirmed_at?: string; program_code?: string; coupon_code?: string | null; lines: { line_id: string; product_code: string; product_name?: string; eligible_value_minor: number; service_eligible?: boolean; hold_until?: string | null }[] };
  if (!p?.order_id || !p.customer_ref || !Array.isArray(p.lines) || !p.lines.length) return { status: "rejected", result: { reason: "Payload OrderConfirmed thiếu order_id, customer_ref hoặc lines" } };
  const confirmedAt = p.confirmed_at ?? ev.occurred_at;
  const program = (await q.query<{ id: string; code: string }>("SELECT id, code FROM programs WHERE code = $1 OR ($1 IS NULL AND state = 'active') ORDER BY code LIMIT 1", [p.program_code ?? null])).rows[0];
  const policy = program ? await policyAt(q, program.id, confirmedAt) : null;
  const evidence = await gatherEvidence(q, p.customer_ref, confirmedAt, p.coupon_code ?? null);
  const decided = policy ? decideAttribution(evidence, confirmedAt, attributionPolicyOf(policy.rule_json)) : { state: "none" as const, rule: "none" as const, winner: null, considered: [], reason_code: "no_policy" };
  // Tỷ lệ ghim: theo cấp đã chốt cho kỳ (partner_tiers, cấp kỳ trước áp dụng kỳ sau) nếu cấp đó CÓ tỷ lệ cấu hình; không thì theo policy
  let rateBps: number | null = policy ? Number(policy.rule_json?.rate_bps ?? 0) : null;
  let rateSource = policy ? `${policy.policy_code}/v${policy.version}` : null;
  if (policy && program && decided.winner) {
    const tier = (await q.query<{ tier: string; rate_bps: number | null }>("SELECT pt.tier, tr.rate_bps FROM partner_tiers pt JOIN tier_rules tr ON tr.program_id = pt.program_id AND tr.tier = pt.tier WHERE pt.partner_id = $1 AND pt.program_id = $2 AND pt.applies_to_period = $3 AND pt.locked_at IS NOT NULL", [decided.winner.partner_id, program.id, localParts(confirmedAt, "Asia/Ho_Chi_Minh").date.slice(0, 7)])).rows[0];
    if (tier && tier.rate_bps !== null && tier.rate_bps !== undefined) {
      rateBps = Number(tier.rate_bps);
      rateSource = `${rateSource} · cấp ${tier.tier}`;
    }
  }
  const created: string[] = [];
  for (const l of p.lines) {
    const exists = (await q.query("SELECT 1 FROM order_lines WHERE id = $1", [l.line_id])).rows[0];
    if (exists) continue; // revision đơn sau xác nhận đi qua sự kiện khác; không ghi đè snapshot đã dùng tính hoa hồng
    await q.query(
      "INSERT INTO order_lines (id, tenant_id, order_id, line_no, source_revision, product_code, product_name, customer_ref, customer_code, eligible_value_minor, currency, order_status, confirmed_at, policy_version_id, rate_bps, attribution_state, partner_id, membership_id, service_eligible, hold_until, allocation_state, source_version, period_code, created_at, updated_at) VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8,$9,'VND','confirmed',$10,$11,$12,'unresolved',NULL,NULL,$13,$14,'allocated',$15,$16,$17,$17)",
      [l.line_id, d.tenantId, p.order_id, created.length + 1, l.product_code, l.product_name ?? l.product_code, p.customer_ref, p.customer_code ?? "KH-***", l.eligible_value_minor, confirmedAt, policy?.id ?? null, rateBps, Boolean(l.service_eligible), l.hold_until ?? null, ev.aggregate_version, localParts(confirmedAt, "Asia/Ho_Chi_Minh").date.slice(0, 7), d.at]
    );
    await writeAttribution(q, d.tenantId, l.line_id, { state: decided.state, rule: decided.rule, winner_partner_id: decided.winner?.partner_id ?? null, winner_membership_id: decided.winner?.membership_id ?? null, winner_evidence_id: decided.winner?.evidence_id ?? null, policy_version_id: policy?.id ?? null, evidence: decided.considered, reason_code: decided.reason_code, reason: decided.state === "pending_review" ? "Hai bằng chứng cùng mức ưu tiên: chờ người xét độc lập, không trả cho bên nào" : null, decided_by: "system:attribution", at: confirmedAt });
    created.push(l.line_id);
    // Hai lead đồng hạng → tự mở hồ sơ tranh chấp lead để người xét độc lập quyết định (không chọn ngẫu nhiên)
    if (decided.state === "pending_review" && decided.rule === "accepted_protected_lead") {
      const tied = decided.considered.filter((c) => c.kind === "lead" && c.eligible).map((c) => c.id);
      const refIds = (await q.query<{ id: string }>("SELECT id FROM referrals WHERE code = ANY($1)", [tied])).rows.map((r) => r.id);
      const open = (await q.query("SELECT 1 FROM lead_cases WHERE order_line_id = $1 AND state = 'open'", [l.line_id])).rows[0];
      if (refIds.length > 1 && !open) await q.query("INSERT INTO lead_cases (id, tenant_id, code, referral_ids, order_line_id, signal, protection_note, state, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8)", [newId("lc"), d.tenantId, await nextCode(q, d.tenantId, "LD"), refIds, l.line_id, "Hai lead cùng mức ưu tiên của các đối tác khác nhau", "Các lead còn trong cửa sổ bảo vệ theo policy đã ghim", d.at]);
    }
  }
  if (created.length && decided.state === "locked") await writeOutbox(q, { tenant_id: d.tenantId, aggregate_type: "order", aggregate_id: p.order_id, type: "AttributionLocked", payload: { order_id: p.order_id, lines: created, partner_id: decided.winner?.partner_id, rule: decided.rule, policy_version_id: policy?.id }, correlation_id: `corr_${ev.event_id}`, at: d.at });
  return { status: "processed", result: { order_id: p.order_id, lines: created, attribution: decided.state, rule: decided.rule, winner: decided.winner?.partner_id ?? null, policy: rateSource, rate_bps: rateBps } };
});

registerSourceHandler("ReceiptReconciled", async (q, ev, d) => {
  const p = ev.payload as { payment_ref: string; amount_minor?: number; allocations?: { line_id: string; amount_minor: number }[] };
  const lines = (await q.query<{ id: string }>("SELECT id FROM order_lines WHERE order_id = $1", [ev.aggregate_id])).rows.map((r) => r.id);
  if (!p?.payment_ref) return { status: "rejected", result: { reason: "Thiếu payment_ref" } };
  if (!p.allocations?.length) {
    // Có tổng tiền nhưng không có phân bổ theo dòng → PendingData, KHÔNG chia đều tự đoán (AC23)
    await q.query("UPDATE order_lines SET allocation_state = 'pending_data', updated_at = $2, version = version + 1 WHERE order_id = $1", [ev.aggregate_id, d.at]);
    for (const id of lines) {
      const open = (await q.query("SELECT 1 FROM commission_exceptions WHERE order_line_id = $1 AND kind = 'pending_allocation' AND state = 'open'", [id])).rows[0];
      if (open) continue;
      const code = await nextCode(q, d.tenantId, "EXC");
      await q.query("INSERT INTO commission_exceptions (id, tenant_id, code, kind, order_line_id, partner_id, amount_minor, source_ref, state, note, created_at) SELECT $1, $2, $3, 'pending_allocation', $4, partner_id, $5, $6, 'open', 'Có tổng tiền thu nhưng thiếu phân bổ theo dòng: chờ App 05 gửi phân bổ, không chia đều', $7 FROM order_lines WHERE id = $4", [newId("exc"), d.tenantId, code, id, p.amount_minor ?? null, p.payment_ref, d.at]);
    }
    return { status: "pending_data", result: { payment_ref: p.payment_ref, amount_minor: p.amount_minor ?? null, lines, note: "Thiếu phân bổ theo dòng; chưa tính hoa hồng" } };
  }
  for (const a of p.allocations) {
    if (!lines.includes(a.line_id)) return { status: "rejected", result: { reason: `Dòng ${a.line_id} không thuộc đơn ${ev.aggregate_id}` } };
    await q.query("INSERT INTO receipt_allocations (id, tenant_id, payment_ref, order_line_id, amount_minor, source_event_id, source_version, reconciled_at, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, source_event_id, order_line_id) DO NOTHING", [newId("rca"), d.tenantId, p.payment_ref, a.line_id, a.amount_minor, ev.event_id, ev.aggregate_version, ev.occurred_at, d.at]);
  }
  await q.query("UPDATE order_lines SET last_receipt_version = $2, source_version = $2, updated_at = $3 WHERE order_id = $1", [ev.aggregate_id, ev.aggregate_version, d.at]);
  const results = await recomputeMany(q, d.tenantId, p.allocations.map((a) => a.line_id), ev, p.payment_ref, d.at);
  return { status: "processed", result: { payment_ref: p.payment_ref, results } };
});

registerSourceHandler("LineAllocationChanged", async (q, ev, d) => {
  const p = ev.payload as { payment_ref: string; allocations: { line_id: string; amount_minor: number }[] };
  if (!p?.allocations?.length) return { status: "rejected", result: { reason: "Thiếu allocations" } };
  for (const a of p.allocations) {
    await q.query("INSERT INTO receipt_allocations (id, tenant_id, payment_ref, order_line_id, amount_minor, source_event_id, source_version, reconciled_at, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, source_event_id, order_line_id) DO NOTHING", [newId("rca"), d.tenantId, p.payment_ref, a.line_id, a.amount_minor, ev.event_id, ev.aggregate_version, ev.occurred_at, d.at]);
    await q.query("UPDATE order_lines SET allocation_state = 'allocated', source_version = $2, updated_at = $3, version = version + 1 WHERE id = $1", [a.line_id, ev.aggregate_version, d.at]);
    await q.query("UPDATE commission_exceptions SET state = 'resolved', resolved_at = $2, resolved_by = $3 WHERE order_line_id = $1 AND kind = 'pending_allocation' AND state = 'open'", [a.line_id, d.at, `system:${ev.producer}`]);
  }
  const results = await recomputeMany(q, d.tenantId, p.allocations.map((a) => a.line_id), ev, p.payment_ref, d.at);
  return { status: "processed", result: { payment_ref: p.payment_ref, results } };
});

registerSourceHandler("RefundConfirmed", async (q, ev, d) => {
  const p = ev.payload as { refund_ref: string; allocations: { line_id: string; amount_minor: number }[] };
  if (!p?.refund_ref || !p.allocations?.length) return { status: "rejected", result: { reason: "Thiếu refund_ref hoặc phân bổ hoàn theo dòng" } };
  for (const a of p.allocations) await q.query("INSERT INTO refund_allocations (id, tenant_id, refund_ref, order_line_id, amount_minor, source_event_id, source_version, confirmed_at, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, source_event_id, order_line_id) DO NOTHING", [newId("rfa"), d.tenantId, p.refund_ref, a.line_id, a.amount_minor, ev.event_id, ev.aggregate_version, ev.occurred_at, d.at]);
  await q.query("UPDATE order_lines SET source_version = $2, updated_at = $3 WHERE order_id = $1", [ev.aggregate_id, ev.aggregate_version, d.at]);
  const results = await recomputeMany(q, d.tenantId, p.allocations.map((a) => a.line_id), ev, p.refund_ref, d.at);
  const status = results.some((r) => r.status === "exception") ? "exception" : "processed";
  return { status, result: { refund_ref: p.refund_ref, results } };
});
