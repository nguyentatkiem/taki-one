"use client";
/**
 * M02 Tổng quan sales: kỳ báo cáo, đội sales, doanh số chốt, tiền thực thu, pipeline mở, tỷ lệ thắng, việc quá hạn.
 * Mỗi chỉ số mở đúng danh sách nguồn cùng bộ lọc và thời điểm cập nhật (drill-down); phân biệt chưa đủ dữ liệu với 0 (AC21, AC23).
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, ListChecks } from "lucide-react";
import { Button, Card, ColumnChart, EmptyState, Notice, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { PersonLabel, type MemberLite } from "@/components/common";
import { DrillDrawer, KpiTile, ReportFilterBar, SimpleTable, hm, moneyFull, moneyText, pctText, toneOf, useReportFilters, type Definition, type Filters, type Risk, type TeamOpt } from "@/components/g6-report";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy } from "@/lib/format";

interface Dashboard {
  filters: Filters;
  teams: TeamOpt[];
  metrics: {
    closed_revenue: { value: string; currency: string; count: number; won_count: number; missing_amount: { id: string; code: string }[] };
    cash_collected: { value: string | null; currency: string; count: number; reason_null: string | null; connector: { status: string | null; last_sync_at: string | null } };
    open_pipeline: { value: string; currency: string; count: number; missing_amount: number };
    win_rate: { value: number | null; numerator: number; denominator: number; reason_null: string | null };
    overdue_tasks: { value: number };
  };
  weekly: { currency: string; total: string; buckets: { key: string; label: string; from_date: string; to_date: string; value: string; count: number }[] };
  today: { key: string; title: string; detail: string; count: number; tone: string; badge: string; href: string; drill?: string }[];
  priorities: { id: string; code: string; name: string; customer_name: string; amount: string | null; currency: string; stage_name: string; next_action: string | null; next_action_due_at: string | null; owner: MemberLite | null; risks: Risk[]; href: string }[];
  definitions: Record<string, Definition>;
}

export default function DashboardPage() {
  const { state, set, query } = useReportFilters();
  const st = useApi<Dashboard>(`/dashboard${query}`);
  const [drill, setDrill] = React.useState<{ metric: string; bucket?: string } | null>(null);
  useRealtime(["opportunity.updated", "payment.updated", "lead.updated", "lead.assigned", "activity.updated", "approval.updated"], () => st.reload());
  const d = st.data;
  const levelText = d?.filters.level === "self" ? "Số liệu của bạn" : d?.filters.level === "team" ? "Đội bạn phụ trách" : "Theo quyền và phạm vi được cấp";
  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M02" title="Tổng quan sales" subtitle={`Kỳ báo cáo · ${levelText}`} actions={<Button variant="primary" size="lg" icon={<ListChecks className="h-4 w-4" />} onClick={() => setDrill({ metric: "attention" })}>Xem cơ hội cần xử lý</Button>} />
      <ReportFilterBar state={state} set={set} filters={d?.filters ?? null} teams={d?.teams} />
      <ApiState state={st}>
        {(data) => {
          const m = data.metrics;
          const def = data.definitions;
          const chartMissing = m.closed_revenue.missing_amount.length > 0;
          return (
            <div className="space-y-5">
              <MetaBar meta={st.meta} onRefresh={st.reload} label="Cập nhật lúc" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
                <KpiTile label="Doanh số chốt" value={moneyText(m.closed_revenue.value, m.closed_revenue.currency)} sub={`${m.closed_revenue.count} cơ hội thắng · Trước thuế`} missing={m.closed_revenue.missing_amount.length ? `${m.closed_revenue.missing_amount.length} cơ hội thắng thiếu giá trị (không tính là 0)` : null} definition={def.closed_revenue} onOpen={() => setDrill({ metric: "closed_revenue" })} />
                <KpiTile label="Tiền thực thu" value={m.cash_collected.value === null ? "Chưa kết nối" : moneyText(m.cash_collected.value, m.cash_collected.currency)} sub={m.cash_collected.value === null ? undefined : `${m.cash_collected.count} giao dịch đã đối soát trong kỳ`} missing={m.cash_collected.reason_null} definition={def.cash_collected} onOpen={() => setDrill({ metric: "cash_collected" })} />
                <KpiTile label="Pipeline mở" value={moneyText(m.open_pipeline.value, m.open_pipeline.currency)} sub={`${m.open_pipeline.count} cơ hội · Chưa gồm thắng`} missing={m.open_pipeline.missing_amount ? `${m.open_pipeline.missing_amount} cơ hội thiếu giá trị kỳ vọng` : null} definition={def.open_pipeline} onOpen={() => setDrill({ metric: "open_pipeline" })} />
                <KpiTile label="Tỷ lệ thắng" value={m.win_rate.value === null ? "Chưa có dữ liệu" : pctText(m.win_rate.value)} sub={m.win_rate.denominator ? `${m.win_rate.numerator} thắng / ${m.win_rate.denominator} đã đóng` : undefined} missing={m.win_rate.reason_null} definition={def.win_rate} onOpen={() => setDrill({ metric: "win_rate" })} />
                <KpiTile label="Việc quá hạn" value={String(m.overdue_tasks.value)} sub="Hoạt động chưa hoàn thành đã qua hạn" tone={m.overdue_tasks.value ? "bad" : "neutral"} definition={def.overdue_tasks} onOpen={() => setDrill({ metric: "overdue_tasks" })} />
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card className="lg:col-span-2" title={`Doanh số chốt theo ${data.filters.kind === "quarter" ? "tháng" : data.filters.kind === "week" ? "ngày" : "tuần"} · ${data.weekly.currency}`} actions={<StatusBadge tone="info">{data.filters.label}</StatusBadge>}>
                  {chartMissing ? <Notice tone="warning" className="mb-3">Có cơ hội thắng thiếu giá trị chốt nên không đưa vào biểu đồ; xem danh sách nguồn để bổ sung.</Notice> : null}
                  {data.weekly.buckets.every((b) => b.count === 0) ? (
                    <EmptyState title="Chưa có cơ hội thắng trong kỳ" description="Doanh số chốt của kỳ bằng 0 vì không có cơ hội thắng; đây không phải thiếu dữ liệu." />
                  ) : (
                    <ColumnChart summary={`Doanh số chốt theo cột thời gian, tổng ${moneyFull(data.weekly.total, data.weekly.currency)}`} format={(v) => moneyText(String(v), data.weekly.currency)} bars={data.weekly.buckets.map((b) => ({ key: b.key, label: b.label, value: Number(b.value), onClick: () => setDrill({ metric: "closed_revenue", bucket: b.key }) }))} />
                  )}
                  <div className="mt-4">
                    <SimpleTable
                      caption="Bảng dữ liệu doanh số chốt theo cột thời gian"
                      rowKey={(b) => b.key}
                      rows={data.weekly.buckets}
                      cols={[
                        { key: "label", header: "Khoảng thời gian", cell: (b) => <button type="button" className="text-left font-semibold text-primary hover:underline" onClick={() => setDrill({ metric: "closed_revenue", bucket: b.key })}>{b.label}</button> },
                        { key: "count", header: "Cơ hội thắng", align: "right", cell: (b) => b.count },
                        { key: "value", header: "Doanh số chốt (trước thuế)", align: "right", cell: (b) => moneyFull(b.value, data.weekly.currency) }
                      ]}
                      footer={<tr><td className="px-3 py-2 font-semibold text-navy">Tổng kỳ</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{data.weekly.buckets.reduce((a, b) => a + b.count, 0)}</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{moneyFull(data.weekly.total, data.weekly.currency)}</td></tr>}
                    />
                  </div>
                </Card>

                <Card title="Cần xử lý hôm nay">
                  {data.today.length === 0 ? <EmptyState title="Không có việc cần xử lý" description="Không có lead chờ nhận, báo giá chờ duyệt hay cơ hội thiếu bước tiếp trong phạm vi của bạn." /> : (
                    <ul className="divide-y divide-border">
                      {data.today.map((i) => (
                        <li key={i.key} className="flex items-start justify-between gap-3 py-3">
                          <div className="flex min-w-0 gap-2.5">
                            <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${i.tone === "danger" ? "bg-danger" : i.tone === "warning" ? "bg-warning" : "bg-primary"}`} />
                            <div className="min-w-0">
                              {i.drill ? <button type="button" onClick={() => setDrill({ metric: i.drill! })} className="text-left font-semibold text-navy hover:text-primary hover:underline">{i.title}</button> : <Link href={i.href} className="font-semibold text-navy hover:text-primary hover:underline">{i.title}</Link>}
                              <p className="text-[13px] text-muted">{i.detail}</p>
                            </div>
                          </div>
                          <Link href={i.href} className="shrink-0" aria-label={`${i.badge}: ${i.title}`}><StatusBadge tone={toneOf(i.tone)}>{i.badge}</StatusBadge></Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>

              <Card title="Cơ hội ưu tiên" subtitle="Sắp theo cảnh báo (quá hạn, thiếu bước tiếp), hạn gần và giá trị" actions={<Button variant="link" icon={<ArrowRight className="h-4 w-4" />} onClick={() => setDrill({ metric: "attention" })}>Xem tất cả cần xử lý</Button>}>
                <SimpleTable
                  caption="Cơ hội ưu tiên"
                  rowKey={(o) => o.id}
                  rows={data.priorities}
                  empty={<EmptyState title="Không có cơ hội đang mở trong phạm vi" />}
                  cols={[
                    { key: "opp", header: "Cơ hội", cell: (o) => <Link href={o.href} className="font-semibold text-navy hover:text-primary hover:underline">{o.customer_name} · {o.name}<span className="block text-xs font-normal text-muted">{o.code} · {o.stage_name}</span></Link> },
                    { key: "amount", header: "Giá trị trước thuế", align: "right", cell: (o) => moneyFull(o.amount, o.currency, "Chưa có giá trị") },
                    { key: "next", header: "Bước tiếp", cell: (o) => (
                      <span>
                        {o.next_action ?? <span className="text-warning">Thiếu bước tiếp</span>}
                        {o.next_action_due_at ? <span className="block text-xs text-muted">Hạn {hm(o.next_action_due_at)} {dmy(o.next_action_due_at)}</span> : null}
                        {o.risks.length ? <span className="mt-1 flex flex-wrap gap-1">{o.risks.map((r) => <StatusBadge key={r.key} tone={r.key.includes("overdue") || r.key === "no_next_action" ? "danger" : "warning"} icon={<AlertTriangle className="h-3 w-3" aria-hidden />}>{r.label}</StatusBadge>)}</span> : null}
                      </span>
                    ) },
                    { key: "owner", header: "Phụ trách", cell: (o) => <PersonLabel member={o.owner} size={28} /> }
                  ]}
                />
              </Card>
              <p className="text-xs text-muted">Định nghĩa chỉ số phiên bản {st.meta?.definition_version} · Bộ lọc: {data.filters.label}, {data.filters.tz}, {data.filters.currency}. <Link href="/reports" className="text-primary hover:underline">Xem từ điển chỉ số</Link></p>
            </div>
          );
        }}
      </ApiState>
      <DrillDrawer metric={drill?.metric ?? null} bucket={drill?.bucket ?? null} query={query} onClose={() => setDrill(null)} />
    </div>
  );
}
