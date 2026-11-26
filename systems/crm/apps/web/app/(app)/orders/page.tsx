"use client";
/**
 * M23 Đơn hàng và bàn giao: cơ hội thắng, đơn hàng ngoài CRM (liên kết theo business key), sản phẩm, cam kết, người nhận, checklist,
 * trạng thái. Hành động chính: Tạo yêu cầu bàn giao. Một lần chốt chỉ sinh một yêu cầu; không tự cấp quyền học khi thanh toán chưa đạt.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardCheck, Inbox, PackageCheck, RefreshCw, Send } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, MemberPicker, MissingList, Money, PersonLabel, StatTile, StatusPill, type MemberLite } from "@/components/common";
import { CollectionPill, ConnectorBadge, G5SubNav, dateTimeText, usePost, type Connector, type PaymentDto } from "@/components/g5-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface OrderDto { id: string; business_key: string; source_system: string; external_order_id: string | null; status: string; status_label: string; order_total: string | null; currency: string; due_date: string | null; attempts: number; last_error: string | null; requested_at: string | null; linked_at: string | null; version: number }
interface Row {
  key: string; closure: { id: string; closed_at: string | null; agreed_amount: string | null; currency: string }; opportunity: { id: string; code: string; name: string; owner: MemberLite | null; status: string }; customer: { id: string; name: string };
  order: OrderDto | null; handoff: { id: string; status: string; status_label: string; target_label: string; enrollment_state: string; enrollment_label: string; product_name: string | null; receiver: MemberLite | null; version: number } | null; payment: PaymentDto | null;
}
interface ListData { items: Row[]; summary: { total: number; handoff: Record<string, number>; needs_reconcile: number; waiting_payment: number }; connectors: { orders: Connector | null; lms: Connector | null; finance: Connector | null }; can_create_handoff: boolean; can_receive: boolean }
interface ChecklistItem { key: string; label: string; done: boolean }
interface HandoffDetail {
  id: string; status: string; status_label: string; target_system: string; target_label: string; target_ref: string | null; enrollment_state: string; enrollment_label: string; needs_info_note: string | null; version: number;
  package: { buyer_verified?: { customer_name: string | null; contact_name: string | null; verified: boolean }; product?: { name: string; sku: string; kind: string } | null; product_version?: number | null; quote?: { code: string } | null; commitments?: string[]; payment_terms?: string | null; scope?: string | null; schedule?: string | null; checklist?: ChecklistItem[] };
  customer: { id: string; code: string; display_name: string } | null; opportunity: { id: string; code: string; name: string; owner: MemberLite | null; status: string }; receiver: MemberLite | null;
  order: OrderDto | null; payment: PaymentDto | null; audit: { action: string; actor_name: string | null; summary: string; reason: string | null; outcome: string; occurred_at: string }[];
  actions: { send_reason: string | null; receive_reason: string | null; needs_info_reason: string | null; complete_reason: string | null; checklist_editable: boolean };
  connectors: { orders: Connector | null; lms: Connector | null };
  sent_at: string | null; received_at: string | null; completed_at: string | null; created_at: string | null;
}

const SYSTEM_ITEMS = ["payment_condition", "enrollment"];
const HANDOFF_FILTERS: [string, string][] = [["", "Mọi trạng thái"], ["not_sent", "Chưa gửi"], ["sent", "Đã gửi"], ["received", "Đã nhận"], ["needs_info", "Cần bổ sung"], ["completed", "Hoàn tất"]];

export default function OrdersPage() {
  const [url, setUrl] = useUrlState({ handoff: "", status: "" });
  const list = useApi<ListData>(`/orders${qs({ handoff: url.status, limit: 200 })}`);
  const [sendTrigger, setSendTrigger] = React.useState(0);
  useRealtime(["handoff.updated", "payment.updated"], () => list.reload());
  const items = list.data?.items ?? [];
  const selectedId = url.handoff || items.find((x) => x.handoff)?.handoff?.id || "";
  const selected = items.find((x) => x.handoff?.id === selectedId) ?? null;
  const cols: Column<Row>[] = [
    { key: "opp", header: "Cơ hội thắng", cell: (r) => <span><span className="font-semibold text-navy">{r.opportunity.code}</span><span className="block text-xs text-muted">{r.customer.name} · chốt {dmy(r.closure.closed_at)}</span></span> },
    { key: "order", header: "Đơn hàng ngoài CRM", cell: (r) => (r.order ? <span><span className="font-mono text-sm">{r.order.external_order_id ?? "Chưa có mã"}</span><span className="block"><StatusPill status={r.order.status === "linked" ? "connected" : r.order.status === "needs_reconcile" ? "pending" : r.order.status} label={r.order.status_label} /></span></span> : <span className="text-xs text-muted">Chưa liên kết đơn</span>) },
    { key: "product", header: "Sản phẩm", hideable: true, cell: (r) => r.handoff?.product_name ?? "Chưa rõ" },
    { key: "total", header: "Giá trị đơn", align: "right", cell: (r) => <Money value={r.order?.order_total} currency={r.order?.currency ?? "VND"} /> },
    { key: "payment", header: "Thanh toán", cell: (r) => (r.payment ? <CollectionPill p={r.payment} /> : <span className="text-xs text-muted">Không có đơn</span>) },
    { key: "handoff", header: "Bàn giao", cell: (r) => (r.handoff ? <span className="flex flex-col items-start gap-1"><StatusPill status={r.handoff.status} label={r.handoff.status_label} />{r.handoff.enrollment_state !== "not_applicable" ? <span className="text-xs text-muted">{r.handoff.enrollment_label}</span> : null}</span> : null) },
    { key: "receiver", header: "Người nhận", hideable: true, cell: (r) => (r.handoff?.receiver ? <PersonLabel member={r.handoff.receiver} size={24} /> : <span className="text-xs text-muted">{r.handoff?.target_label ?? "Chưa chỉ định"}</span>) }
  ];
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        code="M23"
        title="Đơn hàng và bàn giao"
        subtitle="Cơ hội thắng · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<Send className="h-4 w-4" />} disabledReason={!selected?.handoff ? "Chọn một lần chốt thắng" : !list.data?.can_create_handoff ? "Vai trò của bạn không tạo yêu cầu bàn giao" : ["not_sent", "needs_info"].includes(selected.handoff.status) ? null : "Bàn giao này đã được gửi"} onClick={() => setSendTrigger((x) => x + 1)}>Tạo yêu cầu bàn giao</Button>}
      />
      <G5SubNav />
      <ApiState state={list}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
              <StatTile label="Chưa gửi" value={d.summary.handoff.not_sent ?? 0} tone={(d.summary.handoff.not_sent ?? 0) > 0 ? "warn" : "neutral"} />
              <StatTile label="Đã gửi, chờ nhận" value={d.summary.handoff.sent ?? 0} />
              <StatTile label="Cần bổ sung" value={d.summary.handoff.needs_info ?? 0} tone={(d.summary.handoff.needs_info ?? 0) > 0 ? "bad" : "neutral"} />
              <StatTile label="Hoàn tất" value={d.summary.handoff.completed ?? 0} tone="good" />
              <StatTile label="Đơn cần đối soát" value={d.summary.needs_reconcile} tone={d.summary.needs_reconcile ? "bad" : "neutral"} />
              <StatTile label="Ghi danh chờ thanh toán" value={d.summary.waiting_payment} />
            </div>
            <Card bodyClassName="p-4" title="Lần chốt thắng có đơn hoặc bàn giao" actions={<span className="flex flex-wrap gap-3"><ConnectorBadge c={d.connectors.orders} label="Hệ thống đơn hàng" /><ConnectorBadge c={d.connectors.lms} label="Đào tạo (LMS)" /></span>}>
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <label className="sr-only" htmlFor="handoff-filter">Trạng thái bàn giao</label>
                <Select id="handoff-filter" className="w-auto" value={url.status} onChange={(e) => setUrl({ status: e.target.value || null, handoff: null })}>
                  {HANDOFF_FILTERS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </div>
              <DataTable
                columns={cols}
                rows={d.items}
                rowKey={(r) => r.key}
                onRowClick={(r) => r.handoff && setUrl({ handoff: r.handoff.id })}
                caption="Cơ hội thắng, đơn hàng và bàn giao"
                empty={<EmptyHint icon={<Inbox className="h-6 w-6" />} title="Chưa có lần chốt thắng trong phạm vi" description="Sau khi chốt thắng, CRM liên kết đơn hàng và tạo yêu cầu bàn giao." />}
                mobileCard={(r) => (
                  <div className="space-y-1">
                    <p className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{r.opportunity.code} · {r.customer.name}</span>{r.handoff ? <StatusPill status={r.handoff.status} label={r.handoff.status_label} /> : null}</p>
                    <p className="text-sm text-muted">{r.order?.external_order_id ?? "Chưa có mã đơn"} · <Money value={r.order?.order_total} /></p>
                    {r.payment ? <CollectionPill p={r.payment} /> : null}
                  </div>
                )}
                footer={{ total: d.items.length, source: "Hệ thống đơn hàng + tài chính (mô phỏng)" }}
              />
              <div className="mt-2"><MetaBar meta={list.meta} onRefresh={list.reload} /></div>
            </Card>
            {selected?.handoff ? <HandoffPanel key={selected.handoff.id} id={selected.handoff.id} sendTrigger={sendTrigger} onChanged={list.reload} /> : null}
          </div>
        )}
      </ApiState>
    </div>
  );
}

function HandoffPanel({ id, sendTrigger, onChanged }: { id: string; sendTrigger: number; onChanged: () => void }) {
  const state = useApi<HandoffDetail>(`/handoffs/${id}`);
  useRealtime(["handoff.updated", "payment.updated"], () => state.reload());
  const [dialog, setDialog] = React.useState<null | "send" | "receive" | "needs_info" | "complete">(null);
  const [receiver, setReceiver] = React.useState<MemberLite[]>([]);
  const [form, setForm] = React.useState({ schedule: "", scope: "", note: "" });
  const [missing, setMissing] = React.useState<{ key: string; label: string }[]>([]);
  const last = React.useRef(sendTrigger);
  React.useEffect(() => {
    if (sendTrigger !== last.current) {
      last.current = sendTrigger;
      if (state.data && !state.data.actions.send_reason) openSend(state.data);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendTrigger]);
  const openSend = (h: HandoffDetail) => {
    setReceiver(h.receiver ? [h.receiver] : []);
    setForm({ schedule: h.package.schedule ?? "", scope: h.package.scope ?? "", note: "" });
    setDialog("send");
  };
  const act = usePost();
  const run = async (path: string, body: unknown, ok?: string) => {
    setMissing([]);
    const r = await act.run(path, body, ok);
    if (r.error?.details?.missing) setMissing(r.error.details.missing as { key: string; label: string }[]);
    state.reload();
    onChanged();
    return r.data;
  };
  return (
    <ApiState state={state}>
      {(h) => {
        const checklist = h.package.checklist ?? [];
        const p = h.payment;
        return (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
            <Card title={`Bàn giao đơn ${h.order?.external_order_id ?? h.opportunity.code}`} subtitle={`${h.opportunity.code} · ${h.opportunity.name}`} actions={<StatusPill status={h.status} label={h.status_label} />}>
              <KeyValue
                items={[
                  { label: "Khách hàng", value: h.customer ? <Link className="text-primary hover:underline" href={`/customers/${h.customer.id}`}>{h.customer.display_name}</Link> : "Chưa rõ" },
                  { label: "Nguồn", value: h.order ? `Hệ thống đơn hàng · ${h.order.business_key}` : "Chưa liên kết đơn" },
                  { label: "Giá trị đơn", value: <Money value={p?.order_total ?? h.order?.order_total} currency={h.order?.currency ?? "VND"} /> },
                  { label: "Tiền thu ròng", value: p && p.completeness !== "no_data" ? <Money value={p.net_received} currency={p.currency} /> : <span className="text-muted">Chưa có xác nhận từ tài chính</span> },
                  { label: "Còn phải thu", value: p && p.completeness !== "no_data" ? <Money value={p.outstanding} currency={p.currency} /> : <span className="text-muted">Chưa có dữ liệu</span> },
                  { label: "Đội nhận", value: h.receiver ? h.receiver.display_name : h.target_label },
                  { label: "Sản phẩm", value: h.package.product ? `${h.package.product.name}${h.package.product_version ? ` (giá v${h.package.product_version})` : ""}` : "Chưa rõ" },
                  { label: "Báo giá", value: h.package.quote?.code ?? "Không có" },
                  { label: "Ghi danh", value: h.enrollment_label }
                ]}
              />
              {h.enrollment_state === "waiting_payment" ? <Notice tone="warning" className="mt-4">Chưa cấp quyền học: chờ tài chính xác nhận thanh toán đạt điều kiện chính sách.</Notice> : null}
              {h.enrollment_state === "requested" ? <Notice tone="info" className="mt-4">Đã gửi yêu cầu ghi danh. Đào tạo (LMS) {h.connectors.lms?.status === "connected" ? "xác nhận cấp quyền" : "đang được đánh giá kết nối"}; CRM không tự cấp quyền học.</Notice> : null}
              {p?.refunded && Number(p.refunded) > 0 ? <Notice tone="warning" className="mt-3">Đơn có hoàn tiền <Money value={p.refunded} currency={p.currency} />. Kiểm tra lại điều kiện ghi danh với tài chính và đào tạo.</Notice> : null}
              {h.order && (h.order.status === "needs_reconcile" || h.order.status === "failed") ? (
                <Notice tone="danger" className="mt-3" title="Đơn hàng cần đối soát">
                  <span className="block">{h.order.last_error ?? "Chưa nhận xác nhận từ hệ thống đơn hàng."} Đã thử {h.order.attempts} lần.</span>
                  <Button size="sm" className="mt-2" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={act.pending} onClick={() => run(`/orders/${h.order!.id}/reconcile`, {}, "Đã đối soát đơn theo business key")}>Đối soát theo business key</Button>
                </Notice>
              ) : null}
              {h.needs_info_note ? <Notice tone="warning" className="mt-3" title="CSKH cần bổ sung">{h.needs_info_note}</Notice> : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={h.actions.send_reason} onClick={() => openSend(h)}>{h.status === "needs_info" ? "Gửi lại bàn giao" : "Gửi bàn giao"}</Button>
                <Button icon={<PackageCheck className="h-4 w-4" />} disabledReason={h.actions.receive_reason} onClick={() => setDialog("receive")}>Nhận bàn giao</Button>
                <Button disabledReason={h.actions.needs_info_reason} onClick={() => { setForm({ ...form, note: "" }); setDialog("needs_info"); }}>Cần bổ sung</Button>
                <Button icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={h.actions.complete_reason} onClick={() => setDialog("complete")}>Hoàn tất</Button>
              </div>
              <MissingList items={missing} />
            </Card>

            <div className="space-y-5">
              <Card title="Checklist bàn giao" icon={<ClipboardCheck className="h-5 w-5" />}>
                <ul className="divide-y divide-border">
                  {checklist.map((c) => {
                    const system = SYSTEM_ITEMS.includes(c.key);
                    const sub = c.key === "buyer_verified" ? `${h.package.buyer_verified?.customer_name ?? ""}${h.package.buyer_verified?.contact_name ? ` · ${h.package.buyer_verified.contact_name}` : ""}` : c.key === "scope" ? h.package.scope ?? "Chưa ghi phạm vi" : c.key === "schedule" ? h.package.schedule ?? "Chờ đơn vị nhận xác nhận" : c.key === "payment_condition" ? (p ? p.collection_label : "Kiểm tra tại hệ thống tài chính") : c.key === "enrollment" ? h.enrollment_label : "";
                    return (
                      <li key={c.key} className="flex items-start justify-between gap-3 py-3">
                        <span className="min-w-0">
                          <span className={cn("block font-semibold", c.done ? "text-navy" : "text-text")}>{c.label}</span>
                          <span className="block text-sm text-muted">{sub}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <StatusBadge tone={c.done ? "success" : system ? "info" : "warning"}>{c.done ? "Đã xong" : system ? "Hệ thống cập nhật" : "Chờ"}</StatusBadge>
                          {!system ? <Button size="sm" variant="ghost" disabledReason={h.actions.checklist_editable ? null : "Không sửa checklist ở trạng thái này"} onClick={() => run(`/handoffs/${h.id}/checklist`, { key: c.key, done: !c.done, expected_version: h.version })}>{c.done ? "Bỏ đánh dấu" : "Đánh dấu xong"}</Button> : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {h.package.commitments?.length ? <><h3 className="mt-4 text-sm font-bold text-navy">Cam kết</h3><ul className="mt-1 list-disc pl-5 text-sm">{h.package.commitments.map((x) => <li key={x}>{x}</li>)}</ul></> : null}
                {h.package.payment_terms ? <p className="mt-3 text-sm"><span className="text-muted">Điều kiện thanh toán: </span>{h.package.payment_terms}</p> : null}
              </Card>
              <Card title="Lịch sử">
                {h.audit.length ? <AuditTimeline items={h.audit.map((a) => ({ at: dateTimeText(a.occurred_at), title: a.summary, actor: a.actor_name ?? undefined, detail: a.reason ?? undefined, tone: a.outcome === "denied" ? ("warning" as const) : undefined }))} /> : <p className="text-sm text-muted">Chưa có.</p>}
              </Card>
            </div>

            <Modal open={dialog === "send"} onClose={() => setDialog(null)} title={`Gửi bàn giao ${h.opportunity.code}`} footer={<><Button onClick={() => setDialog(null)}>Huỷ</Button><Button variant="primary" loading={act.pending} onClick={async () => { const r = await run(`/handoffs/${h.id}/send`, { expected_version: h.version, receiver_member_id: receiver[0]?.id ?? null, schedule: form.schedule.trim() || null, scope: form.scope.trim() || null }, "Đã gửi bàn giao"); if (r) setDialog(null); }}>Gửi bàn giao</Button></>}>
              <div className="space-y-4">
                <Notice tone="info">Gói bàn giao chỉ gồm dữ liệu cần thiết: người mua đã xác minh, sản phẩm và phiên bản, cam kết, điều kiện thanh toán, phạm vi, lịch, người nhận, checklist.</Notice>
                <Field label="Người nhận (CSKH)" hint="Để trống: gửi cho đội CSKH chưa chỉ định người">
                  <MemberPicker value={receiver} onChange={setReceiver} team="team_cskh" label="Chọn người nhận bàn giao" />
                </Field>
                <Field label="Lịch dự kiến" htmlFor="hf-schedule"><Input id="hf-schedule" value={form.schedule} onChange={(e) => setForm({ ...form, schedule: e.target.value })} /></Field>
                <Field label="Phạm vi dịch vụ" htmlFor="hf-scope"><Textarea id="hf-scope" rows={3} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} /></Field>
              </div>
            </Modal>
            <Modal open={dialog === "needs_info"} onClose={() => setDialog(null)} title="Yêu cầu bổ sung bàn giao" footer={<><Button onClick={() => setDialog(null)}>Huỷ</Button><Button variant="warning" loading={act.pending} disabledReason={form.note.trim().length < 5 ? "Ghi nội dung cần bổ sung (ít nhất 5 ký tự)" : null} onClick={async () => { const r = await run(`/handoffs/${h.id}/needs-info`, { note: form.note, expected_version: h.version }, "Đã gửi yêu cầu bổ sung"); if (r) setDialog(null); }}>Gửi yêu cầu</Button></>}>
              <Field label="Nội dung cần bổ sung" htmlFor="hf-note" required><Textarea id="hf-note" rows={3} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            </Modal>
            <ConfirmDialog open={dialog === "receive"} onClose={() => setDialog(null)} loading={act.pending} title={`Nhận bàn giao ${h.opportunity.code}?`} confirmLabel="Nhận bàn giao" description="Bạn xác nhận đã nhận gói bàn giao và chịu trách nhiệm theo dõi sau bán." onConfirm={async () => { await run(`/handoffs/${h.id}/receive`, { expected_version: h.version }, "Đã nhận bàn giao"); setDialog(null); }} />
            <ConfirmDialog open={dialog === "complete"} onClose={() => setDialog(null)} loading={act.pending} title={`Hoàn tất bàn giao ${h.opportunity.code}?`} confirmLabel="Hoàn tất" description="Các mục checklist cần xong trước khi hoàn tất. Ghi danh và thanh toán do hệ thống chuyên trách cập nhật." onConfirm={async () => { await run(`/handoffs/${h.id}/complete`, { expected_version: h.version }, "Đã hoàn tất bàn giao"); setDialog(null); }} />
          </div>
        );
      }}
    </ApiState>
  );
}
