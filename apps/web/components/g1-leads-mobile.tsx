"use client";
/**
 * G1 · M34 Mobile danh sách lead (<768px, cùng route /leads): tìm kiếm, tab Tất cả/Của tôi/Chưa nhận, bộ lọc trong ngăn kéo,
 * thẻ lead (điểm, SLA, người phụ trách, nguồn). Bộ lọc giữ khi quay lại (URL + bộ nhớ trình duyệt). Mất mạng có nhãn và thời điểm dữ liệu;
 * nút Nhận chỉ báo thành công khi máy chủ xác nhận (không giả đã nhận).
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, Filter, Plus, WifiOff } from "lucide-react";
import type { PageInfo, ResponseMeta } from "@taki/contracts";
import { Button, Drawer, Field, Notice, Select, Tabs, useToast } from "@taki/design-system";
import { Avatar, EmptyHint, ScoreBadge, SearchBox, StatusPill } from "@/components/common";
import { api, useAction } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dateTime, weekdayName, localDateOf, dmy } from "@/lib/format";
import { LeadSlaCell, SLA_OPTIONS, SOURCE_OPTIONS, STATUS_OPTIONS, type LeadListData, type LeadRow } from "@/components/g1-lead-common";

export function LeadsMobile({ data, meta, page, loading, error, filters, update, search, onSearch, onReload, onAdd, onNext, onPrev, hasPrev }: {
  data: LeadListData | null;
  meta: ResponseMeta | null;
  page: PageInfo | undefined;
  loading: boolean;
  error: string | null;
  filters: Record<string, string>;
  update: (p: Record<string, string | null>) => void;
  search: string;
  onSearch: (v: string) => void;
  onReload: () => void;
  onAdd: () => void;
  onNext: () => void;
  onPrev: () => void;
  hasPrev: boolean;
}) {
  const online = useOnline();
  const { can } = useSession();
  const [drawer, setDrawer] = React.useState(false);
  const asOf = meta?.as_of ?? null;
  const dayLabel = asOf ? `${weekdayName(localDateOf(asOf))}, ${dmy(asOf)}` : null;
  const activeFilters = ["status", "source", "sla"].filter((k) => filters[k]).length;
  const view = filters.view === "mine" || filters.view === "to_accept" ? filters.view : "all";
  return (
    <section className="md:hidden" aria-label="Danh sách lead trên điện thoại">
      <p className="text-[12px] font-bold uppercase tracking-wide text-primary">M34 · Sales di động</p>
      <h1 className="mt-1 text-[26px] font-extrabold text-navy">Danh sách lead</h1>
      {dayLabel ? <p className="mt-1 text-[16px] text-muted">{dayLabel}</p> : null}

      {!online ? (
        <div className="mt-3">
          <Notice tone="warning" title="Mất kết nối">
            <span className="inline-flex items-center gap-1.5"><WifiOff className="h-4 w-4" aria-hidden />Dữ liệu tính đến {asOf ? dateTime(asOf) : "chưa rõ"}. Chưa thể nhận lead cho tới khi có mạng.</span>
          </Notice>
        </div>
      ) : null}

      <div className="mt-4 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SearchBox value={search} onChange={onSearch} placeholder="Tìm tên hoặc mã lead…" label="Tìm lead" className="[&_input]:h-12 [&_input]:text-[16px]" />
        </div>
        <button type="button" onClick={() => setDrawer(true)} className="relative grid h-12 w-12 shrink-0 place-items-center rounded-lg border border-border bg-surface text-navy" aria-label={activeFilters ? `Bộ lọc (${activeFilters} đang áp dụng)` : "Bộ lọc"}>
          <Filter className="h-5 w-5" aria-hidden />
          {activeFilters ? <span className="absolute -right-1 -top-1 min-w-[20px] rounded-full bg-primary px-1 text-center text-xs font-bold leading-5 text-white">{activeFilters}</span> : null}
        </button>
      </div>

      <Tabs className="mt-3" value={view} onChange={(v) => update({ view: v === "all" ? null : v })} tabs={[{ key: "all", label: <span className="text-[16px]">Tất cả</span> }, { key: "mine", label: <span className="text-[16px]">Của tôi</span> }, { key: "to_accept", label: <span className="text-[16px]">Chưa nhận</span> }]} />

      <div className="mt-3 space-y-3">
        {error ? <Notice tone="danger" title="Không tải được danh sách">{error}<div className="mt-2"><Button onClick={onReload} className="min-h-11">Thử lại</Button></div></Notice> : null}
        {loading && !data ? <p className="py-6 text-center text-[16px] text-muted" role="status">Đang tải dữ liệu…</p> : null}
        {data && !data.items.length ? <EmptyHint title="Không có lead trong bộ lọc" description="Đổi tab hoặc xoá bộ lọc để xem thêm lead trong phạm vi của bạn" /> : null}
        {data?.items.map((l) => <LeadCard key={l.id} lead={l} online={online} onAccepted={onReload} />)}
      </div>

      {data && (page?.next_cursor || hasPrev) ? (
        <div className="mt-4 flex justify-between gap-2">
          <Button className="min-h-11" onClick={onPrev} disabledReason={hasPrev ? null : "Đang ở trang đầu"}>Trang trước</Button>
          <Button className="min-h-11" onClick={onNext} disabledReason={page?.next_cursor ? null : "Đã hết dữ liệu"}>Trang sau</Button>
        </div>
      ) : null}

      {can("lead.create") ? (
        <button type="button" onClick={onAdd} className="fixed bottom-24 right-4 z-30 inline-flex min-h-12 items-center gap-2 rounded-full bg-primary px-5 text-[16px] font-semibold text-white shadow-lg" aria-label="Thêm lead">
          <Plus className="h-5 w-5" aria-hidden />Thêm lead
        </button>
      ) : null}

      <Drawer open={drawer} onClose={() => setDrawer(false)} title="Bộ lọc lead" footer={<><Button className="min-h-11" onClick={() => { update({ status: null, source: null, sla: null }); setDrawer(false); }}>Xoá bộ lọc</Button><Button className="min-h-11" variant="primary" onClick={() => setDrawer(false)}>Áp dụng</Button></>}>
        <div className="space-y-4">
          <Field label="Trạng thái" htmlFor="m34-status">
            <Select id="m34-status" className="h-12 text-[16px]" value={filters.status} onChange={(e) => update({ status: e.target.value || null })}>
              <option value="">Tất cả trạng thái</option>
              {STATUS_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Select>
          </Field>
          <Field label="Nguồn" htmlFor="m34-source">
            <Select id="m34-source" className="h-12 text-[16px]" value={filters.source} onChange={(e) => update({ source: e.target.value || null })}>
              <option value="">Tất cả nguồn</option>
              {SOURCE_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Select>
          </Field>
          <Field label="SLA" htmlFor="m34-sla">
            <Select id="m34-sla" className="h-12 text-[16px]" value={filters.sla} onChange={(e) => update({ sla: e.target.value || null })}>
              <option value="">Tất cả</option>
              {SLA_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Select>
          </Field>
        </div>
      </Drawer>
    </section>
  );
}

function LeadCard({ lead, online, onAccepted }: { lead: LeadRow; online: boolean; onAccepted: () => void }) {
  const toast = useToast();
  const [conflict, setConflict] = React.useState<string | null>(null);
  const accept = useAction(async (key: string) => api.post<{ version: number; claimed: boolean }>(`/leads/${lead.id}/accept`, { expected_version: lead.version }, key), { silent: true });
  const doAccept = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setConflict(null);
    const r = await accept.run();
    if (r) {
      toast.push({ tone: "success", title: `Đã nhận lead ${lead.code}`, detail: "Máy chủ đã xác nhận" });
      onAccepted();
    }
  };
  React.useEffect(() => {
    const err = accept.error;
    if (!err) return;
    const owner = (err.details as { owner?: { display_name?: string } } | undefined)?.owner?.display_name;
    setConflict(owner ? `Lead đã có người nhận: ${owner}` : err.message);
  }, [accept.error]);
  const sub = [lead.product?.name ?? lead.need, lead.source_label].filter(Boolean).join(" · ");
  return (
    <article className="rounded-xl border border-border bg-surface p-4 shadow-card">
      <Link href={`/leads/${lead.id}`} className="block min-h-11" aria-label={`Mở lead ${lead.code} ${lead.display_name}`}>
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0">
            <span className="block truncate text-[18px] font-bold text-navy">{lead.display_name}</span>
            <span className="block truncate text-[15px] text-muted">{sub || lead.code}</span>
          </span>
          <span className="shrink-0 font-mono text-xs text-muted">{lead.code}</span>
        </span>
        <span className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <StatusPill status={lead.status} label={lead.status_label} />
          <span className="text-[15px] text-muted">Điểm <ScoreBadge score={lead.score} /></span>
        </span>
        <span className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[14px]">
          <LeadSlaCell sla={lead.sla} compact />
          {lead.owner ? <span className="inline-flex items-center gap-1.5 text-muted"><Avatar member={lead.owner} size={22} />{lead.owner.display_name}</span> : <span className="text-warning">Hàng chờ{lead.duty_member ? ` · trực ${lead.duty_member.display_name}` : ""}</span>}
        </span>
      </Link>
      {lead.can.accept ? (
        <div className="mt-3">
          <Button variant="primary" className="min-h-11 w-full text-[16px]" icon={<CheckCircle2 className="h-5 w-5" />} loading={accept.pending} onClick={doAccept} disabledReason={online ? null : "Đang mất mạng: chưa thể nhận lead"}>
            Nhận lead
          </Button>
          {conflict ? <p className="mt-1.5 text-sm text-danger" role="alert">{conflict}</p> : null}
        </div>
      ) : null}
    </article>
  );
}
