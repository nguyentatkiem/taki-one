"use client";
/**
 * M27 Bàn giao và nghiệm thu: điều kiện ký và thu theo cổng có phiên bản, trạng thái thực hiện từ hệ thống đích, mã nguồn.
 * "Mở checklist bàn giao" mở ngăn chi tiết (cổng, quyền lợi, người nhận, mốc, biên bản) với lệnh gửi có xem trước.
 * Chỉ một yêu cầu cho cùng phiên bản đơn; phản hồi từ LMS/vận hành mới là đã cấp hoặc đã nhận.
 */
import * as React from "react";
import { ClipboardList, PackageCheck } from "lucide-react";
import { Button, Card, DataTable, SegmentedControl, Select, StatusBadge, type Column, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, NoteBox, NotConnected } from "@/components/common";
import { HandoffDrawer } from "@/components/g5-handoff";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dm, timeOf } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Row {
  order: { id: string; code: string; version: number; dataset: string; customer_name: string; legal_entity_name: string };
  owner: { id: string; display_name: string } | null;
  gates: { key: string; label: string; ok: boolean; detail: string }[];
  eligible: boolean;
  gates_label: string;
  fulfillment: { id: string; code: string; status: string; target_label: string; order_version: number; external_id: string | null } | null;
  fulfillment_status: string;
  fulfillment_label: string;
  fulfillment_tone: string;
  group: string;
  source_code: string;
  version_note: string | null;
  checklist: { done: number; total: number };
  needs_reconcile: boolean;
  can_send_new: boolean;
}
interface HandoffList {
  items: Row[];
  summary: { total: number; blocked: number; ready: number; unknown: number; active: number; completed: number };
  dataset: string;
  owners: { id: string; name: string }[];
  integration: { label: string; last_sync_at: string | null } | null;
  permissions: { can_request: boolean; can_execute: boolean };
  rule: string;
}

const STATUS = [
  { key: "all", label: "Tất cả trạng thái" },
  { key: "blocked", label: "Đang chặn" },
  { key: "ready", label: "Sẵn sàng" },
  { key: "unknown", label: "Chưa rõ kết quả" },
  { key: "active", label: "Đã tiếp nhận / đang triển khai" },
  { key: "completed", label: "Hoàn tất" },
  { key: "failed", label: "Lỗi bàn giao" }
];

export default function HandoffPage() {
  const [f, setF] = useUrlState({ status: "all", owner: "", dataset: "", order: "" });
  const path = `/handoff${qs({ status: f.status !== "all" ? f.status : null, owner: f.owner || null, dataset: f.dataset || null })}`;
  const s = useApi<HandoffList>(path);
  useRealtime(["fulfillment.updated", "order.updated", "contract.updated", "allocation.updated", "resync"], () => s.reload());
  const openChecklist = () => {
    const items = s.data?.items ?? [];
    const pick = items.find((r) => r.order.id === f.order) ?? items.find((r) => r.needs_reconcile) ?? items.find((r) => r.can_send_new) ?? items.find((r) => r.group === "active") ?? items[0];
    if (pick) setF({ order: pick.order.id });
  };
  const columns: Column<Row>[] = [
    { key: "order", header: "Đơn", cell: (r) => <span><span className="font-semibold text-navy">{r.order.code}</span> <DatasetBadge dataset={r.order.dataset === "DEMO-A" ? null : r.order.dataset} /><span className="block text-xs text-muted">{r.order.customer_name}</span></span> },
    { key: "gates", header: "Điều kiện ký và thu", cell: (r) => <span><span className={r.eligible ? "text-navy" : "text-danger"}>{r.gates_label}</span><span className="block text-xs text-muted">{r.gates.filter((g) => g.ok).length}/{r.gates.length} cổng đạt</span></span> },
    { key: "status", header: "Thực hiện", cell: (r) => <span><StatusBadge tone={(r.fulfillment_tone as Tone) ?? "neutral"}>{r.fulfillment_label}</StatusBadge>{r.can_send_new && r.fulfillment ? <span className="mt-1 block text-xs text-warning">Có thể gửi cập nhật v{r.order.version}</span> : null}</span> },
    { key: "source", header: "Mã nguồn", cell: (r) => <span><span className={r.fulfillment ? "text-navy" : "text-muted"}>{r.source_code}</span>{r.fulfillment?.external_id ? <span className="block text-xs text-muted">{r.fulfillment.external_id}</span> : null}</span> },
    { key: "checklist", header: "Checklist", hideable: true, cell: (r) => <span className="text-muted">{r.checklist.done}/{r.checklist.total}</span> },
    { key: "owner", header: "Phụ trách", hideable: true, defaultHidden: true, cell: (r) => r.owner?.display_name ?? "" },
    { key: "act", header: "", cell: (r) => <Button size="sm" variant="ghost" icon={<ClipboardList className="h-4 w-4" />} onClick={(e) => { e.stopPropagation(); setF({ order: r.order.id }); }} aria-label={`Mở checklist ${r.order.code}`}>Checklist</Button> }
  ];
  return (
    <>
      <PageHeader code="M27" title="Bàn giao và nghiệm thu" subtitle="Điều kiện ký · Phạm vi được cấp quyền"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<PackageCheck className="h-4 w-4" />} disabledReason={s.data?.items.length ? null : "Chưa có đơn trong phạm vi lọc"} onClick={openChecklist}>Mở checklist bàn giao</Button>} />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <label className="sr-only" htmlFor="ho-status">Trạng thái</label>
        <Select id="ho-status" value={f.status} onChange={(e) => setF({ status: e.target.value === "all" ? null : e.target.value })} className="h-11 w-full font-semibold sm:w-auto">
          {STATUS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
        <label className="sr-only" htmlFor="ho-owner">Người phụ trách</label>
        <Select id="ho-owner" value={f.owner} onChange={(e) => setF({ owner: e.target.value || null })} className="h-11 w-full font-semibold sm:w-auto">
          <option value="">Tất cả người phụ trách</option>
          {s.data?.owners.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
        <SegmentedControl label="Phạm vi dữ liệu" value={(f.dataset || s.data?.dataset || "DEMO-A") as "DEMO-A" | "SCENARIO" | "all"} onChange={(v) => setF({ dataset: v })} options={[{ key: "DEMO-A", label: "DEMO-A" }, { key: "SCENARIO", label: "Tình huống riêng" }, { key: "all", label: "Tất cả" }]} />
        {s.meta?.as_of ? <span className="text-sm text-muted md:ml-auto">Cập nhật {dm(s.meta.as_of)} · {timeOf(s.meta.as_of)}</span> : null}
      </div>
      <ApiState state={s}>
        {(d) => (
          <div className="space-y-4">
            {d.integration ? <NotConnected what="LMS / vận hành" lastSync={d.integration.last_sync_at} reason="Bàn giao gửi tới hệ thống đích mô phỏng; mã nguồn và trạng thái lấy từ phản hồi của hệ thống đích." sandbox={d.integration.label.includes("mô phỏng")} /> : null}
            <Card title="Cổng bàn giao và kết quả hệ thống đích" icon={<PackageCheck className="h-5 w-5" />}
              subtitle={`${d.summary.total} đơn · ${d.summary.blocked} đang chặn · ${d.summary.ready} có thể gửi · ${d.summary.unknown} chưa rõ kết quả · ${d.summary.active} đang thực hiện · ${d.summary.completed} hoàn tất`}>
              <DataTable<Row>
                columns={columns}
                rows={d.items}
                rowKey={(r) => r.order.id}
                onRowClick={(r) => setF({ order: r.order.id })}
                caption="Cổng bàn giao theo đơn"
                empty={<p className="p-6 text-center text-muted">Không có đơn đã xác nhận trong phạm vi lọc.</p>}
                footer={{ total: d.summary.total, source: "Sổ đơn + hệ thống đích (mô phỏng)", asOf: s.meta?.as_of ? `${dm(s.meta.as_of)} ${timeOf(s.meta.as_of)}` : null }}
                mobileCard={(r) => (
                  <div className="space-y-1.5 text-base">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-navy">{r.order.code}</span>
                      <StatusBadge tone={(r.fulfillment_tone as Tone) ?? "neutral"}>{r.fulfillment_label}</StatusBadge>
                    </div>
                    <p className="text-muted">{r.order.customer_name}</p>
                    <p className={r.eligible ? "text-navy" : "text-danger"}>{r.gates_label}</p>
                    <p className="text-muted">Mã nguồn: {r.source_code}</p>
                  </div>
                )}
              />
              {d.items.some((r) => r.version_note) ? <ul className="mt-3 space-y-1 text-xs text-warning">{d.items.filter((r) => r.version_note).map((r) => <li key={r.order.id}>{r.order.code}: {r.version_note}</li>)}</ul> : null}
              <div className="mt-5"><NoteBox>{d.rule}</NoteBox></div>
            </Card>
            <MetaBar meta={s.meta} onRefresh={s.reload} />
          </div>
        )}
      </ApiState>
      <HandoffDrawer orderId={f.order || null} onClose={() => setF({ order: null })} onChanged={s.reload} />
    </>
  );
}
