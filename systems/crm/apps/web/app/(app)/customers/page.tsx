"use client";
/**
 * Danh sách khách hàng (mở M09): lọc loại cá nhân/doanh nghiệp, vòng đời, người phụ trách, đội, phân khúc, tìm có/không dấu,
 * điện thoại hoặc email chuẩn hoá. Chỉ bản ghi đọc được; tổng kết theo bộ lọc tính SAU khi lọc quyền. Xuất theo quyền (G7).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, Download, Layers, Plus, RefreshCcw, User, Users } from "lucide-react";
import { Button, Card, DataTable, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, PersonLabel, SearchBox, StatTile, useStepUp } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { LifecyclePill } from "@/components/g2-common";
import { CreateCustomerDialog } from "@/components/g2-dialogs";
import type { MemberLite } from "@/components/common";

interface Row { id: string; code: string; kind: string; kind_label: string; display_name: string; region: string | null; lifecycle: string; lifecycle_label: string; segment: string | null; tags: string[]; owner: MemberLite | null; primary_contact: { id: string; display_name: string; title: string | null; email: string | null; phone: string | null; verified: boolean; contact_masked: boolean } | null; open_opportunities: number; open_amount_vnd: string | null; next_action: { opportunity_id: string; code: string; text: string | null; due_at: string | null } | null; is_test: boolean; updated_at: string; link: string }
interface ListData { items: Row[]; summary: { total: number; by_lifecycle: Record<string, number>; persons: number; organizations: number; with_open_opportunity: number; open_amount_vnd: string | null }; sort: string; can: { create: boolean; export: boolean; merge: boolean; segments: boolean } }
interface Ref { teams: { id: string; name: string }[] }
interface Seg { id: string; name: string }

export default function CustomersPage() {
  const router = useRouter();
  const toast = useToast();
  const { can, session } = useSession();
  const denied = Boolean(session?.current) && !can("customer.read");
  const [f, setF] = useUrlState({ q: "", kind: "", lifecycle: "", owner: "", team: "", segment_id: "", open: "", sort: "-updated_at" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [stack, setStack] = React.useState<string[]>([]);
  const [q, setQ] = React.useState(f.q);
  const [create, setCreate] = React.useState(false);
  React.useEffect(() => { const t = setTimeout(() => { if (q !== f.q) { setF({ q }); setCursor(null); setStack([]); } }, 300); return () => clearTimeout(t); }, [q, f.q, setF]);
  const path = `/customers${qs({ q: f.q, kind: f.kind, lifecycle: f.lifecycle, owner: f.owner, team: f.team, segment_id: f.segment_id, open: f.open, sort: f.sort, cursor, limit: 50 })}`;
  const state = useApi<ListData>(session?.current && !denied ? path : null);
  const ref = useApi<Ref>("/reference");
  const segs = useApi<Seg[]>("/segments");
  useRealtime(["customer.updated", "opportunity.updated"], () => state.reload());
  const stepUp = useStepUp();
  const exp = useAction(async (key) => {
    const r = await api.post<{ job_id: string }>("/exports", { kind: "customers", filters: { q: f.q || undefined, kind: f.kind || undefined, lifecycle: f.lifecycle || undefined, owner: f.owner || undefined, team: f.team || undefined, segment_id: f.segment_id || undefined } }, key);
    toast.push({ tone: "success", title: "Đã tạo yêu cầu xuất", detail: `Mã việc ${r.data.job_id}. Bản xuất chỉ gồm khách bạn được xem tại lúc chạy.` });
  });
  const setFilter = (patch: Record<string, string | null>) => { setF(patch); setCursor(null); setStack([]); };

  if (denied) {
    return (
      <div>
        <PageHeader code="M09" title="Khách hàng" subtitle="Hồ sơ cá nhân và doanh nghiệp theo quyền" />
        <ApiState state={{ data: null, loading: false, reload: () => undefined, error: { status: 403, message: "Vai trò của bạn không có quyền xem hồ sơ khách hàng", code: "SCOPE_DENIED" } as any }}>{() => null}</ApiState>
      </div>
    );
  }

  const columns: Column<Row>[] = [
    { key: "display_name", header: "Khách hàng", sortable: true, sticky: true, cell: (r) => (
      <span className="flex min-w-[200px] items-start gap-2">
        {r.kind === "organization" ? <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-label="Doanh nghiệp" /> : <User className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-label="Cá nhân" />}
        <span><Link href={r.link} className="font-semibold text-navy hover:text-primary">{r.display_name}</Link><span className="block text-xs text-muted">{r.code}{r.region ? ` · ${r.region}` : ""}</span></span>
        {r.is_test ? <StatusBadge tone="neutral">Kiểm thử</StatusBadge> : null}
      </span>
    ) },
    { key: "contact", header: "Liên hệ chính", hideable: true, cell: (r) => r.primary_contact ? <span className="text-sm"><span className="block text-navy">{r.primary_contact.display_name}</span><span className="block text-xs tabular-nums text-muted">{r.primary_contact.phone ?? r.primary_contact.email ?? "Chưa có"}{r.primary_contact.contact_masked ? " (đã che)" : ""}</span></span> : <span className="text-muted">Chưa có</span> },
    { key: "lifecycle", header: "Vòng đời", cell: (r) => <LifecyclePill value={r.lifecycle} labelText={r.lifecycle_label} /> },
    { key: "owner", header: "Phụ trách", hideable: true, cell: (r) => <PersonLabel member={r.owner} size={26} sub={null} /> },
    { key: "open_amount", header: "Cơ hội mở", sortable: true, align: "right", cell: (r) => r.open_opportunities ? <span><Money value={r.open_amount_vnd} short /><span className="block text-xs text-muted">{r.open_opportunities} cơ hội</span></span> : <span className="text-muted">0</span> },
    { key: "next_due", header: "Bước tiếp", sortable: true, hideable: true, cell: (r) => r.next_action ? <span className="text-sm"><span className="block max-w-[220px] truncate text-navy">{r.next_action.text}</span><span className="text-xs text-muted">{r.next_action.due_at ? `${timeOf(r.next_action.due_at)} ${dmy(r.next_action.due_at)}` : "Chưa có hạn"} · {r.next_action.code}</span></span> : <span className="text-muted">Không có</span> },
    { key: "tags", header: "Thẻ", hideable: true, defaultHidden: true, cell: (r) => r.tags.join(", ") || <span className="text-muted">Không có</span> },
    { key: "updated_at", header: "Cập nhật", sortable: true, hideable: true, cell: (r) => <span className="text-xs text-muted">{dmy(r.updated_at)}</span> }
  ];

  return (
    <div>
      <PageHeader code="M09" title="Khách hàng" subtitle="Hồ sơ cá nhân và doanh nghiệp · Theo quyền và phạm vi được cấp" actions={<>
        <Link href="/segments" className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Layers className="h-4 w-4" aria-hidden />Phân khúc</Link>
        <Link href="/renewals" className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><RefreshCcw className="h-4 w-4" aria-hidden />Tái mua</Link>
        {can("data.export") ? <Button icon={<Download className="h-4 w-4" />} loading={exp.pending} onClick={() => stepUp.ensure(() => exp.run())}>Xuất</Button> : null}
        <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={can("customer.edit") ? null : "Bạn không có quyền tạo khách hàng"} onClick={() => setCreate(true)}>Tạo khách hàng</Button>
      </>} />
      {stepUp.dialog}
      <Card className="mb-5" bodyClassName="p-4">
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,1fr))]">
          <SearchBox value={q} onChange={setQ} placeholder="Tên có/không dấu, mã KH, email, điện thoại" label="Tìm khách hàng" />
          <Select aria-label="Loại khách" value={f.kind} onChange={(e) => setFilter({ kind: e.target.value })}><option value="">Mọi loại khách</option><option value="person">Cá nhân</option><option value="organization">Doanh nghiệp</option></Select>
          <Select aria-label="Vòng đời" value={f.lifecycle} onChange={(e) => setFilter({ lifecycle: e.target.value })}><option value="">Mọi vòng đời</option><option value="prospect">Khách tiềm năng</option><option value="customer">Khách hiện hữu</option><option value="former">Khách cũ</option></Select>
          <Select aria-label="Người phụ trách" value={f.owner} onChange={(e) => setFilter({ owner: e.target.value })}><option value="">Mọi người phụ trách</option><option value="me">Của tôi</option></Select>
          <Select aria-label="Đội" value={f.team} onChange={(e) => setFilter({ team: e.target.value })}><option value="">Mọi đội</option>{(ref.data?.teams ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
          <Select aria-label="Phân khúc" value={f.segment_id} onChange={(e) => setFilter({ segment_id: e.target.value })}><option value="">Mọi phân khúc</option>{(Array.isArray(segs.data) ? segs.data : []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.open === "1"} onChange={(e) => setFilter({ open: e.target.checked ? "1" : null })} className="h-4 w-4 accent-[var(--color-primary)]" />Chỉ khách có cơ hội mở</label>
          {Object.entries(f).some(([k, v]) => k !== "sort" && v) ? <Button size="sm" variant="ghost" onClick={() => { setQ(""); setFilter({ q: null, kind: null, lifecycle: null, owner: null, team: null, segment_id: null, open: null }); }}>Xoá bộ lọc</Button> : null}
        </div>
      </Card>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label="Khách theo bộ lọc" value={d.summary.total} icon={<Users className="h-5 w-5" />} hint="Chỉ khách bạn được xem" />
              <StatTile label="Khách hiện hữu" value={d.summary.by_lifecycle.customer ?? 0} tone="good" hint={`${d.summary.by_lifecycle.prospect ?? 0} tiềm năng · ${d.summary.by_lifecycle.former ?? 0} khách cũ`} />
              <StatTile label="Có cơ hội mở" value={d.summary.with_open_opportunity} hint={`${d.summary.organizations} doanh nghiệp · ${d.summary.persons} cá nhân`} />
              <StatTile label="Giá trị cơ hội mở" value={<Money value={d.summary.open_amount_vnd} short empty="Chưa có dữ liệu" />} hint="Trước thuế, cơ hội bạn được xem" />
            </div>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <DataTable
              caption="Danh sách khách hàng"
              columns={columns}
              rows={d.items}
              rowKey={(r) => r.id}
              sort={f.sort}
              onSortChange={(s) => setFilter({ sort: s })}
              onRowClick={(r) => router.push(r.link)}
              empty={<EmptyHint icon={<Users className="h-6 w-6" />} title="Không có khách hàng trong phạm vi lọc" description="Thử bỏ bớt bộ lọc hoặc tìm theo số điện thoại/email đầy đủ." />}
              mobileCard={(r) => (
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><p className="truncate text-base font-semibold text-navy">{r.display_name}</p><p className="text-sm text-muted">{r.code} · {r.kind_label}{r.region ? ` · ${r.region}` : ""}</p><p className="text-sm text-muted">{r.owner?.display_name ?? "Chưa có người phụ trách"}</p></div>
                  <div className="text-right"><LifecyclePill value={r.lifecycle} labelText={r.lifecycle_label} />{r.open_opportunities ? <p className="mt-1 text-sm font-semibold"><Money value={r.open_amount_vnd} short /></p> : null}</div>
                </div>
              )}
              footer={{ total: state.page?.total ?? d.summary.total, nextCursor: state.page?.next_cursor ?? null, hasPrev: stack.length > 0, onNext: () => { if (state.page?.next_cursor) { setStack((s) => [...s, cursor ?? ""]); setCursor(state.page.next_cursor); } }, onPrev: () => { const s = [...stack]; const prev = s.pop(); setStack(s); setCursor(prev || null); }, source: "CRM", asOf: state.meta?.as_of ? `${timeOf(state.meta.as_of)} ${dmy(state.meta.as_of)}` : null }}
            />
          </div>
        )}
      </ApiState>
      <CreateCustomerDialog open={create} onClose={() => setCreate(false)} />
    </div>
  );
}
