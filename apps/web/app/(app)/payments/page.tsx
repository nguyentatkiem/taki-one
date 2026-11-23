"use client";
/**
 * M19 Giao dịch thu tiền (G3). Khoản thu theo quyền (Sales chỉ thấy khoản gắn đơn của mình): mã, nguồn, phân bổ vào, ngày giao dịch,
 * số tiền, đã phân bổ, khả dụng, trạng thái. Tab Chờ kiểm tra / Chưa phân bổ. Tiền chưa rõ khách giữ chưa phân bổ.
 * Ghi nhận chờ kiểm tra (không tính là đã thu). Liên kết từ phê duyệt phân bổ (?allocation=) chuyển tới đúng khoản thu.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Landmark, PlusCircle } from "lucide-react";
import { Button, Card, Select, Tabs } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, SearchBox, TimeText } from "@/components/common";
import { CardLine, Chip, OfflineBanner, RECEIPT_TONE, ResponsiveTable, useMoneyOnline } from "@/components/g3-money";
import { RecordReceiptModal, type ReceiptListItem } from "@/components/g3-receipts";
import { api, qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money, moneyShort } from "@/lib/format";
import type { PageInfo } from "@taki/contracts";

interface ListData {
  items: ReceiptListItem[];
  counts: { all: number; pending: number; unallocated: number; closed: number };
  totals: { confirmed_total: string; allocated_total: string; unallocated_total: string; refunded_total: string; pending_total: string; filtered_count: number; filtered_amount: string; confirmed_count: number };
  dataset: string;
  tab: string;
  permissions: { can_record: boolean; can_confirm: boolean; can_allocate: boolean };
}

type TabKey = "all" | "pending" | "unallocated" | "closed";

function Count({ n }: { n: number }) {
  return <span className="rounded-full bg-subtle px-2 py-0.5 text-xs font-bold text-navy" aria-label={`${n} khoản`}>{n}</span>;
}

export default function PaymentsPage() {
  const router = useRouter();
  const { can, session } = useSession();
  const [f, setF] = useUrlState({ tab: "all", dataset: "DEMO-A", q: "", sort: "code", allocation: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  React.useEffect(() => setCursor(null), [f.tab, f.dataset, f.q, f.sort]);
  const path = `/payments${qs({ tab: f.tab, dataset: f.dataset, q: f.q || null, sort: f.sort, cursor })}`;
  const state = useApi<ListData>(path);
  const { online, offlineReason } = useMoneyOnline(state.reload);
  const [record, setRecord] = React.useState(false);
  useRealtime(["receipt.updated", "allocation.updated", "resync"], () => state.reload());
  // Liên kết "Mở đối tượng" của phê duyệt phân bổ: tra bút toán → khoản thu
  React.useEffect(() => {
    if (!f.allocation) return;
    api.get<{ receipt_id: string }>(`/allocations/${encodeURIComponent(f.allocation)}`).then((r) => router.replace(`/payments/${r.data.receipt_id}`)).catch(() => setF({ allocation: null }));
  }, [f.allocation]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = state.page as PageInfo | undefined;
  const tab = (["all", "pending", "unallocated", "closed"].includes(f.tab) ? f.tab : "all") as TabKey;
  return (
    <>
      <PageHeader
        code="M19"
        title="Giao dịch thu tiền"
        subtitle="Mã nguồn · Phạm vi được cấp quyền"
        actions={
          <>
            {session?.current?.scope === "legal_entity" ? <Link href="/payments/accounts" className="inline-flex h-12 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-[15px] font-semibold text-navy hover:bg-subtle"><Landmark className="h-5 w-5" aria-hidden />Tài khoản nhận</Link> : null}
            <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<PlusCircle className="h-5 w-5" />} disabledReason={!can("receipt.record") ? "Cần quyền ghi nhận khoản thu (Tài chính)" : offlineReason} onClick={() => setRecord(true)}>Ghi nhận chờ kiểm tra</Button>
          </>
        }
      />
      <OfflineBanner online={online} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="rc-ds">Phạm vi dữ liệu</label>
        <Select id="rc-ds" className="h-11 w-full sm:w-auto" value={f.dataset} onChange={(e) => setF({ dataset: e.target.value })}>
          <option value="DEMO-A">Bộ DEMO-A</option>
          <option value="SCENARIO">Tình huống riêng</option>
          <option value="LIVE">Dữ liệu thật</option>
          <option value="all">Mọi phạm vi</option>
        </Select>
        <label className="sr-only" htmlFor="rc-sort">Sắp xếp</label>
        <Select id="rc-sort" className="h-11 w-full sm:w-auto" value={f.sort} onChange={(e) => setF({ sort: e.target.value })}>
          <option value="code">Mã khoản thu</option>
          <option value="-txn_date">Ngày giao dịch mới nhất</option>
          <option value="-amount">Số tiền lớn nhất</option>
        </Select>
        <SearchBox className="w-full sm:w-64" value={f.q} onChange={(v) => setF({ q: v })} placeholder="Mã khoản thu, mã giao dịch, đơn" />
        <span className="ml-auto hidden text-sm text-muted md:inline">{state.meta?.as_of ? <>Cập nhật <TimeText iso={state.meta.as_of} /></> : null}</span>
      </div>
      <Tabs<TabKey>
        className="mb-4"
        value={tab}
        onChange={(v) => setF({ tab: v })}
        tabs={[
          { key: "all", label: "Tất cả", badge: state.data ? <Count n={state.data.counts.all} /> : undefined },
          { key: "pending", label: "Chờ kiểm tra", badge: state.data ? <Count n={state.data.counts.pending} /> : undefined },
          { key: "unallocated", label: "Chưa phân bổ", badge: state.data ? <Count n={state.data.counts.unallocated} /> : undefined },
          { key: "closed", label: "Đã đảo / loại", badge: state.data ? <Count n={state.data.counts.closed} /> : undefined }
        ]}
      />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-4">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <Card title={`Khoản thu xác nhận · Tổng ${moneyShort(d.totals.confirmed_total)} trước hoàn`} subtitle={`${d.totals.confirmed_count} khoản đã xác nhận · đã phân bổ ròng ${moneyShort(d.totals.allocated_total)} · chưa phân bổ ${moneyShort(d.totals.unallocated_total)} · chờ kiểm tra ${moneyShort(d.totals.pending_total)} (không tính)`} actions={<DatasetBadge dataset={d.dataset === "all" ? null : d.dataset} />}>
              <ResponsiveTable
                caption="Danh sách khoản thu"
                head={["Khoản thu", "Phân bổ vào", "Nguồn", "Ngày giao dịch", "Số tiền", "Đã phân bổ", "Khả dụng", "Trạng thái"]}
                align={["left", "left", "left", "left", "right", "right", "right", "left"]}
                empty={<p className="py-6 text-center text-sm text-muted">{tab === "pending" ? "Không có khoản chờ kiểm tra" : tab === "unallocated" ? "Không có khoản thu còn chưa phân bổ" : "Không có khoản thu trong bộ lọc này"}</p>}
                rows={d.items.map((r) => ({
                  key: r.id,
                  href: `/payments/${r.id}`,
                  onClick: () => router.push(`/payments/${r.id}`),
                  highlight: r.status === "pending_verification",
                  cells: [
                    <span key="c">{r.code}<span className="block text-xs font-normal text-muted">{r.legal_entity.short_name}</span></span>,
                    <span key="o" className={r.allocation_label === "Chưa phân bổ" ? "font-semibold text-warning" : ""}>{r.allocation_label}{r.proposed_count ? <span className="block text-xs text-muted">{r.proposed_count} đề xuất chờ duyệt</span> : null}{r.allocation_label === "Chưa phân bổ" && r.order_hint?.code ? <span className="block text-xs font-normal text-muted">Gợi ý {r.order_hint.code}</span> : null}</span>,
                    <span key="s">{r.source_label}{r.external_transaction_id ? <span className="block font-mono text-xs text-muted">{r.external_transaction_id}</span> : null}{r.gateway_fee !== "0" ? <span className="block text-xs text-muted">Phí cổng {money(r.gateway_fee, r.currency)} (không cộng nợ khách)</span> : null}</span>,
                    <span key="d">{dmy(r.txn_date)}</span>,
                    <Money key="a" value={r.amount} currency={r.currency} strong />,
                    r.status === "confirmed" ? <Money key="al" value={r.allocated} currency={r.currency} /> : <span key="al" className="text-muted">Không tính</span>,
                    r.status === "confirmed" ? <Money key="av" value={r.available} currency={r.currency} /> : <span key="av" className="text-muted">0 đ</span>,
                    <div key="st" className="flex flex-col items-start gap-1"><Chip tone={RECEIPT_TONE[r.status]}>{r.status_label}</Chip>{r.dataset !== "DEMO-A" ? <DatasetBadge dataset={r.dataset} /> : null}</div>
                  ],
                  card: (
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2"><span className="font-bold text-navy">{r.code}</span><Chip tone={RECEIPT_TONE[r.status]}>{r.status_label}</Chip></div>
                      <CardLine label="Phân bổ vào">{r.allocation_label}</CardLine>
                      <CardLine label="Nguồn">{r.source_label}</CardLine>
                      <CardLine label="Ngày">{dmy(r.txn_date)}</CardLine>
                      <CardLine label="Số tiền" strong><Money value={r.amount} currency={r.currency} /></CardLine>
                      {r.status === "confirmed" ? <CardLine label="Khả dụng"><Money value={r.available} currency={r.currency} /></CardLine> : null}
                    </div>
                  )
                }))}
                footer={d.items.length ? [`${d.totals.filtered_count} khoản (theo bộ lọc)`, "", "", "", money(d.totals.filtered_amount), "", "", ""] : null}
              />
              {page?.next_cursor || cursor ? (
                <div className="mt-3 flex justify-end gap-2">
                  {cursor ? <Button size="sm" onClick={() => setCursor(null)}>Về đầu danh sách</Button> : null}
                  {page?.next_cursor ? <Button size="sm" onClick={() => setCursor(page.next_cursor!)}>Trang sau</Button> : null}
                </div>
              ) : null}
              <div className="mt-5">
                <NoteBox>Một giao dịch nguồn chỉ ghi một lần. Tiền chưa rõ khách được giữ chưa phân bổ, không cộng vào đơn tùy ý.</NoteBox>
              </div>
            </Card>
          </div>
        )}
      </ApiState>
      <RecordReceiptModal open={record} onClose={() => setRecord(false)} onDone={(id) => router.push(`/payments/${id}`)} />
    </>
  );
}
