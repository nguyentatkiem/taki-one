"use client";
/** M02 · Danh sách đối tác: lọc chương trình / tháng / trạng thái / loại / chủ quản, export CSV trong phạm vi, mời đối tác. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, FileText, UserPlus } from "lucide-react";
import { Button, DataTable, EmptyState, Select, StatusBadge, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, SearchBox } from "@/components/common";
import { G1Card, type PartnerListData, type PartnerListItem } from "@/components/g1-shared";
import { InviteDialog } from "@/components/g1-invite-dialog";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface Reference { periods: { code: string; state: string }[] }

function periodLabel(code: string) {
  const [y, m] = code.split("-");
  return `Tháng ${Number(m)}/${y}`;
}

export default function PartnersPage() {
  const router = useRouter();
  const { session, can } = useSession();
  // Mặc định tháng hiện tại theo giờ Việt Nam (ảnh mẫu: "Tháng 11/2026"); chọn "Mọi tháng" để bỏ lọc
  const month = React.useMemo(() => (session?.now ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(session.now)).slice(0, 7) : ""), [session?.now]);
  const [f, setF] = useUrlState({ program: "", period: month, status: "", kind: "", owner: "", q: "", sort: "code" });
  const [cursors, setCursors] = React.useState<string[]>([]);
  const cursor = cursors[cursors.length - 1] ?? "";
  const ref = useApi<Reference>("/reference");
  const periods = ref.data?.periods ?? [];
  const period = f.period === "all" ? "" : f.period;
  const state = useApi<PartnerListData>(`/partners${qs({ ...f, period, cursor, limit: 25 })}`);
  const [invite, setInvite] = React.useState(false);
  useRealtime(["partner.updated"], () => state.reload());
  const set = (patch: Record<string, string | null>) => {
    setCursors([]);
    setF(patch);
  };
  const demo = Boolean(session?.current?.tenant.is_demo);
  const exportHref = `/api/v1/partners/export${qs({ program: f.program, period, status: f.status, kind: f.kind, owner: f.owner, q: f.q })}`;
  const canExport = can("partner.export");
  const canInvite = can("partner.manage") && can("membership.manage");

  const columns: Column<PartnerListItem>[] = [
    { key: "code", header: "Đối tác", sortable: true, cell: (r) => <Link href={`/partners/${r.code}`} className="font-bold text-navy hover:text-primary">{r.code} · {r.name}</Link> },
    { key: "kind", header: "Loại", sortable: true, cell: (r) => r.kind_label },
    {
      key: "programs",
      header: "Chương trình",
      cell: (r) => (
        <span className="flex flex-wrap gap-1.5">
          {r.memberships.length ? r.memberships.map((m) => (
            <span key={m.id} className="inline-flex items-center gap-1">
              {m.program_code}
              {m.state !== "active" ? <StatusBadge tone={m.state_tone} icon={false}>{m.state_label}</StatusBadge> : null}
              {m.needs_acceptance && m.state === "active" ? <StatusBadge tone="warning" icon={false}>Chờ chấp thuận</StatusBadge> : null}
            </span>
          )) : <span className="text-muted">Chưa có membership</span>}
        </span>
      )
    },
    { key: "owner_name", header: "Chủ quản", sortable: true, cell: (r) => r.owner_name ?? <span className="text-muted">Chưa phân công</span> },
    { key: "status", header: "Tình trạng", sortable: true, cell: (r) => <StatusBadge tone={r.status_tone}>{r.status_label}</StatusBadge> }
  ];

  return (
    <div>
      <PageHeader
        code="M02"
        title="Danh sách đối tác"
        subtitle="Loại · Theo phạm vi được cấp"
        actions={
          <>
            <Link href="/applications" className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><FileText className="h-4 w-4" aria-hidden />Hồ sơ đăng ký</Link>
            {canExport ? (
              <a href={exportHref} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle" download><Download className="h-4 w-4" aria-hidden />Xuất CSV</a>
            ) : (
              <Button icon={<Download className="h-4 w-4" />} disabledReason="Cần quyền xuất dữ liệu đối tác riêng">Xuất CSV</Button>
            )}
            <Button variant="primary" size="lg" icon={<UserPlus className="h-4 w-4" />} onClick={() => setInvite(true)} disabledReason={canInvite ? null : "Cần quyền quản lý đối tác và membership"} className="w-full sm:w-auto">Mời đối tác</Button>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap">
        <Select aria-label="Lọc chương trình" value={f.program} onChange={(e) => set({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Tất cả chương trình</option>
          {(state.data?.options.programs ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
        <Select aria-label="Lọc theo tháng hiệu lực" value={f.period} onChange={(e) => set({ period: e.target.value === month ? null : e.target.value })} className="h-11 font-semibold lg:w-auto">
          <option value="all">Mọi tháng</option>
          {[...new Set([month, ...periods.map((p) => p.code)].filter(Boolean))].sort().reverse().map((c) => <option key={c} value={c}>{periodLabel(c)}</option>)}
        </Select>
        <Select aria-label="Lọc theo trạng thái" value={f.status} onChange={(e) => set({ status: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Theo trạng thái</option>
          {(state.data?.options.statuses ?? []).map((s) => <option key={s.key} value={s.key}>{s.label}{state.data?.summary.by_status[s.key] !== undefined ? ` (${state.data.summary.by_status[s.key]})` : ""}</option>)}
        </Select>
        <Select aria-label="Lọc theo loại" value={f.kind} onChange={(e) => set({ kind: e.target.value || null })} className="h-11 lg:w-auto">
          <option value="">Mọi loại</option>
          {(state.data?.options.kinds ?? []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </Select>
        <Select aria-label="Lọc theo chủ quản" value={f.owner} onChange={(e) => set({ owner: e.target.value || null })} className="h-11 lg:w-auto">
          <option value="">Mọi chủ quản</option>
          {(state.data?.options.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
        </Select>
        <SearchBox value={f.q} onChange={(v) => set({ q: v || null })} placeholder="Tìm mã hoặc tên đối tác" className="sm:col-span-2 lg:w-64" />
      </div>

      <ApiState state={state}>
        {(d) => (
          <G1Card title="Danh sách đối tác" actions={<span className="text-sm text-muted">{d.summary.filtered} / {d.summary.total_in_scope} đối tác trong phạm vi</span>}>
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(r) => r.id}
              sort={f.sort}
              onSortChange={(s) => set({ sort: s })}
              onRowClick={(r) => router.push(`/partners/${r.code}`)}
              caption="Danh sách đối tác trong phạm vi được cấp"
              empty={<EmptyState title="Không có đối tác trong phạm vi lọc" description="Đổi bộ lọc hoặc mời đối tác vào chương trình." />}
              mobileCard={(r) => (
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <Link href={`/partners/${r.code}`} className="font-bold text-navy">{r.code} · {r.name}</Link>
                    <StatusBadge tone={r.status_tone}>{r.status_label}</StatusBadge>
                  </div>
                  <p className="text-muted">{r.kind_label} · {r.programs.join(", ") || "Chưa có membership"}</p>
                  <p className="text-muted">Chủ quản: {r.owner_name ?? "Chưa phân công"}</p>
                </div>
              )}
              footer={{
                total: state.page?.total ?? d.items.length,
                nextCursor: state.page?.next_cursor ?? null,
                hasPrev: cursors.length > 0,
                onNext: state.page?.next_cursor ? () => setCursors((c) => [...c, state.page!.next_cursor!]) : undefined,
                onPrev: () => setCursors((c) => c.slice(0, -1)),
                source: "App 10"
              }}
            />
            <div className="mt-6">
              <NoteBox>{demo ? "Hồ sơ minh họa. " : ""}Trạng thái hoạt động không có nghĩa mọi đơn đều đủ điều kiện nhận hoa hồng.</NoteBox>
            </div>
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            <InviteDialog
              open={invite}
              onClose={() => setInvite(false)}
              onDone={() => state.reload()}
              partners={d.items.filter((p) => p.status !== "terminated").map((p) => ({ id: p.id, code: p.code, name: p.name, programs: p.memberships.filter((m) => m.state !== "terminated").map((m) => m.program_code) }))}
              programs={d.options.programs}
            />
          </G1Card>
        )}
      </ApiState>
    </div>
  );
}
