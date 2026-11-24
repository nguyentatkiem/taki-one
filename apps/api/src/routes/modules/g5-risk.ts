/**
 * G5 · Gian lận và tạm giữ (M27; đặc tả mục 11; RISK-008).
 * - Tín hiệu (chung IP/thiết bị, AI, tốc độ click...) KHÔNG phải kết luận: xác nhận vi phạm cần bằng chứng xác minh + lý do + người có quyền.
 * - Giải toả → attribution locked (revision mới qua writeAttribution) + recomputeLine (bút toán theo nguồn).
 * - Xác nhận vi phạm → attribution none cho dòng trong phạm vi; KHÔNG tịch thu số dư đã có, KHÔNG tự khoá membership.
 * - Đối tác thấy thông điệp cần thiết (không thấy tín hiệu nội bộ) và phản hồi được; phản hồi là dữ liệu không đáng tin.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, RISK_STATE, labelOf, zReason } from "@taki/contracts";
import { assertTransition, detectPromptInjection, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { auditDenied, canSeePartner, partnerFilter, portalPartner } from "../../lib/access";
import { nextCode } from "../../lib/codes";
import { writeAttribution } from "../../lib/engine";
import { withIdempotency } from "../../lib/idempotency";
import { recomputeLine } from "../../lib/ledger";
import { notify } from "../../lib/notify";
import { INJECTION_LABEL, detectSupportInjection, people, zRefs } from "../../lib/g5-common";
import { memberIdsOfPartner } from "../../lib/g5-handlers";
import type { ServerDeps } from "../../server";

const zSignal = z.strictObject({ signal: z.string().trim().min(3).max(200), source: z.string().trim().min(2).max(200), confidence: z.enum(["thấp", "trung bình", "cao"]), kind: z.enum(["shared_ip_device", "ai_score", "self_referral", "shared_payout_account", "click_velocity", "coupon_leak", "bulk_duplicate_leads", "buy_then_refund", "attribution_theft", "claim_spike", "identity_check", "other"]).optional() });
const zRiskCreate = z.strictObject({ partner_id: z.string().trim().min(1).max(80), order_line_ids: z.array(z.string().trim().min(1).max(80)).min(1).max(50), signals: z.array(zSignal).min(1).max(20), hold_scope: z.string().trim().min(3).max(300), review_due_at: z.string().datetime({ offset: true }), partner_message: z.string().trim().min(5).max(1000) });
const zRequestVerification = z.strictObject({ message: z.string().trim().min(5).max(1000), expected_version: z.number().int().min(1) });
const zRiskDecide = z.strictObject({ decision: z.enum(["release", "confirm_violation"]), reason: zReason, evidence_refs: zRefs, expected_version: z.number().int().min(1) });
const zPartnerResponse = z.strictObject({ response: z.string().trim().min(3).max(2000), expected_version: z.number().int().min(1) });

const SIGNAL_ONLY = new Set(["shared_ip_device", "ai_score", "click_velocity"]);

interface RiskRow {
  id: string;
  code: string;
  partner_id: string;
  order_line_ids: string[];
  signals: { signal: string; source: string; confidence: string; at?: string; kind?: string }[];
  hold_scope: string;
  hold_minor: string | null;
  state: string;
  owner_member_id: string | null;
  review_due_at: string | null;
  partner_message: string | null;
  partner_response: string | null;
  decision: string | null;
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  version: number;
  partner_response_flags: string[] | null;
  partner_responded_at: string | null;
  evidence_refs: string[] | null;
}
const R_COLS = "id, code, partner_id, order_line_ids, signals, hold_scope, hold_minor::text hold_minor, state, owner_member_id, review_due_at, partner_message, partner_response, decision, decision_reason, decided_by, decided_at, created_at, version, partner_response_flags, partner_responded_at, evidence_refs";

async function loadRisk(ctx: Ctx, code: string): Promise<RiskRow> {
  ctx.require("risk.read");
  const r = (await ctx.q<RiskRow>(`SELECT ${R_COLS} FROM risk_cases WHERE id = $1 OR code = $1`, [code]))[0];
  if (!r || !(await canSeePartner(ctx, r.partner_id))) throw new DomainError("NOT_FOUND");
  return r;
}

async function riskView(ctx: Ctx, r: RiskRow) {
  const partner = (await ctx.q<{ id: string; code: string; name: string; kind: string }>("SELECT id, code, name, kind FROM partners WHERE id = $1", [r.partner_id]))[0];
  const lines = await ctx.q<Record<string, any>>(
    `SELECT ol.id, ol.order_id, ol.product_name, ol.customer_code, ol.eligible_value_minor::text eligible_minor, ol.attribution_state, ol.order_status,
            (SELECT COALESCE(sum(amount_minor),0)::text FROM receipt_allocations ra WHERE ra.order_line_id = ol.id) collected_minor,
            COALESCE((SELECT earned_net_minor FROM line_balances lb WHERE lb.order_line_id = ol.id AND lb.partner_id = $2), 0)::text earned_minor
       FROM order_lines ol WHERE ol.id = ANY($1) ORDER BY ol.order_id`,
    [r.order_line_ids, r.partner_id]
  );
  const timeline = await ctx.q<{ action: string; summary: string; actor_id: string; actor_name: string | null; occurred_at: string }>("SELECT action, summary, actor_id, actor_name, occurred_at FROM audit_events WHERE object_type = 'risk_case' AND object_id = $1 ORDER BY occurred_at", [r.id]);
  const who = await people(ctx, [r.owner_member_id, r.decided_by, ...timeline.map((t) => t.actor_id)]);
  const open = r.state === "open" || r.state === "investigating";
  const signalOnly = r.signals.every((s) => s.kind && SIGNAL_ONLY.has(s.kind));
  return {
    id: r.id,
    code: r.code,
    partner,
    state: r.state,
    state_label: labelOf(RISK_STATE, r.state),
    lines: lines.map((l) => ({ ...l, held: open })),
    collected_minor: lines.reduce((s, l) => s + BigInt(l.collected_minor), 0n).toString(),
    earned_minor: lines.reduce((s, l) => s + BigInt(l.earned_minor), 0n).toString(),
    signals: r.signals.map((s) => ({ ...s, at: s.at ? iso(s.at) : null, is_conclusion: false })),
    signal_note: "Tín hiệu chưa chứng minh gian lận. Chung IP, thiết bị hay điểm AI không đủ kết luận.",
    signal_only: signalOnly,
    hold_scope: r.hold_scope,
    hold_minor: r.hold_minor,
    owner: who(r.owner_member_id),
    review_due_at: iso(r.review_due_at),
    partner_message: r.partner_message,
    partner_response: r.partner_response,
    partner_response_is_untrusted: true,
    partner_response_flags: (r.partner_response_flags ?? []).map((f) => ({ code: f, label: INJECTION_LABEL[f] ?? f })),
    partner_responded_at: iso(r.partner_responded_at),
    decision: r.decision,
    decision_reason: r.decision_reason,
    decided_by: who(r.decided_by),
    decided_at: iso(r.decided_at),
    evidence_refs: r.evidence_refs ?? [],
    created_at: iso(r.created_at),
    version: r.version,
    documents: [
      { label: "Bằng chứng từ nguồn thanh toán", detail: ctx.has("risk.handle") ? (r.evidence_refs?.length ? r.evidence_refs.join(", ") : "Chưa có bằng chứng xác minh") : "Chỉ người có quyền được đọc" },
      { label: "Thông tin phản hồi đối tác", detail: r.partner_response ? `Đã phản hồi ${iso(r.partner_responded_at) ?? ""}` : "Chưa có phản hồi" }
    ],
    timeline: timeline.map((t) => ({ at: iso(t.occurred_at), action: t.action, summary: t.summary, actor: who(t.actor_id)?.display_name ?? t.actor_name ?? "Hệ thống" })),
    can: {
      request_verification: { allowed: ctx.has("risk.handle") && open, reason: !ctx.has("risk.handle") ? "Cần quyền xử lý rủi ro" : open ? null : "Hồ sơ đã kết luận" },
      decide: { allowed: ctx.has("risk.handle") && open, reason: !ctx.has("risk.handle") ? "Cần quyền xử lý rủi ro" : open ? null : "Hồ sơ đã kết luận" }
    }
  };
}

export async function registerRiskRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/risk", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("risk.read");
    const { state } = z.object({ state: z.string().max(20).optional() }).parse(req.query ?? {});
    const f = await partnerFilter(ctx, "r.partner_id");
    const params: unknown[] = [...f.params];
    let where = f.sql;
    if (state) {
      params.push(state);
      where += ` AND r.state = $${params.length}`;
    }
    const rows = await ctx.q<Record<string, any>>(`SELECT r.id, r.code, r.partner_id, r.order_line_ids, r.signals, r.hold_scope, r.hold_minor::text hold_minor, r.state, r.owner_member_id, r.review_due_at, r.partner_response IS NOT NULL responded, r.created_at, p.code partner_code, p.name partner_name FROM risk_cases r JOIN partners p ON p.id = r.partner_id WHERE ${where} ORDER BY r.created_at DESC`, params);
    const orders = new Map((await ctx.q<{ id: string; order_id: string }>("SELECT id, order_id FROM order_lines WHERE id = ANY($1)", [rows.flatMap((r) => r.order_line_ids ?? [])])).map((x) => [x.id, x.order_id]));
    const who = await people(ctx, rows.map((r) => r.owner_member_id));
    const items = rows.map((r) => ({ id: r.id, code: r.code, partner_code: r.partner_code, partner_name: r.partner_name, orders: (r.order_line_ids ?? []).map((l: string) => orders.get(l) ?? l), first_signal: r.signals?.[0]?.signal ?? null, signal_count: (r.signals ?? []).length, hold_scope: r.hold_scope, hold_minor: r.hold_minor, state: r.state, state_label: labelOf(RISK_STATE, r.state), owner: who(r.owner_member_id), review_due_at: iso(r.review_due_at), responded: r.responded, created_at: iso(r.created_at) }));
    return sendOk(reply, { items, summary: { total: items.length, open: items.filter((i) => i.state === "open" || i.state === "investigating").length, held_minor: items.filter((i) => i.hold_minor && (i.state === "open" || i.state === "investigating")).reduce((s, i) => s + BigInt(i.hold_minor), 0n).toString() } }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/risk/:code", async (req, reply) => {
    const ctx = req.ctx;
    const { code } = req.params as { code: string };
    const r = await loadRisk(ctx, code);
    return sendOk(reply, await riskView(ctx, r), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/risk", async (req, reply) =>
    withIdempotency(req, reply, "POST /risk", async () => {
      const ctx = req.ctx;
      ctx.require("risk.handle");
      const body = zRiskCreate.parse(req.body ?? {});
      const partner = (await ctx.q<{ id: string; code: string }>("SELECT id, code FROM partners WHERE id = $1 OR code = $1", [body.partner_id]))[0];
      if (!partner || !(await canSeePartner(ctx, partner.id))) throw new DomainError("NOT_FOUND");
      const lines = await ctx.q<{ id: string; partner_id: string | null }>("SELECT id, partner_id FROM order_lines WHERE id = ANY($1) OR order_id = ANY($1)", [body.order_line_ids]);
      if (!lines.length || lines.some((l) => l.partner_id !== partner.id)) throw new DomainError("VALIDATION_FAILED", "Phạm vi giữ chỉ gồm dòng ghi nhận cho đối tác này", { fieldErrors: { order_line_ids: "Có dòng ngoài phạm vi đối tác" } });
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const held = (await q.query<{ s: string }>("SELECT COALESCE(sum(holding_minor + available_minor),0)::text s FROM line_balances WHERE order_line_id = ANY($1) AND partner_id = $2", [lines.map((l) => l.id), partner.id])).rows[0].s;
        const id = newId("rsk");
        const code = await nextCode(q, ctx.tenant.id, "RISK");
        await q.query("INSERT INTO risk_cases (id, tenant_id, code, partner_id, order_line_ids, signals, hold_scope, hold_minor, state, owner_member_id, review_due_at, partner_message, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10,$11,$12)", [id, ctx.tenant.id, code, partner.id, lines.map((l) => l.id), JSON.stringify(body.signals.map((s) => ({ ...s, at }))), body.hold_scope, held === "0" ? null : held, ctx.member.id, body.review_due_at, body.partner_message, at]);
        await ctx.audit(q, { action: "risk.opened", object_type: "risk_case", object_id: id, summary: `Mở ${code} cho ${partner.code}: ${body.signals.length} tín hiệu (chưa phải kết luận); giữ ${held} đ trong phạm vi ${body.hold_scope}` });
        await ctx.outbox(q, { aggregate_type: "risk_case", aggregate_id: id, aggregate_version: 1, type: "RiskCaseOpened", payload: { id, version: 1 } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsOfPartner(q, partner.id), category: "risk", kind: "risk.notice", title: "Có khoản đang được kiểm tra thêm thông tin", link: "/p/support", object_type: "risk_case", object_id: id, actor_member_id: ctx.member.id, at });
        return { id, code };
      });
      ctx.emit({ to: "tenant", type: "risk.updated", data: { id: out.id } });
      return { status: 201, body: { data: await riskView(ctx, await loadRisk(ctx, out.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/risk/:code/request-verification", async (req, reply) =>
    withIdempotency(req, reply, "POST /risk/:code/request-verification", async () => {
      const ctx = req.ctx;
      ctx.require("risk.handle");
      const { code } = req.params as { code: string };
      const body = zRequestVerification.parse(req.body ?? {});
      const r = await loadRisk(ctx, code);
      if (r.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ đã đổi (phiên bản ${r.version})`, { currentVersion: r.version });
      if (!["open", "investigating"].includes(r.state)) throw new DomainError("CONFLICT", "Hồ sơ đã kết luận");
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        const next = r.state === "open" ? "investigating" : r.state;
        if (next !== r.state) assertTransition("risk", r.state, next);
        await q.query("UPDATE risk_cases SET state = $2, partner_message = $3, owner_member_id = COALESCE(owner_member_id, $4), version = version + 1 WHERE id = $1", [r.id, next, body.message, ctx.member.id]);
        await ctx.audit(q, { action: "risk.verification_requested", object_type: "risk_case", object_id: r.id, summary: `Yêu cầu đối tác bổ sung xác minh cho ${r.code}`, before: { state: r.state }, after: { state: next } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsOfPartner(q, r.partner_id), category: "risk", kind: "risk.verification", title: "Cần bổ sung thông tin xác minh cho đơn đang kiểm tra", link: "/p/support", object_type: "risk_case", object_id: r.id, actor_member_id: ctx.member.id, at, dedupe_key: `risk.verification:${r.id}:${r.version + 1}` });
      });
      ctx.emit({ to: "tenant", type: "risk.updated", data: { id: r.id } });
      return { status: 200, body: { data: await riskView(ctx, await loadRisk(ctx, r.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/risk/:code/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /risk/:code/decide", async () => {
      const ctx = req.ctx;
      ctx.require("risk.handle");
      const { code } = req.params as { code: string };
      const body = zRiskDecide.parse(req.body ?? {});
      const r = await loadRisk(ctx, code);
      if (r.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ đã đổi (phiên bản ${r.version})`, { currentVersion: r.version });
      if (!["open", "investigating"].includes(r.state)) throw new DomainError("CONFLICT", "Hồ sơ đã kết luận");
      if (body.decision === "confirm_violation" && !body.evidence_refs.length) throw new DomainError("GATE_FAILED", "Tín hiệu (AI, chung IP/thiết bị) chưa đủ kết luận vi phạm: cần bằng chứng xác minh", { fieldErrors: { evidence_refs: "Cần ít nhất một bằng chứng xác minh" } });
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const to = body.decision === "release" ? "resolved" : "rejected";
        assertTransition("risk", r.state, to);
        // Đóng hồ sơ TRƯỚC khi tính lại (blockingReason đọc hồ sơ rủi ro đang mở)
        await q.query("UPDATE risk_cases SET state = $2, decision = $3, decision_reason = $4, decided_by = $5, decided_at = $6, evidence_refs = $7, version = version + 1 WHERE id = $1", [r.id, to, body.decision === "release" ? "Giải toả: không đủ căn cứ vi phạm" : "Xác nhận vi phạm có bằng chứng", body.reason, ctx.member.id, at, body.evidence_refs]);
        const results: { line_id: string; attribution: string; ledger: string; delta: string | null }[] = [];
        for (const lineId of r.order_line_ids) {
          const line = (await q.query<{ id: string; attribution_state: string; partner_id: string | null; membership_id: string | null; policy_version_id: string | null }>("SELECT id, attribution_state, partner_id, membership_id, policy_version_id FROM order_lines WHERE id = $1", [lineId])).rows[0];
          if (!line) continue;
          const last = (await q.query<{ rule: string; evidence: unknown; winner_evidence_id: string | null }>("SELECT rule, evidence, winner_evidence_id FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision DESC LIMIT 1", [lineId])).rows[0];
          let attribution = line.attribution_state;
          if (line.attribution_state === "risk_review") {
            const target = body.decision === "release" ? "locked" : "none";
            assertTransition("attribution", "risk_review", target);
            await writeAttribution(q, ctx.tenant.id, lineId, {
              state: target,
              rule: target === "locked" ? last?.rule ?? "accepted_protected_lead" : "none",
              winner_partner_id: target === "locked" ? line.partner_id ?? r.partner_id : null,
              winner_membership_id: target === "locked" ? line.membership_id : null,
              winner_evidence_id: target === "locked" ? last?.winner_evidence_id ?? null : null,
              policy_version_id: line.policy_version_id,
              evidence: last?.evidence ?? [],
              reason_code: target === "locked" ? "risk_released" : "risk_confirmed",
              reason: `${r.code}: ${body.reason}`.slice(0, 500),
              decided_by: ctx.member.id,
              at
            });
            attribution = target;
          }
          const rc = await recomputeLine(q, ctx.tenant.id, lineId, { sourceKey: `risk:${r.code}:${to}`, sourceRef: r.code, actorId: ctx.member.id, at });
          results.push({ line_id: lineId, attribution, ledger: rc.status, delta: rc.delta });
        }
        await ctx.audit(q, { action: `risk.${to}`, object_type: "risk_case", object_id: r.id, summary: `${r.code}: ${to === "resolved" ? "giải toả, attribution khoá và tính lại theo nguồn" : "xác nhận vi phạm có bằng chứng; không ghi hoa hồng cho dòng trong phạm vi, không tịch thu số dư đã có"}`, reason: body.reason, before: { state: r.state }, after: { state: to, lines: results } });
        await ctx.outbox(q, { aggregate_type: "risk_case", aggregate_id: r.id, aggregate_version: r.version + 1, type: "RiskCaseDecided", payload: { id: r.id, version: r.version + 1, decision: body.decision } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsOfPartner(q, r.partner_id), category: "risk", kind: "risk.decided", title: to === "resolved" ? "Khoản đang kiểm tra đã được giải toả" : "Kết quả kiểm tra đã có; xem chi tiết và phản hồi nếu cần", link: "/p/support", object_type: "risk_case", object_id: r.id, actor_member_id: ctx.member.id, at });
        return results;
      });
      ctx.emit({ to: "tenant", type: "risk.updated", data: { id: r.id } });
      ctx.emit({ to: "tenant", type: "commission.updated", data: { id: r.id } });
      return { status: 200, body: { data: { ...(await riskView(ctx, await loadRisk(ctx, r.id))), results: out }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ cổng: đối tác phản hồi hồ sơ kiểm tra
  app.post("/api/v1/portal/risk/:code/responses", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/risk/:code/responses", async () => {
      const ctx = req.ctx;
      const p = portalPartner(ctx);
      const { code } = req.params as { code: string };
      const body = zPartnerResponse.parse(req.body ?? {});
      const r = (await ctx.q<RiskRow>(`SELECT ${R_COLS} FROM risk_cases WHERE code = $1`, [code]))[0];
      if (!r || r.partner_id !== p.id || !r.partner_message) {
        await auditDenied(ctx, "risk_case", code, "Đối tác phản hồi hồ sơ không thuộc mình");
        throw new DomainError("NOT_FOUND");
      }
      if (r.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã cập nhật; tải lại", { currentVersion: r.version });
      if (!["open", "investigating"].includes(r.state)) throw new DomainError("CONFLICT", "Hồ sơ đã có kết luận");
      const flags = detectSupportInjection(body.response, detectPromptInjection);
      await ctx.tx(async (q) => {
        await q.query("UPDATE risk_cases SET partner_response = $2, partner_response_flags = $3, partner_responded_at = $4, version = version + 1 WHERE id = $1", [r.id, body.response, flags, ctx.nowIso()]);
        await ctx.audit(q, { action: "risk.partner_responded", object_type: "risk_case", object_id: r.id, summary: `${p.code} phản hồi ${r.code}${flags.length ? " (có câu dạng ra lệnh, gắn cờ, không thực thi)" : ""}` });
        if (r.owner_member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.owner_member_id], category: "risk", kind: "risk.partner_responded", title: `${p.code} đã phản hồi ${r.code}`, link: `/risk/${r.code}`, object_type: "risk_case", object_id: r.id, actor_member_id: ctx.member.id, at: ctx.nowIso(), dedupe_key: `risk.responded:${r.id}:${r.version + 1}` });
      });
      ctx.emit({ to: "tenant", type: "risk.updated", data: { id: r.id } });
      return { status: 200, body: { data: { code: r.code, responded: true, flagged: flags.length > 0, note: "Phản hồi đã lưu; người xử lý sẽ xem xét. Phản hồi không tự đổi kết quả." }, meta: ctx.meta() } };
    }, { required: true })
  );
}
