/**
 * Tiện ích dùng chung của nhóm G7: ngữ cảnh quyền cho job (dựng lại từ membership hiện tại, không tin payload),
 * kỳ tháng, ảnh nhân sự tại ngày, cây đơn vị, nguồn chi phí (bảng lương trong hệ thống hoặc lịch sử nhập),
 * độ phủ KPI. Mọi hàm nhận ctx đã có phạm vi; thiếu dữ liệu trả null + lý do (không thay bằng 0).
 */
import type { FastifyRequest } from "fastify";
import { DomainError } from "@taki/contracts";
import { D, dstr, dsum, laborCost } from "@taki/domain";
import type { ClaimedJob, RuntimeDeps } from "@taki/runtime";
import { buildCtx, type Ctx } from "../../context";
import type { AppConfig } from "../../config";
import { privacyThreshold } from "../../lib/scope";

// ---------- Ngữ cảnh cho job ----------

/**
 * Dựng ctx của người yêu cầu tại thời điểm job chạy: đọc lại membership, vai trò, phạm vi, pháp nhân (T008, T005).
 * Thành viên bị thu hồi hoặc pháp nhân ngoài phạm vi → ném SCOPE_DENIED (job kết thúc invalid_scope).
 */
export async function ctxForJob(deps: RuntimeDeps, job: ClaimedJob): Promise<Ctx> {
  const userId = job.created_by ?? (job.payload?.requested_by as string | undefined);
  if (!userId) throw new DomainError("SCOPE_DENIED", "Job không có người yêu cầu");
  const session = { id: `job:${job.id}`, user_id: userId, tenant_id: job.tenant_id, legal_entity_id: job.legal_entity_id, mfa_verified_at: null, last_seen_at: null };
  const config = { appMode: deps.appMode } as AppConfig;
  const ctx = await buildCtx({ id: `req_${job.id}` } as unknown as FastifyRequest, { db: deps.db, clock: deps.clock, config }, session);
  if (job.legal_entity_id && !ctx.entity) throw new DomainError("SCOPE_DENIED", "Pháp nhân không còn trong phạm vi của người yêu cầu");
  return ctx;
}

// ---------- Kỳ ----------

export function periodOf(date: string): string {
  return date.slice(0, 7);
}

export function shiftPeriod(p: string, delta: number): string {
  const [y, m] = p.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

export function periodStart(p: string): string {
  return `${p}-01`;
}

export function periodEnd(p: string): string {
  const [y, m] = p.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${p}-${String(last).padStart(2, "0")}`;
}

export function periodsBack(p: string, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(shiftPeriod(p, -i));
  return out;
}

/** Kỳ mặc định: tháng vừa kết thúc theo ngày nghiệp vụ hôm nay. */
export function defaultPeriod(ctx: Ctx): string {
  return shiftPeriod(periodOf(ctx.today()), -1);
}

export function assertPeriodNotFuture(ctx: Ctx, p: string) {
  if (p > periodOf(ctx.today())) throw new DomainError("VALIDATION_FAILED", "Kỳ ở tương lai chưa có dữ liệu", { fieldErrors: { period: "Chọn kỳ đã qua hoặc kỳ hiện tại" } });
}

// ---------- Cây đơn vị ----------

export interface UnitNode { id: string; code: string; name: string; parent_id: string | null }

export async function unitTree(ctx: Ctx, date: string): Promise<Map<string, UnitNode>> {
  const e = ctx.requireEntity();
  const rows = await ctx.q<UnitNode>(
    `SELECT u.id, u.code, r.name, r.parent_id FROM org_units u
       JOIN LATERAL (SELECT name, parent_id FROM org_unit_revisions x WHERE x.unit_id = u.id AND x.valid_from <= $2 AND (x.valid_to IS NULL OR x.valid_to > $2) ORDER BY x.valid_from DESC LIMIT 1) r ON true
      WHERE u.legal_entity_id = $1`,
    [e.id, date]
  );
  return new Map(rows.map((r) => [r.id, r]));
}

/** Khối cấp 1 (con trực tiếp của gốc) chứa đơn vị; đơn vị gốc trả về chính nó. */
export function topUnitOf(tree: Map<string, UnitNode>, unitId: string | null): string | null {
  if (!unitId) return null;
  let cur = tree.get(unitId);
  const guard = tree.size + 2;
  for (let i = 0; cur && i < guard; i++) {
    const parent = cur.parent_id ? tree.get(cur.parent_id) : undefined;
    if (!parent) return cur.id;
    if (!parent.parent_id) return cur.id;
    cur = parent;
  }
  return unitId;
}

export function descendantsOf(tree: Map<string, UnitNode>, unitId: string): Set<string> {
  const out = new Set<string>([unitId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const u of tree.values()) if (u.parent_id && out.has(u.parent_id) && !out.has(u.id)) { out.add(u.id); grew = true; }
  }
  return out;
}

/** Kiểm tra đơn vị lọc thuộc pháp nhân và nằm trong phạm vi được giao (T005: lọc vượt phạm vi bị chặn). */
export function assertUnitInScope(ctx: Ctx, tree: Map<string, UnitNode>, unitId: string | null | undefined) {
  if (!unitId) return;
  if (!tree.has(unitId)) throw new DomainError("NOT_FOUND", "Không có đơn vị này trong pháp nhân đang chọn");
  if (ctx.scope.mode === "self") throw new DomainError("SCOPE_DENIED", "Phạm vi của bạn chỉ gồm hồ sơ của chính mình");
  if (ctx.scope.mode === "units" && !(ctx.scope.unit_ids ?? []).includes(unitId)) throw new DomainError("SCOPE_DENIED", "Đơn vị nằm ngoài phạm vi được giao", { context: { unit_id: unitId } });
}

// ---------- Ảnh nhân sự tại ngày ----------

export interface WorkforceRow {
  employment_id: string;
  employee_code: string;
  employment_type: string;
  hire_date: string;
  exit_date: string | null;
  last_work_date: string | null;
  unit_id: string | null;
  position_id: string | null;
  fte: string;
}

function inScope(ctx: Ctx, r: { employment_id: string; unit_id: string | null }): boolean {
  if (ctx.scope.mode === "entity") return true;
  if (ctx.scope.mode === "self") return r.employment_id === ctx.scope.employment_id;
  return Boolean(r.unit_id && (ctx.scope.unit_ids ?? []).includes(r.unit_id));
}

/**
 * Người đang có quan hệ lao động tại ngày `date` (hire_date ≤ date < exit_date), kèm phân công hiệu lực tại ngày.
 * Phạm vi đơn vị áp theo đơn vị tại chính ngày đó (quản lý thấy lịch sử đội của mình, không thấy đội khác).
 */
export async function workforceAt(ctx: Ctx, date: string, unitFilter?: Set<string> | null): Promise<WorkforceRow[]> {
  const e = ctx.requireEntity();
  const rows = await ctx.q<WorkforceRow>(
    `SELECT em.id AS employment_id, em.employee_code, em.employment_type, em.hire_date::text AS hire_date, em.exit_date::text AS exit_date, em.last_work_date::text AS last_work_date,
            COALESCE(a0.unit_id, a1.unit_id) AS unit_id, COALESCE(a0.position_id, a1.position_id) AS position_id, COALESCE(a0.fte, a1.fte, 1)::text AS fte
       FROM employments em
       LEFT JOIN LATERAL (SELECT unit_id, position_id, fte FROM assignments x WHERE x.employment_id = em.id AND x.valid_from <= $2 AND (x.valid_to IS NULL OR x.valid_to > $2) ORDER BY x.valid_from DESC LIMIT 1) a0 ON true
       LEFT JOIN LATERAL (SELECT unit_id, position_id, fte FROM assignments y WHERE y.employment_id = em.id ORDER BY y.valid_from LIMIT 1) a1 ON true
      WHERE em.legal_entity_id = $1 AND em.hire_date <= $2 AND (em.exit_date IS NULL OR em.exit_date > $2) AND em.status <> 'prehire'
      ORDER BY em.employee_code`,
    [e.id, date]
  );
  return rows.filter((r) => inScope(ctx, r) && (!unitFilter || (r.unit_id !== null && unitFilter.has(r.unit_id))));
}

/** Người nghỉ trong kỳ: ngày làm việc cuối nằm trong kỳ (đơn vị tại ngày làm việc cuối). */
export async function exitsIn(ctx: Ctx, p: string, unitFilter?: Set<string> | null): Promise<WorkforceRow[]> {
  const e = ctx.requireEntity();
  const rows = await ctx.q<WorkforceRow & { lwd: string }>(
    `SELECT em.id AS employment_id, em.employee_code, em.employment_type, em.hire_date::text AS hire_date, em.exit_date::text AS exit_date, em.last_work_date::text AS last_work_date,
            COALESCE(em.last_work_date, em.exit_date - 1)::text AS lwd, a.unit_id, a.position_id, COALESCE(a.fte, 1)::text AS fte
       FROM employments em
       LEFT JOIN LATERAL (SELECT unit_id, position_id, fte FROM assignments x WHERE x.employment_id = em.id AND x.valid_from <= COALESCE(em.last_work_date, em.exit_date - 1) ORDER BY x.valid_from DESC LIMIT 1) a ON true
      WHERE em.legal_entity_id = $1 AND em.exit_date IS NOT NULL AND COALESCE(em.last_work_date, em.exit_date - 1) BETWEEN $2::date AND $3::date`,
    [e.id, periodStart(p), periodEnd(p)]
  );
  return rows.filter((r) => inScope(ctx, r) && (!unitFilter || (r.unit_id !== null && unitFilter.has(r.unit_id))));
}

export function fteSum(rows: { fte: string }[]): string {
  return dstr(dsum(rows.map((r) => r.fte ?? "0")));
}

// ---------- Nhóm nhỏ ----------

export interface GroupRow { key: string; label: string; count: number; fte?: string; employer_cost?: string | null; gross?: string | null; suppressed?: boolean }

/** Ẩn/gộp nhóm dưới ngưỡng riêng tư (T116); áp cho UI, export và agent. */
export function suppress(ctx: Ctx, rows: GroupRow[]): { rows: GroupRow[]; suppressed: number } {
  const threshold = privacyThreshold(ctx);
  const small = rows.filter((r) => r.count < threshold);
  if (!small.length) return { rows, suppressed: 0 };
  const big = rows.filter((r) => r.count >= threshold);
  const count = small.reduce((a, r) => a + r.count, 0);
  const merged: GroupRow = { key: "_merged", label: `Khác (đã gộp ${small.length} nhóm nhỏ)`, count, suppressed: true };
  if (small.every((r) => r.fte !== undefined)) merged.fte = dstr(dsum(small.map((r) => r.fte ?? "0")));
  if (small.some((r) => r.employer_cost !== undefined)) {
    const costs = small.map((r) => r.employer_cost);
    merged.employer_cost = costs.every((c) => c !== null && c !== undefined) ? dstr(dsum(costs as string[])) : null;
    const gross = small.map((r) => r.gross);
    merged.gross = gross.every((c) => c !== null && c !== undefined) ? dstr(dsum(gross as string[])) : null;
  }
  // Gộp vẫn dưới ngưỡng → ẩn hẳn (không trả số)
  return { rows: count >= threshold ? [...big, merged] : big, suppressed: small.length };
}

// ---------- Chi phí nhân sự ----------

export interface CostPoint {
  period: string;
  source: "payroll_run" | "history" | null;
  run_id: string | null;
  run_status: string | null;
  final: boolean;
  population: number | null;
  gross: string | null;
  net: string | null;
  employer_contributions: string | null;
  employer_cost: string | null;
  source_label: string;
}

interface RunRow { id: string; period: string; status: string; version: number; totals: Record<string, any> | null; calculated_at: string | null; locked_at: string | null }

/** Kỳ lương thường (regular) mới nhất của tháng, không tính kỳ ngoài chu kỳ (hoa hồng quý). */
export async function regularRun(ctx: Ctx, p: string): Promise<RunRow | null> {
  const e = ctx.requireEntity();
  return (await ctx.q<RunRow>(
    `SELECT id, period, status, version, totals, calculated_at::text, locked_at::text FROM payroll_runs
      WHERE legal_entity_id = $1 AND period = $2 AND run_type = 'regular' AND status NOT IN ('draft','cancelled','failed','calculating') AND superseded_by IS NULL
      ORDER BY version DESC LIMIT 1`,
    [e.id, p]
  ))[0] ?? null;
}

/**
 * Chi phí doanh nghiệp = gross + phần doanh nghiệp đóng + chi phí khác được định nghĩa (laborCost); không phải net (T115).
 * Nguồn: kỳ lương thường trong hệ thống; nếu chưa có thì số tổng hợp lịch sử nhập từ hệ thống cũ (ghi rõ nguồn).
 */
export async function costSeries(ctx: Ctx, periods: string[]): Promise<CostPoint[]> {
  const e = ctx.requireEntity();
  const hist = await ctx.q<{ period: string; population: number; gross: string; employer_contributions: string; other_costs: string; net: string | null; source: string }>(
    "SELECT period, population, gross::text, employer_contributions::text, other_costs::text, net::text, source FROM labor_cost_history WHERE legal_entity_id = $1 AND unit_key = '*' AND period = ANY($2)",
    [e.id, periods]
  );
  const out: CostPoint[] = [];
  for (const p of periods) {
    const run = await regularRun(ctx, p);
    if (run?.totals) {
      const t = run.totals;
      const contrib = String(t.insurance_employer ?? "0");
      out.push({ period: p, source: "payroll_run", run_id: run.id, run_status: run.status, final: run.status === "locked", population: Number(t.population ?? 0), gross: String(t.gross), net: String(t.net), employer_contributions: contrib, employer_cost: laborCost({ gross: String(t.gross), employer_contributions: contrib, other_defined_costs: "0" }), source_label: run.status === "locked" ? "Bảng lương đã khoá" : "Bảng lương đã tính, chưa khoá (dự kiến)" });
      continue;
    }
    const h = hist.find((x) => x.period === p);
    if (h) {
      out.push({ period: p, source: "history", run_id: null, run_status: null, final: true, population: h.population, gross: dstr(h.gross), net: h.net === null ? null : dstr(h.net), employer_contributions: dstr(h.employer_contributions), employer_cost: laborCost({ gross: h.gross, employer_contributions: h.employer_contributions, other_defined_costs: h.other_costs }), source_label: h.source });
      continue;
    }
    out.push({ period: p, source: null, run_id: null, run_status: null, final: false, population: null, gross: null, net: null, employer_contributions: null, employer_cost: null, source_label: "Chưa có bảng lương hoặc số liệu lịch sử cho kỳ này" });
  }
  return out;
}

/** Kỳ có số người được trả lương dưới ngưỡng riêng tư: không trả tổng tiền (tránh suy ra lương cá nhân, T116). */
export function guardSmallCost(ctx: Ctx, points: CostPoint[]): CostPoint[] {
  const th = privacyThreshold(ctx);
  return points.map((p) => (p.population !== null && p.population < th && p.source !== null ? { ...p, gross: null, net: null, employer_contributions: null, employer_cost: null, source_label: `Nhóm ${p.population} người, dưới ngưỡng riêng tư ${th}; đã ẩn tổng tiền` } : p));
}

/** Chi phí theo khối từ dòng tính lương của kỳ (chỉ người trong phạm vi); nhóm nhỏ được gộp ở bước suppress. */
export async function unitCosts(ctx: Ctx, runId: string, tree: Map<string, UnitNode>, date: string, unitSet?: Set<string> | null): Promise<Map<string, { gross: string; employer_cost: string; count: number }>> {
  const params: unknown[] = [runId, date];
  const rows = await ctx.q<{ employment_id: string; totals: Record<string, any>; unit_id: string | null }>(
    `SELECT pc.employment_id, pc.totals, a.unit_id FROM payroll_calculations pc
       LEFT JOIN LATERAL (SELECT unit_id FROM assignments x WHERE x.employment_id = pc.employment_id AND x.valid_from <= $2 ORDER BY x.valid_from DESC LIMIT 1) a ON true
      WHERE pc.run_id = $1`,
    params
  );
  const acc = new Map<string, { gross: string[]; cost: string[] }>();
  for (const r of rows) {
    if (!inScope(ctx, r)) continue;
    if (unitSet && !(r.unit_id && unitSet.has(r.unit_id))) continue;
    const top = topUnitOf(tree, r.unit_id) ?? "_none";
    const g = acc.get(top) ?? { gross: [], cost: [] };
    g.gross.push(String(r.totals.gross ?? "0"));
    g.cost.push(laborCost({ gross: String(r.totals.gross ?? "0"), employer_contributions: String(r.totals.insurance_employer ?? "0"), other_defined_costs: "0" }));
    acc.set(top, g);
  }
  const out = new Map<string, { gross: string; employer_cost: string; count: number }>();
  for (const [k, v] of acc) out.set(k, { gross: dstr(dsum(v.gross)), employer_cost: dstr(dsum(v.cost)), count: v.gross.length });
  return out;
}

// ---------- KPI ----------

export interface KpiCoverage { value: string | null; numerator: number; denominator: number; reason_null: string | null; missing_units: { unit_id: string | null; name: string; count: number }[] }

/** % thẻ KPI của kỳ có độ phủ dữ liệu 100% (bản mới nhất mỗi người, trong phạm vi). Chưa có thẻ → null + lý do. */
export async function kpiCoverage(ctx: Ctx, p: string, tree?: Map<string, UnitNode>, unitFilter?: Set<string> | null): Promise<KpiCoverage> {
  const e = ctx.requireEntity();
  const params: unknown[] = [e.id, p, periodEnd(p)];
  const filter = await ctx.empFilter("s.employment_id", params);
  const rows = await ctx.q<{ employment_id: string; coverage: string | null; score_status: string | null; unit_id: string | null }>(
    `SELECT DISTINCT ON (s.employment_id) s.employment_id, s.coverage::text AS coverage, s.score_status, a.unit_id
       FROM scorecards s
       LEFT JOIN LATERAL (SELECT unit_id FROM assignments x WHERE x.employment_id = s.employment_id AND x.valid_from <= $3 ORDER BY x.valid_from DESC LIMIT 1) a ON true
      WHERE s.legal_entity_id = $1 AND s.period = $2${filter}
      ORDER BY s.employment_id, s.version DESC`,
    params
  );
  const scoped = unitFilter ? rows.filter((r) => r.unit_id && unitFilter.has(r.unit_id)) : rows;
  if (!scoped.length) return { value: null, numerator: 0, denominator: 0, reason_null: `Chưa có thẻ KPI kỳ ${p} trong phạm vi (nhóm hiệu suất chưa giao KPI)`, missing_units: [] };
  // "Đủ dữ liệu" = điểm đã chốt được (score_status final): độ phủ 100% và không KPI tạm tính (mẫu nhỏ, nguồn cũ, đang phản biện)
  const isFull = (r: { coverage: string | null; score_status: string | null }) => r.score_status === "final" && r.coverage !== null && D(r.coverage).gte(1);
  const full = scoped.filter(isFull);
  const missing = new Map<string, number>();
  for (const r of scoped) if (!isFull(r)) {
    const top = tree ? topUnitOf(tree, r.unit_id) : r.unit_id;
    missing.set(top ?? "_none", (missing.get(top ?? "_none") ?? 0) + 1);
  }
  return {
    value: dstr(D(full.length).div(scoped.length)),
    numerator: full.length,
    denominator: scoped.length,
    reason_null: null,
    missing_units: [...missing.entries()].map(([k, n]) => ({ unit_id: k === "_none" ? null : k, name: tree?.get(k)?.name ?? "Chưa gán đơn vị", count: n }))
  };
}

export const EXCEPTION_LABELS: Record<string, string> = {
  MISSING_OUT: "thiếu giờ ra",
  MISSING_IN: "thiếu giờ vào",
  NO_LOG: "không có log",
  SHIFT_MISMATCH: "sai ca",
  DOUBLE_IN: "trùng chấm công",
  DOUBLE_OUT: "trùng chấm công",
  LATE: "đi muộn",
  EARLY_LEAVE: "về sớm",
  OUTSIDE_GEOFENCE: "ngoài địa điểm"
};

export function ratio(n: number, d: number): string | null {
  if (d <= 0) return null;
  return dstr(D(n).div(d).toDecimalPlaces(6));
}

export function changeRatio(cur: string | null, prev: string | null): string | null {
  if (cur === null || prev === null || D(prev).isZero()) return null;
  return dstr(D(cur).minus(prev).div(prev).toDecimalPlaces(6));
}
