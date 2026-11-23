"use client";
/**
 * M03 Danh sách đơn hàng (máy tính) / M34 Danh sách đơn (điện thoại, cùng route).
 * Bộ lọc nhiều chiều độc lập lưu trên URL (giữ khi quay lại, nhận drill-down từ Tổng quan), chọn cột, sort, phân trang,
 * dòng tổng theo bộ lọc có ngày chốt + thời điểm cập nhật. Ngoại tuyến: hiện bản đã tải có nhãn, không giả cập nhật.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Filter, Plus, X } from "lucide-react";
import { Button, Card, Checkbox, DataTable, Field, Input, Modal, Select, StatusBadge, type Column } from "@taki/design-system";
import { CONTRACT_STATUS, FULFILLMENT_STATUS, ORDER_STATUS, PAYMENT_STATUS } from "@taki/contracts";
import { PageHeader, ApiState } from "@/components/page";
import { DatasetBadge, Money, NoteBox, PersonLabel, SearchBox, StateChip } from "@/components/common";
import { DATASET_LABEL, OfflineNotice, useCachedApi, useNarrow, vndShort, type OrderListItem, type OrdersResponse } from "@/components/g1-orders";
import { qs, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

const DEFAULTS = { q: "", status: "", contract_status: "", payment_status: "", fulfillment_status: "", overdue: "", legal_entity: "", owner: "", dataset: "", sort: "code", as_of: "", cursor: "" };
type Filters = typeof DEFAULTS;
const FILTER_KEYS: (keyof Filters)[] = ["status", "contract_status", "payment_status", "fulfillment_status", "overdue", "legal_entity", "owner", "dataset", "as_of"];

function shortName(n: string): string {
  return n.replace(/^Công ty\s+/i, "");
}

function cardLine(r: OrderListItem): string {
  if (r.obligation === null) return r.status === "cancelled" ? "Đã huỷ" : `${r.status_label ?? "Nháp"} · ${r.total === null ? "chưa có giá cuối (thuế chưa xác định)" : vndShort(r.total)}`;
  if (r.receivable === "0") return `${vndShort(r.obligation)} · đã thu đủ`;
  if (r.net_allocated === "0") return `${vndShort(r.obligation)} · chưa thu`;
  return `${vndShort(r.obligation)} · còn ${vndShort(r.receivable)}`;
}

const MORE_KEYS: (keyof Filters)[] = ["contract_status", "fulfillment_status", "legal_entity", "dataset", "as_of"];

/** part "main": trạng thái đơn, người phụ trách, thanh toán, quá hạn; "more": hợp đồng, bàn giao, pháp nhân, bộ dữ liệu, ngày chốt; "all": tất cả. */
function FilterFields({ f, set, data, idPrefix, part = "all" }: { f: Filters; set: (p: Partial<Record<keyof Filters, string | null>>) => void; data: OrdersResponse | null; idPrefix: string; part?: "main" | "more" | "all" }) {
  const sel = (key: keyof Filters, label: string, all: string, options: { value: string; label: string }[]) => (
    <Field label={label} htmlFor={`${idPrefix}-${key}`} className="min-w-[170px]">
      <Select id={`${idPrefix}-${key}`} value={f[key]} onChange={(e) => set({ [key]: e.target.value || null, cursor: null })} className="h-11 text-[16px] md:h-10 md:text-sm">
        <option value="">{all}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    </Field>
  );
  const main = part !== "more";
  const more = part !== "main";
  return (
    <>
      {main ? sel("status", "Trạng thái đơn", "Tất cả trạng thái", Object.entries(ORDER_STATUS).map(([k, v]) => ({ value: k, label: v.label }))) : null}
      {main ? sel("owner", "Người phụ trách", "Tất cả người phụ trách", [{ value: "me", label: "Của tôi" }, ...(data?.filters.owners ?? []).map((m) => ({ value: m.id, label: m.display_name }))]) : null}
      {main ? sel("payment_status", "Thanh toán", "Mọi trạng thái thanh toán", Object.entries(PAYMENT_STATUS).map(([k, v]) => ({ value: k, label: v.label }))) : null}
      {more ? sel("contract_status", "Hợp đồng", "Mọi trạng thái hợp đồng", Object.entries(CONTRACT_STATUS).map(([k, v]) => ({ value: k, label: v.label }))) : null}
      {more ? sel("fulfillment_status", "Bàn giao", "Mọi trạng thái bàn giao", Object.entries(FULFILLMENT_STATUS).map(([k, v]) => ({ value: k, label: v.label }))) : null}
      {more ? sel("legal_entity", "Pháp nhân bán", "Mọi pháp nhân được giao", (data?.filters.legal_entities ?? []).map((l) => ({ value: l.id, label: l.short_name }))) : null}
      {more ? sel("dataset", "Bộ dữ liệu", "Tất cả trong quyền", (data?.filters.datasets ?? ["DEMO-A", "SCENARIO", "LIVE"]).map((d) => ({ value: d, label: DATASET_LABEL[d] ?? d }))) : null}
      {more ? (
        <Field label="Ngày chốt số liệu" htmlFor={`${idPrefix}-as_of`} className="min-w-[160px]">
          <Input id={`${idPrefix}-as_of`} type="date" value={f.as_of} onChange={(e) => set({ as_of: e.target.value || null, cursor: null })} className="h-11 text-[16px] md:h-10 md:text-sm" />
        </Field>
      ) : null}
      {main ? (
        <div className="flex min-h-[44px] items-end pb-1">
          <Checkbox label="Chỉ đơn có quá hạn" checked={f.overdue === "1"} onChange={(v) => set({ overdue: v ? "1" : null, cursor: null })} />
        </div>
      ) : null}
    </>
  );
}

export default function OrdersPage() {
  const router = useRouter();
  const { can } = useSession();
  const [fRaw, setF] = useUrlState(DEFAULTS);
  const f = fRaw as Filters;
  const set = setF as (p: Partial<Record<keyof Filters, string | null>>) => void;
  const [search, setSearch] = React.useState(f.q);
  const [stack, setStack] = React.useState<string[]>([]);
  const [filterOpen, setFilterOpen] = React.useState(false);
  const narrow = useNarrow();
  React.useEffect(() => setSearch(f.q), [f.q]);
  React.useEffect(() => {
    if (search === f.q) return;
    const t = setTimeout(() => {
      set({ q: search || null, cursor: null });
      setStack([]);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const path = `/orders${qs({ q: f.q, status: f.status, contract_status: f.contract_status, payment_status: f.payment_status, fulfillment_status: f.fulfillment_status, overdue: f.overdue, legal_entity: f.legal_entity, owner: f.owner, dataset: f.dataset, sort: f.sort, as_of: f.as_of, cursor: f.cursor, limit: 25 })}`;
  const { state, cached, offline } = useCachedApi<OrdersResponse>(path, "orders");
  useRealtime(["order.updated", "approval.updated", "allocation.updated", "schedule.updated", "refund.updated", "resync"], () => state.reload());
  const data = state.data ?? cached?.data ?? null;
  const activeCount = FILTER_KEYS.filter((k) => f[k]).length;
  const moreActive = MORE_KEYS.filter((k) => f[k]).length;
  const [moreOpen, setMoreOpen] = React.useState(false);
  React.useEffect(() => { if (moreActive > 0) setMoreOpen(true); }, [moreActive]);
  const showMore = moreOpen;
  const resetFilters = () => {
    set(Object.fromEntries(FILTER_KEYS.map((k) => [k, null])) as Record<keyof Filters, null>);
    set({ cursor: null });
    setStack([]);
  };
  const changeFilter = (p: Partial<Record<keyof Filters, string | null>>) => {
    set(p);
    setStack([]);
  };

  const columns: Column<OrderListItem>[] = [
    {
      key: "code", header: "Đơn / Khách hàng", sortable: true, sticky: true,
      cell: (r) => (
        <span className="block min-w-[180px]">
          <Link href={`/orders/${r.id}`} className="font-bold text-navy hover:text-primary" onClick={(e) => e.stopPropagation()}>{r.code}</Link>
          <span className="font-semibold text-navy"> · {shortName(r.customer.display_name)}</span>
          {r.dataset !== "DEMO-A" ? <span className="ml-2 inline-block align-middle"><DatasetBadge dataset={r.dataset} /></span> : null}
        </span>
      )
    },
    { key: "legal_entity", header: "Pháp nhân", hideable: true, defaultHidden: true, cell: (r) => r.legal_entity.short_name },
    { key: "obligation", header: "Nghĩa vụ", sortable: true, align: "right", cell: (r) => (r.obligation === null ? <span className="text-muted" title="Đơn chưa xác nhận chưa phát sinh nghĩa vụ">Chưa xác nhận{r.total ? <span className="block text-xs">nháp {vndShort(r.total)}</span> : <span className="block text-xs">thuế chưa xác định</span>}</span> : <span className="whitespace-nowrap"><Money value={r.obligation} currency={r.currency} /></span>) },
    { key: "net_allocated", header: "Thu ròng", sortable: true, align: "right", cell: (r) => <span className="whitespace-nowrap"><Money value={r.net_allocated} currency={r.currency} /></span> },
    { key: "receivable", header: "Còn phải thu", sortable: true, align: "right", cell: (r) => (r.receivable === null ? <span className="text-muted">Chưa phát sinh</span> : <span className="whitespace-nowrap"><Money value={r.receivable} currency={r.currency} strong={r.receivable !== "0"} /></span>) },
    { key: "overdue", header: "Quá hạn", sortable: true, align: "right", hideable: true, cell: (r) => (r.overdue === "0" ? <span className="text-muted">0</span> : <span className="whitespace-nowrap"><Money value={r.overdue} currency={r.currency} className="font-semibold text-danger" /></span>) },
    { key: "status", header: "Đơn", hideable: true, cell: (r) => <StateChip map={ORDER_STATUS} value={r.status} /> },
    { key: "contract", header: "Hợp đồng", hideable: true, cell: (r) => <StateChip map={CONTRACT_STATUS} value={r.contract_status} /> },
    { key: "payment", header: "Thanh toán", cell: (r) => <StateChip map={PAYMENT_STATUS} value={r.payment_status} /> },
    { key: "fulfillment", header: "Bàn giao", hideable: true, cell: (r) => <StateChip map={FULFILLMENT_STATUS} value={r.fulfillment_status} /> },
    { key: "owner", header: "Phụ trách", hideable: true, defaultHidden: true, cell: (r) => <PersonLabel member={r.owner} size={26} /> },
    { key: "dataset", header: "Bộ dữ liệu", hideable: true, defaultHidden: true, cell: (r) => DATASET_LABEL[r.dataset] ?? r.dataset }
  ];

  const scopeTitle = f.dataset ? f.dataset.split(",").map((d) => DATASET_LABEL[d] ?? d).join(", ") : "Tất cả bộ dữ liệu trong quyền";
  const t = data?.totals ?? null;
  const updated = data?.generated_at ?? null;
  const nextCursor = state.page?.next_cursor ?? null;

  return (
    <>
      <PageHeader
        code={narrow ? "M34" : "M03"}
        title={<><span className="hidden md:inline">Danh sách đơn hàng</span><span className="md:hidden">Danh sách đơn</span></>}
        subtitle={<><span className="hidden md:inline">Mã đơn · Phạm vi được cấp quyền</span><span className="md:hidden">Ngày {dmy(data?.as_of ?? null)} · Theo quyền được cấp</span></>}
        actions={<Button variant="primary" size="lg" className="min-h-[44px] w-full md:w-auto" icon={<Plus className="h-4 w-4" />} disabledReason={can("order.create") ? null : "Bạn không có quyền tạo đơn"} onClick={() => router.push("/orders/new")}>Tạo đơn hàng</Button>}
      />

      <div className="space-y-4">
        {cached ? <OfflineNotice at={cached.at} /> : offline ? <OfflineNotice at={new Date().toISOString()} /> : null}

        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <SearchBox value={search} onChange={setSearch} placeholder="Tìm mã đơn hoặc khách hàng, OPP, báo giá" label="Tìm đơn hàng" className="md:max-w-md md:flex-1 [&_input]:text-base md:[&_input]:text-sm" />
          <p className="text-[16px] text-muted md:ml-auto md:text-sm">{updated ? `Cập nhật ${dmy(updated).slice(0, 5)} · ${timeOf(updated)}` : null}{data ? ` · Ngày chốt ${dmy(data.as_of)}` : null}</p>
        </div>

        <div className="hidden space-y-3 md:block" role="group" aria-label="Bộ lọc đơn hàng">
          <div className="flex flex-wrap items-end gap-3">
            <FilterFields f={f} set={changeFilter} data={data} idPrefix="d" part="main" />
            <Button variant="ghost" aria-expanded={showMore} onClick={() => setMoreOpen((x) => !x)}>{showMore ? "Ẩn bộ lọc khác" : `Bộ lọc khác${moreActive ? ` (${moreActive})` : ""}`}</Button>
            {activeCount ? <Button variant="ghost" icon={<X className="h-4 w-4" />} onClick={resetFilters}>Xoá bộ lọc ({activeCount})</Button> : null}
          </div>
          {showMore ? <div className="flex flex-wrap items-end gap-3"><FilterFields f={f} set={changeFilter} data={data} idPrefix="d" part="more" /></div> : null}
        </div>

        {activeCount ? (
          <div className="flex flex-wrap gap-2 md:hidden" aria-label="Bộ lọc đang áp dụng">
            {FILTER_KEYS.filter((k) => f[k]).map((k) => <StatusBadge key={k} tone="info">{k === "overdue" ? "Có quá hạn" : k === "as_of" ? `Ngày chốt ${dmy(f.as_of)}` : k === "dataset" ? DATASET_LABEL[f.dataset] ?? f.dataset : k === "owner" ? (f.owner === "me" ? "Của tôi" : data?.filters.owners.find((o) => o.id === f.owner)?.display_name ?? "Người phụ trách") : k === "legal_entity" ? data?.filters.legal_entities.find((l) => l.id === f.legal_entity)?.short_name ?? f.legal_entity : (k === "status" ? ORDER_STATUS : k === "contract_status" ? CONTRACT_STATUS : k === "payment_status" ? PAYMENT_STATUS : FULFILLMENT_STATUS)[f[k]]?.label ?? f[k]}</StatusBadge>)}
            <button type="button" onClick={resetFilters} className="min-h-[44px] px-2 text-[16px] font-semibold text-primary">Xoá lọc</button>
          </div>
        ) : null}

        <ApiState state={{ ...state, data, error: cached ? null : state.error, loading: cached ? false : state.loading }}>
          {(d) => (
            <Card
              title={<span className="text-[17px] md:text-base">Đơn hàng · {scopeTitle}</span>}
              actions={<StatusBadge tone="info">{t ? `${t.count} đơn · ${t.currency}` : `${d.items.length} đơn`}</StatusBadge>}
              bodyClassName="p-3 md:p-5"
            >
              <DataTable
                columns={columns}
                rows={d.items}
                rowKey={(r) => r.id}
                sort={f.sort}
                onSortChange={(s) => changeFilter({ sort: s, cursor: null })}
                onRowClick={(r) => router.push(`/orders/${r.id}`)}
                caption="Danh sách đơn hàng theo bộ lọc"
                empty={<p className="p-6 text-center text-[16px] text-muted md:text-sm">Không có đơn trong phạm vi lọc. {activeCount ? "Thử xoá bộ lọc." : can("order.create") ? "Tạo đơn từ cơ hội thắng ở CRM." : ""}</p>}
                mobileCard={(r) => (
                  <div className="flex min-h-[64px] flex-col justify-center gap-1 px-1 py-2">
                    <Link href={`/orders/${r.id}`} className="block py-2 text-[18px] font-bold text-navy" onClick={(e) => e.stopPropagation()}>{r.code} · {shortName(r.customer.display_name)}</Link>
                    <p className="text-[16px] text-muted">{cardLine(r)}</p>
                    {r.overdue !== "0" ? <p className="text-[16px] font-semibold text-danger">Quá hạn {vndShort(r.overdue)}</p> : null}
                    {r.dataset !== "DEMO-A" ? <span><DatasetBadge dataset={r.dataset} /></span> : null}
                  </div>
                )}
                footer={{
                  total: state.page?.total ?? d.items.length,
                  nextCursor,
                  hasPrev: stack.length > 0,
                  onNext: () => { if (nextCursor) { setStack((s) => [...s, f.cursor]); set({ cursor: nextCursor }); } },
                  onPrev: () => { const prev = stack[stack.length - 1] ?? ""; setStack((s) => s.slice(0, -1)); set({ cursor: prev || null }); },
                  source: "sổ đơn hàng (tính từ phân bổ và điều chỉnh đã duyệt)",
                  asOf: updated ? `${timeOf(updated)} ${dmy(updated)}` : null
                }}
              />
              {t ? (
                <div className="mt-4">
                  <NoteBox>
                    <p className="text-[16px] md:text-sm">
                      Tổng nghĩa vụ <strong title={t.obligation}>{vndShort(t.obligation)}</strong> · Thu ròng phân bổ <strong title={t.net_allocated}>{vndShort(t.net_allocated)}</strong> · Còn phải thu <strong title={t.receivable}>{vndShort(t.receivable)}</strong> · Quá hạn <strong title={t.overdue}>{vndShort(t.overdue)}</strong>. Tiền chưa phân bổ không trừ nợ đơn.
                    </p>
                    <p className="mt-1 text-[16px] text-muted md:text-xs">
                      Tính theo bộ lọc đang chọn tại ngày chốt {dmy(d.as_of)}: {t.count} đơn ({t.confirmed_count} đã xác nhận). Thu đã phân bổ {vndShort(t.gross_allocated)} − hoàn {vndShort(t.refunded)} = thu ròng {vndShort(t.net_allocated)}.
                      {t.count > t.confirmed_count ? ` Đơn chưa xác nhận không cộng vào nghĩa vụ${t.draft_total !== "0" ? ` (giá trị nháp ${vndShort(t.draft_total)}${t.draft_total_unknown ? `, ${t.draft_total_unknown} đơn chưa có giá cuối` : ""})` : ""}.` : ""}
                    </p>
                  </NoteBox>
                </div>
              ) : d.totals_by_currency.length > 1 ? (
                <div className="mt-4"><NoteBox tone="warning">Danh sách có nhiều tiền tệ: {d.totals_by_currency.map((x) => `${x.currency} nghĩa vụ ${x.obligation}, còn phải thu ${x.receivable}`).join("; ")}. Không cộng chung.</NoteBox></div>
              ) : null}
              {state.meta?.warnings?.length ? <ul className="mt-2 space-y-0.5 text-xs text-muted">{state.meta.warnings.map((w) => <li key={w}>• {w}</li>)}</ul> : null}
            </Card>
          )}
        </ApiState>
      </div>

      <div className="sticky bottom-20 z-20 mt-4 md:hidden">
        <Button variant="primary" size="lg" className="min-h-[44px] w-full text-[16px]" icon={<Filter className="h-5 w-5" />} onClick={() => setFilterOpen(true)}>Lọc đơn hàng{activeCount ? ` (${activeCount})` : ""}</Button>
      </div>
      <Modal open={filterOpen} onClose={() => setFilterOpen(false)} title="Lọc đơn hàng" footer={<div className="flex justify-end gap-2"><Button size="lg" className="min-h-[44px]" onClick={resetFilters}>Xoá lọc</Button><Button size="lg" className="min-h-[44px]" variant="primary" onClick={() => setFilterOpen(false)}>Xem {data?.totals?.count ?? data?.items.length ?? 0} đơn</Button></div>}>
        <div className="grid grid-cols-1 gap-3 [&_label]:text-base">
          <FilterFields f={f} set={changeFilter} data={data} idPrefix="m" />
          <Field label="Sắp xếp" htmlFor="m-sort">
            <Select id="m-sort" value={f.sort} onChange={(e) => changeFilter({ sort: e.target.value, cursor: null })} className="h-11 text-[16px]">
              <option value="code">Mã đơn tăng dần</option>
              <option value="-receivable">Còn phải thu nhiều nhất</option>
              <option value="-overdue">Quá hạn nhiều nhất</option>
              <option value="-obligation">Nghĩa vụ lớn nhất</option>
              <option value="-created_at">Mới tạo nhất</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </>
  );
}
