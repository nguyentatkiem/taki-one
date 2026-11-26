/**
 * G6 · M03 Bàn làm việc của tôi + M33 Mobile bàn làm việc: GET /api/v1/workspace
 * CHỈ bản ghi được giao cho tôi, tôi trực hàng chờ hoặc được chia sẻ cho tôi/đội tôi (thu hẹp thêm trên quyền của access.ts).
 * Nhận lead gọi POST /api/v1/leads/:id/accept của G1 (compare-and-swap) từ giao diện; trang này chỉ đọc.
 * Hoàn thành một việc không tự đánh dấu cơ hội thắng (không có thao tác ghi ở đây).
 */
import type { FastifyInstance } from "fastify";
import { addDays, D, dstr, localParts, localToUtc, periodBounds, slaState } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { lite, membersLite } from "../../lib/common";
import { activityVisibilitySql, leadVisibilitySql } from "../../lib/access";
import { DEFINITION_VERSION, loadClosed, loadLeads, loadOpen, loadOverdueActivities, loadPendingApprovals, loadTargets, mineOrSharedLead, mineOrSharedOpp, pushParam, revenueOf, targetFor, type ReportScope } from "./g6-common";

type Tone = "danger" | "warning" | "info" | "success" | "neutral";

/** HH:MM theo timezone. */
function hm(at: string, tz: string): string {
  const p = localParts(at, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

interface WorkItem {
  key: string;
  type: "lead" | "opportunity" | "activity" | "appointment" | "follow_up" | "queue";
  id: string;
  code: string | null;
  title: string;
  subtitle: string;
  due_at: string | null;
  tone: Tone;
  badge: string;
  action: { kind: "accept" | "open"; label: string; href: string; lead_id?: string; expected_version?: number };
  rank: number;
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/workspace", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("lead.accept", "activity.use", "handoff.receive");
    const now = ctx.nowIso();
    const tz = ctx.member.timezone || ctx.tenant.timezone || "Asia/Ho_Chi_Minh";
    const today = localParts(ctx.now(), tz).date;
    const dayStart = new Date(localToUtc(today, "00:00", tz)).toISOString();
    const dayEnd = new Date(localToUtc(addDays(today, 1), "00:00", tz)).toISOString();
    const weekAhead = new Date(localToUtc(addDays(today, 8), "00:00", tz)).toISOString();
    const self: ReportScope = { level: "self", memberIds: [ctx.member.id], teamIds: null, team: null, member: ctx.member.id };

    // Lead mới cần nhận (được chia cho tôi, chưa nhận) + lead hàng chờ tôi trực
    const toAccept = ctx.has("lead.accept") ? await loadLeads(ctx, (p) => `l.owner_id = ${pushParam(p, ctx.member.id)} AND l.status = 'assigned' AND l.accepted_at IS NULL`) : [];
    const queued = ctx.has("lead.read") ? await loadLeads(ctx, (p) => `l.duty_member_id = ${pushParam(p, ctx.member.id)} AND l.owner_id IS NULL AND l.status IN ('new','needs_info')`) : [];
    // Nhắc follow-up của lead (bước tiếp đến hạn hôm nay hoặc đã quá)
    const leadFollow = ctx.has("lead.read") ? await loadLeads(ctx, (p) => `${mineOrSharedLead(ctx, "l", p)} AND l.status IN ('assigned','verifying','qualified','nurturing') AND l.accepted_at IS NOT NULL AND l.next_action_due_at IS NOT NULL AND l.next_action_due_at < ${pushParam(p, dayEnd)}`) : [];

    // Cơ hội của tôi (được giao hoặc chia sẻ)
    const myOpps = ctx.has("opportunity.read") ? await loadOpen(ctx, null, { extraWhere: (p) => mineOrSharedOpp(ctx, "o", p) }) : [];
    const oppDue = myOpps.filter((o) => !o.next_action || !o.next_action_due_at || o.next_action_due_at < dayEnd);
    const approvals = ctx.has("opportunity.read") ? await loadPendingApprovals(ctx, null, { mineOrShared: true }) : [];

    // Hoạt động của tôi (chủ trì hoặc tham gia)
    const ap: unknown[] = [];
    const me = pushParam(ap, ctx.member.id);
    const vis = activityVisibilitySql(ctx, "a", ap);
    const acts = ctx.has("activity.use")
      ? await ctx.q<any>(
          `SELECT a.id, a.kind, a.subject, a.status, a.owner_id, a.participant_ids, a.start_at, a.end_at, a.due_at, a.done_at, a.location, a.next_step, a.next_step_due_at, a.workspace_sync_state,
             a.opportunity_id, o.code AS opportunity_code, a.lead_id, l.code AS lead_code, a.customer_id, cu.display_name AS customer_name, a.version
           FROM activities a
           LEFT JOIN opportunities o ON o.id = a.opportunity_id
           LEFT JOIN leads l ON l.id = a.lead_id
           LEFT JOIN customers cu ON cu.id = a.customer_id
           WHERE (a.owner_id = ${me} OR ${me} = ANY(a.participant_ids)) AND a.status <> 'cancelled' AND ${vis}
             AND (
               (a.status = 'planned' AND COALESCE(a.due_at, a.start_at) < ${pushParam(ap, weekAhead)})
               OR (a.status = 'done' AND a.done_at >= ${pushParam(ap, dayStart)})
               OR (a.status = 'done' AND a.next_step IS NOT NULL AND a.next_step_due_at >= ${pushParam(ap, dayStart)} AND a.next_step_due_at < ${pushParam(ap, dayEnd)})
             )
           ORDER BY COALESCE(a.start_at, a.due_at)`,
          ap
        )
      : [];
    const A = acts.map((a) => ({ ...a, start_at: iso(a.start_at), end_at: iso(a.end_at), due_at: iso(a.due_at), done_at: iso(a.done_at), next_step_due_at: iso(a.next_step_due_at), when: iso(a.start_at ?? a.due_at) }));
    const isAppt = (a: any) => (a.kind === "meeting" || a.kind === "call") && a.start_at;
    const apptToday = A.filter((a) => isAppt(a) && a.start_at >= dayStart && a.start_at < dayEnd);
    const upcoming = A.filter((a) => isAppt(a) && a.status === "planned" && a.start_at >= now).slice(0, 5);
    const overdueTasks = ctx.has("activity.use") ? await loadOverdueActivities(ctx, self, { mineOnly: true }) : [];
    const dueToday = A.filter((a) => a.status === "planned" && a.owner_id === ctx.member.id && a.when && a.when >= now && a.when < dayEnd);
    const doneToday = A.filter((a) => a.status === "done" && a.owner_id === ctx.member.id && a.done_at && a.done_at >= dayStart && a.done_at < dayEnd);
    const actFollow = A.filter((a) => a.status === "done" && a.next_step && a.next_step_due_at && a.next_step_due_at >= dayStart && a.next_step_due_at < dayEnd);

    // Hàng đợi ưu tiên: quá hạn → lead theo SLA → bước tiếp cơ hội → lịch hẹn → nhắc follow-up
    const items: WorkItem[] = [];
    for (const t of overdueTasks) items.push({ key: `act:${t.id}`, type: "activity", id: t.id, code: t.opportunity_code ?? t.lead_code, title: t.subject, subtitle: [t.customer_name, "Quá hạn"].filter(Boolean).join(" · "), due_at: t.due_at, tone: "danger", badge: "Quá hạn", action: { kind: "open", label: "Mở việc", href: t.opportunity_id ? `/opportunities/${t.opportunity_id}` : t.lead_id ? `/leads/${t.lead_id}` : "/activities" }, rank: 0 });
    for (const l of toAccept) {
      const st = slaState(l.accept_due_at, null, now, l.assigned_at);
      items.push({ key: `lead:${l.id}`, type: "lead", id: l.id, code: l.code, title: [l.code, l.full_name].filter(Boolean).join(" · "), subtitle: [l.org_name, l.accept_due_at ? `Nhận trước ${hm(l.accept_due_at, tz)}` : null, l.source === "event" ? "Lead sự kiện" : null].filter(Boolean).join(" · "), due_at: l.accept_due_at, tone: st === "breached" ? "danger" : st === "at_risk" ? "warning" : "info", badge: st === "breached" ? "Quá hạn nhận" : "Nhận lead", action: { kind: "accept", label: "Nhận lead", href: `/leads/${l.id}`, lead_id: l.id, expected_version: l.version }, rank: st === "breached" ? 1 : 2 });
    }
    for (const l of queued) items.push({ key: `queue:${l.id}`, type: "queue", id: l.id, code: l.code, title: [l.code, l.full_name].filter(Boolean).join(" · "), subtitle: l.queue_reason ?? "Lead hàng chờ bạn trực", due_at: l.received_at, tone: "warning", badge: "Hàng chờ", action: { kind: "open", label: "Chia lead", href: `/leads/${l.id}` }, rank: 3 });
    const oppWithOverdueTask = new Set(overdueTasks.map((t) => t.opportunity_id).filter(Boolean));
    for (const o of oppDue) {
      const overdue = o.risks.some((r) => r.key === "next_action_overdue");
      // Việc quá hạn của chính cơ hội đã đứng đầu hàng đợi: không lặp thêm một dòng "quá hạn bước tiếp"
      if (overdue && oppWithOverdueTask.has(o.id)) continue;
      const missing = o.risks.some((r) => r.key === "no_next_action");
      items.push({ key: `opp:${o.id}`, type: "opportunity", id: o.id, code: o.code, title: `${o.code} · ${o.customer_name}`, subtitle: [o.next_action ?? "Thiếu bước tiếp có hạn", overdue ? "Quá hạn" : o.next_action_due_at ? `Hạn ${hm(o.next_action_due_at, tz)}` : null].filter(Boolean).join(" · "), due_at: o.next_action_due_at, tone: overdue ? "danger" : missing ? "warning" : "info", badge: overdue ? "Quá hạn" : missing ? "Thiếu bước tiếp" : "Đến hạn", action: { kind: "open", label: "Xem cơ hội", href: `/opportunities/${o.id}` }, rank: overdue ? 1 : missing ? 4 : 5 });
    }
    for (const a of apptToday.filter((x) => x.status === "planned")) items.push({ key: `appt:${a.id}`, type: "appointment", id: a.id, code: a.opportunity_code ?? a.lead_code, title: `${hm(a.start_at, tz)} · ${a.customer_name ?? a.subject}`, subtitle: [a.subject, a.location].filter(Boolean).join(" · "), due_at: a.start_at, tone: a.start_at < now ? "warning" : "info", badge: "Xem lịch", action: { kind: "open", label: "Xem lịch", href: "/activities" }, rank: 6 });
    for (const a of dueToday.filter((x) => !isAppt(x))) items.push({ key: `due:${a.id}`, type: "activity", id: a.id, code: a.opportunity_code ?? a.lead_code, title: a.subject, subtitle: [a.customer_name, "Đến hạn hôm nay"].filter(Boolean).join(" · "), due_at: a.when, tone: "info", badge: "Hôm nay", action: { kind: "open", label: "Mở việc", href: a.opportunity_id ? `/opportunities/${a.opportunity_id}` : "/activities" }, rank: 6 });
    for (const l of leadFollow) items.push({ key: `lf:${l.id}`, type: "follow_up", id: l.id, code: l.code, title: `${l.code} · ${l.full_name ?? ""}`.trim(), subtitle: l.next_action ?? "Nhắc follow-up", due_at: l.next_action_due_at, tone: l.next_action_due_at && l.next_action_due_at < now ? "danger" : "info", badge: l.next_action_due_at && l.next_action_due_at < now ? "Quá hạn" : "Follow-up", action: { kind: "open", label: "Mở lead", href: `/leads/${l.id}` }, rank: l.next_action_due_at && l.next_action_due_at < now ? 2 : 7 });
    for (const a of actFollow) items.push({ key: `af:${a.id}`, type: "follow_up", id: a.id, code: a.opportunity_code ?? a.lead_code, title: a.next_step, subtitle: [a.customer_name, "Bước tiếp sau hoạt động"].filter(Boolean).join(" · "), due_at: a.next_step_due_at, tone: a.next_step_due_at < now ? "danger" : "info", badge: "Follow-up", action: { kind: "open", label: "Mở", href: a.opportunity_id ? `/opportunities/${a.opportunity_id}` : "/activities" }, rank: 7 });
    items.sort((a, b) => a.rank - b.rank || (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"));

    // Chỉ số cá nhân tháng này (chỉ số của chính tôi, không lộ số đội)
    const mb = periodBounds("month", today.slice(0, 7), tz);
    const myClosed = ctx.has("report.self") || ctx.has("report.team") || ctx.has("report.org") ? await loadClosed(ctx, { from: mb.from, to: mb.to, tz }, self) : [];
    const currency = String(ctx.setting("default_currency", "VND"));
    const rev = revenueOf(myClosed, currency);
    const tg = targetFor(await loadTargets(ctx, [today.slice(0, 7)], currency), [today.slice(0, 7)], { member: ctx.member.id });
    const myOwned = myOpps.filter((o) => o.owner_id === ctx.member.id);
    const ownedSum = myOwned.filter((o) => o.currency === currency && o.amount !== null).reduce((a, o) => a.plus(D(o.amount!)), D(0));

    // Tóm tắt đội (chỉ số đếm, không danh sách) khi có quyền báo cáo đội
    let team: { leads_unaccepted: number; overdue_tasks: number; queue: number } | null = null;
    if ((ctx.has("report.team") && ctx.ledTeamIds.length) || ctx.has("report.org")) {
      const tp: unknown[] = [];
      const lv = ctx.has("report.org") ? "TRUE" : `l.team_id = ANY(${pushParam(tp, ctx.ledTeamIds)})`;
      const lvis = leadVisibilitySql(ctx, "l", tp);
      const r = (await ctx.q<{ un: number; qu: number }>(`SELECT count(*) FILTER (WHERE l.status = 'assigned' AND l.accepted_at IS NULL)::int AS un, count(*) FILTER (WHERE l.owner_id IS NULL AND l.status IN ('new','needs_info'))::int AS qu FROM leads l WHERE l.is_test = false AND l.merged_into_id IS NULL AND ${lv} AND ${lvis}`, tp))[0];
      const op: unknown[] = [now];
      const ov = ctx.has("report.org") ? "TRUE" : `a.owner_id IN (SELECT member_id FROM team_memberships WHERE team_id = ANY(${pushParam(op, ctx.ledTeamIds)}))`;
      const avis = activityVisibilitySql(ctx, "a", op);
      const o = (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM activities a WHERE a.status = 'planned' AND COALESCE(a.due_at, a.start_at) < $1 AND ${ov} AND ${avis}`, op))[0];
      team = { leads_unaccepted: r?.un ?? 0, queue: r?.qu ?? 0, overdue_tasks: o?.n ?? 0 };
    }

    const people = await membersLite(ctx, [...myOpps.map((o) => o.owner_id)]);
    const support = approvals.map((a) => ({ id: a.id, label: `Duyệt báo giá ${a.quote_code ?? ""}${a.version_no ? ` / v${a.version_no}` : ""}`.trim(), detail: [a.customer_name, a.discount_pct ? `Giảm ${a.discount_pct}%` : null].filter(Boolean).join(" · "), href: `/approvals/${a.id}` }));
    const totalToday = doneToday.length + dueToday.length + overdueTasks.length;

    return sendOk(
      reply,
      {
        date: today,
        timezone: tz,
        stats: {
          leads_to_accept: toAccept.length,
          leads_to_accept_breached: toAccept.filter((l) => slaState(l.accept_due_at, null, now) === "breached").length,
          appointments_today: apptToday.length,
          appointment_times: apptToday.map((a) => a.start_at),
          tasks_due: dueToday.length + overdueTasks.length,
          tasks_overdue: overdueTasks.length,
          my_open_opportunities: myOwned.length,
          my_open_amount: dstr(ownedSum),
          currency
        },
        rhythm: { done: doneToday.length, total: totalToday, remaining: dueToday.length + overdueTasks.length, support },
        personal: { closed_revenue: rev.value, closed_count: rev.count, target: tg.value, target_reason: tg.reason_null, attainment: tg.value && !D(tg.value).isZero() ? Number(D(rev.value).div(D(tg.value)).toFixed(4)) : null, currency, period: today.slice(0, 7) },
        priority: items.map(({ rank: _r, ...i }) => i),
        leads_to_accept: toAccept.map((l) => ({ id: l.id, code: l.code, full_name: l.full_name, org_name: l.org_name, source: l.source, product_interest: l.product_interest, assigned_at: l.assigned_at, accept_due_at: l.accept_due_at, sla: slaState(l.accept_due_at, null, now, l.assigned_at), score: l.score, version: l.version, href: `/leads/${l.id}` })),
        queue: queued.map((l) => ({ id: l.id, code: l.code, full_name: l.full_name, queue_reason: l.queue_reason, received_at: l.received_at, href: `/leads/${l.id}` })),
        appointments: apptToday.map((a) => ({ id: a.id, kind: a.kind, subject: a.subject, start_at: a.start_at, end_at: a.end_at, location: a.location, status: a.status, customer_name: a.customer_name, opportunity_id: a.opportunity_id, opportunity_code: a.opportunity_code, workspace_sync_state: a.workspace_sync_state, href: a.opportunity_id ? `/opportunities/${a.opportunity_id}` : "/activities" })),
        upcoming: upcoming.map((a) => ({ id: a.id, kind: a.kind, subject: a.subject, start_at: a.start_at, customer_name: a.customer_name, location: a.location, href: "/activities" })),
        opportunities: oppDue.map((o) => ({ id: o.id, code: o.code, name: o.name, customer_name: o.customer_name, stage_name: o.stage_name, amount: o.amount, currency: o.currency, next_action: o.next_action, next_action_due_at: o.next_action_due_at, risks: o.risks, owner: lite(people, o.owner_id), shared: o.owner_id !== ctx.member.id, href: `/opportunities/${o.id}` })),
        overdue_tasks: overdueTasks.map((t) => ({ id: t.id, kind: t.kind, subject: t.subject, due_at: t.due_at, code: t.opportunity_code ?? t.lead_code, customer_name: t.customer_name, href: t.opportunity_id ? `/opportunities/${t.opportunity_id}` : t.lead_id ? `/leads/${t.lead_id}` : "/activities" })),
        follow_ups: [
          ...leadFollow.map((l) => ({ id: l.id, type: "lead", code: l.code, title: l.next_action, due_at: l.next_action_due_at, name: l.full_name, href: `/leads/${l.id}` })),
          ...actFollow.map((a) => ({ id: a.id, type: "activity", code: a.opportunity_code ?? a.lead_code, title: a.next_step, due_at: a.next_step_due_at, name: a.customer_name, href: a.opportunity_id ? `/opportunities/${a.opportunity_id}` : "/activities" }))
        ],
        team,
        scope_note: "Chỉ gồm bản ghi được giao cho bạn, bạn trực hàng chờ hoặc được chia sẻ cho bạn"
      },
      ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", definition_version: DEFINITION_VERSION })
    );
  });
}
