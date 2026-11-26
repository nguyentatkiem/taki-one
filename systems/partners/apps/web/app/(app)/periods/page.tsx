"use client";
/** M21 · Danh sách kỳ đối soát: trạng thái, cut-off (Asia/Ho_Chi_Minh), Earn ròng, bút toán muộn, bảng kê; mở kỳ mới. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarPlus } from "lucide-react";
import { Button, DataTable, EmptyState, StatusBadge, type Column } from "@taki/design-system";
import { PERIOD_STATE } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, NoteBox, TimeText } from "@/components/common";
import { G4Card, periodLabel } from "@/components/g4-ui";
import { OpenPeriodDialog, type PeriodListItem } from "@/components/g4-period";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface Data { items: PeriodListItem[]; next_code: string | null; can_manage: boolean }

export default function PeriodsPage() {
  const router = useRouter();
  const { can } = useSession();
  const state = useApi<Data>("/periods");
  const [open, setOpen] = React.useState(false);
  useRealtime(["statement.updated", "commission.updated"], () => state.reload());
  const columns: Column<PeriodListItem>[] = [
    { key: "code", header: "Kỳ", cell: (p) => <Link href={`/periods/${p.code}`} className="font-bold text-navy hover:text-primary">{periodLabel(p.code)}</Link> },
    { key: "state", header: "Trạng thái", cell: (p) => <StatusBadge tone={PERIOD_STATE[p.state]?.tone ?? "neutral"}>{PERIOD_STATE[p.state]?.label ?? p.state}</StatusBadge> },
    { key: "cut_off", header: "Cut-off", cell: (p) => <span><TimeText iso={p.cut_off} /><span className="block text-xs text-muted">{p.timezone}</span></span> },
    { key: "net", header: "Hoa hồng ròng", align: "right", cell: (p) => <span><Money minor={p.net_minor} /><span className="block text-xs text-muted">Earn <Money minor={p.earn_minor} /> · Reverse <Money minor={p.reverse_minor} /></span></span> },
    { key: "entries", header: "Bút toán", align: "right", cell: (p) => <span>{p.entries}{p.late_entries ? <span className="block text-xs text-warning">{p.late_entries} sự kiện muộn</span> : null}</span> },
    { key: "statements", header: "Bảng kê", cell: (p) => Object.keys(p.statements).length ? Object.entries(p.statements).map(([k, n]) => `${n} ${k === "draft" ? "nháp" : k === "issued" ? "đã phát hành" : k === "accepted" ? "đã xác nhận" : k === "finalized" ? "đã chốt" : k === "disputed" ? "khiếu nại" : "bản cũ"}`).join(", ") : <span className="text-muted">Chưa có</span> },
    { key: "finalized", header: "Chốt", cell: (p) => (p.finalized_at ? <span><TimeText iso={p.finalized_at} />{p.finalized_by ? <span className="block text-xs text-muted">{p.finalized_by}</span> : null}</span> : <span className="text-muted">Chưa chốt</span>) }
  ];
  return (
    <div>
      <PageHeader
        code="M21"
        title="Kỳ đối soát"
        subtitle="Cut off · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setOpen(true)} disabledReason={can("period.manage") ? null : "Cần quyền quản lý kỳ đối soát"} className="w-full md:w-60">Mở kỳ đối soát</Button>}
      />
      <ApiState state={state}>
        {(d) => (
          <G4Card title="Các kỳ đối soát" actions={<span className="text-sm text-muted">{d.items.length} kỳ</span>}>
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(p) => p.id}
              onRowClick={(p) => router.push(`/periods/${p.code}`)}
              caption="Danh sách kỳ đối soát"
              empty={<EmptyState title="Chưa có kỳ đối soát" description="Mở kỳ đầu tiên để ghi bút toán và lập bảng kê." />}
              mobileCard={(p) => (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2"><span className="font-bold text-navy">Kỳ {periodLabel(p.code)}</span><StatusBadge tone={PERIOD_STATE[p.state]?.tone ?? "neutral"}>{PERIOD_STATE[p.state]?.label ?? p.state}</StatusBadge></div>
                  <p className="text-muted">Ròng <Money minor={p.net_minor} /> · {p.entries} bút toán</p>
                  <p className="text-xs text-muted">Cut-off <TimeText iso={p.cut_off} /></p>
                </div>
              )}
            />
            <div className="mt-5"><NoteBox>Kỳ đã chốt không sửa. Sự kiện tới muộn ghi vào kỳ mở kế tiếp kèm kỳ gốc; số liệu tính trong phạm vi đối tác được cấp.</NoteBox></div>
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            <OpenPeriodDialog open={open} onClose={() => setOpen(false)} suggested={d.next_code} onDone={(code) => router.push(`/periods/${code}`)} />
          </G4Card>
        )}
      </ApiState>
    </div>
  );
}
