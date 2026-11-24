/**
 * G1 · Danh sách đối tác (M02), mời đối tác, hồ sơ đối tác 360 (M05). Đặc tả mục 2, 3, 16, 17.
 * - Danh sách, đếm, export CHỈ trong phạm vi (lib/access partnerFilter); một chủ thể có nhiều membership.
 * - Export CSV cần quyền riêng partner.export, chống công thức CSV (toCsv), có audit, không chứa liên hệ/định danh.
 * - 360: số dư đọc từ projection partner_balances (do trigger sổ cập nhật), không tự tính lại; tài khoản nhận tiền chỉ trả
 *   bản che khi có payout_profile.read_masked, ngược lại "Chỉ người có quyền được xem" (máy chủ không gửi dữ liệu).
 * - Admin kỹ thuật không có partner.read → 403; đối tác ngoài phạm vi → 404 (không lộ tồn tại, AC03).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as E from "@taki/contracts";
import { DomainError, zId, zPeriod } from "@taki/contracts";
import { fold, maskAccount, newId, toCsv } from "@taki/domain";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { partnerFilter, requirePartner } from "../../lib/access";
import { nextCode } from "../../lib/codes";
import { notify } from "../../lib/notify";
import { LIVE_MEMBERSHIP_STATES, acceptedVersion, activeAgreementFor, contactToRef, portalMembersOf } from "../../lib/g1-applications";
import { MEMBERSHIP_SELECT, presentMembership, type MembershipFull } from "./g1-memberships";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

const zListQuery = z.object({
  program: z.string().max(40).optional(),
  status: z.string().max(80).optional(),
  kind: z.string().max(80).optional(),
  owner: z.string().max(60).optional(),
  membership_state: z.string().max(80).optional(),
  period: zPeriod.optional(),
  q: z.string().max(100).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

export const zInvite = z.strictObject({
  partner_id: zId.optional(),
  name: z.string().trim().min(2, "Nhập tên đối tác").max(160).optional(),
  kind: z.enum(["company", "collaborator", "affiliate"]).optional(),
  contact_ref: z.string().trim().max(160).optional(),
  program_id: zId,
  owner_member_id: zId.optional(),
  note: z.string().trim().max(1000).optional()
});

interface PartnerListRow {
  id: string;
  code: string;
  name: string;
  kind: string;
  status: string;
  owner_member_id: string | null;
  created_at: Date;
  version: number;
}

function periodBounds(p: string): { start: string; end: string } {
  const [y, m] = p.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { start: `${p}-01`, end: next };
}

/** Truy vấn danh sách trong phạm vi + bộ lọc. Dùng chung cho danh sách và export (cùng ACL). */
async function queryPartners(ctx: Ctx, qy: z.infer<typeof zListQuery>) {
  const scope = await partnerFilter(ctx, "p.id", 1);
  const params: unknown[] = [...scope.params];
  const where: string[] = [scope.sql];
  const list = (v?: string) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);
  if (list(qy.status).length) {
    params.push(list(qy.status));
    where.push(`p.status = ANY($${params.length})`);
  }
  if (list(qy.kind).length) {
    params.push(list(qy.kind));
    where.push(`p.kind = ANY($${params.length})`);
  }
  if (qy.owner) {
    params.push(qy.owner);
    where.push(`p.owner_member_id = $${params.length}`);
  }
  const mWhere: string[] = [];
  if (qy.program) {
    params.push(qy.program);
    mWhere.push(`(pr.code = $${params.length} OR pr.id = $${params.length})`);
  }
  if (list(qy.membership_state).length) {
    params.push(list(qy.membership_state));
    mWhere.push(`m.state = ANY($${params.length})`);
  }
  if (qy.period) {
    const b = periodBounds(qy.period);
    params.push(b.end, b.start);
    // Membership có hiệu lực (hoặc được tạo) trong tháng
    mWhere.push(`COALESCE(m.valid_from, m.created_at::date) < $${params.length - 1}::date AND (m.valid_to IS NULL OR m.valid_to > $${params.length}::date)`);
  }
  if (mWhere.length) where.push(`EXISTS (SELECT 1 FROM partner_memberships m JOIN programs pr ON pr.id = m.program_id WHERE m.partner_id = p.id AND ${mWhere.join(" AND ")})`);
  if (qy.q?.trim()) {
    params.push(`%${fold(qy.q)}%`);
    where.push(`p.search_text LIKE $${params.length}`);
  }
  const rows = await ctx.q<PartnerListRow>(`SELECT p.id, p.code, p.name, p.kind, p.status, p.owner_member_id, p.created_at, p.version FROM partners p WHERE ${where.join(" AND ")}`, params);
  const ids = rows.map((r) => r.id);
  const mbs = ids.length ? await ctx.q<{ partner_id: string; id: string; code: string; state: string; agreement_code: string; agreement_version_required: number; agreement_version_accepted: number | null; program_code: string; program_name: string }>("SELECT m.partner_id, m.id, m.code, m.state, m.agreement_code, m.agreement_version_required, m.agreement_version_accepted, pr.code AS program_code, pr.name AS program_name FROM partner_memberships m JOIN programs pr ON pr.id = m.program_id WHERE m.partner_id = ANY($1) ORDER BY pr.code, m.code", [ids]) : [];
  const people = await membersLite(ctx, rows.map((r) => r.owner_member_id));
  const items = rows.map((r) => {
    const own = mbs.filter((m) => m.partner_id === r.id);
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      kind: r.kind,
      kind_label: E.PARTNER_KIND[r.kind]?.label ?? r.kind,
      status: r.status,
      status_label: E.PARTNER_STATUS[r.status]?.label ?? r.status,
      status_tone: E.PARTNER_STATUS[r.status]?.tone ?? "neutral",
      owner: lite(people, r.owner_member_id),
      owner_name: lite(people, r.owner_member_id)?.display_name ?? null,
      programs: [...new Set(own.map((m) => m.program_code))],
      memberships: own.map((m) => ({ id: m.id, code: m.code, program_code: m.program_code, program_name: m.program_name, state: m.state, state_label: E.MEMBERSHIP_STATE[m.state]?.label ?? m.state, state_tone: E.MEMBERSHIP_STATE[m.state]?.tone ?? "neutral", needs_acceptance: (LIVE_MEMBERSHIP_STATES as readonly string[]).includes(m.state) && (m.agreement_version_accepted ?? 0) < m.agreement_version_required, agreement: `${m.agreement_code} v${m.agreement_version_required}` })),
      created_at: iso(r.created_at),
      version: r.version
    };
  });
  return { items, scopeAll: scope.sql === "TRUE" };
}

async function scopeSummary(ctx: Ctx) {
  const scope = await partnerFilter(ctx, "p.id", 1);
  const rows = await ctx.q<{ status: string; n: number }>(`SELECT p.status, count(*)::int AS n FROM partners p WHERE ${scope.sql} GROUP BY p.status`, scope.params);
  const by_status = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  return { total_in_scope: rows.reduce((s, r) => s + r.n, 0), by_status };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ M02 danh sách
  app.get("/api/v1/partners", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("partner.read");
    const qy = zListQuery.parse(req.query ?? {});
    const { items, scopeAll } = await queryPartners(ctx, qy);
    const s = pickSort(qy.sort, ["code", "name", "status", "kind", "created_at", "owner_name"] as const, "code", "asc");
    const sorted = sortRows(items, s.key, s.dir);
    const { items: pageItems, page } = pageOf(sorted, qy.cursor, qy.limit ?? 50, `partners:${JSON.stringify({ ...qy, cursor: undefined })}:${ctx.member.id}`);
    const programs = await ctx.q<{ id: string; code: string; name: string; state: string }>("SELECT id, code, name, state FROM programs ORDER BY code");
    const ownerIds = await (async () => {
      const scope = await partnerFilter(ctx, "p.id", 1);
      return (await ctx.q<{ owner_member_id: string }>(`SELECT DISTINCT p.owner_member_id FROM partners p WHERE ${scope.sql} AND p.owner_member_id IS NOT NULL`, scope.params)).map((r) => r.owner_member_id);
    })();
    const owners = [...(await membersLite(ctx, ownerIds)).values()];
    return sendOk(reply, {
      items: pageItems,
      summary: { ...(await scopeSummary(ctx)), filtered: items.length },
      options: {
        programs,
        owners: owners.map((o) => ({ id: o.id, display_name: o.display_name })),
        statuses: Object.entries(E.PARTNER_STATUS).map(([k, v]) => ({ key: k, label: v.label })),
        kinds: Object.entries(E.PARTNER_KIND).map(([k, v]) => ({ key: k, label: v.label }))
      },
      can: { export: ctx.has("partner.export"), invite: ctx.has("partner.manage") && ctx.has("membership.manage"), create_application: ctx.has("application.create") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: scopeAll ? "complete" : "partial", warnings: scopeAll ? [] : ["Chỉ hiển thị đối tác trong phạm vi được cấp"] }), { page });
  });

  /** Export CSV trong phạm vi (cùng bộ lọc + ACL với danh sách), quyền riêng, có audit; không xuất liên hệ/định danh. */
  app.get("/api/v1/partners/export", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("partner.read", "partner.export");
    // Runbook: cờ exports tắt thì không xuất dữ liệu (ghép từ G6)
    const flag = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = 'exports'"))[0];
    if (flag && !flag.enabled) throw new DomainError("CAPABILITY_UNAVAILABLE", "Xuất dữ liệu đang tạm dừng theo runbook");
    const qy = zListQuery.parse(req.query ?? {});
    const { items } = await queryPartners(ctx, qy);
    const sorted = sortRows(items, "code", "asc");
    const rows = sorted.map((r) => ({ code: r.code, name: r.name, kind: r.kind_label, programs: r.programs.join(" | "), memberships: r.memberships.map((m) => `${m.code} ${m.program_code} ${m.state_label}`).join(" | "), status: r.status_label, owner: r.owner_name ?? "" }));
    const csv = toCsv(rows, ["code", "name", "kind", "programs", "memberships", "status", "owner"], ["Mã đối tác", "Tên", "Loại", "Chương trình", "Membership", "Tình trạng", "Chủ quản"]);
    await ctx.tx((q) => ctx.audit(q, { action: "partner.export", object_type: "partner", object_id: "list", summary: `Xuất CSV danh sách đối tác: ${rows.length} dòng trong phạm vi`, after: { filters: { ...qy, cursor: undefined }, rows: rows.length } }));
    const stamp = ctx.today().replace(/-/g, "");
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="doi-tac-${stamp}.csv"`).header("x-row-count", String(rows.length)).send(`﻿${csv}\n`);
  });

  // ------------------------------------------------------------------ mời đối tác vào chương trình (membership Invited)
  app.post("/api/v1/partners/invite", async (req, reply) =>
    withIdempotency(req, reply, "POST /partners/invite", async () => {
      const ctx = req.ctx;
      ctx.require("partner.manage", "membership.manage");
      const body = zInvite.parse(req.body ?? {});
      const program = (await ctx.q<{ id: string; code: string; name: string; state: string }>("SELECT id, code, name, state FROM programs WHERE id = $1 OR code = $1", [body.program_id]))[0];
      if (!program) throw new DomainError("VALIDATION_FAILED", "Chương trình không tồn tại", { fieldErrors: { program_id: "Chọn chương trình" } });
      if (program.state === "ended") throw new DomainError("GATE_FAILED", "Chương trình đã kết thúc");
      const agr = await ctx.tx((q) => activeAgreementFor(q, program.id));
      if (!agr) throw new DomainError("GATE_FAILED", `Chương trình ${program.code} chưa có thoả thuận hiệu lực; phát hành thoả thuận trước khi mời`, { context: { program: program.code } });
      let existing: { id: string; code: string; name: string; status: string } | null = null;
      if (body.partner_id) {
        const p = await requirePartner(ctx, body.partner_id);
        if (p.status === "terminated") throw new DomainError("GATE_FAILED", `Đối tác ${p.code} đã chấm dứt hợp tác`);
        existing = { id: p.id, code: p.code, name: p.name, status: p.status };
        const live = await ctx.q<{ code: string }>("SELECT code FROM partner_memberships WHERE partner_id = $1 AND program_id = $2 AND state = ANY($3)", [p.id, program.id, [...LIVE_MEMBERSHIP_STATES]]);
        if (live.length) throw new DomainError("CONFLICT", `${p.code} đã có membership ${live[0].code} trong ${program.code}`);
      } else {
        const fe: Record<string, string> = {};
        if (!body.name) fe.name = "Nhập tên đối tác";
        if (!body.kind) fe.kind = "Chọn loại đối tác";
        if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thiếu thông tin đối tác mới", { fieldErrors: fe });
      }
      const contact = body.contact_ref ? contactToRef(body.contact_ref) : null;
      let owner = ctx.member.id;
      if (body.owner_member_id) {
        const ok = await ctx.q("SELECT 1 FROM members WHERE id = $1 AND kind = 'employee' AND status = 'active'", [body.owner_member_id]);
        if (!ok.length) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không hợp lệ", { fieldErrors: { owner_member_id: "Chọn nhân viên đang hoạt động" } });
        owner = body.owner_member_id;
      }
      const now = ctx.nowIso();
      const r = await ctx.tx(async (q) => {
        let partnerId = existing?.id ?? null;
        let partnerCode = existing?.code ?? "";
        if (!partnerId) {
          partnerId = newId("ptn");
          partnerCode = await nextCode(q, ctx.tenant.id, "P");
          await q.query("INSERT INTO partners (id, tenant_id, code, name, kind, legal_name, owner_member_id, status, identity_ref, contact_masked, channels, display_consent, application_id, search_text, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',NULL,$8,'{}',false,NULL,$9,$10,$10,1)", [partnerId, ctx.tenant.id, partnerCode, body.name, body.kind, body.kind === "company" ? body.name : null, owner, contact?.masked ?? null, fold(`${partnerCode} ${body.name}`), now]);
          await ctx.audit(q, { action: "partner.created", object_type: "partner", object_id: partnerId, summary: `Tạo đối tác ${partnerCode} (Chờ kích hoạt) qua lời mời`, after: { code: partnerCode, status: "pending" } });
          await ctx.outbox(q, { aggregate_type: "partner", aggregate_id: partnerId, aggregate_version: 1, type: "PartnerCreated", payload: { id: partnerId, code: partnerCode, status: "pending", version: 1 } });
        }
        const id = newId("mb");
        const code = await nextCode(q, ctx.tenant.id, "MB");
        const accepted = await acceptedVersion(q, partnerId, agr.code);
        await q.query("INSERT INTO partner_memberships (id, tenant_id, code, partner_id, program_id, state, agreement_code, agreement_version_required, agreement_version_accepted, valid_from, valid_to, tier, owner_member_id, state_reason, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,'invited',$6,$7,$8,NULL,NULL,NULL,$9,$10,$11,$11,1)", [id, ctx.tenant.id, code, partnerId, program.id, agr.code, agr.version, accepted, owner, body.note ? `Lời mời: ${body.note}` : `Mời tham gia ${program.code}; chờ chấp thuận ${agr.code} v${agr.version}`, now]);
        await q.query("INSERT INTO membership_events (id, tenant_id, membership_id, from_state, to_state, reason, actor_id, occurred_at) VALUES ($1,$2,$3,NULL,'invited',$4,$5,$6)", [newId("mbe"), ctx.tenant.id, id, body.note || `Mời tham gia ${program.code}`, ctx.member.id, now]);
        await ctx.audit(q, { action: "membership.invited", object_type: "membership", object_id: id, summary: `Mời ${partnerCode} vào ${program.code} (membership ${code} Đã mời, chưa hoạt động)`, after: { state: "invited", agreement: `${agr.code} v${agr.version}`, accepted } });
        await ctx.outbox(q, { aggregate_type: "membership", aggregate_id: id, aggregate_version: 1, type: "PartnerInvited", payload: { id, partner_id: partnerId, program_id: program.id, version: 1 } });
        const members = await portalMembersOf(q, [partnerId]);
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: members, category: "application", kind: "membership.invited", title: `Lời mời tham gia ${program.code} · ${program.name}`, body: `Đọc và chấp thuận ${agr.code} v${agr.version} để kích hoạt.`, link: "/p/join/terms", object_type: "membership", object_id: id, actor_member_id: ctx.member.id, at: now, dedupe_key: `membership.invited:${id}` });
        return { partner: { id: partnerId, code: partnerCode, created: !existing }, membership: { id, code, state: "invited" } };
      });
      ctx.emit({ to: "tenant", type: "partner.updated", data: { id: r.partner.id } });
      return { status: 201, body: { data: { id: r.membership.id, state: "invited", revision: 1, as_of: now, correlation_id: ctx.traceId, ...r, note: "Đã mời: membership chưa hoạt động cho tới khi đối tác chấp thuận điều khoản và được kích hoạt." }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ M05 hồ sơ đối tác 360
  app.get("/api/v1/partners/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("partner.read");
    const p = await requirePartner(ctx, (req.params as { id: string }).id);
    const full = (await ctx.q<{ identity_ref: string | null; application_id: string | null; updated_at: Date }>("SELECT identity_ref, application_id, updated_at FROM partners WHERE id = $1", [p.id]))[0];
    const now = ctx.nowIso();
    const mbs = await ctx.q<MembershipFull>(`${MEMBERSHIP_SELECT} WHERE m.partner_id = $1 ORDER BY pr.code, m.code`, [p.id]);
    const programIds = [...new Set(mbs.map((m) => m.program_id))];
    const policies = programIds.length ? await ctx.q<{ program_id: string; policy_code: string; version: number; demo_only: boolean }>("SELECT DISTINCT ON (program_id) program_id, policy_code, version, demo_only FROM policy_versions WHERE program_id = ANY($1) AND state = 'active' AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2) ORDER BY program_id, effective_from DESC", [programIds, now]) : [];
    const people = await membersLite(ctx, [p.owner_member_id, ...mbs.map((m) => m.owner_member_id)]);
    const acceptances = await ctx.q<{ agreement_code: string; agreement_version: number; content_hash: string; evidence_ref: string; actor_id: string; accepted_at: Date }>("SELECT agreement_code, agreement_version, content_hash, evidence_ref, actor_id, accepted_at FROM agreement_acceptances WHERE partner_id = $1 ORDER BY accepted_at DESC", [p.id]);
    const canCommission = ctx.has("commission.read");
    const canOrders = ctx.has("order.read");
    // Số dư: projection partner_balances (trigger sổ cập nhật cùng giao dịch); không tự tính lại ở đây
    const bal = canCommission ? (await ctx.q<Record<string, string | number | null>>("SELECT holding_minor::text AS holding, available_minor::text AS available, reserved_minor::text AS reserved, paid_minor::text AS paid, recoverable_minor::text AS recoverable, gross_earned_minor::text AS gross_earned, reversed_minor::text AS reversed, recovered_minor::text AS recovered, (gross_earned_minor - reversed_minor - recovered_minor)::text AS net_earned, entry_count, updated_at FROM partner_balances WHERE partner_id = $1", [p.id]))[0] ?? null : null;
    const earnOrders = canCommission ? (await ctx.q<{ order_id: string }>("SELECT DISTINCT ol.order_id FROM commission_entries ce JOIN order_lines ol ON ol.id = ce.order_line_id WHERE ce.partner_id = $1 AND ce.type = 'Earn' ORDER BY ol.order_id", [p.id])).map((r) => r.order_id) : [];
    const orders = canOrders ? await ctx.q<{ id: string; order_id: string; customer_code: string; eligible: string; collected: string; refunded: string; order_status: string; attribution_state: string; confirmed_at: Date; holding: string | null; available: string | null; reserved: string | null; paid: string | null; earned_net: string | null }>(
      "SELECT ol.id, ol.order_id, ol.customer_code, ol.eligible_value_minor::text AS eligible, COALESCE((SELECT sum(ra.amount_minor) FROM receipt_allocations ra WHERE ra.order_line_id = ol.id), 0)::text AS collected, COALESCE((SELECT sum(rf.amount_minor) FROM refund_allocations rf WHERE rf.order_line_id = ol.id), 0)::text AS refunded, ol.order_status, ol.attribution_state, ol.confirmed_at, lb.holding_minor::text AS holding, lb.available_minor::text AS available, lb.reserved_minor::text AS reserved, lb.paid_minor::text AS paid, lb.earned_net_minor::text AS earned_net FROM order_lines ol LEFT JOIN line_balances lb ON lb.order_line_id = ol.id AND lb.partner_id = ol.partner_id WHERE ol.partner_id = $1 ORDER BY ol.confirmed_at DESC",
      [p.id]
    ) : [];
    const statements = ctx.has("statement.read") ? await ctx.q<{ code: string; period_code: string; state: string; revision: number; available_minor: string; holding_minor: string; issued_at: Date | null }>("SELECT code, period_code, state, revision, available_minor::text, holding_minor::text, issued_at FROM statements WHERE partner_id = $1 AND state <> 'superseded' ORDER BY period_code DESC, revision DESC", [p.id]) : [];
    const disputes = ctx.has("dispute.read") ? await ctx.q<{ code: string; state: string; object_ref: string }>("SELECT code, state, object_ref FROM disputes WHERE partner_id = $1 AND state IN ('open','investigating') ORDER BY code", [p.id]) : [];
    const risks = ctx.has("risk.read") ? await ctx.q<{ code: string; state: string; hold_scope: string }>("SELECT code, state, hold_scope FROM risk_cases WHERE partner_id = $1 AND state IN ('open','investigating') ORDER BY code", [p.id]) : [];
    // Tài khoản nhận tiền: quyền riêng; thiếu quyền → máy chủ KHÔNG truy vấn và không gửi (kể cả đuôi số)
    let payout: { visible: boolean; label: string; state?: string; state_label?: string; masked?: string | null; bank_name?: string; profile_version?: number } = { visible: false, label: "Chỉ người có quyền được xem" };
    if (ctx.has("payout_profile.read_masked")) {
      const pp = (await ctx.q<{ profile_version: number; state: string; bank_name: string; account_last4: string }>("SELECT profile_version, state, bank_name, account_last4 FROM payout_profiles WHERE partner_id = $1 AND state IN ('verified','pending_verification') ORDER BY profile_version DESC LIMIT 1", [p.id]))[0];
      payout = pp ? { visible: true, label: `${maskAccount(pp.account_last4)} · ${E.PROFILE_STATE[pp.state]?.label ?? pp.state}`, state: pp.state, state_label: E.PROFILE_STATE[pp.state]?.label ?? pp.state, masked: maskAccount(pp.account_last4), bank_name: pp.bank_name, profile_version: pp.profile_version } : { visible: true, label: "Chưa có tài khoản nhận tiền" };
    }
    const memberships = mbs.map((m) => ({ ...presentMembership(ctx, m), owner: lite(people, m.owner_member_id), policy: (() => { const pol = policies.find((x) => x.program_id === m.program_id); return pol ? { code: pol.policy_code, version: pol.version, demo_only: pol.demo_only } : null; })() }));
    // Việc cần hoàn tất (chỉ từ dữ liệu người xem có quyền)
    const todos: { key: string; title: string; detail: string; href: string | null; tone: string }[] = [];
    for (const s of statements.filter((x) => x.state === "draft")) todos.push({ key: `st:${s.code}`, title: `Xem bảng kê kỳ ${Number(s.period_code.slice(5))} (${s.code})`, detail: "Nháp · Chưa yêu cầu xác nhận", href: `/statements/${s.code}`, tone: "info" });
    for (const s of statements.filter((x) => x.state === "issued" || x.state === "disputed")) todos.push({ key: `st:${s.code}`, title: `Bảng kê ${s.code}`, detail: E.STATEMENT_STATE[s.state]?.label ?? s.state, href: `/statements/${s.code}`, tone: "info" });
    if (canCommission) for (const o of orders.filter((x) => BigInt(x.holding ?? "0") > 0n)) todos.push({ key: `hold:${o.order_id}`, title: `Đối soát ${o.order_id}`, detail: `Đang giữ ${BigInt(o.holding ?? "0").toLocaleString("vi-VN")} đ`, href: `/orders/${o.order_id}/calculation`, tone: "warning" });
    if (payout.visible && payout.state && payout.state !== "verified") todos.push({ key: "payout", title: "Hồ sơ chi trả", detail: "Cần xác minh điều kiện", href: `/payouts`, tone: "warning" });
    for (const m of memberships.filter((x) => (LIVE_MEMBERSHIP_STATES as readonly string[]).includes(x.state) && x.needs_acceptance)) todos.push({ key: `terms:${m.code}`, title: `Chấp thuận ${m.agreement_code} v${m.agreement_version_required}`, detail: `${m.code} chưa tạo được hoạt động mới`, href: `/agreements/${m.agreement_code}?partner=${p.code}`, tone: "warning" });
    for (const m of memberships.filter((x) => x.state === "invited" || x.state === "pending")) todos.push({ key: `act:${m.code}`, title: `Kích hoạt ${m.code}`, detail: m.actions.activate ?? "Đủ điều kiện kích hoạt", href: null, tone: "info" });
    for (const d of disputes) todos.push({ key: `dsp:${d.code}`, title: `Khiếu nại ${d.code}`, detail: `${d.object_ref} · ${E.DISPUTE_STATE[d.state]?.label ?? d.state}`, href: `/disputes/${d.code}`, tone: "info" });
    for (const r of risks) todos.push({ key: `risk:${r.code}`, title: `${r.code} đang kiểm tra`, detail: r.hold_scope, href: `/risk/${r.code}`, tone: "warning" });
    // Lịch sử: sự kiện membership + chấp thuận điều khoản + nhật ký đối tác
    const mbEvents = mbs.length ? await ctx.q<{ membership_id: string; from_state: string | null; to_state: string; reason: string; actor_id: string; occurred_at: Date }>("SELECT membership_id, from_state, to_state, reason, actor_id, occurred_at FROM membership_events WHERE membership_id = ANY($1) ORDER BY occurred_at DESC LIMIT 50", [mbs.map((m) => m.id)]) : [];
    const audits = await ctx.q<{ action: string; actor_name: string | null; summary: string; reason: string | null; occurred_at: Date }>("SELECT action, actor_name, summary, reason, occurred_at FROM audit_events WHERE object_type = 'partner' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 20", [p.id]);
    const actorMap = await membersLite(ctx, [...mbEvents.map((e) => e.actor_id), ...acceptances.map((a) => a.actor_id)]);
    const history = [
      ...mbEvents.map((e) => ({ at: iso(e.occurred_at)!, kind: "membership", title: `${mbs.find((m) => m.id === e.membership_id)?.code ?? ""}: ${e.from_state ? `${E.MEMBERSHIP_STATE[e.from_state]?.label ?? e.from_state} → ` : ""}${E.MEMBERSHIP_STATE[e.to_state]?.label ?? e.to_state}`, detail: e.reason, actor: lite(actorMap, e.actor_id)?.display_name ?? null })),
      ...acceptances.map((a) => ({ at: iso(a.accepted_at)!, kind: "agreement", title: `Chấp thuận ${a.agreement_code} v${a.agreement_version}`, detail: a.evidence_ref, actor: lite(actorMap, a.actor_id)?.display_name ?? null })),
      ...audits.map((a) => ({ at: iso(a.occurred_at)!, kind: "audit", title: a.summary, detail: a.reason, actor: a.actor_name }))
    ].sort((a, b) => b.at.localeCompare(a.at));
    const isManager = ctx.has("partner.manage");
    return sendOk(reply, {
      partner: {
        id: p.id,
        code: p.code,
        name: p.name,
        kind: p.kind,
        kind_label: E.PARTNER_KIND[p.kind]?.label ?? p.kind,
        kind_short: p.kind === "collaborator" ? "CTV" : p.kind === "company" ? "Doanh nghiệp" : "Affiliate",
        status: p.status,
        status_label: E.PARTNER_STATUS[p.status]?.label ?? p.status,
        status_tone: E.PARTNER_STATUS[p.status]?.tone ?? "neutral",
        legal_name: p.legal_name,
        owner: lite(people, p.owner_member_id),
        channels: p.channels,
        contact_masked: isManager ? p.contact_masked : null,
        has_identity_profile: Boolean(full?.identity_ref),
        application_id: full?.application_id ?? null,
        created_at: iso(p.created_at),
        updated_at: iso(full?.updated_at),
        version: p.version
      },
      memberships,
      acceptances: acceptances.map((a) => ({ code: a.agreement_code, version: a.agreement_version, content_hash: a.content_hash, evidence_ref: a.evidence_ref, accepted_at: iso(a.accepted_at), actor: lite(actorMap, a.actor_id)?.display_name ?? null })),
      balances: bal ? { ...bal, updated_at: iso(bal.updated_at) } : canCommission ? { holding: "0", available: "0", reserved: "0", paid: "0", recoverable: "0", gross_earned: "0", reversed: "0", recovered: "0", net_earned: "0", entry_count: 0, updated_at: null, note: "Chưa có bút toán" } : null,
      balances_reason: canCommission ? null : "Không có quyền xem hoa hồng",
      earn_orders: earnOrders,
      orders: orders.map((o) => ({ id: o.id, order_id: o.order_id, customer_code: o.customer_code, eligible: o.eligible, collected: o.collected, refunded: o.refunded, order_status: o.order_status, attribution_state: o.attribution_state, attribution_label: E.ATTRIBUTION_STATE[o.attribution_state]?.label ?? o.attribution_state, confirmed_at: iso(o.confirmed_at), ...(canCommission ? { holding: o.holding, available: o.available, reserved: o.reserved, paid: o.paid, earned_net: o.earned_net } : {}) })),
      orders_reason: canOrders ? null : "Không có quyền xem đơn",
      statements: statements.map((s) => ({ ...s, state_label: E.STATEMENT_STATE[s.state]?.label ?? s.state, issued_at: iso(s.issued_at) })),
      payout_profile: payout,
      disputes_open: disputes.length,
      risk_open: risks.length,
      todos,
      history: history.slice(0, 60),
      can: { manage_membership: ctx.has("membership.manage"), invite: ctx.has("partner.manage") && ctx.has("membership.manage"), view_statements: ctx.has("statement.read") }
    }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", version: p.version, redacted_fields: [...(payout.visible ? [] : ["payout_profile"]), ...(canCommission ? [] : ["balances"]), ...(isManager ? [] : ["contact_masked"])] }));
  });
}
