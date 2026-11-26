"use client";
/**
 * M26 Hóa đơn và chứng từ: yêu cầu hoá đơn (snapshot người mua, dòng hàng, thuế) và kết quả từ nguồn có thẩm quyền (XML/PDF).
 * Đề nghị hoá đơn khác hoá đơn đã phát hành; chứng từ mô phỏng ghi MÔ PHỎNG. Gửi/tra soát có trạng thái Chưa rõ kết quả rõ ràng.
 */
import * as React from "react";
import { FilePlus2, ReceiptText } from "lucide-react";
import { Button, Card, DataTable, Select, StatusBadge, type Column, type Tone } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DatasetBadge, NoteBox, NotConnected } from "@/components/common";
import { CreateInvoiceDialog, InvoiceDrawer, monthLabel, type CreateOptions, type InvoiceRow } from "@/components/g5-invoices";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dm, timeOf } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface InvoiceList {
  items: InvoiceRow[];
  summary: { total: number; by_status: { status: string; label: string; count: number }[] };
  filters: { requesters: { id: string; name: string }[]; months: string[] };
  integration: { status: string; label: string; last_sync_at: string | null; note: string | null };
  rule: string;
  permissions: { can_request: boolean; can_manage: boolean };
  create_options: CreateOptions | null;
}

const STATUS_OPTIONS = [
  { key: "all", label: "Tất cả trạng thái" },
  { key: "pending_accounting", label: "Chờ kế toán" },
  { key: "needs_info", label: "Cần bổ sung thông tin" },
  { key: "unknown", label: "Chưa rõ kết quả" },
  { key: "failed", label: "Chưa phát hành được" },
  { key: "issued", label: "Có chứng từ" }
];

export default function InvoicesPage() {
  const { can } = useSession();
  const [f, setF] = useUrlState({ status: "all", requested_by: "", month: "", id: "" });
  const path = `/invoices${qs({ status: f.status !== "all" ? f.status : null, requested_by: f.requested_by || null, month: f.month || null })}`;
  const s = useApi<InvoiceList>(path);
  const [create, setCreate] = React.useState(false);
  useRealtime(["invoice.updated", "resync"], () => s.reload());
  const columns: Column<InvoiceRow>[] = [
    { key: "code", header: "Yêu cầu", cell: (r) => <span><span className="font-semibold text-navy">{r.code}</span><span className="block text-xs text-muted">{r.kind_label}</span></span> },
    { key: "order", header: "Đơn", cell: (r) => <span><span className="text-navy">{r.order.code}</span><span className="block text-xs text-muted">{r.order.customer_name}</span></span> },
    { key: "content", header: "Nội dung", cell: (r) => r.content_label },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={(r.tone as Tone) ?? "neutral"}>{r.issue_label}</StatusBadge> },
    { key: "document", header: "Chứng từ", hideable: true, cell: (r) => r.document ? <span className="inline-flex flex-wrap items-center gap-1.5">{r.document.invoice_no}{r.document.is_simulated ? <StatusBadge tone="warning" icon={false}>MÔ PHỎNG</StatusBadge> : null}</span> : <span className="text-muted">Chưa có</span> },
    { key: "dataset", header: "Phạm vi", hideable: true, defaultHidden: true, cell: (r) => <DatasetBadge dataset={r.dataset} /> }
  ];
  return (
    <>
      <PageHeader code="M26" title="Hóa đơn và chứng từ" subtitle="Thông tin người mua · Phạm vi được cấp quyền"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={can("invoice.request") ? null : "Bạn không có quyền lập yêu cầu hoá đơn"} onClick={() => setCreate(true)}>Tạo yêu cầu hóa đơn</Button>} />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <label className="sr-only" htmlFor="inv-f-status">Trạng thái</label>
        <Select id="inv-f-status" value={f.status} onChange={(e) => setF({ status: e.target.value === "all" ? null : e.target.value })} className="h-11 w-full font-semibold sm:w-auto">
          {STATUS_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
        <label className="sr-only" htmlFor="inv-f-req">Người phụ trách</label>
        <Select id="inv-f-req" value={f.requested_by} onChange={(e) => setF({ requested_by: e.target.value || null })} className="h-11 w-full font-semibold sm:w-auto">
          <option value="">Tất cả người phụ trách</option>
          {s.data?.filters.requesters.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
        <label className="sr-only" htmlFor="inv-f-month">Tháng</label>
        <Select id="inv-f-month" value={f.month} onChange={(e) => setF({ month: e.target.value || null })} className="h-11 w-full font-semibold sm:w-auto">
          <option value="">Mọi tháng</option>
          {s.data?.filters.months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </Select>
        {s.meta?.as_of ? <span className="text-sm text-muted md:ml-auto">Cập nhật {dm(s.meta.as_of)} · {timeOf(s.meta.as_of)}</span> : null}
      </div>
      <ApiState state={s}>
        {(d) => (
          <div className="space-y-4">
            <NotConnected what="Hoá đơn điện tử" lastSync={d.integration.last_sync_at} reason={d.integration.note} sandbox={d.integration.label.includes("mô phỏng")} />
            <Card title="Hóa đơn liên kết từ nguồn có thẩm quyền" icon={<ReceiptText className="h-5 w-5" />}
              subtitle={`${d.summary.total} yêu cầu${d.summary.by_status.length ? ` · ${d.summary.by_status.map((b) => `${b.count} ${b.label.toLowerCase()}`).join(" · ")}` : ""}`}>
              <DataTable<InvoiceRow>
                columns={columns}
                rows={d.items}
                rowKey={(r) => r.id}
                onRowClick={(r) => setF({ id: r.id })}
                caption="Yêu cầu hoá đơn và chứng từ từ nguồn"
                empty={<p className="p-6 text-center text-muted">Không có yêu cầu hoá đơn trong phạm vi lọc.</p>}
                footer={{ total: d.summary.total, source: "Hệ thống hoá đơn (mô phỏng)", asOf: s.meta?.as_of ? `${dm(s.meta.as_of)} ${timeOf(s.meta.as_of)}` : null }}
                mobileCard={(r) => (
                  <div className="space-y-1.5 text-base">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-navy">{r.code}</span>
                      <StatusBadge tone={(r.tone as Tone) ?? "neutral"}>{r.issue_label}</StatusBadge>
                    </div>
                    <p className="text-navy">{r.order.code} · {r.order.customer_name}</p>
                    <p className="text-muted">{r.content_label}{r.document ? ` · ${r.document.invoice_no}${r.document.is_simulated ? " (MÔ PHỎNG)" : ""}` : ""}</p>
                  </div>
                )}
              />
              <div className="mt-5"><NoteBox>{d.rule}</NoteBox></div>
            </Card>
            <CreateInvoiceDialog open={create} onClose={() => setCreate(false)} options={d.create_options} onCreated={(id) => { s.reload(); setF({ id }); }} />
          </div>
        )}
      </ApiState>
      <InvoiceDrawer id={f.id || null} onClose={() => setF({ id: null })} onChanged={s.reload} />
    </>
  );
}
