"use client";
/**
 * S35 Chuyển đổi và doanh thu SEO (/revenue, docs/spec/ui/SEO_35.jpg). Cohort CRM có mẫu số rõ, net revenue theo chính
 * sách, doanh thu phân bổ theo mô hình có version (đơn xung đột bị loại và liệt kê), tách currency, revision hoàn tiền,
 * identity nối một phần, đối soát. "Doanh thu phân bổ / chi phí" không gọi ROI; contribution chỉ khi có COGS.
 */
import * as React from "react";
import { CircleDollarSign, Download, Layers, RefreshCw, Scale, ShoppingCart, Users, Wallet } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, Drawer, EmptyState, KeyValue, LineChart, MetricCard, Notice, RingProgress, SegmentedControl, Select, StackedBar, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ActionError, Chip, JobWatcher, MiniTable, MoneyByCurrency, RatioText, labelOfDate, type RatioLike } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { dateTime, money, moneyFull, number, percent, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Revenue {
  period: { start: string; end: string; cohort_month: string; timezone: string };
  site: { id: string; domain: string };
  model: { version: string; label: string; options: { model_version: string; label: string; credits: number; default: boolean }[] };
  sessions: { value: number | null; change?: { change: number | null; reason_null: string | null }; source: string; definition?: string; data_through: string | null; reason_null?: string };
  cohort: { cohort_month: string; source: string; valid_leads: number; excluded_leads: number; qualified_leads: number; qualified_rate: RatioLike; confirmed_orders: number; refunded_orders: number; close_rate: RatioLike; customers: number; new_customers: number; new_customer_rate: RatioLike };
  net_policy: { definition: string; orders: number; gross: Record<string, string>; discount: Record<string, string>; refunded: Record<string, string>; cancelled_gross: Record<string, string>; net: Record<string, string> };
  attribution: { model_version: string; attributed_by_currency: Record<string, string>; definition: string; conflicts: { order_id: string; total: number; channels: { channel: string; credit: number }[] }[]; organic_last_touch: { orders: number; by_currency: Record<string, string> }; organic_assisted: { orders: number; by_currency: Record<string, string>; note: string }; landing_groups: { group: string; by_currency: Record<string, string>; share_vnd: number | null }[]; unmatched_orders: number };
  identity: { valid_leads: number; with_landing_page: number; linked: number; unmatched: number; linkage_rate: RatioLike; methods: { match_method: string; confidence: string; n: number }[]; note: string };
  trend: { date: string; sessions: number; orders: number; attributed_vnd: string }[];
  cohorts: { cohort_month: string; sessions: number | null; session_days: number; valid_leads: number; qualified_leads: number; qualified_rate: RatioLike; confirmed_orders: number; refunded_orders: number; attributed_by_currency: Record<string, string>; seo_cost_by_currency: Record<string, string> | null; revenue_to_cost: (RatioLike & { label: string }) | null }[];
  refund_adjustments: { order_id: string; revision: number; previous_revision: number; previous_status: string; status: string; refunded_minor: string; currency: string; updated_at: string }[];
  cost: null | {
    by_currency: Record<string, string>;
    note: string | null;
    rows: { id: string; category: string; amount_minor: string; currency: string; allocation_basis: string; note: string | null }[];
    revenue_to_cost: RatioLike & { label: string };
    cost_per_qualified_lead: { minor: string | null; currency: string; label: string; reason_null: string | null };
    seo_cac: { minor: string | null; currency: string; label: string; reason_null: string | null };
    usd_excluded: { minor: string; currency: string; note: string } | null;
  };
  contribution: { value: null; reason_null: string };
  runs: { id: string; model_version: string; model_label: string; status: string; result: { changed?: boolean; note?: string; attributed_by_currency?: Record<string, string>; excluded_conflicts?: { order_id: string }[] } | null; created_by_name: string; created_at: string; job_id: string | null }[];
  can: { run_attribution: boolean; view_cost: boolean; view_pii: boolean };
  footnote: string;
}

interface OrderItem { order_id: string; order_date: string; currency: string; gross_minor: string; discount_minor: string; refunded_minor: string; net_minor: string; status: string; revision: number; is_new_customer: boolean; customer: string | null; lead: string | null; channels: { channel: string; credit: number; landing_page: string | null }[]; credit_total: number; organic_credit: number; attributed_minor: string; conflict: boolean; unmatched: boolean }
interface OrderDetail { order_id: string; current_revision: number; revisions: { revision: number; is_current: boolean; status: string; order_date: string; currency: string; gross_minor: string; discount_minor: string; refunded_minor: string; net_minor: string; updated_at: string }[]; customer: string | null; is_new_customer: boolean; lead: { id: string | null; status: string; cohort_month: string; source_channel: string; landing_page: string | null; created_date: string; email_hash: string | null } | null; identity: { match_method: string; confidence: string | null; landing_page: string | null; note?: string }; models: { model_version: string; label: string; total: number; conflict: boolean; credits: { channel: string; credit: number; landing_page: string | null }[] }[]; note: string }
interface Recon { model_version: string; model_label: string; period: { start: string; end: string }; crm: { orders: number; net_by_currency: Record<string, string>; confirmed: number; refunded: number; cancelled: number }; credits: { orders_with_credit: number; credit_sum: number; by_channel: Record<string, number>; clean_orders: number }; excluded: { conflicts: { order_id: string; total: number; channels: { channel: string; credit: number }[] }[]; net_by_currency: Record<string, string> }; unmatched_orders: { order_id: string; net_minor: string; currency: string }[]; orphan_credit_orders: string[]; attributed_by_currency: Record<string, string>; checks: { key: string; label: string; ok: boolean; detail: string }[]; ok: boolean }

const STATUS_LABEL: Record<string, string> = { confirmed: "Xác nhận", refunded: "Hoàn tiền", partially_refunded: "Hoàn một phần", cancelled: "Huỷ" };
const CHANNEL_LABEL: Record<string, string> = { organic_search: "Organic", paid_social: "Paid social", direct: "Direct", referral: "Referral" };
const COST_LABEL: Record<string, string> = { content: "Nội dung", personnel: "Nhân sự", tools: "Công cụ", llm: "LLM", serp: "SERP", crawl: "Crawl", agency: "Agency", other: "Khác" };
const ORDER_FILTERS = [
  { key: "all", label: "Tất cả" },
  { key: "organic", label: "Organic last touch" },
  { key: "assisted", label: "Organic assisted" },
  { key: "conflict", label: "Xung đột credit" },
  { key: "unmatched", label: "Chưa có credit" },
  { key: "adjusted", label: "Huỷ/hoàn" }
] as const;

function orderStatusBadge(s: string) {
  return <StatusBadge tone={s === "confirmed" ? "success" : s === "cancelled" ? "neutral" : "warning"}>{STATUS_LABEL[s] ?? s}</StatusBadge>;
}

export default function RevenuePage() {
  const { session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ model: "", panel: "", order: "", ofilter: "all", trend: "sessions" });
  const state = useApi<Revenue>(`/revenue${qs({ model: url.model || null })}`);
  const recon = useApi<Recon>(url.panel === "reconcile" ? `/attribution-reconciliation${qs({ model: url.model || null })}` : null);
  const [cursor, setCursor] = React.useState<string[]>([]);
  React.useEffect(() => setCursor([]), [url.ofilter, url.model]);
  const orders = useApi<{ items: OrderItem[] }>(url.panel === "orders" ? `/revenue/orders${qs({ model: url.model || null, filter: url.ofilter, cursor: cursor[cursor.length - 1] ?? null, limit: 20 })}` : null);
  const detail = useApi<OrderDetail>(url.order ? `/revenue/orders/${encodeURIComponent(url.order)}` : null);
  const [jobId, setJobId] = React.useState<string | null>(null);
  const runAct = useAction(async (key: string, model: string) => api.post<{ run_id: string; job_id: string; result: { changed: boolean; note: string } }>("/attribution-runs", { model_version: model }, key));

  const runAttribution = async (model: string) => {
    const r = await runAct.run(model);
    if (r) {
      setJobId(r.data.job_id);
      toast.push({ tone: r.data.result.changed ? "warning" : "success", title: "Đã tạo version run attribution", detail: r.data.result.note });
      state.reload();
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Chuyển đổi và doanh thu SEO"
        subtitle={`Đối chiếu traffic với lead, đơn và doanh thu theo mô hình phân bổ · ${session?.current?.project?.name ?? ""}`}
        actions={
          <>
            <span className="inline-flex h-10 items-center rounded-md border border-border-strong bg-surface px-3 text-sm text-navy" title="Kỳ 28 ngày hoàn chỉnh gần nhất">
              {state.data ? `${shortDate(state.data.period.start)} đến ${shortDate(state.data.period.end)}/${state.data.period.end.slice(0, 4)}` : "Kỳ 28 ngày"}
            </span>
            <Button icon={<Scale className="h-4 w-4" />} onClick={() => setUrl({ panel: "reconcile" })}>Đối soát</Button>
            <Button icon={<ShoppingCart className="h-4 w-4" />} onClick={() => setUrl({ panel: "orders" })}>Xem đơn</Button>
            <Button variant="primary" icon={<Download className="h-4 w-4" />} disabledReason="Xuất file doanh thu chưa hỗ trợ ở bản này; tạo báo cáo tuần có bằng chứng tại Trợ lý CEO">Xuất báo cáo</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="GA4 tới ngày" />
      <ApiState state={state}>
        {(d) => {
          const vnd = d.attribution.attributed_by_currency.VND;
          const landingTotal = d.attribution.landing_groups.reduce((a, g) => a + Number(g.by_currency.VND ?? 0), 0);
          const colors = ["#0176D3", "#00B8D9", "#7B61FF", "#032D60", "#C3CFDD"];
          return (
            <>
              <Card bodyClassName="flex flex-col gap-3 lg:flex-row lg:items-center">
                <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
                  <label htmlFor="rev-model" className="shrink-0 text-sm font-semibold text-navy">Mô hình phân bổ</label>
                  <Select id="rev-model" className="sm:max-w-xs" value={d.model.version} onChange={(e) => setUrl({ model: e.target.value === d.model.options.find((o) => o.default)?.model_version ? null : e.target.value, order: null })}>
                    {d.model.options.map((o) => <option key={o.model_version} value={o.model_version}>{o.label} · {o.model_version}</option>)}
                  </Select>
                  <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} loading={runAct.pending} disabledReason={d.can.run_attribution ? null : "Cần quyền quản lý doanh thu (revenue.manage)"} onClick={() => runAttribution(d.model.version)}>Chạy lại attribution</Button>
                </div>
                <p className="text-xs text-muted lg:max-w-xl">Mỗi lần chọn và chạy tạo một version run mới, không sửa raw order. <strong className="text-navy">Không gán toàn bộ doanh thu site cho SEO</strong>; organic assisted và last touch tách riêng.</p>
              </Card>
              <JobWatcher jobId={jobId} label="Attribution run" />
              <ActionError error={runAct.error} />

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
                <MetricCard label="GA4 Organic" icon={<Layers className="h-5 w-5" />} value={d.sessions.value === null ? "N/A" : number(d.sessions.value)} unit="phiên" change={d.sessions.change ? d.sessions.change.change : undefined} tone="neutral" source={d.sessions.source} definition={{ formula: d.sessions.definition ?? "Phiên channel Organic Search", asOf: d.sessions.data_through, na: d.sessions.reason_null }} />
                <MetricCard label="Lead đủ chuẩn (CRM)" icon={<Users className="h-5 w-5" />} value={number(d.cohort.qualified_leads)} unit="lead" source={`${percent(d.cohort.qualified_rate.value)} của ${number(d.cohort.valid_leads)} lead hợp lệ`} definition={{ formula: `${d.cohort.qualified_rate.label}, cohort ${d.cohort.cohort_month}`, source: d.cohort.source, na: d.cohort.qualified_rate.reason_null ?? undefined }} />
                <MetricCard label="Đơn xác nhận" icon={<ShoppingCart className="h-5 w-5" />} value={number(d.cohort.confirmed_orders)} unit="đơn" source={`Chốt ${percent(d.cohort.close_rate.value)} · ${d.cohort.refunded_orders} hoàn tiền đã loại`} definition={{ formula: d.cohort.close_rate.label ?? "", source: "CRM" }} />
                <MetricCard label="Doanh thu phân bổ (Net)" icon={<CircleDollarSign className="h-5 w-5" />} value={vnd ? money(vnd) : "N/A"} unit="VND" source={`${d.model.label}${d.attribution.conflicts.length ? ` · loại ${d.attribution.conflicts.length} đơn xung đột` : ""}`} definition={{ formula: d.attribution.definition }} />
                <MetricCard label="Chi phí SEO phân bổ" icon={<Wallet className="h-5 w-5" />} value={d.cost?.by_currency.VND ? money(d.cost.by_currency.VND) : d.cost ? "N/A" : "Ẩn"} unit={d.cost ? "VND" : undefined} source={d.cost ? (d.cost.usd_excluded ? `+ ${money(d.cost.usd_excluded.minor, "USD")} tách riêng` : "Bảng chi phí SEO") : "Cần quyền xem chi phí"} definition={d.cost ? { formula: "Chi phí nội dung, nhân sự, công cụ, LLM phân bổ theo chính sách; không cộng khác loại tiền", na: d.cost.note ?? undefined } : undefined} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Doanh thu theo nhóm landing page" subtitle="Credit organic sạch theo landing page của điểm chạm; không chồng lấp" className="xl:col-span-2">
                  {d.attribution.landing_groups.length ? (
                    <div className="space-y-4">
                      <div className="flex flex-col items-center gap-4 sm:flex-row">
                        <div className="shrink-0 rounded-lg border border-border bg-subtle/50 px-5 py-4 text-center">
                          <p className="text-2xl font-bold text-navy tabular-nums">{vnd ? money(vnd) : "N/A"}</p>
                          <p className="text-xs text-muted">Doanh thu phân bổ (SEO){landingTotal && vnd && String(landingTotal) !== vnd ? " · có làm tròn" : ""}</p>
                        </div>
                        <StackedBar className="flex-1" parts={d.attribution.landing_groups.filter((g) => g.by_currency.VND).map((g, i) => ({ key: g.group, label: g.group, value: Number(g.by_currency.VND), color: colors[i % colors.length] }))} format={(v) => money(String(v))} />
                      </div>
                      <MiniTable caption="Doanh thu theo nhóm landing page" rowKey={(r) => r.group} rows={d.attribution.landing_groups} dense columns={[
                        { key: "g", header: "Nhóm landing page", cell: (r) => r.group },
                        { key: "v", header: "Doanh thu (Net)", align: "right", cell: (r) => <MoneyByCurrency by={r.by_currency} /> },
                        { key: "s", header: "Tỷ trọng VND", align: "right", cell: (r) => percent(r.share_vnd) }
                      ]} footer={`Mô hình ${d.model.version}; organic assisted báo riêng bên dưới.`} />
                    </div>
                  ) : <EmptyState title="Chưa có credit organic" description="Chạy attribution hoặc kiểm tra credit của mô hình đang chọn." />}
                </Card>
                <Card title="Xu hướng: traffic, đơn và doanh thu phân bổ" subtitle="Ba nguồn đặt cạnh nhau, không phải funnel nối người dùng" className="xl:col-span-3" actions={<SegmentedControl label="Chọn chuỗi" value={url.trend as "sessions" | "orders" | "revenue"} onChange={(v) => setUrl({ trend: v })} options={[{ key: "sessions", label: "Phiên" }, { key: "orders", label: "Đơn" }, { key: "revenue", label: "Doanh thu" }]} />}>
                  {d.trend.length ? (
                    <LineChart
                      labels={d.trend.map((x) => shortDate(x.date))}
                      series={[url.trend === "orders" ? { key: "o", label: "Đơn organic (CRM)", color: "#00B8D9", values: d.trend.map((x) => x.orders) } : url.trend === "revenue" ? { key: "r", label: "Doanh thu phân bổ (triệu VND)", color: "#7B61FF", values: d.trend.map((x) => Number(x.attributed_vnd) / 1_000_000), area: true } : { key: "s", label: "Phiên organic (GA4)", color: "#0176D3", values: d.trend.map((x) => x.sessions), area: true }]}
                      yFormat={(v) => number(v, url.trend === "revenue" ? 1 : 0)}
                      yLabel={url.trend === "orders" ? "Đơn/ngày" : url.trend === "revenue" ? "Triệu VND/ngày" : "Phiên/ngày"}
                      summary={`Chuỗi ${url.trend} theo ngày từ ${d.period.start} đến ${d.period.end}`}
                    />
                  ) : <EmptyState title="Chưa có dữ liệu GA4 theo ngày" />}
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Phân tích theo cohort" subtitle="Chỉ tháng có lead CRM organic; không bịa tháng trước" className="xl:col-span-3">
                  <MiniTable caption="Cohort CRM theo tháng" rowKey={(r) => r.cohort_month} rows={d.cohorts} columns={[
                    { key: "m", header: "Cohort", cell: (r) => <span className="font-semibold text-navy">{r.cohort_month.split("-").reverse().join("/")}</span> },
                    { key: "s", header: "Phiên (GA4)", align: "right", cell: (r) => <span title={`${r.session_days} ngày có dữ liệu`}>{number(r.sessions)}</span> },
                    { key: "v", header: "Lead hợp lệ", align: "right", cell: (r) => number(r.valid_leads) },
                    { key: "q", header: "Đủ chuẩn", align: "right", cell: (r) => <>{number(r.qualified_leads)} <span className="text-xs text-muted">({percent(r.qualified_rate.value)})</span></> },
                    { key: "o", header: "Đơn", align: "right", cell: (r) => number(r.confirmed_orders) },
                    { key: "a", header: "Doanh thu phân bổ", align: "right", cell: (r) => <MoneyByCurrency by={r.attributed_by_currency} /> },
                    { key: "c", header: "Chi phí SEO", align: "right", cell: (r) => (r.seo_cost_by_currency ? <MoneyByCurrency by={r.seo_cost_by_currency} /> : <span className="text-xs text-muted">Ẩn</span>) },
                    { key: "x", header: "Doanh thu PB / chi phí", align: "right", cell: (r) => (r.revenue_to_cost ? (r.revenue_to_cost.value === null ? <span className="text-xs text-muted">{r.revenue_to_cost.reason_null}</span> : <Chip tone="success" title={r.revenue_to_cost.label}>{r.revenue_to_cost.value.toLocaleString("vi-VN", { maximumFractionDigits: 2 })} lần</Chip>) : <span className="text-xs text-muted">Ẩn</span>) }
                  ]} footer={<>Tỷ lệ chốt = {d.cohort.close_rate.label} = <RatioText r={d.cohort.close_rate} />. {d.cohort.new_customer_rate.label}: <RatioText r={d.cohort.new_customer_rate} /> ({number(d.cohort.new_customers)} khách mới / {number(d.cohort.customers)} khách).</>} />
                </Card>
                <Card title="Chất lượng đối soát CRM" subtitle="Identity giữa phiên organic và lead chỉ nối một phần" className="xl:col-span-2">
                  <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                    <RingProgress value={d.identity.linkage_rate.value} size={130} label="Lead có landing page" sublabel={`${number(d.identity.valid_leads)} lead`} />
                    <div className="w-full min-w-0 flex-1">
                      <KeyValue items={[
                        { label: "Lead ghép nguồn (có landing page)", value: `${number(d.identity.with_landing_page)} (${percent(d.identity.linkage_rate.value)})` },
                        { label: "Chưa ghép nguồn (unmatched)", value: number(d.identity.unmatched) },
                        { label: "Lead loại khỏi mẫu (trùng/spam)", value: number(d.cohort.excluded_leads) },
                        { label: "Đơn chưa có credit", value: number(d.attribution.unmatched_orders) }
                      ]} />
                      <ul className="mt-2 space-y-1 text-xs text-muted">
                        {d.identity.methods.map((m) => <li key={`${m.match_method}-${m.confidence}`}>• {m.match_method} · tin cậy {m.confidence}: {number(m.n)} lead</li>)}
                      </ul>
                    </div>
                  </div>
                  <p className="mt-3 text-xs text-muted">{d.identity.note}</p>
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Doanh thu thuần theo chính sách" subtitle={`${number(d.net_policy.orders)} đơn hiện hành trong kỳ, tách theo loại tiền`}>
                  <KeyValue items={[
                    { label: "Doanh thu gộp", value: <MoneyByCurrency by={d.net_policy.gross} full /> },
                    { label: "Chiết khấu", value: <MoneyByCurrency by={d.net_policy.discount} full empty="0" /> },
                    { label: "Hoàn tiền", value: <MoneyByCurrency by={d.net_policy.refunded} full empty="0" /> },
                    { label: "Giá trị đơn huỷ", value: <MoneyByCurrency by={d.net_policy.cancelled_gross} full empty="0" /> },
                    { label: "Doanh thu thuần", value: <MoneyByCurrency by={d.net_policy.net} full /> }
                  ]} />
                  <p className="mt-2 text-xs text-muted">{d.net_policy.definition}</p>
                </Card>
                <Card title="Organic last touch và assisted" subtitle="Tách riêng, không cộng thành doanh thu toàn site">
                  <KeyValue items={[
                    { label: `Organic là điểm chạm chính (${number(d.attribution.organic_last_touch.orders)} đơn)`, value: <MoneyByCurrency by={d.attribution.organic_last_touch.by_currency} /> },
                    { label: `Organic assisted (${number(d.attribution.organic_assisted.orders)} đơn)`, value: <MoneyByCurrency by={d.attribution.organic_assisted.by_currency} empty="0" /> },
                    { label: "Đơn bị loại do credit > 1", value: d.attribution.conflicts.length ? d.attribution.conflicts.map((c) => `${c.order_id} (${c.total.toLocaleString("vi-VN")})`).join(", ") : "Không có" }
                  ]} />
                  <p className="mt-2 text-xs text-muted">{d.attribution.organic_assisted.note}</p>
                  {d.attribution.conflicts.length ? <Button size="sm" variant="link" onClick={() => setUrl({ panel: "orders", ofilter: "conflict" })}>Xem đơn xung đột</Button> : null}
                </Card>
                <Card title="Chỉ số chi phí" subtitle="Đặt đúng tên: không gọi ROI hay lợi nhuận">
                  {d.cost ? (
                    <KeyValue items={[
                      { label: d.cost.revenue_to_cost.label, value: d.cost.revenue_to_cost.value === null ? <span className="text-xs text-muted">{d.cost.revenue_to_cost.reason_null}</span> : `${d.cost.revenue_to_cost.value.toLocaleString("vi-VN", { maximumFractionDigits: 2 })} lần` },
                      { label: d.cost.cost_per_qualified_lead.label, value: d.cost.cost_per_qualified_lead.minor ? moneyFull(d.cost.cost_per_qualified_lead.minor) : d.cost.cost_per_qualified_lead.reason_null },
                      { label: d.cost.seo_cac.label, value: d.cost.seo_cac.minor ? moneyFull(d.cost.seo_cac.minor) : d.cost.seo_cac.reason_null },
                      { label: "Contribution sau chi phí SEO", value: <span className="text-xs font-normal text-muted">{d.contribution.reason_null}</span> }
                    ]} />
                  ) : <Notice tone="info" title="Không hiển thị chi phí">Vai trò của bạn không có quyền xem chi phí. Doanh thu phân bổ vẫn xem được.</Notice>}
                  {d.cost?.usd_excluded ? <Notice tone="warning" className="mt-3">{money(d.cost.usd_excluded.minor, "USD")}: {d.cost.usd_excluded.note}</Notice> : null}
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Điều chỉnh hoàn tiền và huỷ" subtitle="Revision mới, lịch sử đơn giữ nguyên; doanh thu dùng revision hiện hành">
                  <MiniTable caption="Đơn có revision điều chỉnh" rowKey={(r) => r.order_id} rows={d.refund_adjustments} onRowClick={(r) => setUrl({ order: r.order_id })} empty="Không có đơn điều chỉnh trong dự án" columns={[
                    { key: "o", header: "Đơn", cell: (r) => <span className="font-semibold text-primary">{r.order_id}</span> },
                    { key: "r", header: "Revision", cell: (r) => `${r.previous_revision} → ${r.revision}` },
                    { key: "s", header: "Trạng thái", cell: (r) => <span className="inline-flex flex-wrap items-center gap-1">{orderStatusBadge(r.previous_status)}→{orderStatusBadge(r.status)}</span> },
                    { key: "m", header: "Hoàn", align: "right", cell: (r) => moneyFull(r.refunded_minor, r.currency) },
                    { key: "t", header: "Cập nhật", cell: (r) => dateTime(r.updated_at) }
                  ]} />
                </Card>
                <Card title="Lịch sử version run attribution" subtitle="Mỗi lần chạy lưu kết quả riêng; không ghi đè">
                  <MiniTable caption="Lần chạy attribution" rowKey={(r) => r.id} rows={d.runs} empty="Chưa có lần chạy" columns={[
                    { key: "m", header: "Mô hình", cell: (r) => <span title={r.model_version}>{r.model_label}</span> },
                    { key: "v", header: "Doanh thu PB", align: "right", cell: (r) => <MoneyByCurrency by={r.result?.attributed_by_currency ?? null} /> },
                    { key: "c", header: "Thay đổi", cell: (r) => (r.result?.changed === undefined ? "N/A" : r.result.changed ? <Chip tone="warning">Có</Chip> : <Chip tone="success">Không</Chip>) },
                    { key: "b", header: "Người chạy", cell: (r) => r.created_by_name },
                    { key: "t", header: "Thời điểm", cell: (r) => dateTime(r.created_at) }
                  ]} />
                </Card>
              </div>
              <p className="text-xs italic text-muted">{d.footnote}</p>
            </>
          );
        }}
      </ApiState>

      <Drawer open={url.panel === "reconcile"} onClose={() => setUrl({ panel: null })} title="Đối soát attribution" width={640}>
        <ApiState state={recon}>
          {(r) => (
            <div className="space-y-4 text-sm">
              <p className="text-muted">Mô hình {r.model_label} · kỳ {labelOfDate(r.period.start)} đến {labelOfDate(r.period.end)}</p>
              <CheckList items={r.checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail }))} />
              <KeyValue items={[
                { label: "Tổng đơn CRM hiện hành", value: `${number(r.crm.orders)} (xác nhận ${r.crm.confirmed}, hoàn ${r.crm.refunded}, huỷ ${r.crm.cancelled})` },
                { label: "Doanh thu thuần CRM", value: <MoneyByCurrency by={r.crm.net_by_currency} full /> },
                { label: "Đơn có credit", value: `${number(r.credits.orders_with_credit)} (sạch ${number(r.credits.clean_orders)})` },
                { label: "Tổng credit", value: `${r.credits.credit_sum.toLocaleString("vi-VN")} · ${Object.entries(r.credits.by_channel).map(([k, v]) => `${CHANNEL_LABEL[k] ?? k} ${v.toLocaleString("vi-VN")}`).join(", ")}` },
                { label: "Doanh thu thuần bị loại (xung đột)", value: <MoneyByCurrency by={r.excluded.net_by_currency} full empty="0" /> },
                { label: "Doanh thu phân bổ cho organic", value: <MoneyByCurrency by={r.attributed_by_currency} full /> }
              ]} />
              {r.excluded.conflicts.length ? (
                <Notice tone="danger" title={`${r.excluded.conflicts.length} đơn có tổng credit > 1 bị loại`}>
                  <ul className="mt-1 space-y-0.5">{r.excluded.conflicts.map((c) => <li key={c.order_id}><button type="button" className="font-semibold text-primary hover:underline" onClick={() => setUrl({ order: c.order_id })}>{c.order_id}</button>: tổng {c.total.toLocaleString("vi-VN")} ({c.channels.map((x) => `${CHANNEL_LABEL[x.channel] ?? x.channel} ${x.credit}`).join(" + ")})</li>)}</ul>
                </Notice>
              ) : null}
              {r.unmatched_orders.length ? <Notice tone="warning" title="Đơn chưa có credit">{r.unmatched_orders.map((o) => o.order_id).join(", ")}</Notice> : null}
              {r.orphan_credit_orders.length ? <Notice tone="info" title="Credit ngoài kỳ hoặc không còn hiện hành">{r.orphan_credit_orders.length} đơn</Notice> : null}
            </div>
          )}
        </ApiState>
      </Drawer>

      <Drawer open={url.panel === "orders"} onClose={() => setUrl({ panel: null })} title="Đơn hàng trong kỳ" width={880}>
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Lọc đơn">
          {ORDER_FILTERS.map((f) => <Button key={f.key} size="sm" variant={url.ofilter === f.key ? "primary" : "secondary"} onClick={() => setUrl({ ofilter: f.key === "all" ? null : f.key })}>{f.label}</Button>)}
        </div>
        {orders.meta?.warnings?.length ? <p className="mb-2 text-xs text-muted">{orders.meta.warnings.join(" · ")}</p> : null}
        <ApiState state={orders}>
          {(o) => (
            <MiniTable caption="Đơn hàng" rowKey={(r) => r.order_id} rows={o.items} onRowClick={(r) => setUrl({ order: r.order_id })} dense columns={[
              { key: "id", header: "Đơn", cell: (r) => <span className="font-semibold text-primary">{r.order_id}</span> },
              { key: "d", header: "Ngày", cell: (r) => labelOfDate(r.order_date) },
              { key: "s", header: "Trạng thái", cell: (r) => <span className="inline-flex items-center gap-1">{orderStatusBadge(r.status)}{r.revision > 1 ? <Chip tone="info">rev {r.revision}</Chip> : null}</span> },
              { key: "n", header: "Net", align: "right", cell: (r) => moneyFull(r.net_minor, r.currency) },
              { key: "c", header: "Credit", cell: (r) => (r.unmatched ? <Chip tone="warning">Chưa có</Chip> : <span className={r.conflict ? "font-semibold text-danger" : ""}>{r.channels.map((x) => `${CHANNEL_LABEL[x.channel] ?? x.channel} ${x.credit}`).join(" + ")}</span>) },
              { key: "a", header: "Phân bổ organic", align: "right", cell: (r) => (r.conflict ? <Chip tone="danger">Loại (tổng {r.credit_total})</Chip> : moneyFull(r.attributed_minor, r.currency)) },
              { key: "k", header: "Khách", cell: (r) => <span className="text-xs">{r.customer}{r.is_new_customer ? " · mới" : ""}</span> }
            ]} footer={
              <span className="flex flex-wrap items-center gap-2">
                {orders.page?.total ?? 0} đơn · Nguồn CRM, mô hình {o.items[0] ? url.model || "mặc định" : ""}
                <Button size="sm" variant="ghost" disabledReason={cursor.length ? null : "Đang ở trang đầu"} onClick={() => setCursor((c) => c.slice(0, -1))}>Trước</Button>
                <Button size="sm" variant="ghost" disabledReason={orders.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => orders.page?.next_cursor && setCursor((c) => [...c, orders.page!.next_cursor!])}>Sau</Button>
              </span>
            } />
          )}
        </ApiState>
      </Drawer>

      <Drawer open={Boolean(url.order)} onClose={() => setUrl({ order: null })} title={`Đơn ${url.order}`} width={560}>
        <ApiState state={detail}>
          {(o) => (
            <div className="space-y-4 text-sm">
              <Notice tone="info">{o.note}</Notice>
              <section aria-label="Lịch sử revision">
                <h3 className="mb-2 font-semibold text-navy">Lịch sử revision</h3>
                <AuditTimeline items={[...o.revisions].reverse().map((r) => ({ at: dateTime(r.updated_at), title: <span className="inline-flex flex-wrap items-center gap-1">Revision {r.revision} {orderStatusBadge(r.status)} {r.is_current ? <Chip tone="success">Hiện hành</Chip> : <Chip>Lịch sử</Chip>}</span>, detail: `Gộp ${moneyFull(r.gross_minor, r.currency)} · chiết khấu ${moneyFull(r.discount_minor, r.currency)} · hoàn ${moneyFull(r.refunded_minor, r.currency)} · net ${moneyFull(r.net_minor, r.currency)}`, tone: r.is_current ? (r.status === "confirmed" ? "success" : "warning") : undefined }))} />
              </section>
              <KeyValue items={[
                { label: "Khách hàng", value: `${o.customer ?? "N/A"}${o.is_new_customer ? " (khách mới)" : ""}` },
                { label: "Lead", value: o.lead ? `${o.lead.id} · ${o.lead.source_channel} · cohort ${o.lead.cohort_month}` : "Không có lead" },
                { label: "Landing page", value: o.lead?.landing_page ?? "Không có" },
                { label: "Identity", value: `${o.identity.match_method}${o.identity.confidence ? ` · tin cậy ${o.identity.confidence}` : ""}` }
              ]} />
              {o.identity.note ? <p className="text-xs text-muted">{o.identity.note}</p> : null}
              <section>
                <h3 className="mb-2 font-semibold text-navy">Credit theo mô hình</h3>
                {o.models.length ? o.models.map((m) => (
                  <div key={m.model_version} className="mb-2 rounded-md border border-border px-3 py-2">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-navy">{m.label} {m.conflict ? <Chip tone="danger">Tổng {m.total} &gt; 1: bị loại</Chip> : <Chip tone="success">Tổng {m.total}</Chip>}</p>
                    <ul className="mt-1 text-xs text-muted">{m.credits.map((c) => <li key={c.channel}>• {CHANNEL_LABEL[c.channel] ?? c.channel}: {c.credit}{c.landing_page ? ` · ${c.landing_page.replace(/^https?:\/\/[^/]+/, "")}` : ""}</li>)}</ul>
                  </div>
                )) : <EmptyState title="Đơn chưa có credit" description="Đơn được ghi unmatched, không suy diễn kênh." />}
              </section>
            </div>
          )}
        </ApiState>
      </Drawer>
    </div>
  );
}
