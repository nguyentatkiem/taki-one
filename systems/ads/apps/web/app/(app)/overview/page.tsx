"use client";
/**
 * S01 Tổng quan điều hành (UI_01). KPI có định nghĩa và nguồn; đổi kỳ giữ filter trên URL;
 * doanh thu nền tảng tự nhận tách riêng, không cộng vào doanh thu thuần.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Database, Download, Layers3, Sparkles, Target, Users, BarChart3 } from "lucide-react";
import { Button, Card, DataTable, LineChart, MetricCard, Notice, PlatformIcon, RingProgress, SegmentedControl, Select, StatusBadge, KeyValue, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { CampaignDetail, CampaignTable, ChannelCompare, ChannelTabs, I01Hero, I01Kpis, RoasNotice, Suggestions, type CampaignList, type I01Tab, type OvData } from "@/components/i01-layout";
import { useApi, useUrlState, qs } from "@/lib/api";
import { money, number, percent, ratio, shortDate, signedPercent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Kpi { key: string; name: string; unit: string; value: string | number | null; previous: string | number | null; change: number | null; tone: "good" | "bad" | "neutral"; formula_vi?: string; source_vi?: string; na_condition_vi?: string; hidden_reason?: string | null }
interface Channel { provider: string; spend_minor: string; spend_change: number | null; revenue_internal_minor: string | null; revenue_change: number | null; new_customers: number | null; qualified_leads: number; cost_per_qualified_lead_minor: string | null; roas_internal: number | null; platform_claimed_value_minor: string; roas_platform: number | null; ctr_link: number | null }
interface Overview {
  period: { key: string; label: string; start: string; end: string; days_elapsed: number; days_total: number };
  basis: string;
  can_view_revenue: boolean;
  kpis: Kpi[];
  secondary: Record<string, any>;
  trend: { date: string; spend_minor: string; revenue_net_minor: string | null }[];
  goal: null | { plan_id: string; plan_name: string; revenue_target_minor: string; revenue_current_minor: string; progress: number | null; remaining_minor: string; days_left: number; required_daily_revenue_minor: string | null; customers_target: number | null; customers_current: number; budget_ceiling_minor: string; spend_current_minor: string; spend_pacing_daily_minor: string | null; budget_daily_remaining_minor: string | null };
  channels: Channel[];
  priorities: { id: string; title: string; reason: string; priority: string; state: string; provider: string; kind: string; blocked_reason: string | null }[];
  alerts: { open_by_severity: Record<string, number>; pending_approvals: number };
}

const ICONS: Record<string, React.ReactNode> = { spend: <Database className="h-6 w-6" />, revenue_net: <BarChart3 className="h-6 w-6" />, new_customers: <Users className="h-6 w-6" />, contribution_after_ads: <Layers3 className="h-6 w-6" /> };
const PERIODS = [{ key: "2026-11", label: "Tháng 11, 2026" }, { key: "2026-10", label: "Tháng 10, 2026" }];

function kpiValue(k: Kpi) {
  if (k.value === null) return "N/A";
  return k.unit === "money" ? money(String(k.value)) : number(Number(k.value));
}

export default function OverviewPage() {
  const router = useRouter();
  const { can } = useSession();
  const [f, setF] = useUrlState({ period: "2026-11", basis: "business", tab: "", channel: "" });
  const state = useApi<Overview>(`/overview${qs({ period: f.period, basis: f.basis })}`);
  const tab: I01Tab = f.tab === "exec" ? "exec" : "workspace";
  const camps = useApi<CampaignList>(tab === "workspace" ? `/campaigns${qs({ period: f.period, limit: "100" })}` : null);
  const [sel, setSel] = React.useState<string | null>(null);

  return (
    <>
      <I01Hero
        tab={tab}
        onTab={(t) => setF({ tab: t === "workspace" ? null : t })}
        periodLabel={state.data?.period.label ?? PERIODS.find((p) => p.key === f.period)?.label ?? f.period}
        controls={
          <>
            <label className="sr-only" htmlFor="period">Kỳ báo cáo</label>
            <Select id="period" value={f.period} onChange={(e) => { setSel(null); setF({ period: e.target.value }); }} className="w-52">
              {PERIODS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </Select>
          </>
        }
        actions={
          <button type="button" disabled={!can("report.create")} title={can("report.create") ? undefined : "Bạn không có quyền tạo báo cáo"} onClick={() => router.push(`/assistant?report=overview&period=${f.period}`)} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-[15px] font-bold text-[#0755ec] shadow-[0_8px_22px_#00205522] disabled:cursor-not-allowed disabled:opacity-60"><Download className="h-5 w-5" aria-hidden />Xuất báo cáo</button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl label="Cơ sở báo cáo" value={f.basis as "business"} onChange={(v) => setF({ basis: v })} options={[{ key: "business", label: "Doanh nghiệp (CRM)" }, { key: "internal", label: "Phân bổ nội bộ" }, { key: "platform", label: "Nền tảng tự ghi nhận" }]} />
        <MetaBar meta={state.meta} onRefresh={state.reload} />
      </div>
      <ApiState state={state}>
        {(d) => tab === "workspace" ? (
          <>
            <I01Kpis d={d as unknown as OvData} />
            <RoasNotice contribution={d.can_view_revenue ? (d.kpis.find((k) => k.key === "contribution_after_ads")?.value as string | null) ?? null : null} />
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(340px,0.42fr)]">
              <div className="min-w-0 space-y-5">
                <ChannelTabs value={f.channel} onChange={(v) => { setSel(null); setF({ channel: v || null }); }} />
                {camps.error ? <Notice tone="warning">Không đọc được danh sách chiến dịch: {camps.error.message}</Notice>
                  : !camps.data ? <div className="h-64 animate-pulse rounded-[22px] bg-white" />
                  : <CampaignTable items={camps.data.items} provider={f.channel} canRevenue={camps.data.can.view_revenue} selected={sel} onSelect={setSel} canCreate={can("campaign_draft.manage")} />}
                <ChannelCompare channels={d.channels} canRevenue={d.can_view_revenue} />
              </div>
              <div className="min-w-0 space-y-5">
                {sel && camps.data?.items.find((c) => c.id === sel) ? <CampaignDetail c={camps.data.items.find((c) => c.id === sel)!} canRevenue={camps.data.can.view_revenue} onClose={() => setSel(null)} /> : null}
                <Suggestions items={d.priorities} pending={d.alerts.pending_approvals} alerts={Object.values(d.alerts.open_by_severity).reduce((a, b) => a + b, 0)} />
              </div>
            </div>
          </>
        ) : (
          <div className="space-y-5">
            {f.basis === "platform" ? (
              <Notice tone="warning" title="Đang xem cơ sở nền tảng tự ghi nhận">
                Tổng giá trị các nền tảng tự nhận là {money(d.secondary.platform_claimed_total_minor)}, cao hơn doanh thu thuần vì một đơn có thể được nhiều nền tảng cùng nhận công. Không dùng con số này làm doanh thu.
              </Notice>
            ) : null}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {d.kpis.map((k) => (
                <MetricCard
                  key={k.key}
                  label={k.key === "spend" ? "Chi tiêu" : k.name}
                  value={kpiValue(k)}
                  icon={ICONS[k.key]}
                  change={k.value === null ? undefined : k.change}
                  tone={k.tone}
                  changeLabel="so với tháng trước"
                  period={d.period.label}
                  source={k.source_vi}
                  definition={{ formula: k.formula_vi ?? "", source: k.source_vi, na: k.na_condition_vi, asOf: state.meta?.data_as_of ?? null }}
                  footnote={k.hidden_reason ? <p className="mt-1 text-xs text-muted">{k.hidden_reason}</p> : null}
                />
              ))}
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title="Doanh thu và chi tiêu" subtitle={`Theo ngày · ${d.period.label} · doanh thu thuần từ CRM, chi tiêu từ nền tảng`} className="xl:col-span-2">
                <LineChart
                  labels={d.trend.map((t) => shortDate(t.date))}
                  yLabel="Triệu đồng"
                  yFormat={(v) => (v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}
                  series={[
                    ...(d.can_view_revenue ? [{ key: "rev", label: "Doanh thu thuần", color: "#0176D3", values: d.trend.map((t) => (t.revenue_net_minor === null ? null : Number(t.revenue_net_minor))), area: true }] : []),
                    { key: "spend", label: "Chi tiêu", color: "#14B8C4", values: d.trend.map((t) => Number(t.spend_minor)) }
                  ]}
                  summary={`Từ ${shortDate(d.period.start)} đến ${shortDate(d.period.end)}: chi tiêu ${money(d.kpis[0].value as string)}${d.can_view_revenue ? `, doanh thu thuần ${money(d.kpis[1].value as string)}` : ""}.`}
                />
              </Card>
              <Card title="Tiến độ KPI" subtitle={d.goal?.plan_name ?? "Chưa có kế hoạch đang áp dụng"} icon={<Target className="h-5 w-5" />}>
                {d.goal ? (
                  <div>
                    <div className="flex flex-wrap items-center gap-5">
                      <RingProgress value={d.goal.progress} sublabel="Đạt KPI doanh thu" label="Tiến độ doanh thu" />
                      <KeyValue className="min-w-[150px] flex-1" items={[
                        { label: "Doanh thu mục tiêu", value: money(d.goal.revenue_target_minor) },
                        { label: "Doanh thu hiện tại", value: money(d.goal.revenue_current_minor) },
                        { label: "Cần thêm", value: `${money(d.goal.remaining_minor)}` },
                        { label: "Khách mới", value: `${number(d.goal.customers_current)} / ${number(d.goal.customers_target)}` }
                      ]} />
                    </div>
                    <div className="mt-4 rounded-lg bg-primary-soft px-4 py-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-navy">Nhịp chi bình quân</span>
                        <span className="font-bold text-primary">{money(d.goal.spend_pacing_daily_minor)}/ngày</span>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        Còn {d.goal.days_left} ngày. Ngân sách còn lại {money((BigInt(d.goal.budget_ceiling_minor) - BigInt(d.goal.spend_current_minor)).toString())}
                        {d.goal.required_daily_revenue_minor ? `; cần ${money(d.goal.required_daily_revenue_minor)}/ngày doanh thu để đạt mục tiêu` : ""}.
                      </p>
                    </div>
                    <Link href="/goals" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Xem KPI và ngân sách <ChevronRight className="h-4 w-4" /></Link>
                  </div>
                ) : (
                  <Notice tone="info">Chưa có kế hoạch KPI đang áp dụng cho kỳ này. <Link href="/goals/new" className="font-semibold text-primary">Tạo mục tiêu</Link></Notice>
                )}
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title="Hiệu quả theo kênh quảng cáo" subtitle="Doanh thu theo phân bổ nội bộ đã khử trùng (internal_v1). Giá trị nền tảng tự nhận hiển thị riêng." className="xl:col-span-2">
                <ChannelTable rows={d.channels} canRevenue={d.can_view_revenue} />
                <p className="mt-3 text-xs text-muted">
                  Lead đạt {number(d.secondary.qualified_leads)} · Chi phí lead đạt {money(d.secondary.cost_per_qualified_lead_minor)} · Chi phí khách mới từ ads {money(d.secondary.cost_per_new_customer_minor)} · MER {ratio(d.secondary.mer)} · CAC đầy đủ: N/A ({d.secondary.cac_full_reason_na})
                </p>
              </Card>
              <Card title="Ưu tiên hôm nay" subtitle="Đề xuất từ AI và đội vận hành, cần duyệt trước khi thực thi" icon={<Sparkles className="h-5 w-5 text-ai" />}>
                {d.priorities.length ? (
                  <ul className="space-y-2.5">
                    {d.priorities.map((p) => (
                      <li key={p.id}>
                        <Link href={`/recommendations/${p.id}`} className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5 hover:border-primary/50 hover:bg-primary-soft/30">
                          <span className="mt-0.5"><PlatformIcon provider={p.provider} size={18} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-semibold text-navy">{p.title}</span>
                            <span className="block text-xs text-muted">{p.blocked_reason ?? p.reason}</span>
                          </span>
                          {p.state === "blocked" ? <StatusBadge tone="danger">Bị chặn</StatusBadge> : <ChevronRight className="mt-1 h-4 w-4 text-muted" />}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">Không có đề xuất chờ xử lý.</p>
                )}
                <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted">
                  <span>{d.alerts.pending_approvals} đề xuất chờ duyệt</span>·
                  <Link href="/alerts" className="font-semibold text-primary">{Object.values(d.alerts.open_by_severity).reduce((a, b) => a + b, 0)} cảnh báo đang mở</Link>
                </div>
                <Button variant="primary" className="mt-3 w-full" onClick={() => router.push("/recommendations")}>Xem đề xuất</Button>
              </Card>
            </div>
          </div>
        )}
      </ApiState>
    </>
  );
}

function ChannelTable({ rows, canRevenue }: { rows: Channel[]; canRevenue: boolean }) {
  const cols: Column<Channel>[] = [
    { key: "provider", header: "Kênh", cell: (r) => <PlatformIcon provider={r.provider} withLabel />, sticky: true },
    { key: "spend", header: "Chi tiêu", align: "right", cell: (r) => money(r.spend_minor) },
    { key: "revenue", header: "Doanh thu (nội bộ)", align: "right", cell: (r) => (canRevenue ? money(r.revenue_internal_minor) : "Ẩn") },
    { key: "customers", header: "Khách mới", align: "right", cell: (r) => (r.new_customers === null ? "Ẩn" : number(r.new_customers)) },
    { key: "ql", header: "Lead đạt", align: "right", cell: (r) => number(r.qualified_leads), hideable: true },
    { key: "cpql", header: "Chi phí lead đạt", align: "right", cell: (r) => money(r.cost_per_qualified_lead_minor), hideable: true },
    { key: "roas", header: "ROAS nội bộ", align: "right", cell: (r) => ratio(r.roas_internal), hideable: true },
    { key: "platform", header: "Nền tảng tự nhận", align: "right", cell: (r) => <span className="text-muted">{money(r.platform_claimed_value_minor)}</span>, hideable: true, defaultHidden: true },
    { key: "change", header: "Doanh thu so tháng trước", align: "right", cell: (r) => (r.revenue_change === null ? "N/A" : <StatusBadge tone={r.revenue_change >= 0 ? "success" : "danger"}>{signedPercent(r.revenue_change)}</StatusBadge>) }
  ];
  return <DataTable columns={cols} rows={rows} rowKey={(r) => r.provider} caption="Hiệu quả theo kênh" mobileCard={(r) => (
    <div className="space-y-1 text-sm">
      <PlatformIcon provider={r.provider} withLabel />
      <p>Chi tiêu <b>{money(r.spend_minor)}</b> · Doanh thu <b>{canRevenue ? money(r.revenue_internal_minor) : "Ẩn"}</b></p>
      <p className="text-muted">Khách mới {r.new_customers ?? "Ẩn"} · Lead đạt {number(r.qualified_leads)} · CTR {percent(r.ctr_link, 2)}</p>
    </div>
  )} />;
}

