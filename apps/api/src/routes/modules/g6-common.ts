/**
 * G6 · nền chung cho báo cáo (M02, M03, M26, M27, M28, M33): bộ lọc kỳ theo timezone, phạm vi báo cáo, bộ nạp dữ liệu nguồn.
 * Nguyên tắc (đặc tả mục 13, AC21-AC23):
 * - Mọi số chỉ tính trên bản ghi đọc được (lib/access.ts) và người phụ trách nằm trong reportMemberScope; bản ghi test bị loại.
 * - Kỳ báo cáo tính theo timezone chọn (periodBounds): biên kỳ là 00:00 giờ địa phương đổi sang UTC.
 * - Doanh số chốt theo LẦN ĐÓNG HỢP LỆ CUỐI (opportunity_closures; lần mở lại làm mất hiệu lực lần đóng trước).
 * - Tiền thực thu = thu ròng theo kỳ giao dịch tiền, tính từ sổ payment_events (sự kiện trùng không cộng, sai thứ tự không ghi đè).
 * - Thiếu dữ liệu trả null + lý do; tỷ lệ mẫu số 0 trả null ("Chưa có dữ liệu").
 * Drill-down dùng CHÍNH các bộ nạp này nên tổng danh sách nguồn luôn khớp con số hiển thị.
 */
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, D, dayOfWeek, dstr, foldPaymentLedger, localParts, opportunityRisks, periodBounds, type PaymentEventIn, type PeriodKind } from "@taki/domain";
import type { Ctx } from "../../context";
import { activityVisibilitySql, leadVisibilitySql, opportunityVisibilitySql, reportMemberScope } from "../../lib/access";
import { dateStr, iso, money } from "../../http";

export const DEFINITION_VERSION = "g6.metrics.v1";
export const FORECAST_DEFINITION_VERSION = "forecast.v1";

export type ReportKind = Extract<PeriodKind, "month" | "week" | "quarter">;

export interface ReportFilters {
  period: string;
  kind: ReportKind;
  tz: string;
  team: string | null;
  member: string | null;
  currency: string;
  from: string;
  to: string;
  fromDate: string;
  toDate: string;
  label: string;
  /** Kỳ đang chứa "hôm nay" theo timezone chọn. */
  isCurrent: boolean;
  today: string;
}

export interface ReportScope {
  level: "self" | "team" | "org";
  /** null = toàn doanh nghiệp (không giới hạn người phụ trách). */
  memberIds: string[] | null;
  teamIds: string[] | null;
  team: string | null;
  member: string | null;
}

const zQuery = z.object({
  period: z.string().trim().max(12).optional(),
  kind: z.enum(["month", "week", "quarter"]).optional(),
  tz: z.string().trim().max(64).optional(),
  team: z.string().trim().max(80).optional(),
  member: z.string().trim().max(80).optional(),
  currency: z.string().trim().regex(/^[A-Z]{3}$/, "Mã tiền tệ 3 chữ cái").optional()
});

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** Kỳ mặc định chứa ngày `date` (YYYY-MM-DD). */
export function periodKeyOf(kind: ReportKind, date: string): string {
  if (kind === "month") return date.slice(0, 7);
  if (kind === "quarter") return `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
  const dow = dayOfWeek(date);
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}

export function previousPeriod(kind: ReportKind, period: string): string {
  if (kind === "week") return addDays(period, -7);
  if (kind === "month") {
    const [y, m] = period.split("-").map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  }
  const [y, q] = period.split("-Q").map(Number);
  return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`;
}

function dmShort(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

export function periodLabel(kind: ReportKind, period: string, fromDate: string, toDate: string): string {
  if (kind === "month") return `Tháng ${period.slice(5, 7)}/${period.slice(0, 4)}`;
  if (kind === "quarter") return `Quý ${period.slice(6)}/${period.slice(0, 4)}`;
  return `Tuần ${dmShort(fromDate)} - ${dmShort(addDays(toDate, -1))}/${addDays(toDate, -1).slice(0, 4)}`;
}

function normalizePeriod(kind: ReportKind, raw: string | undefined, today: string): string {
  if (!raw) return periodKeyOf(kind, today);
  if (kind === "month" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return raw;
  if (kind === "quarter" && /^\d{4}-Q[1-4]$/.test(raw)) return raw;
  if (kind === "week" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) return periodKeyOf("week", raw);
  const hint = kind === "month" ? "YYYY-MM" : kind === "quarter" ? "YYYY-Qn" : "YYYY-MM-DD (ngày trong tuần)";
  throw new DomainError("VALIDATION_FAILED", `Kỳ báo cáo không hợp lệ, cần dạng ${hint}`, { fieldErrors: { period: `Dạng ${hint}` } });
}

/** Đọc bộ lọc kỳ/timezone/đội/tiền tệ từ query. Đội và người chỉ là bộ lọc, quyền được kiểm ở resolveScope. */
export function parseFilters(ctx: Ctx, query: unknown, opts: { forceKind?: ReportKind } = {}): ReportFilters {
  const q = zQuery.parse(query ?? {});
  const tz = q.tz || ctx.tenant.timezone || "Asia/Ho_Chi_Minh";
  if (!validTimeZone(tz)) throw new DomainError("VALIDATION_FAILED", "Timezone không hợp lệ (dùng tên IANA, ví dụ Asia/Ho_Chi_Minh)", { fieldErrors: { tz: "Timezone IANA không hợp lệ" } });
  const kind = opts.forceKind ?? q.kind ?? "month";
  const today = localParts(ctx.now(), tz).date;
  const period = normalizePeriod(kind, q.period, today);
  const b = periodBounds(kind, period, tz);
  return {
    period,
    kind,
    tz,
    team: q.team || null,
    member: q.member || null,
    currency: q.currency || String(ctx.setting("default_currency", "VND")),
    from: b.from,
    to: b.to,
    fromDate: b.fromDate,
    toDate: b.toDate,
    label: periodLabel(kind, period, b.fromDate, b.toDate),
    isCurrent: b.fromDate <= today && today < b.toDate,
    today
  };
}

export function withPeriod(f: ReportFilters, period: string): ReportFilters {
  const b = periodBounds(f.kind, period, f.tz);
  return { ...f, period, from: b.from, to: b.to, fromDate: b.fromDate, toDate: b.toDate, label: periodLabel(f.kind, period, b.fromDate, b.toDate), isCurrent: b.fromDate <= f.today && f.today < b.toDate };
}

export async function teamMemberIds(ctx: Ctx, teamId: string): Promise<string[]> {
  const rows = await ctx.q<{ id: string }>("SELECT member_id AS id FROM team_memberships WHERE team_id = $1 UNION SELECT id FROM members WHERE team_id = $1", [teamId]);
  return rows.map((r) => r.id);
}

/** Phạm vi báo cáo = reportMemberScope ∩ bộ lọc đội/người. Đội ngoài phạm vi → 403, người ngoài phạm vi → 404. */
export async function resolveScope(ctx: Ctx, f: { team: string | null; member: string | null }): Promise<ReportScope> {
  const base = await reportMemberScope(ctx);
  let memberIds = base.member_ids;
  if (f.team) {
    const t = (await ctx.q<{ id: string }>("SELECT id FROM teams WHERE id = $1", [f.team]))[0];
    if (!t) throw new DomainError("NOT_FOUND", "Không thấy đội trong doanh nghiệp này");
    if (base.level === "self") throw new DomainError("SCOPE_DENIED", "Bạn chỉ xem được số liệu cá nhân");
    if (base.level === "team" && !(base.team_ids ?? []).includes(f.team)) throw new DomainError("SCOPE_DENIED", "Đội ngoài phạm vi báo cáo của bạn");
    const tm = await teamMemberIds(ctx, f.team);
    memberIds = memberIds ? memberIds.filter((id) => tm.includes(id)) : tm;
  }
  if (f.member) {
    if (memberIds && !memberIds.includes(f.member)) throw new DomainError("NOT_FOUND", "Không thấy người này trong phạm vi báo cáo");
    const m = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = $1", [f.member]))[0];
    if (!m) throw new DomainError("NOT_FOUND");
    memberIds = [f.member];
  }
  return { level: base.level, memberIds, teamIds: base.team_ids, team: f.team, member: f.member };
}

export function pushParam(params: unknown[], v: unknown): string {
  params.push(v);
  return `$${params.length}`;
}

/** Điều kiện "người phụ trách thuộc phạm vi". */
export function ownerCond(col: string, scope: ReportScope, params: unknown[]): string {
  if (!scope.memberIds) return "TRUE";
  return `${col} = ANY(${pushParam(params, scope.memberIds)})`;
}

export function localDate(at: string, tz: string): string {
  return localParts(at, tz).date;
}

// ------------------------------------------------------------------ Cơ hội đóng trong kỳ (lần đóng hợp lệ cuối)

export interface ClosedRow {
  id: string;
  code: string;
  name: string;
  customer_id: string;
  customer_name: string;
  owner_id: string;
  team_id: string | null;
  pipeline_id: string;
  product_interest: string | null;
  source_lead_id: string | null;
  outcome: "won" | "lost";
  amount: string | null;
  currency: string;
  closed_at: string;
  closed_local_date: string;
  closure_id: string | null;
  reason_code: string | null;
}

/**
 * Cơ hội có lần đóng hợp lệ cuối (thắng/mất, chưa bị mở lại) nằm trong [from, to) theo timezone chọn.
 * Cơ hội không có dòng opportunity_closures (dữ liệu cũ) dùng closed_at/agreed_amount trên cơ hội.
 * opts.all = true: tổng hợp toàn doanh nghiệp không lọc người phụ trách (chỉ dùng cho quyền report.marketing).
 */
export async function loadClosed(ctx: Ctx, f: Pick<ReportFilters, "from" | "to" | "tz">, scope: ReportScope | null, opts: { all?: boolean } = {}): Promise<ClosedRow[]> {
  const params: unknown[] = [f.from, f.to];
  const vis = opts.all ? "TRUE" : opportunityVisibilitySql(ctx, "o", params);
  const own = opts.all || !scope ? "TRUE" : ownerCond("o.owner_id", scope, params);
  const rows = await ctx.q<any>(
    `WITH lc AS (
       SELECT DISTINCT ON (c.opportunity_id) c.opportunity_id, c.id, c.outcome, c.amount, c.currency, c.closed_at, c.reason_code
       FROM opportunity_closures c ORDER BY c.opportunity_id, c.closed_at DESC, c.id DESC
     )
     SELECT o.id, o.code, o.name, o.customer_id, cu.display_name AS customer_name, o.owner_id, o.team_id, o.pipeline_id, o.product_interest, o.source_lead_id,
       COALESCE(lc.outcome, o.status) AS outcome,
       COALESCE(lc.closed_at, o.closed_at) AS closed_at,
       lc.id AS closure_id,
       CASE WHEN COALESCE(lc.outcome, o.status) = 'won' THEN COALESCE(lc.amount, o.agreed_amount) ELSE COALESCE(lc.amount, o.amount) END AS amount,
       COALESCE(lc.currency, o.currency) AS currency,
       COALESCE(lc.reason_code, o.close_reason_code) AS reason_code
     FROM opportunities o
     JOIN customers cu ON cu.id = o.customer_id
     LEFT JOIN lc ON lc.opportunity_id = o.id
     WHERE o.is_test = false AND cu.is_test = false
       AND ((lc.id IS NOT NULL AND lc.outcome IN ('won','lost')) OR (lc.id IS NULL AND o.status IN ('won','lost') AND o.closed_at IS NOT NULL))
       AND COALESCE(lc.closed_at, o.closed_at) >= $1 AND COALESCE(lc.closed_at, o.closed_at) < $2
       AND ${own} AND ${vis}
     ORDER BY COALESCE(lc.closed_at, o.closed_at), o.code`,
    params
  );
  return rows.map((r) => {
    const closedAt = iso(r.closed_at)!;
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      customer_id: r.customer_id,
      customer_name: r.customer_name,
      owner_id: r.owner_id,
      team_id: r.team_id,
      pipeline_id: r.pipeline_id,
      product_interest: r.product_interest,
      source_lead_id: r.source_lead_id,
      outcome: r.outcome,
      amount: money(r.amount),
      currency: r.currency,
      closed_at: closedAt,
      closed_local_date: localDate(closedAt, f.tz),
      closure_id: r.closure_id,
      reason_code: r.reason_code
    };
  });
}

export interface RevenueSummary {
  value: string;
  count: number;
  won_count: number;
  missing_amount: { id: string; code: string }[];
  other_currency: { id: string; code: string; currency: string }[];
}

/** Doanh số chốt = Σ agreed_amount trước thuế của cơ hội thắng, theo tiền tệ; thiếu giá trị không thay bằng 0. */
export function revenueOf(closed: ClosedRow[], currency: string): RevenueSummary {
  const won = closed.filter((r) => r.outcome === "won");
  const cur = won.filter((r) => r.currency === currency);
  const known = cur.filter((r) => r.amount !== null);
  return {
    value: dstr(known.reduce((a, r) => a.plus(D(r.amount!)), D(0))),
    count: known.length,
    won_count: won.length,
    missing_amount: cur.filter((r) => r.amount === null).map((r) => ({ id: r.id, code: r.code })),
    other_currency: won.filter((r) => r.currency !== currency).map((r) => ({ id: r.id, code: r.code, currency: r.currency }))
  };
}

export interface WinRate {
  value: number | null;
  numerator: number;
  denominator: number;
  reason_null: string | null;
}

/** Tỷ lệ thắng theo kỳ đóng = thắng / (thắng + mất) đóng trong kỳ. Mẫu số 0 → null (AC21). */
/** Lead rác/chưa đủ điều kiện đóng với lý do not_qualified không tính là cơ hội mất (đặc tả mục 9). */
export function countsInWinRate(r: Pick<ClosedRow, "outcome" | "reason_code">): boolean {
  return !(r.outcome === "lost" && r.reason_code === "not_qualified");
}

export function winRateOf(closed: ClosedRow[]): WinRate {
  const counted = closed.filter(countsInWinRate);
  const won = counted.filter((r) => r.outcome === "won").length;
  const den = counted.filter((r) => r.outcome === "won" || r.outcome === "lost").length;
  return { value: den === 0 ? null : won / den, numerator: won, denominator: den, reason_null: den === 0 ? "Chưa có dữ liệu: không có cơ hội thắng hoặc mất đóng trong kỳ" : null };
}

// ------------------------------------------------------------------ Cơ hội đang mở

export interface OpenRow {
  id: string;
  code: string;
  name: string;
  customer_id: string;
  customer_name: string;
  owner_id: string;
  team_id: string | null;
  pipeline_id: string;
  pipeline_kind: string;
  stage_id: string;
  stage_name: string;
  stage_position: number;
  probability: string;
  amount: string | null;
  currency: string;
  expected_close_date: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  stage_entered_at: string;
  last_customer_reply_at: string | null;
  decision_maker_contact_id: string | null;
  decision_maker_state: string | null;
  product_interest: string | null;
  version: number;
  risks: { key: string; label: string }[];
}

export async function loadOpen(ctx: Ctx, scope: ReportScope | null, opts: { extraWhere?: (params: unknown[]) => string; skipVisibility?: boolean } = {}): Promise<OpenRow[]> {
  const params: unknown[] = [];
  const vis = opts.skipVisibility ? "TRUE" : opportunityVisibilitySql(ctx, "o", params);
  const own = scope ? ownerCond("o.owner_id", scope, params) : "TRUE";
  const extra = opts.extraWhere ? opts.extraWhere(params) : "TRUE";
  const rows = await ctx.q<any>(
    `SELECT o.id, o.code, o.name, o.customer_id, cu.display_name AS customer_name, o.owner_id, o.team_id, o.pipeline_id, pl.kind AS pipeline_kind,
       o.stage_id, ps.name AS stage_name, ps.position AS stage_position, ps.probability::text AS probability, o.amount::text AS amount, o.currency,
       o.expected_close_date, o.next_action, o.next_action_due_at, o.stage_entered_at, o.last_customer_reply_at, o.decision_maker_contact_id, o.decision_maker_state,
       o.product_interest, o.version, o.status
     FROM opportunities o
     JOIN customers cu ON cu.id = o.customer_id
     JOIN pipeline_stages ps ON ps.id = o.stage_id
     JOIN pipelines pl ON pl.id = o.pipeline_id
     WHERE o.status = 'open' AND o.is_test = false AND cu.is_test = false AND ${own} AND ${vis} AND ${extra}
     ORDER BY o.code`,
    params
  );
  const now = ctx.nowIso();
  const today = ctx.today();
  const ageDays = Number(ctx.setting("stage_age_limit_days", 14));
  const silentDays = Number(ctx.setting("silent_customer_days", 7));
  return rows.map((r) => {
    const row = {
      id: r.id,
      code: r.code,
      name: r.name,
      customer_id: r.customer_id,
      customer_name: r.customer_name,
      owner_id: r.owner_id,
      team_id: r.team_id,
      pipeline_id: r.pipeline_id,
      pipeline_kind: r.pipeline_kind,
      stage_id: r.stage_id,
      stage_name: r.stage_name,
      stage_position: Number(r.stage_position),
      probability: money(r.probability ?? "0") ?? "0",
      amount: money(r.amount),
      currency: r.currency,
      expected_close_date: dateStr(r.expected_close_date),
      next_action: r.next_action,
      next_action_due_at: iso(r.next_action_due_at),
      stage_entered_at: iso(r.stage_entered_at)!,
      last_customer_reply_at: iso(r.last_customer_reply_at),
      decision_maker_contact_id: r.decision_maker_contact_id,
      decision_maker_state: r.decision_maker_state,
      product_interest: r.product_interest,
      version: Number(r.version),
      risks: [] as { key: string; label: string }[]
    };
    row.risks = opportunityRisks({ status: "open", stage_entered_at: row.stage_entered_at, next_action: row.next_action, next_action_due_at: row.next_action_due_at, expected_close_date: row.expected_close_date, last_customer_reply_at: row.last_customer_reply_at }, now, today, ageDays, silentDays);
    return row;
  });
}

export function sumAmounts(rows: { amount: string | null; currency: string }[], currency: string): { value: string; count: number; missing: number; other_currency: number } {
  const cur = rows.filter((r) => r.currency === currency);
  const known = cur.filter((r) => r.amount !== null);
  return { value: dstr(known.reduce((a, r) => a.plus(D(r.amount!)), D(0))), count: cur.length, missing: cur.length - known.length, other_currency: rows.length - cur.length };
}

/** Pipeline có trọng số: Σ amount × xác suất quy ước của giai đoạn hiện tại (bỏ dòng thiếu giá trị, không coi là 0). */
export function weightedOf(rows: { amount: string | null; probability: string }[]): string {
  return dstr(rows.filter((r) => r.amount !== null).reduce((a, r) => a.plus(D(r.amount!).mul(D(r.probability)).div(100)), D(0)).toDecimalPlaces(0));
}

export function weightedLine(amount: string | null, probability: string): string | null {
  if (amount === null) return null;
  return dstr(D(amount).mul(D(probability)).div(100).toDecimalPlaces(0));
}

// ------------------------------------------------------------------ Tiền thực thu (sổ payment_events)

export interface CashRow {
  event_id: string;
  ledger_id: string;
  order_link_id: string;
  external_order_id: string | null;
  opportunity_id: string;
  opportunity_code: string;
  customer_name: string;
  owner_id: string;
  kind: string;
  occurred_at: string;
  occurred_local_date: string;
  delta: string;
  currency: string;
}

export interface CashResult {
  rows: CashRow[];
  value: string | null;
  gaps: { order_link_id: string; versions: number[] }[];
  connector: { status: string | null; last_sync_at: string | null; last_error: string | null };
  reason_null: string | null;
}

/**
 * Thu ròng theo kỳ giao dịch tiền: mỗi sự kiện đóng góp phần chênh lệch thu ròng (thu − hoàn) mà nó tạo ra khi gấp sổ theo version,
 * ghi nhận vào ngày phát sinh (occurred_at). Sự kiện trùng event_id không cộng; snapshot đặt lại tổng.
 * Kết nối tài chính chưa kết nối → null "Chưa kết nối" (không thay bằng 0).
 */
export async function loadCash(ctx: Ctx, f: Pick<ReportFilters, "from" | "to" | "tz" | "currency">, scope: ReportScope | null, opts: { all?: boolean } = {}): Promise<CashResult> {
  const integ = (await ctx.q<{ status: string; last_sync_at: Date | null; last_error: string | null }>("SELECT status, last_sync_at, last_error FROM integrations WHERE key = 'finance' LIMIT 1"))[0] ?? null;
  const connector = { status: integ?.status ?? null, last_sync_at: iso(integ?.last_sync_at ?? null), last_error: integ?.last_error ?? null };
  if (integ && integ.status !== "connected" && integ.status !== "error") {
    return { rows: [], value: null, gaps: [], connector, reason_null: "Kết nối tài chính chưa sẵn sàng: chưa có tiền thực thu (không hiển thị 0 giả)" };
  }
  const params: unknown[] = [];
  const vis = opts.all ? "TRUE" : opportunityVisibilitySql(ctx, "o", params);
  const own = opts.all || !scope ? "TRUE" : ownerCond("o.owner_id", scope, params);
  const orders = await ctx.q<any>(
    `SELECT ol.id, ol.external_order_id, ol.currency, o.id AS opportunity_id, o.code AS opportunity_code, o.owner_id, cu.display_name AS customer_name, ps.gaps
     FROM order_links ol
     JOIN opportunities o ON o.id = ol.opportunity_id
     JOIN customers cu ON cu.id = o.customer_id
     LEFT JOIN payment_snapshots ps ON ps.order_link_id = ol.id
     WHERE o.is_test = false AND cu.is_test = false AND ${own} AND ${vis}`,
    params
  );
  const rows: CashRow[] = [];
  const gaps: { order_link_id: string; versions: number[] }[] = [];
  if (orders.length) {
    const ev = await ctx.q<any>("SELECT id, order_link_id, event_id, aggregate_version, kind, amount::text AS amount, gross_received::text AS gross_received, refunded::text AS refunded, order_total::text AS order_total, occurred_at FROM payment_events WHERE order_link_id = ANY($1) ORDER BY order_link_id, aggregate_version, event_id", [orders.map((o) => o.id)]);
    const byOrder = new Map<string, any[]>();
    for (const e of ev) (byOrder.get(e.order_link_id) ?? byOrder.set(e.order_link_id, []).get(e.order_link_id)!).push(e);
    const fromMs = Date.parse(f.from);
    const toMs = Date.parse(f.to);
    for (const o of orders) {
      if (o.currency !== f.currency) continue;
      const list = byOrder.get(o.id) ?? [];
      const ins: PaymentEventIn[] = list.map((e) => ({ event_id: e.event_id, aggregate_version: Number(e.aggregate_version), kind: e.kind, amount: e.amount, gross_received: e.gross_received, refunded: e.refunded, order_total: e.order_total, occurred_at: iso(e.occurred_at)! }));
      let prevNet = D(0);
      const seen = new Set<string>();
      for (let i = 0; i < ins.length; i++) {
        if (seen.has(ins[i].event_id)) continue;
        seen.add(ins[i].event_id);
        const st = foldPaymentLedger(ins.slice(0, i + 1));
        const net = D(st.net_received);
        const delta = net.minus(prevNet);
        prevNet = net;
        const at = Date.parse(ins[i].occurred_at);
        if (at >= fromMs && at < toMs && !delta.isZero()) {
          rows.push({ event_id: ins[i].event_id, ledger_id: list[i].id, order_link_id: o.id, external_order_id: o.external_order_id, opportunity_id: o.opportunity_id, opportunity_code: o.opportunity_code, customer_name: o.customer_name, owner_id: o.owner_id, kind: ins[i].kind, occurred_at: ins[i].occurred_at, occurred_local_date: localDate(ins[i].occurred_at, f.tz), delta: dstr(delta), currency: o.currency });
        }
      }
      const g = (o.gaps ?? []) as number[];
      if (g.length) gaps.push({ order_link_id: o.id, versions: g.map(Number) });
    }
  }
  rows.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.event_id.localeCompare(b.event_id));
  return { rows, value: dstr(rows.reduce((a, r) => a.plus(D(r.delta)), D(0))), gaps, connector, reason_null: null };
}

// ------------------------------------------------------------------ Việc quá hạn

export interface OverdueRow {
  id: string;
  kind: string;
  subject: string;
  owner_id: string;
  due_at: string;
  opportunity_id: string | null;
  opportunity_code: string | null;
  lead_id: string | null;
  lead_code: string | null;
  customer_id: string | null;
  customer_name: string | null;
}

export async function loadOverdueActivities(ctx: Ctx, scope: ReportScope, opts: { mineOnly?: boolean } = {}): Promise<OverdueRow[]> {
  const params: unknown[] = [ctx.nowIso()];
  const vis = activityVisibilitySql(ctx, "a", params);
  const own = opts.mineOnly ? `a.owner_id = ${pushParam(params, ctx.member.id)}` : ownerCond("a.owner_id", scope, params);
  const rows = await ctx.q<any>(
    `SELECT a.id, a.kind, a.subject, a.owner_id, COALESCE(a.due_at, a.start_at) AS due_at, a.opportunity_id, o.code AS opportunity_code, a.lead_id, l.code AS lead_code, a.customer_id, cu.display_name AS customer_name
     FROM activities a
     LEFT JOIN opportunities o ON o.id = a.opportunity_id
     LEFT JOIN leads l ON l.id = a.lead_id
     LEFT JOIN customers cu ON cu.id = a.customer_id
     WHERE a.status = 'planned' AND COALESCE(a.due_at, a.start_at) < $1 AND ${own} AND ${vis}
     ORDER BY COALESCE(a.due_at, a.start_at)`,
    params
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, owner_id: r.owner_id, due_at: iso(r.due_at)!, opportunity_id: r.opportunity_id, opportunity_code: r.opportunity_code, lead_id: r.lead_id, lead_code: r.lead_code, customer_id: r.customer_id, customer_name: r.customer_name }));
}

// ------------------------------------------------------------------ Lead chờ nhận / hàng chờ

export interface LeadLite {
  id: string;
  code: string;
  full_name: string | null;
  org_name: string | null;
  kind: string;
  source: string;
  status: string;
  owner_id: string | null;
  team_id: string | null;
  product_interest: string | null;
  assigned_at: string | null;
  accept_due_at: string | null;
  accepted_at: string | null;
  received_at: string;
  next_action: string | null;
  next_action_due_at: string | null;
  queue_reason: string | null;
  score: number | null;
  version: number;
}

export async function loadLeads(ctx: Ctx, where: (params: unknown[]) => string): Promise<LeadLite[]> {
  const params: unknown[] = [];
  const vis = leadVisibilitySql(ctx, "l", params);
  const w = where(params);
  const rows = await ctx.q<any>(
    `SELECT l.id, l.code, l.full_name, l.org_name, l.kind, l.source, l.status, l.owner_id, l.team_id, l.product_interest, l.assigned_at, l.accept_due_at, l.accepted_at, l.received_at,
       l.next_action, l.next_action_due_at, l.queue_reason, l.score, l.version
     FROM leads l WHERE l.is_test = false AND l.merged_into_id IS NULL AND l.status <> 'merged' AND ${vis} AND ${w}
     ORDER BY COALESCE(l.accept_due_at, l.received_at), l.code`,
    params
  );
  return rows.map((r) => ({ ...r, assigned_at: iso(r.assigned_at), accept_due_at: iso(r.accept_due_at), accepted_at: iso(r.accepted_at), received_at: iso(r.received_at)!, next_action_due_at: iso(r.next_action_due_at), score: r.score === null ? null : Number(r.score), version: Number(r.version) }));
}

// ------------------------------------------------------------------ Phê duyệt báo giá đang chờ trên cơ hội trong phạm vi

export interface PendingApproval {
  id: string;
  title: string;
  opportunity_id: string;
  opportunity_code: string;
  customer_name: string;
  owner_id: string;
  quote_code: string | null;
  version_no: number | null;
  discount_pct: string | null;
  due_at: string | null;
  requested_at: string;
}

export async function loadPendingApprovals(ctx: Ctx, scope: ReportScope | null, opts: { mineOrShared?: boolean } = {}): Promise<PendingApproval[]> {
  const params: unknown[] = [];
  const vis = opportunityVisibilitySql(ctx, "o", params);
  const own = opts.mineOrShared ? mineOrSharedOpp(ctx, "o", params) : scope ? ownerCond("o.owner_id", scope, params) : "TRUE";
  const rows = await ctx.q<any>(
    `SELECT ar.id, ar.title, ar.due_at, ar.requested_at, o.id AS opportunity_id, o.code AS opportunity_code, o.owner_id, cu.display_name AS customer_name,
       qu.code AS quote_code, qv.version_no, qv.discount_pct::text AS discount_pct
     FROM approval_requests ar
     JOIN opportunities o ON o.id = ar.opportunity_id
     JOIN customers cu ON cu.id = o.customer_id
     LEFT JOIN quote_versions qv ON ar.object_type = 'quote_version' AND qv.id = ar.object_id
     LEFT JOIN quotes qu ON qu.id = qv.quote_id
     WHERE ar.status = 'pending' AND o.is_test = false AND ${own} AND ${vis}
     ORDER BY ar.requested_at`,
    params
  );
  return rows.map((r) => ({ id: r.id, title: r.title, opportunity_id: r.opportunity_id, opportunity_code: r.opportunity_code, customer_name: r.customer_name, owner_id: r.owner_id, quote_code: r.quote_code, version_no: r.version_no === null ? null : Number(r.version_no), discount_pct: r.discount_pct ? dstr(r.discount_pct) : null, due_at: iso(r.due_at), requested_at: iso(r.requested_at)! }));
}

// ------------------------------------------------------------------ "Của tôi": được giao hoặc được chia sẻ (thu hẹp thêm trên quyền của access.ts)

function shareExists(ctx: Ctx, type: "lead" | "opportunity" | "customer", idExpr: string, params: unknown[]): string {
  const me = pushParam(params, ctx.member.id);
  const teams = pushParam(params, ctx.teamIds);
  const now = pushParam(params, ctx.nowIso());
  return `EXISTS (SELECT 1 FROM record_shares rs WHERE rs.object_type = '${type}' AND rs.object_id = ${idExpr} AND rs.revoked_at IS NULL AND (rs.expires_at IS NULL OR rs.expires_at > ${now}) AND (rs.member_id = ${me} OR rs.team_id = ANY(${teams})))`;
}

export function mineOrSharedOpp(ctx: Ctx, alias: string, params: unknown[]): string {
  const me = pushParam(params, ctx.member.id);
  return `(${alias}.owner_id = ${me} OR ${shareExists(ctx, "opportunity", `${alias}.id`, params)} OR ${shareExists(ctx, "customer", `${alias}.customer_id`, params)})`;
}

export function mineOrSharedLead(ctx: Ctx, alias: string, params: unknown[]): string {
  const me = pushParam(params, ctx.member.id);
  return `(${alias}.owner_id = ${me} OR ${alias}.duty_member_id = ${me} OR ${shareExists(ctx, "lead", `${alias}.id`, params)})`;
}

// ------------------------------------------------------------------ Mục tiêu

export interface TargetInfo { value: string | null; source: "member" | "team" | "members" | null; reason_null: string | null }

/** Tháng thuộc kỳ (mục tiêu lưu theo tháng YYYY-MM). Tuần không chia mục tiêu tháng (không phân bổ tuỳ ý). */
export function monthsOf(f: Pick<ReportFilters, "kind" | "period" | "fromDate" | "toDate">): string[] | null {
  if (f.kind === "week") return null;
  if (f.kind === "month") return [f.period];
  const out: string[] = [];
  for (let d = f.fromDate; d < f.toDate; d = addDays(`${d.slice(0, 7)}-01`, 32).slice(0, 7) + "-01") out.push(d.slice(0, 7));
  return out;
}

export async function loadTargets(ctx: Ctx, months: string[] | null, currency: string): Promise<{ member_id: string | null; team_id: string | null; period: string; amount: string }[]> {
  if (!months) return [];
  const rows = await ctx.q<any>("SELECT member_id, team_id, period, amount::text AS amount FROM sales_targets WHERE period = ANY($1) AND currency = $2", [months, currency]);
  return rows.map((r) => ({ member_id: r.member_id, team_id: r.team_id, period: r.period, amount: money(r.amount) ?? "0" }));
}

/** Mục tiêu theo phạm vi: một người → mục tiêu cá nhân; đội → mục tiêu đội (nếu có) hoặc tổng mục tiêu thành viên; toàn bộ → tổng mục tiêu các đội. */
export function targetFor(targets: { member_id: string | null; team_id: string | null; period: string; amount: string }[], months: string[] | null, key: { member?: string | null; teams?: string[] | null; members?: string[] | null }): TargetInfo {
  if (!months) return { value: null, source: null, reason_null: "Mục tiêu đặt theo tháng, không chia cho tuần" };
  const sumOf = (rows: typeof targets) => {
    const covered = new Set(rows.map((r) => r.period));
    if (!rows.length) return null;
    if (months.some((m) => !covered.has(m))) return "partial" as const;
    return dstr(rows.reduce((a, r) => a.plus(D(r.amount)), D(0)));
  };
  if (key.member) {
    const v = sumOf(targets.filter((t) => t.member_id === key.member));
    if (v === null) return { value: null, source: null, reason_null: "Chưa đặt mục tiêu cho người này trong kỳ" };
    if (v === "partial") return { value: null, source: null, reason_null: "Thiếu mục tiêu của một số tháng trong kỳ" };
    return { value: v, source: "member", reason_null: null };
  }
  if (key.teams && key.teams.length) {
    const teamRows = targets.filter((t) => !t.member_id && t.team_id && key.teams!.includes(t.team_id));
    const coveredTeams = new Set(teamRows.map((t) => t.team_id));
    if (teamRows.length && key.teams.every((t) => coveredTeams.has(t))) {
      const v = sumOf(teamRows);
      if (v && v !== "partial") return { value: v, source: "team", reason_null: null };
    }
  }
  if (key.members && key.members.length) {
    const v = sumOf(targets.filter((t) => t.member_id && key.members!.includes(t.member_id)));
    if (v && v !== "partial") return { value: v, source: "members", reason_null: null };
  }
  return { value: null, source: null, reason_null: "Chưa đặt mục tiêu cho phạm vi này trong kỳ" };
}

/** Đội bán hàng (sales_b2b, sales_b2c) dùng cho mục tiêu toàn doanh nghiệp. */
export async function salesTeamIds(ctx: Ctx): Promise<string[]> {
  return (await ctx.q<{ id: string }>("SELECT id FROM teams WHERE kind IN ('sales_b2b','sales_b2c') ORDER BY code")).map((r) => r.id);
}

// ------------------------------------------------------------------ Nhãn

export const METRIC_DEFINITIONS: Record<string, { label: string; formula: string; na: string; source: string }> = {
  closed_revenue: { label: "Doanh số chốt", formula: "Tổng agreed_amount trước thuế của cơ hội thắng có lần đóng hợp lệ cuối nằm trong kỳ (theo timezone chọn), theo từng tiền tệ.", na: "Cơ hội thắng thiếu giá trị chốt không được tính là 0; được liệt kê riêng.", source: "opportunities + opportunity_closures" },
  cash_collected: { label: "Tiền thực thu", formula: "Thu ròng (thu xác nhận trừ hoàn xác nhận) đã đối soát, ghi theo ngày phát sinh giao dịch tiền trong kỳ. Thắng không đồng nghĩa đã thu.", na: "Kết nối tài chính chưa sẵn sàng → Chưa kết nối (không hiển thị 0).", source: "payment_events (hệ thống tài chính)" },
  open_pipeline: { label: "Pipeline mở", formula: "Tổng amount (trước thuế) của cơ hội đang mở tại thời điểm cập nhật.", na: "Cơ hội thiếu giá trị kỳ vọng không được tính là 0.", source: "opportunities" },
  win_rate: { label: "Tỷ lệ thắng", formula: "Số cơ hội thắng chia tổng cơ hội thắng và mất có ngày đóng trong kỳ.", na: "Mẫu số bằng 0 → Chưa có dữ liệu.", source: "opportunity_closures" },
  overdue_tasks: { label: "Việc quá hạn", formula: "Hoạt động đang lên kế hoạch có hạn (hoặc giờ bắt đầu) trước thời điểm cập nhật.", na: "Không áp dụng.", source: "activities" },
  weighted_pipeline: { label: "Pipeline có trọng số", formula: "Tổng amount nhân xác suất quy ước của giai đoạn tại thời điểm tính. Xác suất là cấu hình giai đoạn, không phải dự đoán AI đã kiểm chứng.", na: "Cơ hội thiếu giá trị không được tính là 0.", source: "opportunities + pipeline_stages" },
  commit: { label: "Cam kết quản lý", formula: "Nhận định của quản lý có người chốt và lý do; hiển thị riêng, không cộng vào pipeline có trọng số.", na: "Chưa có cam kết cho phạm vi và kỳ.", source: "forecast_commits" },
  lead_sla: { label: "SLA nhận lead", formula: "Lead nhận đúng hạn chia cho lead có hạn nhận nằm trong kỳ và đã đến hạn.", na: "Mẫu số bằng 0 → Chưa có dữ liệu.", source: "leads.accept_due_at, accepted_at" },
  first_attempt: { label: "Liên hệ đầu đúng hạn", formula: "Lead có first_attempt_at không muộn hơn hạn liên hệ đầu, trên lead có hạn liên hệ đầu trong kỳ và đã đến hạn.", na: "Mẫu số bằng 0 → Chưa có dữ liệu.", source: "leads.first_attempt_due_at, first_attempt_at" },
  connected: { label: "Kết nối được", formula: "Lead có first_connected_at trên lead có nỗ lực liên hệ đầu (first_attempt_at) trong kỳ. Gọi không kết nối là nỗ lực, không phải đã nói chuyện.", na: "Mẫu số bằng 0 → Chưa có dữ liệu.", source: "leads.first_attempt_at, first_connected_at" },
  response_median: { label: "Trung vị phản hồi", formula: "Trung vị số phút làm việc (lịch của đội) từ lúc chia lead tới nỗ lực liên hệ đầu, với lead được chia trong kỳ.", na: "Không có lead đã liên hệ → Chưa có dữ liệu.", source: "leads + lịch làm việc đội" },
  aged: { label: "Cơ hội tồn quá tuổi", formula: "Cơ hội đang mở ở giai đoạn hiện tại lâu hơn ngưỡng cấu hình (ngày). Không tự đổi thành mất.", na: "Không áp dụng.", source: "opportunities.stage_entered_at" },
  data_quality: { label: "Chất lượng dữ liệu", formula: "Cơ hội mở thiếu bước tiếp có hạn; cơ hội B2B thiếu người quyết định và chưa ghi rõ chưa xác định.", na: "Không áp dụng.", source: "opportunities" },
  lead_load: { label: "Tải lead", formula: "Lead đang mở được giao so với hạn mức nhận lead đã xác nhận.", na: "Chưa có hạn mức → không tính tỷ lệ.", source: "leads + members.lead_capacity" },
  valid_leads: { label: "Lead hợp lệ", formula: "Lead tạo trong kỳ, không phải bản ghi test, không bị hợp nhất, có phương thức liên hệ (không ở trạng thái thiếu thông tin).", na: "Không áp dụng.", source: "leads" },
  cpl: { label: "CPL", formula: "Chi phí đã đồng bộ chia lead hợp lệ cùng phạm vi nguồn và kỳ.", na: "Thiếu chi phí → Chưa đủ dữ liệu (không coi chi phí bằng 0).", source: "marketing_costs + leads" },
  cac: { label: "CAC", formula: "Chỉ tính khi định nghĩa khách mua mới, chi phí và cửa sổ attribution đã được duyệt.", na: "Mặc định Chưa đủ dữ liệu kèm lý do.", source: "marketing_costs + opportunities" },
  attribution: { label: "First-touch và last-touch", formula: "Hai góc nhìn riêng: điểm chạm đầu tiên và cuối cùng trước khi tạo lead. Không cộng doanh số từ hai mô hình.", na: "Direct hoặc mất nguồn → Chưa xác định.", source: "touchpoints + leads.utm" }
};

export const KPI_NOTES = [
  "KPI là tín hiệu để hỗ trợ và huấn luyện; không tự thành điểm đánh giá nhân sự khi chưa có chính sách và nguồn xác thực.",
  "Báo cáo không dùng số cuộc gọi hoặc số tin nhắn để đánh giá nhân sự.",
  "So sánh với kỳ trước dùng cùng định nghĩa, cùng timezone và cùng phạm vi."
];

export function filtersOut(f: ReportFilters, scope?: ReportScope | null) {
  return { period: f.period, kind: f.kind, tz: f.tz, team: f.team, member: f.member, currency: f.currency, from: f.from, to: f.to, from_date: f.fromDate, to_date: f.toDate, label: f.label, is_current: f.isCurrent, level: scope?.level ?? null };
}

/** Khoá phạm vi cho cursor phân trang (đổi bộ lọc/phạm vi → cursor cũ không dùng được). */
export function scopeKey(ctx: Ctx, f: ReportFilters, extra: string): string {
  return [ctx.member.id, f.period, f.kind, f.tz, f.team ?? "", f.member ?? "", f.currency, extra].join("|");
}
