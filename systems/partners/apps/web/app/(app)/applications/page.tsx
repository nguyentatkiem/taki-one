"use client";
/** Hàng chờ thẩm định hồ sơ đăng ký (mở M04 từng hồ sơ). Lọc theo trạng thái, chương trình, nguồn; số đếm trong phạm vi. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2 } from "lucide-react";
import { Button, DataTable, EmptyState, Select, StatusBadge, Tabs, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { SearchBox, TimeText } from "@/components/common";
import { G1Card, type ApplicationListItem } from "@/components/g1-shared";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface ListData { items: ApplicationListItem[]; counts: Record<string, number>; total_in_scope: number }
const STATES = [
  { key: "submitted", label: "Chờ thẩm định" },
  { key: "needs_info", label: "Cần bổ sung" },
  { key: "draft", label: "Nháp" },
  { key: "approved", label: "Đã duyệt hồ sơ" },
  { key: "rejected", label: "Từ chối" },
  { key: "all", label: "Tất cả" }
] as const;
type StateKey = (typeof STATES)[number]["key"];

export default function ApplicationsQueuePage() {
  const router = useRouter();
  const { can } = useSession();
  const [f, setF] = useUrlState({ state: "submitted", program: "", source: "", q: "", sort: "-updated_at" });
  const refs = useApi<{ programs: { id: string; code: string; name: string }[] }>("/reference");
  const state = useApi<ListData>(`/applications${qs({ ...f, limit: 100 })}`);
  useRealtime(["application.updated", "badge.changed"], () => state.reload());
  const counts = state.data?.counts ?? {};
  const columns: Column<ApplicationListItem>[] = [
    { key: "code", header: "Hồ sơ", sortable: true, cell: (r) => <Link href={`/applications/${r.code}`} className="font-bold text-navy hover:text-primary">{r.code} · {r.partner_code ?? r.applicant_name ?? "Chưa nhập tên"}</Link> },
    { key: "type", header: "Loại", cell: (r) => <span className="inline-flex items-center gap-1.5">{r.partner_type_label}{r.sensitive ? <StatusBadge tone="warning" icon={false}>Nhạy cảm</StatusBadge> : null}</span> },
    { key: "program", header: "Chương trình", cell: (r) => r.program_code ?? <span className="text-muted">Chưa chọn</span> },
    { key: "source", header: "Nguồn", cell: (r) => (r.source === "portal" ? "Cổng đối tác" : r.source === "public" ? "Trang tuyển" : "Nhân viên lập") },
    { key: "revision", header: "Revision", sortable: true, align: "right", cell: (r) => r.revision },
    { key: "reviewer", header: "Người phụ trách", cell: (r) => r.reviewer?.display_name ?? <span className="text-muted">Chưa phân công</span> },
    { key: "state", header: "Trạng thái", sortable: true, cell: (r) => <StatusBadge tone={r.state_tone}>{r.state_label}</StatusBadge> },
    { key: "updated_at", header: "Cập nhật", sortable: true, cell: (r) => <TimeText iso={r.updated_at} /> }
  ];
  return (
    <div>
      <PageHeader
        code="M04"
        title="Hồ sơ đăng ký hợp tác"
        subtitle="Hàng chờ thẩm định · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/partners", label: "Đối tác" }, { href: "/applications", label: "Hồ sơ đăng ký" }]}
        actions={
          can("application.create") ? (
            <Link href="/applications/new" className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-md bg-primary px-5 text-[15px] font-semibold text-white hover:bg-primary-strong sm:w-auto"><FilePlus2 className="h-4 w-4" aria-hidden />Lập hồ sơ</Link>
          ) : (
            <Button variant="primary" size="lg" icon={<FilePlus2 className="h-4 w-4" />} disabledReason="Cần quyền lập hồ sơ đăng ký">Lập hồ sơ</Button>
          )
        }
      />
      <div className="mb-4 overflow-x-auto">
        <Tabs<StateKey> tabs={STATES.map((s) => ({ key: s.key, label: s.label, badge: s.key === "all" ? (state.data ? <span className="text-xs text-muted">{state.data.total_in_scope}</span> : undefined) : counts[s.key] ? <span className="text-xs text-muted">{counts[s.key]}</span> : undefined }))} value={f.state as StateKey} onChange={(v) => setF({ state: v })} />
      </div>
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:flex">
        <Select aria-label="Lọc chương trình" className="h-11 lg:w-56" value={f.program} onChange={(e) => setF({ program: e.target.value || null })}>
          <option value="">Tất cả chương trình</option>
          {(refs.data?.programs ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
        <Select aria-label="Lọc nguồn hồ sơ" className="h-11 lg:w-48" value={f.source} onChange={(e) => setF({ source: e.target.value || null })}>
          <option value="">Mọi nguồn</option>
          <option value="staff">Nhân viên lập</option>
          <option value="portal">Cổng đối tác</option>
          <option value="public">Trang tuyển</option>
        </Select>
        <SearchBox value={f.q} onChange={(v) => setF({ q: v || null })} placeholder="Tìm mã hồ sơ, tên, kênh" className="lg:w-72" />
      </div>
      <ApiState state={state}>
        {(d) => (
          <G1Card title="Hàng chờ thẩm định" actions={<span className="text-sm text-muted">{d.items.length} hồ sơ</span>}>
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(r) => r.id}
              sort={f.sort}
              onSortChange={(s) => setF({ sort: s })}
              onRowClick={(r) => router.push(`/applications/${r.code}`)}
              caption="Hồ sơ đăng ký trong phạm vi"
              empty={<EmptyState title="Không có hồ sơ ở trạng thái này" description="Đổi bộ lọc trạng thái hoặc lập hồ sơ mới." />}
              mobileCard={(r) => (
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <Link href={`/applications/${r.code}`} className="font-bold text-navy">{r.code} · {r.partner_code ?? r.applicant_name ?? "Chưa nhập tên"}</Link>
                    <StatusBadge tone={r.state_tone}>{r.state_label}</StatusBadge>
                  </div>
                  <p className="text-muted">{r.partner_type_label} · {r.program_code ?? "Chưa chọn chương trình"} · Revision {r.revision}</p>
                  <p className="text-muted">Phụ trách: {r.reviewer?.display_name ?? "Chưa phân công"}</p>
                </div>
              )}
              footer={{ total: state.page?.total ?? d.items.length, source: "App 10" }}
            />
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G1Card>
        )}
      </ApiState>
    </div>
  );
}
