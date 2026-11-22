/**
 * S19 Trợ lý AI và báo cáo. Trợ lý chế độ demo (không gọi LLM thật): chỉ gọi tool đọc trong allowlist
 * (đã ràng buộc tenant, phạm vi và quyền người hỏi) và tool chuẩn bị bản nháp; không mutation nền tảng (T57).
 * Câu trả lời qua validator nguồn (T55); endpoint tuỳ ý bị chặn (T56); timeout trả lỗi có retry (T58).
 * Báo cáo sinh từ snapshot, lưu storage_objects; PII che khi thiếu pii.export (T59); URL tải ký HMAC 10 phút (T03).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, type Platform } from "@taki/contracts";
import { localDate, newId } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { formatMoneyFull, formatPercent } from "@taki/domain/format";
import {
  DemoRuleModel, channelMetricRefs, createToolGateway, divMoney, runAssistant,
  type ActionDraft, type AlertsData, type CampaignsData, type ChannelDailyData, type ChannelSummaryData, type ClaimsData, type FreshnessData, type PendingRecsData, type PolicyData,
  type SourceRef, type ToolHandler, type ToolName
} from "@taki/ai";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { errorBody, iso, minor, num, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit } from "../lib/audit";
import { attributedByChannel, businessTotals, leadTotals, platformTotals, resolvePeriod, sumMinor } from "../lib/metrics";

const PROVIDERS: Platform[] = ["meta", "tiktok", "google"];
const PLABEL: Record<string, string> = { meta: "Meta", tiktok: "TikTok", google: "Google" };
export const SIGNED_URL_TTL_S = 600;

async function snapshotRef(ctx: Ctx): Promise<SourceRef & { id: string | null }> {
  const s = (await ctx.q<any>("SELECT id, data_as_of, completeness, notes FROM metric_snapshots ORDER BY published_at DESC LIMIT 1"))[0];
  return { id: s?.id ?? null, ref: s?.id ?? "snapshot", kind: "metric_snapshot", label: `Snapshot số liệu ${s?.id ?? ""}`.trim(), detail: s ? `Độ đầy đủ ${formatPercent(Number(s.completeness))}${s.notes ? ` · ${s.notes}` : ""}` : "Chưa có snapshot", as_of: s ? iso(s.data_as_of) : null, href: "/data-quality" };
}

function forbid(perm: string): never {
  throw Object.assign(new Error(`Thiếu quyền ${perm}`), { code: "TENANT_FORBIDDEN" });
}

/** Handler tool đọc, ràng buộc ctx (tenant qua RLS, phạm vi tài khoản/brand, quyền). */
function toolHandlers(ctx: Ctx): Partial<Record<ToolName, ToolHandler>> {
  const providerOfAccount = async () => new Map((await ctx.q<any>("SELECT id, provider FROM ad_accounts")).map((a) => [a.id, a.provider as Platform]));
  return {
    "metrics.channel_summary": async (args) => {
      if (!ctx.has("overview.read") && !ctx.has("campaign.read")) forbid("overview.read");
      const p = resolvePeriod(ctx, args.period as string | undefined);
      const [cur, prev, leads, snap] = await Promise.all([platformTotals(ctx, p.start, p.end), platformTotals(ctx, p.prev.start, p.prev.end), leadTotals(ctx, p.start, p.end), snapshotRef(ctx)]);
      const scope = await ctx.scopedAccountIds();
      const toT = (t: (typeof cur)[number]) => ({ provider: t.provider, spend_minor: t.spend_minor, impressions: t.impressions, link_clicks: t.link_clicks, platform_leads: t.platform_leads });
      const data: ChannelSummaryData = {
        period: { key: p.key, label: p.label, start: p.start, end: p.end, prev_key: p.prev.key, prev_label: `Tháng ${Number(p.prev.key.slice(5))}, ${p.prev.key.slice(0, 4)}` },
        snapshot_id: snap.id,
        as_of: snap.as_of ?? null,
        current: cur.map(toT),
        previous: prev.map(toT),
        qualified_leads: Object.fromEntries(PROVIDERS.map((pr) => [pr, leads.by_channel[pr]?.qualified ?? 0])),
        accounts_in_scope: scope ? scope.length : -1
      };
      const metrics = [...data.current.flatMap((t) => channelMetricRefs(t, p.key, snap.id, snap.ref)), ...data.previous.flatMap((t) => channelMetricRefs(t, p.prev.key, snap.id, snap.ref))];
      for (const pr of PROVIDERS) metrics.push({ key: "qualified_leads", scope: `${pr}:${p.key}`, label: "Lead đạt (CRM)", value: data.qualified_leads[pr], unit: "count", snapshot_id: snap.id, source_ref: "src_crm" });
      return { data, metrics, sources: [snap, { ref: "src_crm", kind: "data_source", label: "CRM · lead và đơn hàng", detail: "Lead đạt theo cohort ngày tạo", href: "/data-sources" }] };
    },
    "metrics.channel_daily": async (args) => {
      if (!ctx.has("overview.read") && !ctx.has("campaign.read")) forbid("overview.read");
      const p = resolvePeriod(ctx, args.period as string | undefined);
      const provider = args.provider as Platform;
      const scope = await ctx.scopedAccountIds();
      const rows = await ctx.q<{ d: string; metric_key: string; v: string }>(
        `SELECT f.date::text AS d, f.metric_key, sum(f.value)::text AS v FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id
         WHERE e.entity_type = 'campaign' AND f.provider = $1 AND f.metric_key IN ('spend','impressions','link_clicks','platform_leads') AND f.date BETWEEN $2 AND $3 AND ($4::text[] IS NULL OR f.account_id = ANY($4))
         GROUP BY 1, 2`,
        [provider, p.start, p.end, scope]
      );
      const snap = await snapshotRef(ctx);
      const days: ChannelDailyData["days"] = [];
      const d = new Date(`${p.start}T00:00:00Z`);
      const e = new Date(`${p.end}T00:00:00Z`);
      while (d <= e) {
        const k = d.toISOString().slice(0, 10);
        const g = (m: string) => rows.find((r) => r.d === k && r.metric_key === m)?.v;
        days.push({ date: k, spend_minor: minor(g("spend") ?? "0"), impressions: num(g("impressions")), link_clicks: num(g("link_clicks")), platform_leads: num(g("platform_leads")) });
        d.setUTCDate(d.getUTCDate() + 1);
      }
      const data: ChannelDailyData = { provider, snapshot_id: snap.id, days };
      return { data, sources: [snap] };
    },
    "metrics.campaigns": async (args) => {
      if (!ctx.has("campaign.read") && !ctx.has("overview.read")) forbid("campaign.read");
      const p = resolvePeriod(ctx, args.period as string | undefined);
      const scope = await ctx.scopedAccountIds();
      const rows = await ctx.q<any>(
        `SELECT e.id, e.name, e.account_id, e.daily_budget_minor, e.delivery_status, e.config_version, a.provider, a.name AS account_name, a.write_enabled,
                coalesce((SELECT sum(f.value) FROM metric_facts f WHERE f.entity_id = e.id AND f.metric_key = 'spend' AND f.date BETWEEN $2 AND $3),0)::text AS spend,
                coalesce((SELECT sum(f.value) FROM metric_facts f WHERE f.entity_id = e.id AND f.metric_key = 'platform_leads' AND f.date BETWEEN $2 AND $3),0)::text AS leads
         FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id
         WHERE e.entity_type = 'campaign' AND ($1::text IS NULL OR a.provider = $1) AND ($4::text[] IS NULL OR e.account_id = ANY($4)) ORDER BY e.name`,
        [args.provider ?? null, p.start, p.end, scope]
      );
      const snap = await snapshotRef(ctx);
      const data: CampaignsData = { campaigns: rows.map((r) => ({ id: r.id, name: r.name, provider: r.provider, account_id: r.account_id, account_name: r.account_name, daily_budget_minor: r.daily_budget_minor === null ? null : minor(r.daily_budget_minor), spend_minor: minor(r.spend), platform_leads: num(r.leads), delivery_status: r.delivery_status, config_version: r.config_version, write_enabled: r.write_enabled })) };
      return { data, sources: [snap] };
    },
    "alerts.open": async (args) => {
      if (!ctx.has("alert.read")) forbid("alert.read");
      const scope = await ctx.scopedAccountIds();
      const prov = await providerOfAccount();
      const rows = await ctx.q<any>("SELECT id, title, summary, severity, state, category, account_id, entity_id, diagnosis, caused_by_alert_id FROM alerts WHERE state IN ('open','acknowledged','investigating') AND ($1::text[] IS NULL OR account_id IS NULL OR account_id = ANY($1)) ORDER BY severity, last_seen DESC", [scope]);
      const alerts: AlertsData["alerts"] = rows.map((r) => ({ id: r.id, title: r.title, summary: r.summary, severity: r.severity, state: r.state, category: r.category, provider: r.account_id ? prov.get(r.account_id) ?? null : null, entity_id: r.entity_id, diagnosis: r.diagnosis ?? null, caused_by_alert_id: r.caused_by_alert_id })).filter((a) => !args.provider || a.provider === args.provider);
      return { data: { alerts } satisfies AlertsData, sources: alerts.map((a): SourceRef => ({ ref: a.id, kind: "alert", label: a.title, detail: `${a.severity} · ${a.state}`, href: `/alerts?id=${a.id}` })) };
    },
    "data_sources.freshness": async (args) => {
      if (!ctx.has("data.read") && !ctx.has("overview.read")) forbid("data.read");
      const rows = await ctx.q<any>("SELECT s.id, s.name, s.status, s.watermark, s.quality_policy, c.provider FROM data_sources s LEFT JOIN connections c ON c.id = s.connection_id AND c.tenant_id = s.tenant_id ORDER BY s.name");
      const now = ctx.now().getTime();
      const sources: FreshnessData["sources"] = rows
        .map((r) => ({ id: r.id, name: r.name, status: r.status, provider: (["meta", "tiktok", "google"].includes(r.provider) ? r.provider : null) as Platform | null, watermark: iso(r.watermark), age_hours: r.watermark ? Math.round(((now - new Date(r.watermark).getTime()) / 3_600_000) * 10) / 10 : null, max_freshness_hours: Number(r.quality_policy?.max_freshness_hours ?? 6) }))
        .filter((s) => !args.provider || s.provider === args.provider);
      return { data: { sources } satisfies FreshnessData, sources: sources.map((s): SourceRef => ({ ref: s.id, kind: "data_source", label: s.name, detail: `Trạng thái ${s.status}${s.age_hours !== null ? `, cập nhật ${s.age_hours} giờ trước` : ""}`, as_of: s.watermark, href: "/data-sources" })) };
    },
    "recommendations.pending": async () => {
      if (!ctx.has("recommendation.read")) forbid("recommendation.read");
      const scope = await ctx.scopedAccountIds();
      const rows = await ctx.q<any>("SELECT id, title, provider, state, kind, blocked_reason FROM recommendations WHERE state IN ('awaiting_approval','blocked') AND ($1::text[] IS NULL OR account_id = ANY($1)) ORDER BY created_at DESC", [scope]);
      const items: PendingRecsData["items"] = rows.map((r) => ({ id: r.id, title: r.title, provider: r.provider, state: r.state, kind: r.kind, blocked_reason: r.blocked_reason }));
      return { data: { items } satisfies PendingRecsData, sources: items.map((r): SourceRef => ({ ref: r.id, kind: "recommendation", label: r.title, detail: r.state === "blocked" ? `Bị chặn: ${r.blocked_reason ?? ""}` : "Chờ duyệt", href: `/recommendations/${r.id}` })) };
    },
    "knowledge.verified_claims": async (args) => {
      if (!ctx.has("knowledge.read")) forbid("knowledge.read");
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      const conf = await ctx.q<any>("SELECT id, subject, claim_ids FROM knowledge_conflicts WHERE state <> 'resolved'");
      const inConf = new Set(conf.flatMap((c) => c.claim_ids as string[]));
      const rows = await ctx.q<any>("SELECT id, subject, value, valid_until::text AS valid_until, document_id FROM knowledge_claims WHERE verification = 'verified' AND valid_from <= $1 AND (valid_until IS NULL OR valid_until >= $1) AND ($2::text IS NULL OR product_id = $2) ORDER BY subject", [today, args.product_id ?? null]);
      const claims = rows.filter((r) => !inConf.has(r.id));
      const data: ClaimsData = { claims, conflicts: conf.map((c) => ({ id: c.id, subject: c.subject, claim_ids: c.claim_ids })) };
      return { data, sources: [...claims.map((c): SourceRef => ({ ref: c.id, kind: "claim", label: c.subject, detail: c.value, href: `/knowledge?claim=${c.id}` })), ...conf.map((c): SourceRef => ({ ref: c.id, kind: "conflict", label: c.subject, detail: "Mâu thuẫn chưa xử lý", href: "/knowledge" }))] };
    },
    "policy.current": async () => {
      if (!ctx.has("automation.read") && !ctx.has("recommendation.read")) forbid("automation.read");
      const r = (await ctx.q<any>("SELECT id, name, policy_version, limits FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0];
      const data: PolicyData = { policy: r ? { id: r.id, version: r.policy_version, max_delta_pct: Number(r.limits.max_delta_pct), max_daily_budget_minor: String(r.limits.max_daily_budget_minor), requires_approval: Boolean(r.limits.requires_approval) } : null };
      return { data, sources: r ? [{ ref: r.id, kind: "policy", label: r.name, detail: `Phiên bản ${r.policy_version}`, href: "/automation" }] : [] };
    },
    "proposal.prepare_draft": async (args) => {
      if (!ctx.has("campaign.read") && !ctx.has("recommendation.read")) forbid("campaign.read");
      const e = (await ctx.q<any>("SELECT e.id, e.name, e.account_id, e.daily_budget_minor, e.currency, a.provider FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = $1 AND e.entity_type = 'campaign'", [args.target_id]))[0];
      if (!e) throw Object.assign(new Error("Không tìm thấy chiến dịch"), { code: "NOT_FOUND" });
      await ctx.assertAccountInScope(e.account_id);
      if (e.daily_budget_minor === null) throw Object.assign(new Error("Chiến dịch không dùng ngân sách ngày"), { code: "VALIDATION_FAILED" });
      const before = BigInt(minor(e.daily_budget_minor));
      const after = BigInt(String(args.after_daily_budget_minor));
      const pol = (await ctx.q<any>("SELECT id, name, policy_version, limits FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0];
      const pct = before > 0n ? Number(((after - before) * 10000n) / before) / 10000 : null;
      const maxPct = pol ? Number(pol.limits.max_delta_pct) : null;
      const ceiling = pol ? BigInt(pol.limits.max_daily_budget_minor) : null;
      const overDelta = maxPct !== null && pct !== null && pct > maxPct;
      const overCeil = ceiling !== null && after > ceiling;
      const within = !overDelta && !overCeil;
      const draft: ActionDraft = {
        kind: "UPDATE_DAILY_BUDGET",
        target_id: e.id,
        target_name: e.name,
        provider: e.provider,
        before: { daily_budget_minor: before.toString() },
        after: { daily_budget_minor: after.toString() },
        delta_minor: (after - before).toString(),
        delta_pct: pct,
        currency: e.currency,
        policy_note: pol ? (within ? `Trong giới hạn chính sách v${pol.policy_version} (tăng tối đa ${formatPercent(maxPct, 0)}/lần, trần ${formatMoneyFull(String(ceiling))}/ngày).` : `Vượt giới hạn chính sách v${pol.policy_version}: ${[overDelta ? `tăng tối đa ${formatPercent(maxPct, 0)}/lần` : null, overCeil ? `trần ${formatMoneyFull(String(ceiling))}/ngày` : null].filter(Boolean).join(", ")}.`) : "Chưa có chính sách tự động đang áp dụng.",
        within_policy: within,
        status: "draft_not_executed",
        executed: false,
        next_step_vi: ctx.has("recommendation.create") ? "Tạo đề xuất chính thức trên màn Đề xuất & duyệt để kiểm tra và gửi duyệt." : "Bạn cần quyền tạo đề xuất (recommendation.create) hoặc chuyển cho người phụ trách để tạo đề xuất chính thức."
      };
      const snap = await snapshotRef(ctx);
      return { data: { draft }, sources: [snap, ...(pol ? [{ ref: pol.id, kind: "policy" as const, label: pol.name, detail: `Phiên bản ${pol.policy_version}`, href: "/automation" }] : [])] };
    }
  };
}

// ---------- Báo cáo ----------
function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
function csvCell(s: unknown): string {
  const v = String(s ?? "");
  return /[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

const zScope = z.object({ kind: z.enum(["overview", "channels", "campaigns", "customers"]).default("overview"), period: z.string().regex(/^\d{4}-\d{2}$/).optional(), basis: z.enum(["business", "internal", "platform"]).optional() });
type ReportScope = z.infer<typeof zScope>;
const SCOPE_LABEL: Record<string, string> = { overview: "Tổng quan điều hành", channels: "Hiệu quả theo kênh", campaigns: "Chiến dịch", customers: "Khách hàng mới" };

/** Sinh nội dung báo cáo từ snapshot dữ liệu hiện hành, trong phạm vi người tạo. PII chỉ khi allowPii. */
async function buildReportContent(ctx: Ctx, title: string, scope: ReportScope, format: "csv" | "html", allowPii: boolean): Promise<{ text: string; mime: string; snapshot_id: string | null; rows: number }> {
  const p = resolvePeriod(ctx, scope.period);
  const snap = await snapshotRef(ctx);
  const meta: [string, string][] = [["Báo cáo", title], ["Doanh nghiệp", ctx.tenant.name], ["Phạm vi", SCOPE_LABEL[scope.kind]], ["Kỳ", `${p.label} (${p.start} đến ${p.end})`], ["Snapshot", snap.id ?? "N/A"], ["Dữ liệu tính đến", snap.as_of ?? "N/A"], ["Tạo lúc", ctx.nowIso()], ["Người tạo", ctx.user.name], ["Ghi chú", "Dữ liệu minh hoạ. Không cộng giá trị nền tảng tự ghi nhận vào doanh thu thuần."]];
  let columns: string[] = [];
  let rows: (string | number | null)[][] = [];
  if (scope.kind === "overview") {
    const [plat, biz, attr, leads] = await Promise.all([platformTotals(ctx, p.start, p.end), businessTotals(ctx, p.start, p.end), attributedByChannel(ctx, p.start, p.end), leadTotals(ctx, p.start, p.end)]);
    const spend = sumMinor(plat.map((x) => x.spend_minor));
    const canRev = ctx.has("revenue.read") || ctx.has("goal.read");
    columns = ["Chỉ số", "Giá trị", "Đơn vị", "Nguồn"];
    rows = [
      ["Chi tiêu quảng cáo", spend, ctx.tenant.currency, "Nền tảng quảng cáo"],
      ["Doanh thu thuần", canRev ? biz.revenue_net_minor : "Không có quyền xem", ctx.tenant.currency, "CRM / đơn hàng"],
      ["Khách hàng mới", canRev ? biz.new_customers : "Không có quyền xem", "khách", "CRM / đơn hàng"],
      ["Lead đạt", leads.qualified, "lead", "CRM"],
      ["Chi phí lead đạt", divMoney(spend, leads.qualified) ?? "N/A", ctx.tenant.currency, "Nền tảng + CRM"],
      ["Đóng góp sau ads", canRev ? (BigInt(biz.contribution_before_ads_minor) - BigInt(spend)).toString() : "Không có quyền xem", ctx.tenant.currency, "CRM + nền tảng"],
      ...plat.map((c) => [`Chi tiêu ${PLABEL[c.provider]}`, c.spend_minor, ctx.tenant.currency, "Nền tảng quảng cáo"] as (string | number)[]),
      ...(canRev ? PROVIDERS.map((pr) => [`Doanh thu phân bổ nội bộ ${PLABEL[pr]}`, attr[pr]?.revenue_minor ?? "0", ctx.tenant.currency, "Phân bổ nội bộ internal_v1"] as (string | number)[]) : [])
    ];
  } else if (scope.kind === "channels") {
    const [cur, prev, leads] = await Promise.all([platformTotals(ctx, p.start, p.end), platformTotals(ctx, p.prev.start, p.prev.end), leadTotals(ctx, p.start, p.end)]);
    columns = ["Kênh", "Chi tiêu", "Chi tiêu kỳ trước", "Hiển thị", "Click liên kết", "CTR", "Lead nền tảng", "CPA nền tảng", "Lead đạt (CRM)"];
    rows = cur.map((c) => {
      const pv = prev.find((x) => x.provider === c.provider)!;
      return [PLABEL[c.provider], c.spend_minor, pv.spend_minor, c.impressions, c.link_clicks, c.impressions ? (c.link_clicks / c.impressions).toFixed(4) : "N/A", c.platform_leads, divMoney(c.spend_minor, c.platform_leads) ?? "N/A", leads.by_channel[c.provider]?.qualified ?? 0];
    });
  } else if (scope.kind === "campaigns") {
    const sc = await ctx.scopedAccountIds();
    const r = await ctx.q<any>(
      `SELECT e.name, a.provider, a.name AS account_name, e.delivery_status,
              coalesce(sum(f.value) FILTER (WHERE f.metric_key = 'spend'),0)::text AS spend, coalesce(sum(f.value) FILTER (WHERE f.metric_key = 'link_clicks'),0)::text AS clicks, coalesce(sum(f.value) FILTER (WHERE f.metric_key = 'platform_leads'),0)::text AS leads
       FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id LEFT JOIN metric_facts f ON f.entity_id = e.id AND f.tenant_id = e.tenant_id AND f.date BETWEEN $1 AND $2
       WHERE e.entity_type = 'campaign' AND ($3::text[] IS NULL OR e.account_id = ANY($3)) GROUP BY e.id, e.name, a.provider, a.name, e.delivery_status ORDER BY a.provider, e.name`,
      [p.start, p.end, sc]
    );
    columns = ["Chiến dịch", "Kênh", "Tài khoản", "Trạng thái", "Chi tiêu", "Click liên kết", "Lead nền tảng"];
    rows = r.map((x) => [x.name, PLABEL[x.provider], x.account_name, x.delivery_status, minor(x.spend), num(x.clicks), num(x.leads)]);
  } else {
    if (!ctx.has("revenue.read")) throw new DomainError("TENANT_FORBIDDEN", "Báo cáo khách hàng cần quyền xem doanh thu (revenue.read)");
    const brands = await ctx.scopedBrandIds();
    const r = await ctx.q<any>(
      `SELECT o.external_id, o.net_minor, o.ordered_at, c.crm_id, c.identity_ref, a.channel
       FROM orders o JOIN customers c ON c.id = o.customer_id AND c.tenant_id = o.tenant_id LEFT JOIN attribution_assignments a ON a.order_id = o.id AND a.tenant_id = o.tenant_id AND a.model_version = 'internal_v1'
       WHERE o.is_new_customer AND o.state = 'paid' AND (o.ordered_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 AND ($4::text[] IS NULL OR o.brand_id = ANY($4)) ORDER BY o.ordered_at`,
      [p.start, p.end, ctx.tenant.timezone, brands]
    );
    // Chỉ đọc vùng PII khi có quyền pii.export; không có quyền thì không truy vấn PII
    const pii = allowPii ? new Map((await ctx.q<any>("SELECT id, name, email, phone FROM customer_pii WHERE id = ANY($1)", [r.map((x) => x.identity_ref).filter(Boolean)])).map((x) => [x.id, x])) : null;
    columns = ["Mã đơn", "Mã khách CRM", "Ngày đặt", "Doanh thu thuần", "Kênh phân bổ", "Họ tên", "Email", "Điện thoại"];
    rows = r.map((x) => {
      const info = pii?.get(x.identity_ref);
      return [x.external_id, x.crm_id, localDate(new Date(x.ordered_at), ctx.tenant.timezone), minor(x.net_minor), x.channel ? PLABEL[x.channel] ?? x.channel : "Chưa khớp", info ? info.name : "[đã che]", info ? info.email : "[đã che]", info ? info.phone : "[đã che]"];
    });
  }
  if (format === "csv") {
    const lines = [...meta.map(([k, v]) => [k, v].map(csvCell).join(",")), "", columns.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
    return { text: `﻿${lines.join("\n")}\n`, mime: "text/csv; charset=utf-8", snapshot_id: snap.id, rows: rows.length };
  }
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;color:#1f2937;margin:24px}h1{color:#032d60;font-size:22px}table{border-collapse:collapse;width:100%;margin-top:12px}th,td{border:1px solid #dde5ef;padding:6px 8px;font-size:13px;text-align:left}th{background:#eaf2fb;color:#032d60}dl{display:grid;grid-template-columns:180px 1fr;gap:4px 12px;font-size:13px}dt{color:#59677c}</style></head><body><h1>${esc(title)}</h1><dl>${meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl><table><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></body></html>`;
  return { text: html, mime: "text/html; charset=utf-8", snapshot_id: snap.id, rows: rows.length };
}

function signDownload(secret: string, tenantId: string, reportId: string, userId: string, exp: number): string {
  return hmac(secret, `${tenantId}|${reportId}|${userId}|${exp}`);
}

function reportItem(r: any) {
  return { id: r.id, title: r.title, scope: r.scope, format: r.format, snapshot_id: r.snapshot_id, requester_id: r.requester_id, requester_name: r.requester_name ?? null, schedule: r.schedule, include_pii: r.include_pii, state: r.state, has_file: Boolean(r.has_file), created_at: iso(r.created_at), updated_at: iso(r.updated_at) };
}

export async function register(app: FastifyInstance, deps: ServerDeps) {
  // ---------- Hội thoại ----------
  app.get("/api/v1/assistant/threads", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("assistant.use");
    const rows = await ctx.q<any>(
      `SELECT t.id, t.title, t.created_at, t.updated_at, count(m.id)::int AS messages, max(m.created_at) AS last_message_at
       FROM assistant_threads t LEFT JOIN assistant_messages m ON m.thread_id = t.id AND m.tenant_id = t.tenant_id
       WHERE t.user_id = $1 GROUP BY t.id, t.title, t.created_at, t.updated_at ORDER BY coalesce(max(m.created_at), t.updated_at) DESC, t.id`,
      [ctx.user.id]
    );
    return sendOk(reply, { items: rows.map((r) => ({ id: r.id, title: r.title, messages: Number(r.messages), created_at: iso(r.created_at), updated_at: iso(r.updated_at), last_message_at: iso(r.last_message_at) })), mode_label: "Trợ lý chế độ demo", model_id: "demo-rule-engine", can_use: true }, await ctx.meta());
  });

  app.get("/api/v1/assistant/threads/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("assistant.use");
    const { id } = req.params as { id: string };
    const t = (await ctx.q<any>("SELECT * FROM assistant_threads WHERE id = $1 AND user_id = $2", [id, ctx.user.id]))[0];
    if (!t) throw new DomainError("NOT_FOUND");
    const msgs = await ctx.q<any>("SELECT id, role, content, created_at FROM assistant_messages WHERE thread_id = $1 ORDER BY created_at, id", [id]);
    const runIds = msgs.map((m) => m.content?.ai_run_id).filter(Boolean);
    const runs = runIds.length ? await ctx.q<any>("SELECT id, state, model_id, prompt_version, tool_schema_version, tool_calls, created_at FROM ai_runs WHERE id = ANY($1)", [runIds]) : [];
    return sendOk(reply, {
      id: t.id,
      title: t.title,
      created_at: iso(t.created_at),
      messages: msgs.map((m) => {
        const run = runs.find((r) => r.id === m.content?.ai_run_id);
        return { id: m.id, role: m.role, content: m.content, created_at: iso(m.created_at), ai_run: run ? { id: run.id, state: run.state, model_id: run.model_id, prompt_version: run.prompt_version, tool_schema_version: run.tool_schema_version, tool_calls: run.tool_calls } : null };
      }),
      mode_label: "Trợ lý chế độ demo"
    }, await ctx.meta());
  });

  app.post("/api/v1/assistant/messages", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("assistant.use");
    return withIdempotency(req, reply, "POST /assistant/messages", async () => {
      const b = z.object({ thread_id: z.string().max(80).optional(), text: z.string().trim().min(2, "Nhập câu hỏi").max(1000), period: z.string().regex(/^\d{4}-\d{2}$/).optional(), simulate: z.enum(["timeout"]).optional() }).parse(req.body ?? {});
      const period = resolvePeriod(ctx, b.period).key;
      let threadId = b.thread_id ?? null;
      let threadTitle: string;
      if (threadId) {
        const t = (await ctx.q<any>("SELECT id, title FROM assistant_threads WHERE id = $1 AND user_id = $2", [threadId, ctx.user.id]))[0];
        if (!t) throw new DomainError("NOT_FOUND", "Không tìm thấy hội thoại của bạn");
        threadTitle = t.title;
      } else {
        threadId = newId("thr");
        threadTitle = b.text.length > 80 ? `${b.text.slice(0, 77)}...` : b.text;
      }
      const userMsgId = newId("msg");
      const history = (await ctx.q<any>("SELECT role, content FROM assistant_messages WHERE thread_id = $1 ORDER BY created_at DESC, id DESC LIMIT 6", [threadId])).reverse().map((m) => ({ role: m.role, text: m.role === "user" ? String(m.content?.text ?? "") : String(m.content?.answer?.title ?? "") }));
      await ctx.tx(async (q) => {
        if (!b.thread_id) await q.query("INSERT INTO assistant_threads (id, tenant_id, user_id, title, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$5)", [threadId, ctx.tenant.id, ctx.user.id, threadTitle, ctx.nowIso()]);
        else await q.query("UPDATE assistant_threads SET updated_at = $2 WHERE id = $1", [threadId, ctx.nowIso()]);
        await q.query("INSERT INTO assistant_messages (id, tenant_id, thread_id, role, content, created_at) VALUES ($1,$2,$3,'user',$4,$5)", [userMsgId, ctx.tenant.id, threadId, JSON.stringify({ text: b.text, period }), ctx.nowIso()]);
      });
      const simulate = deps.config.appMode === "demo" ? b.simulate ?? null : null;
      const gateway = createToolGateway(toolHandlers(ctx));
      const model = new DemoRuleModel({ timeoutLatencyMs: 400 });
      const run = await runAssistant({ model, gateway, input: { question: b.text, history, period, now_iso: ctx.nowIso(), simulate }, timeoutMs: simulate === "timeout" ? 60 : 8000 });
      const runId = newId("air");
      const assistantMsgId = run.answer ? newId("msg") : null;
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO ai_runs (id, tenant_id, task_type, model_id, prompt_version, tool_schema_version, tool_calls, source_refs, cost_micros, state, validation, created_at) VALUES ($1,$2,'assistant.answer',$3,$4,$5,$6,$7,0,$8,$9,$10)",
          [runId, ctx.tenant.id, run.model_id, run.prompt_version, run.tool_schema_version, JSON.stringify(run.tool_calls), JSON.stringify(run.source_refs.map((s) => ({ ref: s.ref, kind: s.kind }))), run.state, JSON.stringify({ ok: run.validation.ok, errors: run.validation.errors, thread_id: threadId, user_message_id: userMsgId, assistant_message_id: assistantMsgId, duration_ms: run.duration_ms }), ctx.nowIso()]
        );
        if (run.answer && assistantMsgId) await q.query("INSERT INTO assistant_messages (id, tenant_id, thread_id, role, content, created_at) VALUES ($1,$2,$3,'assistant',$4,$5)", [assistantMsgId, ctx.tenant.id, threadId, JSON.stringify({ answer: run.answer, ai_run_id: runId, state: run.state }), new Date(ctx.now().getTime() + 1).toISOString()]);
        await audit(q, ctx, { action: run.answer ? "assistant.answered" : "assistant.failed", object_type: "assistant_thread", object_id: threadId!, summary: run.answer ? `Trợ lý trả lời (${run.answer.intent}, ${run.tool_calls.length} lượt gọi tool, ${run.tool_calls.filter((t) => t.blocked).length} bị chặn); không thực thi thay đổi` : `Trợ lý ${run.state === "timeout" ? "hết thời gian" : "lỗi"}; không thực thi thay đổi` });
      });
      if (!run.answer) {
        const body = errorBody("INTERNAL", ctx.correlationId, run.error?.message_vi, undefined, { thread_id: threadId, user_message_id: userMsgId, ai_run_id: runId, state: run.state, data_still_available: true, mutated: false });
        return { status: 503, body: { error: { ...body.error, code: run.error?.code ?? "AI_TIMEOUT", retryable: true } } };
      }
      return {
        status: 201,
        body: {
          data: {
            thread_id: threadId,
            thread_title: threadTitle,
            user_message: { id: userMsgId, role: "user", content: { text: b.text, period }, created_at: ctx.nowIso() },
            assistant_message: { id: assistantMsgId, role: "assistant", content: { answer: run.answer, ai_run_id: runId, state: run.state }, created_at: ctx.nowIso() },
            ai_run: { id: runId, state: run.state, model_id: run.model_id, prompt_version: run.prompt_version, tool_schema_version: run.tool_schema_version, tool_calls: run.tool_calls, validation: run.validation },
            mutated: false
          },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // ---------- Báo cáo ----------
  app.get("/api/v1/reports", async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx.has("report.create") && !ctx.has("report.export")) ctx.require("report.create");
    const rows = await ctx.q<any>("SELECT r.*, u.name AS requester_name, EXISTS (SELECT 1 FROM storage_objects s WHERE s.key = r.storage_key) AS has_file FROM report_jobs r LEFT JOIN users u ON u.id = r.requester_id ORDER BY r.created_at DESC, r.id");
    return sendOk(reply, { items: rows.map(reportItem), can_create: ctx.has("report.create"), can_export: ctx.has("report.export"), can_pii: ctx.has("pii.export"), scopes: Object.entries(SCOPE_LABEL).map(([key, label]) => ({ key, label })), signed_url_ttl_s: SIGNED_URL_TTL_S }, await ctx.meta());
  });

  app.post("/api/v1/reports", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.create");
    return withIdempotency(req, reply, "POST /reports", async () => {
      const b = z.object({ title: z.string().trim().min(3, "Tên báo cáo tối thiểu 3 ký tự").max(160), format: z.enum(["csv", "html"]), scope: zScope.default({ kind: "overview" }), include_pii: z.boolean().default(false), schedule: z.string().trim().max(80).nullable().optional() }).parse(req.body ?? {});
      const allowPii = b.include_pii && ctx.has("pii.export");
      const redacted = b.include_pii && !allowPii;
      const content = await buildReportContent(ctx, b.title, b.scope, b.format, allowPii);
      const id = newId("rpt");
      const key = `${ctx.tenant.id}/reports/${id}.${b.format}`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO storage_objects (key, tenant_id, mime, content, created_at) VALUES ($1,$2,$3,$4,$5)", [key, ctx.tenant.id, content.mime, Buffer.from(content.text, "utf8"), ctx.nowIso()]);
        await q.query("INSERT INTO report_jobs (id, tenant_id, title, scope, format, snapshot_id, requester_id, schedule, include_pii, state, storage_key, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ready',$10,$11,$11)", [id, ctx.tenant.id, b.title, JSON.stringify({ ...b.scope, period: resolvePeriod(ctx, b.scope.period).key, pii_redacted: redacted }), b.format, content.snapshot_id, ctx.user.id, b.schedule ?? null, allowPii, key, ctx.nowIso()]);
        await audit(q, ctx, { action: "report.created", object_type: "report_job", object_id: id, summary: `Tạo báo cáo "${b.title}" (${b.format}, ${SCOPE_LABEL[b.scope.kind]}, ${content.rows} dòng)${redacted ? "; PII đã che do thiếu quyền pii.export" : allowPii ? "; có PII" : ""}` });
      });
      return { status: 201, body: { data: { id, state: "ready", format: b.format, include_pii: allowPii, pii_redacted: redacted, rows: content.rows, snapshot_id: content.snapshot_id, warnings: redacted ? ["Bạn không có quyền xuất dữ liệu cá nhân (pii.export): thông tin cá nhân đã được che theo chính sách."] : [] }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.get("/api/v1/reports/:id/download-url", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.export");
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>("SELECT id, state FROM report_jobs WHERE id = $1", [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    if (r.state !== "ready") throw new DomainError("CONFLICT", "Báo cáo chưa sẵn sàng");
    const exp = Math.floor(ctx.now().getTime() / 1000) + SIGNED_URL_TTL_S;
    const sig = signDownload(deps.config.signedUrlSecret, ctx.tenant.id, id, ctx.user.id, exp);
    return sendOk(reply, { url: `/api/v1/reports/${encodeURIComponent(id)}/download?exp=${exp}&sig=${sig}`, expires_at: new Date(exp * 1000).toISOString(), ttl_s: SIGNED_URL_TTL_S }, await ctx.meta());
  });

  // Tải: vẫn kiểm phiên + tenant (hook), quyền, chữ ký gắn tenant + user, hạn 10 phút (T03)
  app.get("/api/v1/reports/:id/download", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.export");
    const { id } = req.params as { id: string };
    const q = z.object({ exp: z.coerce.number().int().positive(), sig: z.string().min(10).max(200) }).safeParse(req.query ?? {});
    if (!q.success) throw new DomainError("TENANT_FORBIDDEN", "Liên kết tải không hợp lệ. Tạo liên kết mới từ màn Trợ lý AI và báo cáo.", { details: { reason: "missing_signature" } });
    const expected = signDownload(deps.config.signedUrlSecret, ctx.tenant.id, id, ctx.user.id, q.data.exp);
    if (!safeEqual(q.data.sig, expected)) throw new DomainError("TENANT_FORBIDDEN", "Liên kết tải không hợp lệ hoặc không dành cho phiên này. Tạo liên kết mới.", { details: { reason: "bad_signature" } });
    if (q.data.exp * 1000 <= ctx.now().getTime()) throw new DomainError("TENANT_FORBIDDEN", "Liên kết tải đã hết hạn. Đăng nhập và tạo liên kết mới.", { details: { reason: "expired" } });
    const r = (await ctx.q<any>("SELECT * FROM report_jobs WHERE id = $1", [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    const obj = r.storage_key ? (await ctx.q<any>("SELECT mime, content FROM storage_objects WHERE key = $1", [r.storage_key]))[0] : null;
    let body: Buffer;
    let mime: string;
    if (obj) {
      body = Buffer.from(obj.content);
      mime = obj.mime;
    } else {
      // Báo cáo định kỳ chưa có file: sinh lại từ snapshot hiện hành, không kèm PII
      const sc = zScope.safeParse({ kind: r.scope?.kind ?? "overview", period: /^\d{4}-\d{2}$/.test(String(r.scope?.period ?? "")) ? r.scope.period : undefined });
      const c = await buildReportContent(ctx, r.title, sc.success ? sc.data : { kind: "overview" }, r.format === "csv" ? "csv" : "html", false);
      body = Buffer.from(c.text, "utf8");
      mime = c.mime;
    }
    await ctx.tx((tq) => audit(tq, ctx, { action: "report.downloaded", object_type: "report_job", object_id: id, summary: `Tải báo cáo "${r.title}"` }));
    const ext = r.format === "csv" ? "csv" : "html";
    reply.header("content-type", mime).header("content-disposition", `attachment; filename="${id}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${r.title}.${ext}`)}`).header("x-content-type-options", "nosniff");
    return reply.send(body);
  });
}
