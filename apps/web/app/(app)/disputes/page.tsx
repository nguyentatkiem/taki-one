"use client";
/** Danh sách khiếu nại hoa hồng (đi kèm M23): lọc trạng thái/loại, số chưa phân công, tổng đang giữ trong phạm vi. */
import Link from "next/link";
import { DataTable, EmptyState, Select } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, StatTile, TimeText } from "@/components/common";
import { DISPUTE_TONE, Tag, type Person } from "@/components/g5-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Row { id: string; code: string; object_ref: string; partner_code: string; partner_name: string; category: string; category_label: string; state: string; state_label: string; assignee: Person | null; due_at: string | null; hold_minor: string | null; created_via: string; created_at: string; flagged: boolean }
interface Data { items: Row[]; summary: { total: number; open: number; unassigned: number; held_minor: string } }

export default function DisputesPage() {
  const [f, setF] = useUrlState({ state: "", category: "" });
  const state = useApi<Data>(`/disputes${qs({ state: f.state, category: f.category })}`);
  useRealtime(["dispute.updated"], () => state.reload());
  return (
    <div>
      <PageHeader code="M23" title="Khiếu nại hoa hồng" subtitle="Loại · Theo phạm vi được cấp" />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <StatTile label="Đang xử lý" value={d.summary.open} hint={`${d.summary.total} khiếu nại trong phạm vi`} />
              <StatTile label="Chưa phân công" value={d.summary.unassigned} hint="Cần người xử lý độc lập" tone={d.summary.unassigned ? "warn" : "neutral"} />
              <StatTile label="Đang giữ riêng dòng tranh chấp" value={<Money minor={d.summary.held_minor} />} hint="Phần còn lại tiếp tục đối soát và chi" />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Select aria-label="Lọc trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="w-48">
                <option value="">Tất cả trạng thái</option>
                <option value="open">Mới</option>
                <option value="investigating">Đang xử lý</option>
                <option value="resolved">Đã kết luận</option>
                <option value="rejected">Không chấp nhận</option>
              </Select>
              <Select aria-label="Lọc loại" value={f.category} onChange={(e) => setF({ category: e.target.value || null })} className="w-52">
                <option value="">Tất cả loại</option>
                <option value="missing_order">Thiếu đơn</option>
                <option value="attribution">Sai người ghi nhận</option>
                <option value="rate">Sai tỷ lệ</option>
                <option value="refund">Hoàn sai</option>
                <option value="payout">Chưa nhận tiền</option>
              </Select>
            </div>
            <DataTable<Row>
              caption="Danh sách khiếu nại"
              rows={d.items}
              rowKey={(r) => r.id}
              columns={[
                { key: "code", header: "Mã", cell: (r) => <Link href={`/disputes/${r.code}`} className="font-bold text-navy hover:text-primary">{r.code}</Link> },
                { key: "partner", header: "Đối tác", cell: (r) => `${r.partner_code} · ${r.partner_name}` },
                { key: "object", header: "Đối tượng", cell: (r) => r.object_ref },
                { key: "category", header: "Loại", cell: (r) => r.category_label },
                { key: "assignee", header: "Người xử lý", cell: (r) => r.assignee?.display_name ?? "Chưa phân công" },
                { key: "hold", header: "Đang giữ", align: "right", cell: (r) => (r.hold_minor ? <Money minor={r.hold_minor} /> : "Không giữ") },
                { key: "state", header: "Trạng thái", cell: (r) => <span className="flex flex-wrap gap-1.5"><Tag tone={DISPUTE_TONE[r.state] ?? "neutral"}>{r.state_label}</Tag>{r.flagged ? <Tag tone="warning">Có cờ nội dung</Tag> : null}</span> },
                { key: "created", header: "Tiếp nhận", cell: (r) => <TimeText iso={r.created_at} /> }
              ]}
              mobileCard={(r) => (
                <Link href={`/disputes/${r.code}`} className="block">
                  <div className="flex items-center justify-between gap-2"><b className="text-navy">{r.code} · {r.object_ref}</b><Tag tone={DISPUTE_TONE[r.state] ?? "neutral"}>{r.state_label}</Tag></div>
                  <p className="mt-1 text-sm text-muted">{r.partner_code} · {r.category_label} · {r.assignee?.display_name ?? "Chưa phân công"}</p>
                </Link>
              )}
              empty={<EmptyState title="Không có khiếu nại trong bộ lọc" />}
              footer={{ total: d.items.length, asOf: state.meta?.as_of ?? null }}
            />
          </div>
        )}
      </ApiState>
    </div>
  );
}
