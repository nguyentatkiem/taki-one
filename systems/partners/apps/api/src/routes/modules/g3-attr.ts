/**
 * G3 · Attribution (M16) và quyết định thủ công. Đặc tả mục 6, 15; AC12, AC15-AC18.
 *  GET  /attribution/:order                 dòng thời gian: lead → coupon → click → khoá; bằng chứng đã xét và bị loại; rule, policy, revision;
 *                                           bằng chứng đến muộn (mở yêu cầu xem xét, không tự đổi quyết định đã khoá)
 *  POST /attributions/:id/decisions         AttributionDecision {winner_id, evidence_refs, reason, expected_revision} → revision mới + bút toán bù
 *  POST /orders/:id/coupon-claims           coupon gắn sau khi khoá → attribution_reviews; KHÔNG đổi người hưởng (AC12)
 *  POST /orders/:id/attribution-reviews     mở yêu cầu xem xét từ bằng chứng đến muộn
 *  GET  /attribution-reviews                danh sách yêu cầu xem xét trong phạm vi
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ATTRIBUTION_RULE, ATTRIBUTION_STATE, DomainError, zEvidenceRefs, zIsoTime, zReason } from "@taki/contracts";
import { iso, sendOk } from "../../http";
import { canSeePartner, requireLine } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import { nextCode } from "../../lib/codes";
import { attributionPolicyOf } from "../../lib/engine";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { applyAttributionDecision, decisionContext, knownEvidence } from "../../lib/g3-attribution";
import { lineViews } from "../../lib/g3-orders";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { newId } from "@taki/domain";
import { partnerByRef, partnersLite, plite, portalMembersOf, readCtx } from "./g3-common";

const STEP_DEF = {
  accepted_protected_lead: { key: "lead", title: "Lead được CRM chấp nhận", kinds: ["lead"] },
  valid_coupon: { key: "coupon", title: "Coupon hợp lệ", kinds: ["coupon"] },
  last_eligible_click: { key: "click", title: "Click đủ điều kiện", kinds: ["click", "utm"] }
} as const;
type RuleKey = keyof typeof STEP_DEF;
const KIND_RULE: Record<string, RuleKey> = { lead: "accepted_protected_lead", coupon: "valid_coupon", click: "last_eligible_click", utm: "last_eligible_click" };

function asArray(v: unknown): Record<string, any>[] {
  return Array.isArray(v) ? (v as Record<string, any>[]) : [];
}

const tpIdOf = (evidenceId: string) => (evidenceId.includes("@") ? evidenceId.split("@")[1] : null);

/** Dòng hàng theo mã đơn/dòng; ?line= chọn dòng của đơn nhiều dòng. */
async function lineFor(ctx: Ctx, idOrOrder: string, lineParam?: string) {
  const base = await requireLine(ctx, lineParam ?? idOrOrder);
  if (lineParam && base.order_id !== idOrOrder && base.id !== idOrOrder) throw new DomainError("NOT_FOUND");
  return base;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------ M16: dòng thời gian ghi nhận

  app.get("/api/v1/attribution/:order", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("attribution.read");
    const { order } = req.params as { order: string };
    const qp = z.object({ line: z.string().max(80).optional() }).parse(req.query ?? {});
    const line = await lineFor(ctx, order, qp.line);
    const read = readCtx(ctx);
    const [view] = await lineViews(read, "ol.id = $1", [line.id]);
    const siblings = await ctx.q<{ id: string; line_no: number; attribution_state: string }>("SELECT id, line_no, attribution_state FROM order_lines WHERE order_id = $1 ORDER BY line_no", [line.order_id]);
    const decisions = await ctx.q("SELECT * FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision", [line.id]);
    const cur = decisions[decisions.length - 1] ?? null;
    const first = decisions[0] ?? null;
    const pol = line.policy_version_id ? (await ctx.q<{ id: string; policy_code: string; version: number; rule_json: any; demo_only: boolean; effective_from: Date | null }>("SELECT id, policy_code, version, rule_json, demo_only, effective_from FROM policy_versions WHERE id = $1", [line.policy_version_id]))[0] : null;
    const ap = attributionPolicyOf(pol?.rule_json ?? null);
    const demo = Boolean(pol?.demo_only);

    // Bằng chứng của revision hiện hành (đã gồm bằng chứng của yêu cầu xem xét nếu là quyết định thủ công) + làm giàu thời điểm
    const evidence = asArray(cur?.evidence);
    const leadCodes = evidence.filter((e) => e.kind === "lead").map((e) => String(e.id));
    const tpIds = evidence.map((e) => tpIdOf(String(e.id))).filter(Boolean) as string[];
    const refRows = await ctx.q<{ code: string; occurred_at: Date; received_at: Date; protected_until: Date | null; state: string }>("SELECT code, occurred_at, received_at, protected_until, state FROM referrals WHERE code = ANY($1::text[])", [leadCodes]);
    const tpRows = await ctx.q<{ id: string; occurred_at: Date; received_at: Date; consent: boolean }>("SELECT id, occurred_at, received_at, consent FROM touchpoints WHERE id = ANY($1::text[])", [tpIds]);
    const allPartners = [...evidence.map((e) => e.partner_id), cur?.winner_partner_id, line.partner_id];
    const reviews = await ctx.q("SELECT * FROM attribution_reviews WHERE order_line_id = $1 ORDER BY created_at", [line.id]);
    allPartners.push(...reviews.map((r) => r.requested_partner_id));
    for (const r of reviews) for (const e of asArray(r.evidence)) allPartners.push(e.partner_id);
    const pl = await partnersLite(ctx, allPartners);
    const winnerEv = cur?.winner_evidence_id ?? null;
    const items = evidence.map((e) => {
      const id = String(e.id);
      const ref = refRows.find((r) => r.code === id);
      const tp = tpRows.find((t) => t.id === tpIdOf(id));
      return {
        id,
        kind: String(e.kind),
        partner: plite(pl, e.partner_id),
        eligible: typeof e.eligible === "boolean" ? e.eligible : null,
        reason: e.reason ?? null,
        winner: id === winnerEv,
        selected: Boolean(e.selected),
        late: Boolean(e.late),
        source: e.source ?? "decision",
        occurred_at: ref ? iso(ref.occurred_at) : tp ? iso(tp.occurred_at) : e.occurred_at ?? null,
        received_at: ref ? iso(ref.received_at) : tp ? iso(tp.received_at) : e.received_at ?? null,
        protected_until: ref ? iso(ref.protected_until) : null
      };
    });

    // Các bước theo thứ tự ưu tiên của policy đã ghim
    const priority = (ap.priority.filter((r) => r in STEP_DEF) as RuleKey[]).slice(0, 3);
    const state = String(line.attribution_state);
    const winnerItem = items.find((i) => i.winner) ?? null;
    const decidedRule: RuleKey | null = cur?.rule && cur.rule in STEP_DEF ? (cur.rule as RuleKey) : winnerItem ? KIND_RULE[winnerItem.kind] ?? null : null;
    const decidedIdx = decidedRule ? priority.indexOf(decidedRule) : -1;
    const windowText = (r: RuleKey | null) => (r === "accepted_protected_lead" ? `${ap.lead_protection_days} ngày` : r === "last_eligible_click" ? `${ap.click_window_days} ngày` : r === "valid_coupon" ? "Theo hiệu lực coupon" : null);
    interface Step { no: string; key: string; rule: string; rule_label: string; title: string; status: "winner" | "tie" | "no_eligible" | "not_considered"; summary: string; window: string | null; evidence: typeof items }
    const steps: Step[] = priority.map((rule, idx) => {
      const def = STEP_DEF[rule];
      const its = items.filter((i) => (def.kinds as readonly string[]).includes(i.kind));
      let status: "winner" | "tie" | "no_eligible" | "not_considered" = "no_eligible";
      let summary: string;
      if (state === "pending_review" && decidedRule === rule) {
        status = "tie";
        summary = "Đồng hạng giữa các đối tác: chờ người xét độc lập, không trả cho bên nào";
      } else if (winnerItem && its.some((i) => i.winner)) {
        status = "winner";
        const who = winnerItem.partner ? `${winnerItem.partner.code} · ` : "";
        summary = rule === "accepted_protected_lead" ? `${who}Trong cửa sổ bảo vệ ${ap.lead_protection_days} ngày${demo ? " (demo)" : ""}` : rule === "valid_coupon" ? `${who}Coupon hợp lệ, áp trước xác nhận đơn` : `${who}Click hợp lệ trong ${ap.click_window_days} ngày trước xác nhận${demo ? " (demo)" : ""}`;
      } else if (decidedIdx >= 0 && idx > decidedIdx && state !== "none") {
        status = "not_considered";
        summary = its.length ? `Không xét: đã có bằng chứng ưu tiên cao hơn · ${its.length} bằng chứng bị loại` : "Chỉ xét khi không có nguồn ưu tiên trước";
      } else {
        summary = its.length ? "Có bằng chứng nhưng không đủ điều kiện ở mức này" : idx === 0 ? "Không có lead được chấp nhận còn bảo vệ" : "Không có bằng chứng ưu tiên cao hơn ở mức này";
      }
      return { no: String(idx + 1).padStart(2, "0"), key: def.key, rule, rule_label: ATTRIBUTION_RULE[rule]?.label ?? rule, title: def.title, status, summary, window: windowText(rule), evidence: its };
    });
    const manual = cur?.rule === "manual";
    steps.push({
      no: String(steps.length + 1).padStart(2, "0"),
      key: "lock",
      rule: "lock",
      rule_label: manual ? "Quyết định thủ công" : "Khoá",
      title: state === "pending_review" ? "Chờ xem xét tại xác nhận đơn" : state === "none" ? "Không có người hưởng tại xác nhận đơn" : state === "risk_review" ? "Tạm giữ để kiểm tra rủi ro" : "Khoá tại xác nhận đơn",
      status: state === "locked" ? "winner" : state === "pending_review" ? "tie" : "no_eligible",
      summary: manual ? `Quyết định thủ công revision ${cur.revision}: ghim người hưởng, policy và tập bằng chứng` : state === "locked" ? "Ghim partner, policy và tập bằng chứng" : state === "none" ? "NoAttribution hợp lệ: không phát sinh hoa hồng" : state === "pending_review" ? "Chưa ghi hoa hồng cho bên nào" : "Chưa ghi hoa hồng trong thời gian kiểm tra",
      window: null,
      evidence: []
    });

    // Bằng chứng đến muộn: cùng khách, phát sinh trước xác nhận đơn, chưa có trong tập đã xét
    const consideredIds = new Set(decisions.flatMap((d) => asArray(d.evidence).map((e) => String(e.id))));
    const consideredTp = new Set([...consideredIds].map(tpIdOf).filter(Boolean) as string[]);
    const reviewIds = new Set(reviews.flatMap((r) => asArray(r.evidence).map((e) => String(e.id))));
    const confirmedAt = iso(line.confirmed_at)!;
    const lockedAt = first ? iso(first.decided_at) : null;
    const lateRefs = await ctx.q<{ code: string; partner_id: string; occurred_at: Date; received_at: Date; state: string }>("SELECT code, partner_id, occurred_at, received_at, state FROM referrals WHERE customer_ref = $1 AND occurred_at <= $2 ORDER BY occurred_at", [line.customer_ref, confirmedAt]);
    const lateTps = await ctx.q<{ id: string; kind: string; partner_id: string; occurred_at: Date; received_at: Date; label: string | null }>("SELECT t.id, t.kind, t.partner_id, t.occurred_at, t.received_at, COALESCE(c.code, l.code) AS label FROM touchpoints t LEFT JOIN coupons c ON c.id = t.coupon_id LEFT JOIN referral_links l ON l.id = t.link_id WHERE t.customer_ref = $1 AND t.occurred_at <= $2 ORDER BY t.occurred_at", [line.customer_ref, confirmedAt]);
    const latePl = await partnersLite(ctx, [...lateRefs.map((r) => r.partner_id), ...lateTps.map((t) => t.partner_id)]);
    const late = [
      ...lateRefs.filter((r) => !consideredIds.has(r.code)).map((r) => ({ id: r.code, kind: "lead", partner: plite(latePl, r.partner_id), state: r.state, occurred_at: iso(r.occurred_at), received_at: iso(r.received_at), has_review: reviewIds.has(r.code) })),
      ...lateTps.filter((t) => !consideredTp.has(t.id)).map((t) => ({ id: `${t.label ?? "UTM"}@${t.id}`, kind: t.kind === "coupon_applied" ? "coupon" : t.kind, partner: plite(latePl, t.partner_id), state: null, occurred_at: iso(t.occurred_at), received_at: iso(t.received_at), has_review: reviewIds.has(`${t.label ?? "UTM"}@${t.id}`) }))
    ];

    const dc = await decisionContext(read, line.id);
    const meConflict = dc.conflicts.get(ctx.member.id) ?? null;
    const caseReviewer = dc.cases.find((c) => c.reviewer_member_id)?.reviewer_member_id ?? null;
    const people = await membersLite(ctx, [...decisions.map((d) => d.decided_by), ...reviews.map((r) => r.created_by), ...reviews.map((r) => r.decided_by), caseReviewer, ...dc.conflicts.keys()]);
    const decideBlock = !ctx.has("attribution.decide")
      ? "Cần quyền quyết định attribution"
      : state === "risk_review"
        ? "Dòng đang kiểm tra rủi ro: quyết định tại hồ sơ rủi ro"
        : (state === "locked" || state === "none") && !dc.reviews.length
          ? "Attribution đã khoá: chỉ thay đổi qua yêu cầu xem xét có bằng chứng"
          : meConflict
            ? `Không độc lập: ${meConflict}`
            : caseReviewer && caseReviewer !== ctx.member.id
              ? `Hồ sơ tranh chấp đã phân công ${lite(people, caseReviewer)?.display_name ?? "người khác"}`
              : null;
    const known = await knownEvidence(read, line.id);
    const candidates = new Map<string, { partner: ReturnType<typeof plite>; evidence: { id: string; kind: string; eligible: boolean | null; reason: string | null; late: boolean }[] }>();
    const candPl = await partnersLite(ctx, [...known.values()].map((e) => e.partner_id));
    for (const e of known.values()) {
      if (!e.partner_id) continue;
      const c = candidates.get(e.partner_id) ?? { partner: plite(candPl, e.partner_id), evidence: [] };
      c.evidence.push({ id: e.id, kind: e.kind, eligible: e.eligible, reason: e.reason, late: e.late });
      candidates.set(e.partner_id, c);
    }
    const winnerPartner = plite(pl, cur?.winner_partner_id ?? line.partner_id);
    const leadCase = (await ctx.q<{ code: string; state: string; reviewer_member_id: string | null }>("SELECT code, state, reviewer_member_id FROM lead_cases WHERE order_line_id = $1 ORDER BY created_at DESC LIMIT 1", [line.id]))[0] ?? null;
    const { customer_ref: _cr, ...publicView } = view;
    return sendOk(reply, {
      order_id: line.order_id,
      line: publicView,
      lines: siblings.map((s) => ({ id: s.id, line_no: Number(s.line_no), attribution_state: s.attribution_state })),
      policy: pol ? { id: pol.id, code: pol.policy_code, version: Number(pol.version), label: `${pol.policy_code} v${pol.version}`, demo_only: demo, lead_protection_days: ap.lead_protection_days, click_window_days: ap.click_window_days, priority: ap.priority, max_recipients_per_line: ap.max_recipients_per_line } : null,
      current: cur
        ? { revision: Number(cur.revision), state, state_label: ATTRIBUTION_STATE[state]?.label ?? state, rule: cur.rule, rule_label: ATTRIBUTION_RULE[cur.rule]?.label ?? cur.rule, winner: winnerPartner && state === "locked" ? winnerPartner : state === "risk_review" ? winnerPartner : null, window: windowText(decidedRule), decided_at: iso(cur.decided_at), decided_by: lite(people, cur.decided_by), reason_code: cur.reason_code, reason: cur.reason ?? null, locked: state === "locked", demo, policy_label: pol ? `${pol.policy_code} v${pol.version}` : null, locked_at: lockedAt }
        : null,
      steps,
      revisions: decisions.map((d) => ({ revision: Number(d.revision), state: d.state, state_label: ATTRIBUTION_STATE[d.state]?.label ?? d.state, rule: d.rule, rule_label: ATTRIBUTION_RULE[d.rule]?.label ?? d.rule, winner: plite(pl, d.winner_partner_id), winner_evidence_id: d.winner_evidence_id ?? null, decided_at: iso(d.decided_at), decided_by: lite(people, d.decided_by), reason_code: d.reason_code, reason: d.reason ?? null, evidence_count: asArray(d.evidence).length, supersedes: d.supersedes_id ? decisions.find((x) => x.id === d.supersedes_id)?.revision ?? null : null })),
      reviews: reviews.map((r) => ({ code: r.code, state: r.state, requested_partner: plite(pl, r.requested_partner_id), reason: r.reason, outcome: r.outcome ?? null, evidence: asArray(r.evidence).map((e) => ({ id: String(e.id), kind: e.kind, partner: plite(pl, e.partner_id), late: Boolean(e.late), reason: e.reason ?? null, occurred_at: e.occurred_at ?? null, received_at: e.received_at ?? null })), created_by: lite(people, r.created_by), created_at: iso(r.created_at), decided_by: lite(people, r.decided_by), decided_at: iso(r.decided_at), version: Number(r.version) })),
      late_evidence: late,
      lead_case: leadCase ? { code: leadCase.code, state: leadCase.state, reviewer: lite(people, leadCase.reviewer_member_id) } : null,
      candidates: [...candidates.values()],
      conflicts: [...dc.conflicts.entries()].map(([member_id, reason]) => ({ member: lite(people, member_id) ?? { id: member_id }, reason })),
      can: { decide: !decideBlock, decide_reason: decideBlock, claim: ctx.has("attribution.decide") || ctx.has("lead.review") || ctx.has("dispute.handle"), expected_revision: cur ? Number(cur.revision) : 0 },
      note: "Bằng chứng đến muộn mở yêu cầu xem xét. Không tự đổi quyết định đã khoá."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: pol ? `${pol.policy_code}/v${pol.version}` : null, warnings: demo ? ["Cửa sổ bảo vệ lead và cửa sổ click là giá trị demo cần phê duyệt"] : [] }));
  });

  // ------------------------------------------------------------ AttributionDecision

  const zDecision = z.strictObject({ winner_id: z.string().trim().min(1).max(80).nullable(), evidence_refs: z.array(z.string().trim().min(1).max(160)).max(20), reason: zReason, expected_revision: z.number().int().min(0) });

  app.post("/api/v1/attributions/:id/decisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /attributions/:id/decisions", async () => {
      const ctx = req.ctx;
      ctx.require("attribution.decide");
      const body = zDecision.parse(req.body ?? {});
      const { id } = req.params as { id: string };
      const line = await requireLine(ctx, id);
      const count = Number((await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM order_lines WHERE order_id = $1", [line.order_id]))[0]?.n ?? 1);
      if (count > 1 && id === line.order_id) throw new DomainError("VALIDATION_FAILED", "Đơn có nhiều dòng: quyết định theo từng dòng (dùng mã dòng)", { fieldErrors: { id: "Dùng mã dòng hàng" } });
      let winner: { id: string; code: string; name: string } | null = null;
      if (body.winner_id) {
        winner = await partnerByRef(ctx, body.winner_id);
        if (!winner || !(await canSeePartner(ctx, winner.id))) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy đối tác người hưởng trong phạm vi", { fieldErrors: { winner_id: "Không hợp lệ" } });
      }
      const dc = await decisionContext(readCtx(ctx), line.id);
      const why = dc.conflicts.get(ctx.member.id);
      if (why) throw new DomainError("SEGREGATION_VIOLATION", `Người quyết định phải độc lập với người đề nghị: ${why}`, { context: { reason: why } });
      const caseReviewer = dc.cases.find((c) => c.reviewer_member_id)?.reviewer_member_id ?? null;
      if (caseReviewer && caseReviewer !== ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Hồ sơ tranh chấp của dòng đã phân công người xét khác");
      const now = ctx.nowIso();
      const res = await ctx.tx(async (q) => {
        const a = await applyAttributionDecision(q, { tenantId: ctx.tenant.id, lineId: line.id, expectedRevision: body.expected_revision, winnerPartnerId: winner?.id ?? null, evidenceRefs: body.evidence_refs, reason: body.reason, reasonCode: dc.reviews.length ? "review_decision" : "manual_review", decidedBy: ctx.member.id, at: now });
        const posted = [...a.reversal, ...(a.recompute?.entries ?? [])].filter((e) => !e.duplicate);
        await ctx.audit(q, { action: "attribution.decide", object_type: "order_line", object_id: a.order_line_id, summary: `Quyết định attribution ${a.order_id} revision ${a.decision.revision}: ${a.decision.state}${winner ? ` (${winner.code})` : ""}`, reason: body.reason, before: a.previous, after: { revision: a.decision.revision, state: a.decision.state, partner_id: a.decision.partner_id, entries: posted.map((e) => e.code), reviews: a.reviews.map((r) => r.code), recoverables: a.recoverables } });
        await ctx.outbox(q, { aggregate_type: "order_line", aggregate_id: a.order_line_id, aggregate_version: a.line_version, type: a.decision.state === "locked" ? "AttributionLocked" : "AttributionDecided", payload: { id: a.order_line_id, version: a.line_version, revision: a.decision.revision } });
        if (posted.length) await ctx.outbox(q, { aggregate_type: "order_line", aggregate_id: a.order_line_id, aggregate_version: a.line_version, type: "CommissionPosted", payload: { id: a.order_line_id, entries: posted.map((e) => e.code) } });
        const affected = [...new Set([a.previous.partner_id, a.decision.partner_id].filter(Boolean) as string[])];
        for (const pid of affected) await notify(q, { tenant_id: ctx.tenant.id, member_ids: await portalMembersOf(q, [pid]), category: "attribution", kind: "attribution.decided", title: pid === a.decision.partner_id ? `Đơn ${a.order_id} được ghi nhận cho bạn` : `Đơn ${a.order_id}: thay đổi ghi nhận`, link: pid === a.decision.partner_id ? `/p/referrals/${a.order_id}` : "/p/referrals", object_type: "order_line", object_id: a.order_line_id, actor_member_id: ctx.member.id, at: now, dedupe_key: `attribution.decided:${a.order_line_id}:${a.decision.revision}:${pid}` });
        return a;
      });
      ctx.emit({ to: "tenant", type: "attribution.updated", data: { id: res.order_line_id } });
      ctx.emit({ to: "tenant", type: "commission.updated", data: { id: res.order_line_id } });
      return {
        status: 200,
        body: {
          data: {
            order_id: res.order_id,
            order_line_id: res.order_line_id,
            revision: res.decision.revision,
            state: res.decision.state,
            state_label: ATTRIBUTION_STATE[res.decision.state]?.label ?? res.decision.state,
            winner,
            previous: res.previous,
            entries: [...res.reversal, ...(res.recompute?.entries ?? [])].map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, from_bucket: e.from_bucket, to_bucket: e.to_bucket, duplicate: e.duplicate })),
            recompute: res.recompute ? { status: res.recompute.status, target: res.recompute.target, previous: res.recompute.previous, delta: res.recompute.delta, reason: res.recompute.reason } : null,
            recoverables: res.recoverables,
            reviews: res.reviews,
            lead_cases: res.lead_cases
          },
          meta: ctx.meta({ as_of: now, version: res.decision.revision })
        }
      };
    }, { required: true })
  );

  // ------------------------------------------------------------ AC12: coupon gắn sau khi khoá → yêu cầu xem xét

  const zCouponClaim = z.strictObject({ coupon_code: z.string().trim().min(2).max(60), reason: zReason, evidence_refs: zEvidenceRefs.optional(), applied_at: zIsoTime.optional(), line_id: z.string().trim().max(80).optional() });

  app.post("/api/v1/orders/:id/coupon-claims", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/coupon-claims", async () => {
      const ctx = req.ctx;
      ctx.requireAny("attribution.decide", "lead.review", "dispute.handle");
      const body = zCouponClaim.parse(req.body ?? {});
      const { id } = req.params as { id: string };
      const line = await lineFor(ctx, id, body.line_id);
      const coupon = (await ctx.q<{ id: string; code: string; partner_id: string; membership_id: string; state: string; valid_from: Date; valid_to: Date }>("SELECT id, code, partner_id, membership_id, state, valid_from, valid_to FROM coupons WHERE code = $1", [body.coupon_code.toUpperCase()]))[0];
      if (!coupon) throw new DomainError("VALIDATION_FAILED", "Không có mã coupon này", { fieldErrors: { coupon_code: "Không tồn tại" } });
      if (coupon.partner_id === line.partner_id && line.attribution_state === "locked") throw new DomainError("DUPLICATE_SOURCE", "Coupon thuộc chính đối tác đang được ghi nhận; không cần xem xét");
      const dupReview = (await ctx.q<{ code: string }>("SELECT code FROM attribution_reviews WHERE order_line_id = $1 AND state = 'open' AND evidence @> $2::jsonb", [line.id, JSON.stringify([{ coupon_code: coupon.code }])]))[0];
      if (dupReview) throw new DomainError("DUPLICATE_SOURCE", `Đã có yêu cầu xem xét ${dupReview.code} cho coupon này`, { context: { review: dupReview.code } });
      const now = ctx.nowIso();
      const appliedAt = body.applied_at ? new Date(body.applied_at).toISOString() : now;
      const inWindow = Date.parse(appliedAt) >= new Date(coupon.valid_from).getTime() && Date.parse(appliedAt) <= new Date(coupon.valid_to).getTime();
      const decided = ["locked", "none", "risk_review"].includes(line.attribution_state);
      const review = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "AR");
        const evidence = [{ id: `${coupon.code}@${code}`, kind: "coupon", coupon_code: coupon.code, partner_id: coupon.partner_id, membership_id: coupon.membership_id, occurred_at: appliedAt, received_at: now, late: decided, eligible: null, reason: `${decided ? "Coupon gắn sau khi đã có quyết định attribution" : "Coupon bổ sung khi dòng đang chờ xem xét"}${inWindow ? "" : " · ngoài thời gian hiệu lực coupon"}${coupon.state === "active" ? "" : ` · coupon ${coupon.state}`}`, refs: body.evidence_refs ?? [] }];
        const rid = newId("arv");
        await q.query("INSERT INTO attribution_reviews (id, tenant_id, code, order_line_id, requested_partner_id, evidence, reason, state, outcome, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',NULL,$8,$9,1)", [rid, ctx.tenant.id, code, line.id, coupon.partner_id, JSON.stringify(evidence), body.reason, ctx.member.id, now]);
        await ctx.audit(q, { action: "attribution.review_open", object_type: "attribution_review", object_id: rid, summary: `Mở yêu cầu xem xét ${code} cho ${line.order_id}: coupon ${coupon.code} gắn sau khoá; người hưởng giữ nguyên`, reason: body.reason, after: { order_line_id: line.id, coupon: coupon.code, attribution_state: line.attribution_state, partner_id: line.partner_id } });
        await ctx.outbox(q, { aggregate_type: "attribution_review", aggregate_id: rid, type: "AttributionReviewOpened", payload: { id: rid, version: 1, order_line_id: line.id } });
        return { id: rid, code };
      });
      ctx.emit({ to: "tenant", type: "attribution.updated", data: { id: line.id } });
      const cur = (await ctx.q<{ revision: number; state: string; winner_partner_id: string | null }>("SELECT revision, state, winner_partner_id FROM attribution_decisions WHERE id = $1", [line.attribution_decision_id]))[0];
      const pl = await partnersLite(ctx, [cur?.winner_partner_id, coupon.partner_id]);
      return {
        status: 202,
        body: {
          data: {
            review: { code: review.code, state: "open", order_id: line.order_id, order_line_id: line.id, requested_partner: plite(pl, coupon.partner_id) },
            attribution: { state: line.attribution_state, revision: cur ? Number(cur.revision) : null, winner: plite(pl, cur?.winner_partner_id), changed: false },
            message: decided ? "Attribution đã khoá: coupon gắn sau khoá chỉ mở yêu cầu xem xét, không đổi người hưởng." : "Đã thêm bằng chứng vào yêu cầu xem xét; người xét độc lập quyết định."
          },
          meta: ctx.meta({ as_of: now })
        }
      };
    }, { required: true })
  );

  const zReviewOpen = z.strictObject({ evidence_ref: z.string().trim().min(1).max(160), reason: zReason, line_id: z.string().trim().max(80).optional() });
  app.post("/api/v1/orders/:id/attribution-reviews", async (req, reply) =>
    withIdempotency(req, reply, "POST /orders/:id/attribution-reviews", async () => {
      const ctx = req.ctx;
      ctx.requireAny("attribution.decide", "lead.review", "dispute.handle");
      const body = zReviewOpen.parse(req.body ?? {});
      const { id } = req.params as { id: string };
      const line = await lineFor(ctx, id, body.line_id);
      const confirmedAt = iso(line.confirmed_at)!;
      const decisions = await ctx.q("SELECT evidence FROM attribution_decisions WHERE order_line_id = $1", [line.id]);
      const considered = new Set(decisions.flatMap((d) => asArray(d.evidence).map((e) => String(e.id))));
      if (considered.has(body.evidence_ref)) throw new DomainError("DUPLICATE_SOURCE", "Bằng chứng này đã được xét trong quyết định");
      let ev: Record<string, unknown> | null = null;
      const ref = (await ctx.q<{ code: string; partner_id: string; occurred_at: Date; received_at: Date; state: string }>("SELECT code, partner_id, occurred_at, received_at, state FROM referrals WHERE code = $1 AND customer_ref = $2 AND occurred_at <= $3", [body.evidence_ref, line.customer_ref, confirmedAt]))[0];
      if (ref) ev = { id: ref.code, kind: "lead", partner_id: ref.partner_id, occurred_at: iso(ref.occurred_at), received_at: iso(ref.received_at), late: true, eligible: null, reason: `Lead ${ref.state} đến muộn sau khi có quyết định` };
      const tpId = tpIdOf(body.evidence_ref);
      if (!ev && tpId) {
        const tp = (await ctx.q<{ id: string; kind: string; partner_id: string; occurred_at: Date; received_at: Date }>("SELECT id, kind, partner_id, occurred_at, received_at FROM touchpoints WHERE id = $1 AND customer_ref = $2 AND occurred_at <= $3", [tpId, line.customer_ref, confirmedAt]))[0];
        if (tp) ev = { id: body.evidence_ref, kind: tp.kind === "coupon_applied" ? "coupon" : tp.kind, partner_id: tp.partner_id, occurred_at: iso(tp.occurred_at), received_at: iso(tp.received_at), late: true, eligible: null, reason: "Bằng chứng đến muộn sau khi có quyết định" };
      }
      if (!ev) throw new DomainError("VALIDATION_FAILED", "Không có bằng chứng đến muộn này cho dòng", { fieldErrors: { evidence_ref: "Không hợp lệ" } });
      const open = (await ctx.q<{ code: string }>("SELECT code FROM attribution_reviews WHERE order_line_id = $1 AND state = 'open' AND evidence @> $2::jsonb", [line.id, JSON.stringify([{ id: body.evidence_ref }])]))[0];
      if (open) throw new DomainError("DUPLICATE_SOURCE", `Đã có yêu cầu xem xét ${open.code}`);
      const now = ctx.nowIso();
      const review = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "AR");
        const rid = newId("arv");
        await q.query("INSERT INTO attribution_reviews (id, tenant_id, code, order_line_id, requested_partner_id, evidence, reason, state, outcome, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',NULL,$8,$9,1)", [rid, ctx.tenant.id, code, line.id, ev!.partner_id, JSON.stringify([ev]), body.reason, ctx.member.id, now]);
        await ctx.audit(q, { action: "attribution.review_open", object_type: "attribution_review", object_id: rid, summary: `Mở yêu cầu xem xét ${code} cho ${line.order_id} từ bằng chứng đến muộn ${body.evidence_ref}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "attribution_review", aggregate_id: rid, type: "AttributionReviewOpened", payload: { id: rid, version: 1, order_line_id: line.id } });
        return { id: rid, code };
      });
      ctx.emit({ to: "tenant", type: "attribution.updated", data: { id: line.id } });
      return { status: 202, body: { data: { review: { code: review.code, state: "open", order_id: line.order_id }, attribution_changed: false }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  app.get("/api/v1/attribution-reviews", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("attribution.read");
    const qp = z.object({ state: z.enum(["open", "resolved", "rejected"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q(`SELECT ar.*, ol.order_id, ol.partner_id AS line_partner_id, ol.attribution_state FROM attribution_reviews ar JOIN order_lines ol ON ol.id = ar.order_line_id ${qp.state ? "WHERE ar.state = $1" : ""} ORDER BY ar.created_at DESC`, qp.state ? [qp.state] : []);
    const out = [];
    for (const r of rows) {
      if (r.line_partner_id && !(await canSeePartner(ctx, r.line_partner_id))) continue;
      out.push(r);
    }
    const pl = await partnersLite(ctx, [...out.map((r) => r.requested_partner_id), ...out.map((r) => r.line_partner_id)]);
    const people = await membersLite(ctx, out.map((r) => r.created_by));
    return sendOk(reply, out.map((r) => ({ code: r.code, state: r.state, order_id: r.order_id, order_line_id: r.order_line_id, attribution_state: r.attribution_state, current_partner: plite(pl, r.line_partner_id), requested_partner: plite(pl, r.requested_partner_id), reason: r.reason, outcome: r.outcome ?? null, created_by: lite(people, r.created_by), created_at: iso(r.created_at), evidence_count: asArray(r.evidence).length })), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });
}
