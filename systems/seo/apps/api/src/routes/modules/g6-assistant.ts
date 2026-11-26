/**
 * S40 Trợ lý CEO và báo cáo di động. Câu trả lời là số tính bằng code từ lib/metrics kèm trích dẫn nguồn + ngày dữ liệu;
 * câu hỏi ngoài dữ liệu (đối thủ, hứa TOP, dự báo chắc chắn) → abstain rõ ràng (AC-S40-01). Việc chờ duyệt chỉ mở chứng cứ,
 * không có nút duyệt mù. Báo cáo: report run 202 + job có evidence; lịch gửi cần người nhận được duyệt bởi người có quyền,
 * gửi email thật chưa hỗ trợ nên chỉ lưu cấu hình.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { comparePeriods, newId, ratio } from "@taki/domain";
import { formatNumber, formatPercent, formatSignedPercent, formatMoneyShort } from "@taki/domain/format";
import type { Ctx, SiteInfo } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { DEFINITION_VERSION, attributed, crmCohort, ga4Organic, gscTotals, periodFor } from "../../lib/metrics";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { addDays, recipientsHash, recordInlineJob, userNames } from "./g6-common";

interface Fact { key: string; label: string; value: number | string | null; display: string; source: string; data_through: string | null; snapshot_id: string | null; definition?: string }
interface Answer { text: string; facts: Fact[]; citations: { source: string; snapshot_id: string | null; data_through: string | null }[]; hypotheses: string[]; abstain_reason?: string; intent: string; items?: { title: string; detail: string; evidence: string[]; href: string | null }[] }

const OUT_OF_SCOPE: { re: RegExp; reason: string }[] = [
  { re: /đối thủ|competitor|của công ty khác|bên kia/i, reason: "Hệ thống không có dữ liệu doanh thu hay số liệu nội bộ của đối thủ; không ước đoán" },
  { re: /top\s*1|lên top|hạng 1|vị trí số 1|đứng đầu google/i, reason: "Không cam kết hay dự đoán thứ hạng/TOP; thứ hạng phụ thuộc công cụ tìm kiếm" },
  { re: /bao giờ|khi nào|chắc chắn|cam kết|đảm bảo|dự đoán|dự báo/i, reason: "Không có mô hình dự báo được duyệt cho câu hỏi này; không đưa cam kết về kết quả tương lai" },
  { re: /lợi nhuận|roi\b|lãi ròng/i, reason: "Chưa đủ dữ liệu giá vốn (COGS) để tính lợi nhuận/ROI; chỉ có doanh thu phân bổ / chi phí" }
];

const INTENTS: { key: string; re: RegExp }[] = [
  { key: "gsc_clicks", re: /click|lượt nhấp|nhấp chuột/i },
  { key: "gsc_impressions", re: /impression|lượt hiển thị|hiển thị/i },
  { key: "gsc_ctr", re: /\bctr\b|tỷ lệ nhấp|tỉ lệ nhấp/i },
  { key: "organic_sessions", re: /phiên|session|traffic|lưu lượng/i },
  { key: "qualified_leads", re: /lead|khách tiềm năng|khách hàng tiềm năng/i },
  { key: "orders", re: /đơn hàng|(^|\s)đơn(\s|$|\?)|order/i },
  { key: "attributed_revenue", re: /doanh thu|revenue/i },
  { key: "open_alerts", re: /cảnh báo|sự cố|alert/i },
  { key: "pending_approvals", re: /duyệt|phê duyệt|chờ ký|chờ tôi/i },
  { key: "priorities", re: /ưu tiên|nên làm gì|cần làm gì|tập trung/i }
];

async function snapshotFor(ctx: Ctx, siteId: string) {
  return (await ctx.q<{ id: string; data_through: string | null; created_at: Date }>("SELECT id, data_through::text AS data_through, created_at FROM metric_snapshots WHERE site_id = $1 AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 1", [siteId]))[0] ?? null;
}

async function pendingApprovals(ctx: Ctx, projectId: string) {
  const out: { type: string; id: string; title: string; summary: string; risk: string | null; created_at: string | null; href: string; evidence: string[] }[] = [];
  if (ctx.has("publish.read")) {
    const cs = await ctx.q<{ id: string; title: string; risk: string; created_at: Date; scope_urls: string[]; preflight: { checks?: { status: string }[] } | null; operation: string }>("SELECT id, title, risk, created_at, scope_urls, preflight, operation FROM changesets WHERE project_id = $1 AND status = 'awaiting_approval' ORDER BY created_at DESC", [projectId]);
    for (const c of cs) {
      const checks = c.preflight?.checks ?? [];
      out.push({ type: "changeset", id: c.id, title: c.title, summary: `${c.operation}, ${Array.isArray(c.scope_urls) ? c.scope_urls.length : 0} URL, preflight ${checks.filter((x) => x.status === "pass").length}/${checks.length} đạt`, risk: c.risk, created_at: iso(c.created_at), href: `/publishing/${c.id}`, evidence: ["Diff nội dung", "Preflight", "Phạm vi URL"] });
    }
  }
  if (ctx.has("goal.read")) {
    const g = await ctx.q<{ id: string; label: string; target: string; unit: string; created_at: Date }>("SELECT id, label, target::text AS target, unit, created_at FROM goals WHERE project_id = $1 AND status = 'pending_approval' ORDER BY created_at DESC", [projectId]);
    for (const x of g) out.push({ type: "goal", id: x.id, title: x.label, summary: `Mục tiêu ${x.target} ${x.unit}`, risk: null, created_at: iso(x.created_at), href: `/goals?id=${x.id}`, evidence: ["Baseline", "Giả định"] });
  }
  if (ctx.has("policy.read")) {
    const pl = await ctx.q<{ id: string; name: string; state: string; proposed_by_type: string; updated_at: Date }>("SELECT id, name, state, proposed_by_type, updated_at FROM automation_policies WHERE project_id = $1 AND state IN ('draft','pending_activation') ORDER BY updated_at DESC", [projectId]);
    for (const x of pl) out.push({ type: "policy", id: x.id, title: x.name, summary: `${x.state === "draft" ? "Chờ duyệt" : "Chờ kích hoạt"}${x.proposed_by_type === "agent" ? ", do agent đề xuất: kiểm tra vi phạm tự nâng quyền" : ""}`, risk: null, created_at: iso(x.updated_at), href: `/policies?id=${x.id}`, evidence: ["Khác biệt so với bản đang hiệu lực", "Mô phỏng"] });
  }
  if (ctx.has("experiment.read")) {
    const ls = await ctx.q<{ id: string; title: string; updated_at: Date }>("SELECT id, title, updated_at FROM lessons WHERE project_id = $1 AND state = 'reviewed' ORDER BY updated_at DESC", [projectId]);
    for (const x of ls) out.push({ type: "lesson", id: x.id, title: x.title, summary: "Bài học đã xem xét, chờ phê duyệt phạm vi", risk: null, created_at: iso(x.updated_at), href: `/experiments?lesson=${x.id}`, evidence: ["Bằng chứng thử nghiệm", "Phạm vi áp dụng"] });
  }
  return out;
}

/** Trả lời bằng số tính từ code. Không có intent phù hợp hoặc ngoài dữ liệu → abstain. */
export async function answerQuestion(ctx: Ctx, site: SiteInfo, question: string): Promise<{ status: "answered" | "abstained"; answer: Answer }> {
  const p = ctx.requireProject();
  const out = OUT_OF_SCOPE.find((o) => o.re.test(question));
  if (out) return { status: "abstained", answer: { text: `Không có dữ liệu để trả lời câu hỏi này. ${out.reason}.`, facts: [], citations: [], hypotheses: [], abstain_reason: out.reason, intent: "out_of_scope" } };
  const intents = INTENTS.filter((i) => i.re.test(question)).map((i) => i.key);
  if (!intents.length) return { status: "abstained", answer: { text: "Chưa có dữ liệu phù hợp với câu hỏi trong phạm vi đã kết nối. Hãy hỏi về clicks, impressions, CTR, phiên organic, lead đủ chuẩn, đơn, doanh thu phân bổ, cảnh báo, việc chờ duyệt hoặc ưu tiên tuần này.", facts: [], citations: [], hypotheses: [], abstain_reason: "Không khớp chỉ số nào trong từ điển", intent: "unknown" } };
  const period = periodFor(undefined);
  const snap = await snapshotFor(ctx, site.id);
  const facts: Fact[] = [];
  const lines: string[] = [];
  const items: Answer["items"] = [];
  const denied: string[] = [];
  const range = `${period.start.split("-").reverse().join("/")} đến ${period.end.split("-").reverse().join("/")}`;
  const needGsc = intents.some((i) => ["gsc_clicks", "gsc_impressions", "gsc_ctr"].includes(i));
  const gsc = needGsc ? await gscTotals(ctx, site, period) : null;
  if (gsc && !gsc.available) lines.push("Chưa có dữ liệu Search Console cho website này.");
  if (gsc?.available) {
    const src = `GSC ${gsc.property_id}`;
    if (intents.includes("gsc_clicks")) {
      facts.push({ key: "gsc_clicks", label: "Clicks GSC", value: gsc.clicks, display: formatNumber(gsc.clicks), source: src, data_through: gsc.freshness.data_through, snapshot_id: snap?.id ?? null, definition: "Tổng clicks của property trong kỳ" });
      lines.push(`Clicks GSC ${range}: ${formatNumber(gsc.clicks)}${gsc.change.clicks.change === null ? ` (${gsc.change.clicks.reason_null})` : `, ${formatSignedPercent(gsc.change.clicks.change)} so với kỳ trước cùng số ngày`}.`);
    }
    if (intents.includes("gsc_impressions")) {
      facts.push({ key: "gsc_impressions", label: "Impressions GSC", value: gsc.impressions, display: formatNumber(gsc.impressions), source: src, data_through: gsc.freshness.data_through, snapshot_id: snap?.id ?? null });
      lines.push(`Impressions GSC ${range}: ${formatNumber(gsc.impressions)}.`);
    }
    if (intents.includes("gsc_ctr")) {
      facts.push({ key: "gsc_ctr", label: "CTR GSC", value: gsc.ctr.value, display: formatPercent(gsc.ctr.value, 2), source: src, data_through: gsc.freshness.data_through, snapshot_id: snap?.id ?? null, definition: "Tổng clicks / tổng impressions cùng phạm vi" });
      lines.push(`CTR GSC: ${formatPercent(gsc.ctr.value, 2)} (= ${formatNumber(gsc.clicks)} / ${formatNumber(gsc.impressions)}).`);
    }
  }
  if (intents.includes("organic_sessions")) {
    const ga4 = await ga4Organic(ctx, site, period);
    if (ga4.available) {
      facts.push({ key: "organic_sessions", label: "Phiên organic GA4", value: ga4.sessions, display: formatNumber(ga4.sessions), source: "GA4 Data API", data_through: ga4.freshness.data_through, snapshot_id: snap?.id ?? null, definition: `Session channel Organic Search (${ga4.definition_version})` });
      lines.push(`Phiên organic GA4 ${range}: ${formatNumber(ga4.sessions)} (nguồn khác GSC, không cộng hay chia chéo).`);
    } else lines.push("Chưa có dữ liệu GA4 cho website này.");
  }
  if (intents.includes("qualified_leads") || intents.includes("orders")) {
    const crm = await crmCohort(ctx, p.id, period.start.slice(0, 7));
    if (intents.includes("qualified_leads")) {
      facts.push({ key: "qualified_leads", label: "Lead đủ chuẩn (CRM)", value: crm.qualified_leads, display: formatNumber(crm.qualified_leads), source: "CRM nội bộ", data_through: period.end, snapshot_id: null, definition: `Lead đủ chuẩn / lead hợp lệ organic cohort ${crm.cohort_month}` });
      lines.push(`Lead đủ chuẩn organic cohort ${crm.cohort_month}: ${formatNumber(crm.qualified_leads)} / ${formatNumber(crm.valid_leads)} lead hợp lệ (${formatPercent(crm.qualified_rate.value)}).`);
    }
    if (intents.includes("orders")) {
      facts.push({ key: "confirmed_orders", label: "Đơn xác nhận (CRM)", value: crm.confirmed_orders, display: formatNumber(crm.confirmed_orders), source: "CRM nội bộ", data_through: period.end, snapshot_id: null, definition: crm.close_rate_unit });
      lines.push(`Đơn xác nhận cùng cohort: ${formatNumber(crm.confirmed_orders)}; tỷ lệ chốt ${formatPercent(crm.close_rate.value)} = ${crm.close_rate_unit}; ${crm.refunded_orders} đơn hoàn tiền đã loại.`);
    }
  }
  if (intents.includes("attributed_revenue")) {
    if (!ctx.has("revenue.read")) denied.push("doanh thu (cần quyền revenue.read)");
    else {
      const rev = await attributed(ctx, p.id, period);
      const vnd = rev.by_currency.VND ?? null;
      facts.push({ key: "attributed_revenue", label: "Doanh thu phân bổ SEO (VND)", value: vnd, display: vnd ? formatMoneyShort(vnd) : "N/A", source: `CRM + attribution ${rev.model_version}`, data_through: period.end, snapshot_id: null, definition: "Doanh thu thuần × credit organic theo mô hình; không phải doanh thu gia tăng" });
      lines.push(`Doanh thu phân bổ cho SEO ${range}: ${vnd ? formatMoneyShort(vnd) : "N/A"} VND theo mô hình ${rev.model_version}${rev.conflicts.length ? `; ${rev.conflicts.length} đơn có credit xung đột đã bị loại` : ""}. Đây là doanh thu theo mô hình phân bổ, không phải doanh thu gia tăng hay lợi nhuận.`);
    }
  }
  if (intents.includes("open_alerts")) {
    const a = await ctx.q<{ severity: string; n: number }>("SELECT severity, count(*)::int AS n FROM alerts WHERE project_id = $1 AND status = 'open' GROUP BY severity", [p.id]);
    const total = a.reduce((x, r) => x + r.n, 0);
    facts.push({ key: "open_alerts", label: "Cảnh báo đang mở", value: total, display: formatNumber(total), source: "Hệ thống cảnh báo", data_through: ctx.nowIso().slice(0, 10), snapshot_id: null });
    lines.push(`Cảnh báo đang mở: ${total}${a.length ? ` (${a.map((r) => `${r.n} mức ${r.severity}`).join(", ")})` : ""}.`);
  }
  if (intents.includes("pending_approvals")) {
    const pend = await pendingApprovals(ctx, p.id);
    facts.push({ key: "pending_approvals", label: "Việc chờ duyệt", value: pend.length, display: formatNumber(pend.length), source: "Changeset, KPI, policy, bài học", data_through: ctx.nowIso().slice(0, 10), snapshot_id: null });
    lines.push(`Có ${pend.length} việc chờ duyệt trong phạm vi quyền của bạn. Mở chứng cứ từng việc trước khi quyết định.`);
    for (const x of pend.slice(0, 5)) items.push({ title: x.title, detail: x.summary, evidence: x.evidence, href: x.href });
  }
  if (intents.includes("priorities")) {
    const opps = await ctx.q<{ id: string; title: string; explanation: string; score: number | null; confidence: string; evidence: { snapshot_id: string }[] }>("SELECT id, title, explanation, score::float8 AS score, confidence, evidence FROM opportunities WHERE site_id = $1 AND status = 'open' ORDER BY score DESC NULLS LAST, id LIMIT 3", [site.id]);
    opps.forEach((o, i) => items.push({ title: `${i + 1}. ${o.title}`, detail: `${o.explanation} Điểm ưu tiên ${o.score === null ? "N/A" : o.score.toFixed(2).replace(".", ",")}, độ tin cậy ${o.confidence}.`, evidence: [o.id, ...(o.evidence ?? []).map((e) => e.snapshot_id)], href: `/opportunities?id=${o.id}` }));
    facts.push({ key: "priorities", label: "Cơ hội ưu tiên đang mở", value: opps.length, display: formatNumber(opps.length), source: "Bảng cơ hội (mô hình prio_v1)", data_through: snap?.data_through ?? null, snapshot_id: snap?.id ?? null, definition: "Xếp theo điểm ưu tiên, không phải xác suất lên TOP" });
    lines.push(opps.length ? `Ưu tiên tuần này theo điểm ưu tiên (không phải xác suất lên TOP): ${opps.map((o) => o.title).join("; ")}.` : "Chưa có cơ hội đang mở.");
  }
  if (denied.length) lines.push(`Không hiển thị ${denied.join(", ")}.`);
  if (!facts.length) return { status: "abstained", answer: { text: `${lines.join(" ")} Không có số liệu trong phạm vi quyền của bạn để trả lời.`.trim(), facts: [], citations: [], hypotheses: [], abstain_reason: denied.length ? "Thiếu quyền xem dữ liệu" : "Không có dữ liệu", intent: intents.join(",") } };
  const citations = [...new Map(facts.map((f) => [`${f.source}|${f.data_through}`, { source: f.source, snapshot_id: f.snapshot_id, data_through: f.data_through }])).values()];
  return { status: "answered", answer: { text: lines.join(" "), facts, citations, hypotheses: [], intent: intents.join(","), items } };
}

async function weeklyReport(ctx: Ctx, site: SiteInfo, end: string) {
  const p = ctx.requireProject();
  const start = addDays(end, -6);
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -6);
  const period = periodFor(undefined);
  const gsc = await gscTotals(ctx, site, period);
  const sums = async (a: string, b: string) => {
    if (!gsc.available) return { c: null as number | null, i: null as number | null, d: 0 };
    const r = (await ctx.q<{ c: number; i: number; d: number }>("SELECT coalesce(sum(clicks),0)::int AS c, coalesce(sum(impressions),0)::int AS i, count(DISTINCT date)::int AS d FROM gsc_facts WHERE site_id = $1 AND property_id = $2 AND aggregation_type = 'property' AND date BETWEEN $3 AND $4", [site.id, gsc.property_id, a, b]))[0];
    return { c: r?.c ?? 0, i: r?.i ?? 0, d: r?.d ?? 0 };
  };
  const leads = async (a: string, b: string) => (await ctx.q<{ q: number }>("SELECT count(*) FILTER (WHERE status = 'qualified')::int AS q FROM crm_leads WHERE project_id = $1 AND source_channel = 'organic_search' AND created_date BETWEEN $2 AND $3", [p.id, a, b]))[0]?.q ?? 0;
  const [cur, prev, lq, lp] = await Promise.all([sums(start, end), sums(prevStart, prevEnd), leads(start, end), leads(prevStart, prevEnd)]);
  const snap = await snapshotFor(ctx, site.id);
  const src = gsc.available ? `GSC ${gsc.property_id}` : "GSC (chưa kết nối)";
  const opps = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM opportunities WHERE site_id = $1 AND status = 'open' ORDER BY score DESC NULLS LAST, id LIMIT 2", [site.id]);
  const incidents = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM incidents WHERE project_id = $1 AND status <> 'resolved' ORDER BY opened_at DESC LIMIT 2", [p.id]);
  const alerts = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM alerts WHERE project_id = $1 AND status = 'open'", [p.id]);
  const change = (a: number | null, b: number | null, da: number, db: number) => (a === null || b === null ? { change: null, reason_null: "Chưa có dữ liệu" } : comparePeriods({ value: a, completeDays: da, days: 7 }, { value: b, completeDays: db, days: 7 }));
  const content = {
    title: `Báo cáo SEO tuần ${start.slice(8, 10)}/${start.slice(5, 7)} đến ${end.slice(8, 10)}/${end.slice(5, 7)}/${end.slice(0, 4)}`,
    period: { start, end, previous: { start: prevStart, end: prevEnd } },
    metrics: [
      { key: "gsc_clicks", label: "Clicks GSC", value: cur.c, previous: prev.c, change: change(cur.c, prev.c, cur.d, prev.d), source: src, data_through: gsc.available ? gsc.freshness.data_through : null, snapshot_id: snap?.id ?? null },
      { key: "gsc_impressions", label: "Impressions GSC", value: cur.i, previous: prev.i, change: change(cur.i, prev.i, cur.d, prev.d), source: src, data_through: gsc.available ? gsc.freshness.data_through : null, snapshot_id: snap?.id ?? null },
      { key: "gsc_ctr", label: "CTR GSC", value: cur.c !== null && cur.i ? ratio(cur.c, cur.i).value : null, previous: prev.c !== null && prev.i ? ratio(prev.c, prev.i).value : null, source: src, data_through: gsc.available ? gsc.freshness.data_through : null, snapshot_id: snap?.id ?? null },
      { key: "qualified_leads", label: "Lead đủ chuẩn (CRM, theo ngày tạo lead)", value: lq, previous: lp, change: change(lq, lp, 7, 7), source: "CRM nội bộ", data_through: end, snapshot_id: null },
      { key: "open_alerts", label: "Cảnh báo đang mở", value: alerts[0]?.n ?? 0, previous: null, source: "Hệ thống cảnh báo", data_through: ctx.nowIso().slice(0, 10), snapshot_id: null }
    ],
    highlights: [
      ...opps.map((o) => ({ kind: "fact", text: `Cơ hội ưu tiên đang mở: ${o.title}`, evidence: [o.id] })),
      ...incidents.map((i) => ({ kind: "fact", text: `Sự cố chưa đóng: ${i.title}`, evidence: [i.id] }))
    ],
    notes: ["Số liệu tính bằng code từ dữ liệu nguồn; nguồn khác nhau không nối thành một funnel.", "Báo cáo không cam kết thứ hạng hay doanh thu.", cur.d < 7 ? `Tuần hiện tại chỉ có ${cur.d}/7 ngày dữ liệu: không kết luận tụt` : ""].filter(Boolean)
  };
  const evidence = [
    ...(snap ? [{ type: "metric_snapshot", id: snap.id, data_through: snap.data_through }] : []),
    ...opps.map((o) => ({ type: "opportunity", id: o.id })),
    ...incidents.map((i) => ({ type: "incident", id: i.id }))
  ];
  return { content, evidence, start, end };
}

const zSchedule = z.strictObject({
  id: z.string().min(1).max(80).optional(),
  expected_version: z.number().int().min(0).optional(),
  name: z.string().trim().min(3).max(200),
  kind: z.enum(["weekly_seo", "leads_crm", "technical"]),
  metrics: z.array(z.string().min(2).max(60)).min(1).max(20),
  site_id: z.string().min(1),
  recipients: z.array(z.string().trim().toLowerCase().email("Email người nhận không hợp lệ")).min(1, "Cần ít nhất một người nhận").max(20),
  schedule_cron: z.string().trim().regex(/^(\S+\s+){4}\S+$/, "Cron 5 trường, ví dụ 0 8 * * 1"),
  timezone: z.string().min(3).max(64)
});

function canApproveRecipients(ctx: Ctx) {
  return ctx.roles.includes("owner") || ctx.has("member.manage");
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/assistant/home", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("assistant.use");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const period = periodFor(undefined);
    const [gsc, ga4, crm] = await Promise.all([gscTotals(ctx, site, period), ga4Organic(ctx, site, period), crmCohort(ctx, p.id, period.start.slice(0, 7))]);
    const rev = ctx.has("revenue.read") ? await attributed(ctx, p.id, period) : null;
    const alerts = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM alerts WHERE project_id = $1 AND status = 'open'", [p.id]))[0]?.n ?? 0;
    const snap = await snapshotFor(ctx, site.id);
    const approvals = await pendingApprovals(ctx, p.id);
    const runs = await ctx.q<{ id: string; definition_id: string | null; kind: string; status: string; content: { title?: string } | null; created_by: string; created_at: Date; finished_at: Date | null; period_start: string | null; period_end: string | null; job_id: string | null }>("SELECT id, definition_id, kind, status, content, created_by, created_at, finished_at, period_start::text AS period_start, period_end::text AS period_end, job_id FROM report_runs WHERE project_id = $1 ORDER BY created_at DESC LIMIT 8", [p.id]);
    const defs = await ctx.q<{ id: string; name: string; kind: string | null; recipients: string[]; recipients_approved_by: string | null; recipients_approved_hash: string | null; recipients_approved_at: Date | null; schedule_cron: string | null; timezone: string; status: string; created_by: string; version: number; metric_scope: Record<string, unknown> }>("SELECT id, name, kind, recipients, recipients_approved_by, recipients_approved_hash, recipients_approved_at, schedule_cron, timezone, status, created_by, version, metric_scope FROM report_definitions WHERE project_id = $1 ORDER BY created_at", [p.id]);
    const history = await ctx.q<{ id: string; question: string; answer: Answer; status: string; created_at: Date }>("SELECT id, question, answer, status, created_at FROM assistant_queries WHERE project_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 10", [p.id, ctx.user.id]);
    const names = await userNames(ctx, [...defs.flatMap((d) => [d.recipients_approved_by, d.created_by]), ...runs.map((r) => r.created_by)]);
    const canReport = ctx.has("report.manage");
    return sendOk(reply, {
      site: { id: site.id, domain: site.domain },
      period: { start: period.start, end: period.end },
      snapshot: snap ? { id: snap.id, data_through: snap.data_through, created_at: iso(snap.created_at) } : null,
      kpis: {
        clicks: gsc.available ? { value: gsc.clicks, change: gsc.change.clicks.change, reason_null: gsc.change.clicks.reason_null, source: `GSC ${gsc.property_id}`, data_through: gsc.freshness.data_through } : null,
        impressions: gsc.available ? { value: gsc.impressions, change: gsc.change.impressions.change, reason_null: gsc.change.impressions.reason_null, source: `GSC ${gsc.property_id}`, data_through: gsc.freshness.data_through } : null,
        ctr: gsc.available ? { value: gsc.ctr.value, source: "GSC", data_through: gsc.freshness.data_through } : null,
        sessions: ga4.available ? { value: ga4.sessions, change: ga4.change.change, source: "GA4", data_through: ga4.freshness.data_through } : null,
        qualified_leads: { value: crm.qualified_leads, valid: crm.valid_leads, rate: crm.qualified_rate.value, source: "CRM", cohort: crm.cohort_month },
        attributed_revenue: rev ? { by_currency: rev.by_currency, model_version: rev.model_version, source: "CRM + attribution" } : null,
        open_alerts: alerts
      },
      approvals,
      reports: runs.map((r) => ({ id: r.id, definition_id: r.definition_id, kind: r.kind, status: r.status, title: r.content?.title ?? r.kind, created_by_name: names[r.created_by] ?? r.created_by, created_at: iso(r.created_at), finished_at: iso(r.finished_at), period_start: r.period_start, period_end: r.period_end, job_id: r.job_id })),
      schedules: defs.map((d) => {
        const approved = Boolean(d.recipients_approved_hash) && d.recipients_approved_hash === recipientsHash(d.recipients);
        return { id: d.id, name: d.name, kind: d.kind, schedule_cron: d.schedule_cron, timezone: d.timezone, status: d.status, version: d.version, metric_scope: d.metric_scope, recipients: canReport ? d.recipients : null, recipients_count: d.recipients.length, recipients_approved: approved, recipients_approved_by_name: d.recipients_approved_by ? names[d.recipients_approved_by] : null, recipients_approved_at: iso(d.recipients_approved_at), created_by: d.created_by, created_by_name: names[d.created_by] ?? d.created_by, delivery: { email: "not_supported", reason: "Gửi email thật chưa hỗ trợ trong bản này: chỉ lưu cấu hình lịch và người nhận" } };
      }),
      history: history.map((h) => ({ ...h, created_at: iso(h.created_at) })),
      can: { ask: true, report: canReport, approve_recipients: canApproveRecipients(ctx), revenue: ctx.has("revenue.read") }
    }, ctx.meta({ site_id: site.id, data_through: gsc.available ? gsc.freshness.data_through : null, freshness: gsc.available ? gsc.freshness.freshness : "unknown", definition_version: DEFINITION_VERSION }));
  });

  app.post("/api/v1/assistant/queries", async (req, reply) =>
    withIdempotency(req, reply, "POST /assistant/queries", async () => {
      const ctx = req.ctx;
      ctx.require("assistant.use");
      const p = ctx.requireProject();
      const body = z.strictObject({ question: z.string().trim().min(3, "Câu hỏi quá ngắn").max(500), site_id: z.string().min(1).optional() }).parse(req.body ?? {});
      const site = body.site_id ? await ctx.site(body.site_id) : await ctx.pickSite(null);
      const { status, answer } = await answerQuestion(ctx, site, body.question);
      const id = newId("aq");
      await ctx.q("INSERT INTO assistant_queries (id, tenant_id, project_id, user_id, question, answer, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [id, ctx.tenant.id, p.id, ctx.user.id, body.question, JSON.stringify(answer), status, ctx.nowIso()]);
      return { status: 201, body: { data: { id, status, question: body.question, answer, created_at: ctx.nowIso() }, meta: ctx.meta({ site_id: site.id, definition_version: DEFINITION_VERSION }) } };
    }, { required: true })
  );

  // ---------- Báo cáo ----------
  app.get("/api/v1/reports", async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx.has("report.manage")) ctx.require("assistant.use");
    const p = ctx.requireProject();
    const rows = await ctx.q<{ id: string; definition_id: string | null; kind: string; status: string; content: { title?: string } | null; created_at: Date; finished_at: Date | null; period_start: string | null; period_end: string | null }>("SELECT id, definition_id, kind, status, content, created_at, finished_at, period_start::text AS period_start, period_end::text AS period_end FROM report_runs WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50", [p.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, title: r.content?.title ?? r.kind, content: undefined, created_at: iso(r.created_at), finished_at: iso(r.finished_at) })), ctx.meta());
  });

  app.get("/api/v1/reports/:id", async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx.has("report.manage")) ctx.require("assistant.use");
    const p = ctx.requireProject();
    const r = (await ctx.q<{ id: string; definition_id: string | null; kind: string; status: string; content: unknown; evidence: unknown; created_by: string; created_at: Date; finished_at: Date | null; period_start: string | null; period_end: string | null; job_id: string | null }>("SELECT id, definition_id, kind, status, content, evidence, created_by, created_at, finished_at, period_start::text AS period_start, period_end::text AS period_end, job_id FROM report_runs WHERE id = $1 AND project_id = $2", [(req.params as { id: string }).id, p.id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    const names = await userNames(ctx, [r.created_by]);
    return sendOk(reply, { ...r, created_by_name: names[r.created_by] ?? r.created_by, created_at: iso(r.created_at), finished_at: iso(r.finished_at), export: { pdf: "not_supported", reason: "Xuất PDF phía máy chủ chưa hỗ trợ; dùng chức năng In của trình duyệt" } }, ctx.meta());
  });

  app.post("/api/v1/reports", async (req, reply) =>
    withIdempotency(req, reply, "POST /reports", async () => {
      const ctx = req.ctx;
      ctx.require("report.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ kind: z.enum(["weekly_seo"]), definition_id: z.string().min(1).optional(), site_id: z.string().min(1).optional(), period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body ?? {});
      if (body.definition_id && !(await ctx.q("SELECT 1 FROM report_definitions WHERE id = $1 AND project_id = $2", [body.definition_id, p.id])).length) throw new DomainError("NOT_FOUND");
      const site = body.site_id ? await ctx.site(body.site_id) : await ctx.pickSite(null);
      const gsc = await gscTotals(ctx, site, periodFor(undefined));
      const end = body.period_end ?? (gsc.available ? gsc.freshness.data_through : null) ?? periodFor(undefined).end;
      if (end > ctx.nowIso().slice(0, 10)) throw new DomainError("VALIDATION_FAILED", "Ngày cuối kỳ không được ở tương lai", { fieldErrors: { period_end: "Ở tương lai" } });
      const rep = await weeklyReport(ctx, site, end);
      const id = newId("rpt");
      const job = await ctx.tx(async (q) => {
        const j = await recordInlineJob(q, ctx, { queue: "report", kind: "report.render", payload: { report_run_id: id, kind: body.kind }, dedupe_key: `report:${id}`, result: { report_run_id: id, metrics: rep.content.metrics.length } });
        await q.query("INSERT INTO report_runs (id, tenant_id, project_id, definition_id, kind, status, content, evidence, storage_ref, created_by, created_at, finished_at, job_id, period_start, period_end) VALUES ($1,$2,$3,$4,$5,'ready',$6,$7,NULL,$8,$9,$9,$10,$11,$12)", [id, ctx.tenant.id, p.id, body.definition_id ?? null, body.kind, JSON.stringify(rep.content), JSON.stringify(rep.evidence), ctx.user.id, ctx.nowIso(), j.id, rep.start, rep.end]);
        await ctx.audit(q, { action: "report.create", object_type: "report_run", object_id: id, summary: `Tạo ${rep.content.title} (${rep.evidence.length} bằng chứng)` });
        return j;
      });
      return { status: 202, body: { data: { report_run_id: id, job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "done", title: rep.content.title }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  // ---------- Lịch gửi báo cáo ----------
  app.get("/api/v1/report-schedules", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.manage");
    const p = ctx.requireProject();
    const defs = await ctx.q<{ id: string; name: string; kind: string | null; recipients: string[]; recipients_approved_hash: string | null; recipients_approved_by: string | null; schedule_cron: string | null; timezone: string; status: string; version: number; metric_scope: Record<string, unknown> }>("SELECT id, name, kind, recipients, recipients_approved_hash, recipients_approved_by, schedule_cron, timezone, status, version, metric_scope FROM report_definitions WHERE project_id = $1 ORDER BY created_at", [p.id]);
    return sendOk(reply, defs.map((d) => ({ ...d, recipients_approved: Boolean(d.recipients_approved_hash) && d.recipients_approved_hash === recipientsHash(d.recipients), delivery: { email: "not_supported" } })), ctx.meta());
  });

  app.post("/api/v1/report-schedules", async (req, reply) =>
    withIdempotency(req, reply, "POST /report-schedules", async () => {
      const ctx = req.ctx;
      ctx.require("report.manage");
      const p = ctx.requireProject();
      const body = zSchedule.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const recipients = [...new Set(body.recipients)];
      const scope = { site_id: site.id, metrics: body.metrics };
      if (body.id) {
        const d = (await ctx.q<{ id: string; version: number; recipients: string[]; recipients_approved_hash: string | null; status: string }>("SELECT id, version, recipients, recipients_approved_hash, status FROM report_definitions WHERE id = $1 AND project_id = $2", [body.id, p.id]))[0];
        if (!d) throw new DomainError("NOT_FOUND");
        assertVersion(d.version, body.expected_version, "Lịch báo cáo");
        const changed = recipientsHash(recipients) !== recipientsHash(d.recipients);
        const status = changed && d.status === "active" ? "paused" : d.status;
        await ctx.tx(async (q) => {
          await q.query("UPDATE report_definitions SET name = $2, kind = $3, metric_scope = $4, recipients = $5, schedule_cron = $6, timezone = $7, status = $8, recipients_approved_by = CASE WHEN $9 THEN NULL ELSE recipients_approved_by END, recipients_approved_hash = CASE WHEN $9 THEN NULL ELSE recipients_approved_hash END, recipients_approved_at = CASE WHEN $9 THEN NULL ELSE recipients_approved_at END, updated_at = $10, version = version + 1 WHERE id = $1", [d.id, body.name, body.kind, JSON.stringify(scope), recipients, body.schedule_cron, body.timezone, status, changed, ctx.nowIso()]);
          await ctx.audit(q, { action: "report_schedule.update", object_type: "report_definition", object_id: d.id, summary: `Cập nhật lịch "${body.name}"${changed ? ": người nhận thay đổi, cần duyệt lại" : ""}`, before: { recipients: d.recipients.length }, after: { recipients: recipients.length } });
        });
        return { status: 200, body: { data: { id: d.id, status, version: d.version + 1, recipients_approved: changed ? false : Boolean(d.recipients_approved_hash), note: changed ? "Người nhận thay đổi: duyệt lại trước khi kích hoạt" : null }, meta: ctx.meta() } };
      }
      const id = newId("rptdef");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO report_definitions (id, tenant_id, project_id, name, metric_scope, recipients, recipients_approved_by, schedule_cron, timezone, status, created_by, created_at, version, kind, updated_at) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,'draft',$9,$10,1,$11,$10)", [id, ctx.tenant.id, p.id, body.name, JSON.stringify(scope), recipients, body.schedule_cron, body.timezone, ctx.user.id, ctx.nowIso(), body.kind]);
        await ctx.audit(q, { action: "report_schedule.create", object_type: "report_definition", object_id: id, summary: `Tạo lịch báo cáo "${body.name}" (${recipients.length} người nhận, chờ duyệt người nhận)` });
      });
      return { status: 201, body: { data: { id, status: "draft", version: 1, recipients_approved: false, delivery: { email: "not_supported", reason: "Gửi email thật chưa hỗ trợ: chỉ lưu cấu hình" } }, meta: ctx.meta() } };
    }, { required: true })
  );

  for (const action of ["approve-recipients", "activate", "pause"] as const) {
    app.post(`/api/v1/report-schedules/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /report-schedules/:id/${action}`, async () => {
        const ctx = req.ctx;
        ctx.require("report.manage");
        if (action === "approve-recipients" && !canApproveRecipients(ctx)) throw new DomainError("FORBIDDEN_SCOPE", "Chỉ Owner hoặc quản trị thành viên được duyệt người nhận báo cáo");
        const p = ctx.requireProject();
        const body = z.strictObject({ expected_version: z.number().int().min(0) }).parse(req.body ?? {});
        const d = (await ctx.q<{ id: string; name: string; version: number; recipients: string[]; recipients_approved_hash: string | null; status: string }>("SELECT id, name, version, recipients, recipients_approved_hash, status FROM report_definitions WHERE id = $1 AND project_id = $2", [(req.params as { id: string }).id, p.id]))[0];
        if (!d) throw new DomainError("NOT_FOUND");
        assertVersion(d.version, body.expected_version, "Lịch báo cáo");
        const approved = Boolean(d.recipients_approved_hash) && d.recipients_approved_hash === recipientsHash(d.recipients);
        let status = d.status;
        if (action === "approve-recipients") {
          if (approved) throw new DomainError("CONFLICT", "Danh sách người nhận hiện tại đã được duyệt");
          await ctx.tx(async (q) => {
            await q.query("UPDATE report_definitions SET recipients_approved_by = $2, recipients_approved_hash = $3, recipients_approved_at = $4, updated_at = $4, version = version + 1 WHERE id = $1", [d.id, ctx.user.id, recipientsHash(d.recipients), ctx.nowIso()]);
            await ctx.audit(q, { action: "report_schedule.approve_recipients", object_type: "report_definition", object_id: d.id, summary: `Duyệt ${d.recipients.length} người nhận cho "${d.name}"` });
          });
        } else if (action === "activate") {
          if (!approved) throw new DomainError("POLICY_REJECTED", "Người nhận chưa được duyệt bởi người có quyền: không kích hoạt lịch gửi", { context: { recipients: d.recipients.length } });
          if (d.status === "active") throw new DomainError("CONFLICT", "Lịch đã kích hoạt");
          status = "active";
          await ctx.tx(async (q) => {
            await q.query("UPDATE report_definitions SET status = 'active', updated_at = $2, version = version + 1 WHERE id = $1", [d.id, ctx.nowIso()]);
            await ctx.audit(q, { action: "report_schedule.activate", object_type: "report_definition", object_id: d.id, summary: `Kích hoạt lịch "${d.name}" (lưu cấu hình; gửi email thật chưa hỗ trợ)` });
          });
        } else {
          if (d.status !== "active") throw new DomainError("CONFLICT", "Lịch không ở trạng thái kích hoạt");
          status = "paused";
          await ctx.tx(async (q) => {
            await q.query("UPDATE report_definitions SET status = 'paused', updated_at = $2, version = version + 1 WHERE id = $1", [d.id, ctx.nowIso()]);
            await ctx.audit(q, { action: "report_schedule.pause", object_type: "report_definition", object_id: d.id, summary: `Tạm dừng lịch "${d.name}"` });
          });
        }
        return { status: 200, body: { data: { id: d.id, status, version: d.version + 1, recipients_approved: action === "approve-recipients" ? true : approved, delivery: { email: "not_supported" } }, meta: ctx.meta() } };
      }, { required: true })
    );
  }
}
