"use client";
/**
 * M08 Danh sách hợp đồng: mã, khách, đơn liên kết, phiên bản hiện hành, người ký, trạng thái pháp lý và trạng thái hiệu lực
 * (TÁCH "Đã ký đủ" với "Đang hiệu lực"; ngày hiệu lực riêng). Lọc, sắp xếp, chọn cột, phân trang, tổng theo bộ lọc.
 * "Soạn hợp đồng" → chọn đơn chưa có hợp đồng → /contracts/new?order=.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, FileText } from "lucide-react";
import { Button, Card, DataTable, Modal, Select, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, EmptyHint, Money, NoteBox, PersonLabel, SearchBox, type MemberLite } from "@/components/common";
import { LegalChips, type ContractCore } from "@/components/g2-shared";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dmy, moneyShort } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Item extends ContractCore {
  customer: { id: string; code: string; name: string };
  orders: { id: string; code: string; dataset: string }[];
  parent_code: string | null;
  owner: MemberLite | null;
  current_version: { id: string; version: number; status: string; status_label: string } | null;
  signers: { role: string; name: string; title: string | null; authority_verified: boolean }[];
  envelope: { id: string; status: string; status_label: string; signers: { party_role: string; name: string; status: string; signed_at: string | null }[] } | null;
  legal_detail: string;
  signed_not_effective: boolean;
  total: string | null;
}
interface ListData {
  items: Item[];
  summary: { total: number; signed: number; effective: number; signed_not_effective: number; signing: number; pending_approval: number; draft: number };
  owners: MemberLite[];
  can_draft: boolean;
}
interface DraftableOrder { id: string; code: string; status: string; current_obligation: string | null; currency: string; contract_required: boolean; dataset: string; customer_name: string; owner: MemberLite | null }

const STATUS_OPTIONS = [
  ["all", "Tất cả trạng thái"],
  ["draft", "Nháp"],
  ["pending_approval", "Chờ duyệt"],
  ["changes_requested", "Cần sửa"],
  ["approved", "Được duyệt"],
  ["signing", "Đang ký"],
  ["signed", "Đã ký đủ"],
  ["signed_not_effective", "Đã ký đủ · chưa hiệu lực"],
  ["revoked", "Đã thu hồi"]
] as const;

function monthOptions(now: string | undefined) {
  const d = now ? new Date(now) : new Date();
  const out: [string, string][] = [["", "Mọi thời điểm"]];
  for (let i = 0; i < 3; i++) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    const p = `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push([p, `Tháng ${x.getUTCMonth() + 1}/${x.getUTCFullYear()}`]);
  }
  return out;
}

export default function ContractsPage() {
  const router = useRouter();
  const { session, can } = useSession();
  const [f, setF] = useUrlState({ status: "all", owner: "all", period: "", kind: "contract", q: "", sort: "code" });
  const [cursors, setCursors] = React.useState<string[]>([]);
  const cursor = cursors[cursors.length - 1] ?? null;
  React.useEffect(() => setCursors([]), [f.status, f.owner, f.period, f.kind, f.q, f.sort]);
  const state = useApi<ListData>(`/contracts${qs({ status: f.status, owner: f.owner, period: f.period, kind: f.kind, q: f.q.trim(), sort: f.sort, cursor, limit: 25 })}`);
  useRealtime(["contract.updated", "signature.updated", "resync"], () => state.reload());
  const [pick, setPick] = React.useState(false);
  const orders = useApi<{ items: DraftableOrder[] }>(pick ? "/contracts/draftable-orders" : null);

  const columns: Column<Item>[] = [
    {
      key: "code",
      header: "Hợp đồng",
      sortable: true,
      sticky: true,
      cell: (r) => (
        <Link href={`/contracts/${r.id}`} className="block min-w-[120px] hover:text-primary">
          <span className="font-bold text-navy">{r.code}</span>
          {r.kind === "amendment" ? <span className="ml-1 text-xs text-muted">phụ lục của {r.parent_code}</span> : null}
          <span className="block max-w-[260px] truncate text-xs font-normal text-muted" title={r.title}>{r.title}</span>
        </Link>
      )
    },
    { key: "customer_name", header: "Khách hàng", sortable: true, cell: (r) => <span className="text-navy">{r.customer.name}</span> },
    { key: "orders", header: "Đơn liên kết", cell: (r) => <span className="flex flex-wrap gap-1">{r.orders.map((o) => <Link key={o.id} href={`/orders/${o.id}`} className="font-semibold text-primary hover:underline">{o.code}</Link>)}{r.orders.some((o) => o.dataset !== "DEMO-A") ? <DatasetBadge dataset={r.orders[0]?.dataset} /> : null}</span> },
    { key: "version", header: "Phiên bản", cell: (r) => (r.current_version ? <span title={r.current_version.status_label}>v{r.current_version.version}</span> : "Chưa có") },
    { key: "signers", header: "Người ký", hideable: true, cell: (r) => <span className="block min-w-[150px] text-xs">{r.signers.length ? r.signers.map((s) => <span key={s.role} className="block">{s.name}{s.authority_verified ? "" : <span className="text-warning"> · cần xác minh</span>}</span>) : <span className="text-muted">Chưa xác định</span>}</span> },
    { key: "legal_status", header: "Trạng thái pháp lý", sortable: true, cell: (r) => <LegalChips legal={r.legal_status} detail={r.legal_detail} effective={r.effective_status} compact />, width: 220 },
    { key: "effective_from", header: "Ngày hiệu lực", sortable: true, cell: (r) => (r.effective_status === "effective" ? <span className="font-semibold text-success">{dmy(r.effective_from)}</span> : <span className="text-xs text-muted">{r.legal_status === "signed" ? "Ký đủ · chờ đặt hiệu lực" : "Chưa hiệu lực"}</span>) },
    { key: "total", header: "Giá trị", align: "right", hideable: true, cell: (r) => <Money value={r.total} short /> },
    { key: "owner", header: "Phụ trách", hideable: true, defaultHidden: true, cell: (r) => <PersonLabel member={r.owner} size={26} /> }
  ];

  const months = monthOptions(session?.now);
  return (
    <>
      <PageHeader
        code="M08"
        title="Danh sách hợp đồng"
        subtitle="Mã hợp đồng · Phạm vi được cấp quyền"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={can("contract.draft") ? null : "Bạn không có quyền soạn hợp đồng"} onClick={() => setPick(true)}>Soạn hợp đồng</Button>}
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <label className="sr-only" htmlFor="f-status">Trạng thái</label>
        <div className="w-full sm:w-[210px]"><Select id="f-status" className="h-11 font-semibold" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          {STATUS_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select></div>
        <label className="sr-only" htmlFor="f-owner">Người phụ trách</label>
        <div className="w-full sm:w-[210px]"><Select id="f-owner" className="h-11 font-semibold" value={f.owner} onChange={(e) => setF({ owner: e.target.value })}>
          <option value="all">Tất cả người phụ trách</option>
          {(state.data?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
        </Select></div>
        <label className="sr-only" htmlFor="f-period">Thời điểm</label>
        <div className="w-full sm:w-[210px]"><Select id="f-period" className="h-11 font-semibold" value={f.period} onChange={(e) => setF({ period: e.target.value })}>
          {months.map(([k, l]) => <option key={k || "all"} value={k}>{l}</option>)}
        </Select></div>
        <label className="sr-only" htmlFor="f-kind">Loại</label>
        <div className="w-full sm:w-[210px]"><Select id="f-kind" className="h-11 font-semibold" value={f.kind} onChange={(e) => setF({ kind: e.target.value })}>
          <option value="contract">Hợp đồng</option>
          <option value="amendment">Phụ lục</option>
          <option value="all">Hợp đồng và phụ lục</option>
        </Select></div>
        <SearchBox className="w-full md:w-72" value={f.q} onChange={(v) => setF({ q: v })} placeholder="Tìm mã, khách, đơn…" label="Tìm hợp đồng" />
        <div className="w-full md:ml-auto md:w-auto"><MetaBar meta={state.meta} onRefresh={state.reload} label="Cập nhật" /></div>
      </div>

      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label="Tổng theo bộ lọc">
              {[
                ["Theo bộ lọc", d.summary.total, "neutral"],
                ["Đã ký đủ", d.summary.signed, "neutral"],
                ["Đang hiệu lực", d.summary.effective, "good"],
                ["Ký đủ · chưa hiệu lực", d.summary.signed_not_effective, d.summary.signed_not_effective ? "warn" : "neutral"],
                ["Đang ký", d.summary.signing, "neutral"],
                ["Chờ duyệt", d.summary.pending_approval, "neutral"]
              ].map(([l, v, tone]) => (
                <li key={String(l)} className="rounded-xl border border-border bg-surface px-4 py-3 shadow-card">
                  <p className="text-xs text-muted">{l}</p>
                  <p className={`mt-1 text-2xl font-extrabold tabular-nums ${tone === "good" ? "text-success" : tone === "warn" ? "text-warning" : "text-navy"}`}>{v}</p>
                </li>
              ))}
            </ul>
            <section className="rounded-xl border border-border bg-surface p-4 shadow-card md:p-6">
              <h2 className="mb-4 text-lg font-bold text-navy md:text-xl">Hồ sơ hợp đồng</h2>
              <DataTable
                columns={columns}
                rows={d.items}
                rowKey={(r) => r.id}
                sort={f.sort}
                onSortChange={(s) => setF({ sort: s })}
                onRowClick={(r) => router.push(`/contracts/${r.id}`)}
                caption="Danh sách hợp đồng trong phạm vi được cấp quyền"
                empty={<EmptyHint icon={<FileText className="h-6 w-6" />} title="Không có hợp đồng theo bộ lọc" description="Đổi bộ lọc hoặc soạn hợp đồng từ đơn chưa có hợp đồng." />}
                footer={{ total: state.page?.total ?? d.items.length, nextCursor: state.page?.next_cursor ?? null, hasPrev: cursors.length > 0, onNext: () => state.page?.next_cursor && setCursors((c) => [...c, state.page!.next_cursor!]), onPrev: () => setCursors((c) => c.slice(0, -1)), source: "Hợp đồng · phiên bản hiện hành" }}
                mobileCard={(r) => (
                  <div className="space-y-1.5 text-base">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-navy">{r.code}</span>
                      <span className="text-sm text-muted">{r.current_version ? `v${r.current_version.version}` : ""}</span>
                    </div>
                    <p className="text-[15px] text-navy">{r.customer.name} · {r.orders.map((o) => o.code).join(", ")}</p>
                    <LegalChips legal={r.legal_status} detail={r.legal_detail} effective={r.effective_status} effectiveFrom={r.effective_from} compact />
                    {r.total ? <p className="text-sm text-muted">Giá trị {moneyShort(r.total)}</p> : null}
                  </div>
                )}
              />
              <div className="mt-6">
                <NoteBox>Tách Đã ký đủ với Đang hiệu lực; ngày hiệu lực và điều kiện riêng được kiểm tra. Ký đủ chỉ mở cổng bàn giao khi pháp chế đặt hiệu lực.</NoteBox>
              </div>
            </section>
          </div>
        )}
      </ApiState>

      <Modal open={pick} onClose={() => setPick(false)} title="Soạn hợp đồng từ đơn" size="md">
        <p className="mb-3 text-sm text-muted">Chọn đơn chưa có hợp đồng trong phạm vi của bạn. Mỗi đơn một hợp đồng; thay đổi sau ký dùng phụ lục.</p>
        <ApiState state={orders} skeletonRows={3}>
          {(o) =>
            o.items.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {o.items.map((x) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => router.push(`/contracts/new?order=${encodeURIComponent(x.id)}`)} className="flex min-h-[56px] w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-left hover:bg-primary-soft/50">
                      <span className="font-bold text-navy">{x.code}</span>
                      <span className="text-sm text-navy">{x.customer_name}</span>
                      <DatasetBadge dataset={x.dataset} />
                      <span className="ml-auto text-sm"><Money value={x.current_obligation} short /></span>
                      {!x.contract_required ? <span className="w-full text-xs text-muted">Chính sách đơn không bắt buộc hợp đồng riêng</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyHint title="Không còn đơn nào chưa có hợp đồng" description="Mọi đơn trong phạm vi đã có hợp đồng; mở hợp đồng để tạo phiên bản mới hoặc phụ lục." />
            )
          }
        </ApiState>
      </Modal>
    </>
  );
}
