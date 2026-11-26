"use client";
/** M20 · Danh sách hoàn huỷ và khoản phải thu hồi: ảnh hưởng tới hoa hồng theo dòng, khoản hoàn đang chờ sự kiện trước, nghĩa vụ thu hồi sau chi. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DataTable, EmptyState, Select, StatusBadge, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, NoteBox, SimpleTable, TimeText } from "@/components/common";
import { G4Card } from "@/components/g4-ui";
import type { RefundDetail } from "@/components/g4-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface RefundList { items: RefundDetail[]; totals: { count: number; refund_minor: string; reverse_minor: string; recover_minor: string; pending: number } }
interface Recoverables { items: { id: string; code: string; partner_code: string; order_id: string | null; refund_ref: string | null; amount_minor: string; treatment: string; state: string; note: string | null; entry_code: string | null; created_at: string }[]; totals: { count: number; open_minor: string } }
interface Partners { options: { partners: { id: string; code: string; name: string }[] } }

const TREATMENT: Record<string, string> = { pending_decision: "Chờ quyết định", offset_next_period: "Bù trừ kỳ sau", collect_by_agreement: "Thu theo thoả thuận", waived: "Miễn thu" };

export default function RefundsPage() {
  const router = useRouter();
  const [f, setF] = useUrlState({ partner_id: "" });
  const state = useApi<RefundList>(`/refunds${qs({ partner_id: f.partner_id })}`);
  const rec = useApi<Recoverables>(`/recoverables${qs({ partner_id: f.partner_id })}`);
  const opts = useApi<Partners>("/commission-ledger?limit=1");
  useRealtime(["commission.updated"], () => { state.reload(); rec.reload(); });
  const columns: Column<RefundDetail>[] = [
    { key: "ref", header: "Hoàn", cell: (d) => <Link href={`/refunds/${d.refund_ref}`} className="font-bold text-navy hover:text-primary">{d.refund_ref}</Link> },
    { key: "order", header: "Đơn / đối tác", cell: (d) => <span>{d.order_ids.join(", ")} · {[...new Set(d.lines.map((l) => l.partner?.code ?? "Chưa có người hưởng"))].join(", ") || "Chưa áp dụng"}</span> },
    { key: "amount", header: "Tiền hoàn", align: "right", cell: (d) => <Money minor={d.total_refund_minor} /> },
    { key: "effect", header: "Điều chỉnh hoa hồng", align: "right", cell: (d) => (d.totals ? <Money minor={d.totals.adjustment_minor} /> : <span className="text-muted">Chưa áp dụng</span>) },
    { key: "state", header: "Trạng thái", cell: (d) => <StatusBadge tone={d.pending ? "warning" : d.status.key === "exception" ? "danger" : "success"}>{d.status.label}</StatusBadge> }
  ];
  return (
    <div>
      <PageHeader code="M20" title="Hoàn hủy và thu hồi" subtitle="Refund · Theo phạm vi được cấp" />
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex">
        <Select aria-label="Lọc đối tác" value={f.partner_id} onChange={(e) => setF({ partner_id: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Mọi đối tác trong phạm vi</option>
          {(opts.data?.options.partners ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
      </div>
      <div className="space-y-5">
        <ApiState state={state}>
          {(d) => (
            <G4Card title="Khoản hoàn đã xác nhận" actions={<span className="text-sm text-muted">{d.totals.count} khoản · {d.totals.pending} đang chờ</span>}>
              <DataTable
                columns={columns}
                rows={d.items}
                rowKey={(x) => x.refund_ref}
                onRowClick={(x) => router.push(`/refunds/${x.refund_ref}`)}
                caption="Khoản hoàn trong phạm vi"
                empty={<EmptyState title="Chưa có khoản hoàn trong phạm vi" />}
                mobileCard={(x) => (
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2"><span className="font-bold text-navy">{x.refund_ref}</span><Money minor={x.total_refund_minor} /></div>
                    <p className="text-muted">{x.order_ids.join(", ")} · {x.status.label}</p>
                    {x.totals ? <p className="text-sm">Điều chỉnh <Money minor={x.totals.adjustment_minor} /></p> : null}
                  </div>
                )}
              />
              <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Tổng tiền hoàn</p><p className="font-bold text-navy"><Money minor={d.totals.refund_minor} /></p></div>
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Reverse</p><p className="font-bold text-navy"><Money minor={d.totals.reverse_minor} /></p></div>
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Phải thu hồi sau chi</p><p className="font-bold text-warning"><Money minor={d.totals.recover_minor} /></p></div>
              </div>
              <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </G4Card>
          )}
        </ApiState>
        <ApiState state={rec}>
          {(r) => (
            <G4Card title="Khoản phải thu hồi sau chi" subtitle="Tách khỏi số đã chi lịch sử; không tự rút tiền tài khoản đối tác" actions={<span className="text-sm text-muted">Đang mở <Money minor={r.totals.open_minor} /></span>}>
              {r.items.length ? (
                <SimpleTable
                  caption="Khoản phải thu hồi"
                  head={["Mã", "Đối tác / đơn", "Hoàn gốc", "Số tiền", "Xử lý", "Ghi nhận"]}
                  rows={r.items.map((x) => [x.code, `${x.partner_code} · ${x.order_id ?? "Không gắn đơn"}`, x.refund_ref ? <Link key="r" href={`/refunds/${x.refund_ref}`} className="text-primary hover:underline">{x.refund_ref}</Link> : "Chưa có", <Money key="m" minor={x.amount_minor} />, `${TREATMENT[x.treatment] ?? x.treatment} · ${x.state === "open" ? "đang mở" : x.state}`, <TimeText key="t" iso={x.created_at} />])}
                />
              ) : (
                <p className="text-sm text-muted">Không có khoản phải thu hồi trong phạm vi.</p>
              )}
            </G4Card>
          )}
        </ApiState>
        <NoteBox tone="warning">Hoàn sau khi đã chi sẽ tạo khoản cần thu hồi hoặc bù trừ theo chính sách. Không tự rút tiền đối tác.</NoteBox>
      </div>
    </div>
  );
}
