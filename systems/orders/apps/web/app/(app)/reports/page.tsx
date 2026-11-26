"use client";
/**
 * M29 Báo cáo thu tiền và chuyển đổi: chỉ số theo định nghĩa (đơn, hợp đồng, thu, phân bổ, hoàn, công nợ, dự kiến), nguồn, kỳ,
 * thời điểm; drill-down "Xem giao dịch nguồn" dùng CÙNG bộ dòng với báo cáo (live hoặc snapshot đã chốt); chốt ngày; xuất CSV theo quyền.
 * Không lấy tiền thu làm doanh thu kế toán; không cộng giá trị hợp đồng với giá trị đơn.
 */
import * as React from "react";
import Link from "next/link";
import { Download, FileSearch, Lock, LockOpen } from "lucide-react";
import { Button, Card, ConfirmDialog, Drawer, Field, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox, NotConnected, SimpleTable, StateChip, TimeText, useStepUp } from "@/components/common";
import { ScopeFilters, ScopeLine } from "@/components/g6-ui";
import { PAYMENT_STATUS } from "@taki/contracts";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money, moneyShort, timeOf } from "@/lib/format";

interface Metric { key: string; label: string; definition: string; source: string; value: string | number | null; count: number | null; unit: string; period: boolean; reason?: string | null; in_period?: number }
interface Report {
  period: { from: string; to: string; as_of: string; timezone: string };
  dataset: string;
  dataset_label: string;
  scope_label: string;
  source: "live" | "snapshot";
  snapshot: { id: string; status: string; as_of: string; closed_at: string | null; closed_by: { display_name: string } | null; definition_version: string; reopen_reason: string | null } | null;
  built_at: string;
  definition_version: string;
  metrics: Metric[];
  orders: { order_id: string; code: string; customer: string; obligation: string; net_allocated: string; receivable: string; payment_status: string }[];
  order_totals: { obligation: string; net_allocated: string; receivable: string; gross_allocated: string; refunded: string };
  book: { confirmed_receipts: string; refunded_all: string; net_receipts_book: string; unallocated: string; pending_unconfirmed: string } | null;
  expected_by_month: { month: string; amount: string; count: number }[];
  accounting_revenue: { label: string; definition: string; status_label: string; last_sync_at: string | null };
  closes: { id: string; as_of: string; dataset: string; status: string; closed_at: string | null; closed_by: { display_name: string } | null; definition_version: string }[];
  rules: string[];
}
interface Drill { metric: string; label: string; definition: string | null; columns: { key: string; label: string }[]; rows: (Record<string, string | number | null> & { id: string; link: string | null })[]; count: number; total: string | null; period: { from: string; to: string; as_of: string }; source: string }
interface ExportRow { id: string; kind: string; status: string; row_count: number | null; file_name: string | null; denied_reason: string | null; created_at: string; expires_at: string | null; downloaded_at: string | null }

const EXPORT_KINDS = [
  { key: "orders", label: "Đối chiếu theo đơn" },
  { key: "receipts", label: "Khoản thu đã xác nhận" },
  { key: "allocations", label: "Phân bổ" },
  { key: "refunds", label: "Hoàn tiền" },
  { key: "overdue", label: "Nợ quá hạn theo đợt" },
  { key: "expected", label: "Tiền dự kiến" },
  { key: "order_value", label: "Giá trị đơn theo ngày xác nhận" },
  { key: "contracts", label: "Hợp đồng đang hiệu lực" },
  { key: "unallocated", label: "Tiền chưa phân bổ" }
];
const EXPORT_STATUS: Record<string, { label: string; tone: "pending" | "success" | "danger" | "neutral" }> = { queued: { label: "Đang tạo", tone: "pending" }, ready: { label: "Sẵn sàng", tone: "success" }, denied: { label: "Bị từ chối", tone: "danger" }, expired: { label: "Hết hạn", tone: "neutral" }, failed: { label: "Lỗi", tone: "danger" } };

function metricValue(m: Metric) {
  if (m.value === null) return <span className="text-base font-normal text-muted">Ngoài phạm vi</span>;
  if (m.unit === "VND") return moneyShort(String(m.value));
  return `${m.value} ${m.unit}`;
}

export default function ReportsPage() {
  const toast = useToast();
  const { can } = useSession();
  const stepUp = useStepUp();
  const [f, setF] = useUrlState({ dataset: "DEMO-A", from: "", to: "", legal_entity: "", snapshot_id: "" });
  const filters = { dataset: f.dataset, from: f.from || null, to: f.snapshot_id ? null : f.to || null, legal_entity: f.snapshot_id ? null : f.legal_entity || null, snapshot_id: f.snapshot_id || null };
  const state = useApi<Report>(`/reports${qs(filters)}`);
  const exportsState = useApi<ExportRow[]>(can("report.export") ? "/exports" : null, { pollMs: 8000 });
  const [drill, setDrill] = React.useState<string | null>(null);
  const drillState = useApi<Drill>(drill ? `/reports/drilldown${qs({ ...filters, metric: drill })}` : null);
  const [closeOpen, setCloseOpen] = React.useState(false);
  const [reopen, setReopen] = React.useState<string | null>(null);
  const [kind, setKind] = React.useState("orders");
  useRealtime(["report.updated", "receipt.updated", "allocation.updated", "refund.updated", "notification.created", "resync"], () => {
    state.reload();
    exportsState.reload();
  });
  const close = useAction(async (key: string) => api.post<{ id: string }>("/period-closes", { as_of: state.data!.period.to, dataset: f.dataset, legal_entity_id: f.legal_entity || null }, key));
  const doReopen = useAction(async (key: string, id: string, reason: string) => api.post(`/period-closes/${id}/reopen`, { reason }, key));
  const createExport = useAction(async (key: string, k: string) => api.post("/exports", { kind: k, filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) }, key));
  const download = async (e: ExportRow) => {
    const res = await fetch(`/api/v1/exports/${e.id}/download`, { credentials: "same-origin" });
    if (!res.ok) {
      const b = await res.json().catch(() => null);
      toast.push({ tone: "danger", title: b?.detail ?? "Không tải được tệp", detail: b?.code ? `Mã ${b.code}` : undefined });
      exportsState.reload();
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = e.file_name ?? `${e.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    exportsState.reload();
  };
  return (
    <>
      <PageHeader code="M29" title="Báo cáo thu tiền và chuyển đổi" subtitle="Đơn · Phạm vi được cấp quyền" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<FileSearch className="h-4 w-4" />} onClick={() => setDrill("receipts")}>Xem giao dịch nguồn</Button>} />
      <ScopeFilters
        value={{ ...f, to: f.to }}
        onChange={(p) => setF(p)}
        showFrom
        dateLabel="Ngày chốt (đến ngày)"
        extra={
          <Field label="Snapshot đã chốt" htmlFor="rp-snap" className="lg:w-72">
            <Select id="rp-snap" value={f.snapshot_id} onChange={(e) => setF({ snapshot_id: e.target.value || null })}>
              <option value="">Số liệu hiện tại (live)</option>
              {(state.data?.closes ?? []).map((c) => <option key={c.id} value={c.id}>Chốt {dmy(c.as_of)}{c.status === "reopened" ? " (đã mở lại)" : ""}</option>)}
            </Select>
          </Field>
        }
      />
      <ApiState state={state} skeletonRows={10}>
        {(d) => (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
              <ScopeLine scopeLabel={d.scope_label} dataset={`${d.dataset} · ${d.orders.length} đơn`} asOf={d.period.as_of} updatedAt={d.built_at} />
              {d.source === "snapshot" && d.snapshot ? <StatusBadge tone={d.snapshot.status === "closed" ? "success" : "warning"} icon={<Lock className="h-3 w-3" />}>Snapshot chốt {dmy(d.snapshot.as_of)}{d.snapshot.status === "reopened" ? " · đã mở lại" : ""}</StatusBadge> : <StatusBadge tone="info">Số liệu live</StatusBadge>}
            </div>
            <p className="-mt-3 text-sm text-muted">Kỳ {dmy(d.period.from)} đến {dmy(d.period.to)} · múi giờ {d.period.timezone} · định nghĩa {d.definition_version}{d.snapshot ? ` · chốt bởi ${d.snapshot.closed_by?.display_name ?? ""} lúc ${timeOf(d.snapshot.closed_at)} ${dmy(d.snapshot.closed_at)}` : ""}</p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {d.metrics.map((m) => (
                <section key={m.key} className="flex flex-col rounded-xl border border-border bg-surface p-5 shadow-card">
                  <p className="text-[15px] text-muted">{m.label}</p>
                  <p className="mt-2 text-[28px] font-extrabold leading-none text-navy tabular-nums">{metricValue(m)}</p>
                  <p className="mt-2 text-xs text-muted">{m.period ? `Trong kỳ · ${m.count ?? 0} bản ghi` : `Tại ngày chốt · ${m.count ?? 0} bản ghi`}{m.key === "contracts" && m.in_period !== undefined ? ` · ${m.in_period} hiệu lực trong kỳ` : ""}</p>
                  <p className="mt-2 flex-1 text-xs leading-relaxed text-muted">{m.reason ?? m.definition}</p>
                  <p className="mt-1 text-[11px] text-muted">Nguồn: {m.source}</p>
                  <Button size="sm" variant="link" className="mt-2 self-start" disabledReason={m.value === null ? "Ngoài phạm vi quyền của bạn" : null} onClick={() => setDrill(m.key)}>Xem giao dịch nguồn</Button>
                </section>
              ))}
              <section className="flex flex-col rounded-xl border border-border bg-surface p-5 shadow-card">
                <p className="text-[15px] text-muted">{d.accounting_revenue.label}</p>
                <p className="mt-2 text-[24px] font-extrabold leading-none text-navy">{d.accounting_revenue.status_label}</p>
                <p className="mt-2 flex-1 text-xs leading-relaxed text-muted">{d.accounting_revenue.definition}</p>
                <p className="mt-1 text-[11px] text-muted">{d.accounting_revenue.last_sync_at ? `Đồng bộ cuối ${dmy(d.accounting_revenue.last_sync_at)}` : "Chưa từng đồng bộ"}</p>
              </section>
            </div>
            <Card title="Đối chiếu nghĩa vụ và thu tiền theo khách hàng" actions={<Button size="sm" variant="ghost" onClick={() => setDrill("orders")}>Xem giao dịch nguồn</Button>}>
              {d.orders.length ? (
                <>
                  <div className="hidden md:block">
                    <SimpleTable
                      head={["Đơn / Khách hàng", "Nghĩa vụ", "Thu ròng", "Còn phải thu", "Trạng thái"]}
                      rows={[
                        ...d.orders.map((o) => [<Link key="c" href={`/orders/${o.order_id}`} className="hover:underline">{o.code} · {o.customer.replace(/^Công ty\s+/i, "")}</Link>, <span key="a" className="tabular-nums">{money(o.obligation)}</span>, <span key="b" className="tabular-nums">{money(o.net_allocated)}</span>, <span key="r" className="tabular-nums">{money(o.receivable)}</span>, <StateChip key="s" map={PAYMENT_STATUS} value={o.payment_status} />]),
                        [<span key="t" className="font-extrabold">Tổng theo bộ lọc</span>, <span key="a" className="font-bold tabular-nums">{money(d.order_totals.obligation)}</span>, <span key="b" className="font-bold tabular-nums">{money(d.order_totals.net_allocated)}</span>, <span key="r" className="font-bold tabular-nums">{money(d.order_totals.receivable)}</span>, ""]
                      ]}
                    />
                  </div>
                  <ul className="space-y-2 md:hidden">
                    {d.orders.map((o) => (
                      <li key={o.order_id} className="rounded-lg border border-border p-3">
                        <div className="flex items-start justify-between gap-2"><Link href={`/orders/${o.order_id}`} className="text-base font-bold text-navy">{o.code} · {o.customer.replace(/^Công ty\s+/i, "")}</Link><StateChip map={PAYMENT_STATUS} value={o.payment_status} /></div>
                        <p className="mt-1 text-sm text-muted">Nghĩa vụ {money(o.obligation)} · thu ròng {money(o.net_allocated)} · còn {money(o.receivable)}</p>
                      </li>
                    ))}
                  </ul>
                </>
              ) : <EmptyHint title="Không có đơn trong phạm vi" />}
            </Card>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Tổng hợp tiền toàn sổ">
                {d.book ? (
                  <dl className="divide-y divide-border">
                    {[["Thu xác nhận trước hoàn", d.book.confirmed_receipts], ["Trừ hoàn xác nhận", d.book.refunded_all], ["Chờ kiểm tra (không tính thu)", d.book.pending_unconfirmed]].map(([l, v]) => <div key={l} className="grid grid-cols-[1fr_auto] gap-3 py-3"><dt className="text-muted">{l}</dt><dd className="font-bold text-navy tabular-nums">{money(v)}</dd></div>)}
                  </dl>
                ) : <Notice tone="info">Tiền toàn sổ (gồm khoản chưa gắn đơn) chỉ hiển thị cho phạm vi pháp nhân có quyền xem khoản thu.</Notice>}
              </Card>
              <Card title="Chuyển từ khoản thu tới đơn hàng">
                {d.book ? (
                  <dl className="divide-y divide-border">
                    <div className="grid grid-cols-[1fr_auto] gap-3 py-3"><dt className="text-muted">Thu ròng toàn sổ</dt><dd className="font-bold text-navy tabular-nums">{money(d.book.net_receipts_book)}</dd></div>
                    <div className="grid grid-cols-[1fr_auto] gap-3 py-3"><dt className="text-muted">Thu ròng đã phân bổ vào đơn</dt><dd className="font-bold text-navy tabular-nums">{money(d.order_totals.net_allocated)}</dd></div>
                    <div className="grid grid-cols-[1fr_auto] gap-3 py-3"><dt className="text-muted">Chưa phân bổ vào đơn <button type="button" className="ml-1 text-xs font-semibold text-primary hover:underline" onClick={() => setDrill("unallocated")}>xem</button></dt><dd className="font-bold text-navy tabular-nums">{money(d.book.unallocated)}</dd></div>
                  </dl>
                ) : <Notice tone="info">Ngoài phạm vi của bạn.</Notice>}
              </Card>
            </div>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Tiền dự kiến theo hạn chưa thu" actions={<Button size="sm" variant="ghost" onClick={() => setDrill("expected")}>Xem giao dịch nguồn</Button>}>
                {d.expected_by_month.length ? <SimpleTable head={["Tháng đến hạn", "Số đợt", "Còn lại"]} rows={d.expected_by_month.map((x) => [x.month === "chưa xác định" ? "Chưa xác định hạn" : `Tháng ${x.month.slice(5)}/${x.month.slice(0, 4)}`, x.count, <span key="m" className="tabular-nums">{money(x.amount)}</span>])} /> : <p className="text-sm text-muted">Không có đợt chưa đến hạn.</p>}
              </Card>
              <Card title="Doanh thu kế toán">
                <NotConnected what="Kế toán / sổ cái" lastSync={d.accounting_revenue.last_sync_at} reason="Doanh thu kế toán chỉ đọc từ nguồn kế toán; không suy ra từ tiền thu." />
                <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">{d.rules.map((r) => <li key={r}>{r}</li>)}</ul>
              </Card>
            </div>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Chốt ngày / kỳ" subtitle="Báo cáo và drill-down của một ngày chốt dùng cùng snapshot" actions={can("period.close") ? <Button size="sm" variant="primary" icon={<Lock className="h-4 w-4" />} disabledReason={d.source === "snapshot" ? "Đang xem snapshot; chọn số liệu live để chốt" : null} onClick={() => setCloseOpen(true)}>Chốt ngày {dmy(d.period.to)}</Button> : null}>
                {d.closes.length ? (
                  <ul className="divide-y divide-border">
                    {d.closes.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                        <span>
                          <button type="button" className="font-bold text-navy hover:underline" onClick={() => setF({ snapshot_id: c.id })}>Chốt {dmy(c.as_of)} · {c.dataset}</button>
                          <span className="block text-xs text-muted">{c.closed_by?.display_name} · <TimeText iso={c.closed_at} /> · {c.definition_version}</span>
                        </span>
                        <span className="flex items-center gap-2">
                          <StatusBadge tone={c.status === "closed" ? "success" : "warning"}>{c.status === "closed" ? "Đã chốt" : "Đã mở lại"}</StatusBadge>
                          {can("period.close") && c.status === "closed" ? <Button size="sm" variant="ghost" icon={<LockOpen className="h-4 w-4" />} onClick={() => setReopen(c.id)}>Mở lại</Button> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Chưa chốt ngày nào cho bộ dữ liệu này.</p>}
              </Card>
              <Card title="Xuất dữ liệu theo quyền" subtitle="Quyền kiểm tra lúc tạo và lúc tải; có nhật ký">
                {can("report.export") ? (
                  <>
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label="Loại dữ liệu" htmlFor="rp-kind" className="min-w-[220px] flex-1">
                        <Select id="rp-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{EXPORT_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</Select>
                      </Field>
                      <Button variant="primary" loading={createExport.pending} icon={<Download className="h-4 w-4" />} onClick={() => stepUp.ensure(async () => { const r = await createExport.run(kind); if (r) { toast.push({ tone: "info", title: "Đã nhận yêu cầu xuất", detail: "Tệp CSV được tạo nền, chỉ gồm dòng trong quyền của bạn." }); exportsState.reload(); } })}>Tạo tệp CSV</Button>
                    </div>
                    <ul className="mt-4 divide-y divide-border">
                      {(exportsState.data ?? []).slice(0, 8).map((e) => (
                        <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                          <span className="min-w-0"><span className="block truncate font-semibold text-navy">{e.file_name ?? EXPORT_KINDS.find((k) => k.key === e.kind)?.label ?? e.kind}</span><span className="block text-xs text-muted">{dmy(e.created_at)} {timeOf(e.created_at)}{e.row_count !== null ? ` · ${e.row_count} dòng` : ""}{e.denied_reason ? ` · ${e.denied_reason}` : ""}</span></span>
                          <span className="flex items-center gap-2">
                            <StatusBadge tone={EXPORT_STATUS[e.status]?.tone ?? "neutral"}>{EXPORT_STATUS[e.status]?.label ?? e.status}</StatusBadge>
                            {e.status === "ready" ? <Button size="sm" icon={<Download className="h-4 w-4" />} onClick={() => download(e)}>Tải</Button> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : <Notice tone="info">Xuất dữ liệu là quyền riêng (report.export). Vai trò của bạn chỉ xem báo cáo trên màn hình.</Notice>}
              </Card>
            </div>
            <NoteBox>Dashboard không lấy tiền thu làm doanh thu kế toán. Không cộng giá trị hợp đồng với giá trị đơn của cùng giao dịch. Tiền thu tính theo ngày giao dịch đã xác nhận, không theo ngày nhận sự kiện.</NoteBox>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      <Drawer open={Boolean(drill)} onClose={() => setDrill(null)} title={drillState.data?.label ? `Giao dịch nguồn · ${drillState.data.label}` : "Giao dịch nguồn"} width={760}>
        <ApiState state={drillState}>
          {(x) => (
            <div className="space-y-3">
              <p className="text-sm text-muted">{x.definition} · kỳ {dmy(x.period.from)} đến {dmy(x.period.to)} · {x.source === "snapshot" ? "cùng snapshot đã chốt" : "số liệu live"}</p>
              {x.rows.length ? (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full min-w-[520px] text-left text-sm">
                    <caption className="sr-only">Giao dịch nguồn của {x.label}</caption>
                    <thead className="bg-table-head"><tr>{x.columns.map((c) => <th key={c.key} scope="col" className="px-3 py-2 font-semibold text-muted">{c.label}</th>)}</tr></thead>
                    <tbody className="divide-y divide-border">
                      {x.rows.map((r) => (
                        <tr key={r.id}>
                          {x.columns.map((c, i) => (
                            <td key={c.key} className={c.key === "amount" || /VND/.test(c.label) ? "px-3 py-2 text-right tabular-nums" : "px-3 py-2"}>
                              {i === 0 && r.link ? <Link href={r.link} className="font-semibold text-primary hover:underline">{String(r[c.key] ?? "")}</Link> : /VND/.test(c.label) && r[c.key] !== null ? money(String(r[c.key])) : c.key === "date" || c.key === "received_at" ? (r[c.key] ? <TimeText iso={String(r[c.key])} /> : "") : String(r[c.key] ?? "")}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                    {x.total !== null ? <tfoot><tr className="bg-table-head font-bold text-navy"><td className="px-3 py-2" colSpan={x.columns.length - 1}>Tổng {x.count} dòng</td><td className="px-3 py-2 text-right tabular-nums">{money(x.total)}</td></tr></tfoot> : null}
                  </table>
                </div>
              ) : <EmptyHint title="Không có giao dịch nguồn trong kỳ" />}
            </div>
          )}
        </ApiState>
      </Drawer>
      {stepUp.dialog}
      <ConfirmDialog
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        title="Chốt ngày báo cáo"
        confirmLabel="Chốt ngày"
        loading={close.pending}
        description={state.data ? <p>Lưu snapshot số liệu {state.data.dataset} đến hết ngày {dmy(state.data.period.to)} (múi giờ doanh nghiệp). Báo cáo và drill-down của ngày này sẽ dùng cùng snapshot; sửa sau chốt cần mở lại kỳ có lý do.</p> : null}
        onConfirm={async () => {
          const r = await close.run();
          if (r) {
            setCloseOpen(false);
            toast.push({ tone: "success", title: "Đã chốt ngày", detail: "Snapshot đã lưu cùng phiên bản định nghĩa chỉ số." });
            setF({ snapshot_id: r.data.id });
          }
        }}
      />
      <ConfirmDialog
        open={Boolean(reopen)}
        onClose={() => setReopen(null)}
        title="Mở lại kỳ đã chốt"
        confirmLabel="Mở lại"
        tone="warning"
        requireReason
        loading={doReopen.pending}
        description="Snapshot cũ được giữ nguyên để truy vết; thao tác có nhật ký."
        onConfirm={async (reason) => {
          const r = await doReopen.run(reopen!, reason);
          if (r) {
            setReopen(null);
            state.reload();
          }
        }}
      />
    </>
  );
}
