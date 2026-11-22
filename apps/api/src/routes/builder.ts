/**
 * S17 Tạo chiến dịch + S30 Kiểm tra trước khi xuất bản.
 * Lưu từng bước (optimistic version); đổi tài khoản hoặc loại chiến dịch thì invalidate trường không tương thích;
 * capability tài khoản quyết định trường hiển thị. "Tiếp tục" không bao giờ xuất bản.
 * Gửi duyệt khác xuất bản: duyệt gắn hash cấu hình (four-eyes); publish-plan tạo đối tượng chờ + ActionPlan
 * CREATE_CAMPAIGN qua gateway; nền tảng nhận nhưng đang xét duyệt hiển thị "Chờ xét duyệt", không phải "Đang chạy".
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, OPERATION_STATE_LABEL, zMinor, type OperationState } from "@taki/contracts";
import { availableInEnvelope, localDate, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { createActionPlan } from "@taki/runtime";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, sendOk, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { creativePublishState, validLandingUrl } from "./creatives";

export const STEPS = ["goal", "account", "budget_schedule", "audience_or_signals", "creative_tracking", "review"] as const;
type Step = (typeof STEPS)[number];
export const STEP_LABEL: Record<Step, string> = { goal: "Mục tiêu", account: "Tài khoản", budget_schedule: "Ngân sách & lịch", audience_or_signals: "Đối tượng & tín hiệu", creative_tracking: "Nội dung & tracking", review: "Kiểm tra" };

const DRAFT_STATUS_LABEL: Record<string, string> = { draft: "Bản nháp", validated: "Đã kiểm tra", awaiting_approval: "Chờ phê duyệt", publishing: "Đang gửi nền tảng", published_pending_review: "Chờ xét duyệt", published: "Đã xuất bản", failed: "Xuất bản thất bại" };

export const OBJECTIVES = [
  { key: "Lead", label: "Tăng lead đạt", kpis: ["qualified_leads"] },
  { key: "Chuyển đổi", label: "Tăng khách hàng mới", kpis: ["new_customers", "revenue_net"] },
  { key: "Lưu lượng", label: "Tăng lượt truy cập", kpis: ["link_clicks"] },
  { key: "Nhận diện", label: "Tăng nhận diện thương hiệu", kpis: ["reach"] }
];
const KPI_LABEL: Record<string, string> = { qualified_leads: "Lead đạt", new_customers: "Khách hàng mới", revenue_net: "Doanh thu thuần", link_clicks: "Click liên kết", reach: "Người tiếp cận" };

export const CAMPAIGN_TYPES: Record<string, { key: string; label: string; supported: boolean; reason?: string }[]> = {
  meta: [{ key: "Lead form", label: "Lead form (biểu mẫu)", supported: true }, { key: "Conversions", label: "Chuyển đổi trên web", supported: true }, { key: "Traffic", label: "Lưu lượng truy cập", supported: true }],
  tiktok: [{ key: "Lead generation", label: "Thu thập lead", supported: true }, { key: "Conversions", label: "Chuyển đổi trên web", supported: true }, { key: "Traffic", label: "Lưu lượng truy cập", supported: true }],
  google: [{ key: "Search", label: "Tìm kiếm (Search)", supported: true }, { key: "Performance Max", label: "Performance Max", supported: false, reason: "Chưa hỗ trợ tạo từ hệ thống trong bản đầu" }, { key: "Video", label: "Video (YouTube)", supported: false, reason: "Loại chiến dịch Video chưa hỗ trợ tạo từ hệ thống" }]
};
const MIN_DAILY: Record<string, number> = { meta: 25_000, tiktok: 50_000, google: 10_000 };
export const LOCATIONS = ["Hà Nội", "TP HCM", "Đà Nẵng", "Toàn quốc"];
export const AUDIENCE_PRESETS = ["Chủ doanh nghiệp 28-55", "Quản lý cấp trung", "Tương tự khách đã mua", "Đã truy cập trang đích 30 ngày"];
export const TIMEZONES = ["Asia/Ho_Chi_Minh", "Asia/Bangkok", "Asia/Singapore", "UTC"];

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const STEP_SCHEMA = {
  goal: z.object({ name: z.string().trim().min(3, "Tên chiến dịch tối thiểu 3 ký tự").max(160).optional(), goal_plan_id: z.string().min(2, "Chọn kế hoạch mục tiêu"), objective: z.enum(OBJECTIVES.map((o) => o.key) as [string, ...string[]]), product_id: z.string().min(2, "Chọn sản phẩm"), kpi: z.enum(Object.keys(KPI_LABEL) as [string, ...string[]]) }),
  account: z.object({ account_id: z.string().min(2, "Chọn tài khoản"), campaign_type: z.string().min(2, "Chọn loại chiến dịch").max(60) }),
  budget_schedule: z.object({ total_minor: zMinor, days: z.number().int().min(1, "Ít nhất 1 ngày").max(365), start: zDate, timezone: z.string().min(3, "Chọn múi giờ").max(64), currency: z.string().regex(/^[A-Z]{3}$/).optional() }),
  audience_or_signals: z.object({ locations: z.array(z.string().max(60)).max(20), audiences: z.array(z.string().max(80)).max(20).optional(), keywords: z.array(z.string().trim().min(2).max(80)).max(200).optional() }),
  creative_tracking: z.object({ creative_ids: z.array(z.string()).max(10), landing_url: z.string().trim().max(500), utm: z.string().trim().max(300).optional() }),
  review: z.object({}).passthrough()
} as const;

function validTz(tz: string | undefined | null): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function addDaysYmd(d: string, n: number): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

function vnDate(d: string | null | undefined): string {
  if (!d) return "N/A";
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

export function configHash(d: { account_id: string | null; goal_plan_id: string | null; name: string; config: unknown }): string {
  return hashPayload({ account_id: d.account_id ?? null, goal_plan_id: d.goal_plan_id ?? null, name: d.name, config: d.config ?? {} });
}

function utmParams(landing: string, utm: string | undefined): URLSearchParams {
  const sp = new URLSearchParams(utm ?? "");
  try {
    const u = new URL(landing);
    u.searchParams.forEach((v, k) => {
      if (!sp.has(k)) sp.set(k, v);
    });
  } catch {
    /* URL lỗi được báo ở kiểm tra URL */
  }
  return sp;
}

async function loadDraft(ctx: Ctx, id: string): Promise<any> {
  const d = (await ctx.q<any>("SELECT * FROM campaign_drafts WHERE id = $1", [id]))[0];
  if (!d) throw new DomainError("NOT_FOUND");
  if (d.account_id) await ctx.assertAccountInScope(d.account_id);
  return d;
}

async function accountInfo(ctx: Ctx, accountId: string | null) {
  if (!accountId) return null;
  const a = (await ctx.q<any>("SELECT id, name, provider, currency, timezone, connection_state, write_enabled, brand_id FROM ad_accounts WHERE id = $1", [accountId]))[0];
  if (!a) return null;
  const cap = (await ctx.q<any>("SELECT capabilities, expires_at, checked_at FROM capability_snapshots WHERE account_id = $1 ORDER BY checked_at DESC LIMIT 1", [accountId]))[0];
  const expired = !cap || new Date(cap.expires_at).getTime() <= ctx.now().getTime();
  const capabilities = cap?.capabilities ?? {};
  const create = expired ? { state: "unknown", reason: "Capability snapshot hết hạn hoặc chưa có, cần kiểm tra lại quyền" } : capabilities.create_campaign ?? { state: "unknown", reason: "Chưa có thông tin" };
  return { ...a, create_campaign: create, capabilities, capability_checked_at: iso(cap?.checked_at), capability_expired: expired };
}

function fieldVisibility(provider: string | null, campaignType: string | null) {
  return {
    keywords: provider === "google" && campaignType === "Search",
    audiences: provider === "meta" || provider === "tiktok",
    locations: true,
    lead_form: Boolean(campaignType && /lead/i.test(campaignType))
  };
}

interface ReportItem { key: string; category: string; severity: "error" | "warning" | "info"; title: string; detail: string; step: Step; refs: string[] }

const CATEGORIES = [
  { key: "account", label: "Tài khoản & quyền" },
  { key: "goal", label: "Mục tiêu & kế hoạch" },
  { key: "budget", label: "Ngân sách & thời gian" },
  { key: "content", label: "Nội dung & định dạng" },
  { key: "tracking", label: "Tracking URL & quyền truy cập" },
  { key: "approval", label: "Phê duyệt xuất bản" }
];

async function currentApproval(ctx: Ctx, draftId: string, hash: string) {
  const rows = await ctx.q<any>("SELECT a.*, u.name AS actor_name FROM approvals a LEFT JOIN users u ON u.id = a.actor_id WHERE a.proposal_type = 'campaign_draft' AND a.proposal_id = $1 ORDER BY a.created_at DESC", [draftId]);
  const valid = rows.find((r) => r.decision === "approve" && !r.revoked && r.payload_hash === hash && new Date(r.expires_at).getTime() > ctx.now().getTime()) ?? null;
  return { valid, history: rows.map((r) => ({ id: r.id, decision: r.decision, reason: r.reason, actor_name: r.actor_name, created_at: iso(r.created_at), expires_at: iso(r.expires_at), revoked: r.revoked, matches_current: r.payload_hash === hash })) };
}

/** Báo cáo kiểm tra: errors chặn / warnings cần xác nhận / info; mỗi mục trỏ về bước sửa. */
export async function buildReport(ctx: Ctx, d: any) {
  const cfg = d.config ?? {};
  const items: ReportItem[] = [];
  const add = (i: ReportItem) => items.push(i);
  const today = localDate(ctx.now(), ctx.tenant.timezone);
  const acc = await accountInfo(ctx, d.account_id ?? cfg.account?.account_id ?? null);
  // Tài khoản & capability
  if (!acc) add({ key: "account.missing", category: "account", severity: "error", title: "Chưa chọn tài khoản quảng cáo", detail: "Chọn tài khoản có quyền tạo chiến dịch", step: "account", refs: [] });
  else {
    const scope = await ctx.scopedAccountIds();
    if (scope && !scope.includes(acc.id)) add({ key: "account.scope", category: "account", severity: "error", title: "Tài khoản ngoài phạm vi của bạn", detail: acc.name, step: "account", refs: [acc.id] });
    if (acc.connection_state !== "healthy") add({ key: "account.connection", category: "account", severity: "error", title: "Kết nối tài khoản không hoạt động", detail: `${acc.name}: ${acc.connection_state}`, step: "account", refs: [acc.id] });
    if (!acc.write_enabled) add({ key: "account.write", category: "account", severity: "error", title: "Kết nối chỉ có quyền đọc", detail: `${acc.name} chưa được cấp quyền ghi`, step: "account", refs: [acc.id] });
    if (acc.create_campaign.state !== "supported") add({ key: "account.capability", category: "account", severity: "error", title: "Tài khoản chưa hỗ trợ tạo chiến dịch qua API", detail: `create_campaign: ${acc.create_campaign.state} (${acc.create_campaign.reason})`, step: "account", refs: [acc.id] });
    else add({ key: "account.capability_ok", category: "account", severity: "info", title: "Khả năng tạo chiến dịch qua API", detail: `${acc.name}: hỗ trợ (${acc.create_campaign.reason})`, step: "account", refs: [acc.id] });
    const type = cfg.account?.campaign_type;
    const t = (CAMPAIGN_TYPES[acc.provider] ?? []).find((x) => x.key === type);
    if (!type) add({ key: "account.type_missing", category: "account", severity: "error", title: "Chưa chọn loại chiến dịch", detail: "Loại chiến dịch quyết định các trường cần nhập", step: "account", refs: [] });
    else if (!t) add({ key: "account.type_incompatible", category: "account", severity: "error", title: "Loại chiến dịch không tương thích với nền tảng", detail: `${type} không có trên ${acc.provider}`, step: "account", refs: [] });
    else if (!t.supported) add({ key: "account.type_unsupported", category: "account", severity: "error", title: "Loại chiến dịch chưa hỗ trợ", detail: t.reason ?? type, step: "account", refs: [] });
  }
  // Mục tiêu
  const goal = cfg.goal ?? {};
  const gpId = d.goal_plan_id ?? goal.goal_plan_id ?? null;
  const gp = gpId ? (await ctx.q<any>("SELECT id, name, state, period_start::text AS period_start, period_end::text AS period_end FROM goal_plans WHERE id = $1", [gpId]))[0] : null;
  if (!gp) add({ key: "goal.missing", category: "goal", severity: "error", title: "Chưa gắn kế hoạch mục tiêu", detail: "Chiến dịch phải gắn với kế hoạch mục tiêu đang áp dụng", step: "goal", refs: [] });
  else if (gp.state !== "active") add({ key: "goal.inactive", category: "goal", severity: "error", title: "Kế hoạch mục tiêu chưa áp dụng", detail: `${gp.name} đang ở trạng thái ${gp.state}`, step: "goal", refs: [gp.id] });
  else add({ key: "goal.active", category: "goal", severity: "info", title: "Kế hoạch mục tiêu đang áp dụng", detail: gp.name, step: "goal", refs: [gp.id] });
  if (!goal.product_id) add({ key: "goal.product", category: "goal", severity: "error", title: "Chưa chọn sản phẩm", detail: "Chọn sản phẩm quảng cáo", step: "goal", refs: [] });
  if (!goal.objective) add({ key: "goal.objective", category: "goal", severity: "error", title: "Chưa chọn mục tiêu chiến dịch", detail: "Chọn mục tiêu ở bước 1", step: "goal", refs: [] });
  // Ngân sách & lịch
  const bs = cfg.budget_schedule ?? {};
  let budget: any = null;
  if (!bs.total_minor || !bs.days || !bs.start) add({ key: "budget.missing", category: "budget", severity: "error", title: "Chưa nhập ngân sách và lịch chạy", detail: "Nhập tổng ngân sách, số ngày và ngày bắt đầu", step: "budget_schedule", refs: [] });
  else {
    const total = BigInt(String(bs.total_minor));
    const days = Number(bs.days);
    const daily = total / BigInt(Math.max(1, days));
    const end = addDaysYmd(bs.start, days - 1);
    const currency = bs.currency ?? acc?.currency ?? ctx.tenant.currency;
    budget = { total_minor: total.toString(), days, daily_minor: daily.toString(), start: bs.start, end, timezone: bs.timezone ?? null, currency, envelope: null as any };
    if (total <= 0n) add({ key: "budget.zero", category: "budget", severity: "error", title: "Ngân sách phải lớn hơn 0", detail: "", step: "budget_schedule", refs: [] });
    if (acc && currency !== acc.currency) add({ key: "budget.currency", category: "budget", severity: "error", title: "Tiền tệ ngân sách khác tiền tệ tài khoản", detail: `Ngân sách ${currency}, tài khoản ${acc.currency}. Không cộng hoặc quy đổi ngầm.`, step: "budget_schedule", refs: [] });
    if (!validTz(bs.timezone)) add({ key: "budget.timezone", category: "budget", severity: "error", title: "Lịch chạy chưa có múi giờ rõ ràng", detail: "Chọn múi giờ cho lịch chạy", step: "budget_schedule", refs: [] });
    else if (acc && bs.timezone !== acc.timezone) add({ key: "budget.timezone_diff", category: "budget", severity: "warning", title: "Múi giờ lịch chạy khác múi giờ tài khoản", detail: `Lịch ${bs.timezone}, tài khoản ${acc.timezone}`, step: "budget_schedule", refs: [] });
    if (bs.start < today) add({ key: "budget.start_past", category: "budget", severity: "error", title: "Ngày bắt đầu đã qua", detail: `Bắt đầu ${vnDate(bs.start)}, hôm nay ${vnDate(today)}`, step: "budget_schedule", refs: [] });
    if (bs.end && bs.end !== end) add({ key: "budget.end_mismatch", category: "budget", severity: "error", title: "Ngày kết thúc không khớp số ngày", detail: `${days} ngày từ ${vnDate(bs.start)} kết thúc ${vnDate(end)}, cấu hình ghi ${vnDate(bs.end)}`, step: "budget_schedule", refs: [] });
    if (acc && Number(daily) < (MIN_DAILY[acc.provider] ?? 0)) add({ key: "budget.min_daily", category: "budget", severity: "error", title: "Ngân sách ngày dưới mức tối thiểu minh hoạ", detail: `${daily.toString()} < ${MIN_DAILY[acc.provider]} (${acc.provider})`, step: "budget_schedule", refs: [] });
    if (gp && (bs.start < gp.period_start || end > gp.period_end)) add({ key: "goal.period", category: "goal", severity: "warning", title: "Lịch chạy nằm ngoài kỳ của kế hoạch mục tiêu", detail: `${gp.name}: ${vnDate(gp.period_start)} đến ${vnDate(gp.period_end)}; chiến dịch ${vnDate(bs.start)} đến ${vnDate(end)}`, step: "goal", refs: [gp.id] });
    const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 ORDER BY created_at LIMIT 1", [bs.start]))[0];
    if (env) {
      const st = { ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable };
      const avail = availableInEnvelope(st);
      budget.envelope = { id: env.id, name: env.name, ceiling_minor: minor(env.ceiling_minor), available_minor: avail.toString(), currency: env.currency, period_start: ymd(env.period_start), period_end: ymd(env.period_end) };
      if (env.currency !== currency) add({ key: "budget.envelope_currency", category: "budget", severity: "error", title: "Envelope khác tiền tệ", detail: `${env.name} dùng ${env.currency}`, step: "budget_schedule", refs: [env.id] });
      else if (total > avail) add({ key: "budget.envelope", category: "budget", severity: "error", title: "Vượt ngân sách khả dụng của envelope", detail: `Cần ${total.toString()}, khả dụng ${avail.toString()} (${env.name})`, step: "budget_schedule", refs: [env.id] });
      else add({ key: "budget.envelope_ok", category: "budget", severity: "info", title: "Trong envelope ngân sách", detail: `Cần ${total.toString()}, khả dụng ${avail.toString()} (${env.name})`, step: "budget_schedule", refs: [env.id] });
    } else add({ key: "budget.envelope_missing", category: "budget", severity: "warning", title: "Chưa có envelope ngân sách cho kỳ chạy", detail: `Không có envelope chứa ngày ${vnDate(bs.start)}. Cần lập envelope trước khi giữ chỗ; gateway kiểm tra lại khi thực thi.`, step: "budget_schedule", refs: [] });
    add({ key: "budget.summary", category: "budget", severity: "info", title: "Ngân sách và lịch chạy", detail: `${total.toString()} ${currency} / ${days} ngày (${daily.toString()}/ngày), ${vnDate(bs.start)} đến ${vnDate(end)}, ${bs.timezone ?? "chưa có múi giờ"}`, step: "budget_schedule", refs: [] });
  }
  // Đối tượng
  const aud = cfg.audience_or_signals ?? {};
  const vis = fieldVisibility(acc?.provider ?? null, cfg.account?.campaign_type ?? null);
  if (!aud.locations?.length) add({ key: "audience.locations", category: "content", severity: "warning", title: "Chưa chọn khu vực", detail: "Không chọn khu vực sẽ chạy theo mặc định tài khoản", step: "audience_or_signals", refs: [] });
  if (vis.keywords && !(aud.keywords?.length > 0)) add({ key: "audience.keywords", category: "content", severity: "error", title: "Chiến dịch Search cần từ khoá", detail: "Nhập ít nhất một từ khoá", step: "audience_or_signals", refs: [] });
  // Nội dung & tracking
  const ct = cfg.creative_tracking ?? {};
  const ids: string[] = ct.creative_ids ?? [];
  if (!ids.length) add({ key: "content.none", category: "content", severity: "error", title: "Chưa chọn mẫu quảng cáo", detail: "Chọn ít nhất một mẫu đã duyệt", step: "creative_tracking", refs: [] });
  const crs = await creativePublishState(ctx, ids);
  for (const c of crs) {
    if (!c.found) {
      add({ key: `content.${c.id}.missing`, category: "content", severity: "error", title: "Không tìm thấy mẫu", detail: c.id, step: "creative_tracking", refs: [c.id] });
      continue;
    }
    if (!c.approved_current) {
      const why = c.approved_version && c.approved_version !== c.current_version ? `Phiên bản hiện hành v${c.current_version} chưa được duyệt; phê duyệt cũ v${c.approved_version} không áp dụng cho nội dung đã sửa` : `Phiên bản hiện hành v${c.current_version} đang ở trạng thái ${c.version_state === "in_review" ? "chờ duyệt" : c.version_state === "rejected" ? "bị từ chối" : "nháp"}`;
      add({ key: `content.${c.id}.approval`, category: "content", severity: "error", title: `Mẫu "${c.name}" chưa được duyệt`, detail: why, step: "creative_tracking", refs: [c.id] });
    }
    for (const e of c.preflight.errors) add({ key: `content.${c.id}.${e.key}`, category: e.group === "url" ? "tracking" : "content", severity: "error", title: `Mẫu "${c.name}": ${e.label}`, detail: e.detail, step: "creative_tracking", refs: [c.id, ...e.refs] });
    for (const w of c.preflight.warnings) add({ key: `content.${c.id}.${w.key}`, category: "content", severity: "warning", title: `Mẫu "${c.name}": ${w.label}`, detail: w.detail, step: "creative_tracking", refs: [c.id, ...w.refs] });
    if (acc && !(c.tags ?? []).includes(acc.provider)) add({ key: `content.${c.id}.platform`, category: "content", severity: "warning", title: `Mẫu "${c.name}" chưa gắn kênh ${acc.provider}`, detail: "Định dạng có thể không phù hợp vị trí hiển thị của nền tảng", step: "creative_tracking", refs: [c.id] });
  }
  if (ids.length && crs.every((c) => c.found && c.approved_current && c.preflight.errors.length === 0)) add({ key: "content.ok", category: "content", severity: "info", title: "Mẫu quảng cáo đã duyệt đúng phiên bản", detail: `${ids.length} mẫu`, step: "creative_tracking", refs: ids });
  const landing = ct.landing_url ?? "";
  const urlErr = validLandingUrl(landing);
  if (!landing) add({ key: "tracking.url_missing", category: "tracking", severity: "error", title: "Thiếu URL trang đích", detail: "Nhập URL https của trang đích", step: "creative_tracking", refs: [] });
  else if (urlErr) add({ key: "tracking.url", category: "tracking", severity: "error", title: "URL trang đích không hợp lệ", detail: urlErr, step: "creative_tracking", refs: [] });
  else add({ key: "tracking.url_ok", category: "tracking", severity: "info", title: "URL trang đích hợp lệ", detail: landing, step: "creative_tracking", refs: [] });
  const utm = utmParams(landing, ct.utm);
  const missing = ["utm_source", "utm_medium", "utm_campaign"].filter((k) => !utm.get(k));
  if (missing.length) add({ key: "tracking.utm", category: "tracking", severity: "error", title: "Thiếu UTM trong Tracking URL", detail: `Cần bổ sung ${missing.join(", ")} để đo lường hiệu quả`, step: "creative_tracking", refs: [] });
  else add({ key: "tracking.utm_ok", category: "tracking", severity: "info", title: "UTM đầy đủ", detail: ["utm_source", "utm_medium", "utm_campaign"].map((k) => `${k}=${utm.get(k)}`).join("&"), step: "creative_tracking", refs: [] });
  // Phê duyệt
  const hash = configHash(d);
  const apv = await currentApproval(ctx, d.id, hash);
  if (apv.valid) add({ key: "approval.ok", category: "approval", severity: "info", title: "Đã được duyệt đúng cấu hình hiện tại", detail: `${apv.valid.actor_name ?? apv.valid.actor_id} duyệt lúc ${iso(apv.valid.created_at)}`, step: "review", refs: [apv.valid.id] });
  else add({ key: "approval.pending", category: "approval", severity: "warning", title: "Chờ phê duyệt xuất bản", detail: d.status === "awaiting_approval" ? "Đã gửi duyệt, chờ người có quyền xuất bản duyệt" : "Cần gửi duyệt sau khi sửa hết lỗi chặn", step: "review", refs: [] });

  const errors = items.filter((i) => i.severity === "error");
  const warnings = items.filter((i) => i.severity === "warning");
  const infos = items.filter((i) => i.severity === "info");
  const categories = CATEGORIES.map((c) => {
    const its = items.filter((i) => i.category === c.key);
    const status = its.some((i) => i.severity === "error") ? "error" : c.key === "approval" ? (apv.valid ? "ok" : "pending") : its.some((i) => i.severity === "warning") ? "warning" : "ok";
    return { ...c, status, items: its };
  });
  return {
    generated_at: ctx.nowIso(),
    config_hash: hash,
    errors,
    warnings: warnings.filter((w) => w.key !== "approval.pending"),
    infos,
    categories,
    summary: { errors: errors.length, warnings: warnings.filter((w) => w.key !== "approval.pending").length, infos: infos.length },
    can_submit: errors.length === 0,
    budget,
    approved: Boolean(apv.valid),
    creatives: crs.filter((c) => c.found).map((c) => ({ id: c.id, name: (c as any).name, tags: (c as any).tags, format: (c as any).format, thumbnail_style: (c as any).thumbnail_style, content: (c as any).content, approved_current: (c as any).approved_current, current_version: (c as any).current_version }))
  };
}

function publishState(plan: any, ops: any[], entity: any) {
  if (!plan) return null;
  const op = ops[0];
  const st: OperationState | undefined = op?.state;
  if (st === "PENDING_REVIEW" || entity?.delivery_status === "pending_review") return { key: "pending_review", label: "Chờ xét duyệt", tone: "warning", detail: "Nền tảng đã nhận lệnh tạo chiến dịch và đang xét duyệt. Quảng cáo chưa phân phối." };
  if (st === "VERIFIED" && entity?.delivery_status === "active") return { key: "active", label: "Đang chạy", tone: "success", detail: "Đã đối soát với nền tảng" };
  if (st === "FAILED" || st === "BLOCKED") return { key: "failed", label: st === "BLOCKED" ? "Bị chặn trước khi gửi" : "Thất bại", tone: "danger", detail: op?.error_message ?? "" };
  return { key: "queued", label: st ? OPERATION_STATE_LABEL[st] ?? st : "Đã xếp hàng", tone: "info", detail: "Lệnh đã xếp hàng, gateway kiểm tra lại trước khi gửi. Chưa phải đã áp dụng." };
}

function draftListItem(d: any) {
  const cfg = d.config ?? {};
  return {
    id: d.id,
    name: d.name,
    step: d.step,
    step_label: STEP_LABEL[d.step as Step] ?? d.step,
    status: d.status,
    status_label: DRAFT_STATUS_LABEL[d.status] ?? d.status,
    account_id: d.account_id,
    account_name: d.account_name ?? null,
    provider: d.provider ?? null,
    total_minor: cfg.budget_schedule?.total_minor ?? null,
    days: cfg.budget_schedule?.days ?? null,
    start: cfg.budget_schedule?.start ?? null,
    created_by: d.created_by,
    created_by_name: d.created_by_name ?? null,
    updated_at: iso(d.updated_at),
    version: d.version
  };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/campaign-drafts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.manage");
    const scope = await ctx.scopedAccountIds();
    const rows = await ctx.q<any>("SELECT d.*, a.name AS account_name, a.provider, u.name AS created_by_name FROM campaign_drafts d LEFT JOIN ad_accounts a ON a.id = d.account_id AND a.tenant_id = d.tenant_id LEFT JOIN users u ON u.id = d.created_by WHERE ($1::text[] IS NULL OR d.account_id IS NULL OR d.account_id = ANY($1)) ORDER BY d.updated_at DESC, d.id", [scope]);
    return sendOk(reply, { items: rows.map(draftListItem), can_create: ctx.has("campaign_draft.manage") }, await ctx.meta());
  });

  app.get("/api/v1/campaign-drafts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.manage");
    const { id } = req.params as { id: string };
    const d = await loadDraft(ctx, id);
    const cfg = d.config ?? {};
    const scope = await ctx.scopedAccountIds();
    const accRows = await ctx.q<any>("SELECT id FROM ad_accounts WHERE ($1::text[] IS NULL OR id = ANY($1)) ORDER BY provider, name", [scope]);
    const accounts = [];
    for (const r of accRows) {
      const a = (await accountInfo(ctx, r.id))!;
      const reason = a.connection_state !== "healthy" ? `Kết nối: ${a.connection_state}` : !a.write_enabled ? "Kết nối chỉ đọc" : a.create_campaign.state !== "supported" ? `Chưa hỗ trợ tạo chiến dịch: ${a.create_campaign.reason}` : null;
      accounts.push({ id: a.id, name: a.name, provider: a.provider, currency: a.currency, timezone: a.timezone, connection_state: a.connection_state, write_enabled: a.write_enabled, create_campaign: a.create_campaign, capabilities: a.capabilities, capability_checked_at: a.capability_checked_at, selectable: !reason, reason });
    }
    const goalPlans = (await ctx.q<any>("SELECT id, name, state, period_start::text AS period_start, period_end::text AS period_end, assumptions FROM goal_plans ORDER BY period_start DESC")).map((g) => ({ id: g.id, name: g.name, state: g.state, period_start: g.period_start, period_end: g.period_end, budget_ceiling_minor: g.assumptions?.budget_ceiling_minor ?? null, selectable: g.state === "active", reason: g.state === "active" ? null : `Kế hoạch đang ở trạng thái ${g.state}, chỉ gắn kế hoạch đang áp dụng` }));
    const products = await ctx.q<any>("SELECT id, name, sku, price_minor, currency FROM products WHERE status = 'active' ORDER BY name");
    const brands = await ctx.scopedBrandIds();
    const creatives = await ctx.q<any>("SELECT c.id, c.name, c.status, c.tags, c.format, c.current_version, c.approved_version, c.thumbnail_style, c.product_id, v.state AS version_state, v.content, v.content_hash, v.approval_hash FROM creatives c LEFT JOIN creative_versions v ON v.creative_id = c.id AND v.tenant_id = c.tenant_id AND v.version_no = c.current_version WHERE c.status <> 'archived' AND ($1::text[] IS NULL OR c.brand_id = ANY($1)) ORDER BY c.name", [brands]);
    const acc = accounts.find((a) => a.id === (d.account_id ?? cfg.account?.account_id)) ?? null;
    const hash = configHash(d);
    const apv = await currentApproval(ctx, d.id, hash);
    const plan = d.action_plan_id ? (await ctx.q<any>("SELECT * FROM action_plans WHERE id = $1", [d.action_plan_id]))[0] : null;
    const ops = plan ? await ctx.q<any>("SELECT id, seq, target_id, state, error_code, error_message, provider_receipt, submitted_at, verified_at, updated_at FROM action_operations WHERE plan_id = $1 ORDER BY seq", [plan.id]) : [];
    const entity = ops[0] ? (await ctx.q<any>("SELECT id, name, external_id, delivery_status, daily_budget_minor, config FROM ad_entities WHERE id = $1", [ops[0].target_id]))[0] ?? null : null;
    const bs = cfg.budget_schedule ?? {};
    const total = bs.total_minor ? BigInt(String(bs.total_minor)) : null;
    const env = bs.start ? (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 ORDER BY created_at LIMIT 1", [bs.start]))[0] : null;
    const envAvail = env ? availableInEnvelope({ ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable }) : null;
    const editable = ["draft", "validated", "awaiting_approval"].includes(d.status);
    const isCreator = d.created_by === ctx.user.id;
    const errorsStored = Number(d.validation?.summary?.errors ?? NaN);
    const product = products.find((p) => p.id === cfg.goal?.product_id);
    const gp = goalPlans.find((g) => g.id === (d.goal_plan_id ?? cfg.goal?.goal_plan_id));
    const objective = OBJECTIVES.find((o) => o.key === cfg.goal?.objective);
    return sendOk(reply, {
      ...draftListItem({ ...d, account_name: acc?.name, provider: acc?.provider }),
      goal_plan_id: d.goal_plan_id,
      config: cfg,
      config_hash: hash,
      steps: STEPS.map((s) => ({ key: s, label: STEP_LABEL[s] })),
      options: {
        goal_plans: goalPlans,
        products: products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, price_minor: minor(p.price_minor), currency: p.currency })),
        objectives: OBJECTIVES,
        kpis: Object.entries(KPI_LABEL).map(([key, label]) => ({ key, label })),
        accounts,
        campaign_types: CAMPAIGN_TYPES,
        timezones: TIMEZONES,
        locations: LOCATIONS,
        audience_presets: AUDIENCE_PRESETS,
        creatives: creatives.map((c) => ({ id: c.id, name: c.name, status: c.status, tags: c.tags, format: c.format, product_id: c.product_id, current_version: c.current_version, approved_version: c.approved_version, approved_current: c.version_state === "approved" && c.approval_hash === c.content_hash && c.approved_version === c.current_version, thumbnail_style: c.thumbnail_style, headline: c.content?.headline ?? null }))
      },
      field_visibility: fieldVisibility(acc?.provider ?? null, cfg.account?.campaign_type ?? null),
      summary: {
        name: d.name,
        objective_label: objective?.label ?? null,
        kpi_label: cfg.goal?.kpi ? KPI_LABEL[cfg.goal.kpi] ?? cfg.goal.kpi : null,
        product_name: product?.name ?? null,
        goal_plan_name: gp?.name ?? null,
        account: acc ? { id: acc.id, name: acc.name, provider: acc.provider, currency: acc.currency } : null,
        campaign_type: cfg.account?.campaign_type ?? null,
        schedule: bs.start && bs.days ? { start: bs.start, end: addDaysYmd(bs.start, Number(bs.days) - 1), days: Number(bs.days), timezone: bs.timezone ?? null } : null,
        budget: total !== null && bs.days ? { total_minor: total.toString(), daily_minor: (total / BigInt(Math.max(1, Number(bs.days)))).toString(), currency: bs.currency ?? acc?.currency ?? ctx.tenant.currency } : null,
        envelope: env ? { id: env.id, name: env.name, ceiling_minor: minor(env.ceiling_minor), actual_spend_minor: minor(env.actual_spend_minor), committed_forecast_minor: minor(env.committed_forecast_minor), reserved_minor: minor(env.reserved_minor), safety_buffer_minor: minor(env.safety_buffer_minor), available_minor: envAvail!.toString(), fits: total !== null ? total <= envAvail! : null } : null,
        creatives: (cfg.creative_tracking?.creative_ids ?? []).length,
        locations: cfg.audience_or_signals?.locations ?? []
      },
      validation: d.validation && Object.keys(d.validation).length ? { ...d.validation, stale: d.validation.config_hash ? d.validation.config_hash !== hash : true } : null,
      approval: { approved: Boolean(apv.valid), by: apv.valid?.actor_name ?? null, at: apv.valid ? iso(apv.valid.created_at) : null, expires_at: apv.valid ? iso(apv.valid.expires_at) : null, history: apv.history },
      action_plan: plan ? { id: plan.id, state: plan.state, summary: plan.summary, created_at: iso(plan.created_at), operations: ops.map((o) => ({ ...o, state_label: OPERATION_STATE_LABEL[o.state as OperationState] ?? o.state, submitted_at: iso(o.submitted_at), verified_at: iso(o.verified_at), updated_at: iso(o.updated_at) })) } : null,
      entity: entity ? { id: entity.id, name: entity.name, external_id: entity.external_id, delivery_status: entity.delivery_status } : null,
      publish_state: publishState(plan, ops, entity),
      can: {
        edit_reason: !editable ? `Bản nháp đang ở trạng thái ${DRAFT_STATUS_LABEL[d.status]}, không sửa được` : null,
        submit_reason: !editable ? "Bản nháp đã gửi nền tảng" : d.status === "awaiting_approval" ? "Đã gửi duyệt" : Number.isFinite(errorsStored) && errorsStored > 0 ? `Còn ${errorsStored} lỗi chặn cần sửa` : null,
        approve_reason: !ctx.has("campaign_draft.publish") ? "Bạn không có quyền duyệt xuất bản (campaign_draft.publish)" : d.status !== "awaiting_approval" ? "Bản nháp chưa được gửi duyệt" : apv.valid ? "Đã được duyệt đúng cấu hình hiện tại" : ctx.tenant.four_eyes && isCreator ? "Chính sách bốn mắt: người tạo bản nháp không tự duyệt" : null,
        publish_reason: !ctx.has("campaign_draft.publish") ? "Bạn không có quyền xuất bản (campaign_draft.publish)" : plan ? "Đã tạo kế hoạch xuất bản" : !apv.valid ? "Cần được duyệt đúng cấu hình hiện tại trước khi xuất bản" : Number.isFinite(errorsStored) && errorsStored > 0 ? "Còn lỗi chặn" : acc && acc.create_campaign.state !== "supported" ? `Tài khoản chưa hỗ trợ tạo chiến dịch: ${acc.create_campaign.reason}` : null
      }
    }, await ctx.meta());
  });

  app.post("/api/v1/campaign-drafts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.manage");
    return withIdempotency(req, reply, "POST /campaign-drafts", async () => {
      const b = z.object({ name: z.string().trim().min(3, "Tên chiến dịch tối thiểu 3 ký tự").max(160), goal_plan_id: z.string().optional(), account_id: z.string().optional() }).parse(req.body ?? {});
      if (b.account_id) {
        const a = await accountInfo(ctx, b.account_id);
        if (!a) throw new DomainError("VALIDATION_FAILED", "Tài khoản không tồn tại", { fieldErrors: { account_id: "Chọn tài khoản hợp lệ" } });
        await ctx.assertAccountInScope(b.account_id);
      }
      if (b.goal_plan_id) {
        const g = (await ctx.q<any>("SELECT state FROM goal_plans WHERE id = $1", [b.goal_plan_id]))[0];
        if (!g || g.state !== "active") throw new DomainError("VALIDATION_FAILED", "Mục tiêu phải là kế hoạch đang áp dụng", { fieldErrors: { goal_plan_id: "Chọn kế hoạch đang áp dụng" } });
      }
      const id = newId("drf");
      const config = { ...(b.goal_plan_id ? { goal: { goal_plan_id: b.goal_plan_id } } : {}), ...(b.account_id ? { account: { account_id: b.account_id } } : {}) };
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO campaign_drafts (id, tenant_id, account_id, goal_plan_id, name, step, config, validation, status, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'goal',$6,'{}'::jsonb,'draft',$7,$8,$8)", [id, ctx.tenant.id, b.account_id ?? null, b.goal_plan_id ?? null, b.name, JSON.stringify(config), ctx.user.id, ctx.nowIso()]);
        await audit(q, ctx, { action: "campaign_draft.created", object_type: "campaign_draft", object_id: id, summary: `Tạo bản nháp chiến dịch "${b.name}"` });
      });
      return { status: 201, body: { data: { id, step: "goal", status: "draft", version: 1 }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Lưu một bước. Không bao giờ tạo lệnh xuất bản.
  app.patch("/api/v1/campaign-drafts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `PATCH /campaign-drafts/${id}`, async () => {
      const b = z.object({ step: z.enum(STEPS), config: z.record(z.string(), z.unknown()).default({}), version: z.number().int(), go_to: z.enum(STEPS).optional() }).parse(req.body ?? {});
      const d = await loadDraft(ctx, id);
      if (!["draft", "validated", "awaiting_approval"].includes(d.status)) throw new DomainError("CONFLICT", `Bản nháp đang ở trạng thái ${DRAFT_STATUS_LABEL[d.status]}, không sửa được`);
      if (d.version !== b.version) throw new DomainError("CONFLICT", "Bản nháp vừa được lưu ở nơi khác. Tải lại trước khi sửa.");
      const section = STEP_SCHEMA[b.step].parse(b.config) as Record<string, any>;
      const cfg: Record<string, any> = JSON.parse(JSON.stringify(d.config ?? {}));
      const invalidated: { field: string; reason: string }[] = [];
      let accountId: string | null = d.account_id;
      let goalPlanId: string | null = d.goal_plan_id;
      let name: string = d.name;
      if (b.step === "goal") {
        const g = (await ctx.q<any>("SELECT state, name FROM goal_plans WHERE id = $1", [section.goal_plan_id]))[0];
        if (!g) throw new DomainError("VALIDATION_FAILED", "Kế hoạch mục tiêu không tồn tại", { fieldErrors: { goal_plan_id: "Chọn kế hoạch hợp lệ" } });
        if (g.state !== "active") throw new DomainError("VALIDATION_FAILED", "Mục tiêu phải là kế hoạch đang áp dụng", { fieldErrors: { goal_plan_id: `Kế hoạch "${g.name}" chưa áp dụng` } });
        const p = (await ctx.q<any>("SELECT id FROM products WHERE id = $1", [section.product_id]))[0];
        if (!p) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không tồn tại", { fieldErrors: { product_id: "Chọn sản phẩm hợp lệ" } });
        const obj = OBJECTIVES.find((o) => o.key === section.objective)!;
        if (!obj.kpis.includes(section.kpi)) throw new DomainError("VALIDATION_FAILED", "KPI không khớp mục tiêu", { fieldErrors: { kpi: `Mục tiêu "${obj.label}" dùng KPI ${obj.kpis.map((k) => KPI_LABEL[k]).join(" hoặc ")}` } });
        if (section.name) name = section.name;
        goalPlanId = section.goal_plan_id;
        cfg.goal = { objective: section.objective, product_id: section.product_id, kpi: section.kpi, goal_plan_id: section.goal_plan_id };
      } else if (b.step === "account") {
        const a = await accountInfo(ctx, section.account_id);
        if (!a) throw new DomainError("VALIDATION_FAILED", "Tài khoản không tồn tại", { fieldErrors: { account_id: "Chọn tài khoản hợp lệ" } });
        await ctx.assertAccountInScope(a.id);
        const types = CAMPAIGN_TYPES[a.provider] ?? [];
        const t = types.find((x) => x.key === section.campaign_type);
        if (!t) throw new DomainError("VALIDATION_FAILED", "Loại chiến dịch không có trên nền tảng của tài khoản", { fieldErrors: { campaign_type: `Chọn một trong: ${types.map((x) => x.label).join(", ")}` } });
        const prevAcc = await accountInfo(ctx, d.account_id ?? cfg.account?.account_id ?? null);
        const prevType = cfg.account?.campaign_type ?? null;
        const providerChanged = Boolean(prevAcc && prevAcc.provider !== a.provider);
        const accountChanged = Boolean(prevAcc && prevAcc.id !== a.id);
        // Invalidate trường không tương thích khi đổi tài khoản / loại chiến dịch
        if (accountChanged || providerChanged || (prevType && prevType !== section.campaign_type)) {
          const aud = cfg.audience_or_signals;
          const vis = fieldVisibility(a.provider, section.campaign_type);
          if (aud?.keywords?.length && !vis.keywords) {
            delete aud.keywords;
            invalidated.push({ field: "audience_or_signals.keywords", reason: "Từ khoá chỉ dùng cho Google Search" });
          }
          if (aud?.audiences?.length && !vis.audiences) {
            delete aud.audiences;
            invalidated.push({ field: "audience_or_signals.audiences", reason: `Nhóm đối tượng không áp dụng cho ${a.provider}` });
          }
          const ids: string[] = cfg.creative_tracking?.creative_ids ?? [];
          if (ids.length && providerChanged) {
            const cr = await ctx.q<any>("SELECT id, tags FROM creatives WHERE id = ANY($1)", [ids]);
            const keep = ids.filter((x) => (cr.find((c) => c.id === x)?.tags ?? []).includes(a.provider));
            if (keep.length !== ids.length) {
              cfg.creative_tracking.creative_ids = keep;
              invalidated.push({ field: "creative_tracking.creative_ids", reason: `Bỏ ${ids.length - keep.length} mẫu chưa gắn kênh ${a.provider}` });
            }
          }
          if (cfg.budget_schedule && prevAcc && (prevAcc.currency !== a.currency || prevAcc.timezone !== a.timezone)) {
            delete cfg.budget_schedule.currency;
            invalidated.push({ field: "budget_schedule", reason: "Tiền tệ hoặc múi giờ tài khoản mới khác, cần kiểm tra lại ngân sách và lịch" });
          }
          if (accountChanged) invalidated.push({ field: "validation", reason: "Đổi tài khoản: báo cáo kiểm tra và phê duyệt cũ không còn hiệu lực" });
        }
        accountId = a.id;
        cfg.account = { account_id: a.id, campaign_type: section.campaign_type };
      } else if (b.step === "budget_schedule") {
        const acc = await accountInfo(ctx, accountId ?? cfg.account?.account_id ?? null);
        const currency = section.currency ?? acc?.currency ?? ctx.tenant.currency;
        if (acc && currency !== acc.currency) throw new DomainError("VALIDATION_FAILED", "Ngân sách phải cùng tiền tệ với tài khoản", { fieldErrors: { currency: `Tài khoản dùng ${acc.currency}` } });
        if (!validTz(section.timezone)) throw new DomainError("VALIDATION_FAILED", "Múi giờ lịch chạy không hợp lệ", { fieldErrors: { timezone: "Chọn múi giờ IANA, ví dụ Asia/Ho_Chi_Minh" } });
        const today = localDate(ctx.now(), ctx.tenant.timezone);
        if (section.start < today) throw new DomainError("VALIDATION_FAILED", "Ngày bắt đầu đã qua", { fieldErrors: { start: `Chọn từ ${vnDate(today)}` } });
        const total = BigInt(section.total_minor);
        if (total <= 0n) throw new DomainError("VALIDATION_FAILED", "Ngân sách phải lớn hơn 0", { fieldErrors: { total_minor: "Nhập ngân sách" } });
        const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 ORDER BY created_at LIMIT 1", [section.start]))[0];
        if (env) {
          const avail = availableInEnvelope({ ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable });
          if (env.currency !== currency) throw new DomainError("VALIDATION_FAILED", `Envelope ${env.name} dùng ${env.currency}`, { fieldErrors: { currency: "Khác tiền tệ envelope" } });
          if (total > avail) throw new DomainError("BUDGET_GUARD_REJECTED", `Vượt ngân sách khả dụng của ${env.name}: cần ${total.toString()}, khả dụng ${avail.toString()}`, { fieldErrors: { total_minor: `Tối đa ${avail.toString()} ${env.currency}` }, details: { envelope_id: env.id, available_minor: avail.toString() } });
        }
        const end = addDaysYmd(section.start, section.days - 1);
        cfg.budget_schedule = { total_minor: section.total_minor, days: section.days, start: section.start, end, timezone: section.timezone, currency, daily_minor: (total / BigInt(section.days)).toString() };
      } else if (b.step === "audience_or_signals") {
        const acc = await accountInfo(ctx, accountId ?? cfg.account?.account_id ?? null);
        const vis = fieldVisibility(acc?.provider ?? null, cfg.account?.campaign_type ?? null);
        const out: Record<string, unknown> = { locations: section.locations };
        if (vis.audiences && section.audiences) out.audiences = section.audiences;
        if (vis.keywords && section.keywords) out.keywords = [...new Set((section.keywords as string[]).map((k) => k.trim()).filter(Boolean))];
        if (!vis.keywords && section.keywords?.length) invalidated.push({ field: "audience_or_signals.keywords", reason: "Tài khoản/loại chiến dịch hiện tại không dùng từ khoá" });
        cfg.audience_or_signals = out;
      } else if (b.step === "creative_tracking") {
        const brands = await ctx.scopedBrandIds();
        const ids = [...new Set(section.creative_ids as string[])];
        if (ids.length) {
          const rows = await ctx.q<any>("SELECT id, brand_id FROM creatives WHERE id = ANY($1)", [ids]);
          const bad = ids.filter((x) => { const r = rows.find((y) => y.id === x); return !r || (brands && r.brand_id && !brands.includes(r.brand_id)); });
          if (bad.length) throw new DomainError("VALIDATION_FAILED", "Mẫu không tồn tại hoặc ngoài phạm vi", { fieldErrors: { creative_ids: bad.join(", ") } });
        }
        if (section.landing_url) {
          const e = validLandingUrl(section.landing_url);
          if (e) throw new DomainError("VALIDATION_FAILED", e, { fieldErrors: { landing_url: e } });
        }
        cfg.creative_tracking = { creative_ids: ids, landing_url: section.landing_url, ...(section.utm ? { utm: section.utm } : {}) };
      }
      const goTo = b.go_to ?? b.step;
      const next = { account_id: accountId, goal_plan_id: goalPlanId, name, config: cfg };
      const newHash = configHash({ ...next });
      const changed = newHash !== configHash(d);
      await ctx.tx(async (q) => {
        const cur = (await q.query<any>("SELECT version FROM campaign_drafts WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (cur.version !== b.version) throw new DomainError("CONFLICT", "Bản nháp vừa được lưu ở nơi khác. Tải lại trước khi sửa.");
        const revoked = changed ? await q.query("UPDATE approvals SET revoked = true WHERE proposal_type = 'campaign_draft' AND proposal_id = $1 AND revoked = false AND decision = 'approve' RETURNING id", [id]) : { rows: [] };
        const status = changed ? "draft" : d.status;
        const validation = changed ? { stale: true, invalidated, config_hash: null } : d.validation ?? {};
        await q.query("UPDATE campaign_drafts SET account_id = $2, goal_plan_id = $3, name = $4, step = $5, config = $6, validation = $7, status = $8, updated_at = $9, version = version + 1 WHERE id = $1", [id, accountId, goalPlanId, name, goTo, JSON.stringify(cfg), JSON.stringify(validation), status, ctx.nowIso()]);
        if (changed) await audit(q, ctx, { action: "campaign_draft.step_saved", object_type: "campaign_draft", object_id: id, summary: `Lưu bước ${STEP_LABEL[b.step]}${invalidated.length ? `; vô hiệu ${invalidated.map((i) => i.field).join(", ")}` : ""}${revoked.rows.length ? `; ${revoked.rows.length} phê duyệt cũ mất hiệu lực` : ""}`, before_hash: configHash(d), after_hash: newHash });
      });
      const fresh = (await ctx.q<any>("SELECT version, step, status FROM campaign_drafts WHERE id = $1", [id]))[0];
      return { status: 200, body: { data: { id, step: fresh.step, status: fresh.status, version: fresh.version, config_hash: newHash, invalidated, published: false }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/campaign-drafts/:id/validate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /campaign-drafts/${id}/validate`, async () => {
      const d = await loadDraft(ctx, id);
      const rep = await buildReport(ctx, d);
      const stored = { config_hash: rep.config_hash, generated_at: rep.generated_at, summary: rep.summary, errors: rep.errors, warnings: rep.warnings };
      let status = d.status;
      if (d.status === "draft" && rep.summary.errors === 0) status = "validated";
      if (d.status === "validated" && rep.summary.errors > 0) status = "draft";
      await ctx.q("UPDATE campaign_drafts SET validation = $2, status = $3, updated_at = $4 WHERE id = $1 AND version = $5", [id, JSON.stringify(stored), status, ctx.nowIso(), d.version]);
      return { status: 200, body: { data: { ...rep, status, status_label: DRAFT_STATUS_LABEL[status] }, meta: await ctx.meta() } };
    });
  });

  app.post("/api/v1/campaign-drafts/:id/submit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /campaign-drafts/${id}/submit`, async () => {
      const b = z.object({ confirm_warnings: z.boolean().default(false) }).parse(req.body ?? {});
      const d = await loadDraft(ctx, id);
      if (!["draft", "validated"].includes(d.status)) throw new DomainError("CONFLICT", `Bản nháp đang ở trạng thái ${DRAFT_STATUS_LABEL[d.status]}`);
      const rep = await buildReport(ctx, d);
      if (rep.summary.errors) throw new DomainError("VALIDATION_FAILED", `Còn ${rep.summary.errors} lỗi chặn, sửa trước khi gửi duyệt`, { details: { errors: rep.errors.map((e) => ({ key: e.key, title: e.title, step: e.step })) } });
      if (rep.summary.warnings && !b.confirm_warnings) throw new DomainError("VALIDATION_FAILED", `Có ${rep.summary.warnings} cảnh báo cần xác nhận trước khi gửi duyệt`, { fieldErrors: { confirm_warnings: "Xác nhận đã đọc cảnh báo" }, details: { warnings: rep.warnings.map((w) => ({ key: w.key, title: w.title })) } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE campaign_drafts SET status = 'awaiting_approval', step = 'review', validation = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, JSON.stringify({ config_hash: rep.config_hash, generated_at: rep.generated_at, summary: rep.summary, errors: rep.errors, warnings: rep.warnings, warnings_confirmed_by: ctx.user.id }), ctx.nowIso()]);
        await audit(q, ctx, { action: "campaign_draft.submitted", object_type: "campaign_draft", object_id: id, summary: `Gửi duyệt xuất bản (${rep.summary.warnings} cảnh báo đã xác nhận), chưa xuất bản`, after_hash: rep.config_hash });
        await outbox(q, ctx, "campaign_draft.submitted", id, { config_hash: rep.config_hash });
      });
      return { status: 200, body: { data: { id, status: "awaiting_approval", status_label: DRAFT_STATUS_LABEL.awaiting_approval, config_hash: rep.config_hash, published: false }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/campaign-drafts/:id/approve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.publish");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /campaign-drafts/${id}/approve`, async () => {
      const b = z.object({ config_hash: z.string().min(16), decision: z.enum(["approve", "reject"]).default("approve"), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const d = await loadDraft(ctx, id);
      if (d.status !== "awaiting_approval") throw new DomainError("CONFLICT", "Bản nháp chưa được gửi duyệt");
      const hash = configHash(d);
      if (b.config_hash !== hash) throw new DomainError("APPROVAL_INVALID", "Cấu hình đã thay đổi so với bản bạn xem. Tải lại và duyệt lại.");
      if (ctx.tenant.four_eyes && d.created_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Chính sách bốn mắt: người tạo bản nháp không tự duyệt xuất bản");
      if (b.decision === "reject") {
        if (!b.reason || b.reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Từ chối cần lý do", { fieldErrors: { reason: "Nhập lý do ít nhất 5 ký tự" } });
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'campaign_draft',$3,$4,$5,'reject',$6,$7,false,$7)", [newId("apv"), ctx.tenant.id, id, hash, ctx.user.id, b.reason, ctx.nowIso()]);
          await q.query("UPDATE campaign_drafts SET status = 'draft', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
          await audit(q, ctx, { action: "campaign_draft.rejected", object_type: "campaign_draft", object_id: id, summary: `Từ chối xuất bản: ${b.reason}` });
        });
        return { status: 200, body: { data: { id, decision: "reject", status: "draft" }, meta: await ctx.meta() } };
      }
      const rep = await buildReport(ctx, d);
      if (rep.summary.errors) throw new DomainError("VALIDATION_FAILED", `Còn ${rep.summary.errors} lỗi chặn, không duyệt được`, { details: { errors: rep.errors.map((e) => ({ key: e.key, title: e.title, step: e.step })) } });
      const approvalId = newId("apv");
      await ctx.tx(async (q) => {
        const ins = await q.query("INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'campaign_draft',$3,$4,$5,'approve',$6,$7,false,$8) ON CONFLICT DO NOTHING RETURNING id", [approvalId, ctx.tenant.id, id, hash, ctx.user.id, b.reason ?? null, new Date(ctx.now().getTime() + 72 * 3_600_000).toISOString(), ctx.nowIso()]);
        if (!ins.rows.length) throw new DomainError("CONFLICT", "Bản nháp đã được duyệt với cấu hình này");
        await audit(q, ctx, { action: "campaign_draft.approved", object_type: "campaign_draft", object_id: id, summary: `Duyệt xuất bản (hash cấu hình ${hash.slice(0, 12)}); chưa xuất bản`, after_hash: hash });
        await outbox(q, ctx, "approval.granted", id, { approval_id: approvalId, proposal_type: "campaign_draft" });
      });
      return { status: 200, body: { data: { id, decision: "approve", approval_id: approvalId, config_hash: hash, published: false, next_step: "PUBLISH_PLAN" }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/campaign-drafts/:id/publish-plan", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("campaign_draft.publish");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /campaign-drafts/${id}/publish-plan`, async () => {
      const b = z.object({ config_hash: z.string().min(16) }).parse(req.body ?? {});
      const d = await loadDraft(ctx, id);
      if (d.action_plan_id) throw new DomainError("CONFLICT", "Bản nháp đã có kế hoạch xuất bản");
      if (d.status !== "awaiting_approval") throw new DomainError("CONFLICT", "Bản nháp cần được gửi duyệt và duyệt trước khi xuất bản");
      const hash = configHash(d);
      if (b.config_hash !== hash) throw new DomainError("APPROVAL_INVALID", "Cấu hình đã thay đổi so với bản bạn xem");
      const rows = await ctx.q<any>("SELECT * FROM approvals WHERE proposal_type = 'campaign_draft' AND proposal_id = $1 AND decision = 'approve' AND revoked = false ORDER BY created_at DESC", [id]);
      const apv = rows.find((r) => r.payload_hash === hash);
      if (!apv) throw new DomainError("APPROVAL_INVALID", "Chưa có phê duyệt khớp cấu hình hiện tại");
      if (new Date(apv.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("APPROVAL_EXPIRED");
      const rep = await buildReport(ctx, d);
      if (rep.summary.errors) throw new DomainError("VALIDATION_FAILED", `Còn ${rep.summary.errors} lỗi chặn, không tạo kế hoạch xuất bản`, { details: { errors: rep.errors.map((e) => ({ key: e.key, title: e.title, step: e.step })) } });
      const acc = (await accountInfo(ctx, d.account_id))!;
      if (acc.create_campaign.state !== "supported") throw new DomainError("CAPABILITY_UNAVAILABLE", `Tài khoản chưa hỗ trợ tạo chiến dịch: ${acc.create_campaign.reason}`);
      const cfg = d.config;
      const daily = rep.budget.daily_minor as string;
      const entityId = newId("cmp");
      const external = `${acc.provider}-cmp-new-${entityId.slice(-12)}`;
      const entCfg = { status: "pending_creation", planned_daily_budget_minor: daily, objective: cfg.goal?.objective, campaign_type: cfg.account?.campaign_type, schedule: { start: rep.budget.start, end: rep.budget.end, timezone: rep.budget.timezone }, creative_ids: cfg.creative_tracking?.creative_ids ?? [], landing_url: cfg.creative_tracking?.landing_url, utm: cfg.creative_tracking?.utm ?? null, source_draft_id: id };
      // Mô phỏng phía nền tảng (demo adapter): đối tượng tồn tại ở trạng thái chưa tạo, ghi trước khi xếp hàng lệnh
      if (ctx.config.appMode === "demo") {
        await ctx.db.system.query("INSERT INTO demo_platform_state (provider, external_id, state, faults, updated_at) VALUES ($1,$2,$3,'{}'::jsonb, now()) ON CONFLICT (provider, external_id) DO NOTHING", [acc.provider, external, JSON.stringify({ status: "pending_creation", daily_budget_minor: "0", review_status: "not_submitted" })]);
      }
      const corr = `corr_${id}`;
      const plan = await ctx.tx(async (q) => {
        const lock = (await q.query<any>("SELECT action_plan_id, version FROM campaign_drafts WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (lock.action_plan_id) throw new DomainError("CONFLICT", "Bản nháp đã có kế hoạch xuất bản");
        await q.query(
          `INSERT INTO ad_entities (id, tenant_id, account_id, external_id, parent_id, entity_type, name, objective, campaign_type, delivery_status, learning_state, daily_budget_minor, lifetime_budget_minor, bid_strategy, currency, product_id, config, config_hash, config_version, automation_owner, created_at, updated_at)
           VALUES ($1,$2,$3,$4,NULL,'campaign',$5,$6,$7,'pending_review',NULL,NULL,NULL,NULL,$8,$9,$10,$11,1,'human',$12,$12)`,
          [entityId, ctx.tenant.id, acc.id, external, d.name, cfg.goal?.objective ?? null, cfg.account?.campaign_type ?? null, acc.currency, cfg.goal?.product_id ?? null, JSON.stringify(entCfg), hashPayload(entCfg), ctx.nowIso()]
        );
        const p = await createActionPlan(q, {
          tenant_id: ctx.tenant.id,
          actor_id: ctx.user.id,
          actor_name: ctx.user.name,
          actor_kind: "human",
          kind: "CREATE_CAMPAIGN",
          title: `Tạo chiến dịch ${d.name}`,
          proposal_id: id,
          approval_id: apv.id,
          idempotency_key: `draft:${id}:${hash}`,
          correlation_id: corr,
          request_id: ctx.requestId,
          operations: [{ target_id: entityId, op_kind: "CREATE_CAMPAIGN", before: { status: "pending_creation" }, desired: { daily_budget_minor: daily, status: "active" }, expected_config_version: null }],
          now: ctx.nowIso()
        });
        await q.query("UPDATE campaign_drafts SET action_plan_id = $2, status = 'publishing', updated_at = $3, version = version + 1 WHERE id = $1", [id, p.plan_id, ctx.nowIso()]);
        await audit(q, ctx, { action: "campaign_draft.publish_planned", object_type: "campaign_draft", object_id: id, summary: `Tạo kế hoạch xuất bản ${p.plan_id}: đối tượng chờ ${entityId}, lệnh CREATE_CAMPAIGN đã xếp hàng (chưa phải đang chạy)`, after_hash: hash, correlation_id: corr });
        await outbox(q, ctx, "campaign_draft.publish_planned", id, { plan_id: p.plan_id, entity_id: entityId }, corr);
        return p;
      });
      return { status: 202, body: { data: { id, operation_id: plan.plan_id, state: "QUEUED", entity_id: entityId, external_id: external, status: "publishing", next_step: "REVALIDATE_AND_EXECUTE", note: "Lệnh đã xếp hàng qua gateway. Khi nền tảng nhận, chiến dịch ở trạng thái Chờ xét duyệt, chưa phân phối." }, meta: await ctx.meta() } };
    }, { required: true });
  });
}
