/**
 * S09 Quản lý chiến dịch và S10 Chi tiết hiệu quả.
 * GET  /api/v1/campaigns                         bảng đa nền tảng, lọc allowlist, sort allowlist, cursor
 * POST /api/v1/campaigns/bulk-proposals          "Chuẩn bị tạm dừng": chỉ tạo đề xuất chờ duyệt, không mutate nền tảng
 * GET  /api/v1/campaigns/:id                     hồ sơ chiến dịch (cấu trúc gốc, capability, đề xuất đang mở)
 * GET  /api/v1/campaigns/:id/performance         chuỗi ngày, so sánh kỳ trước cùng định nghĩa, nhóm, mẫu, chẩn đoán
 * GET  /api/v1/campaigns/:id/history             config_changes human/native/system, action plans, audit
 * POST /api/v1/campaigns/:id/simulate-external-edit  mô phỏng người dùng sửa ngân sách trực tiếp trên nền tảng (drift)
 * Quy tắc số liệu: tỷ lệ tổng = tổng tử / tổng mẫu; mẫu số 0 trả null kèm lý do, không thay bằng 0.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ACTION_KIND_LABEL, CAPABILITY_KEYS, CAPABILITY_LABEL, CONNECTION_STATE_LABEL, DomainError, PLATFORM_HIERARCHY, PLATFORM_LABEL, PROPOSAL_STATE_LABEL, zMinor,
  type ActionKind, type CapabilityKey, type ConnectionState, type ErrorCode, type Platform
} from "@taki/contracts";
import { METRICS, delta, formatMoneyShort, formatPercent, formatSignedPercent, localDate, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, num, pageOf, pickSort, sendOk, sortRows } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { divMinor, leadTotals, platformTotals, resolvePeriod } from "../lib/metrics";

// ---------------------------------------------------------------------------
// Hằng số và tiện ích
// ---------------------------------------------------------------------------

const SORTS = ["name", "spend_minor", "impressions", "link_clicks", "ctr", "platform_leads", "qualified_leads", "new_customers", "cost_per_qualified_lead_minor", "cpa_minor", "daily_budget_minor"] as const;

export const DELIVERY_LABEL: Record<string, string> = { active: "Đang phân phối", paused: "Tạm dừng", unknown: "Chưa rõ trạng thái", ended: "Đã kết thúc", in_review: "Đang xét duyệt" };
export const LEARNING_LABEL: Record<string, string> = { stable: "Ổn định", learning: "Đang học", limited: "Học bị giới hạn" };
const SOURCE_LABEL: Record<string, string> = { human: "Người sửa trực tiếp", native: "Tự động của nền tảng", system: "Hệ thống (gateway)", agent: "Tác tử AI" };
const FIELD_LABEL: Record<string, string> = { daily_budget_minor: "Ngân sách ngày", placements: "Vị trí hiển thị", bid_strategy: "Chiến lược giá thầu", status: "Trạng thái" };
const OPEN_REC_STATES = ["draft", "evaluated", "awaiting_approval", "approved", "scheduled", "executing", "blocked"];
const SET_TYPES = ["ad_set", "ad_group", "asset_group"];

function addDaysYmd(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): string[] {
  const out: string[] = [];
  for (let d = a; d <= b; d = addDaysYmd(d, 1)) out.push(d);
  return out;
}

const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const range = (a: string, b: string) => `${dm(a)} đến ${dm(b)}`;

/** Chia tiền minor cho một số (có thể lẻ do trọng số phân bổ), làm tròn nửa lên; null khi mẫu số <= 0. */
function divByNumber(a: string | bigint, n: number): string | null {
  if (!(n > 0)) return null;
  const scale = BigInt(Math.round(n * 10000));
  if (scale === 0n) return null;
  const A = BigInt(a) * 10000n;
  const q = A / scale;
  return ((A % scale) * 2n >= scale ? q + 1n : q).toString();
}

function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}

function change(cur: number | null, prev: number | null): number | null {
  if (cur === null || prev === null || prev === 0) return null;
  return (cur - prev) / Math.abs(prev);
}

interface CapEntry { caps: Record<string, { state: string; reason: string }>; expires_at: string; checked_at: string; api_version: string; expired: boolean }

async function capabilityMap(ctx: Ctx, accountIds: string[]): Promise<Map<string, CapEntry>> {
  const m = new Map<string, CapEntry>();
  if (!accountIds.length) return m;
  const rows = await ctx.q<any>(
    "SELECT DISTINCT ON (account_id) account_id, capabilities, expires_at, checked_at, api_version FROM capability_snapshots WHERE account_id = ANY($1) ORDER BY account_id, checked_at DESC",
    [accountIds]
  );
  const now = ctx.now().getTime();
  for (const r of rows) m.set(r.account_id, { caps: r.capabilities ?? {}, expires_at: iso(r.expires_at)!, checked_at: iso(r.checked_at)!, api_version: r.api_version, expired: new Date(r.expires_at).getTime() <= now });
  return m;
}

/** Capability hiệu lực: snapshot hết hạn hoặc thiếu thì là unknown (unknown không được coi là supported). */
function capOf(e: CapEntry | undefined, key: CapabilityKey): { state: string; reason: string } {
  if (!e) return { state: "unknown", reason: "Chưa có kết quả kiểm tra quyền cho tài khoản này" };
  const stored = e.caps[key];
  if (e.expired) return { state: "unknown", reason: `Kết quả kiểm tra quyền đã hết hạn${stored ? ` (lần cuối: ${stored.reason})` : ""}` };
  return stored ?? { state: "unknown", reason: "Chưa có thông tin capability" };
}

function ownerInfo(owner: string | null, rules: Map<string, string>) {
  if (!owner || owner === "human") return { kind: "human", label: "Người vận hành", detail: "Ngân sách do người chỉnh hoặc qua đề xuất được duyệt" };
  if (owner.startsWith("rule:")) {
    const id = owner.slice(5);
    return { kind: "rule", label: "Quy tắc tự động", ref: id, detail: rules.get(id) ?? id };
  }
  if (owner.startsWith("native:")) return { kind: "native", label: "Tự động của nền tảng", ref: owner.slice(7), detail: owner.slice(7) };
  if (owner.startsWith("agent:")) return { kind: "agent", label: "Tác tử AI", ref: owner.slice(6), detail: owner.slice(6) };
  return { kind: "other", label: owner, detail: owner };
}

async function ruleNames(ctx: Ctx): Promise<Map<string, string>> {
  const rows = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM automation_rules");
  return new Map(rows.map((r) => [r.id, r.name]));
}

interface Agg { spend: bigint; impressions: number; clicks: number; platform_leads: number; platform_value: bigint; keys: Set<string>; spend_days: number; last_day: string | null }

async function factAgg(ctx: Ctx, ids: string[], start: string, end: string): Promise<Map<string, Agg>> {
  const m = new Map<string, Agg>();
  if (!ids.length) return m;
  const rows = await ctx.q<{ entity_id: string; metric_key: string; v: string; days: number; last_day: string }>(
    `SELECT entity_id, metric_key, sum(value)::text AS v, count(DISTINCT date)::int AS days, max(date)::text AS last_day
     FROM metric_facts WHERE entity_id = ANY($1) AND date BETWEEN $2 AND $3 GROUP BY entity_id, metric_key`,
    [ids, start, end]
  );
  for (const r of rows) {
    const a = m.get(r.entity_id) ?? { spend: 0n, impressions: 0, clicks: 0, platform_leads: 0, platform_value: 0n, keys: new Set<string>(), spend_days: 0, last_day: null };
    a.keys.add(r.metric_key);
    if (r.metric_key === "spend") {
      a.spend = BigInt(minor(r.v));
      a.spend_days = num(r.days);
      a.last_day = r.last_day;
    } else if (r.metric_key === "impressions") a.impressions = num(r.v);
    else if (r.metric_key === "link_clicks") a.clicks = num(r.v);
    else if (r.metric_key === "platform_leads") a.platform_leads = num(r.v);
    else if (r.metric_key === "platform_conversion_value") a.platform_value = BigInt(minor(r.v));
    m.set(r.entity_id, a);
  }
  return m;
}

/** Lead theo cohort ngày tạo (timezone doanh nghiệp), lead đạt = qualified hoặc converted. */
async function leadAgg(ctx: Ctx, ids: string[], start: string, end: string): Promise<Map<string, { raw: number; qualified: number }>> {
  const m = new Map<string, { raw: number; qualified: number }>();
  if (!ids.length) return m;
  const rows = await ctx.q<{ id: string; raw: string; qualified: string }>(
    `SELECT campaign_entity_id AS id, count(*)::text AS raw, count(*) FILTER (WHERE status IN ('qualified','converted'))::text AS qualified
     FROM leads WHERE campaign_entity_id = ANY($1) AND (created_at AT TIME ZONE $4)::date BETWEEN $2 AND $3 GROUP BY 1`,
    [ids, start, end, ctx.tenant.timezone]
  );
  for (const r of rows) m.set(r.id, { raw: num(r.raw), qualified: num(r.qualified) });
  return m;
}

/** Khách mới và doanh thu phân bổ nội bộ (internal_v1) theo chiến dịch; khách mới = tổng trọng số của đơn khách mới đã thanh toán. */
async function customerAgg(ctx: Ctx, ids: string[], start: string, end: string): Promise<Map<string, { customers: number; revenue: bigint }>> {
  const m = new Map<string, { customers: number; revenue: bigint }>();
  if (!ids.length) return m;
  const rows = await ctx.q<{ id: string; revenue: string; customers: string }>(
    `SELECT a.campaign_entity_id AS id, coalesce(sum(a.amount_minor),0)::text AS revenue,
            coalesce(sum(a.weight) FILTER (WHERE o.is_new_customer AND o.state = 'paid'),0)::text AS customers
     FROM attribution_assignments a JOIN orders o ON o.id = a.order_id AND o.tenant_id = a.tenant_id
     WHERE a.model_version = 'internal_v1' AND a.campaign_entity_id = ANY($1) AND (o.ordered_at AT TIME ZONE $4)::date BETWEEN $2 AND $3 GROUP BY 1`,
    [ids, start, end, ctx.tenant.timezone]
  );
  for (const r of rows) m.set(r.id, { customers: Number(r.customers), revenue: BigInt(minor(r.revenue)) });
  return m;
}

async function activePolicy(ctx: Ctx): Promise<{ id: string; policy_version: number; autonomy: string; allowed_actions: string[]; limits: Record<string, any> } | null> {
  return (await ctx.q<any>("SELECT id, policy_version, autonomy, allowed_actions, limits FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0] ?? null;
}

async function activeGoal(ctx: Ctx, day: string): Promise<{ assumptions: Record<string, any>; decomposition: Record<string, any> } | null> {
  return (await ctx.q<any>("SELECT assumptions, decomposition FROM goal_plans WHERE state = 'active' AND period_start <= $1 AND period_end >= $1 ORDER BY plan_version DESC LIMIT 1", [day]))[0] ?? null;
}

interface WriteTarget { id: string; entity_type: string; name: string; account_id: string; provider: string; write_enabled: boolean; connection_state: string; experiment_lock_id: string | null; delivery_status: string }

/** Điều kiện ghi cho một đối tượng (tạm dừng / đổi ngân sách): quyền, tài khoản ghi được, capability, khoá thử nghiệm. */
function writeCheck(ctx: Ctx, t: WriteTarget, cap: CapEntry | undefined, key: "pause_entity" | "update_budget"): { ok: true } | { ok: false; code: ErrorCode; reason: string } {
  if (!ctx.has("recommendation.create")) return { ok: false, code: "TENANT_FORBIDDEN", reason: "Bạn không có quyền tạo đề xuất" };
  if (!t.write_enabled || t.connection_state === "read_only") {
    const st = CONNECTION_STATE_LABEL[t.connection_state as ConnectionState] ?? t.connection_state;
    return { ok: false, code: "CAPABILITY_UNAVAILABLE", reason: `Tài khoản không có quyền ghi (${st})` };
  }
  const c = capOf(cap, key);
  if (c.state !== "supported") return { ok: false, code: "CAPABILITY_UNAVAILABLE", reason: `${CAPABILITY_LABEL[key]}: ${c.reason}` };
  if (t.experiment_lock_id) return { ok: false, code: "EXPERIMENT_LOCKED", reason: `Đang bị khoá bởi thử nghiệm ${t.experiment_lock_id}` };
  if (key === "pause_entity" && t.delivery_status === "paused") return { ok: false, code: "VALIDATION_FAILED", reason: "Đối tượng đã ở trạng thái tạm dừng" };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Đăng ký route
// ---------------------------------------------------------------------------

const zList = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  provider: z.enum(["meta", "tiktok", "google"]).optional(),
  account_id: z.string().max(64).optional(),
  status: z.enum(["active", "paused", "unknown"]).optional(),
  owner: z.enum(["human", "rule", "native"]).optional(),
  q: z.string().max(80).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

const zBulk = z.object({
  target_ids: z.array(z.string().min(1).max(80)).min(1, "Chọn ít nhất một đối tượng").max(50, "Tối đa 50 đối tượng mỗi lần"),
  kind: z.literal("PAUSE_ENTITY"),
  reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500)
});

const zSimulate = z.object({
  daily_budget_minor: zMinor,
  expected_config_version: z.number().int().positive(),
  reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500)
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ S09
  app.get("/api/v1/campaigns", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign.read");
    const q = zList.parse(req.query ?? {});
    const p = resolvePeriod(ctx, q.period);
    const scope = await ctx.scopedAccountIds();
    const like = q.q && q.q.trim() ? `%${q.q.trim().replace(/[%_\\]/g, "")}%` : null;
    const ownerLike = q.owner === "human" ? "human" : q.owner === "rule" ? "rule:%" : q.owner === "native" ? "native:%" : null;
    const rows = await ctx.q<any>(
      `SELECT e.id, e.name, e.external_id, e.account_id, e.objective, e.campaign_type, e.delivery_status, e.learning_state, e.daily_budget_minor, e.currency,
              e.config_version, e.automation_owner, e.experiment_lock_id, e.bid_strategy,
              a.provider, a.name AS account_name, a.connection_state, a.write_enabled, a.autonomy, a.last_sync_at
       FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id
       WHERE e.entity_type = 'campaign' AND ($1::text[] IS NULL OR e.account_id = ANY($1)) AND ($2::text IS NULL OR a.provider = $2)
         AND ($3::text IS NULL OR e.account_id = $3) AND ($4::text IS NULL OR e.delivery_status = $4)
         AND ($5::text IS NULL OR e.name ILIKE $5 OR e.external_id ILIKE $5) AND ($6::text IS NULL OR coalesce(e.automation_owner,'human') LIKE $6)`,
      [scope, q.provider ?? null, q.account_id ?? null, q.status ?? null, like, ownerLike]
    );
    const ids = rows.map((r) => r.id);
    const [facts, leads, custs, caps, rules, openRecs] = await Promise.all([
      factAgg(ctx, ids, p.start, p.end),
      leadAgg(ctx, ids, p.start, p.end),
      customerAgg(ctx, ids, p.start, p.end),
      capabilityMap(ctx, [...new Set(rows.map((r) => r.account_id as string))]),
      ruleNames(ctx),
      ids.length ? ctx.q<{ target_id: string; id: string }>("SELECT target_id, id FROM recommendations WHERE kind = 'PAUSE_ENTITY' AND target_id = ANY($1) AND state = ANY($2)", [ids, OPEN_REC_STATES]) : Promise.resolve([])
    ]);
    const openPause = new Map(openRecs.map((r) => [r.target_id, r.id]));
    const canRevenue = ctx.has("revenue.read");
    const daysElapsed = p.days_elapsed;

    const items = rows.map((r) => {
      const f = facts.get(r.id);
      const l = leads.get(r.id) ?? { raw: 0, qualified: 0 };
      const c = custs.get(r.id) ?? { customers: 0, revenue: 0n };
      const cap = caps.get(r.account_id);
      const hasFacts = Boolean(f && f.keys.has("spend"));
      const spend = hasFacts ? f!.spend.toString() : null;
      const missingDays = hasFacts ? Math.max(0, daysElapsed - f!.spend_days) : daysElapsed;
      const readCap = capOf(cap, "read_insights");
      const dataNote = !hasFacts
        ? `Chưa có số liệu nền tảng trong kỳ${readCap.state !== "supported" ? ` (${readCap.reason})` : ""}`
        : missingDays > 0
          ? `Thiếu số liệu ${missingDays} ngày trong kỳ, ngày cuối có dữ liệu ${f!.last_day ? dm(f!.last_day) : "chưa có"}${readCap.state !== "supported" ? `; ${readCap.reason}` : ""}`
          : null;
      const impressions = hasFacts ? f!.impressions : null;
      const clicks = hasFacts ? f!.clicks : null;
      const ctr = hasFacts ? ratio(f!.clicks, f!.impressions) : null;
      const platformLeads = f && f.keys.has("platform_leads") ? f.platform_leads : null;
      const pause = writeCheck(ctx, r, cap, "pause_entity");
      const pauseState = openPause.has(r.id) ? { eligible: false, code: "CONFLICT", reason: "Đã có đề xuất tạm dừng đang mở", recommendation_id: openPause.get(r.id) } : pause.ok ? { eligible: true, code: null, reason: null } : { eligible: false, code: pause.code, reason: pause.reason };
      const budgetCap = capOf(cap, "update_budget");
      const pauseCap = capOf(cap, "pause_entity");
      const owner = ownerInfo(r.automation_owner, rules);
      return {
        id: r.id,
        name: r.name,
        external_id: r.external_id,
        provider: r.provider as Platform,
        provider_label: PLATFORM_LABEL[r.provider as Platform],
        account_id: r.account_id,
        account_name: r.account_name,
        objective: r.objective,
        campaign_type: r.campaign_type,
        bid_strategy: r.bid_strategy,
        delivery_status: r.delivery_status,
        delivery_label: DELIVERY_LABEL[r.delivery_status] ?? r.delivery_status,
        learning_state: r.learning_state,
        learning_label: r.learning_state ? LEARNING_LABEL[r.learning_state] ?? r.learning_state : null,
        daily_budget_minor: r.daily_budget_minor === null ? null : minor(r.daily_budget_minor),
        currency: r.currency,
        config_version: r.config_version,
        spend_minor: spend,
        spend_na_reason: spend === null ? dataNote : null,
        impressions,
        link_clicks: clicks,
        ctr,
        ctr_na_reason: ctr === null ? (hasFacts ? "Không có lượt hiển thị trong kỳ" : dataNote) : null,
        platform_leads: platformLeads,
        platform_leads_na_reason: platformLeads === null ? (hasFacts ? "Nền tảng không trả lead cho chiến dịch này trong kỳ" : dataNote) : null,
        leads_raw: l.raw,
        qualified_leads: l.qualified,
        new_customers: c.customers,
        cost_per_qualified_lead_minor: spend === null ? null : divMinor(spend, l.qualified),
        cpql_na_reason: spend === null ? dataNote : l.qualified === 0 ? "Chưa có lead đạt trong kỳ; chi tiêu vẫn được tính" : null,
        cpa_minor: spend === null ? null : divByNumber(spend, c.customers),
        cpa_na_reason: spend === null ? dataNote : c.customers > 0 ? null : "0 khách mới trong kỳ: CPA chưa xác định, chi tiêu vẫn hiển thị",
        revenue_internal_minor: canRevenue ? c.revenue.toString() : null,
        revenue_hidden_reason: canRevenue ? null : "Bạn không có quyền xem doanh thu",
        automation_owner: r.automation_owner ?? "human",
        owner,
        experiment_lock_id: r.experiment_lock_id,
        connection_state: r.connection_state,
        connection_label: CONNECTION_STATE_LABEL[r.connection_state as ConnectionState] ?? r.connection_state,
        write_enabled: r.write_enabled,
        capabilities: { update_budget: budgetCap, pause_entity: pauseCap, read_insights: readCap },
        data: { last_day: f?.last_day ?? null, missing_days: missingDays, partial: missingDays > 0, note: dataNote },
        pause: pauseState
      };
    });

    // Sort allowlist trên giá trị số (không so chuỗi tiền); null luôn xuống cuối, hoà thì theo id (ổn định cho cursor)
    const s = pickSort(q.sort, SORTS, "spend_minor");
    const keyed = items.map((it) => ({
      id: it.id,
      name: it.name,
      spend_minor: it.spend_minor === null ? null : Number(it.spend_minor),
      impressions: it.impressions,
      link_clicks: it.link_clicks,
      ctr: it.ctr,
      platform_leads: it.platform_leads,
      qualified_leads: it.qualified_leads,
      new_customers: it.new_customers,
      cost_per_qualified_lead_minor: it.cost_per_qualified_lead_minor === null ? null : Number(it.cost_per_qualified_lead_minor),
      cpa_minor: it.cpa_minor === null ? null : Number(it.cpa_minor),
      daily_budget_minor: it.daily_budget_minor === null ? null : Number(it.daily_budget_minor)
    }));
    const order = sortRows(keyed, s.key, q.sort ? s.dir : "desc").map((k) => k.id);
    const byId = new Map(items.map((i) => [i.id, i]));
    const sorted = order.map((id) => byId.get(id)!);
    const { items: pageItems, page } = pageOf(sorted, q.cursor, q.limit ?? 25);

    // Tổng chỉ trong phạm vi lọc; tỷ lệ tổng = tổng tử / tổng mẫu; không cộng tiền khác đơn vị
    const currencies = [...new Set(items.map((i) => i.currency))];
    const sameCurrency = currencies.length <= 1;
    const withFacts = items.filter((i) => i.spend_minor !== null);
    const tSpend = withFacts.reduce((a, i) => a + BigInt(i.spend_minor!), 0n);
    const tImpr = withFacts.reduce((a, i) => a + (i.impressions ?? 0), 0);
    const tClicks = withFacts.reduce((a, i) => a + (i.link_clicks ?? 0), 0);
    const tQl = items.reduce((a, i) => a + i.qualified_leads, 0);
    const tCust = items.reduce((a, i) => a + i.new_customers, 0);
    const totals = {
      rows: items.length,
      currency: sameCurrency ? currencies[0] ?? ctx.tenant.currency : null,
      spend_minor: sameCurrency ? tSpend.toString() : null,
      money_na_reason: sameCurrency ? null : "Các chiến dịch khác đơn vị tiền tệ: không cộng tiền khi chưa quy đổi có nguồn tỷ giá",
      impressions: tImpr,
      link_clicks: tClicks,
      ctr: ratio(tClicks, tImpr),
      qualified_leads: tQl,
      new_customers: tCust,
      cost_per_qualified_lead_minor: sameCurrency ? divMinor(tSpend.toString(), tQl) : null,
      cpa_minor: sameCurrency ? divByNumber(tSpend, tCust) : null,
      partial_rows: items.filter((i) => i.data.partial).length,
      note: `Tính trên ${items.length} chiến dịch thuộc bộ lọc hiện tại. CTR tổng = tổng click liên kết / tổng lượt hiển thị; CPA tổng = tổng chi tiêu / tổng khách mới. Không lấy trung bình các hàng.`
    };

    // Theo nền tảng: toàn bộ phạm vi người dùng được xem, không phụ thuộc bộ lọc (bộ lọc không làm đổi tổng ngoài phạm vi lọc)
    const [plat, leadByCh] = await Promise.all([platformTotals(ctx, p.start, p.end, scope), leadTotals(ctx, p.start, p.end)]);
    const byProvider = plat.map((x) => ({ provider: x.provider, label: PLATFORM_LABEL[x.provider], spend_minor: x.spend_minor, qualified_leads: leadByCh.by_channel[x.provider]?.qualified ?? 0 }));
    const accounts = await ctx.q<{ id: string; name: string; provider: string }>("SELECT id, name, provider FROM ad_accounts WHERE ($1::text[] IS NULL OR id = ANY($1)) ORDER BY provider, name", [scope]);

    return sendOk(reply, {
      period: p,
      items: pageItems,
      totals,
      by_provider: byProvider,
      by_provider_note: "Toàn bộ phạm vi tài khoản bạn được xem trong kỳ, không phụ thuộc bộ lọc bảng",
      accounts,
      sort: { key: s.key, dir: q.sort ? s.dir : "desc" },
      can: {
        prepare_pause: ctx.has("recommendation.create") ? null : "Bạn không có quyền tạo đề xuất",
        create_campaign: ctx.has("campaign_draft.manage") ? null : "Bạn không có quyền tạo chiến dịch",
        view_revenue: canRevenue
      }
    }, await ctx.meta(), { page });
  });

  // Chuẩn bị tạm dừng hàng loạt: tạo đề xuất chờ duyệt cho từng target hợp lệ; KHÔNG gọi nền tảng, KHÔNG tạo action plan
  app.post("/api/v1/campaigns/bulk-proposals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.create");
    return withIdempotency(req, reply, "POST /campaigns/bulk-proposals", async () => {
      const b = zBulk.parse(req.body ?? {});
      const targetIds = [...new Set(b.target_ids)];
      const scope = await ctx.scopedAccountIds();
      const policy = await activePolicy(ctx);
      const meta = await ctx.meta();
      const snapshotId = meta.snapshot_id;
      const p = resolvePeriod(ctx);
      const ents = await ctx.q<any>(
        `SELECT e.id, e.entity_type, e.name, e.account_id, e.delivery_status, e.config_version, e.experiment_lock_id, e.daily_budget_minor, e.currency,
                a.provider, a.write_enabled, a.connection_state
         FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = ANY($1)`,
        [targetIds]
      );
      const entMap = new Map(ents.map((e) => [e.id as string, e]));
      const caps = await capabilityMap(ctx, [...new Set(ents.map((e) => e.account_id as string))]);
      const open = await ctx.q<{ target_id: string; id: string }>("SELECT target_id, id FROM recommendations WHERE kind = 'PAUSE_ENTITY' AND target_id = ANY($1) AND state = ANY($2)", [targetIds, OPEN_REC_STATES]);
      const openMap = new Map(open.map((o) => [o.target_id, o.id]));
      const campaignIds = ents.filter((e) => e.entity_type === "campaign").map((e) => e.id as string);
      const [facts, leads] = await Promise.all([factAgg(ctx, campaignIds, p.start, p.end), leadAgg(ctx, campaignIds, p.start, p.end)]);

      type Result = { target_id: string; name: string | null; ok: boolean; recommendation_id?: string; code?: ErrorCode; message_vi?: string };
      const results: Result[] = [];
      const toCreate: { e: any; rec: Record<string, any> }[] = [];
      for (const id of targetIds) {
        const e = entMap.get(id);
        if (!e || !["campaign", "ad_set", "ad_group", "asset_group", "ad"].includes(e.entity_type)) {
          results.push({ target_id: id, name: null, ok: false, code: "NOT_FOUND", message_vi: "Không tìm thấy chiến dịch, nhóm hoặc quảng cáo này trong doanh nghiệp" });
          continue;
        }
        if (scope && !scope.includes(e.account_id)) {
          results.push({ target_id: id, name: e.name, ok: false, code: "TENANT_FORBIDDEN", message_vi: "Ngoài phạm vi tài khoản bạn được giao" });
          continue;
        }
        const chk = writeCheck(ctx, e, caps.get(e.account_id), "pause_entity");
        if (!chk.ok) {
          results.push({ target_id: id, name: e.name, ok: false, code: chk.code, message_vi: chk.reason });
          continue;
        }
        if (openMap.has(id)) {
          results.push({ target_id: id, name: e.name, ok: false, code: "CONFLICT", message_vi: "Đã có đề xuất tạm dừng đang mở cho đối tượng này", recommendation_id: openMap.get(id) });
          continue;
        }
        if (!policy) {
          results.push({ target_id: id, name: e.name, ok: false, code: "POLICY_REJECTED", message_vi: "Chưa có chính sách tự động đang áp dụng để gắn phiên bản chính sách" });
          continue;
        }
        if (!snapshotId) {
          results.push({ target_id: id, name: e.name, ok: false, code: "DATA_NOT_READY", message_vi: "Chưa có snapshot số liệu để làm bằng chứng" });
          continue;
        }
        const f = facts.get(id);
        const l = leads.get(id);
        const metrics: Record<string, unknown>[] = [];
        if (e.entity_type === "campaign") {
          metrics.push({ key: "spend", value_minor: f ? f.spend.toString() : null, window: p.label, source: PLATFORM_LABEL[e.provider as Platform] });
          metrics.push({ key: "qualified_leads", value: l?.qualified ?? 0, window: p.label, source: "CRM" });
          if (f && l && l.qualified > 0) metrics.push({ key: "cost_per_qualified_lead", value_minor: divMinor(f.spend.toString(), l.qualified), window: p.label, source: "CRM + nền tảng" });
          if (f) metrics.push({ key: "ctr_link", value: ratio(f.clicks, f.impressions), window: p.label, source: PLATFORM_LABEL[e.provider as Platform] });
        }
        const before = { status: e.delivery_status };
        const after = { status: "paused" };
        const payload = { kind: "PAUSE_ENTITY", target_id: id, before, after, expected_config_version: e.config_version, evidence_snapshot_id: snapshotId, policy_version: policy.policy_version };
        const budget = e.daily_budget_minor === null ? 0n : BigInt(minor(e.daily_budget_minor));
        toCreate.push({
          e,
          rec: {
            id: newId("rec"),
            payload,
            payload_hash: hashPayload(payload),
            evidence: { metrics, data_checks: [{ label: "Đối tượng thuộc phạm vi được giao", ok: true }, { label: "Tài khoản hỗ trợ tạm dừng (pause_entity)", ok: true }, { label: "Không bị khoá bởi thử nghiệm", ok: true }], hypotheses: [], source: "S09 Chuẩn bị tạm dừng" },
            delta: (-budget).toString(),
            expected_outcome: { daily_budget_released_minor: budget.toString(), note: "Tạm dừng làm dừng phân phối; chạy lại có thể khiến nền tảng học lại" }
          }
        });
      }

      if (toCreate.length) {
        const corr = ctx.correlationId;
        await ctx.tx(async (q) => {
          for (const { e, rec } of toCreate) {
            await q.query(
              `INSERT INTO recommendations (id, tenant_id, kind, title, target_id, account_id, provider, priority, before_json, after_json, payload_hash, expected_config_version, evidence_snapshot_id, evidence, policy_version, risk_level, estimated_budget_delta_minor, currency, expected_outcome, confidence, reason, evaluation_after_hours, depends_on_sources, state, created_by, expires_at, fingerprint, created_at, updated_at)
               VALUES ($1,$2,'PAUSE_ENTITY',$3,$4,$5,$6,'medium',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,72,$20,'awaiting_approval',$21,$22,$23,$24,$24)`,
              [
                rec.id, ctx.tenant.id, `Tạm dừng: ${e.name}`, e.id, e.account_id, e.provider,
                JSON.stringify(rec.payload.before), JSON.stringify(rec.payload.after), rec.payload_hash, e.config_version, rec.payload.evidence_snapshot_id,
                JSON.stringify(rec.evidence), rec.payload.policy_version, e.entity_type === "campaign" ? "medium" : "low", rec.delta, e.currency,
                JSON.stringify(rec.expected_outcome), JSON.stringify({ basis: "Đề xuất do người vận hành tạo từ màn Quản lý chiến dịch", level: "do người tạo đánh giá" }),
                b.reason, [`src_${e.provider}`], ctx.user.id, new Date(ctx.now().getTime() + 24 * 3_600_000).toISOString(), `PAUSE_ENTITY:${e.id}`, ctx.nowIso()
              ]
            );
            await audit(q, ctx, { action: "recommendation.created", object_type: "recommendation", object_id: rec.id, summary: `Chuẩn bị tạm dừng ${e.name} (đề xuất chờ duyệt, chưa gửi nền tảng): ${b.reason}`, after_hash: rec.payload_hash, correlation_id: corr });
            await outbox(q, ctx, "recommendation.created", rec.id, { id: rec.id, kind: "PAUSE_ENTITY", target_id: e.id }, corr);
            results.push({ target_id: e.id, name: e.name, ok: true, recommendation_id: rec.id });
          }
        });
      }
      // Giữ thứ tự theo target_ids gửi lên
      const pos = new Map(targetIds.map((id, i) => [id, i]));
      results.sort((a, b2) => (pos.get(a.target_id) ?? 0) - (pos.get(b2.target_id) ?? 0));
      const created = results.filter((r) => r.ok).length;
      const status = created === results.length ? 201 : 207;
      return {
        status,
        body: {
          data: { results, created, rejected: results.length - created, partial: created > 0 && created < results.length, mutated_platform: false, next: created ? "/recommendations?state=awaiting_approval" : null, note: "Chỉ tạo đề xuất chờ duyệt. Chưa có thay đổi nào được gửi tới nền tảng." },
          meta: await ctx.meta({ partial: created < results.length })
        }
      };
    }, { required: true });
  });

  // ------------------------------------------------------------------ S10
  async function loadCampaign(ctx: Ctx, id: string) {
    const e = (
      await ctx.q<any>(
        `SELECT e.*, a.provider, a.name AS account_name, a.external_id AS account_external_id, a.connection_state, a.write_enabled, a.autonomy, a.last_sync_at, a.timezone AS account_timezone,
                pr.name AS product_name
         FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id
         LEFT JOIN products pr ON pr.id = e.product_id AND pr.tenant_id = e.tenant_id
         WHERE e.id = $1 AND e.entity_type = 'campaign'`,
        [id]
      )
    )[0];
    if (!e) throw new DomainError("NOT_FOUND");
    await ctx.assertAccountInScope(e.account_id);
    const descendants = await ctx.q<any>(
      `WITH RECURSIVE t AS (
         SELECT id, parent_id, entity_type, name, config_version, delivery_status, learning_state, config, 1 AS depth FROM ad_entities WHERE parent_id = $1
         UNION ALL
         SELECT c.id, c.parent_id, c.entity_type, c.name, c.config_version, c.delivery_status, c.learning_state, c.config, t.depth + 1 FROM ad_entities c JOIN t ON c.parent_id = t.id WHERE t.depth < 4
       ) SELECT * FROM t ORDER BY depth, id`,
      [id]
    );
    return { e, descendants };
  }

  app.get("/api/v1/campaigns/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign.read");
    const { id } = req.params as { id: string };
    const { e, descendants } = await loadCampaign(ctx, id);
    const provider = e.provider as Platform;
    const [caps, rules, policy] = await Promise.all([capabilityMap(ctx, [e.account_id]), ruleNames(ctx), activePolicy(ctx)]);
    const cap = caps.get(e.account_id);
    const sets = descendants.filter((d) => SET_TYPES.includes(d.entity_type));
    const ads = descendants.filter((d) => d.entity_type === "ad");
    const keywords = descendants.filter((d) => d.entity_type === "keyword");
    const creativeIds = [...new Set(ads.map((a) => a.config?.creative_id).filter(Boolean))];
    const setLabel = sets[0]?.entity_type === "ad_set" ? "ad set" : sets[0]?.entity_type === "asset_group" ? "asset group" : "ad group";
    const counts = [1, 1, sets.length, ads.length, creativeIds.length];
    const hierarchy = PLATFORM_HIERARCHY[provider].map((label, i) => ({ level: i, label, count: counts[i] ?? null }));
    const experiment = e.experiment_lock_id ? (await ctx.q<any>("SELECT id, name, state FROM experiments WHERE id = $1", [e.experiment_lock_id]))[0] ?? { id: e.experiment_lock_id, name: e.experiment_lock_id, state: "unknown" } : null;
    const versions = new Map<string, number>([[e.id, e.config_version], ...descendants.map((d) => [d.id as string, d.config_version as number] as [string, number])]);
    const allIds = [...versions.keys()];
    const recs = await ctx.q<any>(
      "SELECT r.id, r.title, r.kind, r.state, r.target_id, r.expected_config_version, r.created_at, r.expires_at, r.blocked_reason, r.created_by, r.priority FROM recommendations r WHERE r.target_id = ANY($1) AND r.state = ANY($2) ORDER BY r.created_at DESC",
      [allIds, OPEN_REC_STATES]
    );
    const nowMs = ctx.now().getTime();
    const openRecs = recs.map((r) => {
      const stale = versions.get(r.target_id) !== r.expected_config_version;
      const expired = new Date(r.expires_at).getTime() <= nowMs;
      return {
        id: r.id, title: r.title, kind: r.kind, kind_label: ACTION_KIND_LABEL[r.kind as ActionKind] ?? r.kind, state: r.state, state_label: PROPOSAL_STATE_LABEL[r.state as keyof typeof PROPOSAL_STATE_LABEL] ?? r.state,
        priority: r.priority, target_id: r.target_id, target_is_campaign: r.target_id === e.id, expected_config_version: r.expected_config_version, current_config_version: versions.get(r.target_id) ?? null,
        stale, stale_reason: stale ? `Cấu hình đối tượng đã đổi (phiên bản hiện tại ${versions.get(r.target_id)}, đề xuất dựa trên ${r.expected_config_version}). Đề xuất không thể áp dụng, cần tạo đề xuất mới.` : null,
        expired, blocked_reason: r.blocked_reason, created_at: iso(r.created_at), expires_at: iso(r.expires_at)
      };
    });
    const capabilities = CAPABILITY_KEYS.map((k) => ({ key: k, label: CAPABILITY_LABEL[k], ...capOf(cap, k) }));
    const meta = await ctx.meta();
    const last = (await ctx.q<{ d: string | null }>("SELECT max(date)::text AS d FROM metric_facts WHERE entity_id = $1 AND metric_key = 'spend'", [e.id]))[0]?.d ?? null;
    const sources = await ctx.q<any>("SELECT id, name, status, watermark, quality_policy FROM data_sources WHERE id = ANY($1) ORDER BY id", [[`src_${provider}`, "src_crm"]]);
    const freshness = sources.map((s) => {
      const age = s.watermark ? (nowMs - new Date(s.watermark).getTime()) / 3_600_000 : null;
      const max = Number(s.quality_policy?.max_freshness_hours ?? 6);
      return { source_id: s.id, name: s.name, status: s.status, watermark: iso(s.watermark), age_hours: age === null ? null : Math.round(age * 10) / 10, max_hours: max, ok: s.status === "connected" && age !== null && age <= max };
    });
    const target: WriteTarget = { ...e };
    const budgetChk = writeCheck(ctx, target, cap, "update_budget");
    const createReason = !ctx.has("recommendation.create")
      ? "Bạn không có quyền tạo đề xuất"
      : e.daily_budget_minor === null
        ? "Chiến dịch không có ngân sách ngày ở cấp chiến dịch"
        : !budgetChk.ok
          ? budgetChk.reason
          : !policy
            ? "Chưa có chính sách tự động đang áp dụng"
            : !meta.snapshot_id
              ? "Chưa có snapshot số liệu làm bằng chứng"
              : null;
    const simulateReason = !ctx.has("campaign.plan")
      ? "Cần quyền lập kế hoạch chiến dịch (campaign.plan)"
      : !(ctx.tenant.is_demo && ctx.config.appMode === "demo")
        ? "Chỉ dùng trong chế độ dữ liệu minh hoạ"
        : e.daily_budget_minor === null
          ? "Chiến dịch không có ngân sách ngày ở cấp chiến dịch"
          : null;
    const schedule = e.config?.schedule ?? null;
    return sendOk(reply, {
      id: e.id,
      name: e.name,
      external_id: e.external_id,
      provider,
      provider_label: PLATFORM_LABEL[provider],
      account: { id: e.account_id, name: e.account_name, external_id: e.account_external_id, connection_state: e.connection_state, connection_label: CONNECTION_STATE_LABEL[e.connection_state as ConnectionState] ?? e.connection_state, write_enabled: e.write_enabled, autonomy: e.autonomy, last_sync_at: iso(e.last_sync_at), timezone: e.account_timezone },
      objective: e.objective,
      campaign_type: e.campaign_type,
      bid_strategy: e.bid_strategy,
      product: e.product_id ? { id: e.product_id, name: e.product_name } : null,
      delivery_status: e.delivery_status,
      delivery_label: DELIVERY_LABEL[e.delivery_status] ?? e.delivery_status,
      learning_state: e.learning_state,
      learning_label: e.learning_state ? LEARNING_LABEL[e.learning_state] ?? e.learning_state : null,
      daily_budget_minor: e.daily_budget_minor === null ? null : minor(e.daily_budget_minor),
      lifetime_budget_minor: e.lifetime_budget_minor === null ? null : minor(e.lifetime_budget_minor),
      currency: e.currency,
      schedule: schedule ? { start: schedule.start ?? null, end: schedule.end ?? null, timezone: schedule.timezone ?? null } : null,
      config_version: e.config_version,
      config_hash: e.config_hash,
      version: e.version,
      owner: ownerInfo(e.automation_owner, rules),
      experiment,
      hierarchy,
      hierarchy_note: `Cấu trúc gốc ${PLATFORM_LABEL[provider]}: ${PLATFORM_HIERARCHY[provider].join(" > ")}`,
      structure: { sets: sets.length, set_label: setLabel, ads: ads.length, creatives: creativeIds.length, keywords: keywords.length },
      capabilities,
      capability_checked_at: cap?.checked_at ?? null,
      capability_expires_at: cap?.expires_at ?? null,
      data_freshness: { last_fact_date: last, account_last_sync_at: iso(e.last_sync_at), sources: freshness, snapshot_id: meta.snapshot_id, data_as_of: meta.data_as_of },
      open_recommendations: openRecs,
      policy: policy ? { id: policy.id, version: policy.policy_version, autonomy: policy.autonomy, allowed_actions: policy.allowed_actions, max_daily_budget_minor: policy.limits?.max_daily_budget_minor ?? null, max_delta_pct: policy.limits?.max_delta_pct ?? null } : null,
      evidence_snapshot_id: meta.snapshot_id,
      can: { create_recommendation: createReason, simulate_external_edit: simulateReason, view_revenue: ctx.has("revenue.read") }
    }, meta);
  });

  app.get("/api/v1/campaigns/:id/performance", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign.read");
    const { id } = req.params as { id: string };
    const q = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), compare: z.enum(["prev", "none"]).optional() }).parse(req.query ?? {});
    const { e, descendants } = await loadCampaign(ctx, id);
    const provider = e.provider as Platform;
    const p = resolvePeriod(ctx, q.period);
    const tz = ctx.tenant.timezone;
    const days = daysBetween(p.start, p.end);
    const compare = (q.compare ?? "prev") === "prev";
    const prevEnd = addDaysYmd(p.start, -1);
    const prevStart = addDaysYmd(prevEnd, -(days.length - 1));
    const prevDays = daysBetween(prevStart, prevEnd);
    const canRevenue = ctx.has("revenue.read");
    const today = localDate(ctx.now(), tz);

    // Chuỗi ngày cấp chiến dịch cho kỳ hiện tại và kỳ so sánh cùng độ dài
    const daily = async (start: string, end: string) => {
      const rows = await ctx.q<{ d: string; metric_key: string; v: string }>("SELECT date::text AS d, metric_key, sum(value)::text AS v FROM metric_facts WHERE entity_id = $1 AND date BETWEEN $2 AND $3 GROUP BY 1, 2", [id, start, end]);
      const m = new Map<string, Record<string, string>>();
      for (const r of rows) m.set(r.d, { ...(m.get(r.d) ?? {}), [r.metric_key]: minor(r.v) });
      return m;
    };
    const dailyLeads = async (start: string, end: string) => {
      const rows = await ctx.q<{ d: string; raw: string; q: string }>(
        `SELECT (created_at AT TIME ZONE $4)::date::text AS d, count(*)::text AS raw, count(*) FILTER (WHERE status IN ('qualified','converted'))::text AS q
         FROM leads WHERE campaign_entity_id = $1 AND (created_at AT TIME ZONE $4)::date BETWEEN $2 AND $3 GROUP BY 1`,
        [id, start, end, tz]
      );
      return new Map(rows.map((r) => [r.d, { raw: num(r.raw), qualified: num(r.q) }]));
    };
    const leadsExist = async (start: string, end: string) => num((await ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM leads WHERE (created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2", [start, end, tz]))[0]?.n) > 0;
    const attrib = async (start: string, end: string) => (await ctx.q<{ attribution: string; time_basis: string }>("SELECT DISTINCT attribution, time_basis FROM metric_facts WHERE entity_id = $1 AND date BETWEEN $2 AND $3", [id, start, end])).map((r) => `${r.attribution}|${r.time_basis}`).sort();

    const [cur, prev, curLeads, prevLeads, prevHasLeads, curAttr, prevAttr, custCur, custPrev, goal] = await Promise.all([
      daily(p.start, p.end),
      compare ? daily(prevStart, prevEnd) : Promise.resolve(new Map<string, Record<string, string>>()),
      dailyLeads(p.start, p.end),
      compare ? dailyLeads(prevStart, prevEnd) : Promise.resolve(new Map<string, { raw: number; qualified: number }>()),
      compare ? leadsExist(prevStart, prevEnd) : Promise.resolve(false),
      attrib(p.start, p.end),
      compare ? attrib(prevStart, prevEnd) : Promise.resolve([] as string[]),
      customerAgg(ctx, [id], p.start, p.end),
      compare ? customerAgg(ctx, [id], prevStart, prevEnd) : Promise.resolve(new Map<string, { customers: number; revenue: bigint }>()),
      activeGoal(ctx, p.start)
    ]);

    const sumOf = (m: Map<string, Record<string, string>>, key: string) => {
      let any = false;
      let s = 0n;
      for (const v of m.values()) if (v[key] !== undefined) { any = true; s += BigInt(v[key]); }
      return any ? s : null;
    };
    const sumLeads = (m: Map<string, { raw: number; qualified: number }>) => [...m.values()].reduce((a, v) => ({ raw: a.raw + v.raw, qualified: a.qualified + v.qualified }), { raw: 0, qualified: 0 });

    // Độ trưởng thành: độ trễ xác nhận lead đạt quan sát được của chiến dịch
    const lagRow = (await ctx.q<{ lag: string | null }>("SELECT max(extract(epoch FROM (qualified_at - created_at)) / 86400)::text AS lag FROM leads WHERE campaign_entity_id = $1 AND qualified_at IS NOT NULL", [id]))[0];
    const observedLag = lagRow?.lag ? Math.ceil(Number(lagRow.lag)) : null;
    const lagDays = observedLag ?? Number(goal?.assumptions?.conversion_lag_days ?? 7);
    const lastFact = [...cur.keys()].filter((d) => cur.get(d)!.spend !== undefined).sort().pop() ?? null;
    const immatureFrom = addDaysYmd(today, -(lagDays - 1));
    const missing = days.filter((d) => cur.get(d)?.spend === undefined);

    const series = days.map((d, i) => {
      const v = cur.get(d);
      const pv = compare ? prev.get(prevDays[i]) : undefined;
      const l = curLeads.get(d) ?? { raw: 0, qualified: 0 };
      const pl = compare ? prevLeads.get(prevDays[i]) ?? { raw: 0, qualified: 0 } : null;
      const spend = v?.spend ?? null;
      const impr = v?.impressions !== undefined ? Number(v.impressions) : null;
      const clicks = v?.link_clicks !== undefined ? Number(v.link_clicks) : null;
      const pImpr = pv?.impressions !== undefined ? Number(pv.impressions) : null;
      const pClicks = pv?.link_clicks !== undefined ? Number(pv.link_clicks) : null;
      return {
        date: d,
        prev_date: compare ? prevDays[i] : null,
        spend_minor: spend,
        impressions: impr,
        link_clicks: clicks,
        ctr: impr !== null && clicks !== null ? ratio(clicks, impr) : null,
        platform_leads: v?.platform_leads !== undefined ? Number(v.platform_leads) : null,
        qualified_leads: l.qualified,
        leads_raw: l.raw,
        mature: d < immatureFrom,
        prev_spend_minor: pv?.spend ?? null,
        prev_ctr: pImpr !== null && pClicks !== null ? ratio(pClicks, pImpr) : null,
        prev_platform_leads: pv?.platform_leads !== undefined ? Number(pv.platform_leads) : null,
        prev_qualified_leads: pl && prevHasLeads ? pl.qualified : null
      };
    });

    // KPI cùng định nghĩa cho hai kỳ
    const spendC = sumOf(cur, "spend");
    const spendP = compare ? sumOf(prev, "spend") : null;
    const imprC = sumOf(cur, "impressions");
    const imprP = compare ? sumOf(prev, "impressions") : null;
    const clickC = sumOf(cur, "link_clicks");
    const clickP = compare ? sumOf(prev, "link_clicks") : null;
    const plC = sumOf(cur, "platform_leads");
    const plP = compare ? sumOf(prev, "platform_leads") : null;
    const pvC = sumOf(cur, "platform_conversion_value");
    const pvP = compare ? sumOf(prev, "platform_conversion_value") : null;
    const lC = sumLeads(curLeads);
    const lP = sumLeads(prevLeads);
    const qlP = compare && prevHasLeads ? lP.qualified : null;
    const cC = custCur.get(id) ?? { customers: 0, revenue: 0n };
    const cP = compare ? custPrev.get(id) ?? { customers: 0, revenue: 0n } : null;
    const ctrC = imprC !== null && clickC !== null ? ratio(Number(clickC), Number(imprC)) : null;
    const ctrP = imprP !== null && clickP !== null ? ratio(Number(clickP), Number(imprP)) : null;
    const cpqlC = spendC !== null ? divMinor(spendC.toString(), lC.qualified) : null;
    const cpqlP = spendP !== null && qlP !== null ? divMinor(spendP.toString(), qlP) : null;
    const cplC = spendC !== null && plC !== null ? divMinor(spendC.toString(), Number(plC)) : null;
    const cplP = spendP !== null && plP !== null ? divMinor(spendP.toString(), Number(plP)) : null;
    const cpaC = spendC !== null ? divByNumber(spendC, cC.customers) : null;
    const cpaP = spendP !== null && cP ? divByNumber(spendP, cP.customers) : null;

    const kpi = (key: string, name: string, value: string | number | null, previous: string | number | null, extra: Record<string, unknown> = {}) => {
      const def = METRICS[key];
      const d = delta(value === null ? null : Number(value), previous === null ? null : Number(previous), def?.good_direction ?? "neutral");
      return { key, name, unit: def?.unit ?? "count", value, previous, change: d.change, tone: d.tone, formula_vi: def?.formula_vi ?? null, source_vi: def?.source_vi ?? null, na_condition_vi: def?.na_condition_vi ?? null, ...extra };
    };
    const noData = "Chưa có số liệu nền tảng trong kỳ";
    const kpis = [
      kpi("spend", "Chi tiêu", spendC === null ? null : spendC.toString(), spendP === null ? null : spendP.toString(), { na_reason: spendC === null ? noData : null }),
      kpi("platform_leads", "Lead nền tảng", plC === null ? null : Number(plC), plP === null ? null : Number(plP), { unit: "count", formula_vi: "Lead do nền tảng tự ghi nhận theo attribution của nền tảng", source_vi: PLATFORM_LABEL[provider], na_reason: plC === null ? "Nền tảng không trả lead cho chiến dịch này" : null }),
      kpi("qualified_leads", "Lead đạt (CRM)", lC.qualified, qlP, { na_reason: null, previous_na_reason: compare && !prevHasLeads ? "Kỳ so sánh chưa có dữ liệu lead từ CRM" : null, note: "Theo cohort ngày tạo lead" }),
      kpi("link_clicks", "Click liên kết", clickC === null ? null : Number(clickC), clickP === null ? null : Number(clickP), { na_reason: clickC === null ? noData : null }),
      kpi("ctr_link", "CTR liên kết", ctrC, ctrP, { na_reason: ctrC === null ? "Không có lượt hiển thị" : null, change_points: ctrC !== null && ctrP !== null ? ctrC - ctrP : null }),
      kpi("cost_per_qualified_lead", "Chi phí lead đạt", cpqlC, cpqlP, { na_reason: cpqlC === null ? (spendC === null ? noData : "Chưa có lead đạt; chi tiêu vẫn được tính") : null }),
      kpi("cpl_platform", "Chi phí mỗi lead nền tảng", cplC, cplP, { unit: "money", formula_vi: "Chi tiêu / lead nền tảng", source_vi: PLATFORM_LABEL[provider], na_condition_vi: "Không có lead nền tảng", na_reason: cplC === null ? "Không có lead nền tảng" : null }),
      kpi("new_customers", "Khách mới (phân bổ nội bộ)", cC.customers, cP ? cP.customers : null, { note: "Mô hình internal_v1" }),
      kpi("cost_per_new_customer", "CPA (chi phí khách mới)", cpaC, cpaP, { na_reason: cpaC === null ? (spendC === null ? noData : "0 khách mới: CPA chưa xác định, chi tiêu vẫn hiển thị") : null }),
      kpi("platform_conversion_value", "Giá trị nền tảng tự nhận", pvC === null ? null : pvC.toString(), pvP === null ? null : pvP.toString(), { na_reason: pvC === null ? "Nền tảng không trả giá trị chuyển đổi" : null, note: "Không phải doanh thu thật; có thể trùng với kênh khác" }),
      ...(canRevenue
        ? [kpi("revenue_attributed", "Doanh thu phân bổ nội bộ", cC.revenue.toString(), cP ? cP.revenue.toString() : null, { unit: "money", formula_vi: "Doanh thu thuần phân bổ theo internal_v1", source_vi: "Phân bổ nội bộ", na_condition_vi: "Không có", na_reason: null })]
        : [])
    ];

    // Nhóm quảng cáo và mẫu: số liệu từ ad-level facts
    const sets = descendants.filter((d) => SET_TYPES.includes(d.entity_type));
    const adRows = descendants.filter((d) => d.entity_type === "ad");
    const adFacts = await factAgg(ctx, adRows.map((a) => a.id), p.start, p.end);
    const creativeIds = [...new Set(adRows.map((a) => a.config?.creative_id).filter(Boolean))] as string[];
    const creatives = creativeIds.length ? await ctx.q<any>("SELECT id, name, format, status, current_version, approved_version FROM creatives WHERE id = ANY($1)", [creativeIds]) : [];
    const crMap = new Map(creatives.map((c) => [c.id, c]));
    const setName = new Map(sets.map((s) => [s.id as string, s.name as string]));
    const ads = adRows.map((a) => {
      const f = adFacts.get(a.id);
      const cr = a.config?.creative_id ? crMap.get(a.config.creative_id) : null;
      return {
        id: a.id, name: a.name, ad_set_id: a.parent_id, ad_set_name: setName.get(a.parent_id) ?? null, delivery_status: a.delivery_status, delivery_label: DELIVERY_LABEL[a.delivery_status] ?? a.delivery_status,
        creative: cr ? { id: cr.id, name: cr.name, format: cr.format, status: cr.status } : a.config?.creative_id ? { id: a.config.creative_id, name: a.config.creative_id, format: null, status: null } : null,
        spend_minor: f ? f.spend.toString() : null, impressions: f ? f.impressions : null, link_clicks: f ? f.clicks : null, ctr: f ? ratio(f.clicks, f.impressions) : null,
        na_reason: f ? null : "Chưa có số liệu cấp quảng cáo trong kỳ",
        qualified_leads: null, qualified_na_reason: "CRM chưa gắn lead tới cấp quảng cáo, không tính lead đạt theo mẫu"
      };
    });
    const adSets = sets.map((s) => {
      const children = ads.filter((a) => a.ad_set_id === s.id);
      const withF = children.filter((c) => c.spend_minor !== null);
      const sp = withF.reduce((a, c) => a + BigInt(c.spend_minor!), 0n);
      const im = withF.reduce((a, c) => a + (c.impressions ?? 0), 0);
      const cl = withF.reduce((a, c) => a + (c.link_clicks ?? 0), 0);
      return {
        id: s.id, name: s.name, entity_type: s.entity_type, delivery_status: s.delivery_status, delivery_label: DELIVERY_LABEL[s.delivery_status] ?? s.delivery_status, learning_state: s.learning_state, learning_label: s.learning_state ? LEARNING_LABEL[s.learning_state] ?? s.learning_state : null,
        audience: s.config?.audience ?? null, ads: children.length, active_ads: children.filter((c) => c.delivery_status === "active").length,
        spend_minor: withF.length ? sp.toString() : null, impressions: withF.length ? im : null, link_clicks: withF.length ? cl : null, ctr: withF.length ? ratio(cl, im) : null,
        na_reason: withF.length ? null : "Chưa có số liệu cấp quảng cáo trong kỳ"
      };
    });
    const adSpendTotal = ads.reduce((a, x) => a + (x.spend_minor ? BigInt(x.spend_minor) : 0n), 0n);

    const comparable = !compare ? null : curAttr.length > 0 && prevAttr.length > 0 && curAttr.join(",") === prevAttr.join(",");
    const diagnosis = await diagnose(ctx, e, lastFact, lagDays, goal);

    return sendOk(reply, {
      campaign_id: id,
      period: p,
      compare: compare ? { start: prevStart, end: prevEnd, days: prevDays.length, label: `${range(prevStart, prevEnd)} (cùng ${prevDays.length} ngày ngay trước kỳ)` } : null,
      definitions: {
        attribution: curAttr.map((x) => x.split("|")[0]),
        time_basis: curAttr.map((x) => x.split("|")[1]),
        comparable,
        comparable_note: comparable === null ? "Không so sánh" : comparable ? "Hai kỳ dùng cùng định nghĩa chỉ số (click liên kết, lead nền tảng) và cùng attribution của nền tảng" : "Hai kỳ khác attribution hoặc thiếu dữ liệu một kỳ: không so sánh trực tiếp",
        link_clicks: "Click liên kết (không thay bằng click bất kỳ)",
        qualified_leads: "Lead đạt theo cohort ngày tạo lead trong CRM"
      },
      maturity: {
        qualification_lag_days: lagDays,
        lag_source: observedLag !== null ? "Độ trễ xác nhận lead đạt lớn nhất quan sát được của chiến dịch" : "Theo độ trễ chuyển đổi của kế hoạch đang áp dụng",
        immature_from: immatureFrom,
        immature_days: days.filter((d) => d >= immatureFrom),
        note: `Lead tạo từ ${dm(immatureFrom)} có thể chưa được sales xác nhận (độ trễ đến ${lagDays} ngày); số lead đạt và chi phí lead đạt các ngày này chưa trưởng thành.`
      },
      data_quality: { last_fact_date: lastFact, missing_days: missing, partial: missing.length > 0 },
      kpis,
      series,
      ad_sets: adSets,
      ads,
      ads_note: `Tổng hợp từ số liệu cấp quảng cáo; tổng chi tiêu các mẫu ${formatMoneyShort(adSpendTotal.toString(), e.currency)}.`,
      diagnosis
    }, await ctx.meta({ partial: missing.length > 0 || Boolean((await ctx.meta()).partial) }));
  });

  /** Chẩn đoán xác định từ dữ liệu: so 7 ngày gần nhất với 7 ngày trước; lead đạt so trên cohort đã trưởng thành. */
  async function diagnose(ctx: Ctx, e: any, lastFact: string | null, lagDays: number, goal: { assumptions: Record<string, any>; decomposition: Record<string, any> } | null) {
    const tz = ctx.tenant.timezone;
    const today = localDate(ctx.now(), tz);
    const D = lastFact ?? today;
    const Dm = addDaysYmd(today, -lagDays) < D ? addDaysYmd(today, -lagDays) : D;
    const from = addDaysYmd(Dm < D ? Dm : D, -13);
    const fRows = await ctx.q<{ d: string; metric_key: string; v: string }>("SELECT date::text AS d, metric_key, sum(value)::text AS v FROM metric_facts WHERE entity_id = $1 AND date BETWEEN $2 AND $3 GROUP BY 1, 2", [e.id, from, D]);
    const lRows = await ctx.q<{ d: string; q: string; raw: string }>(
      `SELECT (created_at AT TIME ZONE $4)::date::text AS d, count(*) FILTER (WHERE status IN ('qualified','converted'))::text AS q, count(*)::text AS raw
       FROM leads WHERE campaign_entity_id = $1 AND (created_at AT TIME ZONE $4)::date BETWEEN $2 AND $3 GROUP BY 1`,
      [e.id, from, today, tz]
    );
    const fm = new Map<string, Record<string, number>>();
    for (const r of fRows) fm.set(r.d, { ...(fm.get(r.d) ?? {}), [r.metric_key]: Number(minor(r.v)) });
    const lm = new Map(lRows.map((r) => [r.d, { q: num(r.q), raw: num(r.raw) }]));
    const win = (a: string, b: string) => {
      const ds = daysBetween(a, b);
      const missing = ds.filter((d) => fm.get(d)?.spend === undefined);
      const s = (k: string) => ds.reduce((acc, d) => acc + (fm.get(d)?.[k] ?? 0), 0);
      return { start: a, end: b, missing, spend: s("spend"), impressions: s("impressions"), clicks: s("link_clicks"), platform_leads: s("platform_leads"), has_pl: ds.some((d) => fm.get(d)?.platform_leads !== undefined), qualified: ds.reduce((acc, d) => acc + (lm.get(d)?.q ?? 0), 0) };
    };
    const c7 = win(addDaysYmd(D, -6), D);
    const p7 = win(addDaysYmd(D, -13), addDaysYmd(D, -7));
    const cm = win(addDaysYmd(Dm, -6), Dm);
    const pm = win(addDaysYmd(Dm, -13), addDaysYmd(Dm, -7));
    const cur = e.currency as string;
    const money = (v: number | string | null) => formatMoneyShort(v === null ? null : String(v), cur);
    const ctrC = ratio(c7.clicks, c7.impressions);
    const ctrP = ratio(p7.clicks, p7.impressions);
    const cplC = c7.has_pl && c7.platform_leads > 0 ? c7.spend / c7.platform_leads : null;
    const cplP = p7.has_pl && p7.platform_leads > 0 ? p7.spend / p7.platform_leads : null;
    const cpqlC = cm.qualified > 0 ? Math.round(cm.spend / cm.qualified) : null;
    const cpqlP = pm.qualified > 0 ? Math.round(pm.spend / pm.qualified) : null;
    const ceiling = goal?.decomposition?.cost_per_qualified_lead_ceiling_minor ? Number(goal.decomposition.cost_per_qualified_lead_ceiling_minor) : null;
    const chg = (a: number | null, b: number | null) => change(a, b);
    const sp = (r: number | null) => (r === null ? "không so sánh được" : formatSignedPercent(r));

    const observed = [
      { key: "spend", label: "Chi tiêu", current: String(Math.round(c7.spend)), previous: String(Math.round(p7.spend)), change: chg(c7.spend, p7.spend), unit: "money", window: range(c7.start, c7.end), previous_window: range(p7.start, p7.end), source: PLATFORM_LABEL[e.provider as Platform], statement: `Chi tiêu ${range(c7.start, c7.end)}: ${money(Math.round(c7.spend))}, 7 ngày trước đó ${money(Math.round(p7.spend))} (${sp(chg(c7.spend, p7.spend))}).` },
      { key: "ctr_link", label: "CTR liên kết", current: ctrC, previous: ctrP, change: chg(ctrC, ctrP), unit: "ratio", window: range(c7.start, c7.end), previous_window: range(p7.start, p7.end), source: PLATFORM_LABEL[e.provider as Platform], statement: `CTR liên kết ${formatPercent(ctrC, 2)} so với ${formatPercent(ctrP, 2)} (${sp(chg(ctrC, ctrP))}).` },
      ...(c7.has_pl || p7.has_pl
        ? [{ key: "cpl_platform", label: "Chi phí mỗi lead nền tảng", current: cplC === null ? null : String(Math.round(cplC)), previous: cplP === null ? null : String(Math.round(cplP)), change: chg(cplC, cplP), unit: "money", window: range(c7.start, c7.end), previous_window: range(p7.start, p7.end), source: PLATFORM_LABEL[e.provider as Platform], statement: `Chi phí mỗi lead nền tảng ${money(cplC === null ? null : Math.round(cplC))} so với ${money(cplP === null ? null : Math.round(cplP))} (${sp(chg(cplC, cplP))}).` }]
        : []),
      { key: "qualified_leads", label: "Lead đạt (cohort đã trưởng thành)", current: cm.qualified, previous: pm.qualified, change: chg(cm.qualified, pm.qualified), unit: "count", window: range(cm.start, cm.end), previous_window: range(pm.start, pm.end), source: "CRM", statement: `Lead đạt cohort ${range(cm.start, cm.end)}: ${cm.qualified}, cohort ${range(pm.start, pm.end)}: ${pm.qualified} (${sp(chg(cm.qualified, pm.qualified))}).` },
      { key: "cost_per_qualified_lead", label: "Chi phí lead đạt", current: cpqlC === null ? null : String(cpqlC), previous: cpqlP === null ? null : String(cpqlP), change: chg(cpqlC, cpqlP), unit: "money", window: range(cm.start, cm.end), previous_window: range(pm.start, pm.end), source: "CRM + nền tảng", statement: `Chi phí lead đạt ${money(cpqlC)} so với ${money(cpqlP)}${ceiling ? `; trần kế hoạch ${money(ceiling)}` : ""}.` }
    ];

    const [changes, alerts] = await Promise.all([
      ctx.q<any>("SELECT id, source, actor, field, before_value, after_value, occurred_at FROM config_changes WHERE entity_id = $1 AND (occurred_at AT TIME ZONE $3)::date BETWEEN $2 AND $4 ORDER BY occurred_at DESC", [e.id, p7.start, tz, D]),
      ctx.q<any>("SELECT id, title, severity, state FROM alerts WHERE entity_id = $1 AND state <> 'resolved' ORDER BY severity", [e.id])
    ]);
    const missingAll = [...new Set([...c7.missing, ...p7.missing])].sort();
    const immatureDays = daysBetween(addDaysYmd(today, -(lagDays - 1)), today);
    const hypotheses: { statement: string; basis: string[]; label: string }[] = [];
    const H = (statement: string, basis: string[]) => hypotheses.push({ statement, basis, label: "Giả thuyết" });
    if (immatureDays.length) H(`Lead đạt các ngày ${range(immatureDays[0], immatureDays[immatureDays.length - 1])} còn thấp có thể do sales chưa kịp xác nhận (độ trễ đến ${lagDays} ngày), chưa chắc hiệu quả giảm.`, ["maturity"]);
    const ctrChg = chg(ctrC, ctrP);
    if (ctrChg !== null && ctrChg <= -0.15) H("CTR liên kết giảm rõ: mẫu quảng cáo có thể đang mỏi hoặc tệp đối tượng bão hoà.", ["metric:ctr_link"]);
    if (ctrChg !== null && ctrChg >= 0.15) H("CTR liên kết tăng rõ: mẫu hoặc đối tượng hiện tại đang thu hút tốt hơn.", ["metric:ctr_link"]);
    const spChg = chg(c7.spend, p7.spend);
    const cplChg = chg(cplC, cplP);
    if (spChg !== null && spChg >= 0.1 && cplChg !== null && cplChg <= 0.05) H("Chi tiêu tăng nhưng chi phí mỗi lead nền tảng không tăng: có thể còn dư địa mở rộng ngân sách từng bước.", ["metric:spend", "metric:cpl_platform"]);
    if (spChg !== null && spChg >= 0.1 && cplChg !== null && cplChg > 0.15) H("Chi tiêu tăng kèm chi phí mỗi lead nền tảng tăng: hiệu quả biên có thể đang giảm khi mở rộng.", ["metric:spend", "metric:cpl_platform"]);
    for (const ch of changes.slice(0, 3)) H(`Thay đổi ${FIELD_LABEL[ch.field] ?? ch.field} ngày ${dm(localDate(new Date(ch.occurred_at), tz))} (${SOURCE_LABEL[ch.source] ?? ch.source}) có thể ảnh hưởng số liệu; quan sát trước và sau không chứng minh nhân quả.`, [`config_change:${ch.id}`]);
    if (missingAll.length) H(`Thiếu số liệu ngày ${missingAll.map(dm).join(", ")} nên so sánh có thể lệch.`, ["data_quality"]);
    if (e.experiment_lock_id) H(`Chiến dịch đang trong thử nghiệm ${e.experiment_lock_id}: thay đổi ngân sách hoặc mẫu lúc này có thể làm hỏng kết quả thử nghiệm.`, [`experiment:${e.experiment_lock_id}`]);
    for (const a of alerts) H(`Cảnh báo đang mở "${a.title}" có thể giải thích một phần biến động.`, [`alert:${a.id}`]);

    const snapshot = (await ctx.meta()).snapshot_id;
    const evidence_refs = [
      { ref: `metric_facts:${e.id}:${c7.start}..${c7.end}`, label: `Số liệu nền tảng ${range(c7.start, c7.end)}`, snapshot_id: snapshot },
      { ref: `metric_facts:${e.id}:${p7.start}..${p7.end}`, label: `Số liệu nền tảng ${range(p7.start, p7.end)}`, snapshot_id: snapshot },
      { ref: `leads:${e.id}:${pm.start}..${cm.end}`, label: `Lead CRM theo cohort ${range(pm.start, cm.end)}`, snapshot_id: null },
      ...changes.map((c) => ({ ref: `config_change:${c.id}`, label: `${FIELD_LABEL[c.field] ?? c.field}: ${c.before_value ?? ""} > ${c.after_value ?? ""} (${SOURCE_LABEL[c.source] ?? c.source})`, snapshot_id: null })),
      ...alerts.map((a) => ({ ref: `alert:${a.id}`, label: `Cảnh báo ${a.severity}: ${a.title}`, snapshot_id: null }))
    ];
    const missing_evidence = [
      ...(e.experiment_lock_id ? [] : ["Chưa có thử nghiệm đối chứng: không khẳng định nhân quả từ số liệu quan sát"]),
      ...(immatureDays.length ? [`Lead đạt ${immatureDays.length} ngày gần nhất chưa trưởng thành`] : []),
      ...(missingAll.length ? [`Thiếu số liệu nền tảng ${missingAll.length} ngày`] : []),
      "CRM chưa gắn lead tới cấp quảng cáo, chưa đánh giá chi phí lead đạt theo mẫu",
      ...(Math.min(cm.qualified, pm.qualified) < 30 ? [`Cỡ mẫu lead đạt mỗi cohort 7 ngày dưới 30 (${cm.qualified} và ${pm.qualified})`] : [])
    ];
    const n = Math.min(cm.qualified, pm.qualified);
    const dataIssue = !lastFact || missingAll.length > 0;
    const level = dataIssue || n < 30 ? "thấp" : "trung bình";
    const confidence_reason = `${level === "thấp" ? "Thấp" : "Trung bình"}: cỡ mẫu lead đạt ${cm.qualified} và ${pm.qualified} trên hai cohort 7 ngày đã trưởng thành${missingAll.length ? `, thiếu ${missingAll.length} ngày số liệu` : ", số liệu nền tảng đủ ngày"}; đây là so sánh quan sát, không phải kết quả kiểm định thử nghiệm nên không xếp mức cao.`;

    let tone: "success" | "warning" | "danger" | "info" = "info";
    let headline = "Cần theo dõi thêm";
    if (!lastFact) { tone = "warning"; headline = "Chưa có số liệu để chẩn đoán"; }
    else if (dataIssue) { tone = "warning"; headline = "Dữ liệu chưa đủ để kết luận"; }
    else if (ceiling !== null && cpqlC !== null && cpqlC > ceiling) { tone = "danger"; headline = "Chi phí lead đạt vượt trần kế hoạch"; }
    else if (ceiling !== null && cpqlC !== null && cpqlC <= ceiling) { tone = "success"; headline = "Chi phí lead đạt trong trần kế hoạch"; }

    let next: { action: string; label: string; href: string | null; detail: string };
    if (!lastFact || missingAll.length) next = { action: "check_data", label: "Kiểm tra nguồn dữ liệu", href: "/data-quality", detail: "Bổ sung ngày thiếu hoặc uỷ quyền lại kết nối trước khi ra quyết định ngân sách." };
    else if (e.experiment_lock_id) next = { action: "view_experiment", label: "Xem thử nghiệm đang chạy", href: "/experiments", detail: "Chờ thử nghiệm kết thúc trước khi đổi ngân sách hoặc mẫu." };
    else if (ctrChg !== null && ctrChg <= -0.15) next = { action: "view_ads", label: "Xem tab Mẫu", href: null, detail: "So CTR từng mẫu để chuẩn bị thay mẫu yếu; tạo đề xuất trước khi tạm dừng." };
    else if (tone === "success") next = { action: "create_budget_proposal", label: "Cân nhắc đề xuất ngân sách", href: null, detail: "Nếu muốn mở rộng, tạo đề xuất tăng từng bước trong giới hạn chính sách; theo dõi lại sau khi lead trưởng thành." };
    else if (tone === "danger") next = { action: "review", label: "Rà soát mẫu và đối tượng", href: null, detail: "Xem tab Nhóm quảng cáo và Mẫu để tìm phần kéo chi phí lên trước khi đề xuất giảm ngân sách." };
    else next = { action: "monitor", label: "Tiếp tục theo dõi", href: null, detail: "Chờ lead các ngày gần nhất trưởng thành rồi đánh giá lại." };

    return {
      generated_by: "rule_based_v1",
      deterministic: true,
      tone,
      headline,
      windows: { current: { start: c7.start, end: c7.end }, previous: { start: p7.start, end: p7.end }, mature_current: { start: cm.start, end: cm.end }, mature_previous: { start: pm.start, end: pm.end } },
      observed_facts: observed,
      hypotheses,
      evidence_refs,
      missing_evidence,
      confidence: { level, sample: { current: cm.qualified, previous: pm.qualified } },
      confidence_reason,
      recommended_next_step: next,
      note: "Chẩn đoán tính xác định từ dữ liệu theo quy tắc, không phải xác suất do AI tự đánh giá. Các dòng gắn nhãn Giả thuyết cần kiểm chứng."
    };
  }

  app.get("/api/v1/campaigns/:id/history", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign.read");
    const { id } = req.params as { id: string };
    const { e, descendants } = await loadCampaign(ctx, id);
    const names = new Map<string, { name: string; type: string }>([[e.id, { name: e.name, type: e.entity_type }], ...descendants.map((d) => [d.id as string, { name: d.name as string, type: d.entity_type as string }] as [string, { name: string; type: string }])]);
    const ids = [...names.keys()];
    const [changes, recs, rules] = await Promise.all([
      ctx.q<any>("SELECT * FROM config_changes WHERE entity_id = ANY($1) ORDER BY occurred_at DESC, id", [ids]),
      ctx.q<any>("SELECT id, title, kind, state, target_id, created_by, created_at, expected_config_version, payload_hash FROM recommendations WHERE target_id = ANY($1) ORDER BY created_at DESC", [ids]),
      ruleNames(ctx)
    ]);
    const canOps = ctx.has("operations.read");
    const canAudit = ctx.has("audit.read") || canOps;
    let plans: any[] | null = null;
    let ops: any[] = [];
    if (canOps) {
      plans = await ctx.q<any>("SELECT DISTINCT p.* FROM action_plans p JOIN action_operations o ON o.plan_id = p.id AND o.tenant_id = p.tenant_id WHERE o.target_id = ANY($1) ORDER BY p.created_at DESC", [ids]);
      ops = plans.length ? await ctx.q<any>("SELECT id, plan_id, seq, target_id, op_kind, state, before_json, desired_json, error_code, error_message, provider_receipt, submitted_at, verified_at FROM action_operations WHERE plan_id = ANY($1) ORDER BY plan_id, seq", [plans.map((p) => p.id)]) : [];
    }
    let auditRows: any[] | null = null;
    if (canAudit) {
      const objIds = [...ids, ...recs.map((r) => r.id), ...(plans ?? []).map((p) => p.id), ...ops.map((o) => o.id)];
      const corrs = (plans ?? []).map((p) => p.correlation_id);
      auditRows = await ctx.q<any>("SELECT id, actor_name, action, object_type, object_id, summary, occurred_at FROM audit_events WHERE object_id = ANY($1) OR correlation_id = ANY($2) ORDER BY occurred_at DESC LIMIT 100", [objIds, corrs]);
    }
    const runs = ctx.has("automation.read") ? await ctx.q<any>("SELECT id, rule_id, mode, result, reasons, action_plan_id, occurred_at FROM rule_runs WHERE target_id = ANY($1) ORDER BY occurred_at DESC LIMIT 50", [ids]) : null;
    const userIds = [...new Set(recs.map((r) => r.created_by).filter((x: string) => !String(x).startsWith("agent:")))];
    const users = userIds.length ? (await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [userIds])).rows : [];
    const uMap = new Map(users.map((u) => [u.id, u.name]));
    return sendOk(reply, {
      campaign_id: id,
      config_changes: changes.map((c) => ({
        id: c.id, entity_id: c.entity_id, entity_name: names.get(c.entity_id)?.name ?? c.entity_id, entity_type: names.get(c.entity_id)?.type ?? null,
        source: c.source, source_label: SOURCE_LABEL[c.source] ?? c.source, actor: c.actor, field: c.field, field_label: FIELD_LABEL[c.field] ?? c.field,
        before_value: c.before_value, after_value: c.after_value, config_version: c.config_version, occurred_at: iso(c.occurred_at),
        simulated: typeof c.actor === "string" && c.actor.includes("mô phỏng")
      })),
      recommendations: recs.map((r) => ({
        id: r.id, title: r.title, kind: r.kind, kind_label: ACTION_KIND_LABEL[r.kind as ActionKind] ?? r.kind, state: r.state, state_label: PROPOSAL_STATE_LABEL[r.state as keyof typeof PROPOSAL_STATE_LABEL] ?? r.state,
        target_id: r.target_id, target_name: names.get(r.target_id)?.name ?? r.target_id, created_at: iso(r.created_at),
        created_by: String(r.created_by).startsWith("agent:") ? `Hệ thống AI (${String(r.created_by).slice(6)})` : uMap.get(r.created_by) ?? r.created_by
      })),
      action_plans: plans === null ? null : plans.map((p) => ({
        id: p.id, title: p.title, kind: p.kind, state: p.state, actor_kind: p.actor_kind, actor_id: p.actor_id, proposal_id: p.proposal_id, created_at: iso(p.created_at), updated_at: iso(p.updated_at), summary: p.summary,
        operations: ops.filter((o) => o.plan_id === p.id && names.has(o.target_id)).map((o) => ({ id: o.id, seq: o.seq, target_id: o.target_id, target_name: names.get(o.target_id)?.name ?? o.target_id, op_kind: o.op_kind, state: o.state, before: o.before_json, desired: o.desired_json, error_code: o.error_code, error_message: o.error_message, provider_receipt: o.provider_receipt, submitted_at: iso(o.submitted_at), verified_at: iso(o.verified_at) }))
      })),
      action_plans_hidden_reason: plans === null ? "Cần quyền xem thực thi (operations.read)" : null,
      rule_runs: runs === null ? null : runs.map((r) => ({ id: r.id, rule_id: r.rule_id, rule_name: rules.get(r.rule_id) ?? r.rule_id, mode: r.mode, result: r.result, reasons: r.reasons, action_plan_id: r.action_plan_id, occurred_at: iso(r.occurred_at) })),
      audit: auditRows === null ? null : auditRows.map((a) => ({ ...a, occurred_at: iso(a.occurred_at) })),
      audit_hidden_reason: auditRows === null ? "Cần quyền xem nhật ký (audit.read hoặc operations.read)" : null
    }, await ctx.meta());
  });

  // Mô phỏng: người dùng sửa ngân sách TRỰC TIẾP trên nền tảng (ngoài hệ thống). Dùng để kiểm tra drift và đề xuất cũ thành stale (T34, T42).
  app.post("/api/v1/campaigns/:id/simulate-external-edit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign.plan");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /campaigns/:id/simulate-external-edit", async () => {
      if (!(ctx.tenant.is_demo && ctx.config.appMode === "demo")) throw new DomainError("TENANT_FORBIDDEN", "Mô phỏng sửa ngoài hệ thống chỉ dùng trong chế độ dữ liệu minh hoạ");
      const b = zSimulate.parse(req.body ?? {});
      const { e } = await loadCampaign(ctx, id);
      if (e.daily_budget_minor === null) throw new DomainError("VALIDATION_FAILED", "Chiến dịch không có ngân sách ngày ở cấp chiến dịch", { fieldErrors: { daily_budget_minor: "Không áp dụng" } });
      const before = minor(e.daily_budget_minor);
      const after = BigInt(b.daily_budget_minor);
      if (after <= 0n) throw new DomainError("VALIDATION_FAILED", "Ngân sách ngày phải lớn hơn 0", { fieldErrors: { daily_budget_minor: "Lớn hơn 0" } });
      if (after.toString() === before) throw new DomainError("VALIDATION_FAILED", "Ngân sách mới trùng ngân sách hiện tại", { fieldErrors: { daily_budget_minor: "Nhập giá trị khác hiện tại" } });
      const actor = `${ctx.user.name} (mô phỏng sửa trực tiếp trên nền tảng)`;
      const result = await ctx.tx(async (q) => {
        const cur = (await q.query<any>("SELECT config, config_version, daily_budget_minor FROM ad_entities WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!cur || cur.config_version !== b.expected_config_version) throw new DomainError("CONFLICT", `Cấu hình vừa thay đổi (phiên bản hiện tại ${cur?.config_version}). Tải lại trước khi mô phỏng.`);
        const config = { ...(cur.config ?? {}), daily_budget_minor: after.toString() };
        const ver = cur.config_version + 1;
        await q.query("UPDATE ad_entities SET daily_budget_minor = $2, config = $3, config_hash = $4, config_version = $5, updated_at = $6, version = version + 1 WHERE id = $1", [id, after.toString(), JSON.stringify(config), hashPayload(config), ver, ctx.nowIso()]);
        const chgId = newId("chg");
        await q.query("INSERT INTO config_changes (id, tenant_id, entity_id, source, actor, field, before_value, after_value, config_version, occurred_at) VALUES ($1,$2,$3,'human',$4,'daily_budget_minor',$5,$6,$7,$8)", [chgId, ctx.tenant.id, id, actor, before, after.toString(), ver, ctx.nowIso()]);
        // Đề xuất đang mở dựa trên phiên bản cũ thành stale; phê duyệt cũ mất hiệu lực
        const stale = (await q.query<{ id: string }>("SELECT id FROM recommendations WHERE target_id = $1 AND state = ANY($2) AND expected_config_version <> $3", [id, OPEN_REC_STATES, ver])).rows.map((r) => r.id);
        let revoked = 0;
        if (stale.length) {
          revoked = (await q.query("UPDATE approvals SET revoked = true WHERE proposal_id = ANY($1) AND decision = 'approve' AND revoked = false RETURNING id", [stale])).rows.length;
          for (const rid of stale) await audit(q, ctx, { action: "recommendation.stale", object_type: "recommendation", object_id: rid, summary: `Cấu hình ${e.name} bị sửa ngoài hệ thống (phiên bản ${cur.config_version} > ${ver}); đề xuất không thể áp dụng, cần tạo đề xuất mới` });
        }
        await audit(q, ctx, { action: "campaign.external_edit_simulated", object_type: "ad_entity", object_id: id, summary: `Mô phỏng người dùng sửa ngân sách ngày trực tiếp trên ${PLATFORM_LABEL[e.provider as Platform]}: ${before} > ${after.toString()} (${b.reason})`, before_hash: e.config_hash, after_hash: hashPayload(config) });
        await outbox(q, ctx, "config.drift_detected", id, { entity_id: id, source: "human", field: "daily_budget_minor", before, after: after.toString(), config_version: ver, simulated: true, stale_recommendations: stale });
        return { chgId, ver, stale, revoked, prevVer: cur.config_version };
      });
      // Trạng thái phía "nền tảng" của demo adapter (bảng hệ thống, không thuộc tenant)
      const ps = await ctx.db.system.query<{ state: Record<string, unknown> }>("SELECT state FROM demo_platform_state WHERE provider = $1 AND external_id = $2", [e.provider, e.external_id]);
      if (ps.rows[0]) await ctx.db.system.query("UPDATE demo_platform_state SET state = $3, updated_at = now() WHERE provider = $1 AND external_id = $2", [e.provider, e.external_id, JSON.stringify({ ...ps.rows[0].state, daily_budget_minor: after.toString() })]);
      return {
        status: 200,
        body: {
          data: {
            campaign_id: id, simulated: true, source: "human", change_id: result.chgId,
            daily_budget_before_minor: before, daily_budget_after_minor: after.toString(),
            config_version_before: result.prevVer, config_version_after: result.ver,
            stale_recommendations: result.stale, approvals_revoked: result.revoked,
            note: "Đây là mô phỏng người dùng sửa trực tiếp trên nền tảng (ngoài hệ thống). Đề xuất dựa trên cấu hình cũ không thể áp dụng."
          },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });
}
