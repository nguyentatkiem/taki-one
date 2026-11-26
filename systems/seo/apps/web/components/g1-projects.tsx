"use client";
/**
 * S02 Danh mục website (docs/spec/ui/SEO_02.jpg). Danh mục đếm theo website (không cộng property GSC),
 * chuyển dự án tải lại toàn trang (không mang theo dữ liệu dự án cũ), lưu trữ có xác nhận + lý do và
 * xem trước hệ quả; không xoá lịch sử.
 */
import * as React from "react";
import Link from "next/link";
import { Archive, ArrowLeftRight, Building2, FolderOpen, Info, Plus, RotateCcw, Settings, ShieldCheck, Users } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Notice, Select, StatusBadge, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";
import { AUTONOMY_LABEL, CMS_LABEL, ConnBadge, FreshBadge, Line, MODULE_LABEL, PROJECT_STATUS } from "@/components/g1-common";

interface ConnLite { id: string; provider: string; label: string; status: string; mode: string; account_ref: string | null; data_through: string | null; freshness: string; last_sync_at: string | null }
interface SiteView {
  id: string; domain: string; verified: boolean; verification_method: string | null; cms_type: string; default_locale: string; locales: { locale: string; market: string | null; is_default: boolean; currency: string; path_prefix: string }[];
  modules: string[]; status: string; open_issues: number; autonomy_level: string | null; policy_name: string | null; freshness: string; data_through: string | null;
  connections: { gsc: (ConnLite & { property_count: number; properties: { id: string; account_ref: string | null; type: string; status: string }[]; note: string | null }) | null; ga4: ConnLite | null; cms: ConnLite | null; crm: ConnLite | null };
}
export interface ProjectView {
  id: string; name: string; industry: string; description: string | null; brand: string | null; status: string; timezone: string; owner: { id: string; name: string } | null; created_at: string | null; updated_at: string | null;
  archived_at: string | null; archived_reason: string | null; version: number; onboarding: { current_step: number | null; completed: boolean; provisioned: boolean; missing: string[] };
  sites: SiteView[]; open_alerts: number; high_alerts: number; open_issues: number; members_count: number; my_roles: string[]; is_current: boolean; can: { manage: boolean; open: boolean; members: boolean };
}
interface ListData { items: ProjectView[]; brands: { id: string; name: string }[]; summary: { projects: number; sites: number; archived: number; setup: number; markets: string[]; cms: string[] }; can_create: boolean }
interface Detail extends ProjectView { members: { user_id: string; name: string; roles: string[]; scope: string }[] | null; audit: { id: string; actor_name: string | null; action: string; summary: string; occurred_at: string }[] | null }
interface Preview { effects: string[]; project: { version: number } }

type Row = { key: string; project: ProjectView; site: SiteView | null };

const TZ = ["Asia/Ho_Chi_Minh", "Asia/Bangkok", "Asia/Singapore", "Asia/Tokyo", "UTC"];

function initials(s: string) {
  return s.replace(/[^A-Za-zÀ-ỹ0-9 ]/g, " ").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "W";
}

async function switchTo(id: string, to = "/overview") {
  await api.post("/auth/select-project", { project_id: id });
  // Tải lại toàn trang: không mang theo credential hay số liệu của dự án cũ (AC-S02-01).
  window.location.href = to;
}

export function ProjectsScreen() {
  const toast = useToast();
  const { session, reload: reloadSession } = useSession();
  const tenantName = session?.current?.tenant.name ?? "";
  const [f, setF] = useUrlState({ q: "", status: "open", cms: "", market: "", id: "", tab: "overview", sort: "" });
  const state = useApi<ListData>(`/projects${qs({ q: f.q || null, status: f.status, cms: f.cms || null, market: f.market || null })}`);
  const [qInput, setQInput] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => { if (qInput !== f.q) setF({ q: qInput || null, id: null }); }, 350);
    return () => clearTimeout(h);
  }, [qInput, f.q, setF]);
  const items = state.data?.items ?? [];
  const selected = items.find((p) => p.id === f.id) ?? items.find((p) => p.is_current) ?? items[0] ?? null;
  const detail = useApi<Detail>(selected ? `/projects/${selected.id}` : null);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [restoreOpen, setRestoreOpen] = React.useState(false);
  const preview = useApi<Preview>(archiveOpen && selected ? `/projects/${selected.id}/archive-preview` : null);
  const [switching, setSwitching] = React.useState(false);

  const archive = useAction(async (key, reason: string) => {
    if (!selected) return null;
    const r = await api.patch<{ status: string }>(`/projects/${selected.id}`, { expected_version: selected.version, status: "archived", reason }, key);
    toast.push({ tone: "success", title: `Đã lưu trữ ${selected.name}`, detail: "Lịch sử được giữ nguyên; job đang chờ đã huỷ, tự động hoá dự án bị dừng" });
    setArchiveOpen(false);
    if (selected.is_current) {
      const next = items.find((p) => p.id !== selected.id && p.status !== "archived");
      if (next) await switchTo(next.id, "/projects");
      else window.location.reload();
      return r;
    }
    setF({ id: null });
    state.reload();
    reloadSession();
    return r;
  });
  const restore = useAction(async (key, reason: string) => {
    if (!selected) return null;
    const r = await api.patch(`/projects/${selected.id}`, { expected_version: selected.version, status: "active", reason }, key);
    toast.push({ tone: "success", title: `Đã khôi phục ${selected.name}`, detail: "Job đã huỷ không tự chạy lại; kiểm tra kết nối trước khi chạy tiếp" });
    setRestoreOpen(false);
    state.reload();
    reloadSession();
    return r;
  });

  const baseRows: Row[] = items.flatMap((p): Row[] => (p.sites.length ? p.sites.map((s) => ({ key: `${p.id}:${s.id}`, project: p, site: s })) : [{ key: `${p.id}:none`, project: p, site: null }]));
  const sortKey = f.sort.replace(/^-/, "");
  const dir = f.sort.startsWith("-") ? -1 : 1;
  const sortVal = (r: Row): string | number | null => sortKey === "website" ? (r.site?.domain ?? r.project.name) : sortKey === "fresh" ? r.site?.data_through ?? null : sortKey === "issues" ? r.site?.open_issues ?? null : sortKey === "alerts" ? r.project.open_alerts : null;
  const rows = sortKey ? [...baseRows].sort((a, b) => { const va = sortVal(a); const vb = sortVal(b); if (va === null) return 1; if (vb === null) return -1; return va < vb ? -dir : va > vb ? dir : 0; }) : baseRows;

  const columns: Column<Row>[] = [
    {
      key: "website", header: "Website", sticky: true, sortable: true, cell: (r) => (
        <span className="flex min-w-[180px] items-center gap-2.5">
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-bold text-white">{initials(r.site?.domain ?? r.project.name)}</span>
          <span className="min-w-0">
            <span className="block truncate font-semibold text-navy">{r.site?.domain ?? "Chưa có website"}</span>
            <span className="block truncate text-xs text-muted">{r.project.name}</span>
          </span>
        </span>
      )
    },
    { key: "market", header: "Thị trường", cell: (r) => (r.site ? r.site.locales.map((l) => `${l.market ?? l.locale} (${l.locale})`).join(", ") || r.site.default_locale : <span className="text-muted">N/A</span>) },
    { key: "cms", header: "CMS", cell: (r) => (r.site ? CMS_LABEL[r.site.cms_type] ?? r.site.cms_type : "N/A") },
    {
      key: "conn", header: "Nguồn đã nối", cell: (r) => r.site ? (
        <span className="flex flex-wrap gap-1">
          {(["gsc", "ga4", "cms"] as const).map((k) => {
            const c = r.site!.connections[k];
            return <span key={k} className="inline-flex items-center gap-1 text-xs"><span className="font-semibold text-muted">{k === "gsc" ? "GSC" : k === "ga4" ? "GA4" : "CMS"}</span><ConnBadge status={c?.status ?? "not_configured"} /></span>;
          })}
        </span>
      ) : <span className="text-muted">Chưa tạo</span>
    },
    { key: "fresh", header: "Dữ liệu GSC tới", sortable: true, cell: (r) => (r.site ? <FreshBadge freshness={r.site.freshness} through={r.site.data_through} /> : "N/A") },
    { key: "issues", header: "Issue mở", align: "right", hideable: true, sortable: true, cell: (r) => (r.site ? number(r.site.open_issues) : "N/A") },
    { key: "alerts", header: "Cảnh báo", align: "right", hideable: true, sortable: true, cell: (r) => <span className={r.project.high_alerts ? "font-semibold text-danger" : ""}>{number(r.project.open_alerts)}</span> },
    { key: "auto", header: "Mức tự động", hideable: true, cell: (r) => (r.site?.autonomy_level ? AUTONOMY_LABEL[r.site.autonomy_level] ?? r.site.autonomy_level : <span className="text-muted">Chưa có policy</span>) },
    { key: "modules", header: "Module", hideable: true, defaultHidden: true, cell: (r) => (r.site?.modules.map((m) => MODULE_LABEL[m] ?? m).join(", ") || "N/A") },
    { key: "status", header: "Chế độ", cell: (r) => <StatusBadge tone={PROJECT_STATUS[r.project.status]?.tone ?? "neutral"}>{PROJECT_STATUS[r.project.status]?.label ?? r.project.status}</StatusBadge> }
  ];

  const canCreate = state.data?.can_create ?? false;
  const manageReason = !selected ? "Chọn một dự án" : !selected.can.manage ? "Cần quyền quản lý dự án ở dự án này" : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Danh mục website"
        subtitle="Điều hành nhiều website, thương hiệu và thị trường độc lập."
        actions={
          <>
            <span className="hidden items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-text lg:inline-flex"><Info className="h-4 w-4 text-primary" aria-hidden />Chỉ truy cập website thuộc tenant; lưu trữ không xoá lịch sử.</span>
            <Link href="/projects/new" aria-disabled={!canCreate} onClick={(e) => { if (!canCreate) e.preventDefault(); }} tabIndex={-1}>
              <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={canCreate ? null : "Cần quyền quản lý dự án cấp doanh nghiệp"}>Thêm dự án</Button>
            </Link>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Dữ liệu GSC sớm nhất tới ngày" />
      <ApiState state={state}>
        {(d) => (
          <>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {d.items.slice(0, 6).map((p) => (
                <button key={p.id} type="button" onClick={() => setF({ id: p.id })} className={`rounded-lg border bg-surface p-4 text-left shadow-card transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary ${selected?.id === p.id ? "border-primary ring-1 ring-primary" : "border-border"}`} aria-pressed={selected?.id === p.id}>
                  <span className="flex items-start gap-3">
                    <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary text-base font-bold text-white">{initials(p.sites[0]?.domain ?? p.name)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-bold text-navy">{p.sites[0]?.domain ?? p.name}</span>
                      <span className="block truncate text-[13px] text-muted">{p.name} · {p.industry}</span>
                    </span>
                    <StatusBadge tone={PROJECT_STATUS[p.status]?.tone ?? "neutral"}>{PROJECT_STATUS[p.status]?.label ?? p.status}</StatusBadge>
                  </span>
                  <span className="mt-3 grid grid-cols-3 gap-2 border-t border-border pt-3 text-center">
                    <span><span className="block text-lg font-bold text-navy tabular-nums">{p.sites.length}</span><span className="block text-[11px] text-muted">Website</span></span>
                    <span><span className="block text-lg font-bold text-navy tabular-nums">{number(p.open_issues)}</span><span className="block text-[11px] text-muted">Issue mở</span></span>
                    <span><span className="block text-lg font-bold text-navy tabular-nums">{number(p.members_count)}</span><span className="block text-[11px] text-muted">Thành viên</span></span>
                  </span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title="Danh sách website" subtitle={`${d.summary.projects} dự án · ${d.summary.sites} website (đếm theo website, không cộng property GSC)${d.summary.archived ? ` · ${d.summary.archived} đã lưu trữ` : ""}`} className="min-w-0 xl:col-span-2">
                <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="sr-only" htmlFor="g1-q">Tìm website</label>
                  <Input id="g1-q" placeholder="Tìm website, ngành, CMS..." value={qInput} onChange={(e) => setQInput(e.target.value)} />
                  <Select aria-label="Trạng thái dự án" value={f.status} onChange={(e) => setF({ status: e.target.value, id: null })}>
                    <option value="open">Đang dùng (chưa lưu trữ)</option>
                    <option value="active">Đang hoạt động</option>
                    <option value="setup">Đang khởi tạo</option>
                    <option value="paused">Tạm dừng</option>
                    <option value="archived">Đã lưu trữ</option>
                    <option value="all">Tất cả</option>
                  </Select>
                  <Select aria-label="Thị trường" value={f.market} onChange={(e) => setF({ market: e.target.value || null, id: null })}>
                    <option value="">Thị trường: tất cả</option>
                    {d.summary.markets.map((m) => <option key={m} value={m}>{m}</option>)}
                  </Select>
                  <Select aria-label="CMS" value={f.cms} onChange={(e) => setF({ cms: e.target.value || null, id: null })}>
                    <option value="">CMS: tất cả</option>
                    {d.summary.cms.map((c) => <option key={c} value={c}>{CMS_LABEL[c] ?? c}</option>)}
                  </Select>
                </div>
                <DataTable
                  columns={columns}
                  rows={rows}
                  rowKey={(r) => r.key}
                  onRowClick={(r) => setF({ id: r.project.id })}
                  sort={f.sort || undefined}
                  onSortChange={(v) => setF({ sort: v })}
                  selectable
                  selected={selected ? rows.filter((r) => r.project.id === selected.id).map((r) => r.key) : []}
                  onSelectedChange={(ids) => { const last = ids[ids.length - 1]; setF({ id: last ? last.split(":")[0] : null }); }}
                  caption="Danh sách website trong phạm vi được cấp"
                  empty={<EmptyState title="Không có website trong phạm vi lọc" description={f.status === "open" ? "Tạo dự án mới hoặc đổi bộ lọc." : "Đổi bộ lọc trạng thái để xem dự án khác."} action={canCreate ? <Link className="text-sm font-semibold text-primary" href="/projects/new">Khởi tạo dự án</Link> : undefined} />}
                  footer={{ total: rows.length, source: "Danh mục dự án và kết nối của tenant", asOf: state.meta?.data_through ? state.meta.data_through.split("-").reverse().join("/") : null }}
                  mobileCard={(r) => (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{r.site?.domain ?? r.project.name}</span><StatusBadge tone={PROJECT_STATUS[r.project.status]?.tone ?? "neutral"}>{PROJECT_STATUS[r.project.status]?.label}</StatusBadge></div>
                      <p className="text-xs text-muted">{r.project.name} · {r.site ? CMS_LABEL[r.site.cms_type] : "Chưa có website"}</p>
                      {r.site ? <FreshBadge freshness={r.site.freshness} through={r.site.data_through} /> : null}
                    </div>
                  )}
                />
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                  <span className="mr-auto text-sm text-muted">{selected ? `Đã chọn: ${selected.name}` : "Chưa chọn dự án"}</span>
                  <Link href="/projects/new" tabIndex={-1} onClick={(e) => { if (!canCreate) e.preventDefault(); }}><Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={canCreate ? null : "Cần quyền quản lý dự án cấp doanh nghiệp"}>Thêm dự án</Button></Link>
                  {selected?.status === "setup" ? (
                    <Link href={`/projects/new?draft=${selected.id}`}><Button icon={<FolderOpen className="h-4 w-4" />} disabledReason={selected.can.manage ? null : "Cần quyền quản lý dự án"}>Tiếp tục khởi tạo</Button></Link>
                  ) : null}
                  <Button icon={<ArrowLeftRight className="h-4 w-4" />} loading={switching} disabledReason={!selected ? "Chọn một dự án" : selected.status === "archived" ? "Dự án đã lưu trữ: khôi phục trước khi mở" : selected.is_current ? "Đang mở dự án này" : null} onClick={async () => { if (!selected) return; setSwitching(true); try { await switchTo(selected.id); } catch (e) { setSwitching(false); toast.push({ tone: "danger", title: (e as Error).message }); } }}>Chuyển dự án</Button>
                  {selected?.status === "archived" ? (
                    <Button icon={<RotateCcw className="h-4 w-4" />} disabledReason={manageReason} onClick={() => setRestoreOpen(true)}>Khôi phục</Button>
                  ) : (
                    <Button icon={<Archive className="h-4 w-4" />} disabledReason={manageReason} onClick={() => setArchiveOpen(true)}>Lưu trữ</Button>
                  )}
                  <Button icon={<Settings className="h-4 w-4" />} disabledReason={selected ? null : "Chọn một dự án"} onClick={() => setF({ tab: "settings" })}>Mở thiết lập</Button>
                </div>
              </Card>

              <Card title="Thông tin website" className="min-w-0" bodyClassName="p-0">
                {selected ? (
                  <div className="p-5">
                    <div className="mb-3 flex items-center gap-3 rounded-lg bg-primary-soft p-3">
                      <span aria-hidden className="flex h-10 w-10 items-center justify-center rounded-md bg-primary text-sm font-bold text-white">{initials(selected.sites[0]?.domain ?? selected.name)}</span>
                      <span className="min-w-0"><span className="block truncate text-lg font-bold text-navy">{selected.sites[0]?.domain ?? selected.name}</span><span className="block truncate text-xs text-muted">{selected.name}</span></span>
                    </div>
                    <Tabs tabs={[{ key: "overview", label: "Tổng quan" }, { key: "members", label: "Thành viên" }, { key: "settings", label: "Thiết lập" }]} value={(f.tab as "overview" | "members" | "settings") ?? "overview"} onChange={(v) => setF({ tab: v })} />
                    <div className="mt-3">
                      {f.tab === "members" ? <MembersTab detail={detail} /> : f.tab === "settings" ? <SettingsTab project={selected} onSaved={() => { state.reload(); detail.reload(); reloadSession(); }} /> : <OverviewTab project={selected} detail={detail.data} tenant={tenantName} />}
                    </div>
                  </div>
                ) : <div className="p-5"><EmptyState title="Chọn một website để xem thông tin" /></div>}
              </Card>
            </div>
          </>
        )}
      </ApiState>

      <ConfirmDialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        onConfirm={(reason) => archive.run(reason)}
        title={`Lưu trữ dự án ${selected?.name ?? ""}`}
        tone="danger"
        confirmLabel="Lưu trữ dự án"
        requireReason
        loading={archive.pending}
        description={<p>Lưu trữ <strong>không xoá</strong> dữ liệu. Dự án ẩn khỏi danh sách đang dùng và có thể khôi phục. Hệ quả:</p>}
      >
        {preview.loading ? <p className="mt-2 text-sm text-muted">Đang tính hệ quả...</p> : preview.error ? <Notice tone="danger" className="mt-2">{preview.error.message}</Notice> : (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {(preview.data?.effects ?? []).map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
      </ConfirmDialog>
      <ConfirmDialog open={restoreOpen} onClose={() => setRestoreOpen(false)} onConfirm={(reason) => restore.run(reason)} title={`Khôi phục dự án ${selected?.name ?? ""}`} confirmLabel="Khôi phục" tone="warning" requireReason loading={restore.pending} description="Khôi phục mở lại dự án và gỡ freeze do lưu trữ. Job đã huỷ không tự chạy lại; kiểm tra kết nối trước khi đồng bộ." />
    </div>
  );
}

function OverviewTab({ project, detail, tenant }: { project: ProjectView; detail: Detail | null; tenant: string }) {
  const s = project.sites[0];
  return (
    <div>
      <Line label="Sở hữu (tenant)">{tenant}</Line>
      <Line label="Thương hiệu">{project.brand ?? "N/A"}</Line>
      <Line label="Chủ sở hữu">{project.owner?.name ?? "N/A"}</Line>
      <Line label="Vai trò của bạn">{project.my_roles.join(", ")}</Line>
      <Line label="Ngành">{project.industry}</Line>
      {s ? (
        <>
          <Line label="Ngôn ngữ">{s.locales.map((l) => `${l.locale}${l.is_default ? " (mặc định)" : ""}`).join(", ")}</Line>
          <Line label="CMS">{CMS_LABEL[s.cms_type] ?? s.cms_type}</Line>
          <Line label="Xác minh domain">{s.verified ? <StatusBadge tone="success" icon={<ShieldCheck className="h-3.5 w-3.5" />}>Đã xác minh</StatusBadge> : <StatusBadge tone="warning">Chờ xác minh: chỉ demo</StatusBadge>}</Line>
          <Line label="Mức tự động">{s.autonomy_level ? `${AUTONOMY_LABEL[s.autonomy_level]}${s.policy_name ? ` · ${s.policy_name}` : ""}` : "Chưa có policy (chỉ đề xuất)"}</Line>
          <div className="mt-3 space-y-2">
            <p className="text-sm font-semibold text-navy">Nguồn đã nối</p>
            {(["gsc", "ga4", "cms", "crm"] as const).map((k) => {
              const c = s.connections[k];
              return (
                <div key={k} className="rounded-md border border-border p-2.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-navy">{k === "gsc" ? "Search Console" : k === "ga4" ? "GA4" : k === "cms" ? "CMS" : "CRM"}</span><ConnBadge status={c?.status ?? "not_configured"} /></div>
                  {c ? <p className="mt-1 text-xs text-muted">{c.account_ref ?? c.label}{c.data_through ? ` · dữ liệu tới ${c.data_through.split("-").reverse().join("/")}` : ""}{c.mode === "demo" ? " · demo" : ""}</p> : null}
                  {k === "gsc" && s.connections.gsc?.note ? <p className="mt-1 text-xs text-warning">{s.connections.gsc.note}</p> : null}
                </div>
              );
            })}
          </div>
        </>
      ) : <Notice tone="warning" className="mt-3" title="Chưa có website">Dự án đang khởi tạo ở bước {project.onboarding.current_step ?? 1}. Tiếp tục wizard để tạo website.</Notice>}
      {project.status === "archived" ? <Notice tone="info" className="mt-3" title="Đã lưu trữ">{project.archived_reason ?? ""} {project.archived_at ? `(${dateTime(project.archived_at)})` : ""}</Notice> : null}
      {detail?.audit?.length ? (
        <div className="mt-4">
          <p className="mb-2 text-sm font-semibold text-navy">Nhật ký gần đây</p>
          <AuditTimeline items={detail.audit.slice(0, 5).map((a) => ({ at: dateTime(a.occurred_at), title: a.summary, actor: a.actor_name ?? undefined }))} />
        </div>
      ) : null}
    </div>
  );
}

function MembersTab({ detail }: { detail: { data: Detail | null; loading: boolean; error: unknown } }) {
  if (detail.loading || !detail.data) return <p className="text-sm text-muted">Đang tải...</p>;
  if (!detail.data.members) return <Notice tone="info" title="Không có quyền xem thành viên">Cần quyền xem thành viên ở dự án này.</Notice>;
  const m = detail.data.members;
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm text-text"><Users className="h-4 w-4 text-primary" aria-hidden />Thành viên có quyền ({m.length})</p>
      <ul className="divide-y divide-border">
        {m.map((x) => (
          <li key={x.user_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="flex items-center gap-2"><span aria-hidden className="flex h-7 w-7 items-center justify-center rounded-full bg-primary-soft text-[11px] font-bold text-primary">{initials(x.name)}</span><span className="font-medium text-navy">{x.name}</span></span>
            <span className="text-xs text-muted">{x.roles.join(", ")} · {x.scope}</span>
          </li>
        ))}
      </ul>
      <Link href="/policies" className="mt-2 inline-block text-sm font-semibold text-primary">Quản lý quyền ở màn Quản trị</Link>
    </div>
  );
}

function SettingsTab({ project, onSaved }: { project: ProjectView; onSaved: () => void }) {
  const toast = useToast();
  const [v, setV] = React.useState({ name: project.name, industry: project.industry, timezone: project.timezone, description: project.description ?? "" });
  const [err, setErr] = React.useState<Record<string, string>>({});
  React.useEffect(() => setV({ name: project.name, industry: project.industry, timezone: project.timezone, description: project.description ?? "" }), [project.id, project.version, project.name, project.industry, project.timezone, project.description]);
  const save = useAction(async (key) => {
    setErr({});
    try {
      const r = await api.patch(`/projects/${project.id}`, { expected_version: project.version, name: v.name, industry: v.industry, timezone: v.timezone, description: v.description || null }, key);
      toast.push({ tone: "success", title: "Đã lưu thiết lập dự án" });
      onSaved();
      return r;
    } catch (e) {
      setErr((e as { fieldErrors?: Record<string, string> }).fieldErrors ?? {});
      throw e;
    }
  });
  const reason = !project.can.manage ? "Cần quyền quản lý dự án" : project.status === "archived" ? "Dự án đã lưu trữ" : project.status === "setup" ? "Đang khởi tạo: sửa trong wizard" : null;
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save.run(); }}>
      <Field label="Tên dự án" required htmlFor="g1-set-name" error={err.name}><Input id="g1-set-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} disabled={Boolean(reason)} /></Field>
      <Field label="Ngành" required htmlFor="g1-set-ind" error={err.industry}><Input id="g1-set-ind" value={v.industry} onChange={(e) => setV({ ...v, industry: e.target.value })} disabled={Boolean(reason)} /></Field>
      <Field label="Múi giờ" htmlFor="g1-set-tz" hint="Dùng cho lịch đăng và kỳ báo cáo"><Select id="g1-set-tz" value={v.timezone} onChange={(e) => setV({ ...v, timezone: e.target.value })} disabled={Boolean(reason)}>{TZ.map((z) => <option key={z} value={z}>{z}</option>)}</Select></Field>
      <Field label="Mô tả" htmlFor="g1-set-desc"><Textarea id="g1-set-desc" rows={3} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} disabled={Boolean(reason)} /></Field>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">Phiên bản {project.version}: lưu dùng expected_version, không ghi đè thay đổi của người khác.</span>
        <Button type="submit" variant="primary" icon={<Building2 className="h-4 w-4" />} loading={save.pending} disabledReason={reason}>Lưu thiết lập</Button>
      </div>
      <Link href="/connections" className="inline-block text-sm font-semibold text-primary">Kết nối và chất lượng dữ liệu</Link>
    </form>
  );
}
