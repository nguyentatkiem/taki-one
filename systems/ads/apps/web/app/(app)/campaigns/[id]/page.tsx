"use client";
/**
 * S10 Chi tiết hiệu quả (UI_10). Hồ sơ chiến dịch với cấu trúc gốc của nền tảng; tabs Tổng quan / Nhóm quảng cáo / Mẫu / Lịch sử;
 * so sánh kỳ trước cùng định nghĩa và attribution; panel chẩn đoán xác định từ dữ liệu (giả thuyết có nhãn);
 * đề xuất đang mở (S26), tạo đề xuất ngân sách và mô phỏng sửa ngoài hệ thống (đề xuất cũ thành stale).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Activity, AlertTriangle, ArrowUpRight, CalendarDays, Database, Eye, FlaskConical, History as HistoryIcon, Image as ImageIcon, Layers, LayoutDashboard, Megaphone, Network, Pencil, Settings2, Sparkles, Target, Wallet } from "lucide-react";
import {
  AuditTimeline, Button, Card, DataTable, Field, Input, KeyValue, LineChart, MetricCard, Modal, Notice, OperationStateBadge, PlatformIcon, SegmentedControl, Select, StatusBadge, Tabs, Textarea, useToast, type Column, type Tone
} from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import {
  CAP_STATE_LABEL, NA, OwnerBadge, PeriodSelect, Val, capTone, deliveryTone, moneyOrNA, recTone,
  type AdRow, type AdSetRow, type CampaignDetail, type ConfigChange, type Diagnosis, type History, type Performance, type PerfKpi
} from "@/components/groupC";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { date, dateTime, money, moneyFull, number, percent, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";

type TabKey = "overview" | "sets" | "ads" | "history";
type ChartMetric = "spend" | "platform_leads" | "qualified_leads" | "ctr";

const KPI_ICON: Record<string, React.ReactNode> = {
  platform_leads: <Target className="h-6 w-6" />, link_clicks: <Activity className="h-6 w-6" />, ctr_link: <Eye className="h-6 w-6" />, cost_per_qualified_lead: <Wallet className="h-6 w-6" />,
  spend: <Database className="h-6 w-6" />, qualified_leads: <Target className="h-6 w-6" />, new_customers: <Network className="h-6 w-6" />, cost_per_new_customer: <Wallet className="h-6 w-6" />
};

function kpiText(k: PerfKpi): string {
  if (k.value === null) return "N/A";
  if (k.unit === "money") return moneyFull(String(k.value));
  if (k.unit === "ratio") return percent(Number(k.value), 2);
  return number(Number(k.value));
}

function budgetValue(field: string, v: string | null) {
  if (v === null) return "trống";
  return field === "daily_budget_minor" && /^\d+$/.test(v) ? moneyFull(v) : v;
}

const SOURCE_TONE: Record<string, Tone> = { human: "warning", native: "info", system: "success", agent: "ai" };

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { session } = useSession();
  const [f, setF] = useUrlState({ period: "", compare: "prev", tab: "overview" });
  const tab = (["overview", "sets", "ads", "history"].includes(f.tab) ? f.tab : "overview") as TabKey;
  const detail = useApi<CampaignDetail>(`/campaigns/${id}`);
  const perf = useApi<Performance>(`/campaigns/${id}/performance${qs({ period: f.period, compare: f.compare })}`);
  const hist = useApi<History>(tab === "history" ? `/campaigns/${id}/history` : null);
  const [metric, setMetric] = React.useState<ChartMetric>("spend");
  const [showConfig, setShowConfig] = React.useState(false);
  const [showBudget, setShowBudget] = React.useState(false);
  const [showSim, setShowSim] = React.useState(false);
  const [backHref, setBackHref] = React.useState("/campaigns");
  React.useEffect(() => {
    try {
      const s = sessionStorage.getItem("taki.campaigns.qs");
      if (s) setBackHref(`/campaigns${s}`);
    } catch {
      /* giữ mặc định */
    }
  }, []);
  const reloadAll = () => {
    detail.reload();
    perf.reload();
    if (tab === "history") hist.reload();
  };

  return (
    <ApiState state={detail} skeletonRows={10}>
      {(d) => {
        const staleRecs = d.open_recommendations.filter((r) => r.stale);
        return (
          <>
            <PageHeader
              title="Chi tiết hiệu quả"
              breadcrumb={[{ href: backHref, label: "Quản lý chiến dịch" }, { href: `/campaigns/${d.id}`, label: d.name }]}
              actions={
                <>
                  <PeriodSelect value={f.period} resolved={perf.data?.period.key} nowIso={session?.now} onChange={(v) => setF({ period: v })} />
                  <label className="sr-only" htmlFor="compare">So sánh giai đoạn</label>
                  <Select id="compare" className="w-56" value={f.compare} onChange={(e) => setF({ compare: e.target.value })}>
                    <option value="prev">So sánh kỳ trước cùng độ dài</option>
                    <option value="none">Không so sánh</option>
                  </Select>
                  <Button icon={<Settings2 className="h-4 w-4" />} onClick={() => setShowConfig(true)}>Kiểm tra cấu hình</Button>
                </>
              }
            />
            <MetaBar meta={perf.meta ?? null} onRefresh={reloadAll} />

            <section className="mt-3 rounded-lg border border-border bg-surface p-5 shadow-card" aria-label="Hồ sơ chiến dịch">
              <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
                <div className="flex min-w-[240px] flex-1 items-start gap-4">
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Megaphone className="h-7 w-7" aria-hidden /></span>
                  <div className="min-w-0">
                    <p className="text-sm text-muted">Chiến dịch</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-2xl font-extrabold text-navy">{d.name}</h2>
                      <StatusBadge tone={deliveryTone(d.delivery_status)}>{d.delivery_label}</StatusBadge>
                      {d.learning_label ? <StatusBadge tone={d.learning_state === "learning" ? "warning" : "neutral"}>{d.learning_label}</StatusBadge> : null}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted"><PlatformIcon provider={d.provider} withLabel size={16} /> · {d.account.name} · <span title="Mã trên nền tảng">{d.external_id}</span></p>
                  </div>
                </div>
                <div className="min-w-[150px]">
                  <p className="flex items-center gap-1.5 text-xs text-muted"><CalendarDays className="h-3.5 w-3.5" aria-hidden />Thời gian chạy</p>
                  <p className="font-semibold text-navy">{d.schedule?.start ? `Từ ${date(d.schedule.start)}` : "N/A"}{d.schedule?.end ? ` đến ${date(d.schedule.end)}` : ", chưa đặt ngày kết thúc"}</p>
                </div>
                <div className="min-w-[150px]">
                  <p className="flex items-center gap-1.5 text-xs text-muted"><Target className="h-3.5 w-3.5" aria-hidden />Mục tiêu</p>
                  <p className="font-semibold text-navy">{d.objective ?? "N/A"}{d.campaign_type ? ` · ${d.campaign_type}` : ""}</p>
                  {d.product ? <p className="text-xs text-muted">{d.product.name}</p> : null}
                </div>
                <div className="min-w-[150px]">
                  <p className="flex items-center gap-1.5 text-xs text-muted"><Wallet className="h-3.5 w-3.5" aria-hidden />Ngân sách ngày</p>
                  <p className="text-lg font-bold text-navy">{d.daily_budget_minor === null ? <NA reason="Ngân sách đặt ở cấp khác" /> : moneyFull(d.daily_budget_minor)}</p>
                  {d.bid_strategy ? <p className="text-xs text-muted">{d.bid_strategy}</p> : null}
                </div>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-4 border-t border-border pt-4 md:grid-cols-2 xl:grid-cols-4">
                <div>
                  <p className="text-xs text-muted">Cấu trúc gốc {d.provider_label}</p>
                  <ol className="mt-1 flex flex-wrap items-center gap-1 text-xs" aria-label={d.hierarchy_note}>
                    {d.hierarchy.map((h, i) => (
                      <li key={h.level} className="inline-flex items-center gap-1">
                        <span className="rounded border border-border bg-subtle px-1.5 py-0.5 text-navy">{h.label}{h.count !== null && h.level >= 2 ? ` ×${h.count}` : ""}</span>
                        {i < d.hierarchy.length - 1 ? <span aria-hidden className="text-muted">›</span> : null}
                      </li>
                    ))}
                  </ol>
                  {d.structure.keywords ? <p className="mt-1 text-xs text-muted">{d.structure.keywords} từ khoá</p> : null}
                </div>
                <div>
                  <p className="text-xs text-muted">Phiên bản cấu hình</p>
                  <p className="font-semibold text-navy">v{d.config_version} <span className="font-mono text-[11px] font-normal text-muted" title={d.config_hash}>#{d.config_hash.slice(0, 10)}</span></p>
                  <p className="text-xs text-muted">Tài khoản: {d.account.connection_label}{d.account.write_enabled ? "" : " · chỉ đọc"}</p>
                </div>
                <div>
                  <p className="mb-1 text-xs text-muted">Người điều khiển ngân sách</p>
                  <OwnerBadge owner={d.owner} />
                  {d.experiment ? <p className="mt-1 inline-flex items-center gap-1 text-xs text-warning"><FlaskConical className="h-3.5 w-3.5" aria-hidden />Khoá bởi thử nghiệm: {d.experiment.name}</p> : null}
                </div>
                <div>
                  <p className="text-xs text-muted">Độ mới dữ liệu</p>
                  <p className="text-sm text-navy">Ngày cuối có số liệu: <b>{d.data_freshness.last_fact_date ? date(d.data_freshness.last_fact_date) : "chưa có"}</b></p>
                  <ul className="mt-1 space-y-0.5">
                    {d.data_freshness.sources.map((s) => (
                      <li key={s.source_id} className="flex items-center gap-1.5 text-xs">
                        <StatusBadge tone={s.ok ? "success" : "warning"}>{s.ok ? "Đủ mới" : "Trễ"}</StatusBadge>
                        <span className="text-muted">{s.name}{s.age_hours !== null ? ` · ${s.age_hours} giờ trước` : ""}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>

            {staleRecs.length ? (
              <Notice tone="danger" title={`${staleRecs.length} đề xuất dựa trên cấu hình cũ, không thể áp dụng`} className="mt-4">
                Cấu hình chiến dịch đã đổi sau khi tạo đề xuất (ví dụ người dùng sửa trực tiếp trên nền tảng). Cần tạo đề xuất mới trên phiên bản v{d.config_version}.
              </Notice>
            ) : null}

            <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-3">
              <div className="min-w-0 space-y-4 xl:col-span-2">
                <Tabs<TabKey>
                  value={tab}
                  onChange={(v) => setF({ tab: v })}
                  tabs={[
                    { key: "overview", label: <span className="inline-flex items-center gap-1.5"><LayoutDashboard className="h-4 w-4" aria-hidden />Tổng quan</span> },
                    { key: "sets", label: <span className="inline-flex items-center gap-1.5"><Layers className="h-4 w-4" aria-hidden />Nhóm quảng cáo</span>, badge: <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{d.structure.sets}</span> },
                    { key: "ads", label: <span className="inline-flex items-center gap-1.5"><ImageIcon className="h-4 w-4" aria-hidden />Mẫu</span>, badge: <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{d.structure.ads}</span> },
                    { key: "history", label: <span className="inline-flex items-center gap-1.5"><HistoryIcon className="h-4 w-4" aria-hidden />Lịch sử</span> }
                  ]}
                />
                {tab === "history" ? (
                  <ApiState state={hist}>{(h) => <HistoryTab h={h} />}</ApiState>
                ) : (
                  <ApiState state={perf}>
                    {(p) =>
                      tab === "overview" ? (
                        <OverviewTab p={p} metric={metric} setMetric={setMetric} onSeeAds={() => setF({ tab: "ads" })} asOf={perf.meta?.data_as_of ?? null} />
                      ) : tab === "sets" ? (
                        <SetsTab rows={p.ad_sets} provider={d.provider} />
                      ) : (
                        <AdsTab rows={p.ads} note={p.ads_note} />
                      )
                    }
                  </ApiState>
                )}
              </div>

              <aside className="min-w-0 space-y-4" aria-label="Chẩn đoán và đề xuất">
                {perf.data ? (
                  <DiagnosisPanel g={perf.data.diagnosis} onAction={(a) => {
                    if (a.action === "create_budget_proposal") setShowBudget(true);
                    else if (a.action === "view_ads") setF({ tab: "ads" });
                    else if (a.action === "review") setF({ tab: "sets" });
                    else if (a.href) router.push(a.href);
                  }} canBudget={d.can.create_recommendation} />
                ) : (
                  <Card title="Chẩn đoán"><p className="text-sm text-muted">{perf.error ? perf.error.message : "Đang tính chẩn đoán từ số liệu..."}</p></Card>
                )}
                <Card title="Đề xuất đang mở" subtitle="Mở chi tiết để duyệt (S26). Đề xuất dựa trên cấu hình cũ không thể áp dụng.">
                  {d.open_recommendations.length ? (
                    <ul className="space-y-2">
                      {d.open_recommendations.map((r) => (
                        <li key={r.id}>
                          <Link href={`/recommendations/${r.id}`} className="block rounded-lg border border-border px-3 py-2.5 hover:border-primary/50 hover:bg-primary-soft/30">
                            <p className="text-sm font-semibold text-navy">{r.title}</p>
                            <p className="mt-1 flex flex-wrap items-center gap-1.5">
                              <StatusBadge tone={recTone(r.state)}>{r.state_label}</StatusBadge>
                              {r.stale ? <StatusBadge tone="danger" title={r.stale_reason ?? undefined}>Cấu hình đã đổi, không thể áp dụng</StatusBadge> : null}
                              {r.expired ? <StatusBadge tone="neutral">Đã quá hạn</StatusBadge> : null}
                              {!r.target_is_campaign ? <span className="text-[11px] text-muted">Đối tượng con</span> : null}
                            </p>
                            {r.stale_reason ? <p className="mt-1 text-xs text-danger">{r.stale_reason}</p> : r.blocked_reason ? <p className="mt-1 text-xs text-muted">{r.blocked_reason}</p> : null}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">Chưa có đề xuất đang mở cho chiến dịch này.</p>
                  )}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button variant="primary" icon={<Pencil className="h-4 w-4" />} disabledReason={d.can.create_recommendation} onClick={() => setShowBudget(true)}>Tạo đề xuất ngân sách</Button>
                    <Button icon={<AlertTriangle className="h-4 w-4" />} disabledReason={d.can.simulate_external_edit} onClick={() => setShowSim(true)}>Mô phỏng sửa ngoài hệ thống</Button>
                  </div>
                  <p className="mt-2 text-xs text-muted">Mô phỏng là thao tác minh hoạ: giả lập người dùng sửa ngân sách trực tiếp trên nền tảng để kiểm tra phát hiện lệch cấu hình.</p>
                </Card>
              </aside>
            </div>

            <ConfigModal d={d} open={showConfig} onClose={() => setShowConfig(false)} />
            <BudgetProposalModal d={d} open={showBudget} onClose={() => setShowBudget(false)} onDone={(recId) => {
              setShowBudget(false);
              reloadAll();
              toast.push({ tone: "success", title: "Đã tạo đề xuất ngân sách, đang chờ duyệt", detail: "Chưa có thay đổi nào trên nền tảng cho tới khi được duyệt và xác minh." });
              router.push(`/recommendations/${recId}`);
            }} onStale={() => { setShowBudget(false); reloadAll(); }} />
            <SimulateModal d={d} open={showSim} onClose={() => setShowSim(false)} onDone={(n) => {
              setShowSim(false);
              reloadAll();
              toast.push({ tone: "warning", title: "Đã mô phỏng sửa ngân sách ngoài hệ thống", detail: n ? `${n} đề xuất cũ không còn áp dụng được.` : "Không có đề xuất đang mở bị ảnh hưởng." });
            }} />
          </>
        );
      }}
    </ApiState>
  );
}

function OverviewTab({ p, metric, setMetric, onSeeAds, asOf }: { p: Performance; metric: ChartMetric; setMetric: (m: ChartMetric) => void; onSeeAds: () => void; asOf: string | null }) {
  const k = Object.fromEntries(p.kpis.map((x) => [x.key, x])) as Record<string, PerfKpi>;
  const top = ["platform_leads", "link_clicks", "ctr_link", "cost_per_qualified_lead"];
  const second = ["spend", "qualified_leads", "new_customers", "cost_per_new_customer"];
  const card = (key: string) => {
    const x = k[key];
    if (!x) return null;
    return (
      <MetricCard
        key={key}
        label={x.name}
        value={kpiText(x)}
        icon={KPI_ICON[key]}
        change={x.value === null || x.change_points !== undefined && x.change_points !== null ? undefined : p.compare ? x.change : undefined}
        tone={x.tone}
        changeLabel="so với kỳ trước"
        definition={{ formula: x.formula_vi ?? "", source: x.source_vi ?? undefined, na: x.na_condition_vi ?? undefined, asOf }}
        footnote={
          <>
            {x.value === null ? <p className="mt-1 text-xs text-muted">{x.na_reason}</p> : null}
            {x.change_points !== undefined && x.change_points !== null && p.compare ? <p className={x.tone === "good" ? "mt-1 text-[13px] text-success" : x.tone === "bad" ? "mt-1 text-[13px] text-danger" : "mt-1 text-[13px] text-muted"}>{x.change_points > 0 ? "+" : ""}{(x.change_points * 100).toFixed(2).replace(".", ",")} điểm % so với kỳ trước</p> : null}
            {p.compare && x.previous === null && x.previous_na_reason ? <p className="mt-1 text-xs text-muted">{x.previous_na_reason}</p> : null}
            {x.note ? <p className="mt-0.5 text-[11px] text-muted">{x.note}</p> : null}
          </>
        }
      />
    );
  };
  const labels = p.series.map((s) => shortDate(s.date));
  const seriesDef: Record<ChartMetric, { label: string; cur: (number | null)[]; prev: (number | null)[]; fmt: (v: number) => string; y: string }> = {
    spend: { label: "Chi tiêu", cur: p.series.map((s) => (s.spend_minor === null ? null : Number(s.spend_minor))), prev: p.series.map((s) => (s.prev_spend_minor === null ? null : Number(s.prev_spend_minor))), fmt: (v) => (v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 }), y: "Triệu đồng" },
    platform_leads: { label: "Lead nền tảng", cur: p.series.map((s) => s.platform_leads), prev: p.series.map((s) => s.prev_platform_leads), fmt: (v) => v.toLocaleString("vi-VN", { maximumFractionDigits: 0 }), y: "Lead" },
    qualified_leads: { label: "Lead đạt (CRM)", cur: p.series.map((s) => s.qualified_leads), prev: p.series.map((s) => s.prev_qualified_leads), fmt: (v) => v.toLocaleString("vi-VN", { maximumFractionDigits: 0 }), y: "Lead đạt" },
    ctr: { label: "CTR liên kết", cur: p.series.map((s) => s.ctr), prev: p.series.map((s) => s.prev_ctr), fmt: (v) => `${(v * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`, y: "%" }
  };
  const sd = seriesDef[metric];
  const hasPrev = Boolean(p.compare) && sd.prev.some((v) => v !== null);
  const topAds = [...p.ads].sort((a, b) => Number(b.spend_minor ?? -1) - Number(a.spend_minor ?? -1)).slice(0, 3);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-4">{top.map(card)}</div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-4">{second.map(card)}</div>
      <Card
        title="Diễn biến hiệu quả chiến dịch"
        subtitle={`${p.period.label}${p.compare ? ` · nét đứt: ${p.compare.label}` : ""}`}
        actions={<div className="max-w-full overflow-x-auto"><SegmentedControl<ChartMetric> label="Chỉ số biểu đồ" value={metric} onChange={setMetric} options={[{ key: "spend", label: "Chi tiêu" }, { key: "platform_leads", label: "Lead nền tảng" }, { key: "qualified_leads", label: "Lead đạt" }, { key: "ctr", label: "CTR" }]} /></div>}
      >
        <LineChart
          labels={labels}
          yLabel={sd.y}
          yFormat={sd.fmt}
          series={[
            { key: "cur", label: `${sd.label} ${p.period.label}`, color: "#0176D3", values: sd.cur, area: true },
            ...(hasPrev ? [{ key: "prev", label: `${sd.label} kỳ trước`, color: "#14B8C4", values: sd.prev, dashed: true }] : [])
          ]}
          summary={`${sd.label} theo ngày từ ${shortDate(p.period.start)} đến ${shortDate(p.period.end)}${hasPrev ? ", so với cùng số ngày kỳ trước" : ""}. Ngày thiếu số liệu để trống, không tính là 0.`}
        />
        <div className="mt-3 space-y-2">
          {p.definitions.comparable === false ? <Notice tone="warning" title="Không so sánh trực tiếp được">{p.definitions.comparable_note}</Notice> : <p className="text-xs text-muted">{p.definitions.comparable_note}. Attribution: {p.definitions.attribution.join(", ") || "N/A"}; cơ sở thời gian: {p.definitions.time_basis.join(", ") || "N/A"}.</p>}
          {p.maturity.immature_days.length && (metric === "qualified_leads" || metric === "spend") ? <Notice tone="info" title="Dữ liệu lead đạt chưa trưởng thành">{p.maturity.note} ({p.maturity.lag_source.toLowerCase()}).</Notice> : null}
          {p.compare && metric === "qualified_leads" && !hasPrev ? <p className="text-xs text-muted">Kỳ so sánh chưa có dữ liệu lead từ CRM nên không vẽ đường kỳ trước.</p> : null}
          {p.data_quality.missing_days.length ? <Notice tone="warning" title="Thiếu ngày số liệu">Ngày {p.data_quality.missing_days.map(shortDate).join(", ")} chưa có số liệu nền tảng; biểu đồ để trống, tổng là một phần.</Notice> : null}
        </div>
      </Card>
      <Card title="Hiệu quả mẫu quảng cáo" subtitle="Cấp quảng cáo, theo chi tiêu cao nhất" actions={<Button size="sm" variant="ghost" onClick={onSeeAds}>Xem tất cả mẫu</Button>}>
        <AdsTable rows={topAds} />
      </Card>
    </div>
  );
}

function AdsTable({ rows }: { rows: AdRow[] }) {
  const cols: Column<AdRow>[] = [
    { key: "name", header: "Mẫu quảng cáo", sticky: true, cell: (r) => (
      <div className="min-w-[200px]">
        <p className="font-semibold text-navy">{r.name}</p>
        <p className="text-xs font-normal text-muted">{r.creative ? `${r.creative.name}${r.creative.format ? ` · ${r.creative.format}` : ""}` : "Chưa liên kết mẫu"}</p>
      </div>
    ) },
    { key: "set", header: "Nhóm", hideable: true, cell: (r) => <span className="text-xs">{r.ad_set_name ?? "N/A"}</span> },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={deliveryTone(r.delivery_status)}>{r.delivery_label}</StatusBadge> },
    { key: "impressions", header: "Hiển thị", align: "right", cell: (r) => <Val v={r.impressions} reason={r.na_reason} fmt={(v) => number(v)} /> },
    { key: "clicks", header: "Click liên kết", align: "right", cell: (r) => <Val v={r.link_clicks} reason={r.na_reason} fmt={(v) => number(v)} /> },
    { key: "ctr", header: "CTR", align: "right", cell: (r) => <Val v={r.ctr} reason={r.na_reason ?? "Không có lượt hiển thị"} fmt={(v) => percent(v, 2)} /> },
    { key: "spend", header: "Chi tiêu", align: "right", cell: (r) => <Val v={r.spend_minor} reason={r.na_reason} fmt={(v) => moneyFull(v)} /> },
    { key: "ql", header: "Lead đạt", align: "right", hideable: true, cell: (r) => <NA reason={r.qualified_na_reason} /> },
    { key: "act", header: "Hành động", cell: (r) => r.creative ? (
      <Link href={`/creatives/${r.creative.id}`} className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-border-strong px-3 text-[13px] font-semibold text-primary hover:bg-primary-soft"><Eye className="h-3.5 w-3.5" aria-hidden />Xem mẫu</Link>
    ) : <span className="text-xs text-muted">Không có mẫu</span> }
  ];
  return (
    <DataTable
      caption="Hiệu quả từng mẫu quảng cáo"
      columns={cols}
      rows={rows}
      rowKey={(r) => r.id}
      dense
      empty={<p className="py-6 text-center text-sm text-muted">Chiến dịch chưa có quảng cáo.</p>}
      mobileCard={(r) => (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2"><p className="font-semibold text-navy">{r.name}</p><StatusBadge tone={deliveryTone(r.delivery_status)}>{r.delivery_label}</StatusBadge></div>
          <p className="text-xs text-muted">Chi tiêu {moneyOrNA(r.spend_minor)} · CTR {r.ctr === null ? "N/A" : percent(r.ctr, 2)}</p>
        </div>
      )}
    />
  );
}

function AdsTab({ rows, note }: { rows: AdRow[]; note: string }) {
  return (
    <Card title="Mẫu quảng cáo" subtitle={note}>
      <AdsTable rows={rows} />
      <p className="mt-2 text-xs text-muted">CTR liên kết = click liên kết / lượt hiển thị của từng mẫu. Lead đạt theo mẫu là N/A vì CRM chưa gắn lead tới cấp quảng cáo.</p>
    </Card>
  );
}

function SetsTab({ rows, provider }: { rows: AdSetRow[]; provider: string }) {
  const cols: Column<AdSetRow>[] = [
    { key: "name", header: provider === "meta" ? "Nhóm quảng cáo (ad set)" : provider === "google" ? "Nhóm quảng cáo / asset group" : "Nhóm quảng cáo (ad group)", sticky: true, cell: (r) => (
      <div className="min-w-[200px]"><p className="font-semibold text-navy">{r.name}</p>{r.audience ? <p className="text-xs font-normal text-muted">{r.audience}</p> : null}</div>
    ) },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={deliveryTone(r.delivery_status)}>{r.delivery_label}</StatusBadge> },
    { key: "learning", header: "Trạng thái học", hideable: true, cell: (r) => r.learning_label ? <span className="text-xs">{r.learning_label}</span> : <NA reason="Nền tảng không trả trạng thái học" /> },
    { key: "ads", header: "Mẫu đang chạy", align: "right", cell: (r) => `${r.active_ads}/${r.ads}` },
    { key: "spend", header: "Chi tiêu", align: "right", cell: (r) => <Val v={r.spend_minor} reason={r.na_reason} fmt={(v) => moneyFull(v)} /> },
    { key: "impressions", header: "Hiển thị", align: "right", cell: (r) => <Val v={r.impressions} reason={r.na_reason} fmt={(v) => number(v)} /> },
    { key: "clicks", header: "Click liên kết", align: "right", cell: (r) => <Val v={r.link_clicks} reason={r.na_reason} fmt={(v) => number(v)} /> },
    { key: "ctr", header: "CTR", align: "right", cell: (r) => <Val v={r.ctr} reason={r.na_reason ?? "Không có lượt hiển thị"} fmt={(v) => percent(v, 2)} /> }
  ];
  return (
    <Card title="Nhóm quảng cáo" subtitle="Số liệu tổng hợp từ các quảng cáo con (ad-level); CTR nhóm = tổng click / tổng hiển thị">
      <DataTable caption="Nhóm quảng cáo của chiến dịch" columns={cols} rows={rows} rowKey={(r) => r.id} dense empty={<p className="py-6 text-center text-sm text-muted">Chiến dịch chưa có nhóm quảng cáo.</p>} mobileCard={(r) => (
        <div><p className="font-semibold text-navy">{r.name}</p><p className="text-xs text-muted">Chi tiêu {moneyOrNA(r.spend_minor)} · CTR {r.ctr === null ? "N/A" : percent(r.ctr, 2)}</p></div>
      )} />
    </Card>
  );
}

function HistoryTab({ h }: { h: History }) {
  const changeTitle = (c: ConfigChange) => `${c.field_label}: ${budgetValue(c.field, c.before_value)} → ${budgetValue(c.field, c.after_value)}`;
  return (
    <div className="space-y-4">
      <Card title="Thay đổi cấu hình" subtitle="Nguồn: người sửa trực tiếp, tự động của nền tảng, hệ thống (gateway)">
        {h.config_changes.length ? (
          <ol className="space-y-3">
            {h.config_changes.map((c) => (
              <li key={c.id} className="rounded-lg border border-border px-3 py-2.5">
                <p className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={SOURCE_TONE[c.source] ?? "neutral"}>{c.source_label}</StatusBadge>
                  {c.simulated ? <StatusBadge tone="ai" icon={false}>Mô phỏng</StatusBadge> : null}
                  <span className="text-xs text-muted">{dateTime(c.occurred_at)} · v{c.config_version}</span>
                </p>
                <p className="mt-1 text-sm font-semibold text-navy">{changeTitle(c)}</p>
                <p className="text-xs text-muted">{c.entity_name}{c.actor ? ` · ${c.actor}` : ""}</p>
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-muted">Chưa có thay đổi cấu hình được ghi nhận.</p>}
      </Card>
      <Card title="Lệnh thực thi" subtitle="Chỉ trạng thái Đã xác minh mới là đã áp dụng trên nền tảng">
        {h.action_plans === null ? <p className="text-sm text-muted">{h.action_plans_hidden_reason}</p> : h.action_plans.length ? (
          <ul className="space-y-3">
            {h.action_plans.map((p) => (
              <li key={p.id} className="rounded-lg border border-border px-3 py-2.5">
                <p className="text-sm font-semibold text-navy">{p.title}</p>
                <p className="text-xs text-muted">{dateTime(p.created_at)} · {p.actor_kind === "rule" ? "Quy tắc" : p.actor_kind === "human" ? "Người duyệt" : p.actor_kind} · {p.id}</p>
                <ul className="mt-1.5 space-y-1">
                  {p.operations.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-2 text-xs">
                      <OperationStateBadge state={o.state} />
                      <span>{o.target_name}</span>
                      {o.error_message ? <span className="text-danger">{o.error_message}</span> : null}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có lệnh thực thi nào cho chiến dịch này.</p>}
      </Card>
      {h.rule_runs?.length ? (
        <Card title="Quy tắc tự động đã đánh giá">
          <ul className="space-y-2 text-sm">
            {h.rule_runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={r.result === "acted" ? "success" : r.result === "blocked" ? "danger" : r.result === "would_act" ? "warning" : "neutral"}>{r.result === "acted" ? "Đã tạo lệnh" : r.result === "would_act" ? "Chạy thử: sẽ hành động" : r.result === "blocked" ? "Bị chặn" : "Không kích hoạt"}</StatusBadge>
                <span className="font-semibold text-navy">{r.rule_name}</span>
                <span className="text-xs text-muted">{dateTime(r.occurred_at)} · {(r.reasons ?? []).join("; ")}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card title="Đề xuất liên quan">
        {h.recommendations.length ? (
          <ul className="space-y-1.5 text-sm">
            {h.recommendations.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={recTone(r.state)}>{r.state_label}</StatusBadge>
                <Link href={`/recommendations/${r.id}`} className="font-semibold text-navy hover:text-primary">{r.title}</Link>
                <span className="text-xs text-muted">{r.created_by} · {dateTime(r.created_at)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có đề xuất.</p>}
      </Card>
      <Card title="Nhật ký kiểm toán">
        {h.audit === null ? <p className="text-sm text-muted">{h.audit_hidden_reason}</p> : h.audit.length ? (
          <AuditTimeline items={h.audit.map((a) => ({ at: dateTime(a.occurred_at), title: a.summary, actor: a.actor_name ?? undefined, detail: `${a.action} · ${a.object_type} ${a.object_id}` }))} />
        ) : <p className="text-sm text-muted">Chưa có sự kiện kiểm toán.</p>}
      </Card>
    </div>
  );
}

function DiagnosisPanel({ g, onAction, canBudget }: { g: Diagnosis; onAction: (a: Diagnosis["recommended_next_step"]) => void; canBudget: string | null }) {
  const tone: Tone = g.tone === "success" ? "success" : g.tone === "danger" ? "danger" : g.tone === "warning" ? "warning" : "info";
  const next = g.recommended_next_step;
  const nextDisabled = next.action === "create_budget_proposal" ? canBudget : next.action === "monitor" ? "Chưa cần hành động, tiếp tục theo dõi" : null;
  return (
    <Card
      title={<span className="inline-flex items-center gap-1.5"><Sparkles className="h-4 w-4 text-ai" aria-hidden />Chẩn đoán</span>}
      subtitle="Tính xác định từ dữ liệu theo quy tắc, không phải xác suất do AI tự đánh giá"
      actions={<StatusBadge tone={tone}>{g.headline}</StatusBadge>}
    >
      <section aria-label="Quan sát">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">Quan sát từ dữ liệu</p>
        <ul className="mt-1.5 space-y-1.5 text-sm">
          {g.observed_facts.map((o) => <li key={o.key} className="leading-snug">{o.statement} <span className="text-[11px] text-muted">({o.source})</span></li>)}
        </ul>
      </section>
      {g.hypotheses.length ? (
        <section aria-label="Giả thuyết" className="mt-4">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Giả thuyết cần kiểm chứng</p>
          <ul className="mt-1.5 space-y-2 text-sm">
            {g.hypotheses.map((h, i) => (
              <li key={i} className="flex items-start gap-2">
                <StatusBadge tone="ai" icon={false} className="mt-0.5 shrink-0">{h.label}</StatusBadge>
                <span className="leading-snug">{h.statement}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="Bằng chứng còn thiếu" className="mt-4">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">Bằng chứng còn thiếu</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-text">
          {g.missing_evidence.map((m, i) => <li key={i}>{m}</li>)}
        </ul>
      </section>
      <section aria-label="Độ tin cậy" className="mt-4 rounded-lg bg-subtle px-3 py-2.5">
        <p className="text-sm"><b className="text-navy">Độ tin cậy: {g.confidence.level}</b></p>
        <p className="mt-0.5 text-xs text-muted">{g.confidence_reason}</p>
      </section>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-semibold text-primary">Nguồn bằng chứng ({g.evidence_refs.length})</summary>
        <ul className="mt-2 space-y-1 text-xs text-muted">
          {g.evidence_refs.map((e) => <li key={e.ref}><span className="text-text">{e.label}</span>{e.snapshot_id ? ` · snapshot ${e.snapshot_id}` : ""}</li>)}
        </ul>
      </details>
      <div className="mt-4 border-t border-border pt-3">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">Bước tiếp theo đề xuất</p>
        <p className="mt-1 text-sm text-text">{next.detail}</p>
        <div className="mt-2">
          <Button variant="primary" size="sm" icon={next.href ? <ArrowUpRight className="h-4 w-4" /> : undefined} disabledReason={nextDisabled} onClick={() => onAction(next)}>{next.label}</Button>
        </div>
      </div>
    </Card>
  );
}

function ConfigModal({ d, open, onClose }: { d: CampaignDetail; open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Kiểm tra cấu hình và khả năng" size="lg">
      <div className="space-y-4 text-sm">
        <KeyValue items={[
          { label: "Phiên bản cấu hình", value: `v${d.config_version}` },
          { label: "Mã băm cấu hình", value: <span className="font-mono text-xs">{d.config_hash}</span> },
          { label: "Chiến lược giá thầu", value: d.bid_strategy ?? "N/A" },
          { label: "Tài khoản", value: `${d.account.name} (${d.account.external_id})` },
          { label: "Kết nối", value: `${d.account.connection_label}${d.account.write_enabled ? "" : ", không có quyền ghi"}` },
          { label: "Kiểm tra quyền lần cuối", value: d.capability_checked_at ? `${dateTime(d.capability_checked_at)} (hết hạn ${dateTime(d.capability_expires_at)})` : "Chưa kiểm tra" },
          { label: "Chính sách đang áp dụng", value: d.policy ? `v${d.policy.version} · ${d.policy.allowed_actions.join(", ")}` : "Chưa có" }
        ]} />
        <div>
          <p className="mb-2 font-semibold text-navy">Ma trận khả năng (capability)</p>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {d.capabilities.map((c) => (
              <li key={c.key} className="rounded border border-border px-3 py-2">
                <p className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{c.label}</span><StatusBadge tone={capTone(c.state)}>{CAP_STATE_LABEL[c.state] ?? c.state}</StatusBadge></p>
                <p className="mt-0.5 text-xs text-muted">{c.reason}</p>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">Trạng thái chưa xác định không được coi là hỗ trợ. Nút thao tác phụ thuộc khả năng sẽ bị khoá kèm lý do.</p>
        </div>
      </div>
    </Modal>
  );
}

function BudgetProposalModal({ d, open, onClose, onDone, onStale }: { d: CampaignDetail; open: boolean; onClose: () => void; onDone: (id: string) => void; onStale: () => void }) {
  const toast = useToast();
  const [value, setValue] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [hours, setHours] = React.useState("72");
  React.useEffect(() => {
    if (open) {
      setValue(d.daily_budget_minor ?? "");
      setReason("");
      setHours("72");
    }
  }, [open, d.daily_budget_minor]);
  const create = useAction(async (key: string) => (await api.post<{ id: string; state: string }>("/recommendations", {
    kind: "UPDATE_DAILY_BUDGET",
    target_id: d.id,
    before: { daily_budget_minor: d.daily_budget_minor, currency: d.currency },
    after: { daily_budget_minor: value, currency: d.currency },
    expected_config_version: d.config_version,
    evidence_snapshot_id: d.evidence_snapshot_id,
    policy_version: d.policy?.version,
    reason: reason.trim(),
    evaluation_after_hours: Number(hours)
  }, key)).data);
  const cur = d.daily_budget_minor ? BigInt(d.daily_budget_minor) : 0n;
  const valid = /^\d{1,15}$/.test(value) && BigInt(value) > 0n;
  const next = valid ? BigInt(value) : null;
  const deltaPct = next !== null && cur > 0n ? Number(next - cur) / Number(cur) : null;
  const maxDaily = d.policy?.max_daily_budget_minor ? BigInt(d.policy.max_daily_budget_minor) : null;
  const overCeiling = next !== null && maxDaily !== null && next > maxDaily;
  const overDelta = deltaPct !== null && d.policy?.max_delta_pct !== null && d.policy?.max_delta_pct !== undefined && Math.abs(deltaPct) > d.policy.max_delta_pct;
  const hoursOk = /^\d+$/.test(hours) && Number(hours) >= 1 && Number(hours) <= 1440;
  const blocked = !valid ? "Nhập ngân sách ngày là số nguyên dương (đồng)" : next === cur ? "Ngân sách mới trùng ngân sách hiện tại" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : !hoursOk ? "Thời gian đánh giá từ 1 đến 1440 giờ" : null;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Tạo đề xuất ngân sách: ${d.name}`}
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button variant="primary" loading={create.pending} disabledReason={blocked} onClick={async () => {
            const r = await create.run();
            if (r) onDone(r.id);
            else if (create.error) {
              toast.push({ tone: "danger", title: create.error.message, detail: create.error.code === "STALE_CONFIGURATION" ? "Cấu hình vừa thay đổi, đã tải lại dữ liệu mới." : create.error.requestId ? `Mã yêu cầu ${create.error.requestId}` : undefined });
              if (create.error.code === "STALE_CONFIGURATION") onStale();
            }
          }}>Gửi đề xuất chờ duyệt</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Notice tone="info">Đề xuất chỉ được thực thi sau khi người khác duyệt và gateway kiểm tra lại. Gắn với cấu hình v{d.config_version}, snapshot {d.evidence_snapshot_id ?? "N/A"}, chính sách v{d.policy?.version ?? "N/A"}.</Notice>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-subtle/60 px-4 py-3">
            <p className="text-xs text-muted">Ngân sách ngày hiện tại</p>
            <p className="text-lg font-bold text-navy">{moneyOrNA(d.daily_budget_minor)}</p>
          </div>
          <Field label="Ngân sách ngày đề xuất" htmlFor="new-budget" required error={value && !valid ? "Số nguyên dương, đơn vị đồng" : null} hint={deltaPct !== null ? `Thay đổi ${deltaPct > 0 ? "+" : ""}${(deltaPct * 100).toFixed(1).replace(".", ",")}%/ngày` : undefined}>
            <Input id="new-budget" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ""))} suffix="đ" invalid={Boolean(value) && !valid} />
          </Field>
        </div>
        {overCeiling || overDelta ? (
          <Notice tone="warning" title="Vượt giới hạn chính sách">
            {overCeiling ? `Trần ngân sách ngày theo chính sách là ${moneyFull(d.policy!.max_daily_budget_minor)}. ` : ""}
            {overDelta ? `Mức thay đổi tối đa mỗi lần là ${Math.round((d.policy!.max_delta_pct ?? 0) * 100)}%. ` : ""}
            Đề xuất vẫn được tạo nhưng sẽ không qua bước kiểm tra khi duyệt.
          </Notice>
        ) : null}
        <p className="text-xs text-muted">Tăng ngân sách ngày không đồng nghĩa chi thêm cố định cùng số đó trong toàn tháng.</p>
        <Field label="Lý do" htmlFor="reason" required>
          <Textarea id="reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Căn cứ từ số liệu đã trưởng thành, ví dụ chi phí lead đạt so với trần kế hoạch" />
        </Field>
        <Field label="Đánh giá lại sau (giờ)" htmlFor="eval-hours" hint="Theo độ trễ chuyển đổi thực tế của chiến dịch">
          <Input id="eval-hours" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/[^\d]/g, ""))} className="w-32" />
        </Field>
      </div>
    </Modal>
  );
}

function SimulateModal({ d, open, onClose, onDone }: { d: CampaignDetail; open: boolean; onClose: () => void; onDone: (staleCount: number) => void }) {
  const toast = useToast();
  const [value, setValue] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setValue("");
      setReason("");
    }
  }, [open]);
  const sim = useAction(async (key: string) => (await api.post<{ stale_recommendations: string[]; config_version_after: number }>(`/campaigns/${d.id}/simulate-external-edit`, { daily_budget_minor: value, expected_config_version: d.config_version, reason: reason.trim() }, key)).data);
  const valid = /^\d{1,15}$/.test(value) && BigInt(value) > 0n;
  const blocked = !valid ? "Nhập ngân sách ngày mới (số nguyên dương)" : value === d.daily_budget_minor ? "Ngân sách mới trùng ngân sách hiện tại" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  const affected = d.open_recommendations.filter((r) => r.target_is_campaign && !r.stale);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Mô phỏng người dùng sửa ngân sách trực tiếp trên nền tảng"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button variant="warning" loading={sim.pending} disabledReason={blocked} onClick={async () => {
            const r = await sim.run();
            if (r) onDone(r.stale_recommendations.length);
            else if (sim.error) toast.push({ tone: "danger", title: sim.error.message, detail: sim.error.requestId ? `Mã yêu cầu ${sim.error.requestId}` : undefined });
          }}>Ghi nhận thay đổi mô phỏng</Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <Notice tone="warning" title="Chỉ dùng cho dữ liệu minh hoạ">
          Thao tác này giả lập một người sửa ngân sách ngay trên {d.provider_label} (ngoài hệ thống). Hệ thống ghi thay đổi nguồn &quot;Người sửa trực tiếp&quot;, tăng phiên bản cấu hình lên v{d.config_version + 1}. Mọi đề xuất dựa trên v{d.config_version} sẽ không thể áp dụng.
        </Notice>
        {affected.length ? (
          <div>
            <p className="font-semibold text-navy">Đề xuất sẽ bị ảnh hưởng ({affected.length})</p>
            <ul className="mt-1 list-disc pl-5 text-xs text-muted">{affected.map((r) => <li key={r.id}>{r.title}</li>)}</ul>
          </div>
        ) : <p className="text-xs text-muted">Không có đề xuất đang mở trên chiến dịch này.</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-subtle/60 px-4 py-3"><p className="text-xs text-muted">Ngân sách hiện tại</p><p className="text-lg font-bold text-navy">{moneyOrNA(d.daily_budget_minor)}</p></div>
          <Field label="Ngân sách người dùng đã sửa" htmlFor="sim-budget" required>
            <Input id="sim-budget" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ""))} suffix="đ" />
          </Field>
        </div>
        <Field label="Lý do mô phỏng" htmlFor="sim-reason" required>
          <Textarea id="sim-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: kiểm tra phát hiện lệch cấu hình khi sửa trực tiếp trên Ads Manager" />
        </Field>
      </div>
    </Modal>
  );
}

