"use client";
/**
 * S01 Tổng quan điều hành (docs/spec/ui/SEO_01.jpg). Số liệu từng nguồn đặt cạnh nhau, mỗi KPI có nguồn,
 * định nghĩa và ngày dữ liệu. Không nối GA4 → CRM thành funnel chuyển đổi giả: các cột là số độc lập.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bot, Download, Eye, MousePointerClick, Search, Sparkles, Users, Wallet } from "lucide-react";
import { Button, Card, EmptyState, LineChart, MetricCard, Notice, StatusBadge, StateBadge, Modal, KeyValue } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { useApi } from "@/lib/api";
import { money, number, percent, shortDate, dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Kpi { value: number | null; change?: { change: number | null; reason_null: string | null }; source: string; definition: string; data_through?: string | null; freshness?: string; property_note?: string }
interface Overview {
  period: { start: string; end: string; prevStart: string; prevEnd: string; timezone: string };
  site: { id: string; domain: string };
  kpis: {
    gsc_clicks: Kpi | null;
    gsc_impressions: Kpi | null;
    gsc_ctr: (RatioResult & { source: string; definition: string }) | null;
    gsc_position: { value: number | null; definition: string } | null;
    organic_sessions: Kpi | null;
    qualified_leads: { value: number; valid_leads: number; rate: RatioResult; source: string; definition: string; excluded: number };
    confirmed_orders: { value: number; rate: RatioResult; unit: string; refunded: number; source: string };
    attributed_revenue: { by_currency: Record<string, string>; model_version: string; note: string; conflicts: number; source: string } | null;
    seo_cost: { by_currency: Record<string, string>; note: string | null } | null;
    revenue_to_cost: { value: number | null; label: string; reason_null: string | null } | null;
    ai_sample: { run_id: string; surface: string; requested: number; eligible: number; errors: number; cited: number; rate: number | null; prompt_set_version: string; method_version: string; collected_at: string | null; definition: string } | null;
  };
  trend: { date: string; clicks: number; impressions: number }[];
  opportunities: { id: string; type: string; title: string; score: number | null; confidence: string; missing: string[]; explanation: string; target_url: string | null }[];
  alerts: { id: string; kind: string; severity: string; title: string; detail: string; link: string | null; last_seen: string }[];
  technical: Record<string, number>;
  pipeline: Record<string, number>;
  agent_runs: { id: string; agent_code: string; mission: string; status: string; created_at: string }[];
}

const OPP_TYPE: Record<string, string> = { technical_fix: "Kỹ thuật", refresh: "Làm mới", new_content: "Nội dung mới", ctr_improvement: "CTR", internal_links: "Liên kết", cannibalization_candidate: "Trùng intent", schema: "Schema", local: "Địa phương", consolidation: "Hợp nhất" };
const SEV_TONE: Record<string, "danger" | "warning" | "info" | "neutral"> = { critical: "danger", high: "danger", medium: "warning", low: "info", info: "neutral" };
const AGENT_NAME: Record<string, string> = { A01: "SEO Orchestrator", A02: "Industry Knowledge", A03: "Research & SERP", A04: "Strategy & Topic", A05: "Technical Auditor", A06: "Content Architect", A07: "Writer & Refresher", A08: "Editorial & Fact QA", A09: "Link & Schema", A10: "Publisher", A11: "Analyst & AI Visibility", A12: "Learning & Policy" };

function changeOf(k: Kpi | null): number | null | undefined {
  if (!k?.change) return undefined;
  return k.change.change;
}

export default function OverviewPage() {
  const router = useRouter();
  const { session, can } = useSession();
  const state = useApi<Overview>("/overview");
  const [breakdown, setBreakdown] = React.useState<{ title: string; items: { label: string; value: React.ReactNode }[] } | null>(null);
  const project = session?.current?.project?.name ?? "";
  return (
    <div className="space-y-5">
      <PageHeader
        title="Tổng quan điều hành"
        subtitle={`Tổng hợp hiệu quả SEO, lead và doanh thu của dự án ${project}. Mỗi số có nguồn và định nghĩa riêng.`}
        actions={
          <>
            <span className="inline-flex h-10 items-center rounded-md border border-border-strong bg-surface px-3 text-sm text-navy" title="Kỳ 28 ngày hoàn chỉnh gần nhất theo timezone doanh nghiệp">
              {state.data ? `${shortDate(state.data.period.start)}–${shortDate(state.data.period.end)}/${state.data.period.end.slice(0, 4)}` : "Kỳ 28 ngày"}
            </span>
            <a href={state.data ? `/api/v1/overview/export.csv?site_id=${state.data.site.id}` : undefined} aria-disabled={!can("report.manage")} onClick={(e) => { if (!can("report.manage")) e.preventDefault(); }}>
              <Button variant="primary" icon={<Download className="h-4 w-4" />} disabledReason={can("report.manage") ? null : "Cần quyền quản lý báo cáo để xuất dữ liệu"}>Xuất báo cáo</Button>
            </a>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          const k = d.kpis;
          const vnd = k.attributed_revenue?.by_currency.VND;
          return (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Clicks GSC" icon={<MousePointerClick className="h-5 w-5" />} value={k.gsc_clicks ? number(k.gsc_clicks.value) : "N/A"} change={changeOf(k.gsc_clicks)} tone={(changeOf(k.gsc_clicks) ?? 0) >= 0 ? "good" : "bad"} source={k.gsc_clicks?.source ?? "Chưa kết nối GSC"} definition={k.gsc_clicks ? { formula: k.gsc_clicks.definition, source: k.gsc_clicks.source, asOf: k.gsc_clicks.data_through, na: k.gsc_clicks.property_note } : undefined}
                  onClick={() => k.gsc_clicks && setBreakdown({ title: "Clicks GSC: phạm vi và định nghĩa", items: [{ label: "Nguồn", value: k.gsc_clicks.source }, { label: "Định nghĩa", value: k.gsc_clicks.definition }, { label: "Property", value: k.gsc_clicks.property_note ?? "" }, { label: "Dữ liệu tới", value: k.gsc_clicks.data_through ?? "N/A" }, { label: "So kỳ trước", value: k.gsc_clicks.change?.change === null ? k.gsc_clicks.change?.reason_null : percent(k.gsc_clicks.change?.change ?? null) }] })} />
                <MetricCard label="Impressions GSC" icon={<Eye className="h-5 w-5" />} value={k.gsc_impressions ? number(k.gsc_impressions.value) : "N/A"} change={changeOf(k.gsc_impressions)} tone="neutral" source={k.gsc_impressions?.source} definition={k.gsc_impressions ? { formula: k.gsc_impressions.definition, asOf: k.gsc_impressions.data_through } : undefined} />
                <MetricCard label="Lead đủ chuẩn" icon={<Users className="h-5 w-5" />} value={number(k.qualified_leads.value)} source={`CRM · ${percent(k.qualified_leads.rate.value)} của ${number(k.qualified_leads.valid_leads)} lead hợp lệ`} definition={{ formula: k.qualified_leads.definition, na: k.qualified_leads.rate.reason_null ?? undefined }}
                  onClick={() => setBreakdown({ title: "Lead đủ chuẩn: cohort CRM", items: [{ label: "Lead hợp lệ (mẫu số)", value: number(k.qualified_leads.valid_leads) }, { label: "Lead đủ chuẩn", value: number(k.qualified_leads.value) }, { label: "Tỷ lệ đủ chuẩn", value: percent(k.qualified_leads.rate.value) }, { label: "Loại khỏi mẫu (trùng/spam)", value: number(k.qualified_leads.excluded) }, { label: "Định nghĩa", value: k.qualified_leads.definition }] })} />
                <MetricCard label="Doanh thu CRM phân bổ" icon={<Wallet className="h-5 w-5" />} value={vnd ? money(vnd) : "N/A"} source={k.attributed_revenue ? `CRM · mô hình ${k.attributed_revenue.model_version}` : "Không có quyền xem"} definition={k.attributed_revenue ? { formula: "Tổng doanh thu thuần × credit organic theo mô hình attribution; không phải doanh thu gia tăng", na: k.attributed_revenue.conflicts ? `${k.attributed_revenue.conflicts} đơn có credit > 1 bị loại` : undefined } : undefined} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Clicks tìm kiếm theo ngày" subtitle={`${k.gsc_clicks?.source ?? "GSC"} · CTR ${k.gsc_ctr?.value !== null && k.gsc_ctr ? percent(k.gsc_ctr.value, 2) : "N/A"} = tổng clicks / tổng impressions`} className="xl:col-span-2">
                  {d.trend.length ? (
                    <LineChart labels={d.trend.map((x) => shortDate(x.date))} series={[{ key: "clicks", label: "Clicks", color: "#0176D3", values: d.trend.map((x) => x.clicks), area: true }]} yFormat={(v) => number(v)} yLabel="Clicks" summary={`Clicks theo ngày từ ${d.period.start} đến ${d.period.end}, tổng ${number(k.gsc_clicks?.value ?? null)}`} highlightLast />
                  ) : (
                    <EmptyState title="Chưa có dữ liệu GSC" description="Kết nối Search Console và chạy đồng bộ để có xu hướng." action={<Link href="/connections" className="text-sm font-semibold text-primary">Mở kết nối</Link>} />
                  )}
                </Card>
                <Card title="Từ tìm kiếm đến khách hàng" subtitle="Số của từng nguồn, không phải tỷ lệ chuyển đổi liên thông">
                  <ul className="space-y-2.5">
                    {[
                      { label: "Phiên organic GA4", value: k.organic_sessions?.value ?? null, w: 100, color: "bg-primary", src: "GA4" },
                      { label: "Lead hợp lệ CRM", value: k.qualified_leads.valid_leads, w: 82, color: "bg-cyan", src: "CRM" },
                      { label: "Lead đủ chuẩn", value: k.qualified_leads.value, w: 68, color: "bg-purple/80", src: "CRM" },
                      { label: "Đơn xác nhận", value: k.confirmed_orders.value, w: 52, color: "bg-purple/50", src: "CRM" }
                    ].map((s) => (
                      <li key={s.label} className="flex items-center gap-3">
                        <span className="w-32 shrink-0 text-sm text-text">{s.label}</span>
                        <span className="flex h-9 items-center justify-center rounded-md text-sm font-bold text-white" style={{ width: `${s.w}%` }}>
                          <span className={`flex h-full w-full items-center justify-center rounded-md ${s.color}`}>{number(s.value)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs italic text-muted">Các nguồn khác nhau, identity chỉ nối một phần: không chia lead CRM cho clicks GSC. Tỷ lệ chốt {percent(k.confirmed_orders.rate.value)} = {k.confirmed_orders.unit}.</p>
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Phiên organic GA4" value={k.organic_sessions ? number(k.organic_sessions.value) : "N/A"} change={changeOf(k.organic_sessions)} tone="neutral" source={k.organic_sessions?.source ?? "Chưa kết nối GA4"} definition={k.organic_sessions ? { formula: k.organic_sessions.definition, asOf: k.organic_sessions.data_through } : undefined} />
                <MetricCard label="Đơn xác nhận" value={number(k.confirmed_orders.value)} source={`CRM · ${k.confirmed_orders.refunded} đơn hoàn tiền đã loại`} definition={{ formula: `Tỷ lệ chốt = ${k.confirmed_orders.unit}` }} />
                <MetricCard label="Chi phí SEO phân bổ" value={k.seo_cost?.by_currency.VND ? money(k.seo_cost.by_currency.VND) : "Không có quyền"} source={k.seo_cost?.note ?? "Bảng chi phí SEO"} definition={k.revenue_to_cost ? { formula: `${k.revenue_to_cost.label}: ${k.revenue_to_cost.value === null ? "N/A" : `${k.revenue_to_cost.value.toLocaleString("vi-VN", { maximumFractionDigits: 2 })} lần`}`, na: k.revenue_to_cost.reason_null ?? undefined } : undefined} />
                <MetricCard label="Mẫu hiện diện AI" icon={<Sparkles className="h-5 w-5" />} value={k.ai_sample ? `${k.ai_sample.cited}/${k.ai_sample.eligible}` : "N/A"} source={k.ai_sample ? `${percent(k.ai_sample.rate, 2)} · ${k.ai_sample.errors} lỗi ngoài mẫu số · ${k.ai_sample.surface}` : "Chưa chạy bộ mẫu"} definition={k.ai_sample ? { formula: k.ai_sample.definition, asOf: k.ai_sample.collected_at } : undefined} onClick={() => router.push("/ai-visibility")} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Ưu tiên tuần này" subtitle="Cơ hội đang mở theo điểm ưu tiên (không phải xác suất lên TOP)" className="xl:col-span-3" actions={<Link href="/opportunities" className="text-sm font-semibold text-primary">Tất cả cơ hội</Link>}>
                  {d.opportunities.length ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <caption className="sr-only">Cơ hội ưu tiên</caption>
                        <thead className="bg-table-head text-left text-navy">
                          <tr><th className="px-3 py-2.5">#</th><th className="px-3 py-2.5">Công việc</th><th className="px-3 py-2.5">Nhóm</th><th className="px-3 py-2.5 text-right">Điểm</th><th className="px-3 py-2.5">Độ tin cậy</th></tr>
                        </thead>
                        <tbody>
                          {d.opportunities.map((o, i) => (
                            <tr key={o.id} className="cursor-pointer border-t border-border hover:bg-primary-soft/40" onClick={() => router.push(`/opportunities?id=${o.id}`)}>
                              <td className="px-3 py-2.5 text-muted">{i + 1}</td>
                              <td className="px-3 py-2.5"><span className="font-medium text-navy">{o.title}</span><span className="block text-xs text-muted">{o.explanation}</span></td>
                              <td className="px-3 py-2.5"><StatusBadge tone="info">{OPP_TYPE[o.type] ?? o.type}</StatusBadge></td>
                              <td className="px-3 py-2.5 text-right tabular-nums">{o.score === null ? "N/A" : o.score.toFixed(2).replace(".", ",")}</td>
                              <td className="px-3 py-2.5"><StatusBadge tone={o.confidence === "high" ? "success" : o.confidence === "medium" ? "info" : "warning"}>{o.confidence === "high" ? "Cao" : o.confidence === "medium" ? "Trung bình" : "Thấp, cần review"}</StatusBadge></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <EmptyState title="Chưa có cơ hội đang mở" />}
                </Card>
                <Card title="AI đang làm gì?" subtitle="Lần chạy agent gần nhất" className="xl:col-span-2" actions={<Link href="/agents" className="text-sm font-semibold text-primary">Trung tâm điều phối</Link>}>
                  <ul className="divide-y divide-border">
                    {d.agent_runs.map((r) => (
                      <li key={r.id} className="flex items-center gap-3 py-2.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary"><Bot className="h-4 w-4" aria-hidden /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-navy">{r.agent_code} {AGENT_NAME[r.agent_code]}</span>
                          <span className="block truncate text-xs text-muted">{r.mission}</span>
                        </span>
                        <StateBadge state={r.status === "needs_review" ? "awaiting_approval" : r.status === "blocked" ? "failed" : r.status} label={r.status === "needs_review" ? "Chờ review" : r.status === "blocked" ? "Bị chặn" : undefined} />
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Cảnh báo đang mở" className="xl:col-span-2" actions={<Link href="/operations" className="text-sm font-semibold text-primary">Vận hành</Link>}>
                  {d.alerts.length ? (
                    <ul className="space-y-2">
                      {d.alerts.map((a) => (
                        <li key={a.id}>
                          <Link href={a.link ?? "/operations"} className="flex items-start gap-3 rounded-md border border-border px-3 py-2.5 hover:border-primary/50">
                            <StatusBadge tone={SEV_TONE[a.severity] ?? "neutral"}>{a.severity === "high" ? "Cao" : a.severity === "medium" ? "Trung bình" : a.severity === "critical" ? "Nghiêm trọng" : "Thấp"}</StatusBadge>
                            <span className="min-w-0">
                              <span className="block text-sm font-semibold text-navy">{a.title}</span>
                              <span className="block text-xs text-muted">{a.detail} · {dateTime(a.last_seen)}</span>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Không có cảnh báo đang mở" />}
                </Card>
                <Card title="Sức khoẻ vận hành">
                  <KeyValue items={[
                    { label: "Issue kỹ thuật cao/nghiêm trọng", value: <Link className="font-semibold text-primary" href="/technical/crawls">{(d.technical.high ?? 0) + (d.technical.critical ?? 0)}</Link> },
                    { label: "Issue trung bình", value: d.technical.medium ?? 0 },
                    { label: "Bài đang duyệt", value: (d.pipeline.factual_review ?? 0) + (d.pipeline.editorial_review ?? 0) },
                    { label: "Bài cần làm mới", value: <Link className="font-semibold text-primary" href="/refresh">{d.pipeline.refresh_candidate ?? 0}</Link> },
                    { label: "Bài đã đăng và xác minh", value: d.pipeline.published_verified ?? 0 },
                    { label: "Vị trí TB (GSC)", value: k.gsc_position?.value ?? "N/A" }
                  ]} />
                  <Notice tone="info" className="mt-3">Vị trí trung bình GSC không so trực tiếp với thứ hạng SERP tại một địa điểm.</Notice>
                </Card>
              </div>
            </>
          );
        }}
      </ApiState>
      <Modal open={Boolean(breakdown)} onClose={() => setBreakdown(null)} title={breakdown?.title ?? ""} size="md">
        {breakdown ? <KeyValue items={breakdown.items} /> : null}
        <Notice tone="info" className="mt-3"><Search className="mr-1 inline h-4 w-4" aria-hidden />Cùng phạm vi dự án và website đang chọn; nguồn khác nhau không nối thành một funnel.</Notice>
      </Modal>
    </div>
  );
}
