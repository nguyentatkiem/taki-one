"use client";
/** M07 · Chương trình affiliate: chính sách hiện hành, sản phẩm, trạng thái; tạo chương trình nháp; điều kiện mở đăng ký. */
import * as React from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Button, DataTable, EmptyState, Select, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox } from "@/components/common";
import { Badge, FilterRow, G2Card, periodLabel, type ProgramItem } from "@/components/g2-ui";
import { ProgramCreateDialog, ProgramDrawer } from "@/components/g2-program-form";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface ProgramsData { items: ProgramItem[]; programs: { id: string; code: string; name: string }[]; note: string }
interface Reference { periods: { code: string; state: string }[] }

export default function ProgramsPage() {
  const { can } = useSession();
  const [f, setF] = useUrlState({ program: "", month: "", state: "", open: "" });
  const ref = useApi<Reference>("/reference");
  const state = useApi<ProgramsData>(`/programs${qs({ program: f.program, month: f.month, state: f.state })}`);
  const [creating, setCreating] = React.useState(false);
  useRealtime(["policy.updated"], () => state.reload());

  const columns: Column<ProgramItem>[] = [
    { key: "code", header: "Chương trình", cell: (r) => <button type="button" onClick={() => setF({ open: r.code })} className="text-left font-bold text-navy hover:text-primary">{r.code} · {r.name}</button> },
    { key: "policy", header: "Chính sách", cell: (r) => (r.latest_policy_code ? <Link href={`/policies/${r.latest_policy_code}`} className="font-semibold text-primary hover:underline">{r.policy_label}</Link> : <span className="text-muted">{r.policy_label}</span>) },
    { key: "products", header: "Sản phẩm", cell: (r) => (r.products.length ? r.products_label : <span className="text-muted">{r.products_label}</span>) },
    { key: "state", header: "Trạng thái", cell: (r) => <Badge label={r.status_label} tone={r.status_tone} /> }
  ];

  return (
    <div>
      <PageHeader
        code="M07"
        title="Chương trình affiliate"
        subtitle="Sản phẩm · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)} disabledReason={can("program.manage") ? null : "Cần quyền quản lý chương trình"} className="w-full sm:w-auto">Tạo chương trình</Button>}
      />
      <FilterRow>
        <Select aria-label="Lọc chương trình" value={f.program} onChange={(e) => setF({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Tất cả chương trình</option>
          {(state.data?.programs ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
        <Select aria-label="Lọc theo tháng hiệu lực" value={f.month} onChange={(e) => setF({ month: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Mọi tháng</option>
          {(ref.data?.periods ?? []).map((p) => <option key={p.code} value={p.code}>{periodLabel(p.code)}</option>)}
        </Select>
        <Select aria-label="Lọc theo trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Theo trạng thái</option>
          <option value="draft">Bản nháp</option>
          <option value="active">Đang chạy</option>
          <option value="paused">Tạm dừng</option>
          <option value="ended">Đã kết thúc</option>
        </Select>
      </FilterRow>
      <ApiState state={state}>
        {(d) => (
          <G2Card title="Chương trình affiliate" actions={<span className="text-sm text-muted">{d.items.length} chương trình</span>}>
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(r) => r.id}
              onRowClick={(r) => setF({ open: r.code })}
              caption="Chương trình affiliate trong phạm vi được cấp"
              empty={<EmptyState title="Không có chương trình phù hợp bộ lọc" description="Đổi bộ lọc hoặc tạo chương trình nháp." />}
              mobileCard={(r) => (
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-bold text-navy">{r.code} · {r.name}</span>
                    <Badge label={r.status_label} tone={r.status_tone} />
                  </div>
                  <p className="text-muted">Chính sách: {r.policy_label}</p>
                  <p className="text-muted">Sản phẩm: {r.products_label}</p>
                </div>
              )}
            />
            <div className="mt-6"><NoteBox>{d.note}</NoteBox></div>
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G2Card>
        )}
      </ApiState>
      <ProgramCreateDialog open={creating} onClose={() => setCreating(false)} onCreated={(code) => { state.reload(); setF({ open: code }); }} />
      <ProgramDrawer code={f.open || null} onClose={() => setF({ open: null })} onChanged={() => state.reload()} />
    </div>
  );
}
