/**
 * G1 · thao tác trên lead: nhận lead compare-and-swap (AC02), phân công/chuyển chủ có lý do (trưởng nhóm trong đội, GĐ liên đội,
 * người nghỉ/khoá → MEMBER_INACTIVE), đổi trạng thái qualification, chuyển đổi nguyên tử idempotent (AC05, AC24),
 * thao tác hàng loạt có xem trước theo quyền từng dòng, hợp nhất có so sánh trường + mapping, chia lại lead hàng chờ.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, LEAD_STATUS_LABELS, zId, zIsoTime, zMoney, zReason, zVersion } from "@taki/contracts";
import { addBusinessMinutes, canTransition, fold, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { customerAccess, leadAccess, leadVisibilitySql, opportunityAccess, opportunityVisibilitySql, customerVisibilitySql, requireLead } from "../../lib/access";
import { createOpportunity, nextCode, teamCalendar } from "../../lib/crm";
import { notify } from "../../lib/notify";
import {
  activeRuleSet, actorOfCtx, applyRouting, assertMemberCanReceive, canEditRow, clean, computeScore, contactCustomerSql, DEFAULT_ACCEPT_MINUTES, DEFAULT_FIRST_CONTACT_MINUTES, leadSearchText, planRouting, qOf, shareEditSql, storeScore
} from "./g1-shared";
import { qualifiedRequirements } from "./g1-leads";

const TRANSITION_TARGETS = ["verifying", "qualified", "nurturing", "unqualified", "unreachable", "new"] as const;
const REASON_REQUIRED = new Set(["nurturing", "unqualified", "unreachable"]);

const zTransition = z.strictObject({
  to: z.enum(TRANSITION_TARGETS),
  expected_version: zVersion,
  reason: z.string().trim().max(2000).optional(),
  need: z.string().max(1000).nullable().optional(),
  product_interest: zId.nullable().optional(),
  qualification: z.record(z.string().max(40), z.string().max(300)).optional(),
  next_action: z.string().max(300).nullable().optional(),
  next_action_due_at: zIsoTime.nullable().optional()
});

const zAssign = z.strictObject({ owner_id: zId, reason: zReason, expected_version: zVersion, transfer_open_activities: z.boolean().optional(), allow_over_capacity: z.boolean().optional() });

const zConvert = z.strictObject({
  contact: z.strictObject({ mode: z.enum(["create", "link"]), contact_id: zId.optional() }),
  account: z.strictObject({ mode: z.enum(["create", "link", "none"]), account_id: zId.optional() }).optional(),
  opportunity: z.strictObject({
    create: z.boolean(),
    pipeline_id: zId.optional(),
    name: z.string().trim().min(2).max(200).optional(),
    amount: zMoney.nullable().optional(),
    expected_close_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    next_action: z.string().trim().max(300).optional(),
    next_action_due_at: zIsoTime.optional(),
    link_opportunity_id: zId.optional()
  }).optional(),
  expected_version: zVersion.optional()
});

const zBulk = z.strictObject({
  action: z.enum(["assign", "transition", "accept"]),
  ids: z.array(zId).min(1).max(200),
  params: z.strictObject({ owner_id: zId.optional(), reason: z.string().trim().max(2000).optional(), to: z.enum(["verifying", "nurturing", "unqualified", "unreachable"]).optional() }).default({}),
  versions: z.record(zId, zVersion).optional()
});

const MERGE_FIELDS = ["full_name", "org_name", "title", "email", "phone", "region", "need", "product_interest", "kind"] as const;
const MERGE_LABELS: Record<string, string> = { full_name: "Họ tên", org_name: "Tổ chức", title: "Chức danh", email: "Email", phone: "Điện thoại", region: "Địa bàn", need: "Nhu cầu", product_interest: "Sản phẩm quan tâm", kind: "Loại lead" };

// ---------------------------------------------------------------- thao tác lõi (dùng cho đơn lẻ và hàng loạt)

async function ownerConflict(ctx: Ctx, id: string, fallback: DomainError): Promise<never> {
  const cur = (await ctx.q<any>("SELECT owner_id, version, accepted_at FROM leads WHERE id = $1", [id]))[0];
  if (cur?.owner_id && cur.owner_id !== ctx.member.id) {
    const m = await membersLite(ctx, [cur.owner_id]);
    const o = lite(m, cur.owner_id);
    throw new DomainError("CONFLICT", `Lead đã có người nhận: ${o?.display_name ?? "người khác"}. Không có hai chủ sở hữu.`, { currentVersion: cur.version, context: { owner_id: cur.owner_id, owner: o ? { id: o.id, display_name: o.display_name } : null, current_version: cur.version } });
  }
  throw fallback;
}

/** Nhận lead (AC02): chủ được giao nhận; lead hàng chờ đọc được → nhận về mình. Compare-and-swap theo version: chỉ một người thành công. */
export async function doAccept(ctx: Ctx, l: any, expected: number): Promise<{ version: number; claimed: boolean; already: boolean }> {
  ctx.require("lead.accept");
  const me = ctx.member.id;
  const a = actorOfCtx(ctx);
  if (l.owner_id === me && l.accepted_at) return { version: l.version, claimed: false, already: true };
  if (l.owner_id && l.owner_id !== me) await ownerConflict(ctx, l.id, new DomainError("CONFLICT"));
  if (["needs_info"].includes(l.status)) throw new DomainError("CONTACT_REQUIRED", "Lead chưa có liên hệ hợp lệ, cần bổ sung trước khi nhận");
  if (!["new", "assigned", "verifying", "qualified", "nurturing"].includes(l.status)) throw new DomainError("CONFLICT", `Không nhận được lead ở trạng thái "${LEAD_STATUS_LABELS[l.status] ?? l.status}"`);
  if (Number(l.version) !== Number(expected)) await ownerConflict(ctx, l.id, new DomainError("VERSION_CONFLICT", `Lead đã thay đổi (phiên bản hiện tại ${l.version})`, { currentVersion: l.version, context: { current_version: l.version } }));
  if (l.owner_id === me) {
    const v = await ctx.tx(async (q) => {
      const r = await q.query<{ version: number }>("UPDATE leads SET accepted_at = $3, status = CASE WHEN status = 'new' THEN 'assigned' ELSE status END, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 AND owner_id = $4 AND accepted_at IS NULL RETURNING version", [l.id, expected, a.now, me]);
      if (!r.rows.length) return null;
      await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,'accepted',$4,$4,NULL,NULL,$4,$5)", [newId("loh"), ctx.tenant.id, l.id, me, a.now]);
      await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: l.id, aggregate_version: r.rows[0].version, type: "LeadAccepted", payload: { lead_id: l.id, owner_id: me } });
      await ctx.audit(q, { action: "lead.accept", object_type: "lead", object_id: l.id, summary: `Nhận lead ${l.code}` });
      return r.rows[0].version;
    });
    if (v === null) await ownerConflict(ctx, l.id, new DomainError("VERSION_CONFLICT", "Lead vừa thay đổi, tải lại trước khi nhận"));
    ctx.emit({ to: [me], type: "lead.updated", data: { id: l.id } });
    ctx.emit({ to: [me], type: "badge.changed", data: {} });
    return { version: v!, claimed: false, already: false };
  }
  // Lead hàng chờ: nhận về mình nếu đủ điều kiện nhận lead mới
  const m = await assertMemberCanReceive(qOf(ctx), me, ctx.today());
  if (!m.accepts_leads) throw new DomainError("VALIDATION_FAILED", "Bạn chưa được xác nhận năng lực nhận lead; nhờ trưởng nhóm phân công");
  if (m.open_leads >= m.lead_capacity) throw new DomainError("CONFLICT", `Bạn đã đủ hạn mức lead mở (${m.open_leads}/${m.lead_capacity})`);
  if (l.team_id && m.team_id !== l.team_id && !ctx.teamIds.includes(l.team_id)) throw new DomainError("SCOPE_DENIED", "Lead thuộc hàng chờ của đội khác");
  const teamId = l.team_id ?? m.team_id;
  const rule = l.routing_rule_id ? (await ctx.q<any>("SELECT first_contact_minutes FROM routing_rules WHERE id = $1", [l.routing_rule_id]))[0] : null;
  const cal = await teamCalendar(qOf(ctx), teamId);
  const firstDue = addBusinessMinutes(a.now, Number(rule?.first_contact_minutes ?? DEFAULT_FIRST_CONTACT_MINUTES), cal);
  const v = await ctx.tx(async (q) => {
    const r = await q.query<{ version: number }>(
      `UPDATE leads SET owner_id = $3, team_id = $4, status = 'assigned', assigned_at = $5, accepted_at = $5, accept_due_at = $5, first_attempt_due_at = $6, queue_reason = NULL, duty_member_id = NULL, updated_at = $5, version = version + 1
       WHERE id = $1 AND version = $2 AND owner_id IS NULL RETURNING version`, [l.id, expected, me, teamId, a.now, firstDue]);
    if (!r.rows.length) return null;
    await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,'accepted',NULL,$4,'Nhận từ hàng chờ',NULL,$4,$5)", [newId("loh"), ctx.tenant.id, l.id, me, a.now]);
    await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: l.id, aggregate_version: r.rows[0].version, type: "LeadAssigned", payload: { lead_id: l.id, owner_id: me, kind: "claimed" } });
    await ctx.audit(q, { action: "lead.claim", object_type: "lead", object_id: l.id, summary: `Nhận lead ${l.code} từ hàng chờ` });
    return r.rows[0].version;
  });
  if (v === null) await ownerConflict(ctx, l.id, new DomainError("VERSION_CONFLICT", "Lead vừa thay đổi, tải lại trước khi nhận"));
  ctx.emit({ to: [me, ...(l.duty_member_id ? [l.duty_member_id] : [])], type: "lead.updated", data: { id: l.id } });
  return { version: v!, claimed: true, already: false };
}

/** Phân công/chuyển chủ có lý do. Trưởng nhóm: trong đội mình; GĐ: liên đội (lead.assign_cross_team). Người nhận nghỉ/khoá → MEMBER_INACTIVE. */
export async function doAssign(ctx: Ctx, l: any, p: { owner_id: string; reason: string; expected_version: number; transfer_open_activities?: boolean; allow_over_capacity?: boolean }): Promise<{ version: number; transferred_activities: number }> {
  ctx.require("lead.assign");
  if (l.status === "needs_info") throw new DomainError("CONTACT_REQUIRED", "Lead chưa có liên hệ hợp lệ: bổ sung liên hệ trước khi phân công");
  if (["converted", "merged"].includes(l.status)) throw new DomainError("CONFLICT", `Không phân công lead ở trạng thái "${LEAD_STATUS_LABELS[l.status]}"`);
  if (l.owner_id === p.owner_id) throw new DomainError("CONFLICT", "Người nhận đã là người phụ trách lead này");
  assertVersion(l.version, p.expected_version, "Lead");
  const target = await assertMemberCanReceive(qOf(ctx), p.owner_id, ctx.today());
  if (!ctx.has("lead.assign_cross_team")) {
    const leadTeamOk = !l.team_id || ctx.ledTeamIds.includes(l.team_id);
    const targetTeamOk = target.team_id && ctx.ledTeamIds.includes(target.team_id);
    if (!leadTeamOk || !targetTeamOk) throw new DomainError("SCOPE_DENIED", "Trưởng nhóm chỉ phân công lead trong đội mình phụ trách; liên đội cần giám đốc kinh doanh");
  }
  if (!target.accepts_leads && target.id !== ctx.member.id) throw new DomainError("VALIDATION_FAILED", `${target.display_name} chưa được xác nhận năng lực nhận lead`, { fieldErrors: { owner_id: "Người nhận không nhận lead" } });
  if (target.lead_capacity > 0 && target.open_leads >= target.lead_capacity && !p.allow_over_capacity) throw new DomainError("CONFLICT", `${target.display_name} đã đủ hạn mức lead mở (${target.open_leads}/${target.lead_capacity})`, { context: { reason: "capacity", open_leads: target.open_leads, lead_capacity: target.lead_capacity } });
  const a = actorOfCtx(ctx);
  const rule = l.routing_rule_id ? (await ctx.q<any>("SELECT accept_minutes, first_contact_minutes FROM routing_rules WHERE id = $1", [l.routing_rule_id]))[0] : null;
  const cal = await teamCalendar(qOf(ctx), target.team_id);
  const acceptDue = addBusinessMinutes(a.now, Number(rule?.accept_minutes ?? DEFAULT_ACCEPT_MINUTES), cal);
  const firstDue = l.first_attempt_at ? l.first_attempt_due_at : addBusinessMinutes(a.now, Number(rule?.first_contact_minutes ?? DEFAULT_FIRST_CONTACT_MINUTES), cal);
  const kind = l.owner_id ? "transferred" : "assigned";
  const out = await ctx.tx(async (q) => {
    const r = await q.query<{ version: number }>(
      `UPDATE leads SET owner_id = $3, team_id = $4, status = CASE WHEN status IN ('new','unreachable') THEN 'assigned' ELSE status END, assigned_at = $5, accepted_at = NULL, accept_due_at = $6, first_attempt_due_at = $7,
         queue_reason = NULL, duty_member_id = NULL, sla_breached_at = NULL, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`,
      [l.id, p.expected_version, p.owner_id, target.team_id, a.now, acceptDue, firstDue]
    );
    if (!r.rows.length) {
      const cur = (await q.query<{ version: number }>("SELECT version FROM leads WHERE id = $1", [l.id])).rows[0];
      throw new DomainError("VERSION_CONFLICT", "Lead vừa thay đổi (có thể đã có người nhận), tải lại trước khi phân công", { currentVersion: cur?.version, context: { current_version: cur?.version } });
    }
    await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9)", [newId("loh"), ctx.tenant.id, l.id, kind, l.owner_id ?? null, p.owner_id, p.reason, ctx.member.id, a.now]);
    let moved = 0;
    if (p.transfer_open_activities && l.owner_id) {
      const m = await q.query("UPDATE activities SET owner_id = $2, updated_at = $4, version = version + 1 WHERE lead_id = $1 AND status = 'planned' AND owner_id = $3 RETURNING id", [l.id, p.owner_id, l.owner_id, a.now]);
      moved = m.rows.length;
    }
    await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: l.id, aggregate_version: r.rows[0].version, type: "LeadAssigned", payload: { lead_id: l.id, owner_id: p.owner_id, from_owner_id: l.owner_id ?? null, kind } });
    await ctx.audit(q, { action: kind === "transferred" ? "lead.transfer" : "lead.assign", object_type: "lead", object_id: l.id, summary: `${kind === "transferred" ? "Chuyển" : "Phân công"} lead ${l.code} cho ${target.display_name}${moved ? `, chuyển ${moved} việc đang mở` : ""}`, reason: p.reason, before: { owner_id: l.owner_id ?? null }, after: { owner_id: p.owner_id } });
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: [p.owner_id], kind: "lead_assigned", title: `Bạn được giao lead ${l.code}, cần nhận`, body: `Lý do: ${p.reason}`.slice(0, 300), link: `/leads/${l.id}`, object_type: "lead", object_id: l.id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `lead_assigned:${l.id}:${r.rows[0].version}`, at: a.now });
    if (l.owner_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [l.owner_id], kind: "lead_transferred", title: `Lead ${l.code} đã chuyển cho ${target.display_name}`, body: `Lý do: ${p.reason}`.slice(0, 300), link: `/leads/${l.id}`, object_type: "lead", object_id: l.id, actor_member_id: ctx.member.id, dedupe_key: `lead_transferred:${l.id}:${r.rows[0].version}`, at: a.now });
    return { version: r.rows[0].version, transferred_activities: moved };
  });
  ctx.emit({ to: [p.owner_id, ...(l.owner_id ? [l.owner_id] : []), ctx.member.id], type: "lead.assigned", data: { id: l.id } });
  ctx.emit({ to: [p.owner_id, ...(l.owner_id ? [l.owner_id] : [])], type: "badge.changed", data: {} });
  return out;
}

/** Đổi trạng thái qualification qua command + máy trạng thái; đủ điều kiện cần nhu cầu, sản phẩm, người phụ trách, bước tiếp. */
export async function doTransition(ctx: Ctx, l: any, b: z.infer<typeof zTransition>): Promise<{ version: number; status: string }> {
  ctx.require("lead.edit");
  if (!canTransition("lead", l.status, b.to)) throw new DomainError("CONFLICT", `Không chuyển lead từ "${LEAD_STATUS_LABELS[l.status] ?? l.status}" sang "${LEAD_STATUS_LABELS[b.to] ?? b.to}"`, { context: { from: l.status, to: b.to } });
  if (b.to === "new" && l.owner_id) throw new DomainError("CONFLICT", "Lead đang có người phụ trách; dùng Phân công để chuyển chủ");
  assertVersion(l.version, b.expected_version, "Lead");
  const has = (k: keyof typeof b) => Object.prototype.hasOwnProperty.call(b, k);
  const reason = b.reason?.trim() ?? "";
  if (REASON_REQUIRED.has(b.to) && reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Cần lý do tối thiểu 5 ký tự", { fieldErrors: { reason: "Cần lý do tối thiểu 5 ký tự" } });
  const next = {
    need: has("need") ? clean(b.need, 1000) : l.need,
    product_interest: has("product_interest") ? b.product_interest ?? null : l.product_interest,
    next_action: has("next_action") ? clean(b.next_action, 300) : l.next_action,
    next_action_due_at: has("next_action_due_at") ? b.next_action_due_at ?? null : iso(l.next_action_due_at),
    qualification: b.qualification ? { ...(l.qualification ?? {}), ...Object.fromEntries(Object.entries(b.qualification).map(([k, v]) => [k, clean(v, 300) ?? ""])) } : l.qualification ?? {}
  };
  for (const [k, v] of Object.entries(next.qualification)) if (v === "") delete (next.qualification as any)[k];
  if (next.product_interest && !(await ctx.q("SELECT 1 FROM products WHERE id = $1", [next.product_interest])).length) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không hợp lệ", { fieldErrors: { product_interest: "Không tìm thấy sản phẩm" } });
  if (b.to === "qualified") {
    const miss = qualifiedRequirements({ ...next, owner_id: l.owner_id });
    if (miss.length) throw new DomainError("VALIDATION_FAILED", `Chưa đủ điều kiện đánh dấu đủ điều kiện: thiếu ${miss.map((m) => m.label.toLowerCase()).join(", ")}`, { fieldErrors: Object.fromEntries(miss.map((m) => [m.key, "Bắt buộc khi đánh dấu đủ điều kiện"])), context: { missing: miss } });
  }
  const a = actorOfCtx(ctx);
  const res = await ctx.tx(async (q) => {
    const r = await q.query<any>(
      `UPDATE leads SET status = $3, status_reason = $4, need = $5, product_interest = $6, next_action = $7, next_action_due_at = $8, qualification = $9,
         qualified_at = CASE WHEN $3 = 'qualified' THEN COALESCE(qualified_at, $10) ELSE qualified_at END, qualified_by = CASE WHEN $3 = 'qualified' THEN COALESCE(qualified_by, $11) ELSE qualified_by END,
         owner_id = CASE WHEN $3 = 'new' THEN NULL ELSE owner_id END, updated_at = $10, version = version + 1 WHERE id = $1 AND version = $2 RETURNING *`,
      [l.id, b.expected_version, b.to, REASON_REQUIRED.has(b.to) || reason ? reason || null : null, next.need, next.product_interest, next.next_action, next.next_action_due_at, JSON.stringify(next.qualification), a.now, ctx.member.id]
    );
    if (!r.rows.length) {
      const cur = (await q.query<{ version: number }>("SELECT version FROM leads WHERE id = $1", [l.id])).rows[0];
      throw new DomainError("VERSION_CONFLICT", "Lead vừa thay đổi, tải bản mới nhất trước khi lưu", { currentVersion: cur?.version, context: { current_version: cur?.version } });
    }
    const { rs } = await activeRuleSet(q);
    await storeScore(q, l.id, computeScore(r.rows[0], rs), a.now);
    await ctx.audit(q, { action: "lead.transition", object_type: "lead", object_id: l.id, summary: `Lead ${l.code}: ${LEAD_STATUS_LABELS[l.status] ?? l.status} → ${LEAD_STATUS_LABELS[b.to] ?? b.to}`, reason: reason || null, before: { status: l.status }, after: { status: b.to } });
    if (b.to === "qualified") await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: l.id, aggregate_version: r.rows[0].version, type: "LeadQualified", payload: { lead_id: l.id } });
    return { version: r.rows[0].version as number, status: b.to as string };
  });
  ctx.emit({ to: [ctx.member.id, ...(l.owner_id ? [l.owner_id] : [])], type: "lead.updated", data: { id: l.id } });
  return res;
}

// ---------------------------------------------------------------- hàng loạt: đánh giá quyền từng dòng

interface BulkEval { id: string; code: string | null; name: string | null; ok: boolean; reason: string | null; version: number | null }

async function evaluateBulk(ctx: Ctx, action: string, params: { owner_id?: string; reason?: string; to?: string }, ids: string[]): Promise<{ rows: BulkEval[]; target: any | null }> {
  const uniq = [...new Set(ids)];
  const vp: unknown[] = [uniq];
  const se = shareEditSql(ctx, "l", vp);
  const visible = new Map((await ctx.q<any>(`SELECT l.*, ${se} AS share_edit FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", vp)}`, vp)).map((r) => [r.id, r]));
  let target: any = null;
  let targetErr: string | null = null;
  if (action === "assign") {
    if (!params.owner_id) targetErr = "Chưa chọn người nhận";
    else {
      try {
        target = await assertMemberCanReceive(qOf(ctx), params.owner_id, ctx.today());
        if (!target.accepts_leads && target.id !== ctx.member.id) targetErr = `${target.display_name} chưa được xác nhận năng lực nhận lead`;
      } catch (e) {
        targetErr = (e as Error).message;
      }
    }
    if (!params.reason || params.reason.trim().length < 5) targetErr = targetErr ?? "Cần lý do phân công tối thiểu 5 ký tự";
  }
  if (action === "transition") {
    if (!params.to) targetErr = "Chưa chọn trạng thái đích";
    else if (REASON_REQUIRED.has(params.to) && (!params.reason || params.reason.trim().length < 5)) targetErr = "Cần lý do tối thiểu 5 ký tự";
  }
  let capacityLeft = target ? Math.max(0, target.lead_capacity - target.open_leads) : 0;
  const rows: BulkEval[] = uniq.map((id) => {
    const l = visible.get(id);
    if (!l) return { id, code: null, name: null, ok: false, reason: "Không tìm thấy trong phạm vi của bạn", version: null };
    const base = { id, code: l.code as string, name: (l.full_name ?? l.org_name ?? l.code) as string, version: l.version as number };
    const bad = (reason: string): BulkEval => ({ ...base, ok: false, reason });
    const editable = canEditRow(ctx, l);
    if (action === "assign") {
      if (!ctx.has("lead.assign")) return bad("Bạn không có quyền phân công lead");
      if (!editable) return bad("Bạn chỉ có quyền xem lead này");
      if (targetErr) return bad(targetErr);
      if (l.status === "needs_info") return bad("Lead thiếu liên hệ hợp lệ");
      if (["converted", "merged"].includes(l.status)) return bad(`Lead ở trạng thái "${LEAD_STATUS_LABELS[l.status]}"`);
      if (l.owner_id === params.owner_id) return bad("Đã là người phụ trách");
      if (!ctx.has("lead.assign_cross_team") && ((l.team_id && !ctx.ledTeamIds.includes(l.team_id)) || !target?.team_id || !ctx.ledTeamIds.includes(target.team_id))) return bad("Ngoài đội bạn phụ trách (liên đội cần giám đốc kinh doanh)");
      if (target.lead_capacity > 0 && capacityLeft <= 0) return bad(`${target.display_name} đã đủ hạn mức lead mở`);
      capacityLeft--;
      return { ...base, ok: true, reason: null };
    }
    if (action === "transition") {
      if (!ctx.has("lead.edit") || !editable) return bad("Bạn chỉ có quyền xem lead này");
      if (targetErr) return bad(targetErr);
      if (!canTransition("lead", l.status, params.to!)) return bad(`Không chuyển được từ "${LEAD_STATUS_LABELS[l.status] ?? l.status}"`);
      return { ...base, ok: true, reason: null };
    }
    // accept
    if (!ctx.has("lead.accept")) return bad("Bạn không có quyền nhận lead");
    if (l.owner_id === ctx.member.id && !l.accepted_at && ["new", "assigned"].includes(l.status)) return { ...base, ok: true, reason: null };
    if (l.owner_id === ctx.member.id) return bad("Bạn đã nhận lead này");
    if (l.owner_id) return bad("Lead đang thuộc người khác");
    if (l.status !== "new") return bad("Lead không ở hàng chờ");
    return { ...base, ok: true, reason: null };
  });
  return { rows, target };
}

export async function registerLeadActionRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.post("/api/v1/leads/:id/accept", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/:id/accept", async () => {
      const ctx = req.ctx;
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const { row } = await requireLead(ctx, id, "read");
      const r = await doAccept(ctx, row, b.expected_version);
      return { status: 200, body: { data: { id, version: r.version, owner_id: ctx.member.id, claimed: r.claimed, already_accepted: r.already }, meta: ctx.meta({ version: r.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/leads/:id/assign", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/:id/assign", async () => {
      const ctx = req.ctx;
      ctx.require("lead.assign");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = zAssign.parse(req.body ?? {});
      const { row } = await requireLead(ctx, id, "edit");
      const r = await doAssign(ctx, row, b);
      return { status: 200, body: { data: { id, version: r.version, owner_id: b.owner_id, transferred_activities: r.transferred_activities }, meta: ctx.meta({ version: r.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/leads/:id/transition", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/:id/transition", async () => {
      const ctx = req.ctx;
      ctx.require("lead.edit");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = zTransition.parse(req.body ?? {});
      const { row } = await requireLead(ctx, id, "edit");
      const r = await doTransition(ctx, row, b);
      return { status: 200, body: { data: { id, version: r.version, status: r.status }, meta: ctx.meta({ version: r.version }) } };
    }, { required: true })
  );

  /** Chia lại lead đang ở hàng chờ (sau khi đổi quy tắc hoặc có người hết nghỉ phép). */
  app.post("/api/v1/leads/:id/route", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/:id/route", async () => {
      const ctx = req.ctx;
      ctx.require("lead.assign");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const { row: l } = await requireLead(ctx, id, "edit");
      if (l.owner_id || l.status !== "new") throw new DomainError("CONFLICT", "Chỉ chia lại lead đang ở hàng chờ (chưa có người phụ trách)");
      assertVersion(l.version, b.expected_version, "Lead");
      const a = actorOfCtx(ctx);
      const res = await ctx.tx(async (q) => {
        const cur = (await q.query<{ version: number; owner_id: string | null }>("SELECT version, owner_id FROM leads WHERE id = $1", [id])).rows[0];
        if (!cur || cur.version !== l.version || cur.owner_id) throw new DomainError("VERSION_CONFLICT", "Lead vừa thay đổi", { currentVersion: cur?.version });
        const plan = await planRouting(q, { kind: l.kind, product_interest: l.product_interest, region: l.region, source: l.source, phone_norm: l.phone_norm, email_norm: l.email_norm }, a.now, a.tz);
        const r = await applyRouting(q, a, { id, code: l.code }, plan);
        await ctx.audit(q, { action: "lead.route", object_type: "lead", object_id: id, summary: r.owner_id ? `Chia lại lead ${l.code}` : `Chia lại lead ${l.code}: vẫn vào hàng chờ` });
        return { ...r, plan };
      });
      ctx.emit({ to: [ctx.member.id, ...(res.owner_id ? [res.owner_id] : [])], type: "lead.updated", data: { id } });
      return { status: 200, body: { data: { id, owner_id: res.owner_id, queued: res.queued, version: res.version, reason: res.plan.reason, queue_reason: res.plan.queue_reason, skipped: res.plan.skipped }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ chuyển đổi (M05 → cơ hội)
  /** Gợi ý trước khi chuyển đổi: liên hệ/doanh nghiệp đã có (đọc được), cơ hội đang mở cùng sản phẩm để nối, pipeline mặc định. */
  app.get("/api/v1/leads/:id/convert-preview", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = z.object({ id: zId }).parse(req.params);
    const { row: l, access } = await requireLead(ctx, id, "read");
    const contacts = ctx.has("customer.read") ? await (async () => {
      const cp: unknown[] = [l.phone_norm ?? "", l.email_norm ?? ""];
      return ctx.q<any>(`SELECT y.id, y.display_name, y.customer_id, cu.code AS customer_code, cu.display_name AS customer_name, y.phone_shared FROM (SELECT c.id, c.display_name, ${contactCustomerSql("c")} AS customer_id, c.phone_shared FROM contacts c
          WHERE c.merged_into_id IS NULL AND ((c.phone_norm IS NOT NULL AND c.phone_norm = $1) OR (c.email_norm IS NOT NULL AND lower(c.email_norm) = lower($2)))) y
        JOIN customers cu ON cu.id = y.customer_id WHERE cu.merged_into_id IS NULL AND ${customerVisibilitySql(ctx, "cu", cp)}`, cp);
    })() : [];
    const accounts = ctx.has("customer.read") && l.org_name ? await (async () => {
      const ap: unknown[] = [`%${fold(l.org_name)}%`];
      return ctx.q<any>(`SELECT a.id, a.legal_name, a.short_name, a.customer_id, cu.code AS customer_code FROM accounts a JOIN customers cu ON cu.id = a.customer_id WHERE (a.search_text LIKE $1 OR lower(cu.display_name) = lower(${(() => { ap.push(l.org_name); return `$${ap.length}`; })()})) AND ${customerVisibilitySql(ctx, "cu", ap)} LIMIT 10`, ap);
    })() : [];
    const custIds = [...new Set([...contacts.map((c) => c.customer_id), ...accounts.map((a) => a.customer_id)].filter(Boolean))];
    const openOpps = custIds.length ? await (async () => {
      const op: unknown[] = [custIds];
      return ctx.q<any>(`SELECT o.id, o.code, o.name, o.customer_id, o.product_interest, o.amount::text AS amount, o.stage_id, o.owner_id FROM opportunities o WHERE o.customer_id = ANY($1) AND o.status = 'open' AND ${opportunityVisibilitySql(ctx, "o", op)}`, op);
    })() : [];
    const pipelines = await ctx.q<any>("SELECT id, code, name, kind FROM pipelines WHERE active ORDER BY code");
    const product = l.product_interest ? (await ctx.q<any>("SELECT p.id, p.name, pp.price::text AS price FROM products p LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.status = 'active' WHERE p.id = $1", [l.product_interest]))[0] : null;
    const members = await membersLite(ctx, openOpps.map((o) => o.owner_id));
    const defaultPipeline = pipelines.find((p) => p.kind === l.kind) ?? pipelines[0] ?? null;
    return sendOk(reply, {
      lead: { id: l.id, code: l.code, kind: l.kind, name: l.full_name ?? l.org_name, org_name: l.org_name, status: l.status, version: l.version, converted: l.status === "converted" },
      can_convert: access === "edit" && ["assigned", "verifying", "qualified"].includes(l.status),
      blocked_reason: l.status === "converted" ? "Lead đã chuyển đổi" : !["assigned", "verifying", "qualified"].includes(l.status) ? `Lead ở trạng thái "${LEAD_STATUS_LABELS[l.status]}" chưa chuyển đổi được` : access !== "edit" ? "Bạn chỉ có quyền xem lead này" : null,
      matching_contacts: contacts.map((c) => ({ id: c.id, name: c.display_name, customer_id: c.customer_id, customer_code: c.customer_code, customer_name: c.customer_name, phone_shared: c.phone_shared })),
      matching_accounts: accounts.map((a) => ({ id: a.id, name: a.short_name ?? a.legal_name, legal_name: a.legal_name, customer_id: a.customer_id, customer_code: a.customer_code })),
      open_opportunities: openOpps.map((o) => ({ id: o.id, code: o.code, name: o.name, customer_id: o.customer_id, amount: o.amount, same_product: Boolean(l.product_interest && o.product_interest === l.product_interest), owner: lite(members, o.owner_id) })),
      suggestion: openOpps.some((o) => l.product_interest && o.product_interest === l.product_interest) ? "Khách đang có cơ hội mở cùng sản phẩm: cân nhắc nối vào cơ hội đó. Nếu là nhu cầu độc lập, vẫn có thể tạo cơ hội thứ hai." : null,
      pipelines,
      defaults: { pipeline_id: defaultPipeline?.id ?? null, name: product?.name ?? l.need ?? "Cơ hội mới", amount: product?.price ? String(product.price).replace(/\.0+$/, "") : null, next_action: l.next_action ?? null, next_action_due_at: iso(l.next_action_due_at), account_mode: l.kind === "b2b" && l.org_name ? "create" : "none" }
    }, ctx.meta({ as_of: ctx.nowIso(), version: l.version }));
  });

  /** Chuyển đổi nguyên tử + idempotent (hợp đồng DEV_GUIDE). Gửi lại trả CÙNG id; lead đã chuyển đổi trả kết quả cũ (AC05). */
  app.post("/api/v1/leads/:id/convert", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/:id/convert", async () => {
      const ctx = req.ctx;
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = zConvert.parse(req.body ?? {});
      const la = await leadAccess(ctx, id);
      if (la.access === "none") throw new DomainError("NOT_FOUND");
      const l = la.row;
      const done = (row: any, already: boolean) => ({ status: 200, body: { data: { lead_id: id, customer_id: row.converted_customer_id, contact_id: row.converted_contact_id, account_id: row.converted_account_id ?? null, opportunity_id: row.converted_opportunity_id ?? null, already_converted: already }, meta: ctx.meta() } });
      if (l.status === "converted") return done(l, true);
      if (la.access !== "edit") throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem lead này");
      ctx.require("lead.edit", "customer.edit");
      if (!["assigned", "verifying", "qualified"].includes(l.status)) throw new DomainError("CONFLICT", `Lead ở trạng thái "${LEAD_STATUS_LABELS[l.status]}" chưa chuyển đổi được`);
      if (b.expected_version !== undefined) assertVersion(l.version, b.expected_version, "Lead");
      if (!l.phone_norm && !l.email_norm) throw new DomainError("CONTACT_REQUIRED");
      const ownerId = l.owner_id ?? ctx.member.id;
      // Kiểm tra quyền các bản ghi liên kết TRƯỚC transaction
      let linkContact: any = null;
      if (b.contact.mode === "link") {
        if (!b.contact.contact_id) throw new DomainError("VALIDATION_FAILED", "Chọn người liên hệ để liên kết", { fieldErrors: { "contact.contact_id": "Bắt buộc" } });
        linkContact = (await ctx.q<any>(`SELECT c.id, ${contactCustomerSql("c")} AS customer_id, c.display_name FROM contacts c WHERE c.id = $1 AND c.merged_into_id IS NULL`, [b.contact.contact_id]))[0];
        if (!linkContact || !linkContact.customer_id || (await customerAccess(ctx, linkContact.customer_id)).access === "none") throw new DomainError("NOT_FOUND", "Không thấy người liên hệ trong phạm vi của bạn");
      }
      const accMode = b.account?.mode ?? (l.kind === "b2b" && l.org_name ? "create" : "none");
      let linkAccount: any = null;
      if (accMode === "link") {
        if (!b.account?.account_id) throw new DomainError("VALIDATION_FAILED", "Chọn doanh nghiệp để liên kết", { fieldErrors: { "account.account_id": "Bắt buộc" } });
        linkAccount = (await ctx.q<any>("SELECT id, customer_id, legal_name FROM accounts WHERE id = $1", [b.account.account_id]))[0];
        if (!linkAccount || !linkAccount.customer_id || (await customerAccess(ctx, linkAccount.customer_id)).access === "none") throw new DomainError("NOT_FOUND", "Không thấy doanh nghiệp trong phạm vi của bạn");
      }
      if (accMode === "create" && !l.org_name) throw new DomainError("VALIDATION_FAILED", "Lead chưa có tên tổ chức để tạo doanh nghiệp", { fieldErrors: { "account.mode": "Không tạo được doanh nghiệp" } });
      if (linkContact && linkAccount && linkContact.customer_id !== linkAccount.customer_id) throw new DomainError("VALIDATION_FAILED", "Người liên hệ và doanh nghiệp thuộc hai hồ sơ khách khác nhau", { fieldErrors: { "account.account_id": "Không cùng khách hàng với người liên hệ" } });
      const opp = b.opportunity;
      let linkOpp: any = null;
      if (opp?.link_opportunity_id) {
        const oa = await opportunityAccess(ctx, opp.link_opportunity_id);
        if (oa.access === "none") throw new DomainError("NOT_FOUND", "Không thấy cơ hội trong phạm vi của bạn");
        linkOpp = oa.row;
        if (linkOpp.status !== "open") throw new DomainError("CONFLICT", "Chỉ nối vào cơ hội đang mở");
        const linkedCustomer = linkContact?.customer_id ?? linkAccount?.customer_id ?? null;
        if (!linkedCustomer || linkedCustomer !== linkOpp.customer_id) throw new DomainError("VALIDATION_FAILED", "Cơ hội được nối phải thuộc cùng khách hàng với người liên hệ hoặc doanh nghiệp được liên kết", { fieldErrors: { "opportunity.link_opportunity_id": "Không cùng khách hàng" } });
      }
      if (opp?.create && !opp.link_opportunity_id) {
        const fe: Record<string, string> = {};
        if (!opp.pipeline_id) fe["opportunity.pipeline_id"] = "Bắt buộc";
        if (!opp.name) fe["opportunity.name"] = "Bắt buộc";
        if (!opp.next_action) fe["opportunity.next_action"] = "Cơ hội đang mở phải có bước tiếp";
        if (!opp.next_action_due_at) fe["opportunity.next_action_due_at"] = "Cơ hội đang mở phải có hạn bước tiếp";
        if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thiếu thông tin tạo cơ hội", { fieldErrors: fe });
      }
      const a = actorOfCtx(ctx);
      const key = `conv:${String(req.headers["idempotency-key"] ?? id)}`.slice(0, 160);
      let res: { customer_id: string; contact_id: string; account_id: string | null; opportunity_id: string | null; customer_code: string | null; opportunity_code: string | null; created: Record<string, boolean> };
      try {
        res = await ctx.tx(async (q) => {
          const display = l.org_name && accMode !== "none" ? l.org_name : l.full_name ?? l.org_name;
          let customerId: string | null = linkContact?.customer_id ?? linkAccount?.customer_id ?? null;
          let customerCode: string | null = null;
          const created: Record<string, boolean> = { customer: false, contact: false, account: false, opportunity: false };
          if (!customerId) {
            customerId = newId("cus");
            customerCode = await nextCode(q, ctx.tenant.id, "KH");
            const kind = accMode === "none" ? "person" : "organization";
            await q.query(
              `INSERT INTO customers (id, tenant_id, code, kind, display_name, contact_id, account_id, owner_id, team_id, lifecycle, segment, region, tags, source_lead_id, merged_into_id, is_test, search_text, created_by, created_at, updated_at, version)
               VALUES ($1,$2,$3,$4,$5,NULL,NULL,$6,$7,'prospect',$8,$9,'{}',$10,NULL,$11,$12,$13,$14,$14,1)`,
              [customerId, ctx.tenant.id, customerCode, kind, display, ownerId, l.team_id, l.kind === "b2b" ? "B2B" : "B2C", l.region, id, Boolean(l.is_test), fold(`${customerCode} ${display} ${l.email ?? ""} ${l.phone_norm ?? ""}`), ctx.member.id, a.now]
            );
            created.customer = true;
          } else customerCode = (await q.query<any>("SELECT code FROM customers WHERE id = $1", [customerId])).rows[0]?.code ?? null;
          let contactId: string = linkContact?.id;
          if (!contactId) {
            contactId = newId("con");
            await q.query(
              `INSERT INTO contacts (id, tenant_id, customer_id, display_name, email, email_norm, phone, phone_norm, phone_raw, phone_shared, verified_at, title, city, search_text, merged_into_id, created_by, created_at, updated_at, version)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,NULL,$10,$11,$12,NULL,$13,$14,$14,1)`,
              [contactId, ctx.tenant.id, accMode === "none" ? customerId : null, l.full_name ?? l.org_name, l.email, l.email_norm, l.phone, l.phone_norm, l.phone_raw, l.title, l.region, fold(`${l.full_name ?? ""} ${l.email ?? ""} ${l.phone_norm ?? ""}`), ctx.member.id, a.now]
            );
            created.contact = true;
          }
          let accountId: string | null = linkAccount?.id ?? null;
          if (accMode === "create") {
            accountId = newId("acc");
            await q.query("INSERT INTO accounts (id, tenant_id, customer_id, legal_name, short_name, tax_code, industry, size_band, website, address, parent_account_id, search_text, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,NULL,NULL,$6,NULL,$7,NULL,$8,$9,$10,$10,1)",
              [accountId, ctx.tenant.id, customerId, l.org_name, l.org_name, (l.qualification ?? {}).company_size && (l.qualification ?? {}).company_size !== "unknown" ? l.qualification.company_size : null, l.region, fold(l.org_name), ctx.member.id, a.now]);
            created.account = true;
          }
          if (created.customer) await q.query("UPDATE customers SET contact_id = $2, account_id = $3 WHERE id = $1", [customerId, accMode === "none" ? contactId : null, accountId]);
          if (accountId && contactId) {
            const exists = (await q.query("SELECT 1 FROM account_contacts WHERE account_id = $1 AND contact_id = $2", [accountId, contactId])).rows.length;
            const dr = (l.qualification ?? {}).decision_role;
            if (!exists) await q.query("INSERT INTO account_contacts (id, tenant_id, account_id, contact_id, role, is_primary, valid_from, valid_to, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,'Tạo khi chuyển đổi lead',$8,$9,1)",
              [newId("ac"), ctx.tenant.id, accountId, contactId, dr === "decision_maker" || dr === "influencer" ? dr : "other", created.account, a.now.slice(0, 10), ctx.member.id, a.now]);
          }
          let oppId: string | null = linkOpp?.id ?? null;
          let oppCode: string | null = linkOpp?.code ?? null;
          if (!oppId && opp?.create) {
            const o = await createOpportunity(q, { tenant_id: ctx.tenant.id, member_id: ctx.member.id, trace_id: ctx.traceId, now: a.now }, {
              customer_id: customerId, contact_id: contactId, account_id: accountId, pipeline_id: opp.pipeline_id!, owner_id: ownerId, team_id: l.team_id, name: opp.name!, product_interest: l.product_interest, need: l.need,
              amount: opp.amount ?? null, expected_close_date: opp.expected_close_date ?? null, next_action: opp.next_action ?? null, next_action_due_at: opp.next_action_due_at ?? null, source_lead_id: id, is_test: Boolean(l.is_test)
            });
            oppId = o.id;
            oppCode = o.code;
            created.opportunity = true;
          }
          const up = await q.query<{ version: number }>(
            `UPDATE leads SET status = 'converted', converted_at = $3, converted_by = $4, converted_customer_id = $5, converted_contact_id = $6, converted_account_id = $7, converted_opportunity_id = $8, conversion_key = $9,
               qualified_at = COALESCE(qualified_at, $3), qualified_by = COALESCE(qualified_by, $4), updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 AND status <> 'converted' RETURNING version`,
            [id, l.version, a.now, ctx.member.id, customerId, contactId, accountId, oppId, key]
          );
          if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Lead vừa thay đổi trong lúc chuyển đổi");
          // Quan hệ nhất quán: hoạt động, điểm chạm, đồng ý liên hệ gắn lead được gắn thêm khách hàng (không xoá lịch sử)
          await q.query("UPDATE activities SET customer_id = $2, contact_id = COALESCE(contact_id, $3) WHERE lead_id = $1 AND customer_id IS NULL", [id, customerId, contactId]);
          await q.query("UPDATE touchpoints SET customer_id = $2 WHERE lead_id = $1 AND customer_id IS NULL", [id, customerId]);
          await q.query("UPDATE consents SET customer_id = $2, contact_id = COALESCE(contact_id, $3) WHERE lead_id = $1 AND customer_id IS NULL", [id, customerId, contactId]);
          await q.query("UPDATE duplicate_candidates SET status = 'dismissed', resolved_by = $2, resolved_at = $3, note = COALESCE(note, '') || ' (lead đã chuyển đổi)' WHERE object_type = 'lead' AND status = 'open' AND (a_id = $1 OR b_id = $1)", [id, ctx.member.id, a.now]);
          await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: id, aggregate_version: up.rows[0].version, type: "LeadConverted", payload: { lead_id: id, customer_id: customerId, contact_id: contactId, account_id: accountId, opportunity_id: oppId } });
          await ctx.audit(q, { action: "lead.convert", object_type: "lead", object_id: id, summary: `Chuyển đổi lead ${l.code}: khách ${customerCode ?? customerId}${oppCode ? `, cơ hội ${oppCode}${linkOpp ? " (nối vào cơ hội đang mở)" : ""}` : ""}`, after: { customer_id: customerId, contact_id: contactId, account_id: accountId, opportunity_id: oppId, created } });
          return { customer_id: customerId, contact_id: contactId, account_id: accountId, opportunity_id: oppId, customer_code: customerCode, opportunity_code: oppCode, created };
        });
      } catch (e) {
        // Hai yêu cầu chuyển đổi đồng thời: yêu cầu sau trả đúng kết quả đã tạo (không bản sao)
        const cur = (await ctx.q<any>("SELECT * FROM leads WHERE id = $1", [id]))[0];
        if (cur?.status === "converted") return done(cur, true);
        throw e;
      }
      ctx.emit({ to: [ctx.member.id, ownerId], type: "lead.updated", data: { id } });
      ctx.emit({ to: [ctx.member.id, ownerId], type: "customer.updated", data: { id: res.customer_id } });
      if (res.opportunity_id) ctx.emit({ to: [ctx.member.id, ownerId], type: "opportunity.updated", data: { id: res.opportunity_id } });
      return { status: 200, body: { data: { lead_id: id, ...res, already_converted: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ hàng loạt: xem trước rồi ghi
  app.post("/api/v1/leads/bulk/preview", async (req, reply) => {
    const ctx = req.ctx;
    const b = zBulk.parse(req.body ?? {});
    const ev = await evaluateBulk(ctx, b.action, b.params, b.ids);
    const valid = ev.rows.filter((r) => r.ok);
    const invalid = ev.rows.filter((r) => !r.ok);
    const reasons: Record<string, number> = {};
    for (const r of invalid) reasons[r.reason!] = (reasons[r.reason!] ?? 0) + 1;
    return sendOk(reply, { action: b.action, valid_count: valid.length, invalid_count: invalid.length, valid, invalid, reasons: Object.entries(reasons).map(([reason, n]) => ({ reason, n })), versions: Object.fromEntries(valid.map((r) => [r.id, r.version])), target: ev.target ? { id: ev.target.id, display_name: ev.target.display_name, open_leads: ev.target.open_leads, lead_capacity: ev.target.lead_capacity } : null }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/leads/bulk/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/bulk/commit", async () => {
      const ctx = req.ctx;
      const b = zBulk.parse(req.body ?? {});
      if (!b.versions) throw new DomainError("VALIDATION_FAILED", "Thiếu phiên bản từ bước xem trước (không ghi đè mù)", { fieldErrors: { versions: "Bắt buộc" } });
      const ev = await evaluateBulk(ctx, b.action, b.params, b.ids);
      const results: { id: string; code: string | null; ok: boolean; reason: string | null }[] = [];
      for (const r of ev.rows) {
        if (!r.ok) { results.push({ id: r.id, code: r.code, ok: false, reason: r.reason }); continue; }
        const expected = b.versions[r.id];
        if (expected === undefined) { results.push({ id: r.id, code: r.code, ok: false, reason: "Không có trong bản xem trước" }); continue; }
        if (expected !== r.version) { results.push({ id: r.id, code: r.code, ok: false, reason: "Đã thay đổi sau khi xem trước" }); continue; }
        try {
          const row = (await ctx.q<any>("SELECT * FROM leads WHERE id = $1", [r.id]))[0];
          if (b.action === "assign") await doAssign(ctx, row, { owner_id: b.params.owner_id!, reason: b.params.reason!, expected_version: expected });
          else if (b.action === "transition") await doTransition(ctx, row, { to: b.params.to!, expected_version: expected, reason: b.params.reason });
          else await doAccept(ctx, row, expected);
          results.push({ id: r.id, code: r.code, ok: true, reason: null });
        } catch (e) {
          results.push({ id: r.id, code: r.code, ok: false, reason: (e as Error).message });
        }
      }
      const ok = results.filter((r) => r.ok).length;
      await ctx.tx((q) => ctx.audit(q, { action: `lead.bulk_${b.action}`, object_type: "lead", object_id: "bulk", summary: `Thao tác hàng loạt "${b.action}": ${ok} thành công, ${results.length - ok} không thực hiện`, reason: b.params.reason ?? null, after: { ids: b.ids.slice(0, 200), ok } }));
      return { status: 200, body: { data: { action: b.action, ok_count: ok, failed_count: results.length - ok, results }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ trùng và hợp nhất
  app.post("/api/v1/leads/duplicates/:id/dismiss", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/duplicates/:id/dismiss", async () => {
      const ctx = req.ctx;
      ctx.require("lead.edit");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const d = (await ctx.q<any>("SELECT * FROM duplicate_candidates WHERE id = $1 AND object_type = 'lead'", [id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      const aAcc = await leadAccess(ctx, d.a_id);
      const bAcc = await leadAccess(ctx, d.b_id);
      if (aAcc.access === "none" && bAcc.access === "none") throw new DomainError("NOT_FOUND");
      if (aAcc.access !== "edit" && bAcc.access !== "edit") throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem các lead này");
      if (d.status !== "open") throw new DomainError("CONFLICT", "Gợi ý trùng đã được xử lý");
      await ctx.tx(async (q) => {
        await q.query("UPDATE duplicate_candidates SET status = 'dismissed', resolved_by = $2, resolved_at = $3, note = $4 WHERE id = $1 AND status = 'open'", [id, ctx.member.id, ctx.nowIso(), `Giữ riêng: ${b.reason}`.slice(0, 500)]);
        await ctx.audit(q, { action: "lead.duplicate_dismiss", object_type: "duplicate_candidate", object_id: id, summary: "Đánh dấu không trùng (giữ riêng hai bản ghi)", reason: b.reason });
      });
      ctx.emit({ to: [ctx.member.id], type: "lead.updated", data: { id: d.a_id } });
      return { status: 200, body: { data: { id, status: "dismissed" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/leads/merge/preview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("lead.merge");
    const b = z.strictObject({ primary_id: zId, merged_id: zId }).parse(req.body ?? {});
    const p = await mergeInputs(ctx, b.primary_id, b.merged_id);
    return sendOk(reply, p.preview, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/leads/merge", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads/merge", async () => {
      const ctx = req.ctx;
      ctx.require("lead.merge");
      const b = z.strictObject({ primary_id: zId, merged_id: zId, field_choices: z.record(z.string().max(40), z.enum(["primary", "merged"])).default({}), reason: zReason, expected_versions: z.strictObject({ primary: zVersion, merged: zVersion }) }).parse(req.body ?? {});
      const { primary: P, merged: Mg, preview } = await mergeInputs(ctx, b.primary_id, b.merged_id);
      assertVersion(P.version, b.expected_versions.primary, "Lead chính");
      assertVersion(Mg.version, b.expected_versions.merged, "Lead bị hợp nhất");
      const unknown = Object.keys(b.field_choices).filter((k) => !(MERGE_FIELDS as readonly string[]).includes(k));
      if (unknown.length) throw new DomainError("VALIDATION_FAILED", "Trường không hợp nhất được", { fieldErrors: Object.fromEntries(unknown.map((k) => [`field_choices.${k}`, "Không hỗ trợ"])) });
      const pick = (f: string) => (b.field_choices[f] === "merged" ? Mg : P);
      const phoneSrc = pick("phone");
      const emailSrc = pick("email");
      const vals = {
        full_name: pick("full_name").full_name ?? P.full_name ?? Mg.full_name, org_name: pick("org_name").org_name ?? P.org_name ?? Mg.org_name, title: pick("title").title ?? P.title ?? Mg.title,
        region: pick("region").region ?? P.region ?? Mg.region, need: pick("need").need ?? P.need ?? Mg.need, product_interest: pick("product_interest").product_interest ?? P.product_interest ?? Mg.product_interest, kind: pick("kind").kind
      };
      const a = actorOfCtx(ctx);
      const res = await ctx.tx(async (q) => {
        const up = await q.query<any>(
          `UPDATE leads SET full_name = $3, org_name = $4, title = $5, region = $6, need = $7, product_interest = $8, kind = $9, email = $10, email_norm = $11, phone = $12, phone_norm = $13, phone_raw = $14, search_text = $15, updated_at = $16, version = version + 1
           WHERE id = $1 AND version = $2 RETURNING *`,
          [P.id, P.version, vals.full_name, vals.org_name, vals.title, vals.region, vals.need, vals.product_interest, vals.kind, emailSrc.email ?? P.email ?? Mg.email, emailSrc.email_norm ?? P.email_norm ?? Mg.email_norm, phoneSrc.phone ?? P.phone ?? Mg.phone, phoneSrc.phone_norm ?? P.phone_norm ?? Mg.phone_norm, phoneSrc.phone_raw ?? P.phone_raw ?? Mg.phone_raw,
            leadSearchText({ code: P.code, full_name: vals.full_name, org_name: vals.org_name, email: emailSrc.email ?? P.email, phone_norm: phoneSrc.phone_norm ?? P.phone_norm, phone_raw: phoneSrc.phone_raw ?? P.phone_raw }) + " " + fold(Mg.code), a.now]
        );
        const mu = await q.query("UPDATE leads SET status = 'merged', merged_into_id = $3, status_reason = $4, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [Mg.id, Mg.version, P.id, `Hợp nhất vào ${P.code}: ${b.reason}`.slice(0, 500), a.now]);
        if (!up.rows.length || !mu.rows.length) throw new DomainError("VERSION_CONFLICT", "Một trong hai lead vừa thay đổi, tải lại trước khi hợp nhất");
        const { rs } = await activeRuleSet(q);
        await storeScore(q, P.id, computeScore(up.rows[0], rs), a.now);
        const mrId = newId("mrg");
        await q.query("INSERT INTO merge_records (id, tenant_id, object_type, primary_id, merged_id, field_choices, affected, reason, merged_by, merged_at) VALUES ($1,$2,'lead',$3,$4,$5,$6,$7,$8,$9)", [mrId, ctx.tenant.id, P.id, Mg.id, JSON.stringify(b.field_choices), JSON.stringify(preview.affected), b.reason, ctx.member.id, a.now]);
        await q.query("UPDATE duplicate_candidates SET status = 'merged', resolved_by = $3, resolved_at = $4 WHERE object_type = 'lead' AND status = 'open' AND ((a_id = $1 AND b_id = $2) OR (a_id = $2 AND b_id = $1))", [P.id, Mg.id, ctx.member.id, a.now]);
        await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: P.id, aggregate_version: up.rows[0].version, type: "LeadMerged", payload: { primary_id: P.id, merged_id: Mg.id, merge_record_id: mrId } });
        await ctx.audit(q, { action: "lead.merge", object_type: "lead", object_id: P.id, summary: `Hợp nhất ${Mg.code} vào ${P.code} (giữ nguyên lịch sử, hoạt động, đồng ý liên hệ; ghi mapping)`, reason: b.reason, before: { merged_id: Mg.id }, after: { field_choices: b.field_choices } });
        return { merge_record_id: mrId, version: up.rows[0].version };
      });
      ctx.emit({ to: [ctx.member.id, ...[P.owner_id, Mg.owner_id].filter(Boolean)], type: "lead.updated", data: { id: P.id } });
      return { status: 200, body: { data: { primary_id: P.id, merged_id: Mg.id, ...res }, meta: ctx.meta() } };
    }, { required: true })
  );
}

async function mergeInputs(ctx: Ctx, primaryId: string, mergedId: string) {
  if (primaryId === mergedId) throw new DomainError("VALIDATION_FAILED", "Chọn hai lead khác nhau");
  const pa = await requireLead(ctx, primaryId, "edit");
  const ma = await requireLead(ctx, mergedId, "edit");
  const P = pa.row;
  const Mg = ma.row;
  for (const x of [P, Mg]) if (["merged", "converted"].includes(x.status)) throw new DomainError("CONFLICT", `Lead ${x.code} đã ${x.status === "merged" ? "được hợp nhất" : "chuyển đổi"}; không hợp nhất tiếp`);
  const count = async (sql: string) => Number((await ctx.q<any>(sql, [Mg.id]))[0]?.n ?? 0);
  const affected = {
    activities: await count("SELECT count(*)::int AS n FROM activities WHERE lead_id = $1"),
    owner_history: await count("SELECT count(*)::int AS n FROM lead_owner_history WHERE lead_id = $1"),
    lead_events: await count("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1"),
    consents: await count("SELECT count(*)::int AS n FROM consents WHERE lead_id = $1"),
    touchpoints: await count("SELECT count(*)::int AS n FROM touchpoints WHERE lead_id = $1"),
    inbox_threads: await count("SELECT count(*)::int AS n FROM inbox_threads WHERE lead_id = $1")
  };
  const products = new Map((await ctx.q<any>("SELECT id, name FROM products")).map((p) => [p.id, p.name]));
  const show = (f: string, row: any) => {
    if (f === "product_interest") return row.product_interest ? products.get(row.product_interest) ?? row.product_interest : null;
    if (f === "phone") return row.phone ?? row.phone_raw ?? null;
    return row[f] ?? null;
  };
  const fields = MERGE_FIELDS.map((f) => {
    const pv = show(f, P);
    const mv = show(f, Mg);
    return { field: f, label: MERGE_LABELS[f], primary: pv, merged: mv, conflict: pv !== null && mv !== null && String(pv) !== String(mv), default_choice: pv === null && mv !== null ? "merged" : "primary" };
  });
  const members = await membersLite(ctx, [P.owner_id, Mg.owner_id]);
  const side = (x: any) => ({ id: x.id, code: x.code, name: x.full_name ?? x.org_name, status: x.status, status_label: LEAD_STATUS_LABELS[x.status], owner: lite(members, x.owner_id), received_at: iso(x.received_at), version: x.version, score: x.score });
  return {
    primary: P,
    merged: Mg,
    preview: { primary: side(P), merged: side(Mg), fields, conflicts: fields.filter((f) => f.conflict).length, affected, note: "Hợp nhất không xoá hoạt động, lịch sử chủ sở hữu, lịch sử nhận sự kiện hay đồng ý liên hệ; lead phụ chuyển trạng thái Đã hợp nhất và giữ mapping sang lead chính." }
  };
}

