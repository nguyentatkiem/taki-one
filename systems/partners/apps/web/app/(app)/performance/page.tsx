"use client";
/**
 * M28 · Hiệu quả theo đối tác. Bộ lọc: chương trình, kỳ, trạng thái; bảng Đối tác | Cơ sở ròng tạo Earn | Hoa hồng ròng | Khả dụng;
 * hộp ghi chú as_of + đơn chưa vào cơ sở. Nút "Xem theo chương trình" đổi sang bảng tổng hợp theo chương trình.
 * Số liệu có mẫu số, kỳ, currency, as_of; không trộn đơn với tiền thu (đơn là số đếm, tiền là cơ sở thu ròng).
 */
import * as React from "react";
import { Button, DataTable, type Column } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { Money, NoteBox, StatusPill } from "@/components/common";
import { asOfLabel, FilterRow, FilterSelect, G6Card, G6Table, joinVi } from "@/components/g6-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dmy } from "@/lib/format";

interface Row {
  partner: { id: string; code: string; name: string; kind: string; status: string };
  orders_attributed: number;
  orders_with_earn: number;
  eligible: boolean;
  eligibility_label: string;
  net_basis_minor: string | null;
  refunded_minor: string | null;
  net_commission_minor: string | null;
  available_minor: string | null;
  missing_reason: string | null;
}
interface Perf {
  as_of: string;
  currency: string;
  period: { code: string | null; label: string; basis: string };
  program: { code: string; name: string } | null;
  definitions: Record<string, string>;
  rows: Row[];
  by_program: { program: { code: string; name: string }; orders_attributed: number; orders_with_earn: number; partners_with_earn: number; net_basis_minor: string | null; net_commission_minor: string | null }[];
  totals: { partners: number; partners_with_earn: number; orders_attributed: number; orders_with_earn: number; net_basis_minor: string | null; net_commission_minor: string | null; available_minor: string | null };
  excluded_orders: string[];
  filters: { programs: { code: string; name: string; state: string }[]; periods: { code: string; state: string }[] };
}

const big = (v: string | null) => (v === null ? -1n : BigInt(v));

export default function PerformancePage() {
  const [f, setF] = useUrlState({ program: "all", period: "", status: "all", view: "partner" });
  const [sort, setSort] = React.useState("-net_basis");
  const state = useApi<Perf>(`/reports/performance${qs({ program: f.program, period: f.period || undefined, status: f.status })}`);
  const byProgram = f.view === "program";
  const d = state.data;
  const periodOptions = [
    ...(d?.filters.periods ?? []).map((p) => ({ value: p.code, label: `Tháng ${p.code.slice(5)}/${p.code.slice(0, 4)}` })),
    { value: "all", label: "Lũy kế mọi kỳ" }
  ];
  const sorted = React.useMemo(() => {
    const rows = [...(d?.rows ?? [])];
    const key = sort.replace(/^-/, "");
    const dir = sort.startsWith("-") ? -1 : 1;
    const val = (r: Row) => (key === "partner" ? r.partner.code : key === "net_basis" ? big(r.net_basis_minor) : key === "net_commission" ? big(r.net_commission_minor) : big(r.available_minor));
    return rows.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : a.partner.code.localeCompare(b.partner.code)) * dir;
    });
  }, [d, sort]);
  const columns: Column<Row>[] = [
    { key: "partner", header: "Đối tác", sortable: true, cell: (r) => (
      <div>
        <p className="font-bold text-navy">{r.partner.code} · {r.partner.name}</p>
        <p className="mt-1 text-xs text-muted">{r.orders_with_earn}/{r.orders_attributed} đơn tạo Earn{r.refunded_minor && r.refunded_minor !== "0" ? " · có hoàn" : ""}</p>
      </div>
    ) },
    { key: "net_basis", header: "Cơ sở ròng tạo Earn", sortable: true, cell: (r) => (r.net_basis_minor === null ? <span className="text-muted" title={r.missing_reason ?? undefined}>{r.eligibility_label}</span> : <Money minor={r.net_basis_minor} />) },
    { key: "net_commission", header: "Hoa hồng ròng", sortable: true, cell: (r) => <Money minor={r.net_commission_minor} /> },
    { key: "available", header: "Khả dụng", sortable: true, cell: (r) => <Money minor={r.available_minor} /> }
  ];
  return (
    <div>
      <PageHeader
        code="M28"
        title="Hiệu quả theo đối tác"
        subtitle="Đơn · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[240px]" onClick={() => setF({ view: byProgram ? null : "program" })}>{byProgram ? "Xem theo đối tác" : "Xem theo chương trình"}</Button>}
      />
      <FilterRow>
        <FilterSelect id="perf-program" label="Chương trình" value={f.program} onChange={(v) => setF({ program: v === "all" ? null : v })} options={[{ value: "all", label: "Tất cả chương trình" }, ...(d?.filters.programs ?? []).map((p) => ({ value: p.code, label: `${p.code} · ${p.name}` }))]} />
        <FilterSelect id="perf-period" label="Kỳ" value={f.period || d?.period.code || "all"} onChange={(v) => setF({ period: v })} options={periodOptions.length > 1 ? periodOptions : [{ value: f.period || "", label: d?.period.label ?? "Kỳ hiện tại" }]} />
        <FilterSelect id="perf-status" label="Trạng thái" value={f.status} onChange={(v) => setF({ status: v === "all" ? null : v })} options={[{ value: "all", label: "Theo trạng thái" }, { value: "earning", label: "Có đơn tạo Earn" }, { value: "not_eligible", label: "Chưa đủ điều kiện" }]} />
      </FilterRow>
      <ApiState state={state}>
        {(data) => (
          <div className="space-y-5">
            {byProgram ? (
              <G6Card title="Hiệu quả theo chương trình">
                <G6Table
                  caption="Hiệu quả theo chương trình"
                  head={["Chương trình", "Đơn ghi nhận", "Đơn tạo Earn", "Cơ sở ròng tạo Earn", "Hoa hồng ròng"]}
                  rows={data.by_program.map((p) => ({ key: p.program.code, cells: [`${p.program.code} · ${p.program.name}`, p.orders_attributed, `${p.orders_with_earn} (${p.partners_with_earn} đối tác)`, p.net_basis_minor === null ? <span className="text-muted">Chưa đủ điều kiện</span> : <Money minor={p.net_basis_minor} />, <Money key="c" minor={p.net_commission_minor} />] }))}
                />
              </G6Card>
            ) : (
              <G6Card title="Hiệu quả theo đối tác">
                <DataTable
                  caption="Hiệu quả theo đối tác"
                  columns={columns}
                  rows={sorted}
                  rowKey={(r) => r.partner.id}
                  sort={sort}
                  onSortChange={setSort}
                  mobileCard={(r) => (
                    <div className="space-y-1.5 text-[15px]">
                      <p className="font-bold text-navy">{r.partner.code} · {r.partner.name}</p>
                      <p className="flex justify-between gap-3"><span className="text-muted">Cơ sở ròng tạo Earn</span>{r.net_basis_minor === null ? <span className="text-muted">{r.eligibility_label}</span> : <Money minor={r.net_basis_minor} />}</p>
                      <p className="flex justify-between gap-3"><span className="text-muted">Hoa hồng ròng</span><Money minor={r.net_commission_minor} /></p>
                      <p className="flex justify-between gap-3"><span className="text-muted">Khả dụng</span><Money minor={r.available_minor} /></p>
                      <p className="text-xs text-muted">{r.orders_with_earn}/{r.orders_attributed} đơn tạo Earn</p>
                    </div>
                  )}
                  footer={{ total: data.rows.length, source: "sổ hoa hồng + phân bổ tiền thu App 05 (mô phỏng)", asOf: asOfLabel(data.as_of) }}
                />
                <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                  <span className="text-muted">Tổng trong phạm vi:</span>
                  <span>Cơ sở ròng <strong className="text-navy"><Money minor={data.totals.net_basis_minor} /></strong></span>
                  <span>Hoa hồng ròng <strong className="text-navy"><Money minor={data.totals.net_commission_minor} /></strong></span>
                  <span>Khả dụng <strong className="text-navy"><Money minor={data.totals.available_minor} /></strong></span>
                  <span className="text-muted">Mẫu số: {data.totals.partners} đối tác, {data.totals.orders_attributed} đơn ghi nhận, {data.totals.orders_with_earn} đơn tạo Earn</span>
                </div>
              </G6Card>
            )}
            <NoteBox>
              Chỉ số từ {data.program ? `${data.program.code}` : "tất cả chương trình"} tại {dmy(data.as_of)}, {data.currency}, {data.period.label.toLowerCase()} ({data.period.basis.toLowerCase()}).
              {data.excluded_orders.length ? ` ${joinVi(data.excluded_orders)} chưa vào cơ sở tạo Earn.` : ""}
              <span className="mt-1 block text-xs text-muted">{data.definitions.net_basis}. {data.definitions.available}.</span>
            </NoteBox>
            {data.rows.some((r) => !r.eligible) ? (
              <div className="flex flex-wrap gap-2">
                {data.rows.filter((r) => !r.eligible).map((r) => <StatusPill key={r.partner.id} tone="warning" label={`${r.partner.code}: ${r.missing_reason ?? r.eligibility_label}`} />)}
              </div>
            ) : null}
          </div>
        )}
      </ApiState>
    </div>
  );
}
