"use client";
/**
 * S11 Phễu và doanh thu (UI_11). Phễu từ quảng cáo đến khách mới, doanh thu thuần từ CRM; tabs cơ sở báo cáo có nhãn
 * (Nền tảng / CRM / Phân bổ nội bộ); bảng đối soát theo kênh; giao dịch có phân bổ, hoàn tiền muộn; hàng đợi chưa khớp.
 * Một đơn chỉ ghi một lần; đơn thiếu phân bổ không tự gán kênh; PII chỉ khi có quyền pii.export.
 */
import * as React from "react";
import Link from "next/link";
import { ArrowLeftRight, CheckCircle2, Filter, ListChecks, Percent, PlusCircle, RefreshCw, Users, Database, UserRound, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Field, MetricCard, Modal, Notice, PlatformIcon, SegmentedControl, Select, StatusBadge, Tabs, Textarea, useToast, type Column, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { FunnelStages, InfoHint, NA, PeriodSelect, RevenueDonut, type Funnel, type OrderRow, type OrdersList, type ReconChannel, type Reconciliation, type UnmatchedItem, type UnmatchedList } from "@/components/groupC";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, moneyFull, number, percent, ratio } from "@/lib/format";
import { useSession } from "@/lib/session";

type Basis = "platform" | "business" | "internal";
const BASIS_TABS: { key: Basis; label: string; desc: string }[] = [
  { key: "platform", label: "Nền tảng", desc: "Giá trị mỗi nền tảng tự ghi nhận theo cửa sổ attribution riêng. Có trùng giữa kênh, không phải doanh thu." },
  { key: "business", label: "CRM", desc: "Doanh thu doanh nghiệp từ CRM và đơn hàng, mỗi đơn ghi một lần, đã trừ chiết khấu và hoàn huỷ." },
  { key: "internal", label: "Phân bổ nội bộ", desc: "Doanh thu thuần chia theo mô hình internal_v1; tổng trọng số mỗi đơn không vượt 1; phần thiếu điểm chạm giữ ở Chưa phân bổ." }
];
const VIEWS = [
  { key: "all", label: "Tất cả" },
  { key: "multi_claimed", label: "Nhiều nền tảng cùng nhận" },
  { key: "late_refund", label: "Hoàn tiền muộn" },
  { key: "unattributed", label: "Chưa gán nguồn" }
] as const;
const RECON_TONE: Record<string, Tone> = { matched: "success", multi_claimed: "info", refunded: "warning", unattributed: "pending" };
const UM_STATES = [
  { key: "open", label: "Chưa xử lý" },
  { key: "matched", label: "Đã khớp" },
  { key: "dismissed", label: "Đã bỏ qua" },
  { key: "all", label: "Tất cả" }
] as const;

export default function RevenuePage() {
  const toast = useToast();
  const { session, can } = useSession();
  const [f, setF] = useUrlState({ period: "", basis: "business", view: "all", um: "open" });
  const basis = (["platform", "business", "internal"].includes(f.basis) ? f.basis : "business") as Basis;
  const [cursors, setCursors] = React.useState<string[]>([]);
  const cursor = cursors[cursors.length - 1] ?? "";
  const funnel = useApi<Funnel>(`/revenue/funnel${qs({ period: f.period })}`);
  const recon = useApi<Reconciliation>(`/revenue/reconciliation${qs({ period: f.period, basis })}`);
  const orders = useApi<OrdersList>(`/revenue/orders${qs({ period: f.period, view: f.view, cursor, limit: 10 })}`);
  const unmatched = useApi<UnmatchedList>(`/revenue/unmatched${qs({ state: f.um })}`);
  const [basisPicker, setBasisPicker] = React.useState(false);
  const [matchItem, setMatchItem] = React.useState<UnmatchedItem | null>(null);
  const [dismissItem, setDismissItem] = React.useState<UnmatchedItem | null>(null);
  const ordersRef = React.useRef<HTMLDivElement>(null);
  const queueRef = React.useRef<HTMLDivElement>(null);

  const setView = (v: string) => {
    setCursors([]);
    setF({ view: v });
    ordersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const resolve = useAction(async (key: string, id: string, body: { action: "match" | "dismiss"; order_id?: string; reason: string }) => (await api.post<{ id: string; state_label: string }>(`/revenue/unmatched/${id}/resolve`, body, key)).data);
  const afterResolve = (r: { state_label: string } | null) => {
    if (r) {
      toast.push({ tone: "success", title: `Đã cập nhật bản ghi: ${r.state_label}`, detail: "Khớp hoặc bỏ qua không tạo thêm doanh thu; đơn gốc vẫn ghi một lần." });
      unmatched.reload();
      funnel.reload();
      recon.reload();
    } else if (resolve.error) toast.push({ tone: "danger", title: resolve.error.message, detail: resolve.error.requestId ? `Mã yêu cầu ${resolve.error.requestId}` : undefined });
  };

  return (
    <>
      <PageHeader
        title="Phễu và doanh thu"
        subtitle="Theo dõi phễu chuyển đổi, đối soát doanh thu và phân bổ theo cơ sở ghi nhận."
        actions={
          <>
            <PeriodSelect value={f.period} resolved={funnel.data?.period.key ?? recon.data?.period.key} nowIso={session?.now} onChange={(v) => { setCursors([]); setF({ period: v }); }} />
            <Button variant="primary" icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => setBasisPicker(true)}>Đổi cơ sở báo cáo</Button>
          </>
        }
      />
      <MetaBar meta={funnel.meta ?? recon.meta} onRefresh={() => { funnel.reload(); recon.reload(); orders.reload(); unmatched.reload(); }} />

      <div className="mt-4 space-y-5">
        <ApiState state={funnel}>
          {(d) => {
            const k = Object.fromEntries(d.kpis.map((x) => [x.key, x]));
            const conv = k.conversion_rate;
            return (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <MetricCard label={k.qualified_leads.label} value={`${number(Number(k.qualified_leads.value))} lead`} icon={<Filter className="h-6 w-6" />} change={k.qualified_leads.change ?? null} tone={(k.qualified_leads.change ?? 0) > 0 ? "good" : (k.qualified_leads.change ?? 0) < 0 ? "bad" : "neutral"} changeLabel="so với tháng trước" source="CRM" footnote={k.qualified_leads.previous_na_reason ? <p className="mt-1 text-xs text-muted">{k.qualified_leads.previous_na_reason}</p> : null} definition={{ formula: "Lead được sales xác nhận đạt chuẩn, theo cohort ngày tạo lead", source: "CRM", asOf: funnel.meta?.data_as_of ?? null }} />
                  <MetricCard label={k.new_customers.label} value={`${number(Number(k.new_customers.value))} khách`} icon={<Users className="h-6 w-6" />} change={k.new_customers.change ?? null} tone={(k.new_customers.change ?? 0) > 0 ? "good" : (k.new_customers.change ?? 0) < 0 ? "bad" : "neutral"} changeLabel="so với tháng trước" source="CRM / đơn hàng" definition={{ formula: "Khách có đơn hợp lệ đầu tiên trong kỳ", source: "CRM / đơn hàng", asOf: funnel.meta?.data_as_of ?? null }} />
                  <MetricCard label={k.revenue_net.label} value={money(String(k.revenue_net.value))} icon={<Database className="h-6 w-6" />} change={k.revenue_net.change ?? null} tone={(k.revenue_net.change ?? 0) > 0 ? "good" : (k.revenue_net.change ?? 0) < 0 ? "bad" : "neutral"} changeLabel="so với tháng trước" source="CRM / đơn hàng" definition={{ formula: "Gross trừ chiết khấu và hoàn huỷ, mỗi đơn ghi một lần", source: "CRM / đơn hàng", na: "Thiếu nguồn doanh thu", asOf: funnel.meta?.data_as_of ?? null }} />
                  <MetricCard label={conv.label} value={conv.value === null ? "N/A" : percent(Number(conv.value))} icon={<Percent className="h-6 w-6" />} source="CRM" definition={{ formula: conv.note ?? "Khách mới / lead đạt", source: "CRM", na: "Không có lead đạt trong kỳ", asOf: funnel.meta?.data_as_of ?? null }} footnote={
                    <>
                      <p className="mt-0.5 text-xs text-muted">{number(conv.numerator ?? 0)} / {number(conv.denominator ?? 0)} lead</p>
                      <p className="mt-1 text-xs text-muted">{conv.change_points !== null && conv.change_points !== undefined ? `${conv.change_points > 0 ? "+" : ""}${(conv.change_points * 100).toFixed(1).replace(".", ",")} điểm % so với tháng trước` : conv.previous_na_reason ?? "Không đủ dữ liệu so sánh"}</p>
                    </>
                  } />
                </div>
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                  <Card title={<span>Phễu chuyển đổi <span className="font-normal text-muted">(từ quảng cáo đến khách hàng)</span></span>} subtitle={`${d.period.label} · lượt hiển thị và click từ nền tảng, lead và khách từ CRM`} className="xl:col-span-2">
                    <FunnelStages stages={d.stages} rates={d.rates} />
                    <p className="mt-3 text-xs text-muted">Tỷ lệ giữa các bước = bước sau / bước trước trong cùng kỳ. Lượt hiển thị không phải số người tiếp cận duy nhất.</p>
                  </Card>
                  <Card title={<span>Doanh thu <span className="font-normal text-muted">(liên kết CRM)</span></span>} subtitle={d.period.label}>
                    <div className="flex flex-wrap items-center gap-5">
                      <RevenueDonut net={d.revenue.net_minor} gross={d.revenue.gross_minor} />
                      <dl className="min-w-[180px] flex-1 space-y-1.5 text-sm">
                        <div className="flex justify-between gap-3"><dt className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-primary" />Doanh thu ghi nhận</dt><dd className="font-semibold tabular-nums">{money(d.revenue.gross_minor)}</dd></div>
                        <div className="flex justify-between gap-3"><dt className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-border-strong" />Chiết khấu</dt><dd className="font-semibold tabular-nums">{BigInt(d.revenue.discount_minor) > 0n ? `-${money(d.revenue.discount_minor)}` : "0"}</dd></div>
                        <div className="flex justify-between gap-3"><dt className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-subtle ring-1 ring-border" />Hoàn huỷ</dt><dd className="font-semibold tabular-nums text-danger">-{money(d.revenue.refunded_minor)}</dd></div>
                        <div className="flex justify-between gap-3 border-t border-border pt-1.5"><dt className="font-bold text-navy">Doanh thu thuần</dt><dd className="text-lg font-bold tabular-nums text-primary">{money(d.revenue.net_minor)}</dd></div>
                      </dl>
                    </div>
                    <p className="mt-3 text-xs text-muted">{d.revenue.accounting_basis_vi}. {d.revenue.paid_orders} đơn hợp lệ, {d.revenue.refunded_orders} đơn hoàn tiền ({d.revenue.late_refunds} hoàn muộn).</p>
                    {!d.revenue.net_check_ok ? <Notice tone="danger" className="mt-2">Gross trừ chiết khấu và hoàn huỷ không khớp doanh thu thuần. Kiểm tra nguồn đơn hàng.</Notice> : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setView("late_refund")}>Kiểm tra hoàn huỷ</Button>
                      {d.unmatched.open ? <Button size="sm" variant="ghost" onClick={() => queueRef.current?.scrollIntoView({ behavior: "smooth" })}>{d.unmatched.open} bản ghi chưa khớp</Button> : null}
                    </div>
                  </Card>
                </div>
              </div>
            );
          }}
        </ApiState>

        <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-label="Cơ sở báo cáo">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="flex items-center gap-1.5 text-base font-bold text-navy">Cơ sở phân bổ doanh thu <InfoHint text="Đổi cơ sở báo cáo đổi cách tính giá trị theo kênh; doanh thu thuần doanh nghiệp không đổi." /></h2>
            <Tabs<Basis> value={basis} onChange={(v) => setF({ basis: v })} tabs={BASIS_TABS.map((t) => ({ key: t.key, label: t.label }))} className="min-w-0 flex-1" />
          </div>
          <Notice tone={basis === "platform" ? "warning" : "info"} className="mt-3" title={`Đang xem: ${recon.data?.basis_label ?? BASIS_TABS.find((t) => t.key === basis)!.label}`}>
            {recon.data?.basis_note ?? BASIS_TABS.find((t) => t.key === basis)!.desc}
          </Notice>
          <div className="mt-3">
            <ApiState state={recon}>{(r) => <BasisTable r={r} />}</ApiState>
          </div>
        </section>

        <ApiState state={recon}>{(r) => <ReconCard r={r} />}</ApiState>

        <div ref={ordersRef} className="scroll-mt-20">
          <Card
            title={<span>Giao dịch đã phân bổ <span className="font-normal text-muted">(liên kết CRM)</span></span>}
            subtitle="Mỗi đơn một dòng, một giá trị net; nền tảng tự nhận hiển thị riêng"
            actions={
              <>
                <Button size="sm" icon={<ListChecks className="h-4 w-4" />} onClick={() => setView("all")}>Xem giao dịch</Button>
                <Button size="sm" icon={<PlusCircle className="h-4 w-4" />} onClick={() => queueRef.current?.scrollIntoView({ behavior: "smooth" })}>Xử lý chưa gán</Button>
                <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setView("late_refund")}>Kiểm tra hoàn huỷ</Button>
              </>
            }
          >
            <div className="mb-3 overflow-x-auto">
              <SegmentedControl label="Lọc giao dịch" value={f.view as (typeof VIEWS)[number]["key"]} onChange={(v) => setView(v)} options={VIEWS.map((v) => ({ key: v.key, label: v.label }))} />
            </div>
            {orders.data && !orders.data.pii_visible ? <Notice tone="info" className="mb-3">{orders.data.pii_hidden_reason}</Notice> : null}
            <ApiState state={orders}>
              {(o) => (
                <>
                  <OrdersTable o={o} />
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
                    <Button size="sm" variant="ghost" disabledReason={cursors.length ? null : "Đang ở trang đầu"} onClick={() => setCursors(cursors.slice(0, -1))}>Trang trước</Button>
                    <Button size="sm" variant="ghost" disabledReason={orders.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => orders.page?.next_cursor && setCursors([...cursors, orders.page.next_cursor])}>Trang sau</Button>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-primary-soft/60 px-4 py-3 text-sm">
                    <span className="font-semibold text-navy">Tổng ({number(o.summary.orders)} giao dịch)</span>
                    <span>Giá trị đơn <b className="tabular-nums">{money(o.summary.gross_minor)}</b></span>
                    <span>Hoàn huỷ <b className="tabular-nums text-danger">-{money(o.summary.refunded_minor)}</b></span>
                    <span>Doanh thu thuần <b className="text-lg tabular-nums text-primary">{money(o.summary.net_minor)}</b></span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{o.summary.note}</p>
                </>
              )}
            </ApiState>
          </Card>
        </div>

        <div ref={queueRef} className="scroll-mt-20">
          <Card title="Hàng đợi bản ghi chưa khớp" subtitle="Thanh toán, lead hoặc đơn thiếu điểm chạm. Không cộng vào doanh thu thuần, không tự gán kênh." actions={<div className="max-w-full overflow-x-auto"><SegmentedControl label="Trạng thái bản ghi" value={f.um as (typeof UM_STATES)[number]["key"]} onChange={(v) => setF({ um: v })} options={UM_STATES.map((s) => ({ key: s.key, label: s.label }))} /></div>}>
            <ApiState state={unmatched}>
              {(u) => (
                <>
                  {!u.can_resolve ? <Notice tone="info" className="mb-3">Bạn xem được hàng đợi nhưng cần quyền quản lý dữ liệu (data.manage) để khớp hoặc bỏ qua.</Notice> : null}
                  <UnmatchedTable u={u} onMatch={setMatchItem} onDismiss={setDismissItem} />
                  <p className="mt-2 text-xs text-muted">Đang mở {u.counts.open ?? 0} bản ghi, tổng {money(u.open_amount_minor)}. {u.note}.</p>
                </>
              )}
            </ApiState>
          </Card>
        </div>
      </div>

      <Modal open={basisPicker} onClose={() => setBasisPicker(false)} title="Đổi cơ sở báo cáo" size="sm">
        <div role="radiogroup" aria-label="Cơ sở báo cáo" className="space-y-2">
          {BASIS_TABS.map((t) => (
            <button key={t.key} type="button" role="radio" aria-checked={basis === t.key} onClick={() => { setF({ basis: t.key }); setBasisPicker(false); }} className={basis === t.key ? "w-full rounded-lg border border-primary bg-primary-soft px-4 py-3 text-left" : "w-full rounded-lg border border-border px-4 py-3 text-left hover:bg-subtle"}>
              <p className="font-semibold text-navy">{t.label}</p>
              <p className="mt-0.5 text-xs text-muted">{t.desc}</p>
            </button>
          ))}
        </div>
      </Modal>

      <MatchModal item={matchItem} onClose={() => setMatchItem(null)} pending={resolve.pending} onSubmit={async (orderId, reason) => {
        const r = await resolve.run(matchItem!.id, { action: "match", order_id: orderId, reason });
        setMatchItem(null);
        afterResolve(r);
      }} />
      <ConfirmDialog
        open={Boolean(dismissItem)}
        onClose={() => setDismissItem(null)}
        title="Bỏ qua bản ghi chưa khớp"
        confirmLabel="Bỏ qua bản ghi"
        tone="warning"
        requireReason
        loading={resolve.pending}
        description={dismissItem ? <p>{dismissItem.record_type_label} <b>{dismissItem.external_ref}</b> ({moneyFull(dismissItem.amount_minor)}) sẽ được đánh dấu đã bỏ qua và ghi vào nhật ký. {dismissItem.record_type === "order" ? "Đơn vẫn nằm ở phần Chưa phân bổ, không gán cho kênh nào." : "Doanh thu thuần không thay đổi."}</p> : null}
        onConfirm={async (reason) => {
          const r = await resolve.run(dismissItem!.id, { action: "dismiss", reason });
          setDismissItem(null);
          afterResolve(r);
        }}
      />
      {!can("revenue.read") && can("data.manage") ? <p className="mt-4 text-xs text-muted">Bạn chỉ có quyền xử lý dữ liệu; số liệu doanh thu được ẩn.</p> : null}
    </>
  );
}

function BasisTable({ r }: { r: Reconciliation }) {
  type Row = Reconciliation["rows"][number];
  const isBiz = r.basis === "business";
  const cols: Column<Row>[] = [
    { key: "label", header: isBiz ? "Sản phẩm" : "Kênh", sticky: true, cell: (x) => (x.provider ? <PlatformIcon provider={x.provider} withLabel size={18} /> : <span className="font-semibold text-navy">{x.label}</span>) },
    ...(isBiz ? [{ key: "brand", header: "Thương hiệu", cell: (x: Row) => <span className="text-xs">{x.brand ?? "N/A"}</span> } as Column<Row>] : []),
    { key: "value", header: r.basis === "platform" ? "Nền tảng tự nhận" : r.basis === "business" ? "Doanh thu thuần" : "Phân bổ nội bộ", align: "right", cell: (x) => <b className="tabular-nums">{moneyFull(x.value_minor)}</b> },
    ...(isBiz
      ? [
          { key: "gross", header: "Giá trị đơn", align: "right", cell: (x: Row) => moneyFull(x.gross_minor ?? "0") } as Column<Row>,
          { key: "refunded", header: "Hoàn huỷ", align: "right", cell: (x: Row) => (BigInt(x.refunded_minor ?? "0") > 0n ? `-${moneyFull(x.refunded_minor)}` : "0") } as Column<Row>
        ]
      : []),
    { key: "orders", header: "Đơn", align: "right", cell: (x) => (x.orders === undefined ? "N/A" : number(x.orders)) },
    ...(r.basis === "platform" ? [{ key: "overlap", header: "Đơn bị nhiều nền tảng cùng nhận", align: "right", cell: (x: Row) => number(x.overlap_orders ?? 0) } as Column<Row>] : []),
    ...(r.basis !== "platform" ? [{ key: "customers", header: "Khách mới", align: "right", cell: (x: Row) => (x.new_customers === undefined ? <NA reason="Phần chưa phân bổ không gán khách cho kênh" /> : number(x.new_customers)) } as Column<Row>] : []),
    ...(r.basis === "internal" ? [{ key: "share", header: "Tỷ trọng", align: "right", cell: (x: Row) => (x.share === null || x.share === undefined ? "N/A" : percent(x.share)) } as Column<Row>] : []),
    ...(r.basis !== "business" ? [{ key: "roas", header: r.basis === "platform" ? "ROAS nền tảng" : "ROAS nội bộ", align: "right", cell: (x: Row) => (x.roas === null || x.roas === undefined ? <NA reason={x.provider ? "Chi tiêu bằng 0" : "Không áp dụng cho phần chưa phân bổ"} /> : ratio(x.roas, 2)) } as Column<Row>] : []),
    { key: "note", header: "Ghi chú", cell: (x) => <span className="text-xs text-muted">{x.note ?? ""}</span> }
  ];
  const total = r.basis === "platform" ? r.totals.platform_claimed_minor : r.totals.business_net_minor;
  return (
    <>
      <DataTable caption={`Giá trị theo ${r.basis_label}`} columns={cols} rows={r.rows} rowKey={(x) => x.key} dense empty={<p className="py-6 text-center text-sm text-muted">Chưa có giao dịch trong kỳ.</p>} />
      <p className="mt-2 text-sm">
        {r.basis === "platform" ? (
          <>Tổng nền tảng tự nhận: <b className="tabular-nums">{money(total)}</b> <span className="text-xs text-muted">(có trùng giữa kênh, cao hơn doanh thu thuần {money(r.totals.business_net_minor)} khoảng {money(r.totals.over_claim_minor)})</span></>
        ) : (
          <>Doanh thu thuần doanh nghiệp: <b className="tabular-nums">{money(total)}</b>{r.basis === "internal" ? <span className="text-xs text-muted"> = phân bổ {money(r.totals.internal_minor)} + chưa phân bổ {money(r.totals.unallocated_minor)}</span> : null}</>
        )}
      </p>
    </>
  );
}

function ReconCard({ r }: { r: Reconciliation }) {
  const cols: Column<ReconChannel>[] = [
    { key: "provider", header: "Kênh", sticky: true, cell: (c) => <PlatformIcon provider={c.provider} withLabel size={18} /> },
    { key: "spend", header: "Chi tiêu", align: "right", cell: (c) => money(c.spend_minor) },
    { key: "platform", header: "Nền tảng tự nhận", align: "right", cell: (c) => <span title={c.attribution_windows.join(", ")}>{moneyFull(c.platform_claimed_minor)}</span> },
    { key: "internal", header: "Phân bổ nội bộ", align: "right", cell: (c) => <b>{moneyFull(c.internal_minor)}</b> },
    { key: "diff", header: "Chênh lệch", align: "right", cell: (c) => <span className={BigInt(c.diff_minor) > 0n ? "text-warning" : BigInt(c.diff_minor) < 0n ? "text-primary" : ""}>{BigInt(c.diff_minor) > 0n ? "+" : ""}{moneyFull(c.diff_minor)}</span> },
    { key: "ratio", header: "Nền tảng / nội bộ", align: "right", hideable: true, cell: (c) => (c.diff_ratio === null ? <NA reason="Phân bổ nội bộ bằng 0" /> : `${ratio(c.diff_ratio, 2)} lần`) },
    { key: "claims", header: "Đơn nền tảng nhận", align: "right", cell: (c) => number(c.platform_claimed_orders) },
    { key: "overlap", header: "Đơn trùng kênh", align: "right", cell: (c) => number(c.overlap_orders) },
    { key: "customers", header: "Khách mới (nội bộ)", align: "right", hideable: true, cell: (c) => number(c.internal_customers) },
    { key: "windows", header: "Cửa sổ attribution", hideable: true, defaultHidden: true, cell: (c) => <span className="text-xs">{c.attribution_windows.join(", ") || "N/A"}</span> }
  ];
  const w = r.weight_check;
  return (
    <Card title="Bảng đối soát doanh thu theo kênh" subtitle={`${r.period.label} · nền tảng tự nhận so với phân bổ nội bộ (${w.model_version})`} actions={<StatusBadge tone={w.ok ? "success" : "danger"} title={`Đã kiểm ${w.orders_checked} đơn`}>{w.ok ? `Tổng trọng số mỗi đơn ≤ 1 (lớn nhất ${w.max_weight_sum ?? "N/A"})` : `${w.violations} đơn có tổng trọng số vượt 1`}</StatusBadge>}>
      <DataTable caption="Đối soát doanh thu theo kênh" columns={cols} rows={r.channels} rowKey={(c) => c.provider} dense mobileCard={(c) => (
        <div className="space-y-1 text-sm">
          <PlatformIcon provider={c.provider} withLabel size={16} />
          <p>Nền tảng tự nhận {money(c.platform_claimed_minor)} · Nội bộ <b>{money(c.internal_minor)}</b></p>
          <p className="text-xs text-muted">Chênh lệch {money(c.diff_minor)} · {c.overlap_orders} đơn trùng kênh</p>
        </div>
      )} />
      <dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2"><dt className="text-xs text-muted">Tổng nền tảng tự nhận</dt><dd className="font-bold tabular-nums text-navy">{money(r.totals.platform_claimed_minor)}</dd><dd className="text-[11px] text-muted">{r.totals.platform_claimed_note}</dd></div>
        <div className="rounded-lg border border-border px-3 py-2"><dt className="text-xs text-muted">Phân bổ nội bộ</dt><dd className="font-bold tabular-nums text-navy">{money(r.totals.internal_minor)}</dd></div>
        <div className="rounded-lg border border-border px-3 py-2"><dt className="text-xs text-muted">Chưa phân bổ</dt><dd className="font-bold tabular-nums text-navy">{money(r.totals.unallocated_minor)}</dd><dd className="text-[11px] text-muted">{w.unattributed_orders} đơn thiếu điểm chạm</dd></div>
        <div className="rounded-lg border border-primary/30 bg-primary-soft px-3 py-2"><dt className="text-xs text-muted">Doanh thu thuần doanh nghiệp</dt><dd className="font-bold tabular-nums text-primary">{money(r.totals.business_net_minor)}</dd><dd className="text-[11px] text-muted">{r.totals.overlap_orders} lượt nhận công trùng giữa kênh, đơn gốc ghi một lần</dd></div>
      </dl>
      <p className="mt-2 text-xs text-muted">Nguồn: {r.sources.platform}; {r.sources.business}; {r.sources.internal}.</p>
    </Card>
  );
}

function OrdersTable({ o }: { o: OrdersList }) {
  const cols: Column<OrderRow>[] = [
    { key: "customer", header: "Khách hàng", sticky: true, cell: (x) => (
      <div className="min-w-[150px]">
        <p className="flex items-center gap-1.5 font-semibold text-navy"><UserRound className="h-4 w-4 text-primary" aria-hidden />{x.customer?.name ?? x.customer_ref ?? "Chưa gắn khách"}</p>
        {x.customer ? <p className="text-xs font-normal text-muted">{x.customer.email} · {x.customer.phone}</p> : <p className="text-xs font-normal text-muted">{x.is_new_customer ? "Khách mới" : "Khách cũ / không tính khách mới"}</p>}
      </div>
    ) },
    { key: "order", header: "Mã đơn", cell: (x) => <span className="text-xs"><b className="text-navy">{x.external_id}</b><br /><span className="text-muted">{dateTime(x.ordered_at)}</span></span> },
    { key: "source", header: "Nguồn / nền tảng", cell: (x) => x.attribution.length ? (
      <div className="space-y-0.5">{x.attribution.map((a, i) => <p key={i} className="flex items-center gap-1.5 text-xs"><PlatformIcon provider={a.channel} withLabel size={14} />{a.weight < 1 ? <span className="text-muted">({percent(a.weight, 0)})</span> : null}</p>)}</div>
    ) : <StatusBadge tone="pending">Chưa gán nguồn</StatusBadge> },
    { key: "campaign", header: "Chiến dịch", cell: (x) => x.attribution.length ? <span className="text-xs">{x.attribution.map((a) => a.campaign_id ? <Link key={a.campaign_id} href={`/campaigns/${a.campaign_id}`} className="block text-primary hover:underline">{a.campaign_name ?? a.campaign_id}</Link> : <span key={a.channel}>N/A</span>)}</span> : <NA reason="Thiếu điểm chạm, không tự gán chiến dịch" /> },
    { key: "claims", header: "Nền tảng tự nhận", hideable: true, cell: (x) => x.claimed_by.length ? <span className="flex items-center gap-1" title={x.platform_claims.map((c) => `${c.provider}: ${c.attribution_window}`).join("; ")}>{x.claimed_by.map((p) => <PlatformIcon key={p} provider={p} size={16} />)}{x.claimed_by.length > 1 ? <span className="text-[11px] text-muted">({x.claimed_by.length})</span> : null}</span> : <span className="text-xs text-muted">Không</span> },
    { key: "gross", header: "Giá trị đơn", align: "right", cell: (x) => moneyFull(x.gross_minor) },
    { key: "refunded", header: "Hoàn huỷ", align: "right", hideable: true, cell: (x) => BigInt(x.refunded_minor) > 0n ? <span className="text-danger" title={x.refunded_at ? `Hoàn ngày ${dateTime(x.refunded_at)}, sau ${x.refund_lag_days} ngày` : undefined}>-{moneyFull(x.refunded_minor)}</span> : "0" },
    { key: "net", header: "Doanh thu thuần", align: "right", cell: (x) => <b>{moneyFull(x.net_minor)}</b> },
    { key: "status", header: "Trạng thái đối soát", cell: (x) => <StatusBadge tone={x.late_refund ? "warning" : RECON_TONE[x.reconciliation_status] ?? "neutral"}>{x.reconciliation_label}</StatusBadge> }
  ];
  return (
    <DataTable
      caption="Giao dịch có phân bổ"
      columns={cols}
      rows={o.items}
      rowKey={(x) => x.id}
      dense
      empty={<p className="py-6 text-center text-sm text-muted">Không có giao dịch thuộc bộ lọc này trong kỳ.</p>}
      mobileCard={(x) => (
        <div className="space-y-1 text-sm">
          <div className="flex items-center justify-between gap-2"><b className="text-navy">{x.external_id}</b><StatusBadge tone={x.late_refund ? "warning" : RECON_TONE[x.reconciliation_status] ?? "neutral"}>{x.reconciliation_label}</StatusBadge></div>
          <p className="text-xs text-muted">{dateTime(x.ordered_at)} · {x.attribution.map((a) => a.channel_label).join(", ") || "Chưa gán nguồn"}</p>
          <p>Net <b>{money(x.net_minor)}</b>{BigInt(x.refunded_minor) > 0n ? <span className="text-danger"> · hoàn {money(x.refunded_minor)}</span> : null}</p>
        </div>
      )}
    />
  );
}

function UnmatchedTable({ u, onMatch, onDismiss }: { u: UnmatchedList; onMatch: (i: UnmatchedItem) => void; onDismiss: (i: UnmatchedItem) => void }) {
  const cols: Column<UnmatchedItem>[] = [
    { key: "type", header: "Loại", sticky: true, cell: (x) => <span className="font-semibold text-navy">{x.record_type_label}</span> },
    { key: "ref", header: "Mã tham chiếu", cell: (x) => <span className="text-xs"><b>{x.external_ref}</b><br /><span className="text-muted">Nguồn {x.source}</span></span> },
    { key: "amount", header: "Số tiền", align: "right", cell: (x) => (BigInt(x.amount_minor) > 0n ? moneyFull(x.amount_minor) : <span className="text-muted">Không có</span>) },
    { key: "reason", header: "Lý do chưa khớp", cell: (x) => <span className="line-clamp-2 max-w-[300px] text-xs">{x.reason}</span> },
    { key: "at", header: "Thời điểm", cell: (x) => <span className="text-xs">{dateTime(x.occurred_at)}</span> },
    { key: "state", header: "Trạng thái", cell: (x) => (
      <span className="inline-flex flex-col gap-0.5">
        <StatusBadge tone={x.state === "open" ? "pending" : x.state === "matched" ? "success" : "neutral"}>{x.state_label}</StatusBadge>
        {x.resolution?.reason ? <span className="max-w-[220px] truncate text-[11px] text-muted" title={x.resolution.reason}>{x.resolution.by_name ? `${x.resolution.by_name}: ` : ""}{x.resolution.reason}</span> : null}
      </span>
    ) },
    { key: "actions", header: "Xử lý", cell: (x) => (
      <span className="flex flex-wrap gap-1.5">
        <Button size="sm" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={x.actions.match} onClick={() => onMatch(x)}>Khớp đơn</Button>
        <Button size="sm" variant="ghost" icon={<XCircle className="h-4 w-4" />} disabledReason={x.actions.dismiss} onClick={() => onDismiss(x)}>Bỏ qua</Button>
      </span>
    ) }
  ];
  return (
    <DataTable
      caption="Hàng đợi bản ghi chưa khớp"
      columns={cols}
      rows={u.items}
      rowKey={(x) => x.id}
      dense
      empty={<p className="py-6 text-center text-sm text-muted">Không có bản ghi trong trạng thái này.</p>}
      mobileCard={(x) => (
        <div className="space-y-1 text-sm">
          <div className="flex items-center justify-between gap-2"><b className="text-navy">{x.record_type_label} {x.external_ref}</b><StatusBadge tone={x.state === "open" ? "pending" : "neutral"}>{x.state_label}</StatusBadge></div>
          <p className="text-xs text-muted">{x.reason}</p>
          <span className="flex gap-1.5"><Button size="sm" disabledReason={x.actions.match} onClick={() => onMatch(x)}>Khớp đơn</Button><Button size="sm" variant="ghost" disabledReason={x.actions.dismiss} onClick={() => onDismiss(x)}>Bỏ qua</Button></span>
        </div>
      )}
    />
  );
}

function MatchModal({ item, onClose, onSubmit, pending }: { item: UnmatchedItem | null; onClose: () => void; onSubmit: (orderId: string, reason: string) => void; pending: boolean }) {
  const [orderId, setOrderId] = React.useState("");
  const [manual, setManual] = React.useState(false);
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    setOrderId(item?.candidates[0]?.id ?? "");
    setManual(!item?.candidates.length);
    setReason("");
  }, [item]);
  const blocked = !orderId.trim() ? "Chọn hoặc nhập mã đơn hàng" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  return (
    <Modal
      open={Boolean(item)}
      onClose={onClose}
      title="Khớp bản ghi với đơn hàng"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button variant="primary" loading={pending} disabledReason={blocked} onClick={() => onSubmit(orderId.trim(), reason.trim())}>Khớp bản ghi</Button>
        </>
      }
    >
      {item ? (
        <div className="space-y-4 text-sm">
          <p>{item.record_type_label} <b>{item.external_ref}</b>{BigInt(item.amount_minor) > 0n ? ` · ${moneyFull(item.amount_minor)}` : ""} · {item.reason}</p>
          <Notice tone="info">Khớp chỉ liên kết bản ghi với đơn đã có trong CRM; không tạo thêm doanh thu. Số tiền phải bằng giá trị đơn, mỗi đơn chỉ khớp với một bản ghi.</Notice>
          {item.candidates.length ? (
            <Field label="Đơn gợi ý (cùng số tiền, trong 7 ngày)" htmlFor="um-cand">
              <Select id="um-cand" value={manual ? "__manual" : orderId} onChange={(e) => { if (e.target.value === "__manual") { setManual(true); setOrderId(""); } else { setManual(false); setOrderId(e.target.value); } }}>
                {item.candidates.map((c) => <option key={c.id} value={c.id}>{c.external_id} · {c.ordered_at ? dateTime(c.ordered_at) : "N/A"} · {moneyFull(c.net_minor)}</option>)}
                <option value="__manual">Nhập mã đơn khác</option>
              </Select>
            </Field>
          ) : null}
          {manual ? (
            <Field label="Mã đơn" htmlFor="um-order" hint="Mã đơn hiển thị ở danh sách giao dịch (ví dụ SO-2611-0001)">
              <input id="um-order" value={orderId} onChange={(e) => setOrderId(e.target.value)} className="h-10 w-full rounded-md border border-border-strong px-3 text-sm focus:border-primary focus:outline-none" />
            </Field>
          ) : null}
          <Field label="Lý do" htmlFor="um-reason" required>
            <Textarea id="um-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: đối chiếu sao kê, khách xác nhận qua điện thoại" />
          </Field>
        </div>
      ) : null}
    </Modal>
  );
}
