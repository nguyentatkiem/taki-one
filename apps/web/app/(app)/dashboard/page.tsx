"use client";
/**
 * M01 Tổng quan giao dịch: bốn ô (nghĩa vụ, thu ròng phân bổ, còn phải thu, nợ quá hạn) có drill-down + ngày cập nhật,
 * biểu đồ nghĩa vụ/thu ròng theo đơn (kèm bảng dữ liệu), "Cần xử lý hôm nay", "Phân biệt số liệu tiền và doanh thu".
 * Chỉ số cùng phạm vi và ngày chốt; giá trị đơn, thu tiền và doanh thu kế toán là ba chỉ tiêu khác nhau.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Button, Card } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, NoteBox, NotConnected, StatTile } from "@/components/common";
import { PairBarChart, ScopeFilters, ScopeLine } from "@/components/g6-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, money, moneyShort, timeOf } from "@/lib/format";

interface Dashboard {
  as_of: string;
  dataset: string;
  dataset_label: string;
  scope: string;
  scope_label: string;
  tiles: {
    obligation: { label: string; value: string; order_count: number; hint: string; href: string; original: string; adjustments_down: string };
    net_allocated: { label: string; value: string; hint: string; href: string };
    receivable: { label: string; value: string; hint: string; href: string; not_due: string; overdue: string; no_due: string };
    overdue: { label: string; value: string; hint: string; href: string; orders: string[] };
  };
  chart: { unit: string; rows: { order_id: string; code: string; customer: string; obligation: string; net_allocated: string; receivable: string; href: string }[] };
  today: { key: string; title: string; detail: string; amount: string; href: string; tone: string; codes: string[] }[];
  money_vs_revenue: {
    order_value: { label: string; value: string };
    net_receipts_book: { label: string; value: string | null; reason: string | null };
    unallocated: { label: string; value: string | null; reason: string | null };
    confirmed_receipts: { label: string; value: string | null };
    refunded_all: { label: string; value: string | null };
    pending_unconfirmed: { label: string; value: string | null };
    accounting_revenue: { label: string; value: null; status_label: string; source: string; last_sync_at: string | null; reason: string | null };
    note: string;
  };
  excluded_note: string | null;
  data_updated_at: string | null;
  computed_at: string;
}

function shortName(customer: string) {
  return customer.replace(/^Công ty\s+/i, "");
}

export default function DashboardPage() {
  const router = useRouter();
  const [f, setF] = useUrlState({ dataset: "DEMO-A", as_of: "", legal_entity: "" });
  const state = useApi<Dashboard>(`/dashboard${qs({ dataset: f.dataset, as_of: f.as_of || null, legal_entity: f.legal_entity || null })}`);
  useRealtime(["receipt.updated", "allocation.updated", "order.updated", "refund.updated", "schedule.updated", "report.updated", "resync"], () => state.reload());
  return (
    <>
      <PageHeader code="M01" title="Tổng quan giao dịch" subtitle="Kỳ báo cáo · Phạm vi được cấp quyền" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<ArrowRight className="h-4 w-4" />} onClick={() => router.push("/my-work")}>Xem việc cần xử lý</Button>} />
      <ScopeFilters value={f} onChange={setF} />
      <ApiState state={state} skeletonRows={8}>
        {(d) => (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-2">
              <ScopeLine scopeLabel={d.scope_label} dataset={d.dataset} asOf={d.as_of} updatedAt={d.data_updated_at} />
              <DatasetBadge dataset={d.dataset} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile label={d.tiles.obligation.label} value={moneyShort(d.tiles.obligation.value)} hint={d.tiles.obligation.hint} href={d.tiles.obligation.href} />
              <StatTile label={d.tiles.net_allocated.label} value={moneyShort(d.tiles.net_allocated.value)} hint={d.tiles.net_allocated.hint} href={d.tiles.net_allocated.href} />
              <StatTile label={d.tiles.receivable.label} value={moneyShort(d.tiles.receivable.value)} hint={d.tiles.receivable.hint} href={d.tiles.receivable.href} />
              <StatTile label={d.tiles.overdue.label} value={moneyShort(d.tiles.overdue.value)} hint={d.tiles.overdue.hint} href={d.tiles.overdue.href} tone={Number(d.tiles.overdue.value) > 0 ? "bad" : "neutral"} />
            </div>
            <p className="-mt-3 text-xs text-muted">Bấm từng ô để xem dữ liệu nguồn. Tính đến ngày chốt {dmy(d.as_of)}, lúc tính {timeOf(d.computed_at)}.</p>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.65fr_1fr]">
              <Card title="Nghĩa vụ và thu ròng theo đơn">
                <PairBarChart
                  rows={d.chart.rows.map((r) => ({ code: r.code, label: shortName(r.customer), a: r.obligation, b: r.net_allocated, href: r.href }))}
                  aLabel="Nghĩa vụ"
                  bLabel="Thu ròng"
                  unit={d.chart.unit}
                  summary={`Nghĩa vụ và thu ròng theo đơn: ${d.chart.rows.map((r) => `${r.code} nghĩa vụ ${moneyShort(r.obligation)}, thu ròng ${moneyShort(r.net_allocated)}`).join("; ")}`}
                />
              </Card>
              <Card title="Cần xử lý hôm nay">
                {d.today.length ? (
                  <ul className="divide-y divide-border">
                    {d.today.map((x) => (
                      <li key={x.key} className="py-4 first:pt-0">
                        <Link href={x.href} className="group flex items-start gap-3">
                          <span aria-hidden className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" />
                          <span>
                            <span className="block font-bold text-navy group-hover:text-primary">{x.title}</span>
                            <span className="block text-sm text-muted">{x.detail}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">Không có khoản quá hạn, chưa phân bổ hay chờ kiểm tra trong phạm vi của bạn.</p>
                )}
              </Card>
            </div>
            <Card title="Phân biệt số liệu tiền và doanh thu">
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.2fr_1fr]">
                <dl className="divide-y divide-border">
                  {[d.money_vs_revenue.order_value, d.money_vs_revenue.net_receipts_book, d.money_vs_revenue.unallocated, d.money_vs_revenue.pending_unconfirmed].map((r) => (
                    <div key={r.label} className="grid grid-cols-[1fr_auto] items-baseline gap-3 py-3">
                      <dt className="text-[15px] text-muted">{r.label}{"reason" in r && typeof r.reason === "string" && r.reason ? <span className="block text-xs">{r.reason}</span> : null}</dt>
                      <dd className="text-right text-[15px] font-bold text-navy tabular-nums">{r.value === null ? <span className="font-normal text-muted">Ngoài phạm vi</span> : money(r.value)}</dd>
                    </div>
                  ))}
                  <div className="grid grid-cols-[1fr_auto] items-baseline gap-3 py-3">
                    <dt className="text-[15px] text-muted">{d.money_vs_revenue.accounting_revenue.label}</dt>
                    <dd className="text-right text-[15px] font-bold text-navy">{d.money_vs_revenue.accounting_revenue.status_label}</dd>
                  </div>
                </dl>
                <div className="space-y-3">
                  <NoteBox>
                    Thu ròng phân bổ {moneyShort(d.tiles.net_allocated.value)}. Doanh thu kế toán: {d.money_vs_revenue.accounting_revenue.status_label}. {d.money_vs_revenue.note} Mỗi chỉ số mở được dữ liệu nguồn.
                  </NoteBox>
                  <NotConnected what={d.money_vs_revenue.accounting_revenue.source} lastSync={d.money_vs_revenue.accounting_revenue.last_sync_at} reason={d.money_vs_revenue.accounting_revenue.reason} />
                  {d.excluded_note ? <p className="text-xs text-muted">{d.excluded_note}</p> : null}
                </div>
              </div>
            </Card>
            <MetaBar meta={state.meta} onRefresh={state.reload} label="Dữ liệu tính đến" />
          </div>
        )}
      </ApiState>
    </>
  );
}
