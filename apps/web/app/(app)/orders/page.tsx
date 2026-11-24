"use client";
/**
 * M17 · Đơn hàng từ đối tác: lọc chương trình / kỳ / trạng thái. Mặc định chỉ đơn có Earn; đơn chưa thu, huỷ, không nguồn,
 * đang kiểm tra được lọc riêng. Thu / hoàn từ phân bổ đã đối soát; hoa hồng ròng từ sổ (không tính lại ở giao diện).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { Button, DataTable, Select, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, NoteBox } from "@/components/common";
import { G3Card, shortMoney, type OrderRow, type OrdersData } from "@/components/g3-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Ref { programs: { id: string; code: string; name: string; state: string }[]; periods: { code: string; state: string }[] }

const STATUS_ORDER = ["earn", "not_collected", "cancelled", "no_source", "review", "pending_data", "no_earn"];

function periodLabel(code: string) {
  const [y, m] = code.split("-");
  return `Tháng ${m}/${y}`;
}

function CommissionCell({ r }: { r: OrderRow }) {
  if (r.commission.earned_net === "0" && r.category !== "earn") return <span className="text-muted">Chưa phát sinh</span>;
  return (
    <span className="whitespace-nowrap">
      <Money minor={r.commission.earned_net} />
      {r.commission.holding !== "0" ? <span className="text-navy"> · Giữ</span> : null}
      {r.commission.reserved !== "0" ? <span className="text-navy"> · Chờ chi</span> : null}
    </span>
  );
}

export default function OrdersPage() {
  const router = useRouter();
  const { session } = useSession();
  const ref = useApi<Ref>("/reference");
  const [f, setF] = useUrlState({ program: "", period: "", status: "earn" });
  // Kỳ mặc định: kỳ đang mở gần nhất (theo danh mục kỳ từ máy chủ)
  const defaultPeriod = ref.data?.periods.find((p) => p.state === "open")?.code ?? "";
  const period = f.period === "all" ? "" : f.period || defaultPeriod;
  const state = useApi<OrdersData>(ref.data ? `/orders${qs({ program: f.program, period, status: f.status, limit: 200 })}` : null);
  const [selected, setSelected] = React.useState<string | null>(null);
  useRealtime(["commission.updated", "attribution.updated"], () => state.reload());
  const demo = Boolean(session?.current?.tenant.is_demo);

  const cols: Column<OrderRow>[] = [
    { key: "order", header: "Đơn", cell: (r) => <Link href={`/orders/${r.order_id}`} onClick={(e) => e.stopPropagation()} className="font-bold text-navy hover:text-primary">{r.order_id}</Link> },
    { key: "partner", header: "Đối tác", cell: (r) => r.partner ? <span title={r.partner.name}>{r.partner.code}</span> : <span className="text-muted">Chưa có người hưởng</span> },
    { key: "money", header: "Thu / hoàn", cell: (r) => <span className="whitespace-nowrap tabular-nums">{shortMoney(r.collected)} / {shortMoney(r.refunded)}</span> },
    { key: "commission", header: "Hoa hồng", cell: (r) => <CommissionCell r={r} /> }
  ];

  return (
    <div>
      <PageHeader
        code="M17"
        title="Đơn hàng từ đối tác"
        subtitle="Đơn · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<ExternalLink className="h-4 w-4" />} disabledReason={!state.data?.items.length ? "Không có đơn trong bộ lọc" : null} onClick={() => { const id = selected ?? state.data?.items[0]?.order_id; if (id) router.push(`/orders/${id}`); }}>Mở chi tiết đơn</Button>}
      />
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 md:flex md:flex-wrap">
        <Select aria-label="Lọc chương trình" className="h-11 font-semibold text-navy md:w-auto md:min-w-[190px]" value={f.program} onChange={(e) => setF({ program: e.target.value })}>
          <option value="">Tất cả chương trình</option>
          {ref.data?.programs.map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
        <Select aria-label="Lọc kỳ" className="h-11 font-semibold text-navy md:w-auto md:min-w-[170px]" value={f.period || defaultPeriod} onChange={(e) => setF({ period: e.target.value })}>
          <option value="all">Tất cả kỳ</option>
          {ref.data?.periods.map((p) => <option key={p.code} value={p.code}>{periodLabel(p.code)}</option>)}
        </Select>
        <Select aria-label="Lọc trạng thái" className="h-11 font-semibold text-navy md:w-auto md:min-w-[190px]" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          <option value="all">Theo trạng thái: tất cả{state.data ? ` (${state.data.counts.all})` : ""}</option>
          {STATUS_ORDER.map((k) => <option key={k} value={k}>{state.data?.category_labels[k] ?? k}{state.data ? ` (${state.data.counts[k] ?? 0})` : ""}</option>)}
        </Select>
      </div>
      {ref.error ? <NoteBox tone="warning">Không tải được danh mục chương trình và kỳ ({ref.error.code}). <button type="button" className="font-semibold underline" onClick={ref.reload}>Thử lại</button></NoteBox> : null}
      <G3Card title="Đơn hàng từ đối tác">
        <ApiState state={state}>
          {(d) => {
            const label = d.filter.status === "all" ? "trong bộ lọc" : d.filter.status === "earn" ? "có Earn" : d.category_labels[d.filter.status]?.toLowerCase() ?? d.filter.status;
            return (
              <>
                <DataTable
                  columns={cols}
                  rows={d.items}
                  rowKey={(r) => r.order_id}
                  selected={selected ? [selected] : []}
                  onRowClick={(r) => setSelected(r.order_id)}
                  caption="Đơn hàng từ đối tác"
                  empty={<EmptyHint title="Không có đơn trong phạm vi lọc" description="Thử chọn trạng thái khác hoặc tất cả kỳ." />}
                  mobileCard={(r) => (
                    <Link href={`/orders/${r.order_id}`} className="block">
                      <div className="flex items-center justify-between gap-2"><span className="font-bold text-navy">{r.order_id}</span><span className="text-sm text-muted">{r.partner?.code ?? "Chưa có người hưởng"}</span></div>
                      <p className="mt-1 text-sm text-muted">Thu / hoàn: {shortMoney(r.collected)} / {shortMoney(r.refunded)}</p>
                      <p className="mt-1 text-sm"><CommissionCell r={r} /></p>
                    </Link>
                  )}
                />
                <p className="mt-3 text-sm text-muted">Tổng {d.totals.denominator} đơn trong bộ lọc: thu <Money minor={d.totals.collected} /> · hoàn <Money minor={d.totals.refunded} /> · hoa hồng ròng <Money minor={d.totals.earned_net} /> · đang giữ <Money minor={d.totals.holding} /></p>
                <div className="mt-4">
                  <NoteBox tone="info">Hiển thị {d.items.length}/{d.counts.all} đơn{demo ? " mẫu" : ""} {label}. Đơn chưa thu, hủy, không nguồn hoặc đang kiểm tra được lọc riêng.</NoteBox>
                </div>
              </>
            );
          }}
        </ApiState>
      </G3Card>
      <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
    </div>
  );
}
