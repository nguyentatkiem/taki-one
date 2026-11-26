/**
 * G6 · M02 Tổng quan sales: GET /api/v1/dashboard và GET /api/v1/dashboard/drilldown?metric=
 * Mỗi chỉ số mở đúng danh sách nguồn cùng bộ lọc và thời điểm cập nhật (AC23); phân biệt chưa đủ dữ liệu với 0 (AC21).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, D, dstr, slaState } from "@taki/domain";
import type { Ctx } from "../../context";
import { pageOf, sendOk } from "../../http";
import { membersLite, lite } from "../../lib/common";
import {
  DEFINITION_VERSION, METRIC_DEFINITIONS, countsInWinRate, filtersOut, loadCash, loadClosed, loadLeads, loadOpen, loadOverdueActivities, loadPendingApprovals, ownerCond, parseFilters, pushParam, resolveScope, revenueOf, scopeKey, sumAmounts, winRateOf,
  type ClosedRow, type ReportFilters, type ReportScope
} from "./g6-common";

const REPORT_PERMS = ["report.self", "report.team", "report.org"] as const;

export interface Bucket { key: string; label: string; from_date: string; to_date: string }

/** Cột biểu đồ: tháng/tuần → các khoảng 7 ngày từ đầu kỳ; quý → từng tháng; tuần → từng ngày. Tổng các cột = tổng kỳ. */
export function bucketsOf(f: ReportFilters): Bucket[] {
  const out: Bucket[] = [];
  const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  if (f.kind === "week") {
    const WD = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
    for (let d = f.fromDate; d < f.toDate; d = addDays(d, 1)) out.push({ key: d, label: `${WD[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${dm(d)}`, from_date: d, to_date: addDays(d, 1) });
    return out;
  }
  if (f.kind === "quarter") {
    for (let d = f.fromDate; d < f.toDate; ) {
      const next = `${addDays(d, 32).slice(0, 7)}-01`;
      out.push({ key: d.slice(0, 7), label: `Tháng ${d.slice(5, 7)}`, from_date: d, to_date: next < f.toDate ? next : f.toDate });
      d = next;
    }
    return out;
  }
  let i = 1;
  for (let d = f.fromDate; d < f.toDate; d = addDays(d, 7), i++) {
    const end = addDays(d, 7) < f.toDate ? addDays(d, 7) : f.toDate;
    out.push({ key: d, label: `Tuần ${i} (${dm(d)}-${dm(addDays(end, -1))})`, from_date: d, to_date: end });
  }
  return out;
}

function bucketValues(closed: ClosedRow[], f: ReportFilters) {
  const won = closed.filter((r) => r.outcome === "won" && r.currency === f.currency && r.amount !== null);
  return bucketsOf(f).map((b) => {
    const rows = won.filter((r) => r.closed_local_date >= b.from_date && r.closed_local_date < b.to_date);
    return { ...b, value: dstr(rows.reduce((a, r) => a.plus(D(r.amount!)), D(0))), count: rows.length };
  });
}

/** Thứ tự ưu tiên cơ hội: quá hạn/thiếu bước tiếp → hạn gần → giá trị lớn. */
function priorityScore(o: { risks: { key: string }[]; next_action_due_at: string | null; amount: string | null }) {
  const w = (k: string) => (k === "next_action_overdue" ? 40 : k === "no_next_action" ? 35 : k === "close_date_passed" ? 20 : k === "customer_silent" ? 10 : k === "stage_age" ? 8 : 0);
  return o.risks.reduce((a, r) => a + w(r.key), 0);
}

export interface DashboardData {
  f: ReportFilters;
  scope: ReportScope;
  closed: ClosedRow[];
  open: Awaited<ReturnType<typeof loadOpen>>;
  cash: Awaited<ReturnType<typeof loadCash>>;
  overdue: Awaited<ReturnType<typeof loadOverdueActivities>>;
}

export async function loadDashboardData(ctx: Ctx, query: unknown): Promise<DashboardData> {
  ctx.requireAny(...REPORT_PERMS);
  const f = parseFilters(ctx, query);
  const scope = await resolveScope(ctx, f);
  const [closed, open, cash, overdue] = [await loadClosed(ctx, f, scope), await loadOpen(ctx, scope), await loadCash(ctx, f, scope), await loadOverdueActivities(ctx, scope)];
  return { f, scope, closed, open, cash, overdue };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/dashboard", async (req, reply) => {
    const ctx = req.ctx;
    const d = await loadDashboardData(ctx, req.query);
    const { f, scope, closed, open, cash, overdue } = d;
    const rev = revenueOf(closed, f.currency);
    const win = winRateOf(closed);
    const pipe = sumAmounts(open, f.currency);
    const now = ctx.nowIso();

    // Cần xử lý hôm nay (đếm sau khi lọc quyền + phạm vi)
    const toAccept = ctx.has("lead.accept") || ctx.has("lead.assign") ? await loadLeads(ctx, (p) => `l.status = 'assigned' AND l.accepted_at IS NULL AND ${ownerCond("l.owner_id", scope, p)}`) : [];
    const queue = ctx.has("lead.assign") && scope.level !== "self"
      ? await loadLeads(ctx, (p) => `l.owner_id IS NULL AND l.status IN ('new','needs_info') AND ${scope.memberIds ? `(l.duty_member_id = ANY(${pushParam(p, scope.memberIds)}) OR l.team_id = ANY(${pushParam(p, scope.team ? [scope.team] : scope.teamIds ?? [])}))` : "TRUE"}`)
      : [];
    const approvals = await loadPendingApprovals(ctx, scope);
    const needStep = open.filter((o) => o.risks.some((r) => r.key === "no_next_action" || r.key === "next_action_overdue"));
    const breached = toAccept.filter((l) => slaState(l.accept_due_at, l.accepted_at, now) === "breached");
    const today: { key: string; title: string; detail: string; count: number; tone: string; badge: string; href: string; drill?: string }[] = [];
    if (toAccept.length) today.push({ key: "leads_to_accept", title: `${toAccept.length} lead chưa nhận`, detail: breached.length ? `${breached.length} lead đã quá hạn nhận` : "Còn trong hạn nhận", count: toAccept.length, tone: breached.length ? "danger" : "info", badge: "Mới", href: scope.level === "self" ? "/workspace" : "/leads", drill: "leads_to_accept" });
    if (needStep.length) today.push({ key: "attention", title: `${needStep.length} cơ hội thiếu hoặc quá hạn bước tiếp`, detail: "Cần cập nhật bước tiếp có hạn trong ngày", count: needStep.length, tone: "warning", badge: "Cập nhật", href: "/pipeline", drill: "attention" });
    for (const a of approvals.slice(0, 3)) today.push({ key: `approval:${a.id}`, title: `Báo giá chờ duyệt · ${a.customer_name}`, detail: [a.quote_code && a.version_no ? `${a.quote_code} / v${a.version_no}` : a.title, a.discount_pct ? `Giảm ${a.discount_pct}%` : null].filter(Boolean).join(" · "), count: 1, tone: "warning", badge: "Chờ duyệt", href: `/approvals/${a.id}` });
    if (approvals.length > 3) today.push({ key: "approvals_more", title: `${approvals.length - 3} báo giá khác đang chờ duyệt`, detail: "Mở danh sách phê duyệt", count: approvals.length - 3, tone: "warning", badge: "Chờ duyệt", href: "/approvals" });
    if (overdue.length) today.push({ key: "overdue_tasks", title: `${overdue.length} việc quá hạn`, detail: "Hoạt động đã qua hạn nhưng chưa hoàn thành", count: overdue.length, tone: "danger", badge: "Quá hạn", href: "/activities", drill: "overdue_tasks" });
    if (queue.length) today.push({ key: "lead_queue", title: `${queue.length} lead trong hàng chờ chưa chia`, detail: "Cần người trực hoặc trưởng nhóm chia tay", count: queue.length, tone: "warning", badge: "Hàng chờ", href: "/leads/routing" });

    const priorities = [...open].sort((a, b) => priorityScore(b) - priorityScore(a) || (a.next_action_due_at ?? "9999").localeCompare(b.next_action_due_at ?? "9999") || Number(b.amount ?? 0) - Number(a.amount ?? 0)).slice(0, 8);
    const people = await membersLite(ctx, [...priorities.map((p) => p.owner_id)]);
    const teams = scope.level === "org" ? await ctx.q("SELECT id, code, name, kind FROM teams WHERE kind IN ('sales_b2b','sales_b2c','management') ORDER BY code") : scope.level === "team" ? await ctx.q("SELECT id, code, name, kind FROM teams WHERE id = ANY($1) ORDER BY code", [scope.teamIds ?? []]) : [];

    const warnings: string[] = [];
    const missing: Record<string, string> = {};
    if (rev.missing_amount.length) warnings.push(`${rev.missing_amount.length} cơ hội thắng thiếu giá trị chốt (${rev.missing_amount.map((m) => m.code).join(", ")}): không tính là 0`);
    if (rev.other_currency.length) warnings.push(`${rev.other_currency.length} cơ hội thắng bằng tiền tệ khác ${f.currency}: không cộng khi chưa có tỷ giá`);
    if (pipe.missing) warnings.push(`${pipe.missing} cơ hội mở thiếu giá trị kỳ vọng: không tính là 0`);
    if (cash.gaps.length) warnings.push(`${cash.gaps.length} đơn hàng có sự kiện thanh toán bị thiếu version, cần đối soát`);
    if (cash.connector.status === "error") warnings.push(`Kết nối tài chính đang lỗi: tiền thực thu chỉ tới lần đồng bộ cuối`);
    if (win.reason_null) missing.win_rate = win.reason_null;
    if (cash.reason_null) missing.cash_collected = cash.reason_null;
    const partial = rev.missing_amount.length > 0 || pipe.missing > 0 || cash.gaps.length > 0;

    return sendOk(
      reply,
      {
        filters: filtersOut(f, scope),
        teams,
        metrics: {
          closed_revenue: { value: rev.value, currency: f.currency, count: rev.count, won_count: rev.won_count, missing_amount: rev.missing_amount, definition: METRIC_DEFINITIONS.closed_revenue.formula },
          cash_collected: { value: cash.value, currency: f.currency, count: cash.rows.length, reason_null: cash.reason_null, connector: cash.connector, definition: METRIC_DEFINITIONS.cash_collected.formula },
          open_pipeline: { value: pipe.value, currency: f.currency, count: pipe.count, missing_amount: pipe.missing, definition: METRIC_DEFINITIONS.open_pipeline.formula, as_of: now },
          win_rate: { value: win.value, numerator: win.numerator, denominator: win.denominator, reason_null: win.reason_null, definition: METRIC_DEFINITIONS.win_rate.formula },
          overdue_tasks: { value: overdue.length, definition: METRIC_DEFINITIONS.overdue_tasks.formula }
        },
        weekly: { currency: f.currency, buckets: bucketValues(closed, f), total: rev.value },
        today,
        priorities: priorities.map((o) => ({ id: o.id, code: o.code, name: o.name, customer_id: o.customer_id, customer_name: o.customer_name, amount: o.amount, currency: o.currency, stage_name: o.stage_name, next_action: o.next_action, next_action_due_at: o.next_action_due_at, owner: lite(people, o.owner_id), risks: o.risks, href: `/opportunities/${o.id}` })),
        definitions: METRIC_DEFINITIONS
      },
      ctx.meta({ as_of: now, freshness: cash.connector.status === "error" ? "stale" : "fresh", completeness: partial ? "partial" : "complete", definition_version: DEFINITION_VERSION, warnings, missing_reasons: missing })
    );
  });

  const zDrill = z.object({
    metric: z.enum(["closed_revenue", "cash_collected", "open_pipeline", "win_rate", "overdue_tasks", "attention", "leads_to_accept"]),
    bucket: z.string().max(12).optional(),
    cursor: z.string().max(400).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional()
  });

  app.get("/api/v1/dashboard/drilldown", async (req, reply) => {
    const ctx = req.ctx;
    const q = zDrill.parse(req.query ?? {});
    const d = await loadDashboardData(ctx, req.query);
    const { f, scope } = d;
    const now = ctx.nowIso();
    let rows: Record<string, unknown>[] = [];
    let total: Record<string, unknown> = {};
    let label = METRIC_DEFINITIONS[q.metric]?.label ?? q.metric;
    let definition = METRIC_DEFINITIONS[q.metric]?.formula ?? "";
    const people = new Set<string>();
    if (q.metric === "closed_revenue") {
      let won = d.closed.filter((r) => r.outcome === "won");
      if (q.bucket) {
        const b = bucketsOf(f).find((x) => x.key === q.bucket);
        if (!b) throw new DomainError("VALIDATION_FAILED", "Cột biểu đồ không thuộc kỳ đang chọn", { fieldErrors: { bucket: "Không hợp lệ" } });
        won = won.filter((r) => r.closed_local_date >= b.from_date && r.closed_local_date < b.to_date);
        label = `${label} · ${b.label}`;
      }
      const rev = revenueOf(won, f.currency);
      rows = won.map((r) => ({ id: r.id, code: r.code, name: r.name, customer_name: r.customer_name, owner_id: r.owner_id, closed_at: r.closed_at, closed_local_date: r.closed_local_date, amount: r.amount, currency: r.currency, closure_id: r.closure_id, counted: r.currency === f.currency && r.amount !== null, href: `/opportunities/${r.id}` }));
      total = { value: rev.value, currency: f.currency, count: rev.count, excluded: rev.missing_amount.length + rev.other_currency.length };
    } else if (q.metric === "cash_collected") {
      rows = d.cash.rows.map((r) => ({ id: r.ledger_id, event_id: r.event_id, order_link_id: r.order_link_id, external_order_id: r.external_order_id, opportunity_id: r.opportunity_id, code: r.opportunity_code, customer_name: r.customer_name, owner_id: r.owner_id, kind: r.kind, occurred_at: r.occurred_at, occurred_local_date: r.occurred_local_date, amount: r.delta, currency: r.currency, href: `/opportunities/${r.opportunity_id}` }));
      total = { value: d.cash.value, currency: f.currency, count: d.cash.rows.length, reason_null: d.cash.reason_null };
    } else if (q.metric === "open_pipeline") {
      const s = sumAmounts(d.open, f.currency);
      rows = d.open.map((o) => ({ id: o.id, code: o.code, name: o.name, customer_name: o.customer_name, owner_id: o.owner_id, stage_name: o.stage_name, amount: o.amount, currency: o.currency, expected_close_date: o.expected_close_date, counted: o.currency === f.currency && o.amount !== null, href: `/opportunities/${o.id}` }));
      total = { value: s.value, currency: f.currency, count: s.count, excluded: s.missing + s.other_currency, as_of: now };
    } else if (q.metric === "win_rate") {
      const w = winRateOf(d.closed);
      rows = d.closed.filter(countsInWinRate).map((r) => ({ id: r.id, code: r.code, name: r.name, customer_name: r.customer_name, owner_id: r.owner_id, outcome: r.outcome, reason_code: r.reason_code, closed_at: r.closed_at, closed_local_date: r.closed_local_date, amount: r.amount, currency: r.currency, href: `/opportunities/${r.id}` }));
      total = { value: w.value, numerator: w.numerator, denominator: w.denominator, reason_null: w.reason_null };
    } else if (q.metric === "overdue_tasks") {
      rows = d.overdue.map((a) => ({ id: a.id, kind: a.kind, subject: a.subject, owner_id: a.owner_id, due_at: a.due_at, code: a.opportunity_code ?? a.lead_code, customer_name: a.customer_name, href: a.opportunity_id ? `/opportunities/${a.opportunity_id}` : a.lead_id ? `/leads/${a.lead_id}` : `/activities` }));
      total = { value: d.overdue.length, count: d.overdue.length };
    } else if (q.metric === "attention") {
      const list = d.open.filter((o) => o.risks.length).sort((a, b) => priorityScore(b) - priorityScore(a));
      label = "Cơ hội cần xử lý";
      definition = "Cơ hội đang mở có ít nhất một cảnh báo: thiếu hoặc quá hạn bước tiếp, ngày dự kiến chốt đã qua, ở giai đoạn quá lâu, khách chưa phản hồi. Không tự đổi trạng thái.";
      rows = list.map((o) => ({ id: o.id, code: o.code, name: o.name, customer_name: o.customer_name, owner_id: o.owner_id, stage_name: o.stage_name, amount: o.amount, currency: o.currency, next_action: o.next_action, next_action_due_at: o.next_action_due_at, risks: o.risks, href: `/opportunities/${o.id}` }));
      total = { value: list.length, count: list.length };
    } else {
      const leads = await loadLeads(ctx, (p) => `l.status = 'assigned' AND l.accepted_at IS NULL AND ${ownerCond("l.owner_id", scope, p)}`);
      label = "Lead chưa nhận";
      definition = "Lead đã chia cho người trong phạm vi nhưng chưa bấm nhận; trạng thái SLA theo hạn nhận.";
      rows = leads.map((l) => ({ id: l.id, code: l.code, name: l.full_name, org_name: l.org_name, owner_id: l.owner_id, assigned_at: l.assigned_at, accept_due_at: l.accept_due_at, sla: slaState(l.accept_due_at, l.accepted_at, now, l.assigned_at), href: `/leads/${l.id}` }));
      total = { value: leads.length, count: leads.length };
    }
    for (const r of rows) if (r.owner_id) people.add(String(r.owner_id));
    const map = await membersLite(ctx, [...people]);
    const withOwner = rows.map((r) => ({ ...r, owner: lite(map, r.owner_id as string | null) }));
    const pg = pageOf(withOwner, q.cursor, q.limit ?? 100, scopeKey(ctx, f, `drill:${q.metric}:${q.bucket ?? ""}`));
    return sendOk(reply, { metric: q.metric, label, definition, filters: filtersOut(f, scope), total, rows: pg.items }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", definition_version: DEFINITION_VERSION }), { page: pg.page });
  });
}
