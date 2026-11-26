"use client";
/** Danh sách hồ sơ rủi ro và tạm giữ (đi kèm M27): tín hiệu chỉ là tín hiệu, phạm vi giữ theo dòng, hạn rà soát. */
import Link from "next/link";
import { DataTable, EmptyState, Select } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, StatTile, TimeText } from "@/components/common";
import { RISK_TONE, Tag, type Person } from "@/components/g5-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Row { id: string; code: string; partner_code: string; partner_name: string; orders: string[]; first_signal: string | null; signal_count: number; hold_scope: string; hold_minor: string | null; state: string; state_label: string; owner: Person | null; review_due_at: string | null; responded: boolean }
interface Data { items: Row[]; summary: { total: number; open: number; held_minor: string } }

export default function RiskListPage() {
  const [f, setF] = useUrlState({ state: "" });
  const state = useApi<Data>(`/risk${qs({ state: f.state })}`);
  useRealtime(["risk.updated"], () => state.reload());
  return (
    <div>
      <PageHeader code="M27" title="Gian lận và tạm giữ" subtitle="Tín hiệu · Theo phạm vi được cấp" />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <StatTile label="Hồ sơ đang kiểm tra" value={d.summary.open} hint={`${d.summary.total} hồ sơ trong phạm vi`} />
              <StatTile label="Đang tạm giữ" value={<Money minor={d.summary.held_minor} />} hint="Chỉ trong phạm vi dòng của hồ sơ" />
              <StatTile label="Nguyên tắc" value="Tín hiệu ≠ kết luận" hint="Chung IP, thiết bị hay điểm AI không đủ kết luận" />
            </div>
            <Select aria-label="Lọc trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="w-56">
              <option value="">Tất cả trạng thái</option>
              <option value="open">Mới</option>
              <option value="investigating">Đang kiểm tra</option>
              <option value="resolved">Đã giải toả</option>
              <option value="rejected">Xác nhận vi phạm</option>
            </Select>
            <DataTable<Row>
              caption="Hồ sơ rủi ro"
              rows={d.items}
              rowKey={(r) => r.id}
              columns={[
                { key: "code", header: "Hồ sơ", cell: (r) => <Link href={`/risk/${r.code}`} className="font-bold text-navy hover:text-primary">{r.code}</Link> },
                { key: "partner", header: "Đối tác", cell: (r) => `${r.partner_code} · ${r.partner_name}` },
                { key: "orders", header: "Đơn", cell: (r) => r.orders.join(", ") },
                { key: "signal", header: "Tín hiệu", cell: (r) => `${r.first_signal ?? "Chưa có"}${r.signal_count > 1 ? ` (+${r.signal_count - 1})` : ""}` },
                { key: "hold", header: "Phạm vi giữ", cell: (r) => <span>{r.hold_scope}{r.hold_minor ? <> · <Money minor={r.hold_minor} /></> : null}</span> },
                { key: "due", header: "Hạn rà soát", cell: (r) => <TimeText iso={r.review_due_at} /> },
                { key: "state", header: "Trạng thái", cell: (r) => <span className="flex flex-wrap gap-1.5"><Tag tone={RISK_TONE[r.state] ?? "neutral"}>{r.state_label}</Tag>{r.responded ? <Tag tone="info">Đối tác đã phản hồi</Tag> : null}</span> }
              ]}
              mobileCard={(r) => (
                <Link href={`/risk/${r.code}`} className="block">
                  <div className="flex items-center justify-between gap-2"><b className="text-navy">{r.code} · {r.orders.join(", ")}</b><Tag tone={RISK_TONE[r.state] ?? "neutral"}>{r.state_label}</Tag></div>
                  <p className="mt-1 text-sm text-muted">{r.partner_code} · {r.first_signal}</p>
                </Link>
              )}
              empty={<EmptyState title="Không có hồ sơ rủi ro trong bộ lọc" />}
              footer={{ total: d.items.length, asOf: state.meta?.as_of ?? null }}
            />
          </div>
        )}
      </ApiState>
    </div>
  );
}
