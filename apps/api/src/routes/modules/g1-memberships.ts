/**
 * G1 · Vòng đời membership (M05 tab Membership). Đặc tả mục 3, 15; AC06, AC07.
 * - POST /memberships/:id/activate: chỉ khi đã chấp thuận ĐÚNG phiên bản điều khoản đang yêu cầu và chương trình đang hoạt động.
 * - POST /memberships/:id/suspend | reinstate | terminate: bắt buộc lý do + expected_version; chỉ chặn hoạt động mới.
 *   KHÔNG xoá/đảo hoa hồng, KHÔNG đụng sổ (commission_entries, partner_balances) hay lịch sử; nghĩa vụ cũ xử lý theo thoả thuận.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as E from "@taki/contracts";
import { DomainError, zDate, zId } from "@taki/contracts";
import { assertTransition, canTransition, newId } from "@taki/domain";
import { dateStr, iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { canSeePartner } from "../../lib/access";
import { membershipBlocker, type MembershipRow } from "../../lib/membership";
import { notify } from "../../lib/notify";
import { LIVE_MEMBERSHIP_STATES, portalMembersOf } from "../../lib/g1-applications";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

export const zMembershipCommand = z.strictObject({
  expected_version: z.number().int().min(1),
  reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000)
});
export const zMembershipActivate = z.strictObject({
  expected_version: z.number().int().min(1),
  reason: z.string().trim().max(2000).optional()
});
export const zMembershipTerminate = z.strictObject({
  expected_version: z.number().int().min(1),
  reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000),
  effective_on: zDate.optional()
});

export interface MembershipFull extends MembershipRow {
  program_code: string;
  program_name: string;
  program_state: string;
  tier: string | null;
  owner_member_id: string | null;
  state_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export const MEMBERSHIP_SELECT = "SELECT m.id, m.code, m.partner_id, m.program_id, m.state, m.agreement_code, m.agreement_version_required, m.agreement_version_accepted, m.valid_from::text, m.valid_to::text, p.status AS partner_status, m.version, pr.code AS program_code, pr.name AS program_name, pr.state AS program_state, m.tier, m.owner_member_id, m.state_reason, m.created_at, m.updated_at FROM partner_memberships m JOIN partners p ON p.id = m.partner_id JOIN programs pr ON pr.id = m.program_id";

/** Membership trong phạm vi người xem (ngoài phạm vi → 404, không lộ tồn tại). */
export async function requireMembership(ctx: Ctx, idOrCode: string): Promise<MembershipFull> {
  const m = (await ctx.q<MembershipFull>(`${MEMBERSHIP_SELECT} WHERE m.id = $1 OR m.code = $1`, [idOrCode]))[0];
  if (!m || !(await canSeePartner(ctx, m.partner_id))) throw new DomainError("NOT_FOUND");
  return m;
}

/** Hành động được phép trên membership + lý do khoá (UI hiển thị disabledReason). */
export function membershipActions(ctx: Ctx, m: MembershipFull, atIso: string): Record<"activate" | "suspend" | "reinstate" | "terminate", string | null> {
  const can = ctx.has("membership.manage");
  const out: Record<"activate" | "suspend" | "reinstate" | "terminate", string | null> = { activate: null, suspend: null, reinstate: null, terminate: null };
  const deny = can ? null : "Bạn không có quyền quản lý membership";
  out.activate = deny ?? (!["invited", "pending"].includes(m.state) ? `Membership đang ${E.MEMBERSHIP_STATE[m.state]?.label ?? m.state}` : (m.agreement_version_accepted ?? 0) < m.agreement_version_required ? `Chưa chấp thuận ${m.agreement_code} v${m.agreement_version_required}` : m.program_state !== "active" ? `Chương trình ${m.program_code} chưa hoạt động` : m.partner_status === "terminated" ? "Đối tác đã chấm dứt" : null);
  out.suspend = deny ?? (canTransition("membership", m.state, "suspended") ? null : `Chỉ tạm khoá được membership đang hoạt động`);
  out.reinstate = deny ?? (m.state === "suspended" ? (m.partner_status === "terminated" ? "Đối tác đã chấm dứt" : null) : "Chỉ mở lại được membership đang tạm khoá");
  out.terminate = deny ?? (canTransition("membership", m.state, "terminated") ? null : "Membership đã chấm dứt");
  void atIso;
  return out;
}

export function presentMembership(ctx: Ctx, m: MembershipFull) {
  const blocker = membershipBlocker(m, ctx.nowIso());
  return {
    id: m.id,
    code: m.code,
    partner_id: m.partner_id,
    program: { id: m.program_id, code: m.program_code, name: m.program_name, state: m.program_state },
    state: m.state,
    state_label: E.MEMBERSHIP_STATE[m.state]?.label ?? m.state,
    state_tone: E.MEMBERSHIP_STATE[m.state]?.tone ?? "neutral",
    agreement_code: m.agreement_code,
    agreement_version_required: m.agreement_version_required,
    agreement_version_accepted: m.agreement_version_accepted,
    needs_acceptance: (m.agreement_version_accepted ?? 0) < m.agreement_version_required,
    usable: !blocker,
    blocker: blocker ? { code: blocker.code, message: blocker.message } : null,
    valid_from: dateStr(m.valid_from),
    valid_to: dateStr(m.valid_to),
    tier: m.tier,
    owner_member_id: m.owner_member_id,
    state_reason: m.state_reason,
    updated_at: iso(m.updated_at),
    version: m.version,
    actions: membershipActions(ctx, m, ctx.nowIso())
  };
}

type Cmd = "activate" | "suspend" | "reinstate" | "terminate";
const TARGET: Record<Cmd, string> = { activate: "active", suspend: "suspended", reinstate: "active", terminate: "terminated" };
const LABEL: Record<Cmd, string> = { activate: "Kích hoạt", suspend: "Tạm khoá", reinstate: "Mở lại", terminate: "Chấm dứt" };

async function runCommand(ctx: Ctx, idOrCode: string, cmd: Cmd, body: { expected_version: number; reason?: string; effective_on?: string }) {
  ctx.require("membership.manage");
  const m = await requireMembership(ctx, idOrCode);
  if (m.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Membership ${m.code} đã thay đổi (phiên bản ${m.version}, bạn thao tác trên ${body.expected_version}). Tải lại.`, { currentVersion: m.version, context: { current_version: m.version } });
  let target = TARGET[cmd];
  if (cmd === "activate" && !["invited", "pending"].includes(m.state)) throw new DomainError("CONFLICT", `Membership đang ${E.MEMBERSHIP_STATE[m.state]?.label ?? m.state}; dùng "Mở lại" cho membership tạm khoá`);
  if (cmd === "reinstate" && m.state !== "suspended") throw new DomainError("CONFLICT", "Chỉ mở lại được membership đang tạm khoá");
  assertTransition("membership", m.state, TARGET[cmd]);
  if (cmd === "activate") {
    // Kích hoạt cần chấp thuận đúng phiên bản điều khoản; không tự ghi là đã chấp thuận (AC06)
    if ((m.agreement_version_accepted ?? 0) < m.agreement_version_required) throw new DomainError("TERMS_NOT_ACCEPTED", `Đối tác chưa chấp thuận ${m.agreement_code} v${m.agreement_version_required}; chưa kích hoạt được membership ${m.code}`, { context: { membership: m.code, required: m.agreement_version_required, accepted: m.agreement_version_accepted } });
    if (m.program_state !== "active") throw new DomainError("GATE_FAILED", `Chương trình ${m.program_code} chưa hoạt động; chưa kích hoạt được membership`);
    if (m.partner_status === "terminated") throw new DomainError("GATE_FAILED", "Đối tác đã chấm dứt hợp tác");
    const app = (await ctx.q<{ state: string; code: string }>("SELECT a.state, a.code FROM partners p JOIN partner_applications a ON a.id = p.application_id WHERE p.id = $1", [m.partner_id]))[0];
    if (app && app.state !== "approved") throw new DomainError("GATE_FAILED", `Hồ sơ ${app.code} chưa được duyệt`);
  }
  if (cmd === "reinstate" && m.partner_status === "terminated") throw new DomainError("GATE_FAILED", "Đối tác đã chấm dứt hợp tác");
  const today = ctx.today();
  const effective = cmd === "terminate" ? body.effective_on ?? today : null;
  if (effective && effective < today) throw new DomainError("VALIDATION_FAILED", "Ngày chấm dứt không được ở quá khứ", { fieldErrors: { effective_on: "Chọn từ hôm nay trở đi" } });
  // Chấm dứt từ ngày tương lai: giữ trạng thái hiện tại, đặt valid_to (membershipBlocker chặn từ ngày đó), không đổi trạng thái đối tác
  const scheduled = cmd === "terminate" && Boolean(effective && effective > today);
  if (scheduled) target = m.state;
  const reason = (scheduled ? `Lên lịch chấm dứt từ ${effective}: ` : "") + (body.reason?.trim() || (cmd === "activate" ? `Đủ điều kiện: đã chấp thuận ${m.agreement_code} v${m.agreement_version_accepted}` : ""));
  const now = ctx.nowIso();
  // Số dư trước thao tác (bằng chứng: khoá/chấm dứt không đụng sổ)
  const before = (await ctx.q<{ entry_count: number; net: string }>("SELECT entry_count, (gross_earned_minor - reversed_minor - recovered_minor)::text AS net FROM partner_balances WHERE partner_id = $1", [m.partner_id]))[0] ?? { entry_count: 0, net: "0" };
  const extra = cmd === "activate" ? ", valid_from = COALESCE(valid_from, $7::date)" : cmd === "terminate" ? ", valid_to = $7::date" : "";
  const params: unknown[] = [m.id, m.version, target, reason, now, m.state];
  if (cmd === "activate") params.push(today);
  if (cmd === "terminate") params.push(effective);
  const res = await ctx.tx(async (q) => {
    const r = await q.query<{ version: number }>(`UPDATE partner_memberships SET state = $3, state_reason = $4, updated_at = $5, version = version + 1${extra} WHERE id = $1 AND version = $2 AND state = $6 RETURNING version`, params);
    if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", `Membership ${m.code} vừa thay đổi. Tải lại.`);
    await q.query("INSERT INTO membership_events (id, tenant_id, membership_id, from_state, to_state, reason, actor_id, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("mbe"), ctx.tenant.id, m.id, m.state, target, reason, ctx.member.id, now]);
    // Trạng thái đối tác suy ra từ membership: chỉ đổi khi không còn membership khác hoạt động
    const others = (await q.query<{ state: string }>("SELECT state FROM partner_memberships WHERE partner_id = $1 AND id <> $2", [m.partner_id, m.id])).rows.map((x) => x.state);
    let partnerStatus = m.partner_status;
    if (!scheduled) {
      if (target === "active" && m.partner_status !== "active") partnerStatus = "active";
      if (target === "suspended" && !others.includes("active")) partnerStatus = "suspended";
      if (target === "terminated" && !others.some((s) => (LIVE_MEMBERSHIP_STATES as readonly string[]).includes(s))) partnerStatus = "terminated";
      else if (target === "terminated" && m.partner_status === "suspended" && others.includes("active")) partnerStatus = "active";
    }
    if (partnerStatus !== m.partner_status) {
      await q.query("UPDATE partners SET status = $2, updated_at = $3, version = version + 1 WHERE id = $1", [m.partner_id, partnerStatus, now]);
      await ctx.audit(q, { action: `partner.${partnerStatus}`, object_type: "partner", object_id: m.partner_id, summary: `Trạng thái đối tác: ${E.PARTNER_STATUS[m.partner_status]?.label ?? m.partner_status} → ${E.PARTNER_STATUS[partnerStatus]?.label ?? partnerStatus} (theo membership ${m.code})`, reason, before: { status: m.partner_status }, after: { status: partnerStatus } });
    }
    await ctx.audit(q, { action: scheduled ? "membership.termination_scheduled" : `membership.${cmd}`, object_type: "membership", object_id: m.id, summary: `${scheduled ? `Lên lịch chấm dứt từ ${effective}:` : LABEL[cmd]} membership ${m.code} (${m.program_code})${cmd === "suspend" || cmd === "terminate" ? ": chặn hoạt động mới; giữ nguyên hoa hồng đã phát sinh và lịch sử" : ""}`, reason, before: { state: m.state, version: m.version }, after: { state: target, version: r.rows[0].version, valid_to: effective, ledger_entries: before.entry_count, net_earned_minor: before.net } });
    await ctx.outbox(q, { aggregate_type: "membership", aggregate_id: m.id, aggregate_version: r.rows[0].version, type: cmd === "activate" || cmd === "reinstate" ? "PartnerActivated" : cmd === "suspend" ? "MembershipSuspended" : scheduled ? "MembershipTerminationScheduled" : "MembershipTerminated", payload: { id: m.id, partner_id: m.partner_id, program_id: m.program_id, state: target, valid_to: effective, version: r.rows[0].version } });
    const members = await portalMembersOf(q, [m.partner_id]);
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: members, category: "system", kind: `membership.${cmd}`, title: scheduled ? `${m.program_code}: membership ${m.code} chấm dứt từ ${effective}` : `${m.program_code}: membership ${m.code} ${E.MEMBERSHIP_STATE[target]?.label?.toLowerCase() ?? target}`, body: cmd === "suspend" || cmd === "terminate" ? "Hoa hồng đã phát sinh và bảng kê vẫn được giữ nguyên." : null, link: "/p", object_type: "membership", object_id: m.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `membership.${cmd}:${m.id}:${r.rows[0].version}` });
    return { version: r.rows[0].version, partner_status: partnerStatus };
  });
  ctx.emit({ to: "tenant", type: "partner.updated", data: { id: m.partner_id } });
  const after = await requireMembership(ctx, m.id);
  const bal = (await ctx.q<Record<string, string | number>>("SELECT holding_minor::text AS holding, available_minor::text AS available, reserved_minor::text AS reserved, paid_minor::text AS paid, entry_count FROM partner_balances WHERE partner_id = $1", [m.partner_id]))[0] ?? null;
  return { membership: presentMembership(ctx, after), partner_status: res.partner_status, obligations: ctx.has("commission.read") ? { balances: bal, note: "Sổ hoa hồng không thay đổi theo trạng thái membership" } : null };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/memberships/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("partner.read");
    const m = await requireMembership(ctx, (req.params as { id: string }).id);
    const events = await ctx.q<{ from_state: string | null; to_state: string; reason: string; actor_id: string; occurred_at: Date }>("SELECT from_state, to_state, reason, actor_id, occurred_at FROM membership_events WHERE membership_id = $1 ORDER BY occurred_at DESC", [m.id]);
    return sendOk(reply, { ...presentMembership(ctx, m), events: events.map((e) => ({ ...e, occurred_at: iso(e.occurred_at) })) }, ctx.meta({ as_of: ctx.nowIso(), version: m.version }));
  });

  for (const cmd of ["activate", "suspend", "reinstate", "terminate"] as const) {
    app.post(`/api/v1/memberships/:id/${cmd}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /memberships/:id/${cmd}`, async () => {
        const ctx = req.ctx;
        const body = cmd === "activate" ? zMembershipActivate.parse(req.body ?? {}) : cmd === "terminate" ? zMembershipTerminate.parse(req.body ?? {}) : zMembershipCommand.parse(req.body ?? {});
        const r = await runCommand(ctx, (req.params as { id: string }).id, cmd, body);
        return { status: 200, body: { data: { ...r, as_of: ctx.nowIso(), correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
      }, { required: true })
    );
  }
  void zId;
}
