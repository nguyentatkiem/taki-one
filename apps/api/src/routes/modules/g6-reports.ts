/**
 * G6 · trung tâm báo cáo (/reports), M27 Hiệu suất đội sales, M28 Nguồn lead và đóng góp marketing.
 * - GET /api/v1/reports/catalog: danh mục báo cáo theo quyền + từ điển chỉ số.
 * - GET /api/v1/reports/team: mục tiêu, doanh số, tỷ lệ thắng, SLA nhận lead, liên hệ đầu đúng hạn, kết nối, trung vị phản hồi (phút làm việc theo
 *   lịch đội), cơ hội tồn quá tuổi, chất lượng dữ liệu, tải lead; so sánh kỳ trước cùng định nghĩa. KHÔNG dùng số cuộc gọi/tin nhắn để chấm nhân sự.
 * - GET /api/v1/reports/team/causes?member=&metric=: "Xem nguyên nhân" trả bản ghi nguồn của đúng con số.
 * - GET /api/v1/reports/marketing (report.marketing): UTM gốc + chuẩn hoá, chiến dịch, first-touch và last-touch là HAI góc nhìn riêng (không cộng),
 *   Direct/mất nguồn → "Chưa xác định", chi phí đồng bộ, CPL (thiếu chi phí → Chưa đủ dữ liệu, AC22), CAC mặc định Chưa đủ dữ liệu,
 *   doanh số chốt và tiền thu theo nguồn. Quyền report.marketing cho phép số tổng hợp toàn doanh nghiệp; chi tiết bản ghi chỉ hiện tên/link
 *   khi người xem đọc được bản ghi đó (access.ts). Không đọc hội thoại khách.
 * - GET /api/v1/reports/marketing/transactions?source=&model=&type=: giao dịch nguồn khớp tổng của dòng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, SOURCE_LABELS } from "@taki/contracts";
import { addDays, businessMinutesBetween, D, dstr, fold, median, moneyRatio, ratio, type WorkCalendar } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { lite, membersLite } from "../../lib/common";
import { leadVisibilitySql, opportunityVisibilitySql } from "../../lib/access";
import { teamCalendar } from "../../lib/crm";
import {
  DEFINITION_VERSION, KPI_NOTES, METRIC_DEFINITIONS, filtersOut, loadCash, loadClosed, loadOpen, loadPendingApprovals, loadTargets, monthsOf, ownerCond, parseFilters, previousPeriod, resolveScope, revenueOf, salesTeamIds, scopeKey,
  targetFor, teamMemberIds, winRateOf, withPeriod, type ClosedRow, type OpenRow, type ReportFilters, type ReportScope
} from "./g6-common";

// ================================================================== Danh mục

export async function registerCatalog(app: FastifyInstance) {
  app.get("/api/v1/reports/catalog", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("report.self", "report.team", "report.org", "report.marketing");
    const anyReport = ctx.has("report.self") || ctx.has("report.team") || ctx.has("report.org");
    const reports = [
      { key: "dashboard", code: "M02", title: "Tổng quan sales", href: "/dashboard", description: "Doanh số chốt, tiền thực thu, pipeline mở, tỷ lệ thắng, việc quá hạn; mỗi chỉ số mở danh sách nguồn.", allowed: anyReport, reason: anyReport ? null : "Cần quyền xem báo cáo cá nhân, đội hoặc toàn doanh nghiệp" },
      { key: "forecast", code: "M26", title: "Dự báo doanh số", href: "/forecast", description: "Pipeline có trọng số theo xác suất quy ước, cam kết quản lý hiển thị riêng, mục tiêu, rủi ro, snapshot đã chốt.", allowed: anyReport, reason: anyReport ? null : "Cần quyền xem báo cáo cá nhân, đội hoặc toàn doanh nghiệp" },
      { key: "team", code: "M27", title: "Hiệu suất đội sales", href: "/reports/team", description: "Mục tiêu, doanh số, tỷ lệ thắng, SLA, cơ hội tồn, chất lượng dữ liệu, tải lead; so sánh cùng định nghĩa với kỳ trước.", allowed: anyReport, reason: anyReport ? null : "Cần quyền xem báo cáo cá nhân, đội hoặc toàn doanh nghiệp" },
      { key: "marketing", code: "M28", title: "Nguồn lead và đóng góp marketing", href: "/reports/marketing", description: "UTM, chiến dịch, first-touch và last-touch tách riêng, chi phí, CPL, doanh số và tiền thu theo nguồn.", allowed: ctx.has("report.marketing"), reason: ctx.has("report.marketing") ? null : "Cần quyền xem báo cáo marketing" }
    ];
    const level = ctx.has("report.org") ? "org" : ctx.has("report.team") && ctx.ledTeamIds.length ? "team" : anyReport ? "self" : "marketing";
    return sendOk(reply, { level, reports, definitions: Object.entries(METRIC_DEFINITIONS).map(([key, d]) => ({ key, ...d })), notes: KPI_NOTES, default_timezone: ctx.tenant.timezone, definition_version: DEFINITION_VERSION }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: DEFINITION_VERSION }));
  });
}

// ================================================================== M27 Hiệu suất đội sales

const OPEN_LEAD = ["assigned", "verifying", "qualified", "nurturing"];

interface LeadPerf {
  id: string;
  code: string;
  full_name: string | null;
  owner_id: string;
  team_id: string | null;
  status: string;
  assigned_at: string | null;
  accept_due_at: string | null;
  accepted_at: string | null;
  first_attempt_due_at: string | null;
  first_attempt_at: string | null;
  first_connected_at: string | null;
}

interface Ratio { value: number | null; numerator: number; denominator: number }
const R = (num: number, den: number): Ratio => ({ value: ratio(num, den), numerator: num, denominator: den });

interface MemberSets {
  closed: ClosedRow[];
  prevClosed: ClosedRow[];
  open: OpenRow[];
  slaDue: LeadPerf[];
  slaMet: LeadPerf[];
  attemptDue: LeadPerf[];
  attemptMet: LeadPerf[];
  attempted: LeadPerf[];
  connected: LeadPerf[];
  responded: { lead: LeadPerf; minutes: number }[];
  awaitingAttempt: LeadPerf[];
  aged: OpenRow[];
  missingNext: OpenRow[];
  missingDm: OpenRow[];
  openLeads: LeadPerf[];
  approvals: Awaited<ReturnType<typeof loadPendingApprovals>>;
}

function asQueryable(ctx: Ctx): Queryable {
  return { query: async (sql: string, params?: unknown[]) => ({ rows: await ctx.q(sql, params) }) } as Queryable;
}

async function computeTeam(ctx: Ctx, f: ReportFilters, scope: ReportScope) {
  const now = ctx.nowIso();
  let memberIds = scope.memberIds;
  if (!memberIds) {
    const ids = new Set<string>();
    for (const t of await salesTeamIds(ctx)) for (const m of await teamMemberIds(ctx, t)) ids.add(m);
    memberIds = [...ids];
  }
  const sc: ReportScope = { ...scope, memberIds };
  const prevF = withPeriod(f, previousPeriod(f.kind, f.period));
  const closed = await loadClosed(ctx, f, sc);
  const prevClosed = await loadClosed(ctx, prevF, sc);
  const open = await loadOpen(ctx, sc);
  const approvals = await loadPendingApprovals(ctx, sc);
  const lp: unknown[] = [];
  const lvis = leadVisibilitySql(ctx, "l", lp);
  const lown = ownerCond("l.owner_id", sc, lp);
  const leadRows = await ctx.q<any>(
    `SELECT l.id, l.code, l.full_name, l.owner_id, l.team_id, l.status, l.assigned_at, l.accept_due_at, l.accepted_at, l.first_attempt_due_at, l.first_attempt_at, l.first_connected_at
     FROM leads l WHERE l.is_test = false AND l.merged_into_id IS NULL AND l.status <> 'merged' AND l.owner_id IS NOT NULL AND ${lown} AND ${lvis}`,
    lp
  );
  const leads: LeadPerf[] = leadRows.map((r) => ({ ...r, assigned_at: iso(r.assigned_at), accept_due_at: iso(r.accept_due_at), accepted_at: iso(r.accepted_at), first_attempt_due_at: iso(r.first_attempt_due_at), first_attempt_at: iso(r.first_attempt_at), first_connected_at: iso(r.first_connected_at) }));
  const inP = (v: string | null) => Boolean(v && v >= f.from && v < f.to);
  const calCache = new Map<string, WorkCalendar>();
  const cal = async (teamId: string | null) => {
    const k = teamId ?? "";
    if (!calCache.has(k)) calCache.set(k, await teamCalendar(asQueryable(ctx), teamId));
    return calCache.get(k)!;
  };
  const ageDays = Number(ctx.setting("stage_age_limit_days", 14));
  const members = await ctx.q<any>("SELECT id, status, lead_capacity, accepts_leads, kind FROM members WHERE id = ANY($1) AND kind = 'employee'", [memberIds]);
  const sets = new Map<string, MemberSets>();
  for (const m of members) {
    const L = leads.filter((l) => l.owner_id === m.id);
    const slaDue = L.filter((l) => inP(l.accept_due_at) && l.accept_due_at! <= now);
    const attemptDue = L.filter((l) => inP(l.first_attempt_due_at) && l.first_attempt_due_at! <= now);
    const attempted = L.filter((l) => inP(l.first_attempt_at));
    const responded: { lead: LeadPerf; minutes: number }[] = [];
    for (const l of L.filter((x) => inP(x.assigned_at) && x.first_attempt_at)) responded.push({ lead: l, minutes: businessMinutesBetween(l.assigned_at!, l.first_attempt_at!, await cal(l.team_id)) });
    const O = open.filter((o) => o.owner_id === m.id);
    sets.set(m.id, {
      closed: closed.filter((c) => c.owner_id === m.id),
      prevClosed: prevClosed.filter((c) => c.owner_id === m.id),
      open: O,
      slaDue,
      slaMet: slaDue.filter((l) => l.accepted_at && l.accepted_at <= l.accept_due_at!),
      attemptDue,
      attemptMet: attemptDue.filter((l) => l.first_attempt_at && l.first_attempt_at <= l.first_attempt_due_at!),
      attempted,
      connected: attempted.filter((l) => l.first_connected_at),
      responded,
      awaitingAttempt: L.filter((l) => inP(l.assigned_at) && !l.first_attempt_at && OPEN_LEAD.includes(l.status)),
      aged: O.filter((o) => Date.parse(now) - Date.parse(o.stage_entered_at) > ageDays * 86_400_000),
      missingNext: O.filter((o) => !o.next_action || !o.next_action_due_at),
      missingDm: O.filter((o) => o.pipeline_kind === "b2b" && !o.decision_maker_contact_id && o.decision_maker_state !== "unknown_declared"),
      openLeads: L.filter((l) => OPEN_LEAD.includes(l.status)),
      approvals: approvals.filter((a) => a.owner_id === m.id)
    });
  }
  // Ẩn người không nhận lead và không có số liệu (trưởng nhóm chỉ điều phối); người đã nghỉ chỉ hiện khi còn bản ghi
  const shown = members.filter((m) => {
    const s = sets.get(m.id)!;
    const hasData = s.closed.length + s.open.length + s.slaDue.length + s.attempted.length + s.openLeads.length + s.prevClosed.length > 0;
    if (m.status === "left" || m.status === "locked") return hasData;
    return m.accepts_leads || hasData || (scope.member === m.id);
  });
  return { sets, members: shown, allMembers: members, prevF, ageDays, sc };
}

function summarize(s: MemberSets, f: ReportFilters, target: { value: string | null; reason_null: string | null }, capacity: number | null) {
  const rev = revenueOf(s.closed, f.currency);
  const prev = revenueOf(s.prevClosed, f.currency);
  const win = winRateOf(s.closed);
  const prevWin = winRateOf(s.prevClosed);
  const mins = s.responded.map((r) => r.minutes);
  return {
    target: target.value,
    target_reason: target.reason_null,
    closed_revenue: rev.value,
    won_count: rev.count,
    attainment: target.value && !D(target.value).isZero() ? Number(D(rev.value).div(D(target.value)).toFixed(4)) : null,
    prev_closed_revenue: prev.value,
    win_rate: win,
    prev_win_rate: prevWin,
    lead_sla: R(s.slaMet.length, s.slaDue.length),
    first_attempt: R(s.attemptMet.length, s.attemptDue.length),
    connected: R(s.connected.length, s.attempted.length),
    response_median_minutes: median(mins),
    response_count: mins.length,
    awaiting_first_attempt: s.awaitingAttempt.length,
    aged: s.aged.length,
    missing_next_step: s.missingNext.length,
    missing_decision_maker: s.missingDm.length,
    open_opportunities: s.open.length,
    lead_load: { open: s.openLeads.length, capacity, ratio: capacity ? ratio(s.openLeads.length, capacity) : null }
  };
}

function supportItems(s: MemberSets, now: string) {
  const out: { key: string; label: string; href: string }[] = [];
  for (const a of s.approvals) out.push({ key: `approval:${a.id}`, label: `${a.quote_code ?? a.opportunity_code}${a.version_no ? ` / v${a.version_no}` : ""} chờ duyệt`, href: `/approvals/${a.id}` });
  for (const o of s.open.filter((x) => x.next_action_due_at && x.next_action_due_at < now)) out.push({ key: `overdue:${o.id}`, label: `${o.code} quá hạn bước tiếp`, href: `/opportunities/${o.id}` });
  const late = s.slaDue.filter((l) => !(l.accepted_at && l.accepted_at <= l.accept_due_at!));
  if (late.length) out.push({ key: "lead_sla", label: `${late.length} lead nhận trễ hạn`, href: `/leads/${late[0].id}` });
  for (const o of s.missingDm.slice(0, 2)) out.push({ key: `dm:${o.id}`, label: `${o.code} thiếu người quyết định`, href: `/opportunities/${o.id}` });
  return out;
}

function mergeSets(list: MemberSets[]): MemberSets {
  const cat = <K extends keyof MemberSets>(k: K) => list.flatMap((s) => s[k] as unknown[]) as MemberSets[K];
  return { closed: cat("closed"), prevClosed: cat("prevClosed"), open: cat("open"), slaDue: cat("slaDue"), slaMet: cat("slaMet"), attemptDue: cat("attemptDue"), attemptMet: cat("attemptMet"), attempted: cat("attempted"), connected: cat("connected"), responded: cat("responded"), awaitingAttempt: cat("awaitingAttempt"), aged: cat("aged"), missingNext: cat("missingNext"), missingDm: cat("missingDm"), openLeads: cat("openLeads"), approvals: cat("approvals") };
}

const CAUSE_METRICS = ["closed_revenue", "win_rate", "lead_sla", "first_attempt", "connected", "response_time", "aged", "missing_next_step", "missing_decision_maker", "lead_load", "support"] as const;

export async function registerTeam(app: FastifyInstance) {
  app.get("/api/v1/reports/team", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("report.self", "report.team", "report.org");
    const f = parseFilters(ctx, req.query);
    const scope = await resolveScope(ctx, f);
    const t = await computeTeam(ctx, f, scope);
    const now = ctx.nowIso();
    const months = monthsOf(f);
    const targets = await loadTargets(ctx, months, f.currency);
    const people = await membersLite(ctx, t.members.map((m) => m.id));
    const rows = t.members.map((m) => {
      const s = t.sets.get(m.id)!;
      return { member: lite(people, m.id), ...summarize(s, f, targetFor(targets, months, { member: m.id }), m.lead_capacity ? Number(m.lead_capacity) : null), support: supportItems(s, now) };
    });
    const all = mergeSets(t.members.map((m) => t.sets.get(m.id)!));
    let teamTarget;
    if (scope.member) teamTarget = targetFor(targets, months, { member: scope.member });
    else if (scope.team) teamTarget = targetFor(targets, months, { teams: [scope.team], members: t.members.map((m) => m.id) });
    else if (scope.level === "self") teamTarget = targetFor(targets, months, { member: ctx.member.id });
    else if (scope.level === "team") teamTarget = targetFor(targets, months, { teams: scope.teamIds, members: t.members.map((m) => m.id) });
    else teamTarget = targetFor(targets, months, { teams: await salesTeamIds(ctx), members: t.members.map((m) => m.id) });
    const cap = t.members.reduce((a, m) => a + (m.accepts_leads ? Number(m.lead_capacity ?? 0) : 0), 0);
    const teams = scope.level === "org" ? await ctx.q("SELECT id, code, name FROM teams WHERE kind IN ('sales_b2b','sales_b2c') ORDER BY code") : scope.level === "team" ? await ctx.q("SELECT id, code, name FROM teams WHERE id = ANY($1) ORDER BY code", [scope.teamIds ?? []]) : [];
    const missing: Record<string, string> = {};
    const totals = summarize(all, f, teamTarget, cap || null);
    if (totals.win_rate.reason_null) missing.win_rate = totals.win_rate.reason_null;
    if (totals.lead_sla.value === null) missing.lead_sla = "Chưa có dữ liệu: không có lead đến hạn nhận trong kỳ";
    if (totals.response_median_minutes === null) missing.response_median = "Chưa có dữ liệu: chưa có lead được chia trong kỳ đã liên hệ";
    if (teamTarget.reason_null) missing.target = teamTarget.reason_null;
    return sendOk(
      reply,
      {
        filters: filtersOut(f, scope),
        compare: { period: t.prevF.period, label: t.prevF.label, note: "Cùng định nghĩa, cùng timezone, cùng phạm vi người" },
        teams,
        totals,
        members: rows,
        stage_age_limit_days: t.ageDays,
        notes: KPI_NOTES,
        definitions: Object.fromEntries(["closed_revenue", "win_rate", "lead_sla", "first_attempt", "connected", "response_median", "aged", "data_quality", "lead_load"].map((k) => [k, METRIC_DEFINITIONS[k]]))
      },
      ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", definition_version: DEFINITION_VERSION, missing_reasons: missing })
    );
  });

  app.get("/api/v1/reports/team/causes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("report.self", "report.team", "report.org");
    const q = z.object({ member: z.string().max(80), metric: z.enum(CAUSE_METRICS) }).parse(req.query ?? {});
    const f = parseFilters(ctx, req.query);
    const scope = await resolveScope(ctx, { team: f.team, member: q.member });
    const t = await computeTeam(ctx, f, scope);
    const s = t.sets.get(q.member);
    if (!s) throw new DomainError("NOT_FOUND", "Không thấy người này trong phạm vi báo cáo");
    const now = ctx.nowIso();
    const oppRow = (o: OpenRow, extra: Record<string, unknown> = {}) => ({ id: o.id, code: o.code, title: `${o.name} · ${o.customer_name}`, detail: [o.stage_name, o.next_action].filter(Boolean).join(" · "), amount: o.amount, currency: o.currency, at: o.next_action_due_at, href: `/opportunities/${o.id}`, ...extra });
    const leadRow = (l: LeadPerf, extra: Record<string, unknown> = {}) => ({ id: l.id, code: l.code, title: l.full_name ?? l.code, href: `/leads/${l.id}`, ...extra });
    let rows: Record<string, unknown>[] = [];
    let summary: Record<string, unknown> = {};
    switch (q.metric) {
      case "closed_revenue": {
        const won = s.closed.filter((c) => c.outcome === "won");
        rows = won.map((c) => ({ id: c.id, code: c.code, title: `${c.name} · ${c.customer_name}`, detail: "Thắng", amount: c.amount, currency: c.currency, at: c.closed_at, href: `/opportunities/${c.id}` }));
        summary = { value: revenueOf(s.closed, f.currency).value, count: won.length };
        break;
      }
      case "win_rate":
        rows = s.closed.map((c) => ({ id: c.id, code: c.code, title: `${c.name} · ${c.customer_name}`, detail: c.outcome === "won" ? "Thắng" : `Mất${c.reason_code ? ` (${c.reason_code})` : ""}`, outcome: c.outcome, amount: c.amount, currency: c.currency, at: c.closed_at, href: `/opportunities/${c.id}` }));
        summary = { ...winRateOf(s.closed) };
        break;
      case "lead_sla":
        rows = s.slaDue.map((l) => leadRow(l, { detail: l.accepted_at && l.accepted_at <= l.accept_due_at! ? "Nhận đúng hạn" : l.accepted_at ? "Nhận trễ hạn" : "Chưa nhận, đã quá hạn", met: Boolean(l.accepted_at && l.accepted_at <= l.accept_due_at!), due_at: l.accept_due_at, done_at: l.accepted_at, at: l.accept_due_at }));
        summary = { ...R(s.slaMet.length, s.slaDue.length) };
        break;
      case "first_attempt":
        rows = s.attemptDue.map((l) => leadRow(l, { detail: l.first_attempt_at && l.first_attempt_at <= l.first_attempt_due_at! ? "Liên hệ đầu đúng hạn" : l.first_attempt_at ? "Liên hệ đầu trễ hạn" : "Chưa liên hệ, đã quá hạn", met: Boolean(l.first_attempt_at && l.first_attempt_at <= l.first_attempt_due_at!), due_at: l.first_attempt_due_at, done_at: l.first_attempt_at, at: l.first_attempt_due_at }));
        summary = { ...R(s.attemptMet.length, s.attemptDue.length) };
        break;
      case "connected":
        rows = s.attempted.map((l) => leadRow(l, { detail: l.first_connected_at ? "Đã kết nối" : "Mới có nỗ lực liên hệ, chưa kết nối", met: Boolean(l.first_connected_at), at: l.first_attempt_at, done_at: l.first_connected_at }));
        summary = { ...R(s.connected.length, s.attempted.length) };
        break;
      case "response_time":
        rows = s.responded.map((r) => leadRow(r.lead, { detail: `${r.minutes} phút làm việc từ lúc chia tới liên hệ đầu`, minutes: r.minutes, at: r.lead.assigned_at, done_at: r.lead.first_attempt_at }));
        summary = { median_minutes: median(s.responded.map((r) => r.minutes)), count: s.responded.length, awaiting_first_attempt: s.awaitingAttempt.length };
        break;
      case "aged":
        rows = s.aged.map((o) => oppRow(o, { detail: `${o.stage_name} từ ${o.stage_entered_at.slice(0, 10)} (quá ${t.ageDays} ngày)`, at: o.stage_entered_at }));
        summary = { count: s.aged.length, limit_days: t.ageDays };
        break;
      case "missing_next_step":
        rows = s.missingNext.map((o) => oppRow(o, { detail: `${o.stage_name} · Thiếu bước tiếp có hạn` }));
        summary = { count: s.missingNext.length };
        break;
      case "missing_decision_maker":
        rows = s.missingDm.map((o) => oppRow(o, { detail: `${o.stage_name} · Chưa có người quyết định và chưa ghi rõ chưa xác định` }));
        summary = { count: s.missingDm.length };
        break;
      case "lead_load":
        rows = s.openLeads.map((l) => leadRow(l, { detail: `Trạng thái ${l.status}`, at: l.assigned_at }));
        summary = { open: s.openLeads.length, capacity: Number(t.allMembers.find((m) => m.id === q.member)?.lead_capacity ?? 0) || null };
        break;
      case "support":
        rows = supportItems(s, now).map((x) => ({ id: x.key, code: x.label.split(" ")[0], title: x.label, href: x.href }));
        summary = { count: rows.length };
        break;
    }
    const people = await membersLite(ctx, [q.member]);
    return sendOk(reply, { member: lite(people, q.member), metric: q.metric, label: METRIC_DEFINITIONS[q.metric === "response_time" ? "response_median" : q.metric === "missing_next_step" || q.metric === "missing_decision_maker" ? "data_quality" : q.metric]?.label ?? "Cần hỗ trợ", definition: METRIC_DEFINITIONS[q.metric === "response_time" ? "response_median" : q.metric === "missing_next_step" || q.metric === "missing_decision_maker" ? "data_quality" : q.metric]?.formula ?? "Việc cần trưởng nhóm hỗ trợ: báo giá chờ duyệt, bước tiếp quá hạn, lead nhận trễ, thiếu người quyết định.", filters: filtersOut(f, scope), summary, rows, notes: KPI_NOTES }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", definition_version: DEFINITION_VERSION }));
  });
}

// ================================================================== M28 Nguồn lead và đóng góp marketing

type Model = "first" | "last";

interface Touch { campaign_id: string | null; utm: Record<string, string>; utm_norm: Record<string, string>; at: string | null; origin: "touchpoint" | "lead_field" | "lead_source" }

interface SrcKey { key: string; label: string; channel: string | null; campaign_id: string | null; kind: "campaign" | "utm" | "source" | "unknown" }

const DIRECT = new Set(["", "direct", "(direct)", "none", "(none)", "not-set", "(not-set)", "(not set)"]);
const UNKNOWN: SrcKey = { key: "unknown", label: "Chưa xác định", channel: null, campaign_id: null, kind: "unknown" };

function normUtm(v: unknown): string {
  return fold(String(v ?? "")).trim().replace(/\s+/g, "-");
}

function keyOfTouch(t: Touch | null, campaigns: Map<string, any>): SrcKey {
  if (!t) return UNKNOWN;
  if (t.campaign_id && campaigns.has(t.campaign_id)) {
    const c = campaigns.get(t.campaign_id);
    return { key: `cmp:${c.id}`, label: c.name, channel: c.channel, campaign_id: c.id, kind: "campaign" };
  }
  const src = normUtm(t.utm_norm?.utm_source ?? t.utm?.utm_source);
  if (!DIRECT.has(src)) {
    const med = normUtm(t.utm_norm?.utm_medium ?? t.utm?.utm_medium) || "(none)";
    return { key: `utm:${src}/${med}`, label: `${src} / ${med}`, channel: null, campaign_id: null, kind: "utm" };
  }
  return UNKNOWN;
}

export async function computeMarketing(ctx: Ctx, f: ReportFilters) {
  const campaigns = new Map((await ctx.q<any>("SELECT id, code, name, channel, source_system, utm_campaign, started_on, ended_on FROM campaigns")).map((c) => [c.id, { ...c, started_on: c.started_on ? iso(c.started_on)!.slice(0, 10) : null, ended_on: c.ended_on ? iso(c.ended_on)!.slice(0, 10) : null }]));
  // Lead tạo trong kỳ (không test, không bị hợp nhất). Hợp lệ = có phương thức liên hệ.
  const periodLeads = await ctx.q<any>("SELECT l.id, l.code, l.full_name, l.status, l.source, l.created_at, l.received_at, l.qualified_at, l.utm, l.utm_norm, l.campaign_id, l.first_touch, l.last_touch, l.converted_opportunity_id FROM leads l WHERE l.is_test = false AND l.merged_into_id IS NULL AND l.status <> 'merged' AND l.created_at >= $1 AND l.created_at < $2 ORDER BY l.created_at, l.code", [f.from, f.to]);
  const closed = await loadClosed(ctx, f, null, { all: true });
  const won = closed.filter((c) => c.outcome === "won");
  const cash = await loadCash(ctx, f, null, { all: true });
  // Lead gốc của cơ hội thắng / có tiền thu (có thể tạo ở kỳ khác)
  const oppIds = [...new Set([...won.map((w) => w.id), ...cash.rows.map((c) => c.opportunity_id)])];
  const oppLead = new Map<string, string>();
  if (oppIds.length) {
    for (const o of await ctx.q<any>("SELECT id, source_lead_id FROM opportunities WHERE id = ANY($1)", [oppIds])) if (o.source_lead_id) oppLead.set(o.id, o.source_lead_id);
    for (const l of await ctx.q<any>("SELECT id, converted_opportunity_id FROM leads WHERE converted_opportunity_id = ANY($1) AND is_test = false", [oppIds])) if (!oppLead.has(l.converted_opportunity_id)) oppLead.set(l.converted_opportunity_id, l.id);
  }
  const extraIds = [...new Set([...oppLead.values()].filter((id) => !periodLeads.some((l) => l.id === id)))];
  const extraLeads = extraIds.length ? await ctx.q<any>("SELECT l.id, l.code, l.full_name, l.status, l.source, l.created_at, l.received_at, l.qualified_at, l.utm, l.utm_norm, l.campaign_id, l.first_touch, l.last_touch, l.converted_opportunity_id, l.is_test FROM leads l WHERE l.id = ANY($1)", [extraIds]) : [];
  const allLeads = [...periodLeads, ...extraLeads.filter((l) => !l.is_test)];
  const tps = allLeads.length ? await ctx.q<any>("SELECT lead_id, campaign_id, utm, utm_norm, occurred_at FROM touchpoints WHERE lead_id = ANY($1) ORDER BY occurred_at, id", [allLeads.map((l) => l.id)]) : [];
  const touches = new Map<string, { first: SrcKey; last: SrcKey; firstTouch: Touch | null; lastTouch: Touch | null }>();
  for (const l of allLeads) {
    const created = iso(l.created_at)!;
    const recv = iso(l.received_at) ?? created;
    const cut = recv > created ? recv : created;
    const before = tps.filter((t) => t.lead_id === l.id && iso(t.occurred_at)! <= cut).map((t): Touch => ({ campaign_id: t.campaign_id, utm: t.utm ?? {}, utm_norm: t.utm_norm ?? {}, at: iso(t.occurred_at), origin: "touchpoint" }));
    const fromField = (j: any): Touch | null => (j && (j.campaign_id || j.source) ? { campaign_id: j.campaign_id ?? null, utm: { utm_source: j.source ?? "", utm_medium: j.medium ?? "" }, utm_norm: { utm_source: normUtm(j.source), utm_medium: normUtm(j.medium) }, at: j.at ?? null, origin: "lead_field" } : null);
    let ft: Touch | null = before[0] ?? fromField(l.first_touch);
    let lt: Touch | null = before[before.length - 1] ?? fromField(l.last_touch);
    if (!ft && !lt && l.campaign_id) ft = lt = { campaign_id: l.campaign_id, utm: l.utm ?? {}, utm_norm: l.utm_norm ?? {}, at: created, origin: "lead_field" };
    let first = keyOfTouch(ft, campaigns);
    let last = keyOfTouch(lt, campaigns);
    // Không có điểm chạm số: nguồn ngoại tuyến ghi khi nhập lead (giới thiệu, sự kiện, đối tác) giữ nguyên; còn lại Chưa xác định
    if (!ft && !lt && ["referral", "event", "affiliate"].includes(l.source)) {
      const k: SrcKey = { key: `src:${l.source}`, label: SOURCE_LABELS[l.source] ?? l.source, channel: l.source, campaign_id: null, kind: "source" };
      first = k;
      last = k;
    }
    touches.set(l.id, { first, last, firstTouch: ft, lastTouch: lt });
  }
  // Cơ hội tạo từ lead trong kỳ
  const pIds = periodLeads.map((l) => l.id);
  const oppsFromLeads = new Map<string, Set<string>>();
  if (pIds.length) {
    for (const o of await ctx.q<any>("SELECT id, source_lead_id FROM opportunities WHERE source_lead_id = ANY($1) AND is_test = false", [pIds])) (oppsFromLeads.get(o.source_lead_id) ?? oppsFromLeads.set(o.source_lead_id, new Set()).get(o.source_lead_id)!).add(o.id);
    for (const l of periodLeads) if (l.converted_opportunity_id) (oppsFromLeads.get(l.id) ?? oppsFromLeads.set(l.id, new Set()).get(l.id)!).add(l.converted_opportunity_id);
  }
  // Chi phí: theo tháng; tuần không chia (không phân bổ tuỳ ý). Thiếu chi phí → null, không coi là 0.
  const months = monthsOf(f);
  const ads = (await ctx.q<any>("SELECT status, last_sync_at FROM integrations WHERE key = 'ads' LIMIT 1"))[0] ?? null;
  const adsReady = !ads || ads.status === "connected" || ads.status === "error";
  const costs = months ? await ctx.q<any>("SELECT campaign_id, period, amount::text AS amount, currency, synced_at, source_system FROM marketing_costs WHERE period = ANY($1) AND currency = $2", [months, f.currency]) : [];
  const monthEnd = (m: string) => `${addDays(`${m}-01`, 32).slice(0, 7)}-01`;
  const costOf = (campaignId: string) => {
    if (!adsReady) return { value: null as string | null, status: "not_connected", reason: "Kết nối Ads chưa sẵn sàng: chưa có chi phí đồng bộ", months: [] as string[], synced_at: null as string | null };
    if (!months) return { value: null, status: "missing", reason: "Chi phí đồng bộ theo tháng, không chia cho tuần", months: [], synced_at: null };
    const c = campaigns.get(campaignId);
    const required = months.filter((m) => `${m}-01` <= f.today && (!c?.started_on || c.started_on < monthEnd(m)) && (!c?.ended_on || c.ended_on >= `${m}-01`));
    const rows = costs.filter((x) => x.campaign_id === campaignId);
    const have = new Set(rows.map((r) => r.period));
    const lacking = required.filter((m) => !have.has(m));
    if (!rows.length) return { value: null, status: "missing", reason: "Chưa đủ dữ liệu: chưa đồng bộ chi phí chiến dịch này trong kỳ (không coi là 0)", months: lacking, synced_at: null };
    if (lacking.length) return { value: null, status: "partial", reason: `Chưa đủ dữ liệu: thiếu chi phí tháng ${lacking.join(", ")}`, months: lacking, synced_at: null };
    const last = rows.map((r) => iso(r.synced_at)!).sort().at(-1) ?? null;
    return { value: dstr(rows.reduce((a, r) => a.plus(D(r.amount)), D(0))), status: "synced", reason: null, months: [], synced_at: last };
  };

  const buildModel = (model: Model) => {
    type Row = { src: SrcKey; leads: string[]; valid: string[]; qualified: string[]; opps: Set<string>; won: ClosedRow[]; cash: typeof cash.rows };
    const map = new Map<string, Row>();
    const get = (k: SrcKey) => map.get(k.key) ?? map.set(k.key, { src: k, leads: [], valid: [], qualified: [], opps: new Set(), won: [], cash: [] }).get(k.key)!;
    for (const l of periodLeads) {
      const k = touches.get(l.id)![model];
      const r = get(k);
      r.leads.push(l.id);
      if (l.status !== "needs_info") {
        r.valid.push(l.id);
        if (l.qualified_at || ["qualified", "converted"].includes(l.status)) r.qualified.push(l.id);
        for (const o of oppsFromLeads.get(l.id) ?? []) r.opps.add(o);
      }
    }
    for (const w of won) {
      const lid = oppLead.get(w.id);
      get(lid && touches.has(lid) ? touches.get(lid)![model] : UNKNOWN).won.push(w);
    }
    for (const c of cash.rows) {
      const lid = oppLead.get(c.opportunity_id);
      get(lid && touches.has(lid) ? touches.get(lid)![model] : UNKNOWN).cash.push(c);
    }
    // Chiến dịch có chi phí trong kỳ nhưng chưa có lead vẫn hiện (CPL = Chưa có lead hợp lệ)
    for (const c of costs) if (campaigns.has(c.campaign_id)) get(keyOfTouch({ campaign_id: c.campaign_id, utm: {}, utm_norm: {}, at: null, origin: "touchpoint" }, campaigns));
    const rows = [...map.values()].map((r) => {
      const rev = revenueOf(r.won, f.currency);
      const cashSum = cash.value === null ? null : dstr(r.cash.reduce((a, c) => a.plus(D(c.delta)), D(0)));
      const cost = r.src.kind === "campaign" ? costOf(r.src.campaign_id!) : { value: null, status: r.src.kind === "unknown" ? "not_applicable" : "missing", reason: r.src.kind === "unknown" ? "Không áp dụng: chưa xác định nguồn" : "Chưa đủ dữ liệu: nguồn này không có chi phí đồng bộ (không coi là 0)", months: [], synced_at: null };
      const cpl = cost.value === null ? { value: null, reason: cost.reason } : r.valid.length === 0 ? { value: null, reason: "Chưa có lead hợp lệ trong kỳ" } : { value: moneyRatio(cost.value, r.valid.length), reason: null };
      const c = r.src.campaign_id ? campaigns.get(r.src.campaign_id) : null;
      return {
        key: r.src.key, label: r.src.label, kind: r.src.kind, channel: r.src.channel, campaign_id: r.src.campaign_id, campaign_code: c?.code ?? null, utm_campaign: c?.utm_campaign ?? null,
        leads: r.leads.length, valid_leads: r.valid.length, qualified: r.qualified.length, opportunities: r.opps.size,
        won_count: rev.count, closed_revenue: rev.value, cash_collected: cashSum,
        cost: cost.value, cost_status: cost.status, cost_reason: cost.reason, cost_synced_at: cost.synced_at, cpl: cpl.value, cpl_reason: cpl.reason,
        _ids: { leads: r.leads, won: r.won, cash: r.cash }
      };
    });
    rows.sort((a, b) => (a.kind === "unknown" ? 1 : 0) - (b.kind === "unknown" ? 1 : 0) || b.valid_leads - a.valid_leads || Number(b.closed_revenue) - Number(a.closed_revenue) || a.label.localeCompare(b.label));
    const unknown = rows.find((r) => r.kind === "unknown");
    const totalRev = revenueOf(won, f.currency).value;
    return {
      rows,
      attributed_revenue: dstr(D(totalRev).minus(D(unknown?.closed_revenue ?? "0"))),
      unattributed_revenue: unknown?.closed_revenue ?? "0",
      attributed_cash: cash.value === null ? null : dstr(D(cash.value).minus(D(unknown?.cash_collected ?? "0"))),
      unattributed_cash: cash.value === null ? null : unknown?.cash_collected ?? "0"
    };
  };
  const first = buildModel("first");
  const last = buildModel("last");
  const validLeads = periodLeads.filter((l) => l.status !== "needs_info").length;
  // CPL tổng: chỉ khi mọi nguồn có lead hợp lệ (trừ Chưa xác định) đều có chi phí đồng bộ đầy đủ
  const lackingCost = first.rows.filter((r) => r.kind !== "unknown" && r.valid_leads > 0 && r.cost_status !== "synced");
  const synced = first.rows.filter((r) => r.cost_status === "synced");
  const costTotal = synced.length ? dstr(synced.reduce((a, r) => a.plus(D(r.cost!)), D(0))) : null;
  const paidLeads = first.rows.filter((r) => r.kind !== "unknown").reduce((a, r) => a + r.valid_leads, 0);
  const cplTotal = costTotal === null ? { value: null, reason: "Chưa đủ dữ liệu: chưa có chi phí đồng bộ trong kỳ (không coi là 0)" } : lackingCost.length ? { value: null, reason: `Chưa đủ dữ liệu: thiếu chi phí của ${lackingCost.map((r) => r.label).join(", ")}` } : paidLeads === 0 ? { value: null, reason: "Chưa có lead hợp lệ từ nguồn có chi phí" } : { value: moneyRatio(costTotal, paidLeads), reason: null };
  const pol = (ctx.tenant.settings as Record<string, any>).cac_policy;
  const cac = pol?.approved_at && pol?.new_customer_definition && pol?.window_days ? { value: null as string | null, reason: "Chính sách CAC đã duyệt nhưng chưa có dữ liệu khách mua mới theo cửa sổ attribution" } : { value: null as string | null, reason: "Chưa đủ dữ liệu: định nghĩa khách mua mới, chi phí và cửa sổ attribution chưa được duyệt" };
  // UTM gốc và chuẩn hoá (lead hợp lệ trong kỳ)
  const utmMap = new Map<string, { norm: { source: string; medium: string; campaign: string }; leads: number; raw: Set<string> }>();
  for (const l of periodLeads.filter((x) => x.status !== "needs_info")) {
    const u = l.utm ?? {};
    const n = { source: normUtm(l.utm_norm?.utm_source ?? u.utm_source), medium: normUtm(l.utm_norm?.utm_medium ?? u.utm_medium), campaign: normUtm(l.utm_norm?.utm_campaign ?? u.utm_campaign) };
    const k = `${n.source}|${n.medium}|${n.campaign}`;
    const e = utmMap.get(k) ?? utmMap.set(k, { norm: n, leads: 0, raw: new Set() }).get(k)!;
    e.leads++;
    if (Object.keys(u).length) e.raw.add(JSON.stringify(u));
  }
  const utm = [...utmMap.values()].map((e) => ({ normalized: e.norm, has_utm: Boolean(e.norm.source || e.norm.medium || e.norm.campaign), leads: e.leads, raw_variants: [...e.raw].map((r) => JSON.parse(r)) })).sort((a, b) => b.leads - a.leads);
  return { periodLeads, validLeads, first, last, closed, won, cash, costTotal, cplTotal, cac, utm, adsReady, ads };
}

/** Bỏ danh sách id nội bộ trước khi trả về (chi tiết chỉ qua endpoint giao dịch nguồn). */
function publicRow<T extends { _ids: unknown }>(r: T): Omit<T, "_ids"> {
  const { _ids: _hidden, ...rest } = r;
  return rest;
}

export async function registerMarketing(app: FastifyInstance) {
  app.get("/api/v1/reports/marketing", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.marketing");
    const f = parseFilters(ctx, req.query);
    const m = await computeMarketing(ctx, f);
    const totalRev = revenueOf(m.won, f.currency);
    const warnings: string[] = [];
    if (!m.adsReady) warnings.push("Kết nối Ads chưa sẵn sàng: chi phí hiển thị Chưa kết nối");
    if (m.ads?.status === "error") warnings.push("Kết nối Ads đang lỗi: chi phí chỉ tới lần đồng bộ cuối");
    if (m.cash.reason_null) warnings.push(m.cash.reason_null);
    const missing: Record<string, string> = {};
    if (m.cplTotal.reason) missing.cpl = m.cplTotal.reason;
    if (m.cac.reason) missing.cac = m.cac.reason;
    return sendOk(
      reply,
      {
        filters: filtersOut(f, null),
        scope_note: "Số tổng hợp theo quyền xem báo cáo marketing (toàn doanh nghiệp). Chi tiết bản ghi chỉ hiện tên và liên kết khi bạn có quyền đọc bản ghi đó. Không gồm nội dung hội thoại.",
        totals: {
          leads: m.periodLeads.length,
          valid_leads: m.validLeads,
          invalid_leads: m.periodLeads.length - m.validLeads,
          closed_revenue: totalRev.value,
          won_count: totalRev.count,
          cash_collected: m.cash.value,
          cash_reason: m.cash.reason_null,
          cost_total: m.costTotal,
          cpl: m.cplTotal.value,
          cpl_reason: m.cplTotal.reason,
          cac: m.cac.value,
          cac_reason: m.cac.reason,
          currency: f.currency
        },
        models: {
          first: { label: "Nguồn đầu tiên (first-touch)", attributed_revenue: m.first.attributed_revenue, unattributed_revenue: m.first.unattributed_revenue, attributed_cash: m.first.attributed_cash, unattributed_cash: m.first.unattributed_cash, rows: m.first.rows.map(publicRow) },
          last: { label: "Nguồn cuối trước khi tạo lead (last-touch)", attributed_revenue: m.last.attributed_revenue, unattributed_revenue: m.last.unattributed_revenue, attributed_cash: m.last.attributed_cash, unattributed_cash: m.last.unattributed_cash, rows: m.last.rows.map(publicRow) }
        },
        utm: m.utm,
        connector: { ads: m.ads ? { status: m.ads.status, last_sync_at: iso(m.ads.last_sync_at) } : null, finance: m.cash.connector },
        notes: ["Không cộng doanh số của first-touch với last-touch: đây là hai góc nhìn riêng.", "Thiếu chi phí không được hiểu là chi phí bằng 0.", "Direct hoặc mất nguồn giữ ở Chưa xác định, không phân bổ tuỳ ý."],
        definitions: Object.fromEntries(["valid_leads", "cpl", "cac", "attribution", "closed_revenue", "cash_collected"].map((k) => [k, METRIC_DEFINITIONS[k]]))
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: m.ads?.status === "error" ? "stale" : "fresh", completeness: m.cplTotal.value === null ? "partial" : "complete", definition_version: DEFINITION_VERSION, warnings, missing_reasons: missing })
    );
  });

  const zTx = z.object({ source: z.string().min(1).max(160), model: z.enum(["first", "last"]).default("first"), type: z.enum(["leads", "revenue", "cash"]).default("revenue"), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() });

  app.get("/api/v1/reports/marketing/transactions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.marketing");
    const q = zTx.parse(req.query ?? {});
    const f = parseFilters(ctx, req.query);
    const m = await computeMarketing(ctx, f);
    const model = q.model === "first" ? m.first : m.last;
    const row = model.rows.find((r) => r.key === q.source);
    if (!row) throw new DomainError("NOT_FOUND", "Không thấy nguồn này trong kỳ đang chọn");
    let rows: Record<string, unknown>[] = [];
    let total: Record<string, unknown> = {};
    if (q.type === "leads") {
      const ids = row._ids.leads;
      const vp: unknown[] = [ids];
      const visible = new Set((await ctx.q<{ id: string }>(`SELECT l.id FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", vp)}`, vp)).map((r) => r.id));
      rows = m.periodLeads.filter((l) => ids.includes(l.id)).map((l) => ({ id: l.id, code: l.code, name: visible.has(l.id) ? l.full_name : null, hidden: !visible.has(l.id), status: l.status, valid: l.status !== "needs_info", qualified: Boolean(l.qualified_at || ["qualified", "converted"].includes(l.status)), at: iso(l.created_at), utm: l.utm ?? {}, utm_norm: l.utm_norm ?? {}, href: visible.has(l.id) ? `/leads/${l.id}` : null }));
      total = { leads: row.leads, valid_leads: row.valid_leads, qualified: row.qualified };
    } else if (q.type === "revenue") {
      const ids = row._ids.won.map((w) => w.id);
      const vp: unknown[] = [ids];
      const visible = new Set(ids.length ? (await ctx.q<{ id: string }>(`SELECT o.id FROM opportunities o WHERE o.id = ANY($1) AND ${opportunityVisibilitySql(ctx, "o", vp)}`, vp)).map((r) => r.id) : []);
      rows = row._ids.won.map((w) => ({ id: w.id, code: w.code, name: w.name, customer_name: visible.has(w.id) ? w.customer_name : null, hidden: !visible.has(w.id), at: w.closed_at, local_date: w.closed_local_date, amount: w.amount, currency: w.currency, counted: w.currency === f.currency && w.amount !== null, href: visible.has(w.id) ? `/opportunities/${w.id}` : null }));
      total = { closed_revenue: row.closed_revenue, won_count: row.won_count, currency: f.currency };
    } else {
      const ids = [...new Set(row._ids.cash.map((c) => c.opportunity_id))];
      const vp: unknown[] = [ids];
      const visible = new Set(ids.length ? (await ctx.q<{ id: string }>(`SELECT o.id FROM opportunities o WHERE o.id = ANY($1) AND ${opportunityVisibilitySql(ctx, "o", vp)}`, vp)).map((r) => r.id) : []);
      rows = row._ids.cash.map((c) => ({ id: c.ledger_id, event_id: c.event_id, code: c.opportunity_code, customer_name: visible.has(c.opportunity_id) ? c.customer_name : null, hidden: !visible.has(c.opportunity_id), kind: c.kind, at: c.occurred_at, local_date: c.occurred_local_date, amount: c.delta, currency: c.currency, href: visible.has(c.opportunity_id) ? `/opportunities/${c.opportunity_id}` : null }));
      total = { cash_collected: row.cash_collected, count: rows.length, currency: f.currency, reason_null: m.cash.reason_null };
    }
    const pg = pageOf(rows, q.cursor, q.limit ?? 100, scopeKey(ctx, f, `mkt:${q.source}:${q.model}:${q.type}`));
    return sendOk(reply, { source: publicRow(row), model: q.model, type: q.type, filters: filtersOut(f, null), total, rows: pg.items }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: DEFINITION_VERSION }), { page: pg.page });
  });
}

export async function register(app: FastifyInstance) {
  await registerCatalog(app);
  await registerTeam(app);
  await registerMarketing(app);
}
