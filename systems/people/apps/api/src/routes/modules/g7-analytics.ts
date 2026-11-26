/**
 * S01 Tổng quan nhân sự và S38 Phân tích nguồn lực và chi phí.
 * - Headcount (người tại ngày) tách FTE (Σ phân bổ) (T113); turnover = nghỉ / bình quân, mẫu số 0 → null (T114);
 *   chi phí doanh nghiệp tách gross và net (T115); nhóm dưới ngưỡng riêng tư bị gộp/ẩn ở UI, export và agent (T116).
 * - Tổng quỹ lương chỉ trả khi có overview.payroll_aggregate (tổng quan) hoặc analytics.cost (phân tích); người khác nhận null + redacted.
 * - Không suy ra hiệu suất từ thời gian online; KPI chỉ đọc độ phủ dữ liệu của thẻ KPI.
 * - Kịch bản định biên tách khỏi số thực tế, giả định ghi rõ. Nhập số liệu chi phí lịch sử hai pha có hàng lỗi + thử lại phần lỗi (T111).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zId, zPeriod } from "@taki/contracts";
import { D, dstr, dsum, newId, turnoverRate } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import type { Ctx } from "../../context";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { privacyThreshold } from "../../lib/scope";
import type { ServerDeps } from "../../server";
import {
  EXCEPTION_LABELS, assertPeriodNotFuture, guardSmallCost, assertUnitInScope, changeRatio, costSeries, defaultPeriod, descendantsOf, exitsIn, fteSum, kpiCoverage,
  periodEnd, periodStart, periodsBack, ratio, regularRun, shiftPeriod, suppress, topUnitOf, unitCosts, unitTree, workforceAt, type GroupRow, type UnitNode
} from "./g7-shared";

const HEADCOUNT_DEF = "Số người có quan hệ lao động tại ngày cuối kỳ (không gồm người chưa vào làm, đã nghỉ). Một người tính một lần.";
const FTE_DEF = "Tổng tỷ lệ phân bổ (FTE) của phân công hiệu lực tại ngày cuối kỳ; người bán thời gian 0,5. Khác headcount.";
const TURNOVER_DEF = "Số người có ngày làm việc cuối trong kỳ / headcount bình quân (đầu kỳ + cuối kỳ) / 2. Mẫu số 0 → không xác định.";
const COST_DEF = "Chi phí doanh nghiệp = tổng gross + phần doanh nghiệp đóng (BH) + chi phí khác được định nghĩa; không phải net và không phải gross.";

const zFilters = z.object({ period: zPeriod.optional(), unit_id: zId.optional(), employment_type: z.enum(["full_time", "part_time", "intern", "contractor", "collaborator"]).optional() });

export interface Filters { period: string; unit_id: string | null; employment_type: string | null }

async function prepare(ctx: Ctx, f: Filters) {
  assertPeriodNotFuture(ctx, f.period);
  const end = periodEnd(f.period);
  const tree = await unitTree(ctx, end);
  assertUnitInScope(ctx, tree, f.unit_id);
  const unitSet = f.unit_id ? descendantsOf(tree, f.unit_id) : null;
  return { end, tree, unitSet };
}

function byType<T extends { employment_type: string }>(rows: T[], t: string | null): T[] {
  return t ? rows.filter((r) => r.employment_type === t) : rows;
}

const TYPE_LABEL: Record<string, string> = { full_time: "Toàn thời gian", part_time: "Bán thời gian", intern: "Thực tập", contractor: "Khoán việc", collaborator: "Cộng tác viên" };

function tenureBucket(hire: string, at: string): { key: string; label: string } {
  const months = (Number(at.slice(0, 4)) - Number(hire.slice(0, 4))) * 12 + (Number(at.slice(5, 7)) - Number(hire.slice(5, 7)));
  if (months < 12) return { key: "lt1", label: "Dưới 1 năm" };
  if (months < 36) return { key: "1to3", label: "1 đến dưới 3 năm" };
  if (months < 60) return { key: "3to5", label: "3 đến dưới 5 năm" };
  return { key: "ge5", label: "Từ 5 năm" };
}

function groupBy<T>(rows: T[], keyOf: (r: T) => { key: string; label: string }, fteOf?: (r: T) => string): GroupRow[] {
  const m = new Map<string, { label: string; items: T[] }>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = m.get(k.key) ?? { label: k.label, items: [] };
    g.items.push(r);
    m.set(k.key, g);
  }
  return [...m.entries()].map(([key, g]) => ({ key, label: g.label, count: g.items.length, ...(fteOf ? { fte: dstr(dsum(g.items.map(fteOf))) } : {}) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function unitLabel(tree: Map<string, UnitNode>, id: string | null): { key: string; label: string } {
  if (!id) return { key: "_none", label: "Chưa gán đơn vị" };
  return { key: id, label: tree.get(id)?.name ?? id };
}

// ---------- Tổng quan ----------

export async function computeOverview(ctx: Ctx, f: Filters) {
  const e = ctx.requireEntity();
  const { end, tree, unitSet } = await prepare(ctx, f);
  const prev = shiftPeriod(f.period, -1);
  const redacted: string[] = [];
  const missing: Record<string, string> = {};
  const warnings: string[] = [];

  const wf = byType(await workforceAt(ctx, end, unitSet), f.employment_type);
  const wfPrev = byType(await workforceAt(ctx, periodEnd(prev), unitSet), f.employment_type);

  // Ngoại lệ công của kỳ (chưa giải quyết: open + đã giải trình chờ duyệt), trong phạm vi
  const exParams: unknown[] = [e.id, periodStart(f.period), end];
  const exFilter = await ctx.empFilter("x.employment_id", exParams);
  const exRows = await ctx.q<{ id: string; employment_id: string; category: string; status: string; business_date: string }>(
    `SELECT x.id, x.employment_id, x.category, x.status, x.business_date::text FROM time_exceptions x WHERE x.legal_entity_id = $1 AND x.business_date BETWEEN $2::date AND $3::date${exFilter}`,
    exParams
  );
  const unitOfEmp = new Map(wf.map((r) => [r.employment_id, r.unit_id]));
  const exScoped = unitSet ? exRows.filter((x) => unitSet.has(unitOfEmp.get(x.employment_id) ?? "")) : exRows;
  const openEx = exScoped.filter((x) => x.status === "open" || x.status === "explained");
  const prevParams: unknown[] = [e.id, periodStart(prev), periodEnd(prev)];
  const prevFilter = await ctx.empFilter("x.employment_id", prevParams);
  const prevOpen = (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM time_exceptions x WHERE x.legal_entity_id = $1 AND x.business_date BETWEEN $2::date AND $3::date AND x.status IN ('open','explained')${prevFilter}`, prevParams))[0]?.n ?? 0;
  const cats = new Map<string, number>();
  for (const x of openEx) cats.set(x.category, (cats.get(x.category) ?? 0) + 1);
  const byCategory = [...cats.entries()].map(([category, count]) => ({ category, label: EXCEPTION_LABELS[category] ?? category, count })).sort((a, b) => b.count - a.count);
  const tp = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM time_periods WHERE legal_entity_id = $1 AND period = $2", [e.id, f.period]))[0] ?? null;

  // Quỹ gross dự kiến: chỉ khi có quyền tổng hợp, và không lọc đơn vị nhỏ hơn ngưỡng
  const canAgg = ctx.has("overview.payroll_aggregate");
  const run = await regularRun(ctx, f.period);
  let gross: { value: string | null; prev: string | null; change: string | null; run_id: string | null; run_status: string | null; final: boolean; source: string; population: number | null } | null = null;
  let trend: { period: string; employer_cost: string | null; gross: string | null; source: string | null; source_label: string; final: boolean }[] | null = null;
  if (!canAgg) {
    redacted.push("gross_forecast", "cost_trend");
  } else if (ctx.scope.mode !== "entity" || unitSet) {
    // Theo phạm vi/đơn vị: cộng từ dòng tính lương người trong phạm vi; nhóm dưới ngưỡng không trả số
    const costs = run ? await unitCosts(ctx, run.id, tree, end, unitSet) : new Map<string, { gross: string; employer_cost: string; count: number }>();
    const rows = [...costs.entries()];
    const count = rows.reduce((a, [, v]) => a + v.count, 0);
    if (count < privacyThreshold(ctx)) {
      missing.gross_forecast = `Nhóm có ${count} người, dưới ngưỡng riêng tư ${privacyThreshold(ctx)}; không hiển thị tổng lương`;
    } else gross = { value: dstr(dsum(rows.map(([, v]) => v.gross))), prev: null, change: null, run_id: run?.id ?? null, run_status: run?.status ?? null, final: run?.status === "locked", source: "Dòng tính lương của người trong phạm vi", population: count };
    missing.cost_trend = "Xu hướng chi phí chỉ hiển thị ở phạm vi toàn pháp nhân";
  } else {
    const series = guardSmallCost(ctx, await costSeries(ctx, periodsBack(f.period, 6)));
    const cur = series[series.length - 1];
    const before = series[series.length - 2];
    gross = { value: cur.gross, prev: before?.gross ?? null, change: changeRatio(cur.gross, before?.gross ?? null), run_id: cur.run_id, run_status: cur.run_status, final: cur.final, source: cur.source_label, population: cur.population };
    if (cur.gross === null) missing.gross_forecast = cur.source_label;
    trend = series.map((s) => ({ period: s.period, employer_cost: s.employer_cost, gross: s.gross, source: s.source, source_label: s.source_label, final: s.final }));
    if (series.some((s) => s.source === "history")) warnings.push("Chi phí các kỳ trước khi dùng hệ thống là số liệu tổng hợp nhập từ hệ thống cũ (minh hoạ).");
  }

  // KPI có đủ dữ liệu
  const kpi = await kpiCoverage(ctx, f.period, tree, unitSet);
  const kpiPrev = await kpiCoverage(ctx, prev, tree, unitSet);
  if (kpi.value === null) missing.kpi_coverage = kpi.reason_null ?? "Chưa có dữ liệu";

  // Cơ cấu theo khối
  const mix = suppress(ctx, groupBy(wf, (r) => unitLabel(tree, topUnitOf(tree, r.unit_id))));
  const total = wf.length;

  // Hồ sơ chờ phê duyệt theo phạm vi người xem
  const apr = await ctx.q<{ id: string; kind: string; requested_for_employment_id: string | null }>("SELECT id, kind, requested_for_employment_id FROM approval_requests WHERE legal_entity_id = $1 AND state = 'pending'", [e.id]);
  const vis = await ctx.visibleEmploymentIds();
  const payrollPerm = ctx.has("payroll.read") || ctx.has("overview.payroll_aggregate");
  const visibleApr = apr.filter((a) => {
    if (a.requested_for_employment_id) return !vis || vis.includes(a.requested_for_employment_id);
    return a.kind.startsWith("payroll") || a.kind === "rule_pack" || a.kind === "pay_policy" || a.kind === "variable_pay" || a.kind === "payment_retry" ? payrollPerm : ctx.scope.mode === "entity";
  });
  const GROUPS: { key: string; label: string; kinds: string[]; desc: string; href: string }[] = [
    { key: "time", label: "Sửa công", kinds: ["time_correction", "time_adjustment", "time_period_lock", "roster_publish"], desc: "Yêu cầu điều chỉnh chấm công, khoá kỳ, công bố lịch ca", href: "/approvals?group=time" },
    { key: "leave", label: "Nghỉ phép", kinds: ["leave"], desc: "Đăng ký nghỉ phép năm, nghỉ cá nhân", href: "/approvals?group=leave" },
    { key: "overtime", label: "Làm thêm giờ", kinds: ["overtime"], desc: "Đề nghị làm thêm giờ, vượt trần", href: "/approvals?group=overtime" },
    { key: "payroll", label: "Bảng lương", kinds: ["payroll_check", "payroll_approve", "payroll_adjustment", "rule_pack", "pay_policy", "variable_pay", "payment_retry"], desc: "Kiểm tra, phê duyệt bảng lương và quy tắc", href: "/approvals?group=payroll" },
    { key: "performance", label: "Hiệu suất", kinds: ["scorecard", "calibration", "target_change"], desc: "Giao KPI, đổi mục tiêu, hiệu chỉnh đánh giá", href: "/approvals?group=performance" },
    { key: "people", label: "Lương, hợp đồng, hồ sơ", kinds: ["compensation", "contract", "offboarding", "onboarding_confirm", "org_change", "profile_change", "beneficiary_change"], desc: "Thay đổi cơ cấu thu nhập, hợp đồng, tổ chức, hồ sơ", href: "/approvals?group=people" }
  ];
  const groups = GROUPS.map((g) => ({ key: g.key, label: g.label, description: g.desc, href: g.href, count: visibleApr.filter((a) => g.kinds.includes(a.kind)).length })).filter((g) => g.count > 0);
  const other = visibleApr.filter((a) => !GROUPS.some((g) => g.kinds.includes(a.kind))).length;
  if (other) groups.push({ key: "other", label: "Khác", description: "Phê duyệt nghiệp vụ khác", href: "/approvals", count: other });

  // Ưu tiên điều hành
  const priorities: { key: string; tone: "danger" | "warning" | "info" | "success"; title: string; detail: string; href: string }[] = [];
  if (openEx.length && tp?.status !== "locked") priorities.push({ key: "exceptions", tone: "danger", title: `Còn ${openEx.length} ngoại lệ công trước khi khoá kỳ`, detail: `Gồm: ${byCategory.map((c) => `${c.count} ${c.label}`).join(", ")}.`, href: `/attendance/exceptions?period=${f.period}` });
  if (kpi.value !== null && kpi.missing_units.length) priorities.push({ key: "kpi", tone: "warning", title: `${kpi.denominator - kpi.numerator} thẻ KPI thiếu nguồn dữ liệu`, detail: `Thiếu dữ liệu đánh giá: ${kpi.missing_units.map((u) => `${u.name} (${u.count})`).join(", ")}.`, href: `/performance/scorecards?period=${f.period}` });
  if (kpi.value === null) priorities.push({ key: "kpi", tone: "info", title: "Chưa có dữ liệu KPI của kỳ", detail: kpi.reason_null ?? "", href: "/performance/scorecards" });
  if (run && run.status !== "locked") {
    const blockers = Number(run.totals?.blockers ?? 0);
    const label = run.status === "calculated" ? "Bảng lương đang kiểm tra" : run.status === "checked" ? "Bảng lương chờ duyệt cuối" : "Bảng lương đã duyệt, chờ khoá";
    priorities.push({ key: "payroll", tone: blockers ? "warning" : "success", title: label, detail: `Đã tính xong, đang rà soát ngoại lệ và quy tắc chi trả${blockers ? `; còn ${blockers} lỗi chặn` : ""}.`, href: "/payroll/validation" });
  }

  const headcountPrev = wfPrev.length;
  return {
    data: {
      period: f.period,
      unit_id: f.unit_id,
      as_of: ctx.nowIso(),
      privacy_threshold: privacyThreshold(ctx),
      headcount: { value: total, prev: headcountPrev, delta: total - headcountPrev, change: ratio(total - headcountPrev, headcountPrev), as_of: end, definition: HEADCOUNT_DEF },
      fte: { value: fteSum(wf), definition: FTE_DEF },
      exceptions: { open: openEx.length, prev_open: prevOpen, delta: openEx.length - prevOpen, by_category: byCategory, period_status: tp?.status ?? null, href: `/attendance/exceptions?period=${f.period}` },
      gross_forecast: gross,
      cost_trend: trend,
      revenue_ratio: { value: null, reason: "Chưa kết nối nguồn doanh thu kế toán; không tính tỷ lệ chi phí/doanh thu" },
      kpi_coverage: { value: kpi.value, numerator: kpi.numerator, denominator: kpi.denominator, prev: kpiPrev.value, reason_null: kpi.reason_null, definition: "Tỷ lệ thẻ KPI của kỳ có đủ 100% nguồn dữ liệu (độ phủ). Không suy ra từ thời gian online." },
      unit_mix: { rows: mix.rows.map((r) => ({ unit_id: r.key, name: r.label, headcount: r.count, share: ratio(r.count, total), suppressed: Boolean(r.suppressed) })), total, suppressed_groups: mix.suppressed },
      approvals: { total: groups.reduce((a, g) => a + g.count, 0), groups },
      priorities
    },
    meta: { as_of: ctx.nowIso(), freshness: "fresh" as const, completeness: (Object.keys(missing).length ? "partial" : "complete") as "partial" | "complete", definition_version: "overview@1", redacted_fields: redacted, missing_reasons: missing, warnings }
  };
}

// ---------- Phân tích ----------

export async function computeAnalytics(ctx: Ctx, f: Filters) {
  const e = ctx.requireEntity();
  const { end, tree, unitSet } = await prepare(ctx, f);
  const prev = shiftPeriod(f.period, -1);
  const canCost = ctx.has("analytics.cost");
  const redacted: string[] = [];
  const missing: Record<string, string> = {};
  const warnings: string[] = [];
  const threshold = privacyThreshold(ctx);

  const wf = byType(await workforceAt(ctx, end, unitSet), f.employment_type);
  const opening = byType(await workforceAt(ctx, periodEnd(prev), unitSet), f.employment_type);
  const exits = byType(await exitsIn(ctx, f.period, unitSet), f.employment_type);
  const hires = wf.filter((r) => r.hire_date >= periodStart(f.period) && r.hire_date <= end);
  const avg = (opening.length + wf.length) / 2;
  const to = turnoverRate(exits.length, avg);
  if (to.value === null) missing.turnover = to.reason_null ?? "Mẫu số bằng 0";

  // Xu hướng 6 tháng
  const periods = periodsBack(f.period, 6);
  const series = canCost && ctx.scope.mode === "entity" && !unitSet && !f.employment_type ? guardSmallCost(ctx, await costSeries(ctx, periods)) : null;
  const trend = [] as { period: string; headcount: number; fte: string; hires: number; exits: number; employer_cost: string | null; gross: string | null; cost_source: string | null }[];
  for (const p of periods) {
    const w = byType(await workforceAt(ctx, periodEnd(p), unitSet), f.employment_type);
    const x = byType(await exitsIn(ctx, p, unitSet), f.employment_type);
    const s = series?.find((c) => c.period === p) ?? null;
    trend.push({ period: p, headcount: w.length, fte: fteSum(w), hires: w.filter((r) => r.hire_date >= periodStart(p)).length, exits: x.length, employer_cost: s?.employer_cost ?? null, gross: s?.gross ?? null, cost_source: s?.source_label ?? null });
  }

  // Chi phí kỳ chọn
  let labor: Record<string, unknown> | null = null;
  const unitCost = new Map<string, { gross: string; employer_cost: string; count: number }>();
  if (!canCost) {
    redacted.push("labor_cost", "unit_costs");
  } else {
    const run = await regularRun(ctx, f.period);
    if (run) for (const [k, v] of await unitCosts(ctx, run.id, tree, end, unitSet)) unitCost.set(k, v);
    if (series) {
      const cur = series[series.length - 1];
      const before = series[series.length - 2];
      labor = { employer_cost: cur.employer_cost, gross: cur.gross, net: cur.net, employer_contributions: cur.employer_contributions, prev_employer_cost: before?.employer_cost ?? null, prev_gross: before?.gross ?? null, employer_cost_change: changeRatio(cur.employer_cost, before?.employer_cost ?? null), gross_change: changeRatio(cur.gross, before?.gross ?? null), source: cur.source_label, final: cur.final, run_id: cur.run_id, definition: COST_DEF };
      if (series.some((s) => s.source === "history")) warnings.push("Kỳ 06-09/2026 là số liệu tổng hợp nhập từ hệ thống cũ (minh hoạ); từ kỳ 10/2026 lấy từ bảng lương trong hệ thống.");
      if (cur.employer_cost === null) missing.labor_cost = cur.source_label;
    } else {
      // Theo phạm vi/lọc: cộng dòng tính lương người trong phạm vi; dưới ngưỡng không trả số
      const relevant = [...unitCost.entries()];
      const count = relevant.reduce((a, [, v]) => a + v.count, 0);
      if (f.employment_type) missing.labor_cost = "Chi phí theo loại nhân sự chưa hỗ trợ; xem chi phí theo đơn vị";
      else if (count < threshold) missing.labor_cost = `Nhóm có ${count} người, dưới ngưỡng riêng tư ${threshold}; không hiển thị chi phí`;
      else labor = { employer_cost: dstr(dsum(relevant.map(([, v]) => v.employer_cost))), gross: dstr(dsum(relevant.map(([, v]) => v.gross))), net: null, prev_employer_cost: null, prev_gross: null, employer_cost_change: null, gross_change: null, source: "Dòng tính lương của người trong phạm vi", final: run?.status === "locked", run_id: run?.id ?? null, definition: COST_DEF };
    }
  }

  // Cơ cấu và chi phí theo khối (nhóm nhỏ gộp/ẩn)
  const unitGroups = groupBy(wf, (r) => unitLabel(tree, topUnitOf(tree, r.unit_id)), (r) => r.fte).map((g) => {
    if (!canCost) return g;
    const c = unitCost.get(g.key);
    return { ...g, employer_cost: c && !f.employment_type ? c.employer_cost : null, gross: c && !f.employment_type ? c.gross : null };
  });
  const byUnit = suppress(ctx, unitGroups);
  const byContract = suppress(ctx, groupBy(wf, (r) => ({ key: r.employment_type, label: TYPE_LABEL[r.employment_type] ?? r.employment_type })));
  const byTenure = suppress(ctx, groupBy(wf, (r) => tenureBucket(r.hire_date, end)));
  const unitRows = byUnit.rows.map((r) => ({ key: r.key, label: r.label, headcount: r.count, fte: r.fte ?? null, employer_cost: canCost ? r.employer_cost ?? null : null, gross: canCost ? r.gross ?? null : null, cost_per_fte: canCost && r.employer_cost && r.fte && !D(r.fte).isZero() ? dstr(D(r.employer_cost).div(r.fte).toDecimalPlaces(0)) : null, suppressed: Boolean(r.suppressed) }));
  const totalCost = canCost && unitRows.every((r) => r.employer_cost !== null) && unitRows.length ? dstr(dsum(unitRows.map((r) => r.employer_cost as string))) : null;
  const totalFte = fteSum(wf);

  // Chất lượng dữ liệu nhân sự
  const ids = wf.map((r) => r.employment_id);
  const dq = ids.length ? (await ctx.q<{ id: string; has_contract: boolean; has_benef: boolean; has_stat: boolean; has_pos: boolean; phone_dup: boolean; open_ex: boolean }>(
    `SELECT em.id,
            EXISTS (SELECT 1 FROM contract_revisions c WHERE c.employment_id = em.id AND c.status IN ('signed','active','pending_signature')) AS has_contract,
            EXISTS (SELECT 1 FROM beneficiary_versions b WHERE b.employment_id = em.id AND b.status = 'active') AS has_benef,
            EXISTS (SELECT 1 FROM statutory_profiles s WHERE s.employment_id = em.id) AS has_stat,
            EXISTS (SELECT 1 FROM assignments a WHERE a.employment_id = em.id AND a.position_id IS NOT NULL) AS has_pos,
            EXISTS (SELECT 1 FROM persons p2 JOIN employments e2 ON e2.person_id = p2.id WHERE p.phone IS NOT NULL AND p2.phone = p.phone AND p2.id <> p.id AND e2.legal_entity_id = em.legal_entity_id) AS phone_dup,
            EXISTS (SELECT 1 FROM time_exceptions x WHERE x.employment_id = em.id AND x.status IN ('open','explained') AND x.business_date BETWEEN $2::date AND $3::date) AS open_ex
       FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1)`,
    [ids, periodStart(f.period), end]
  )) : [];
  const runForReady = await regularRun(ctx, f.period);
  const blockedEmp = runForReady ? new Set((await ctx.q<{ employment_id: string }>("SELECT DISTINCT employment_id FROM payroll_issues WHERE run_id = $1 AND severity = 'blocker' AND status <> 'resolved' AND employment_id IS NOT NULL", [runForReady.id])).map((r) => r.employment_id)) : new Set<string>();
  const calcEmp = runForReady ? new Set((await ctx.q<{ employment_id: string }>("SELECT employment_id FROM payroll_calculations WHERE run_id = $1", [runForReady.id])).map((r) => r.employment_id)) : new Set<string>();
  const n = dq.length;
  const quality = [
    { key: "required_fields", label: "Đầy đủ thông tin bắt buộc", numerator: dq.filter((r) => r.has_contract && r.has_benef && r.has_stat && r.has_pos).length, denominator: n, definition: "Có hợp đồng, vị trí, hồ sơ thuế/BH, tài khoản nhận đã xác minh" },
    { key: "consistency", label: "Nhất quán mã và cơ cấu", numerator: dq.filter((r) => !r.phone_dup).length, denominator: n, definition: "Không có hồ sơ nghi trùng (cùng số điện thoại, giá trị đã che)" },
    { key: "attendance", label: "Đồng bộ chấm công", numerator: dq.filter((r) => !r.open_ex).length, denominator: n, definition: "Không còn ngoại lệ công mở trong kỳ" },
    { key: "cost_ready", label: "Sẵn sàng tính chi phí", numerator: runForReady ? wf.filter((r) => calcEmp.has(r.employment_id) && !blockedEmp.has(r.employment_id)).length : 0, denominator: n, definition: runForReady ? "Có dòng tính lương kỳ này và không có lỗi chặn" : "Chưa có kỳ lương thường trong hệ thống cho tháng này" }
  ].map((q) => ({ ...q, value: ratio(q.numerator, q.denominator) }));

  const suppressedTotal = byUnit.suppressed + byContract.suppressed + byTenure.suppressed;
  if (suppressedTotal) warnings.push(`Đã gộp/ẩn ${suppressedTotal} nhóm dưới ngưỡng riêng tư ${threshold} người.`);
  if (!canCost) missing.labor_cost = "Bạn không có quyền xem chi phí nhân sự tổng hợp";

  return {
    data: {
      period: f.period,
      filters: { unit_id: f.unit_id, employment_type: f.employment_type },
      as_of: ctx.nowIso(),
      privacy_threshold: threshold,
      headcount: { value: wf.length, prev: opening.length, delta: wf.length - opening.length, change: ratio(wf.length - opening.length, opening.length), as_of: end, definition: HEADCOUNT_DEF },
      fte: { value: totalFte, prev: fteSum(opening), delta: dstr(D(totalFte).minus(fteSum(opening))), as_of: end, definition: FTE_DEF },
      average_headcount: { value: dstr(D(avg)), opening: opening.length, closing: wf.length },
      turnover: { exits: exits.length, hires: hires.length, average_headcount: dstr(D(avg)), value: to.value, reason_null: to.reason_null, window: `${periodStart(f.period)}..${end}`, definition: TURNOVER_DEF },
      labor_cost: labor,
      revenue: { value: null, reason: "Chưa kết nối nguồn doanh thu kế toán (CRM chỉ cung cấp doanh thu đã thu cho hoa hồng)" },
      trend,
      by_unit: { rows: unitRows, total: { headcount: wf.length, fte: totalFte, employer_cost: totalCost, cost_per_fte: totalCost && !D(totalFte).isZero() ? dstr(D(totalCost).div(totalFte).toDecimalPlaces(0)) : null } },
      by_contract: byContract.rows.map((r) => ({ key: r.key, label: r.label, count: r.count, suppressed: Boolean(r.suppressed) })),
      by_tenure: byTenure.rows.map((r) => ({ key: r.key, label: r.label, count: r.count, suppressed: Boolean(r.suppressed) })),
      data_quality: quality,
      suppressed_groups: suppressedTotal,
      notes: ["Chi phí/FTE là chi phí doanh nghiệp bình quân của nhóm, không phải lương của từng cá nhân.", "Tương quan giữa làm thêm giờ và kết quả không được hiểu là quan hệ nhân quả."]
    },
    meta: { as_of: ctx.nowIso(), freshness: "fresh" as const, completeness: (Object.keys(missing).length ? "partial" : "complete") as "partial" | "complete", definition_version: "people-analytics@1", redacted_fields: redacted, missing_reasons: missing, warnings }
  };
}

// ---------- Kịch bản định biên ----------

const zScenario = z.strictObject({
  name: z.string().trim().min(3).max(120).optional(),
  period: zPeriod,
  changes: z.array(z.strictObject({ unit_id: zId, delta_headcount: z.number().int().min(-200).max(200).refine((v) => v !== 0, "Khác 0"), fte_each: z.string().regex(/^(0(\.\d{1,2})?|1(\.0{1,2})?)$/, "FTE từ 0 đến 1").default("1") })).min(1).max(20)
});

export async function computeScenario(ctx: Ctx, body: z.infer<typeof zScenario>) {
  const a = await computeAnalytics(ctx, { period: body.period, unit_id: null, employment_type: null });
  const tree = await unitTree(ctx, periodEnd(body.period));
  const canCost = ctx.has("analytics.cost");
  const base = a.data;
  const totalCost = (base.labor_cost?.employer_cost as string | null | undefined) ?? base.by_unit.total.employer_cost;
  const avgPerFte = totalCost && !D(base.fte.value).isZero() ? D(totalCost).div(base.fte.value) : null;
  let addFte = D(0);
  let addHc = 0;
  let addCost = D(0);
  const assumptions: string[] = [];
  const lines = [] as { unit_id: string; unit_name: string; delta_headcount: number; delta_fte: string; cost_per_fte: string | null; delta_cost: string | null; basis: string }[];
  let costKnown = canCost && avgPerFte !== null;
  for (const c of body.changes) {
    assertUnitInScope(ctx, tree, c.unit_id);
    const top = topUnitOf(tree, c.unit_id) ?? c.unit_id;
    const unitRow = base.by_unit.rows.find((r) => r.key === top && !r.suppressed);
    const perFte = unitRow?.cost_per_fte ? D(unitRow.cost_per_fte) : avgPerFte;
    const basis = unitRow?.cost_per_fte ? `Chi phí doanh nghiệp/FTE bình quân của ${unitRow.label} kỳ ${body.period}` : `Chi phí doanh nghiệp/FTE bình quân toàn pháp nhân kỳ ${body.period}`;
    const dFte = D(c.fte_each).mul(c.delta_headcount);
    addFte = addFte.plus(dFte);
    addHc += c.delta_headcount;
    const dCost = perFte ? perFte.mul(dFte).toDecimalPlaces(0) : null;
    if (dCost) addCost = addCost.plus(dCost);
    else costKnown = false;
    lines.push({ unit_id: c.unit_id, unit_name: tree.get(c.unit_id)?.name ?? c.unit_id, delta_headcount: c.delta_headcount, delta_fte: dstr(dFte), cost_per_fte: canCost && perFte ? dstr(perFte.toDecimalPlaces(0)) : null, delta_cost: canCost && dCost ? dstr(dCost) : null, basis });
    assumptions.push(`${c.delta_headcount > 0 ? "Tuyển thêm" : "Giảm"} ${Math.abs(c.delta_headcount)} người tại ${tree.get(c.unit_id)?.name ?? c.unit_id}, FTE mỗi người ${c.fte_each.replace(".", ",")}`);
  }
  assumptions.push(`FTE tương ứng: ${addFte.gte(0) ? "+" : ""}${dstr(addFte).replace(".", ",")}`);
  if (canCost) assumptions.push("Chi phí/FTE giữ nguyên theo bình quân kỳ gốc; chưa gồm chi phí tuyển dụng, thiết bị, đào tạo, biến động thưởng");
  assumptions.push("Kết quả là ước tính kịch bản, tách khỏi số thực tế; không phải kế hoạch đã duyệt");
  const result = {
    baseline: { headcount: base.headcount.value, fte: base.fte.value, employer_cost: canCost ? totalCost ?? null : null },
    scenario: { headcount: base.headcount.value + addHc, fte: dstr(D(base.fte.value).plus(addFte)), employer_cost: canCost && costKnown && totalCost ? dstr(D(totalCost).plus(addCost)) : null },
    delta: { headcount: addHc, fte: dstr(addFte), employer_cost: canCost && costKnown ? dstr(addCost) : null },
    lines
  };
  return { result, assumptions, redacted: canCost ? [] : ["employer_cost"] };
}

// ---------- Nhập chi phí lịch sử (T111) ----------

const IMPORT_HEADER = ["period", "unit_code", "population", "gross", "employer_contributions", "other_costs", "net"] as const;
interface ImportRow { row_no: number; period: string; unit_code: string; population: number; gross: string; employer_contributions: string; other_costs: string; net: string | null }

function parseCsv(content: string): string[][] {
  const out: string[][] = [];
  for (const line of content.replace(/^﻿/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells: string[] = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { cells.push(cur); cur = ""; } else cur += ch;
    }
    cells.push(cur);
    out.push(cells.map((c) => c.trim()));
  }
  return out;
}

async function validateImportRows(ctx: Ctx, raw: { row_no: number; cells: Record<string, string> }[]) {
  const e = ctx.requireEntity();
  const units = new Set((await ctx.q<{ code: string }>("SELECT code FROM org_units WHERE legal_entity_id = $1", [e.id])).map((u) => u.code));
  const runPeriods = new Set((await ctx.q<{ period: string }>("SELECT DISTINCT period FROM payroll_runs WHERE legal_entity_id = $1 AND run_type = 'regular' AND status NOT IN ('draft','cancelled','failed')", [e.id])).map((r) => r.period));
  const ok: ImportRow[] = [];
  const errors: { row_no: number; field: string; message: string }[] = [];
  const today = ctx.today().slice(0, 7);
  for (const r of raw) {
    const errs: { field: string; message: string }[] = [];
    for (const [k, v] of Object.entries(r.cells)) if (/^[=+\-@\t\r]/.test(v)) errs.push({ field: k, message: "Ô bắt đầu bằng ký tự công thức; không nhận" });
    const period = r.cells.period ?? "";
    if (!/^\d{4}-\d{2}$/.test(period)) errs.push({ field: "period", message: "Kỳ phải dạng YYYY-MM (không đoán định dạng ngày)" });
    else if (period >= today) errs.push({ field: "period", message: "Chỉ nhập kỳ đã kết thúc" });
    else if (runPeriods.has(period)) errs.push({ field: "period", message: "Kỳ đã có bảng lương trong hệ thống; không nhập chồng số liệu" });
    const unit = r.cells.unit_code || "*";
    if (unit !== "*" && !units.has(unit)) errs.push({ field: "unit_code", message: "Mã đơn vị không tồn tại trong pháp nhân" });
    if (!/^\d{1,6}$/.test(r.cells.population ?? "")) errs.push({ field: "population", message: "Số người phải là số nguyên không âm" });
    for (const k of ["gross", "employer_contributions", "other_costs"] as const) if (!/^\d{1,15}(\.\d{1,2})?$/.test(r.cells[k] || (k === "other_costs" ? "0" : ""))) errs.push({ field: k, message: "Số tiền dạng số, không dấu phân cách, không âm" });
    if (r.cells.net && !/^\d{1,15}(\.\d{1,2})?$/.test(r.cells.net)) errs.push({ field: "net", message: "Số tiền dạng số, không dấu phân cách" });
    if (errs.length) for (const x of errs) errors.push({ row_no: r.row_no, ...x });
    else ok.push({ row_no: r.row_no, period, unit_code: unit, population: Number(r.cells.population), gross: r.cells.gross, employer_contributions: r.cells.employer_contributions, other_costs: r.cells.other_costs || "0", net: r.cells.net || null });
  }
  return { ok, errors };
}

async function upsertHistory(ctx: Ctx, q: { query: (sql: string, p?: unknown[]) => Promise<unknown> }, rows: ImportRow[], batchId: string) {
  const e = ctx.requireEntity();
  for (const r of rows) {
    const cost = dstr(D(r.gross).plus(r.employer_contributions).plus(r.other_costs));
    await q.query(
      `INSERT INTO labor_cost_history (id, tenant_id, legal_entity_id, period, unit_key, population, gross, employer_contributions, other_costs, employer_cost, net, source, import_batch_id, created_at, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,1)
       ON CONFLICT (tenant_id, legal_entity_id, period, unit_key) DO UPDATE SET population = EXCLUDED.population, gross = EXCLUDED.gross, employer_contributions = EXCLUDED.employer_contributions, other_costs = EXCLUDED.other_costs, employer_cost = EXCLUDED.employer_cost, net = EXCLUDED.net, source = EXCLUDED.source, import_batch_id = EXCLUDED.import_batch_id, version = labor_cost_history.version + 1`,
      [newId("lch"), ctx.tenant.id, e.id, r.period, r.unit_code, r.population, r.gross, r.employer_contributions, r.other_costs, cost, r.net, "Số liệu tổng hợp nhập từ hệ thống cũ", batchId, ctx.nowIso()]
    );
  }
}

function requireImportPerm(ctx: Ctx) {
  ctx.require("analytics.cost");
  ctx.requireAny("payroll.calculate", "employee.import");
}

function batchView(b: Record<string, any>) {
  return { id: b.id, file_name: b.file_name, file_hash: b.file_hash, mapping_version: b.mapping_version, status: b.status, total_rows: b.total_rows, ok_rows: b.ok_rows, error_rows: b.error_rows, errors: b.errors, preview: b.preview, created_at: b.created_at instanceof Date ? b.created_at.toISOString() : b.created_at, committed_at: b.committed_at ? new Date(b.committed_at).toISOString() : null };
}

export async function registerAnalytics(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/overview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("overview.read");
    ctx.requireEntity();
    const q = zFilters.parse(req.query ?? {});
    const r = await computeOverview(ctx, { period: q.period ?? defaultPeriod(ctx), unit_id: q.unit_id ?? null, employment_type: q.employment_type ?? null });
    return sendOk(reply, r.data, ctx.meta(r.meta));
  });

  app.get("/api/v1/people-analytics", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("analytics.read");
    ctx.requireEntity();
    const q = zFilters.parse(req.query ?? {});
    const r = await computeAnalytics(ctx, { period: q.period ?? defaultPeriod(ctx), unit_id: q.unit_id ?? null, employment_type: q.employment_type ?? null });
    const scenarios = await ctx.q("SELECT id, name, period, result, assumptions, created_by, created_at FROM workforce_scenarios WHERE legal_entity_id = $1 ORDER BY created_at DESC LIMIT 5", [ctx.requireEntity().id]);
    return sendOk(reply, { ...r.data, scenarios: scenarios.map((s) => ({ ...s, result: ctx.has("analytics.cost") ? s.result : { ...s.result, baseline: { ...s.result.baseline, employer_cost: null }, scenario: { ...s.result.scenario, employer_cost: null }, delta: { ...s.result.delta, employer_cost: null }, lines: (s.result.lines ?? []).map((l: Record<string, unknown>) => ({ ...l, cost_per_fte: null, delta_cost: null })) }, created_at: new Date(s.created_at).toISOString() })) }, ctx.meta(r.meta));
  });

  app.get("/api/v1/workforce-scenarios", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("analytics.read");
    const e = ctx.requireEntity();
    const rows = await ctx.q("SELECT id, name, period, inputs, result, assumptions, created_by, created_at FROM workforce_scenarios WHERE legal_entity_id = $1 ORDER BY created_at DESC LIMIT 50", [e.id]);
    const canCost = ctx.has("analytics.cost");
    return sendOk(reply, rows.map((s) => ({ ...s, result: canCost ? s.result : { ...s.result, baseline: { ...s.result.baseline, employer_cost: null }, scenario: { ...s.result.scenario, employer_cost: null }, delta: { ...s.result.delta, employer_cost: null }, lines: [] }, created_at: new Date(s.created_at).toISOString() })), ctx.meta({ as_of: ctx.nowIso(), redacted_fields: canCost ? [] : ["employer_cost"] }));
  });

  app.post("/api/v1/workforce-scenarios", async (req, reply) =>
    withIdempotency(req, reply, "POST /workforce-scenarios", async () => {
      const ctx = req.ctx;
      ctx.require("analytics.read");
      const e = ctx.requireEntity();
      const body = zScenario.parse(req.body ?? {});
      assertPeriodNotFuture(ctx, body.period);
      const s = await computeScenario(ctx, body);
      const id = newId("wfs");
      const name = body.name ?? `${s.result.delta.headcount > 0 ? "+" : ""}${s.result.delta.headcount} người · kỳ ${body.period}`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO workforce_scenarios (id, tenant_id, legal_entity_id, name, period, inputs, result, assumptions, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [id, ctx.tenant.id, e.id, name, body.period, JSON.stringify(body), JSON.stringify(s.result), JSON.stringify(s.assumptions), ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "workforce_scenario.create", object_type: "workforce_scenario", object_id: id, summary: `Mô phỏng định biên ${name}` });
      });
      return { status: 201, body: { data: { id, name, period: body.period, ...s, label: "Kịch bản ước tính, tách khỏi số thực tế" }, meta: ctx.meta({ as_of: ctx.nowIso(), redacted_fields: s.redacted }) } };
    }, { required: true })
  );

  // ---- Nhập chi phí lịch sử hai pha ----
  app.get("/api/v1/labor-cost-imports", async (req, reply) => {
    const ctx = req.ctx;
    requireImportPerm(ctx);
    const e = ctx.requireEntity();
    const rows = await ctx.q("SELECT * FROM import_batches WHERE legal_entity_id = $1 AND kind = 'labor_cost_history' ORDER BY created_at DESC LIMIT 20", [e.id]);
    return sendOk(reply, rows.map(batchView), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/labor-cost-imports", async (req, reply) =>
    withIdempotency(req, reply, "POST /labor-cost-imports", async () => {
      const ctx = req.ctx;
      requireImportPerm(ctx);
      const e = ctx.requireEntity();
      const body = z.strictObject({ file_name: z.string().trim().min(1).max(200), content: z.string().min(1).max(1_000_000), mapping_version: z.literal("labor_cost_v1").default("labor_cost_v1") }).parse(req.body ?? {});
      const fileHash = `sha256:${sha256(body.content)}`;
      const existing = (await ctx.q("SELECT * FROM import_batches WHERE kind = 'labor_cost_history' AND file_hash = $1 AND mapping_version = $2", [fileHash, body.mapping_version]))[0];
      if (existing) return { status: 200, body: { data: { ...batchView(existing), deduplicated: true }, meta: ctx.meta() } };
      const grid = parseCsv(body.content);
      const header = grid[0]?.map((h) => h.toLowerCase()) ?? [];
      const missingCols = IMPORT_HEADER.filter((h) => h !== "net" && h !== "other_costs" && !header.includes(h));
      if (missingCols.length) throw new DomainError("VALIDATION_FAILED", `Thiếu cột: ${missingCols.join(", ")}`, { fieldErrors: { content: `Dòng tiêu đề cần: ${IMPORT_HEADER.join(",")}` } });
      const raw = grid.slice(1).map((cells, i) => ({ row_no: i + 2, cells: Object.fromEntries(header.map((h, j) => [h, cells[j] ?? ""])) }));
      if (raw.length > 500) throw new DomainError("VALIDATION_FAILED", "Tối đa 500 dòng mỗi lần nhập");
      const v = await validateImportRows(ctx, raw);
      const id = newId("imp");
      const errorRows = new Set(v.errors.map((x) => x.row_no)).size;
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO import_batches (id, tenant_id, legal_entity_id, kind, file_name, file_hash, mapping_version, date_format, status, total_rows, ok_rows, error_rows, errors, preview, created_by, created_at)
           VALUES ($1,$2,$3,'labor_cost_history',$4,$5,$6,'YYYY-MM','preview',$7,$8,$9,$10,$11,$12,$13)`,
          [id, ctx.tenant.id, e.id, body.file_name, fileHash, body.mapping_version, raw.length, v.ok.length, errorRows, JSON.stringify(v.errors), JSON.stringify(v.ok.slice(0, 50)), ctx.user.id, ctx.nowIso()]
        );
        await ctx.audit(q, { action: "import.preview", object_type: "import_batch", object_id: id, summary: `Xem trước nhập chi phí lịch sử: ${v.ok.length} dòng hợp lệ, ${errorRows} dòng lỗi` });
      });
      const b = (await ctx.q("SELECT * FROM import_batches WHERE id = $1", [id]))[0];
      return { status: 201, body: { data: batchView(b), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/labor-cost-imports/:id/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /labor-cost-imports/:id/commit", async () => {
      const ctx = req.ctx;
      requireImportPerm(ctx);
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = (await ctx.q("SELECT * FROM import_batches WHERE id = $1 AND legal_entity_id = $2 AND kind = 'labor_cost_history'", [id, e.id]))[0];
      if (!b) throw new DomainError("NOT_FOUND");
      if (b.status !== "preview") throw new DomainError("CONFLICT", "Lô đã được ghi; dùng thử lại phần lỗi nếu còn dòng lỗi", { context: { status: b.status } });
      const rows = b.preview as ImportRow[];
      // Kiểm tra lại tại thời điểm ghi (kỳ có thể vừa có bảng lương)
      const recheck = await validateImportRows(ctx, rows.map((r) => ({ row_no: r.row_no, cells: { period: r.period, unit_code: r.unit_code, population: String(r.population), gross: r.gross, employer_contributions: r.employer_contributions, other_costs: r.other_costs, net: r.net ?? "" } })));
      const errors = [...(b.errors as unknown[]), ...recheck.errors];
      const errorRows = new Set(errors.map((x) => (x as { row_no: number }).row_no)).size;
      await ctx.tx(async (q) => {
        await upsertHistory(ctx, q, recheck.ok, id);
        await q.query("UPDATE import_batches SET status = $2, ok_rows = $3, error_rows = $4, errors = $5, committed_at = $6 WHERE id = $1", [id, errorRows ? "partial" : "committed", recheck.ok.length, errorRows, JSON.stringify(errors), ctx.nowIso()]);
        await ctx.audit(q, { action: "import.commit", object_type: "import_batch", object_id: id, summary: `Ghi ${recheck.ok.length} dòng chi phí lịch sử; ${errorRows} dòng lỗi chờ sửa` });
      });
      const nb = (await ctx.q("SELECT * FROM import_batches WHERE id = $1", [id]))[0];
      return { status: 200, body: { data: batchView(nb), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thử lại đúng phần lỗi: chỉ nhận các số dòng đang lỗi của lô; dòng đã ghi không bị nhập lại. */
  app.post("/api/v1/labor-cost-imports/:id/retry", async (req, reply) =>
    withIdempotency(req, reply, "POST /labor-cost-imports/:id/retry", async () => {
      const ctx = req.ctx;
      requireImportPerm(ctx);
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ rows: z.array(z.strictObject({ row_no: z.number().int().min(2), period: z.string().max(10), unit_code: z.string().max(40).default("*"), population: z.string().max(10), gross: z.string().max(25), employer_contributions: z.string().max(25), other_costs: z.string().max(25).default("0"), net: z.string().max(25).default("") })).min(1).max(500) }).parse(req.body ?? {});
      const b = (await ctx.q("SELECT * FROM import_batches WHERE id = $1 AND legal_entity_id = $2 AND kind = 'labor_cost_history'", [id, e.id]))[0];
      if (!b) throw new DomainError("NOT_FOUND");
      if (b.status !== "partial") throw new DomainError("CONFLICT", "Chỉ thử lại lô đã ghi một phần (còn dòng lỗi)", { context: { status: b.status } });
      const errs = b.errors as { row_no: number; field: string; message: string }[];
      const failed = new Set(errs.map((x) => x.row_no));
      const notFailed = body.rows.filter((r) => !failed.has(r.row_no)).map((r) => r.row_no);
      if (notFailed.length) throw new DomainError("VALIDATION_FAILED", `Dòng ${notFailed.join(", ")} không nằm trong danh sách lỗi; không nhập lại dòng đã ghi`);
      const v = await validateImportRows(ctx, body.rows.map((r) => ({ row_no: r.row_no, cells: { period: r.period, unit_code: r.unit_code, population: r.population, gross: r.gross, employer_contributions: r.employer_contributions, other_costs: r.other_costs, net: r.net } })));
      const fixed = new Set(v.ok.map((r) => r.row_no));
      const remaining = [...errs.filter((x) => !fixed.has(x.row_no) && !body.rows.some((r) => r.row_no === x.row_no)), ...v.errors];
      const remainingRows = new Set(remaining.map((x) => x.row_no)).size;
      await ctx.tx(async (q) => {
        await upsertHistory(ctx, q, v.ok, id);
        await q.query("UPDATE import_batches SET status = $2, ok_rows = ok_rows + $3, error_rows = $4, errors = $5, preview = preview || $6::jsonb WHERE id = $1", [id, remainingRows ? "partial" : "committed", v.ok.length, remainingRows, JSON.stringify(remaining), JSON.stringify(v.ok)]);
        await ctx.audit(q, { action: "import.retry", object_type: "import_batch", object_id: id, summary: `Thử lại ${body.rows.length} dòng lỗi: ${v.ok.length} dòng đã ghi, còn ${remainingRows} dòng lỗi` });
      });
      const nb = (await ctx.q("SELECT * FROM import_batches WHERE id = $1", [id]))[0];
      return { status: 200, body: { data: batchView(nb), meta: ctx.meta() } };
    }, { required: true })
  );
}
