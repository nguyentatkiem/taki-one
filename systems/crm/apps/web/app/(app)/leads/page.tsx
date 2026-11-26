"use client";
/**
 * M04 Danh sách lead (máy tính) + M34 Mobile danh sách lead (<768px, cùng route).
 * Máy chủ lọc quyền trước khi đếm/tổng kết; bộ lọc lưu trên URL + bộ lọc đã lưu; bảng có chọn cột, sắp xếp, phân trang 50 dòng,
 * tổng kết theo bộ lọc; chọn nhiều dòng luôn xem trước số hợp lệ/không hợp lệ theo quyền từng dòng.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Download, FileUp, Inbox, ListFilter, Save, Shuffle, Sparkles, Trash2, UserPlus, Users, UserX } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Field, Input, Modal, Notice, Select, Tabs, Checkbox, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, PersonLabel, ScoreBadge, SearchBox, StatTile, StatusPill, useStepUp } from "@/components/common";
import { AddLeadModal } from "@/components/g1-lead-form";
import { BulkBar } from "@/components/g1-leads-bulk";
import { LeadsMobile } from "@/components/g1-leads-mobile";
import { ContactCell, LEAD_FILTER_DEFAULTS, LeadSlaCell, SLA_OPTIONS, SOURCE_OPTIONS, STATUS_OPTIONS, WhenText, errorText, readStoredFilters, storeFilters, useLeadReference, type LeadListData, type LeadRow } from "@/components/g1-lead-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";

interface SavedFilter { id: string; page: string; name: string; params: Record<string, string>; shared_team_id: string | null; mine: boolean }

const VIEWS = [
  { key: "all", label: "Tất cả" },
  { key: "mine", label: "Của tôi" },
  { key: "to_accept", label: "Chờ tôi nhận" },
  { key: "queue", label: "Hàng chờ" }
];
const FILTER_KEYS = Object.keys(LEAD_FILTER_DEFAULTS);

export default function LeadsPage() {
  const router = useRouter();
  const toast = useToast();
  const { can, session } = useSession();
  const [f, update] = useUrlState(LEAD_FILTER_DEFAULTS);
  const restored = React.useRef(false);

  // Giữ bộ lọc khi quay lại từ thanh điều hướng (URL không còn tham số): khôi phục lần gần nhất
  React.useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const sp = new URLSearchParams(window.location.search);
    if (FILTER_KEYS.some((k) => sp.has(k))) return;
    const saved = readStoredFilters();
    if (!saved) return;
    const patch: Record<string, string> = {};
    for (const k of FILTER_KEYS) if (saved[k] && saved[k] !== LEAD_FILTER_DEFAULTS[k]) patch[k] = saved[k];
    if (Object.keys(patch).length) update(patch);
  }, [update]);
  React.useEffect(() => {
    if (restored.current) storeFilters(f);
  }, [f]);

  // Ô tìm kiếm: gõ xong mới lọc
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => setSearch(f.q), [f.q]);
  React.useEffect(() => {
    if (search === f.q) return;
    const t = setTimeout(() => update({ q: search.trim() || null }), 350);
    return () => clearTimeout(t);
  }, [search, f.q, update]);

  // Phân trang theo cursor (giữ chồng cursor để quay lại trang trước); đổi bộ lọc về trang đầu
  const filterKey = FILTER_KEYS.map((k) => `${k}=${f[k]}`).join("&");
  const [cursors, setCursors] = React.useState<string[]>([]);
  React.useEffect(() => setCursors([]), [filterKey]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const path = `/leads${qs({ q: f.q, status: f.status, source: f.source, kind: f.kind, owner: f.owner, team: f.team, sla: f.sla, score_min: f.score_min, view: f.view === "all" ? null : f.view, sort: f.sort, cursor, limit: 50 })}`;
  const state = useApi<LeadListData>(path);
  useRealtime(["lead.updated", "lead.assigned", "resync"], () => state.reload());
  const [selected, setSelected] = React.useState<string[]>([]);
  React.useEffect(() => setSelected([]), [path]);

  const [adding, setAdding] = React.useState(false);
  const ref = useLeadReference();
  const salesTeams = (ref.data?.teams ?? []).filter((t) => t.kind === "sales_b2b" || t.kind === "sales_b2c");
  const scope = session?.current?.scope;

  // Bộ lọc đã lưu (cá nhân hoặc dùng chung cho đội)
  const saved = useApi<SavedFilter[]>("/saved-filters?page=leads");
  const [savedId, setSavedId] = React.useState("");
  const [saveOpen, setSaveOpen] = React.useState(false);
  const [delOpen, setDelOpen] = React.useState(false);
  const applySaved = (id: string) => {
    setSavedId(id);
    const s = saved.data?.find((x) => x.id === id);
    if (!s) return;
    const patch: Record<string, string | null> = {};
    for (const k of FILTER_KEYS) patch[k] = s.params[k] && s.params[k] !== LEAD_FILTER_DEFAULTS[k] ? s.params[k] : null;
    update(patch);
  };
  const delSaved = useAction(async (key: string) => api.del(`/saved-filters/${savedId}`, key));
  const clearFilters = () => {
    const patch: Record<string, string | null> = {};
    for (const k of FILTER_KEYS) if (k !== "sort") patch[k] = null;
    update(patch);
    setSavedId("");
    setSearch("");
  };
  const activeCount = FILTER_KEYS.filter((k) => k !== "sort" && f[k] && f[k] !== LEAD_FILTER_DEFAULTS[k]).length;

  // Xuất theo quyền (API của nhóm G7, cần xác thực lại)
  const stepUp = useStepUp();
  const exportFilters = Object.fromEntries(FILTER_KEYS.filter((k) => k !== "sort" && f[k] && f[k] !== LEAD_FILTER_DEFAULTS[k]).map((k) => [k, f[k]]));
  const exp = useAction(async (key: string) => api.post<{ job_id: string }>("/exports", { kind: "leads", filters: exportFilters }, key), { silent: true });
  const runExport = async () => {
    const r = await exp.run();
    if (r) toast.push({ tone: "success", title: "Đã tạo yêu cầu xuất danh sách lead", detail: "Tệp tạo theo quyền tại thời điểm chạy; theo dõi trong Thông báo" });
  };
  React.useEffect(() => {
    const e = exp.error;
    if (!e) return;
    if (e.status === 404) toast.push({ tone: "warning", title: "Chức năng xuất dữ liệu chưa sẵn sàng trên máy chủ", detail: e.requestId ? `Mã yêu cầu ${e.requestId}` : undefined });
    else toast.push({ tone: "danger", title: e.message, detail: e.requestId ? `Mã yêu cầu ${e.requestId}` : undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exp.error]);

  const columns: Column<LeadRow>[] = [
    {
      key: "display_name", header: "Lead / Mã", sortable: true, sticky: true, width: 220,
      cell: (l) => (
        <span className="block min-w-0">
          <Link href={`/leads/${l.id}`} className="block truncate font-semibold text-navy hover:text-primary hover:underline">{l.display_name}</Link>
          <span className="block text-xs text-muted"><span className="font-mono">{l.code}</span>{l.org_name && l.full_name ? ` · ${l.org_name}` : ""}{l.is_test ? " · Bản ghi test" : ""}</span>
        </span>
      )
    },
    { key: "contact", header: "Liên hệ", hideable: true, cell: (l) => <ContactCell phone={l.phone} email={l.email} masked={l.contact_masked} /> },
    { key: "source", header: "Nguồn", hideable: true, cell: (l) => <span className="block text-[13px]"><span className="block">{l.source_label}</span>{l.campaign ? <span className="block text-xs text-muted">{l.campaign.name}</span> : null}</span> },
    { key: "need", header: "Nhu cầu", hideable: true, cell: (l) => <span className="block max-w-[220px] text-[13px]"><span className="block truncate font-medium">{l.product?.name ?? "Chưa chọn sản phẩm"}</span>{l.need ? <span className="block truncate text-xs text-muted" title={l.need}>{l.need}</span> : null}</span> },
    {
      key: "owner", header: "Phụ trách", sortable: true, hideable: true,
      cell: (l) => l.owner ? <PersonLabel member={l.owner} size={26} sub={l.team?.name ?? undefined} /> : <span className="block text-[13px]"><span className="font-semibold text-warning">Hàng chờ</span>{l.duty_member ? <span className="block text-xs text-muted">Người trực: {l.duty_member.display_name}</span> : null}</span>
    },
    { key: "status", header: "Trạng thái", sortable: true, cell: (l) => <span className="block"><StatusPill status={l.status} label={l.status_label} />{l.queue_reason && !l.owner ? <span className="mt-1 block max-w-[220px] truncate text-xs text-muted" title={l.queue_reason}>{l.queue_reason}</span> : null}</span> },
    { key: "sla_due", header: "SLA", sortable: true, hideable: true, cell: (l) => <LeadSlaCell sla={l.sla} /> },
    { key: "score", header: "Điểm", sortable: true, align: "center", cell: (l) => <ScoreBadge score={l.score} /> },
    { key: "received_at", header: "Nhận lúc", sortable: true, hideable: true, cell: (l) => <span className="text-[13px]"><WhenText iso={l.received_at} /></span> },
    { key: "next_action_due_at", header: "Bước tiếp", sortable: true, hideable: true, defaultHidden: true, cell: (l) => l.next_action ? <span className="block max-w-[220px] text-[13px]"><span className="block truncate">{l.next_action}</span><span className="block text-xs text-muted"><WhenText iso={l.next_action_due_at} empty="Chưa có hạn" /></span></span> : <span className="text-xs text-muted">Chưa có bước tiếp</span> }
  ];

  const page = state.page;
  const goNext = () => page?.next_cursor && setCursors((c) => [...c, page.next_cursor!]);
  const goPrev = () => setCursors((c) => c.slice(0, -1));

  return (
    <div>
      {/* ---------------- Máy tính (M04) ---------------- */}
      <div className="hidden md:block">
        <PageHeader
          code="M04"
          title="Danh sách lead"
          subtitle="Theo quyền và phạm vi được cấp"
          actions={
            <>
              {can("lead.import") ? <Button icon={<FileUp className="h-4 w-4" />} onClick={() => router.push("/leads/import")}>Nhập CSV</Button> : null}
              {can("lead.assign") || can("routing.manage") ? <Button icon={<Shuffle className="h-4 w-4" />} onClick={() => router.push("/leads/routing")}>Chia lead</Button> : null}
              {can("lead.read") ? <Button icon={<Sparkles className="h-4 w-4" />} onClick={() => router.push("/leads/scoring")}>Chấm điểm</Button> : null}
              {can("data.export") ? <Button icon={<Download className="h-4 w-4" />} loading={exp.pending} onClick={() => stepUp.ensure(runExport)}>Xuất</Button> : null}
              <Button variant="primary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setAdding(true)} disabledReason={can("lead.create") ? null : "Bạn không có quyền thêm lead"}>Thêm lead</Button>
            </>
          }
        />
        <ApiState state={state} skeletonRows={8}>
          {(d) => (
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label="Lead mới trong kỳ" value={d.summary.new_in_period.value} hint={`Kỳ ${d.summary.period} · không tính bản trùng, bản test`} icon={<UserPlus className="h-5 w-5" />} />
                <StatTile label="Đủ điều kiện" value={d.summary.qualified} hint="Theo bộ lọc hiện tại" tone="good" icon={<Users className="h-5 w-5" />} />
                <StatTile label="Chưa phân công" value={d.summary.unassigned} hint="Ở hàng chờ, có người trực" tone={d.summary.unassigned ? "warn" : "neutral"} icon={<Inbox className="h-5 w-5" />} />
                <StatTile label="Cần bổ sung" value={d.summary.needs_info} hint="Thiếu liên hệ hợp lệ, chưa chia" tone={d.summary.needs_info ? "warn" : "neutral"} icon={<UserX className="h-5 w-5" />} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Button size="sm" variant="ghost" icon={<AlertTriangle className="h-4 w-4 text-danger" />} onClick={() => update({ sla: "breached" })}>Quá hạn SLA: {d.summary.sla_breached}</Button>
                {can("lead.accept") ? <Button size="sm" variant="ghost" onClick={() => update({ view: "to_accept" })}>Chờ tôi nhận: {d.summary.to_accept_mine}</Button> : null}
                <span className="text-xs text-muted">{d.summary.new_in_period.definition}</span>
              </div>

              <Card title="Danh sách lead" subtitle={`${page?.total ?? d.summary.total} lead trong phạm vi lọc`}>
                <Tabs className="mb-4" value={VIEWS.some((v) => v.key === f.view) ? f.view : "all"} onChange={(v) => update({ view: v === "all" ? null : v })} tabs={VIEWS.map((v) => ({ key: v.key, label: v.label }))} />
                <div className="mb-3 grid gap-2 md:grid-cols-2 xl:grid-cols-4">
                  <SearchBox value={search} onChange={setSearch} placeholder="Tìm tên, mã, email, điện thoại (có hoặc không dấu)…" label="Tìm lead" />
                  <Select aria-label="Lọc trạng thái" value={f.status} onChange={(e) => update({ status: e.target.value || null })}>
                    <option value="">Tất cả trạng thái</option>
                    {STATUS_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </Select>
                  <Select aria-label="Lọc nguồn" value={f.source} onChange={(e) => update({ source: e.target.value || null })}>
                    <option value="">Tất cả nguồn</option>
                    {SOURCE_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </Select>
                  <Select aria-label="Lọc SLA" value={f.sla} onChange={(e) => update({ sla: e.target.value || null })}>
                    <option value="">SLA: tất cả</option>
                    {SLA_OPTIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </Select>
                  <Select aria-label="Lọc người phụ trách" value={f.owner} onChange={(e) => update({ owner: e.target.value || null })}>
                    <option value="">Mọi người phụ trách</option>
                    <option value="me">Của tôi</option>
                    <option value="unassigned">Chưa phân công</option>
                  </Select>
                  {scope === "tenant" || scope === "team" ? (
                    <Select aria-label="Lọc đội" value={f.team} onChange={(e) => update({ team: e.target.value || null })}>
                      <option value="">Mọi đội</option>
                      {salesTeams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </Select>
                  ) : null}
                  <Select aria-label="Lọc loại lead" value={f.kind} onChange={(e) => update({ kind: e.target.value || null })}>
                    <option value="">Khách cá nhân và doanh nghiệp</option>
                    <option value="b2c">Khách cá nhân</option>
                    <option value="b2b">Khách doanh nghiệp</option>
                  </Select>
                  <Select aria-label="Lọc điểm" value={f.score_min} onChange={(e) => update({ score_min: e.target.value || null })}>
                    <option value="">Mọi mức điểm</option>
                    <option value="40">Từ trung bình trở lên</option>
                    <option value="70">Ưu tiên cao</option>
                  </Select>
                </div>
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <ListFilter className="h-4 w-4 text-muted" aria-hidden />
                  <Select aria-label="Bộ lọc đã lưu" className="max-w-[260px]" value={savedId} onChange={(e) => applySaved(e.target.value)}>
                    <option value="">{saved.data?.length ? "Bộ lọc đã lưu" : "Chưa có bộ lọc đã lưu"}</option>
                    {(saved.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.mine ? "" : " (dùng chung)"}</option>)}
                  </Select>
                  <Button size="sm" icon={<Save className="h-4 w-4" />} onClick={() => setSaveOpen(true)} disabledReason={activeCount ? null : "Chọn ít nhất một bộ lọc để lưu"}>Lưu bộ lọc</Button>
                  {savedId && saved.data?.find((s) => s.id === savedId)?.mine ? <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => setDelOpen(true)}>Xoá bộ lọc đã lưu</Button> : null}
                  <Button size="sm" variant="ghost" onClick={clearFilters} disabledReason={activeCount ? null : "Chưa áp dụng bộ lọc nào"}>Xoá bộ lọc{activeCount ? ` (${activeCount})` : ""}</Button>
                </div>
                <BulkBar selectedIds={selected} onClear={() => setSelected([])} onDone={() => state.reload()} />
                <DataTable
                  caption="Danh sách lead trong phạm vi của bạn"
                  columns={columns}
                  rows={d.items}
                  rowKey={(l) => l.id}
                  sort={d.sort}
                  onSortChange={(s) => update({ sort: s === LEAD_FILTER_DEFAULTS.sort ? null : s })}
                  selectable
                  selected={selected}
                  onSelectedChange={setSelected}
                  isRowSelectable={(l) => l.can.edit || l.can.accept || l.can.assign}
                  loading={state.loading}
                  empty={<EmptyHint title="Không có lead trong phạm vi lọc" description={activeCount ? "Thử xoá bớt bộ lọc" : "Lead được giao hoặc chia sẻ cho bạn sẽ hiện ở đây"} action={activeCount ? <Button size="sm" onClick={clearFilters}>Xoá bộ lọc</Button> : undefined} />}
                  footer={{ total: page?.total ?? null, nextCursor: page?.next_cursor ?? null, onNext: goNext, onPrev: goPrev, hasPrev: cursors.length > 0, source: "CRM, chỉ bản ghi bạn được xem", asOf: state.meta?.as_of ? dateTime(state.meta.as_of) : null }}
                />
                <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
              </Card>
            </div>
          )}
        </ApiState>
      </div>

      {/* ---------------- Điện thoại (M34) ---------------- */}
      <LeadsMobile
        data={state.data}
        meta={state.meta}
        page={state.page}
        loading={state.loading}
        error={state.error ? errorText(state.error) : null}
        filters={f}
        update={update}
        search={search}
        onSearch={setSearch}
        onReload={state.reload}
        onAdd={() => setAdding(true)}
        onNext={goNext}
        onPrev={goPrev}
        hasPrev={cursors.length > 0}
      />

      <AddLeadModal open={adding} onClose={() => setAdding(false)} onCreated={(c) => { setAdding(false); state.reload(); router.push(`/leads/${c.id}`); }} />
      <SaveFilterDialog open={saveOpen} onClose={() => setSaveOpen(false)} params={Object.fromEntries(FILTER_KEYS.filter((k) => f[k] && f[k] !== LEAD_FILTER_DEFAULTS[k]).map((k) => [k, f[k]]))} ledTeamIds={session?.current?.led_team_ids ?? []} onSaved={(id) => { saved.reload(); setSavedId(id); }} />
      <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} title="Xoá bộ lọc đã lưu" description="Bộ lọc sẽ bị xoá khỏi danh sách của bạn. Dữ liệu lead không bị ảnh hưởng." confirmLabel="Xoá" tone="danger" loading={delSaved.pending}
        onConfirm={async () => { const r = await delSaved.run(); if (r) { setDelOpen(false); setSavedId(""); saved.reload(); } }} />
      {stepUp.dialog}
    </div>
  );
}

function SaveFilterDialog({ open, onClose, params, ledTeamIds, onSaved }: { open: boolean; onClose: () => void; params: Record<string, string>; ledTeamIds: string[]; onSaved: (id: string) => void }) {
  const [name, setName] = React.useState("");
  const [share, setShare] = React.useState(false);
  React.useEffect(() => {
    if (open) { setName(""); setShare(false); }
  }, [open]);
  const save = useAction(async (key: string) => api.post<{ id: string }>("/saved-filters", { page: "leads", name: name.trim(), params, share_with_team_id: share ? ledTeamIds[0] ?? null : null }, key));
  return (
    <Modal open={open} onClose={onClose} title="Lưu bộ lọc" size="sm"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={name.trim() ? null : "Nhập tên bộ lọc"} onClick={async () => { const r = await save.run(); if (r) { onSaved(r.data.id); onClose(); } }}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Tên bộ lọc" htmlFor="g1-sf-name" required>
          <Input id="g1-sf-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </Field>
        {ledTeamIds.length ? <Checkbox label="Dùng chung cho đội tôi phụ trách" checked={share} onChange={setShare} /> : null}
        <Notice tone="info">Bộ lọc chỉ lưu điều kiện tìm kiếm; mỗi người mở bộ lọc vẫn chỉ thấy lead trong phạm vi quyền của mình.</Notice>
      </div>
    </Modal>
  );
}
