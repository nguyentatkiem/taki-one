"use client";
/**
 * M24 Thanh toán và công nợ liên kết: tổng đơn, đã thu xác nhận, hoàn tiền (giữ riêng), thu ròng = thu − hoàn, còn phải thu, hạn,
 * nguồn và thời điểm. Hành động chính: Mở đối soát (sổ sự kiện vs bản đọc). CRM KHÔNG sửa tiền: không có ô nhập số tiền ở đây.
 */
import * as React from "react";
import { Calculator, Inbox, Scale } from "lucide-react";
import { Button, Card, DataTable, MetricCard, Modal, Notice, Select, StatusBadge, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, NotConnected, PersonLabel, SearchBox, StatusPill, type MemberLite } from "@/components/common";
import { CollectionPill, ConnectorBadge, G5SubNav, dateTimeText, usePost, type Connector, type PaymentDto } from "@/components/g5-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dmy, money as fmtMoney } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Row extends PaymentDto { external_order_id: string | null; order_status: string; opportunity: { id: string; code: string; name: string; owner: MemberLite | null }; customer: { id: string; name: string }; enrollment_state: string | null; enrollment_label: string | null }
interface ListData { items: Row[]; totals: Record<string, { order_total: string; gross_received: string; refunded: string; net_received: string; outstanding: string; rows: number }>; rows_without_finance_data: number; connector: Connector | null; definitions: { net_received: string; outstanding: string }; can_reconcile: boolean }
interface LedgerEvent { id: string; event_id: string; aggregate_version: number; kind: string; kind_label: string; amount: string | null; gross_received: string | null; refunded: string | null; order_total: string | null; occurred_at: string; received_at: string; source_system: string }
interface Detail extends Omit<Row, "customer" | "opportunity"> { customer: { id: string; display_name: string } | null; opportunity: { id: string; code: string; name: string; status: string }; ledger: LedgerEvent[]; receipts: LedgerEvent[]; refunds: LedgerEvent[]; connector: Connector | null; can_reconcile: boolean; handoff: { id: string; status: string; enrollment_state: string; enrollment_label: string } | null }
interface Recon { ledger: LedgerEvent[]; stored: Record<string, unknown> | null; recomputed: Record<string, unknown>; matches: Record<string, boolean>; all_match: boolean; gaps: number[]; can_recompute: boolean; note: string }

const FIELD_LABELS: Record<string, string> = { aggregate_version: "Phiên bản sự kiện", order_total: "Tổng đơn", gross_received: "Thu đã xác nhận", refunded: "Hoàn đã xác nhận", net_received: "Tiền thu ròng", outstanding: "Còn phải thu" };

export default function PaymentsPage() {
  const [f, setF] = useUrlState({ order: "", collection: "", q: "", overdue: "" });
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const t = setTimeout(() => { if (search !== f.q) setF({ q: search || null }); }, 300);
    return () => clearTimeout(t);
  }, [search, f.q, setF]);
  const list = useApi<ListData>(`/payments${qs({ collection: f.collection, q: f.q, overdue: f.overdue, limit: 200 })}`);
  const [reconOpen, setReconOpen] = React.useState(false);
  useRealtime(["payment.updated", "handoff.updated"], () => list.reload());
  const items = list.data?.items ?? [];
  const selectedId = f.order || items[0]?.order_link_id || "";
  const cols: Column<Row>[] = [
    { key: "order", header: "Đơn hàng", cell: (r) => <span><span className="font-mono font-semibold text-navy">{r.external_order_id ?? "Chưa có mã"}</span><span className="block text-xs text-muted">{r.opportunity.code} · {r.customer.name}</span></span> },
    { key: "total", header: "Tổng đơn", align: "right", cell: (r) => <Money value={r.order_total} currency={r.currency} /> },
    { key: "gross", header: "Đã thu xác nhận", align: "right", cell: (r) => <Money value={r.gross_received} currency={r.currency} empty="Chưa có xác nhận" /> },
    { key: "refund", header: "Hoàn", align: "right", cell: (r) => <Money value={r.refunded} currency={r.currency} empty="Chưa có xác nhận" /> },
    { key: "net", header: "Thu ròng", align: "right", cell: (r) => <Money value={r.net_received} currency={r.currency} empty="Chưa có xác nhận" /> },
    { key: "outstanding", header: "Còn phải thu", align: "right", cell: (r) => <Money value={r.outstanding} currency={r.currency} empty="Chưa có dữ liệu" /> },
    { key: "due", header: "Hạn", cell: (r) => <span className={r.overdue ? "font-semibold text-danger" : undefined}>{dmy(r.due_date)}{r.overdue ? " · quá hạn" : ""}</span> },
    { key: "status", header: "Trạng thái", cell: (r) => <span className="flex flex-col items-start gap-1"><CollectionPill p={r} />{r.completeness === "partial" ? <StatusPill status="pending" label="Thiếu sự kiện" tone="warning" /> : null}</span> },
    { key: "owner", header: "Phụ trách", hideable: true, defaultHidden: true, cell: (r) => <PersonLabel member={r.opportunity.owner} size={24} /> }
  ];
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader code="M24" title="Thanh toán và công nợ liên kết" subtitle="Tổng đơn · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Scale className="h-4 w-4" />} disabledReason={selectedId ? null : "Chưa có đơn để đối soát"} onClick={() => setReconOpen(true)}>Mở đối soát</Button>} />
      <G5SubNav />
      <ApiState state={list}>
        {(d) => (
          <div className="space-y-5">
            {d.connector?.status !== "connected" ? <NotConnected what="Hệ thống tài chính" lastSync={d.connector?.last_sync_at} reason="số liệu là bản đọc cuối cùng đã nhận" /> : null}
            {selectedId ? <PaymentDetail key={selectedId} id={selectedId} /> : null}
            <Card bodyClassName="p-4" title="Đơn liên kết trong phạm vi" actions={<ConnectorBadge c={d.connector} label="Tài chính" />}>
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <SearchBox className="min-w-[220px] flex-1" value={search} onChange={setSearch} placeholder="Tìm mã đơn, mã cơ hội, khách hàng" label="Tìm đơn" />
                <label className="sr-only" htmlFor="collection-filter">Trạng thái thu</label>
                <Select id="collection-filter" className="w-auto" value={f.collection} onChange={(e) => setF({ collection: e.target.value || null })}>
                  <option value="">Mọi trạng thái thu</option>
                  <option value="unpaid">Chưa thu</option>
                  <option value="partial">Thu một phần</option>
                  <option value="paid">Đã thu đủ</option>
                  <option value="overpaid">Thu vượt</option>
                </Select>
                <Button variant={f.overdue === "1" ? "primary" : "secondary"} size="sm" onClick={() => setF({ overdue: f.overdue === "1" ? null : "1" })}>Quá hạn</Button>
              </div>
              <DataTable
                columns={cols}
                rows={d.items}
                rowKey={(r) => r.order_link_id}
                onRowClick={(r) => setF({ order: r.order_link_id })}
                caption="Bản đọc thanh toán theo đơn"
                empty={<EmptyHint icon={<Inbox className="h-6 w-6" />} title="Không có đơn phù hợp" description="Đơn được liên kết sau khi chốt thắng; tiền chỉ cập nhật từ hệ thống tài chính." />}
                mobileCard={(r) => (
                  <div className="space-y-1">
                    <p className="flex items-center justify-between gap-2"><span className="font-mono font-semibold text-navy">{r.external_order_id ?? r.opportunity.code}</span><CollectionPill p={r} /></p>
                    <p className="text-sm">{r.customer.name}</p>
                    <p className="text-sm text-muted">Thu ròng <Money value={r.net_received} empty="Chưa có xác nhận" /> · còn <Money value={r.outstanding} empty="Chưa có dữ liệu" /></p>
                  </div>
                )}
                footer={{ total: d.items.length, source: "Hệ thống tài chính (mô phỏng)", asOf: list.meta?.as_of ? dateTimeText(list.meta.as_of) : null }}
              />
              {Object.entries(d.totals).map(([cur, t]) => (
                <div key={cur} className="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-subtle px-4 py-3 text-sm md:grid-cols-5">
                  <span><span className="block text-xs text-muted">Tổng đơn ({t.rows} đơn)</span><Money value={t.order_total} currency={cur} /></span>
                  <span><span className="block text-xs text-muted">Đã thu</span><Money value={t.gross_received} currency={cur} /></span>
                  <span><span className="block text-xs text-muted">Hoàn</span><Money value={t.refunded} currency={cur} /></span>
                  <span><span className="block text-xs text-muted">Thu ròng</span><Money value={t.net_received} currency={cur} /></span>
                  <span><span className="block text-xs text-muted">Còn phải thu</span><Money value={t.outstanding} currency={cur} /></span>
                </div>
              ))}
              {d.rows_without_finance_data ? <p className="mt-2 text-xs text-muted">{d.rows_without_finance_data} đơn chưa có xác nhận từ tài chính, không cộng vào tổng.</p> : null}
              <p className="mt-2 text-xs text-muted">{d.definitions.net_received}. {d.definitions.outstanding}.</p>
              <div className="mt-2"><MetaBar meta={list.meta} onRefresh={list.reload} /></div>
            </Card>
            {selectedId ? <ReconcileModal id={selectedId} open={reconOpen} onClose={() => setReconOpen(false)} onChanged={list.reload} /> : null}
          </div>
        )}
      </ApiState>
    </div>
  );
}

function PaymentDetail({ id }: { id: string }) {
  const state = useApi<Detail>(`/payments/${id}`);
  useRealtime(["payment.updated"], () => state.reload());
  return (
    <ApiState state={state} skeletonRows={4}>
      {(p) => {
        const hasData = p.completeness !== "no_data";
        const formula = hasData ? `${fmtMoney(p.gross_received, p.currency, { short: true })} − ${fmtMoney(p.refunded, p.currency, { short: true })} = ${fmtMoney(p.net_received, p.currency, { short: true })}` : "Chưa có xác nhận từ tài chính";
        return (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard label={`Giá trị đơn ${p.external_order_id ?? ""}`} value={<Money value={p.order_total} currency={p.currency} short />} footnote={<p className="mt-1 text-xs text-muted">{p.customer?.display_name} · nguồn {p.order_total_source === "finance" ? "tài chính" : p.order_total_source === "order_system" ? "hệ thống đơn hàng" : "chưa có"}</p>} />
              <MetricCard label="Thu đã xác nhận" value={hasData ? <Money value={p.gross_received} currency={p.currency} short /> : <span className="text-base text-muted">Chưa có xác nhận</span>} footnote={<p className="mt-1 text-xs text-muted">{p.source_label ?? "Chưa nhận sự kiện từ tài chính"}</p>} />
              <MetricCard label="Hoàn đã xác nhận" value={hasData ? <Money value={p.refunded} currency={p.currency} short /> : <span className="text-base text-muted">Chưa có xác nhận</span>} footnote={<p className="mt-1 text-xs text-muted">{p.refunds.length ? `${p.refunds.length} giao dịch hoàn` : "Không có giao dịch hoàn"}</p>} />
              <MetricCard label="Tiền thu ròng" value={hasData ? <Money value={p.net_received} currency={p.currency} short /> : <span className="text-base text-muted">Chưa có xác nhận</span>} footnote={<p className="mt-1 text-xs text-muted">{formula}</p>} definition={{ formula: "Thu đã xác nhận − hoàn đã xác nhận (hệ thống tài chính)", source: "Sổ sự kiện thanh toán có chữ ký", na: "Khi tài chính chưa gửi xác nhận cho đơn", asOf: p.as_of ? dateTimeText(p.as_of) : null }} />
            </div>
            <Card title="Lịch sử đối soát · Chỉ đọc" subtitle={`${p.opportunity.code} · ${p.opportunity.name}`} actions={<CollectionPill p={p} />}>
              {p.ledger.length ? (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full min-w-[640px] text-sm">
                    <caption className="sr-only">Sổ sự kiện thanh toán của đơn</caption>
                    <thead className="bg-table-head text-left text-navy">
                      <tr><th scope="col" className="px-3 py-2.5">Giao dịch</th><th scope="col" className="px-3 py-2.5">Ngày</th><th scope="col" className="px-3 py-2.5">Loại</th><th scope="col" className="px-3 py-2.5 text-right">Số tiền</th><th scope="col" className="px-3 py-2.5 text-right">Phiên bản</th><th scope="col" className="px-3 py-2.5">Trạng thái</th></tr>
                    </thead>
                    <tbody>
                      {p.ledger.map((e) => (
                        <tr key={e.id} className="border-t border-border">
                          <td className="px-3 py-2.5 font-mono text-xs font-semibold">{e.event_id}</td>
                          <td className="px-3 py-2.5">{dmy(e.occurred_at)}</td>
                          <td className="px-3 py-2.5">{e.kind_label}</td>
                          <td className="px-3 py-2.5 text-right">{e.kind === "snapshot" ? <span className="text-xs">Thu <Money value={e.gross_received} /> · hoàn <Money value={e.refunded} /></span> : <Money value={e.kind === "refunded" && e.amount ? `-${e.amount}` : e.amount} />}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{e.aggregate_version}</td>
                          <td className="px-3 py-2.5"><StatusBadge tone="success">Đã xác nhận</StatusBadge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <EmptyHint title="Chưa có sự kiện thanh toán" description="Thắng không đồng nghĩa đã thu: chờ hệ thống tài chính gửi xác nhận." />}
              {p.missing_reason ? <Notice tone="warning" className="mt-4">{p.missing_reason}</Notice> : null}
              <Notice tone="info" className="mt-4">
                Còn phải thu theo nguồn tài chính: <Money value={p.outstanding} currency={p.currency} empty="chưa có dữ liệu" />{p.due_date ? `, hạn ${dmy(p.due_date)}` : ""}. Sửa tiền thực hiện ở hệ thống tài chính; CRM chỉ đọc lại qua sự kiện có chữ ký.
              </Notice>
              {p.handoff && p.handoff.enrollment_state !== "not_applicable" ? <p className="mt-3 text-sm"><span className="text-muted">Ghi danh: </span>{p.handoff.enrollment_label}</p> : null}
            </Card>
          </div>
        );
      }}
    </ApiState>
  );
}

function ReconcileModal({ id, open, onClose, onChanged }: { id: string; open: boolean; onClose: () => void; onChanged: () => void }) {
  const state = useApi<Recon>(open ? `/payments/${id}/reconcile` : null);
  const post = usePost();
  return (
    <Modal open={open} onClose={onClose} title="Đối soát thanh toán" size="lg" footer={<>
      <Button onClick={onClose}>Đóng</Button>
      <Button variant="primary" icon={<Calculator className="h-4 w-4" />} loading={post.pending} disabledReason={state.data?.can_recompute ? null : "Chỉ tài chính tính lại bản đọc (không sửa tiền)"} onClick={async () => { const r = await post.run(`/payments/${id}/recompute`, {}, "Đã tính lại bản đọc từ sổ sự kiện"); if (r.data) { state.reload(); onChanged(); } }}>Tính lại bản đọc từ sổ</Button>
    </>}>
      <ApiState state={state} skeletonRows={4}>
        {(r) => (
          <div className="space-y-4">
            <Notice tone={r.all_match ? "success" : "warning"} title={r.all_match ? "Bản đọc khớp sổ sự kiện" : "Bản đọc lệch sổ sự kiện hoặc thiếu dữ liệu"}>{r.note}</Notice>
            {r.gaps.length ? <Notice tone="warning">Thiếu sự kiện phiên bản {r.gaps.join(", ")}: chờ tài chính gửi bổ sung, số liệu đánh dấu chưa đầy đủ.</Notice> : null}
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[520px] text-sm">
                <caption className="sr-only">So sánh bản đọc đã lưu và tính lại từ sổ</caption>
                <thead className="bg-table-head text-left text-navy"><tr><th scope="col" className="px-3 py-2">Chỉ số</th><th scope="col" className="px-3 py-2 text-right">Bản đọc đã lưu</th><th scope="col" className="px-3 py-2 text-right">Tính lại từ sổ</th><th scope="col" className="px-3 py-2">Kết quả</th></tr></thead>
                <tbody>
                  {Object.keys(FIELD_LABELS).map((k) => (
                    <tr key={k} className="border-t border-border">
                      <td className="px-3 py-2">{FIELD_LABELS[k]}</td>
                      <td className="px-3 py-2 text-right">{k === "aggregate_version" ? String(r.stored?.[k] ?? "Chưa có") : <Money value={(r.stored?.[k] as string | null) ?? null} empty="Chưa có" />}</td>
                      <td className="px-3 py-2 text-right">{k === "aggregate_version" ? String(r.recomputed[k] ?? "") : <Money value={(r.recomputed[k] as string | null) ?? null} empty="Chưa có" />}</td>
                      <td className="px-3 py-2">{r.matches[k] ? <StatusBadge tone="success">Khớp</StatusBadge> : <StatusBadge tone="warning">Lệch</StatusBadge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="text-sm font-bold text-navy">Sổ sự kiện ({r.ledger.length})</h3>
            <ul className="divide-y divide-border text-sm">
              {r.ledger.map((e) => (
                <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span className="font-mono text-xs">{e.event_id} · v{e.aggregate_version}</span>
                  <span>{e.kind_label} · {e.kind === "snapshot" ? <>thu <Money value={e.gross_received} /></> : <Money value={e.amount} />}</span>
                  <span className="text-xs text-muted">nhận {dateTimeText(e.received_at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </ApiState>
    </Modal>
  );
}
