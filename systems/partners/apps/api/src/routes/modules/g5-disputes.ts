/**
 * G5 · Khiếu nại hoa hồng (M23) + điều chỉnh có duyệt + hỗ trợ/khiếu nại từ cổng (M40).
 * - Không tự sửa đơn hay sổ: kết luận đổi tiền → adjustment chờ duyệt (maker ≠ checker) → bút toán bù có nguồn.
 * - Phân công người xử lý độc lập (không phải người quản lý đối tác, không phải người tạo); chỉ người được phân công kết luận.
 * - Giữ tiền chỉ ở dòng tranh chấp (AC29); phần còn lại tiếp tục lập đợt chi.
 * - Cổng: chỉ đơn/nguồn/tệp của chính đối tác (404 nhất quán khi dò), nội dung là dữ liệu không đáng tin (gắn cờ, không thực thi).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ADJUSTMENT_STATE, ATTRIBUTION_STATE, DISPUTE_CATEGORY, DISPUTE_STATE, DomainError, labelOf, zReason } from "@taki/contracts";
import { assertTransition, detectPromptInjection, newId } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { auditDenied, canSeePartner, partnerFilter, portalPartner } from "../../lib/access";
import { createApproval, decideApproval } from "../../lib/approvals";
import { nextCode } from "../../lib/codes";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { putObject } from "../../lib/storage";
import { INJECTION_LABEL, detectSupportInjection, people, zRefs, zSignedMoneyStr } from "../../lib/g5-common";
import { ADJ_COLS, adjustmentHash, memberIdsOfPartner, type AdjustmentRow } from "../../lib/g5-handlers";
import type { ServerDeps } from "../../server";

const zDisputeCreate = z.strictObject({ object_ref: z.string().trim().min(1).max(120), category: z.enum(["missing_order", "attribution", "rate", "refund", "payout"]), description: z.string().trim().min(1).max(4000), evidence_refs: zRefs });
const zAssign = z.strictObject({ assignee_member_id: z.string().trim().min(1).max(80), expected_version: z.number().int().min(1), due_at: z.string().datetime({ offset: true }).optional() });
const zDecide = z.strictObject({
  outcome: z.enum(["no_change", "adjust", "reject"]),
  reason: zReason,
  expected_version: z.number().int().min(1),
  adjustment: z.strictObject({ amount_minor: zSignedMoneyStr, evidence_refs: zRefs.min(1, "Điều chỉnh cần chứng từ") }).optional()
});
const zAdjApprove = z.strictObject({ decision: z.enum(["approve", "reject"]), expected_hash: z.string().min(1).max(200), reason: z.string().trim().min(1).max(2000) });
const zUpload = z.strictObject({ file_name: z.string().trim().min(1).max(160), mime: z.string().trim().min(3).max(100), content_base64: z.string().min(1).max(2_000_000) });

const HOLD_CATEGORIES = new Set(["attribution", "rate", "refund", "missing_order"]);

interface DisputeRow {
  id: string;
  code: string;
  partner_id: string;
  object_ref: string;
  order_line_id: string | null;
  statement_id: string | null;
  category: string;
  description: string;
  evidence_refs: string[];
  state: string;
  assignee_member_id: string | null;
  due_at: string | null;
  hold_minor: string | null;
  hold_scope: string | null;
  decision: string | null;
  ledger_impact: string | null;
  created_by: string;
  created_via: string;
  injection_flags: string[];
  created_at: string;
  updated_at: string;
  version: number;
  assigned_by: string | null;
  assigned_at: string | null;
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  adjustment_id: string | null;
}
const D_COLS = "id, code, partner_id, object_ref, order_line_id, statement_id, category, description, evidence_refs, state, assignee_member_id, due_at, hold_minor::text hold_minor, hold_scope, decision, ledger_impact, created_by, created_via, injection_flags, created_at, updated_at, version, assigned_by, assigned_at, decision_reason, decided_by, decided_at, adjustment_id";

// ------------------------------------------------------------------ xác định đối tượng khiếu nại

interface Resolved {
  partner_id: string | null;
  line: Record<string, any> | null;
  statement_id: string | null;
  label: string;
}

/** Cổng: chỉ đơn ghi nhận cho mình hoặc đơn mình có bằng chứng nguồn (lead/coupon/click); khác → 404 nhất quán + audit. */
async function resolvePortalObject(ctx: Ctx, ref: string): Promise<Resolved> {
  const me = portalPartner(ctx).id;
  const deny = async () => {
    await auditDenied(ctx, "dispute_object", ref, "Đối tác khiếu nại đối tượng không thuộc nguồn của mình");
    return new DomainError("NOT_FOUND", "Không tìm thấy đơn hoặc chứng từ trong phạm vi của bạn");
  };
  if (/^ST-\d+$/i.test(ref)) {
    const s = (await ctx.q<{ id: string; partner_id: string; code: string }>("SELECT id, partner_id, code FROM statements WHERE code = $1", [ref.toUpperCase()]))[0];
    if (!s || s.partner_id !== me) throw await deny();
    return { partner_id: me, line: null, statement_id: s.id, label: s.code };
  }
  if (/^PAY-\d+$/i.test(ref)) {
    const a = (await ctx.q<{ code: string; partner_id: string }>("SELECT code, partner_id FROM payment_attempts WHERE code = $1", [ref.toUpperCase()]))[0];
    if (!a || a.partner_id !== me) throw await deny();
    return { partner_id: me, line: null, statement_id: null, label: a.code };
  }
  const line = (await ctx.q("SELECT * FROM order_lines WHERE id = $1 OR order_id = $1 ORDER BY line_no LIMIT 1", [ref]))[0];
  if (!line) throw await deny();
  if (line.partner_id !== me) {
    const ev = (await ctx.q("SELECT 1 FROM attribution_decisions WHERE order_line_id = $1 AND evidence @> $2::jsonb LIMIT 1", [line.id, JSON.stringify([{ partner_id: me }])]))[0];
    if (!ev) throw await deny();
  }
  return { partner_id: me, line, statement_id: null, label: String(line.order_id) };
}

async function resolveStaffObject(ctx: Ctx, ref: string): Promise<Resolved> {
  if (/^ST-\d+$/i.test(ref)) {
    const s = (await ctx.q<{ id: string; partner_id: string; code: string }>("SELECT id, partner_id, code FROM statements WHERE code = $1 OR id = $1", [ref.toUpperCase()]))[0];
    if (!s || !(await canSeePartner(ctx, s.partner_id))) throw new DomainError("NOT_FOUND");
    return { partner_id: s.partner_id, line: null, statement_id: s.id, label: s.code };
  }
  if (/^PAY-\d+$/i.test(ref)) {
    const a = (await ctx.q<{ code: string; partner_id: string }>("SELECT code, partner_id FROM payment_attempts WHERE code = $1", [ref.toUpperCase()]))[0];
    if (!a || !(await canSeePartner(ctx, a.partner_id))) throw new DomainError("NOT_FOUND");
    return { partner_id: a.partner_id, line: null, statement_id: null, label: a.code };
  }
  const line = (await ctx.q("SELECT * FROM order_lines WHERE id = $1 OR order_id = $1 ORDER BY line_no LIMIT 1", [ref]))[0];
  if (!line || (line.partner_id && !(await canSeePartner(ctx, line.partner_id)))) throw new DomainError("NOT_FOUND");
  if (!line.partner_id) throw new DomainError("GATE_FAILED", "Đơn chưa ghi nhận cho đối tác nào: khiếu nại do đối tác có nguồn gửi từ cổng, hoặc xử lý ở màn xem xét attribution");
  return { partner_id: line.partner_id, line, statement_id: null, label: String(line.order_id) };
}

/** Bằng chứng từ cổng: chỉ mã giới thiệu, link, coupon, tệp của chính đối tác. Thông điệp lỗi giống nhau (không lộ tồn tại). */
async function validatePortalEvidence(ctx: Ctx, refs: string[]): Promise<void> {
  const me = portalPartner(ctx).id;
  for (const raw of refs) {
    const r = raw.replace(/^EVD-/i, "");
    let ok = false;
    if (/^att_/.test(r)) ok = Boolean((await ctx.q("SELECT 1 FROM attachments WHERE id = $1 AND owner_partner_id = $2", [r, me]))[0]);
    else if (/^RF-/i.test(r)) ok = Boolean((await ctx.q("SELECT 1 FROM referrals WHERE code = $1 AND partner_id = $2", [r.toUpperCase(), me]))[0]);
    else if (/^LNK-/i.test(r)) ok = Boolean((await ctx.q("SELECT 1 FROM referral_links WHERE code = $1 AND partner_id = $2", [r.toUpperCase(), me]))[0]);
    else ok = Boolean((await ctx.q("SELECT 1 FROM coupons WHERE code = $1 AND partner_id = $2", [r, me]))[0]);
    if (!ok) {
      await auditDenied(ctx, "evidence", raw, "Đối tác đính kèm nguồn không thuộc mình hoặc không tồn tại");
      throw new DomainError("FILE_REJECTED", "Chỉ đính kèm nguồn của chính bạn: mã giới thiệu, link, coupon hoặc tệp đã tải lên", { fieldErrors: { evidence_refs: `Không dùng được: ${raw.slice(0, 40)}` } });
    }
  }
}

async function createDispute(ctx: Ctx, body: z.infer<typeof zDisputeCreate>, obj: Resolved, via: "portal" | "staff") {
  const flags = detectSupportInjection(body.description, detectPromptInjection);
  const days = Number(ctx.setting("dispute_response_days" as never, 0 as never) ?? 0);
  const at = ctx.nowIso();
  return ctx.tx(async (q) => {
    let hold: string | null = null;
    let scope = "Không giữ tiền";
    if (obj.line) {
      const bal = (await q.query<{ s: string }>("SELECT (holding_minor + available_minor)::text s FROM line_balances WHERE order_line_id = $1 AND partner_id = $2", [obj.line.id, obj.partner_id])).rows[0];
      if (HOLD_CATEGORIES.has(body.category) && bal && BigInt(bal.s) > 0n) {
        hold = bal.s;
        scope = `Chỉ dòng ${obj.line.id}; phần còn lại tiếp tục đối soát và chi`;
      } else scope = `Chỉ dòng ${obj.line.id} (chưa phát sinh số khả dụng cần giữ)`;
    }
    const id = newId("dsp");
    const code = await nextCode(q, ctx.tenant.id, "CASE");
    await q.query(
      `INSERT INTO disputes (id, tenant_id, code, partner_id, object_ref, order_line_id, statement_id, category, description, evidence_refs, state, assignee_member_id, due_at, hold_minor, hold_scope, decision, ledger_impact, created_by, created_via, injection_flags, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'open',NULL,$11,$12,$13,NULL,$14,$15,$16,$17,$18,$18)`,
      [id, ctx.tenant.id, code, obj.partner_id, obj.label, obj.line?.id ?? null, obj.statement_id, body.category, body.description, body.evidence_refs, days > 0 ? new Date(ctx.now().getTime() + days * 86_400_000).toISOString() : null, hold, scope, "Chưa có; kết luận đổi tiền phải qua quyết định và bút toán có nguồn", ctx.member.id, via, flags, at]
    );
    const atts = body.evidence_refs.map((r) => r.replace(/^EVD-/i, "")).filter((r) => r.startsWith("att_"));
    if (atts.length) await q.query("UPDATE attachments SET object_type = 'dispute', object_id = $2 WHERE id = ANY($1) AND owner_partner_id = $3", [atts, id, obj.partner_id]);
    await ctx.audit(q, { action: "dispute.opened", object_type: "dispute", object_id: id, summary: `${code} (${labelOf(DISPUTE_CATEGORY, body.category)}) cho ${obj.label}${hold ? `; giữ ${hold} đ chỉ ở dòng tranh chấp` : ""}${flags.length ? "; nội dung có câu dạng ra lệnh (gắn cờ, không thực thi)" : ""}`, after: { state: "open", hold_minor: hold, flags } });
    await ctx.outbox(q, { aggregate_type: "dispute", aggregate_id: id, aggregate_version: 1, type: "DisputeOpened", payload: { id, version: 1 } });
    const owner = (await q.query<{ owner_member_id: string | null }>("SELECT owner_member_id FROM partners WHERE id = $1", [obj.partner_id])).rows[0]?.owner_member_id;
    const handlers = (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE status = 'active' AND kind = 'employee' AND roles && ARRAY['channel_manager','reconciler']::text[]")).rows.map((r) => r.member_id);
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: owner ? [owner] : handlers, category: "dispute", kind: "dispute.opened", title: `Khiếu nại mới ${code} cần phân công người xử lý độc lập`, link: `/disputes/${code}`, object_type: "dispute", object_id: id, actor_member_id: ctx.member.id, at });
    return { id, code, hold, flags };
  });
}

// ------------------------------------------------------------------ chi tiết cho nhân viên

const HANDLER_ROLES = ["channel_manager", "reconciler"];

async function disputeView(ctx: Ctx, d: DisputeRow) {
  const partner = (await ctx.q<{ id: string; code: string; name: string; kind: string; owner_member_id: string | null }>("SELECT id, code, name, kind, owner_member_id FROM partners WHERE id = $1", [d.partner_id]))[0];
  let line: Record<string, any> | null = null;
  let evidence: Record<string, any>[] = [];
  if (d.order_line_id) {
    const l = (await ctx.q<Record<string, any>>("SELECT ol.id, ol.order_id, ol.product_code, ol.product_name, ol.customer_code, ol.eligible_value_minor::text eligible_minor, ol.attribution_state, ol.partner_id, ol.order_status, (SELECT COALESCE(sum(amount_minor),0)::text FROM receipt_allocations ra WHERE ra.order_line_id = ol.id) collected_minor, (SELECT COALESCE(sum(amount_minor),0)::text FROM refund_allocations rf WHERE rf.order_line_id = ol.id) refunded_minor FROM order_lines ol WHERE ol.id = $1", [d.order_line_id]))[0];
    const lb = (await ctx.q<Record<string, string>>("SELECT holding_minor::text holding, available_minor::text available, reserved_minor::text reserved, paid_minor::text paid, earned_net_minor::text earned_net FROM line_balances WHERE order_line_id = $1 AND partner_id = $2", [d.order_line_id, d.partner_id]))[0] ?? null;
    const dec = (await ctx.q<{ revision: number; state: string; rule: string; evidence: any[]; reason: string | null; decided_at: string }>("SELECT revision, state, rule, evidence, reason, decided_at FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision DESC LIMIT 1", [d.order_line_id]))[0];
    const pids = [...new Set((dec?.evidence ?? []).map((e: any) => e.partner_id).filter(Boolean))];
    const pmap = new Map((await ctx.q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM partners WHERE id = ANY($1)", [pids])).map((p) => [p.id, p]));
    evidence = (dec?.evidence ?? []).map((e: any) => ({ id: e.id, kind: e.kind, partner: pmap.get(e.partner_id) ?? null, eligible: e.eligible, reason: e.reason, is_claimant: e.partner_id === d.partner_id }));
    line = l ? { ...l, attribution_label: labelOf(ATTRIBUTION_STATE, l.attribution_state), attributed_to_claimant: l.partner_id === d.partner_id, balances: lb, attribution: dec ? { revision: dec.revision, state: dec.state, rule: dec.rule, reason: dec.reason, decided_at: iso(dec.decided_at) } : null } : null;
  }
  const statement = d.statement_id ? (await ctx.q<Record<string, any>>("SELECT id, code, state, revision, period_code FROM statements WHERE id = $1", [d.statement_id]))[0] ?? null : null;
  const atts = await ctx.q<Record<string, any>>("SELECT id, file_name, mime, size_bytes, injection_flags, uploaded_at FROM attachments WHERE object_type = 'dispute' AND object_id = $1 ORDER BY uploaded_at", [d.id]);
  const adjs = await ctx.q<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE dispute_id = $1 ORDER BY created_at DESC`, [d.id]);
  const aprs = adjs.length ? await ctx.q<{ id: string; code: string; object_id: string; state: string; content_hash: string; maker_member_id: string; decided_by: string | null; decision_reason: string | null }>("SELECT id, code, object_id, state, content_hash, maker_member_id, decided_by, decision_reason FROM approvals WHERE object_type = 'adjustment' AND object_id = ANY($1) ORDER BY created_at DESC", [adjs.map((a) => a.id)]) : [];
  const timeline = await ctx.q<{ action: string; summary: string; actor_id: string; actor_name: string | null; occurred_at: string; outcome: string }>("SELECT action, summary, actor_id, actor_name, occurred_at, outcome FROM audit_events WHERE object_type = 'dispute' AND object_id = $1 ORDER BY occurred_at", [d.id]);
  const who = await people(ctx, [d.assignee_member_id, d.assigned_by, d.decided_by, partner?.owner_member_id, ...adjs.flatMap((a) => [a.maker_member_id, a.checker_member_id]), ...timeline.map((t) => t.actor_id)]);
  const me = ctx.member.id;
  const open = d.state === "open" || d.state === "investigating";
  return {
    id: d.id,
    code: d.code,
    partner: partner ? { id: partner.id, code: partner.code, name: partner.name, kind: partner.kind, owner: who(partner.owner_member_id) } : null,
    object_ref: d.object_ref,
    order_line_id: d.order_line_id,
    line,
    statement,
    category: d.category,
    category_label: labelOf(DISPUTE_CATEGORY, d.category),
    state: d.state,
    state_label: labelOf(DISPUTE_STATE, d.state),
    description: d.description,
    description_is_untrusted: true,
    injection_flags: d.injection_flags.map((f) => ({ code: f, label: INJECTION_LABEL[f] ?? f })),
    evidence_refs: d.evidence_refs,
    evidence_to_compare: evidence,
    attachments: atts.map((a) => ({ ...a, uploaded_at: iso(a.uploaded_at), injection_flags: (a.injection_flags ?? []).map((f: string) => ({ code: f, label: INJECTION_LABEL[f] ?? f })) })),
    assignee: who(d.assignee_member_id),
    assigned_by: who(d.assigned_by),
    assigned_at: iso(d.assigned_at),
    due_at: iso(d.due_at),
    hold_minor: d.hold_minor,
    hold_scope: d.hold_scope,
    decision: d.decision,
    decision_reason: d.decision_reason,
    decided_by: who(d.decided_by),
    decided_at: iso(d.decided_at),
    ledger_impact: d.ledger_impact,
    created_via: d.created_via,
    created_at: iso(d.created_at),
    updated_at: iso(d.updated_at),
    version: d.version,
    steps: [
      { key: "received", label: "Tiếp nhận", done: true, detail: d.created_via === "portal" ? "Đối tác gửi từ cổng" : "Nhân viên tạo hồ sơ" },
      { key: "review", label: "Đối chiếu", done: Boolean(d.assignee_member_id), detail: d.assignee_member_id ? `Người xử lý độc lập: ${who(d.assignee_member_id)?.display_name ?? ""}` : "Chưa phân công người xử lý" },
      { key: "decision", label: "Kết luận", done: !open, detail: open ? "Chưa có quyết định" : `${d.decision ?? ""}${d.ledger_impact ? ` · ${d.ledger_impact}` : ""}` }
    ],
    adjustments: adjs.map((a) => {
      const apr = aprs.find((x) => x.object_id === a.id && x.state === "pending") ?? aprs.find((x) => x.object_id === a.id) ?? null;
      return {
        id: a.id,
        code: a.code,
        amount_minor: a.amount_minor,
        state: a.state,
        state_label: labelOf(ADJUSTMENT_STATE, a.state),
        reason: a.reason,
        evidence_refs: a.evidence_refs,
        content_hash: a.content_hash,
        maker: who(a.maker_member_id),
        checker: who(a.checker_member_id),
        decided_at: iso(a.decided_at),
        approval: apr ? { code: apr.code, state: apr.state, content_hash: apr.content_hash } : null,
        can_approve: { allowed: ctx.has("adjustment.approve") && a.state === "pending" && a.maker_member_id !== me, reason: !ctx.has("adjustment.approve") ? "Cần quyền duyệt điều chỉnh" : a.maker_member_id === me ? "Người lập không tự duyệt" : a.state !== "pending" ? "Đã có quyết định" : null }
      };
    }),
    timeline: timeline.map((t) => ({ at: iso(t.occurred_at), action: t.action, summary: t.summary, actor: who(t.actor_id)?.display_name ?? t.actor_name ?? "Hệ thống", outcome: t.outcome })),
    can: {
      assign: { allowed: ctx.has("dispute.handle") && open, reason: !ctx.has("dispute.handle") ? "Cần quyền xử lý khiếu nại" : open ? null : "Khiếu nại đã kết luận" },
      decide: { allowed: ctx.has("dispute.handle") && open && d.assignee_member_id === me, reason: !ctx.has("dispute.handle") ? "Cần quyền xử lý khiếu nại" : !open ? "Khiếu nại đã kết luận" : !d.assignee_member_id ? "Cần phân công người xử lý trước" : d.assignee_member_id !== me ? "Chỉ người được phân công kết luận" : null }
    },
    independence: { excluded_member_ids: [partner?.owner_member_id, d.created_by].filter(Boolean), rule: "Người xử lý không là người quản lý đối tác và không là người tạo khiếu nại" }
  };
}

async function loadDispute(ctx: Ctx, idOrCode: string): Promise<DisputeRow> {
  ctx.require("dispute.read");
  const d = (await ctx.q<DisputeRow>(`SELECT ${D_COLS} FROM disputes WHERE id = $1 OR code = $1`, [idOrCode]))[0];
  if (!d || !(await canSeePartner(ctx, d.partner_id))) throw new DomainError("NOT_FOUND");
  return d;
}

async function portalSupportData(ctx: Ctx) {
  const p = portalPartner(ctx);
  const own = await ctx.q<Record<string, any>>("SELECT ol.id, ol.order_id, ol.customer_code, ol.order_status, 'attributed' relation FROM order_lines ol WHERE ol.partner_id = $1 ORDER BY ol.order_id", [p.id]);
  const claim = await ctx.q<Record<string, any>>("SELECT ol.id, ol.order_id, ol.customer_code, ol.order_status, 'evidence' relation FROM order_lines ol WHERE (ol.partner_id IS NULL OR ol.partner_id <> $1) AND EXISTS (SELECT 1 FROM attribution_decisions ad WHERE ad.order_line_id = ol.id AND ad.evidence @> $2::jsonb) ORDER BY ol.order_id", [p.id, JSON.stringify([{ partner_id: p.id }])]);
  const statements = await ctx.q<Record<string, any>>("SELECT code, period_code, state FROM statements WHERE partner_id = $1 AND state <> 'superseded' ORDER BY code", [p.id]);
  const disputes = await ctx.q<Record<string, any>>("SELECT code, object_ref, category, state, hold_minor::text hold_minor, hold_scope, decision, ledger_impact, due_at, created_at, injection_flags FROM disputes WHERE partner_id = $1 ORDER BY created_at DESC", [p.id]);
  const risks = await ctx.q<Record<string, any>>("SELECT code, state, partner_message, partner_response, partner_responded_at, review_due_at, version, order_line_ids FROM risk_cases WHERE partner_id = $1 AND partner_message IS NOT NULL ORDER BY created_at DESC", [p.id]);
  const lineOrders = new Map((await ctx.q<{ id: string; order_id: string }>("SELECT id, order_id FROM order_lines WHERE id = ANY($1)", [risks.flatMap((r) => r.order_line_ids ?? [])])).map((r) => [r.id, r.order_id]));
  const atts = await ctx.q<Record<string, any>>("SELECT id, file_name, mime, size_bytes, object_type, injection_flags, uploaded_at FROM attachments WHERE owner_partner_id = $1 ORDER BY uploaded_at DESC LIMIT 20", [p.id]);
  return {
    orders: [...own, ...claim].map((o) => ({ line_id: o.id, order_id: o.order_id, customer_code: o.customer_code, relation: o.relation, label: `${o.order_id} · ${o.customer_code}${o.order_status === "cancelled" ? " · Đơn huỷ" : ""}${o.relation === "evidence" ? " · Bạn có nguồn giới thiệu" : ""}` })),
    statements,
    categories: Object.entries(DISPUTE_CATEGORY).map(([key, v]) => ({ key, label: v.label })),
    disputes: disputes.map((d): Record<string, any> => ({ ...d, category_label: labelOf(DISPUTE_CATEGORY, d.category), state_label: labelOf(DISPUTE_STATE, d.state), due_at: iso(d.due_at), created_at: iso(d.created_at), flagged: (d.injection_flags ?? []).length > 0 })),
    risk_notices: risks.map((r) => ({ code: r.code, state: r.state, state_label: r.state === "resolved" ? "Đã giải toả" : r.state === "rejected" ? "Đã kết luận" : "Đang kiểm tra", message: r.partner_message, response: r.partner_response, responded_at: iso(r.partner_responded_at), review_due_at: iso(r.review_due_at), version: r.version, orders: (r.order_line_ids ?? []).map((l: string) => lineOrders.get(l) ?? l), can_respond: r.state === "open" || r.state === "investigating" })),
    attachments: atts.map((a) => ({ ...a, uploaded_at: iso(a.uploaded_at), flagged: (a.injection_flags ?? []).length > 0 })),
    limits: { max_bytes: Math.min(Number(ctx.setting("max_file_mb", 5)) * 1024 * 1024, 1_400_000), allowed_mime: ctx.setting("partner_support_mime", ["image/png", "image/jpeg", "application/pdf", "text/plain"]) as string[] }
  };
}

export async function registerDisputeRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/disputes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dispute.read");
    const { state, category } = z.object({ state: z.string().max(20).optional(), category: z.string().max(30).optional() }).parse(req.query ?? {});
    const f = await partnerFilter(ctx, "d.partner_id");
    const params: unknown[] = [...f.params];
    let where = f.sql;
    if (state) {
      params.push(state);
      where += ` AND d.state = $${params.length}`;
    }
    if (category) {
      params.push(category);
      where += ` AND d.category = $${params.length}`;
    }
    const rows = await ctx.q<Record<string, any>>(`SELECT d.id, d.code, d.object_ref, d.order_line_id, d.category, d.state, d.assignee_member_id, d.due_at, d.hold_minor::text hold_minor, d.hold_scope, d.decision, d.ledger_impact, d.created_via, d.injection_flags, d.created_at, d.version, p.code partner_code, p.name partner_name FROM disputes d JOIN partners p ON p.id = d.partner_id WHERE ${where} ORDER BY d.created_at DESC, d.code DESC`, params);
    const who = await people(ctx, rows.map((r) => r.assignee_member_id));
    const items: Record<string, any>[] = rows.map((r) => ({ ...r, category_label: labelOf(DISPUTE_CATEGORY, r.category), state_label: labelOf(DISPUTE_STATE, r.state), assignee: who(r.assignee_member_id), due_at: iso(r.due_at), created_at: iso(r.created_at), flagged: (r.injection_flags ?? []).length > 0 }));
    return sendOk(reply, { items, summary: { total: items.length, open: items.filter((i) => i.state === "open" || i.state === "investigating").length, unassigned: items.filter((i) => !i.assignee_member_id && (i.state === "open" || i.state === "investigating")).length, held_minor: items.filter((i) => i.hold_minor).reduce((s, i) => s + BigInt(i.hold_minor), 0n).toString() } }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/disputes/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const d = await loadDispute(ctx, id);
    return sendOk(reply, await disputeView(ctx, d), ctx.meta({ as_of: ctx.nowIso(), warnings: d.injection_flags.length ? ["Nội dung đối tác có câu dạng ra lệnh: chỉ là dữ liệu, hệ thống không thực thi"] : [] }));
  });

  app.post("/api/v1/disputes", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes", async () => {
      const ctx = req.ctx;
      ctx.require("dispute.handle");
      const body = zDisputeCreate.parse(req.body ?? {});
      const obj = await resolveStaffObject(ctx, body.object_ref);
      const r = await createDispute(ctx, body, obj, "staff");
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: r.id } });
      return { status: 201, body: { data: await disputeView(ctx, await loadDispute(ctx, r.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/disputes/:id/assign", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes/:id/assign", async () => {
      const ctx = req.ctx;
      ctx.require("dispute.handle");
      const { id } = req.params as { id: string };
      const body = zAssign.parse(req.body ?? {});
      const d = await loadDispute(ctx, id);
      if (d.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Khiếu nại đã đổi (phiên bản ${d.version})`, { currentVersion: d.version });
      if (!["open", "investigating"].includes(d.state)) throw new DomainError("CONFLICT", "Khiếu nại đã kết luận");
      const m = (await ctx.q<{ member_id: string; roles: string[]; kind: string }>("SELECT member_id, roles, kind FROM memberships WHERE member_id = $1 AND status = 'active'", [body.assignee_member_id]))[0];
      if (!m || m.kind !== "employee" || !m.roles.some((r) => HANDLER_ROLES.includes(r))) throw new DomainError("VALIDATION_FAILED", "Người xử lý phải là nhân viên có quyền xử lý khiếu nại", { fieldErrors: { assignee_member_id: "Không hợp lệ" } });
      const owner = (await ctx.q<{ owner_member_id: string | null }>("SELECT owner_member_id FROM partners WHERE id = $1", [d.partner_id]))[0]?.owner_member_id;
      if (body.assignee_member_id === owner || body.assignee_member_id === d.created_by) throw new DomainError("VALIDATION_FAILED", "Người xử lý phải độc lập: không là người quản lý đối tác hoặc người tạo khiếu nại", { fieldErrors: { assignee_member_id: "Không độc lập" } });
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        const next = d.state === "open" ? "investigating" : d.state;
        if (next !== d.state) assertTransition("dispute", d.state, next);
        const u = await q.query("UPDATE disputes SET state = $3, assignee_member_id = $4, assigned_by = $5, assigned_at = $6, due_at = COALESCE($7, due_at), updated_at = $6, version = version + 1 WHERE id = $1 AND version = $2", [d.id, d.version, next, body.assignee_member_id, ctx.member.id, at, body.due_at ?? null]);
        if (!u.affectedRows) throw new DomainError("VERSION_CONFLICT", "Khiếu nại vừa được cập nhật");
        const who = (await q.query<{ display_name: string }>("SELECT display_name FROM members WHERE id = $1", [body.assignee_member_id])).rows[0]?.display_name ?? body.assignee_member_id;
        await ctx.audit(q, { action: "dispute.assigned", object_type: "dispute", object_id: d.id, summary: `Phân công ${who} xử lý ${d.code} (độc lập)`, before: { assignee: d.assignee_member_id, state: d.state }, after: { assignee: body.assignee_member_id, state: next } });
        await ctx.outbox(q, { aggregate_type: "dispute", aggregate_id: d.id, aggregate_version: d.version + 1, type: "DisputeAssigned", payload: { id: d.id, version: d.version + 1 } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.assignee_member_id], category: "dispute", kind: "dispute.assigned", title: `Bạn được phân công xử lý ${d.code}`, link: `/disputes/${d.code}`, object_type: "dispute", object_id: d.id, actor_member_id: ctx.member.id, at, dedupe_key: `dispute.assigned:${d.id}:${body.assignee_member_id}` });
      });
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: d.id } });
      return { status: 200, body: { data: await disputeView(ctx, await loadDispute(ctx, d.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/disputes/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /disputes/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("dispute.handle");
      const { id } = req.params as { id: string };
      const body = zDecide.parse(req.body ?? {});
      const d = await loadDispute(ctx, id);
      if (d.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Khiếu nại đã đổi (phiên bản ${d.version})`, { currentVersion: d.version });
      if (!["open", "investigating"].includes(d.state)) throw new DomainError("CONFLICT", "Khiếu nại đã kết luận");
      if (!d.assignee_member_id) throw new DomainError("GATE_FAILED", "Cần phân công người xử lý độc lập trước khi kết luận");
      if (d.assignee_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người được phân công xử lý mới kết luận khiếu nại");
      if (body.outcome === "adjust" && !body.adjustment) throw new DomainError("VALIDATION_FAILED", "Kết luận đổi tiền cần số tiền điều chỉnh và chứng từ", { fieldErrors: { adjustment: "Bắt buộc" } });
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const to = body.outcome === "reject" ? "rejected" : "resolved";
        assertTransition("dispute", d.state, to);
        let adjCode: string | null = null;
        let impact = body.outcome === "reject" ? "Không chấp nhận; sổ không đổi" : "Không thay đổi tiền";
        let adjId: string | null = null;
        if (body.outcome === "adjust" && body.adjustment) {
          adjId = newId("adj");
          adjCode = await nextCode(q, ctx.tenant.id, "ADJ");
          const row = { code: adjCode, dispute_id: d.id, partner_id: d.partner_id, order_line_id: d.order_line_id, amount_minor: body.adjustment.amount_minor, reason: body.reason, evidence_refs: body.adjustment.evidence_refs };
          const hash = adjustmentHash(row);
          assertTransition("adjustment", "draft", "pending");
          await q.query("INSERT INTO adjustments (id, tenant_id, code, dispute_id, partner_id, order_line_id, amount_minor, reason, evidence_refs, state, content_hash, maker_member_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11,$12)", [adjId, ctx.tenant.id, adjCode, d.id, d.partner_id, d.order_line_id, body.adjustment.amount_minor, body.reason, body.adjustment.evidence_refs, hash, ctx.member.id, at]);
          await createApproval(q, ctx, { object_type: "adjustment", object_id: adjId, content_hash: hash, revision: 1, title: `Điều chỉnh ${adjCode} cho ${d.code}`, summary: `${body.adjustment.amount_minor} đ · ${body.reason}`.slice(0, 300) });
          impact = `Chờ duyệt điều chỉnh ${adjCode} (${body.adjustment.amount_minor} đ); chưa ghi sổ`;
        }
        const keepHold = body.outcome === "adjust";
        await q.query("UPDATE disputes SET state = $3, decision = $4, decision_reason = $5, decided_by = $6, decided_at = $7, ledger_impact = $8, adjustment_id = $9, hold_minor = CASE WHEN $10 THEN hold_minor ELSE NULL END, updated_at = $7, version = version + 1 WHERE id = $1 AND version = $2", [d.id, d.version, to, body.outcome === "adjust" ? "Chấp nhận, đổi tiền qua điều chỉnh có duyệt" : body.outcome === "no_change" ? "Giải thích, không đổi tiền" : "Không chấp nhận", body.reason, ctx.member.id, at, impact, adjId, keepHold]);
        await ctx.audit(q, { action: "dispute.decided", object_type: "dispute", object_id: d.id, summary: `${d.code}: ${body.outcome === "adjust" ? `đề xuất ${adjCode} chờ duyệt độc lập` : body.outcome === "no_change" ? "không đổi tiền" : "không chấp nhận"}`, reason: body.reason, before: { state: d.state }, after: { state: to, adjustment: adjCode } });
        await ctx.outbox(q, { aggregate_type: "dispute", aggregate_id: d.id, aggregate_version: d.version + 1, type: "DisputeDecided", payload: { id: d.id, version: d.version + 1, outcome: body.outcome } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsOfPartner(q, d.partner_id), category: "dispute", kind: "dispute.decided", title: `${d.code} đã có kết luận`, link: "/p/support", object_type: "dispute", object_id: d.id, actor_member_id: ctx.member.id, at });
        return { adjCode };
      });
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: d.id } });
      return { status: 200, body: { data: { ...(await disputeView(ctx, await loadDispute(ctx, d.id))), adjustment_code: out.adjCode }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/adjustments/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("adjustment.approve", "dispute.read");
    const { id } = req.params as { id: string };
    const a = (await ctx.q<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE id = $1 OR code = $1`, [id]))[0];
    if (!a || !(await canSeePartner(ctx, a.partner_id))) throw new DomainError("NOT_FOUND");
    const who = await people(ctx, [a.maker_member_id, a.checker_member_id]);
    return sendOk(reply, { ...a, state_label: labelOf(ADJUSTMENT_STATE, a.state), maker: who(a.maker_member_id), checker: who(a.checker_member_id), created_at: iso(a.created_at), decided_at: iso(a.decided_at) }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/adjustments/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /adjustments/:id/approve", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = zAdjApprove.parse(req.body ?? {});
      const a = (await ctx.q<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE id = $1 OR code = $1`, [id]))[0];
      if (!a || !(await canSeePartner(ctx, a.partner_id))) throw new DomainError("NOT_FOUND");
      if (a.maker_member_id === ctx.member.id) {
        await ctx.tx((q) => ctx.audit(q, { action: "approval.self_denied", object_type: "adjustment", object_id: a.id, summary: `Người lập tự duyệt ${a.code} bị chặn`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION");
      }
      ctx.require("adjustment.approve");
      const pending = (await ctx.q<{ id: string }>("SELECT id FROM approvals WHERE object_type = 'adjustment' AND object_id = $1 AND state = 'pending'", [a.id]))[0];
      if (!pending) throw new DomainError(a.state === "pending" ? "APPROVAL_STALE" : "ALREADY_DECIDED");
      await decideApproval(ctx, pending.id, body);
      const after = (await ctx.q<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE id = $1`, [a.id]))[0];
      return { status: 200, body: { data: { ...after, state_label: labelOf(ADJUSTMENT_STATE, after.state) }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ cổng: hỗ trợ và khiếu nại (M40)
  app.get("/api/v1/portal/support", async (req, reply) => {
    const ctx = req.ctx;
    return sendOk(reply, await portalSupportData(ctx), ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.post("/api/v1/portal/attachments", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/attachments", async () => {
      const ctx = req.ctx;
      const p = portalPartner(ctx);
      const body = zUpload.parse(req.body ?? {});
      const allowed = ctx.setting("partner_support_mime", ["image/png", "image/jpeg", "application/pdf", "text/plain"]) as string[];
      const max = Math.min(Number(ctx.setting("max_file_mb", 5)) * 1024 * 1024, 1_400_000);
      if (!allowed.includes(body.mime)) throw new DomainError("FILE_REJECTED", "Loại tệp không được hỗ trợ (chỉ ảnh PNG/JPEG, PDF hoặc văn bản)");
      if (/\.(exe|bat|cmd|com|scr|msi|dll|ps1|vbs|js|jar|sh|apk|app|hta|lnk|docm|xlsm|pptm)$/i.test(body.file_name)) throw new DomainError("FILE_REJECTED", "Định dạng có thể chứa mã thực thi");
      const buf = Buffer.from(body.content_base64, "base64");
      if (!buf.length || buf.length > max) throw new DomainError("FILE_REJECTED", `Tệp rỗng hoặc vượt ${Math.floor(max / 1024)} KB`);
      if (buf.includes(Buffer.from("EICAR-STANDARD-ANTIVIRUS-TEST-FILE"))) throw new DomainError("FILE_REJECTED", "Phát hiện mẫu mã độc (tệp kiểm thử)");
      const sig = buf.subarray(0, 8).toString("hex");
      const okSig = body.mime === "image/png" ? sig.startsWith("89504e47") : body.mime === "image/jpeg" ? sig.startsWith("ffd8ff") : body.mime === "application/pdf" ? buf.subarray(0, 5).toString() === "%PDF-" : true;
      if (!okSig) throw new DomainError("FILE_REJECTED", "Nội dung tệp không khớp loại khai báo");
      const text = body.mime === "text/plain" ? buf.toString("utf8").slice(0, 2000) : null;
      const flags = text ? detectSupportInjection(text, detectPromptInjection) : [];
      const id = newId("att");
      const key = `t/${ctx.tenant.id}/support/${id}`;
      putObject(key, buf);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO attachments (id, tenant_id, owner_partner_id, object_type, object_id, file_name, mime, size_bytes, object_key, text_excerpt, injection_flags, uploaded_by, uploaded_at) VALUES ($1,$2,$3,'support_draft','pending',$4,$5,$6,$7,$8,$9,$10,$11)", [id, ctx.tenant.id, p.id, body.file_name.replace(/[\\/]/g, "_"), body.mime, buf.length, key, text ? text.slice(0, 500) : null, flags, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "attachment.uploaded", object_type: "attachment", object_id: id, summary: `${p.code} tải tệp hỗ trợ (${body.mime}, ${buf.length} byte)${flags.length ? "; có câu dạng ra lệnh, gắn cờ" : ""}` });
      });
      return { status: 201, body: { data: { id, file_name: body.file_name, mime: body.mime, size_bytes: buf.length, flagged: flags.length > 0 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/portal/disputes", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/disputes", async () => {
      const ctx = req.ctx;
      portalPartner(ctx);
      const body = zDisputeCreate.parse(req.body ?? {});
      const obj = await resolvePortalObject(ctx, body.object_ref);
      await validatePortalEvidence(ctx, body.evidence_refs);
      const r = await createDispute(ctx, body, obj, "portal");
      ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: r.id } });
      const mine = (await portalSupportData(ctx)).disputes.find((x) => x.code === r.code);
      return { status: 201, body: { data: { ...mine, note: "Yêu cầu đã lưu. Gửi yêu cầu không tự thay số tiền hoặc trạng thái hoa hồng.", flagged: r.flags.length > 0 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/portal/disputes", async (req, reply) => {
    const ctx = req.ctx;
    return sendOk(reply, (await portalSupportData(ctx)).disputes, ctx.meta({ as_of: ctx.nowIso() }));
  });

  void (null as unknown as Queryable);
}
