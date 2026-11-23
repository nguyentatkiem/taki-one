"use client";
/**
 * Danh sách báo giá (phân hệ M20): phiên bản hiện hành, trạng thái duyệt/phát hành, giá trước thuế, thuế, hiệu lực.
 * Danh sách, đếm và tổng chỉ tính trên báo giá thuộc cơ hội người xem đọc được (máy chủ lọc quyền).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, FileText } from "lucide-react";
import { Button, Card, DataTable, SegmentedControl, Select, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, PersonLabel, SearchBox, StatTile, StatusPill, type MemberLite } from "@/components/common";
import { G5SubNav, pctText } from "@/components/g5-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Row {
  id: string; code: string; currency: string; owner: MemberLite | null; opportunity: { id: string; code: string; name: string; status: string }; customer: { id: string; name: string };
  current: { id: string; version_no: number; status: string; subtotal: string | null; discount_total: string | null; discount_pct: string | null; net_before_tax: string | null; tax_state: string; total: string | null; valid_until: string | null; approval_tier: string; expired_due: boolean } | null;
  pending_approval_id: string | null; version_count: number; updated_at: string | null;
}
interface Data { items: Row[]; summary: { total: number; by_status: Record<string, number>; open_net_before_tax: Record<string, string> }; can_create: boolean }

const STATUS_LABEL: Record<string, string> = { draft: "Nháp", pending_approval: "Chờ duyệt", approved: "Được duyệt", rejected: "Từ chối", changes_requested: "Yêu cầu sửa", issued: "Đã phát hành", accepted: "Khách chấp nhận", expired: "Hết hạn", cancelled: "Đã huỷ", superseded: "Đã thay thế" };

export default function QuotesPage() {
  const router = useRouter();
  const { can } = useSession();
  const [f, setF] = useUrlState({ status: "", owner: "all", q: "", sort: "-updated_at" });
  const [cursors, setCursors] = React.useState<string[]>([]);
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const t = setTimeout(() => { if (search !== f.q) { setF({ q: search || null }); setCursors([]); } }, 300);
    return () => clearTimeout(t);
  }, [search, f.q, setF]);
  const cursor = cursors[cursors.length - 1];
  const state = useApi<Data>(`/quotes${qs({ status: f.status, owner: f.owner === "mine" ? "mine" : null, q: f.q, sort: f.sort, cursor, limit: 50 })}`);
  useRealtime(["quote.updated", "approval.updated"], () => state.reload());
  const cols: Column<Row>[] = [
    { key: "code", header: "Mã", sortable: true, cell: (r) => <Link href={`/quotes/${r.id}`} className="font-mono font-semibold text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{r.code}</Link> },
    { key: "customer", header: "Khách hàng", cell: (r) => <span><span className="font-semibold text-navy">{r.customer.name}</span><span className="block text-xs text-muted">{r.opportunity.code} · {r.opportunity.name}</span></span> },
    { key: "version", header: "Phiên bản", cell: (r) => (r.current ? `v${r.current.version_no} / ${r.version_count}` : "Chưa có") },
    { key: "status", header: "Trạng thái", cell: (r) => (r.current ? <span className="flex flex-col items-start gap-1"><StatusPill status={r.current.status} label={STATUS_LABEL[r.current.status] ?? r.current.status} />{r.current.expired_due ? <StatusPill status="expired" label="Quá hiệu lực" tone="warning" /> : null}</span> : null) },
    { key: "net_before_tax", header: "Trước thuế", align: "right", sortable: true, cell: (r) => <Money value={r.current?.net_before_tax} currency={r.currency} /> },
    { key: "discount", header: "Giảm", align: "right", cell: (r) => pctText(r.current?.discount_pct) },
    { key: "total", header: "Tổng thanh toán", align: "right", hideable: true, cell: (r) => (r.current?.tax_state === "configured" ? <Money value={r.current.total} currency={r.currency} /> : <span className="text-xs text-warning">Chưa cấu hình thuế</span>) },
    { key: "valid", header: "Hiệu lực", hideable: true, cell: (r) => dmy(r.current?.valid_until) },
    { key: "owner", header: "Người phụ trách", hideable: true, cell: (r) => <PersonLabel member={r.owner} size={26} /> },
    { key: "approval", header: "Duyệt", hideable: true, cell: (r) => (r.pending_approval_id ? <Link href={`/approvals/${r.pending_approval_id}`} onClick={(e) => e.stopPropagation()} className="text-sm font-semibold text-primary hover:underline">Xem yêu cầu</Link> : <span className="text-xs text-muted">Không có</span>) }
  ];
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        code="M20"
        title="Báo giá"
        subtitle="Phiên bản, phê duyệt và phát hành · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={can("quote.create") ? null : "Vai trò của bạn không soạn báo giá"} onClick={() => router.push("/pipeline")}>Soạn từ cơ hội</Button>}
      />
      <G5SubNav />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label="Báo giá trong phạm vi" value={d.summary.total} />
              <StatTile label="Chờ duyệt" value={d.summary.by_status.pending_approval ?? 0} tone={(d.summary.by_status.pending_approval ?? 0) > 0 ? "warn" : "neutral"} />
              <StatTile label="Đã phát hành" value={d.summary.by_status.issued ?? 0} />
              <StatTile label="Giá trị đang mở (trước thuế)" value={Object.keys(d.summary.open_net_before_tax).length ? Object.entries(d.summary.open_net_before_tax).map(([c, v]) => <Money key={c} value={v} currency={c} short />) : <span className="text-base text-muted">Chưa có</span>} hint="Nháp, chờ duyệt, được duyệt, đã phát hành" />
            </div>
            <Card bodyClassName="p-4">
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <SearchBox className="min-w-[220px] flex-1" value={search} onChange={setSearch} placeholder="Tìm mã báo giá, mã cơ hội, khách hàng" label="Tìm báo giá" />
                <label className="sr-only" htmlFor="quote-status">Trạng thái</label>
                <Select id="quote-status" className="w-auto" value={f.status} onChange={(e) => { setF({ status: e.target.value || null }); setCursors([]); }}>
                  <option value="">Mọi trạng thái</option>
                  <option value="open">Đang soạn hoặc chờ duyệt</option>
                  {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
                <SegmentedControl label="Phạm vi" value={f.owner as "all" | "mine"} onChange={(v) => { setF({ owner: v === "all" ? null : v }); setCursors([]); }} options={[{ key: "all", label: "Trong phạm vi" }, { key: "mine", label: "Của tôi" }]} />
                {f.status || f.q || f.owner === "mine" ? <Button variant="ghost" size="sm" onClick={() => { setSearch(""); setF({ status: null, q: null, owner: null }); setCursors([]); }}>Xoá bộ lọc</Button> : null}
              </div>
              <DataTable
                columns={cols}
                rows={d.items}
                rowKey={(r) => r.id}
                sort={f.sort}
                onSortChange={(s) => { setF({ sort: s }); setCursors([]); }}
                onRowClick={(r) => router.push(`/quotes/${r.id}`)}
                caption="Danh sách báo giá"
                empty={<EmptyHint icon={<FileText className="h-6 w-6" />} title="Chưa có báo giá phù hợp" description="Soạn báo giá từ màn chi tiết cơ hội (nút Soạn báo giá)." />}
                mobileCard={(r) => (
                  <div className="space-y-1">
                    <p className="flex items-center justify-between gap-2"><span className="font-mono font-semibold text-navy">{r.code}{r.current ? ` / v${r.current.version_no}` : ""}</span>{r.current ? <StatusPill status={r.current.status} label={STATUS_LABEL[r.current.status] ?? r.current.status} /> : null}</p>
                    <p className="text-[15px] text-text">{r.customer.name}</p>
                    <p className="text-sm text-muted">Trước thuế <Money value={r.current?.net_before_tax} currency={r.currency} /> · giảm {pctText(r.current?.discount_pct)}</p>
                  </div>
                )}
                footer={{ total: state.page?.total ?? d.items.length, nextCursor: state.page?.next_cursor ?? null, onNext: () => state.page?.next_cursor && setCursors([...cursors, state.page.next_cursor]), onPrev: () => setCursors(cursors.slice(0, -1)), hasPrev: cursors.length > 0, source: "CRM" }}
              />
              <div className="mt-2"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </Card>
          </div>
        )}
      </ApiState>
    </div>
  );
}
