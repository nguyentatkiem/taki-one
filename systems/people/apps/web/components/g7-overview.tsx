"use client";
/**
 * S01 Tổng quan nhân sự (bố cục PEOPLE_01): 4 thẻ KPI, xu hướng chi phí nhân sự 6 tháng (cột + đường),
 * cơ cấu nhân sự theo đơn vị, hồ sơ chờ phê duyệt theo phạm vi, ưu tiên điều hành. Bộ lọc kỳ/đơn vị lưu URL.
 * Quỹ lương chỉ hiển thị khi máy chủ trả (quyền tổng hợp); không suy ra hiệu suất từ thời gian online.
 */
import * as React from "react";
import Link from "next/link";
import { AlertCircle, BarChart3, CalendarCheck, CheckCircle2, ChevronRight, ClipboardList, Clock3, CreditCard, Database, FileText, Info, Layers, Plane, Target, Users, Zap } from "lucide-react";
import { Card, EmptyState, Select, cn } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { F01Hero, F01Workspace, type F01Tab } from "@/components/f01-layout";
import { useApi, useUrlState, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ComboChart, ExportButton, KpiTile, PeriodPicker, defaultPeriodFromSession, monthShort, num, pct, signedPct, ty, usePeriodOptions } from "@/components/g7-common";

interface Overview {
  period: string;
  unit_id: string | null;
  privacy_threshold: number;
  headcount: { value: number; prev: number; delta: number; change: string | null; as_of: string; definition: string };
  fte: { value: string; definition: string };
  exceptions: { open: number; prev_open: number; delta: number; by_category: { category: string; label: string; count: number }[]; period_status: string | null; href: string };
  gross_forecast: { value: string | null; prev: string | null; change: string | null; run_id: string | null; run_status: string | null; final: boolean; source: string; population: number | null } | null;
  cost_trend: { period: string; employer_cost: string | null; gross: string | null; source: string | null; source_label: string; final: boolean }[] | null;
  revenue_ratio: { value: null; reason: string };
  kpi_coverage: { value: string | null; numerator: number; denominator: number; prev: string | null; reason_null: string | null; definition: string };
  unit_mix: { rows: { unit_id: string; name: string; headcount: number; share: string | null; suppressed: boolean }[]; total: number; suppressed_groups: number };
  approvals: { total: number; groups: { key: string; label: string; description: string; href: string; count: number }[] };
  priorities: { key: string; tone: "danger" | "warning" | "info" | "success"; title: string; detail: string; href: string }[];
}

interface RefUnit { id: string; name: string; parent_id: string | null }

const GROUP_ICON: Record<string, React.ReactNode> = {
  time: <Clock3 className="h-6 w-6" aria-hidden />,
  leave: <Plane className="h-6 w-6" aria-hidden />,
  overtime: <CalendarCheck className="h-6 w-6" aria-hidden />,
  payroll: <CreditCard className="h-6 w-6" aria-hidden />,
  people: <FileText className="h-6 w-6" aria-hidden />,
  performance: <Target className="h-6 w-6" aria-hidden />,
  other: <ClipboardList className="h-6 w-6" aria-hidden />
};

const PRIORITY_STYLE: Record<string, { box: string; title: string; icon: React.ReactNode }> = {
  danger: { box: "border-danger/25 bg-danger-soft", title: "text-danger", icon: <AlertCircle className="h-6 w-6 text-danger" aria-hidden /> },
  warning: { box: "border-warning/25 bg-warning-soft", title: "text-warning", icon: <Layers className="h-6 w-6 text-warning" aria-hidden /> },
  info: { box: "border-primary/20 bg-primary-soft", title: "text-primary", icon: <Info className="h-6 w-6 text-primary" aria-hidden /> },
  success: { box: "border-success/25 bg-success-soft", title: "text-success", icon: <CheckCircle2 className="h-6 w-6 text-success" aria-hidden /> }
};

function Trend({ v, unit, invert }: { v: number; unit: string; invert?: boolean }) {
  if (v === 0) return <span className="text-muted">Không đổi so với tháng trước</span>;
  const good = invert ? v < 0 : v > 0;
  return <span className={good ? "text-success" : "text-danger"}>{v > 0 ? "↗ +" : "↘ "}{v} {unit}</span>;
}

export function OverviewView() {
  const { session, can } = useSession();
  const periods = usePeriodOptions(12);
  const [f, setF] = useUrlState({ period: "", unit_id: "", tab: "" });
  const tab: F01Tab = f.tab === "costs" ? "costs" : "overview";
  const period = f.period || defaultPeriodFromSession(session?.now);
  const state = useApi<Overview>(session ? `/overview${qs({ period, unit_id: f.unit_id || null })}` : null);
  const ref = useApi<{ units: RefUnit[] }>(session ? "/reference" : null);
  const units = (ref.data?.units ?? []).filter((u) => u.parent_id);
  const exportReason = !can("report.export") ? "Bạn không có quyền xuất báo cáo" : null;

  return (
    <div className="space-y-5">
      <F01Hero
        tab={tab}
        onTab={(t) => setF({ tab: t === "overview" ? null : t })}
        period={period}
        controls={<>
          <label className="inline-flex items-center gap-2">
            <span className="sr-only">Lọc đơn vị</span>
            <Select aria-label="Lọc đơn vị" value={f.unit_id} onChange={(e) => setF({ unit_id: e.target.value || null })} className="h-10 min-w-[180px]">
              <option value="">Tất cả đơn vị</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
          </label>
          <PeriodPicker value={period} onChange={(v) => setF({ period: v })} options={periods} />
          <ExportButton kind="overview_summary" period={period} unitId={f.unit_id || null} disabledReason={exportReason} />
        </>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => tab === "overview" ? <F01Workspace d={d} period={period} unitId={f.unit_id || null} /> : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <KpiTile icon={<Users className="h-6 w-6" aria-hidden />} label="Nhân sự đang làm" value={d.headcount.value} hint={<Trend v={d.headcount.delta} unit={`người${d.headcount.change ? ` (${signedPct(d.headcount.change)})` : ""} so với tháng trước`} />} definition={{ formula: d.headcount.definition, source: "Hồ sơ nhân sự và phân công theo hiệu lực", asOf: d.headcount.as_of.split("-").reverse().join("/") }} href={`/employees${f.unit_id ? `?unit_id=${f.unit_id}` : ""}`} />
              <KpiTile icon={<ClipboardList className="h-6 w-6" aria-hidden />} iconClass="bg-warning-soft text-warning" label="Hồ sơ công cần xử lý" value={d.exceptions.open} hint={<Trend v={d.exceptions.delta} unit={`hồ sơ so với tháng trước (${d.exceptions.prev_open})`} invert />} definition={{ formula: "Ngoại lệ công của kỳ còn mở hoặc đã giải trình chờ duyệt, trong phạm vi của bạn", source: "Ngoại lệ chấm công", asOf: period }} href={d.exceptions.href} />
              <KpiTile icon={<Database className="h-6 w-6" aria-hidden />} iconClass="bg-success-soft text-success" label="Quỹ gross dự kiến" redacted={!d.gross_forecast} value={d.gross_forecast?.value ? ty(d.gross_forecast.value) : "N/A"} hint={d.gross_forecast ? (d.gross_forecast.change ? <span className={Number(d.gross_forecast.change) > 0 ? "text-success" : "text-danger"}>{signedPct(d.gross_forecast.change)} so với tháng trước ({ty(d.gross_forecast.prev)})</span> : <span>{d.gross_forecast.source}</span>) : "Cần quyền xem tổng quỹ lương"} definition={{ formula: "Tổng gross của kỳ lương thường; khác chi phí doanh nghiệp và khác thực nhận", source: d.gross_forecast?.source ?? "Bảng lương kỳ", na: "Chưa có bảng lương của kỳ, nhóm dưới ngưỡng riêng tư, hoặc bạn không có quyền tổng hợp", asOf: period }} />
              <KpiTile icon={<Target className="h-6 w-6" aria-hidden />} iconClass="bg-cyan-soft text-navy" label="KPI có đủ dữ liệu" value={pct(d.kpi_coverage.value, 0)} hint={d.kpi_coverage.value === null ? d.kpi_coverage.reason_null : <span>{d.kpi_coverage.numerator}/{d.kpi_coverage.denominator} thẻ KPI{d.kpi_coverage.prev !== null ? ` · tháng trước ${pct(d.kpi_coverage.prev, 0)}` : ""}</span>} definition={{ formula: d.kpi_coverage.definition, source: "Thẻ KPI và quan sát chỉ số", na: "Chưa có thẻ KPI của kỳ trong phạm vi", asOf: period }} href="/performance/scorecards" />
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.75fr_1fr]">
              <Card title="Xu hướng chi phí nhân sự theo tháng" icon={<BarChart3 className="h-5 w-5" aria-hidden />} subtitle="Cột: chi phí doanh nghiệp (gross + phần doanh nghiệp đóng). Đường: quỹ gross.">
                {d.cost_trend ? (
                  <>
                    <ComboChart
                      points={d.cost_trend.map((p) => ({ label: monthShort(p.period), bar: p.employer_cost === null ? null : Number(p.employer_cost) / 1e9, line: p.gross === null ? null : Number(p.gross) / 1e9, barLabel: p.employer_cost === null ? undefined : (Number(p.employer_cost) / 1e9).toLocaleString("vi-VN", { maximumFractionDigits: 2, minimumFractionDigits: 2 }), lineLabel: p.gross === null ? undefined : (Number(p.gross) / 1e9).toLocaleString("vi-VN", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) }))}
                      barName="Chi phí doanh nghiệp (tỷ đồng)"
                      lineName="Quỹ gross (tỷ đồng)"
                      barFormat={(v) => v.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}
                      lineFormat={(v) => v.toLocaleString("vi-VN", { maximumFractionDigits: 2 })}
                      summary={`Chi phí doanh nghiệp 6 tháng: ${d.cost_trend.map((p) => `${monthShort(p.period)} ${ty(p.employer_cost)}`).join(", ")}`}
                    />
                    <ul className="mt-2 space-y-0.5 text-xs text-muted">
                      {[...new Set(d.cost_trend.map((p) => p.source_label))].map((s) => <li key={s}>• Nguồn: {s}</li>)}
                      <li>• Tỷ lệ chi phí/doanh thu: {d.revenue_ratio.reason}</li>
                    </ul>
                  </>
                ) : (
                  <EmptyState title={d.gross_forecast ? "Xu hướng chi phí chỉ hiển thị ở phạm vi toàn pháp nhân" : "Đã ẩn theo quyền"} description={d.gross_forecast ? "Bỏ lọc đơn vị để xem xu hướng." : "Máy chủ không gửi số liệu chi phí khi bạn không có quyền xem tổng quỹ lương."} />
                )}
              </Card>
              <Card title="Cơ cấu nhân sự theo đơn vị" icon={<Users className="h-5 w-5" aria-hidden />}>
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <caption className="sr-only">Cơ cấu nhân sự theo khối</caption>
                    <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2.5 text-left font-semibold text-navy">Đơn vị</th><th scope="col" className="px-3 py-2.5 text-right font-semibold text-navy">Số nhân sự</th><th scope="col" className="px-3 py-2.5 text-right font-semibold text-navy">Tỷ trọng</th></tr></thead>
                    <tbody>
                      {d.unit_mix.rows.map((u) => (
                        <tr key={u.unit_id} className="border-t border-border">
                          <td className="px-3 py-2.5">{u.suppressed ? <span className="text-muted">{u.name}</span> : <Link className="hover:text-primary hover:underline" href={`/overview?period=${period}&unit_id=${u.unit_id}`} onClick={(e) => { e.preventDefault(); setF({ unit_id: u.unit_id }); }}>{u.name}</Link>}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{u.headcount}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{pct(u.share)}</td>
                        </tr>
                      ))}
                      <tr className="border-t border-border bg-primary-soft font-bold text-navy"><td className="px-3 py-2.5">Tổng cộng</td><td className="px-3 py-2.5 text-right tabular-nums">{d.unit_mix.total}</td><td className="px-3 py-2.5 text-right">{d.unit_mix.total ? "100,0%" : "N/A"}</td></tr>
                    </tbody>
                  </table>
                </div>
                {d.unit_mix.suppressed_groups ? <p className="mt-2 text-xs text-muted">Đã ẩn/gộp {d.unit_mix.suppressed_groups} nhóm dưới {d.privacy_threshold} người.</p> : null}
                <p className="mt-2 text-xs text-muted">FTE cuối kỳ: <b className="text-navy">{num(d.fte.value)}</b> (khác số người)</p>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title="Hồ sơ chờ phê duyệt" icon={<FileText className="h-5 w-5" aria-hidden />} actions={<span className="rounded-md border border-border bg-subtle px-2.5 py-1 text-sm">Tổng: <b className="text-primary">{d.approvals.total}</b> hồ sơ</span>}>
                {d.approvals.groups.length ? (
                  <ul className="space-y-2.5">
                    {d.approvals.groups.map((g) => (
                      <li key={g.key} className="flex items-center gap-3 rounded-lg bg-subtle/70 p-3">
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-surface text-primary">{GROUP_ICON[g.key] ?? GROUP_ICON.other}</span>
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-navy">{g.label} <span className="text-muted">•</span> {g.count}</p>
                          <p className="truncate text-sm text-muted">{g.description}</p>
                        </div>
                        <Link href={g.href} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/40 bg-surface px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary-soft">Xem &amp; xử lý<ChevronRight className="h-4 w-4" aria-hidden /></Link>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Không có hồ sơ chờ duyệt trong phạm vi của bạn" />}
              </Card>
              <Card title="Ưu tiên điều hành" icon={<Zap className="h-5 w-5" aria-hidden />}>
                {d.priorities.length ? (
                  <ul className="space-y-2.5">
                    {d.priorities.map((p) => {
                      const st = PRIORITY_STYLE[p.tone];
                      return (
                        <li key={p.key} className={cn("flex items-center gap-3 rounded-lg border p-3", st.box)}>
                          <span className="shrink-0">{st.icon}</span>
                          <div className="min-w-0 flex-1">
                            <p className={cn("font-bold", st.title)}>{p.title}</p>
                            <p className="text-sm text-text">{p.detail}</p>
                          </div>
                          <Link href={p.href} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/40 bg-surface px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary-soft">Xem chi tiết<ChevronRight className="h-4 w-4" aria-hidden /></Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : <EmptyState title="Không có việc ưu tiên trong kỳ" />}
              </Card>
            </div>
            <p className="flex items-center gap-2 text-sm italic text-muted"><Info className="h-4 w-4" aria-hidden />Số liệu minh hoạ. KPI không tự quyết định lương hoặc kỷ luật; không suy ra hiệu suất từ thời gian online.</p>
          </>
        )}
      </ApiState>
    </div>
  );
}
