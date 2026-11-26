"use client";
/**
 * Nhóm G: S20 Quản trị và nhật ký (/settings, UI_20) và S22 Thiết lập doanh nghiệp lần đầu (/onboarding, UI_22).
 * Mọi số liệu lấy từ API; quyền ở UI chỉ để khoá nút (server luôn kiểm tra lại).
 */
import * as React from "react";
import Link from "next/link";
import {
  Activity, ArrowRight, Ban, Building, Check, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, Clock3, Database, Download, Eye, FileClock,
  GitBranch, KeyRound, Layers, Lock, LogIn, Mail, MapPin, Phone, RefreshCw, Rocket, Search, Settings, ShieldCheck, SkipForward, Target, Timer, UserCog,
  UserMinus, UserPlus, Users, BrainCircuit, ListChecks, Info
} from "lucide-react";
import {
  Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, MetricCard, Modal, Notice, ProgressBar, Select, StatusBadge, Tabs, Toggle, cn, useToast,
  type Column, type Tone
} from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApiError, api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

// ===========================================================================
// Kiểu dữ liệu từ API
// ===========================================================================

interface Summary {
  members: { total: number; active: number; invited: number; revoked: number; added_30d: number; roles_in_use: number } | null;
  roles_defined: number;
  permissions_total: number;
  audit: { last_30d: number; prev_30d: number; change: number | null } | null;
  can: { member_manage: boolean; audit_read: boolean; audit_export: boolean; member_read: boolean; pii_export: boolean };
}

export interface MemberItem {
  id: string; user_id: string; name: string; email: string; roles: { key: string; label: string }[];
  scope: { brand_ids: string[] | null; account_ids: string[] | null; label: string };
  status: "active" | "invited" | "revoked"; status_label: string; last_login_at: string | null; invited_by_name: string | null;
  created_at: string; updated_at: string; version: number; is_self: boolean; edit_reason: string | null;
}
interface RoleOption { key: string; label: string; grantable: boolean; beyond_my_permissions: boolean; missing_permissions: string[]; budget_beyond: string[] }
interface MembersData {
  items: MemberItem[]; roles: RoleOption[]; brands: { id: string; name: string; parent_brand_id: string | null }[];
  accounts: { id: string; name: string; provider: string; brand_id: string }[]; can_manage: boolean; can_grant_any: boolean; invite_domain: string | null; my_scope_limited: boolean;
}
interface RoleGroupLevel { key: string; level: "none" | "read" | "partial" | "full"; granted: string[] }
interface RoleDef { key: string; label: string; label_en: string; description: string; permissions: string[]; member_count: number; budget_authority: boolean; budget_permissions: string[]; groups: RoleGroupLevel[]; grantable_by_me: boolean; missing_for_me: string[] }
interface RolesData { roles: RoleDef[]; groups: { key: string; label: string; permissions: { key: string; label: string; kind: "read" | "write"; budget: boolean }[] }[]; permissions_total: number; my_roles: string[]; notes: string[] }
export interface AuditItem {
  id: string; occurred_at: string; actor: string; actor_name: string; actor_kind: "human" | "system"; action: string; action_label: string; category: string;
  object_type: string; object_id: string; summary: string; correlation_id: string; request_id: string | null; before_hash: string | null; after_hash: string | null;
}
interface AuditData {
  items: AuditItem[]; immutable: boolean; immutable_note: string;
  facets: { actions: { key: string; label: string; count: number }[]; actors: { key: string; label: string; count: number }[]; roles: { key: string; label: string }[] };
  can_export: boolean; export_redacts_pii: boolean;
}
interface TraceStage { key: string; label: string; found: boolean; link_reason?: string | null; href: string | null; items: { id: string; title: string; detail: string; at: string | null }[]; metrics?: { metric_key: string; target: string; unit: string; basis: string }[]; events: AuditItem[] }
interface TraceData { correlation_id: string; complete: boolean; missing: string[]; stages: TraceStage[]; events: AuditItem[] }
interface SecurityData {
  four_eyes: boolean; four_eyes_note: string;
  retention: { raw_retention_days: number; audit_retention_months: number; is_default: boolean; defaults: { raw_retention_days: number; audit_retention_months: number }; options: { raw_retention_days: number[]; audit_retention_months: number[] }; min_audit_months: number; purge_job: { available: boolean; reason: string }; updated_at: string | null };
  session: { max_hours: number; editable: boolean; reason: string };
  sessions: { handle: string; user_id: string; name: string; email: string; created_at: string; expires_at: string; is_current: boolean }[];
  policy: { policy_version: number; autonomy: string; approved_at: string | null } | null;
  version: number; tenant_version: number; can_edit: boolean; edit_reason: string | null; can_disable_four_eyes: boolean; disable_four_eyes_reason: string | null;
}

const SETTINGS_TABS = ["members", "roles", "audit", "security"] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number];

const STATUS_TONE: Record<string, Tone> = { active: "success", invited: "pending", revoked: "neutral" };
const LEVEL: Record<RoleGroupLevel["level"], { label: string; tone: Tone }> = {
  full: { label: "Có quyền", tone: "success" },
  partial: { label: "Một phần", tone: "warning" },
  read: { label: "Chỉ xem", tone: "info" },
  none: { label: "Không có", tone: "neutral" }
};
const GROUP_ICON: Record<string, React.ReactNode> = {
  system: <Settings className="h-4 w-4" aria-hidden />,
  members: <Users className="h-4 w-4" aria-hidden />,
  data: <Database className="h-4 w-4" aria-hidden />,
  campaign: <Layers className="h-4 w-4" aria-hidden />,
  content: <BrainCircuit className="h-4 w-4" aria-hidden />,
  audit: <FileClock className="h-4 w-4" aria-hidden />
};
const AUTONOMY_LABEL: Record<string, string> = { observation: "Quan sát", recommend: "Đề xuất", bounded: "Tự động trong hạn mức", portfolio: "Tự động danh mục" };

function initials(name: string) {
  return name.split(" ").filter(Boolean).map((p) => p[0]).slice(-2).join("").toUpperCase();
}

function errText(e: unknown) {
  return e instanceof ApiError ? e.message : "Có lỗi xảy ra";
}

function eventTone(a: string): Tone {
  if (a.includes("revoked") || a.includes("rejected") || a.includes("failed")) return "danger";
  if (a.includes("unknown") || a.includes("partial") || a.includes("four_eyes")) return "warning";
  if (a.includes("verified") || a.includes("granted") || a.includes("invited") || a.includes("completed") || a.includes("approved")) return "success";
  return "info";
}

function EventIcon({ item }: { item: AuditItem }) {
  const tone = eventTone(item.action);
  const cls = tone === "danger" ? "bg-danger-soft text-danger" : tone === "warning" ? "bg-warning-soft text-warning" : tone === "success" ? "bg-success-soft text-success" : "bg-primary-soft text-primary";
  const Ico = item.category === "membership" ? (item.action === "membership.revoked" ? UserMinus : item.action === "membership.invited" ? UserPlus : UserCog)
    : item.category === "session" ? LogIn : item.category === "settings" ? Settings : item.category === "audit" ? Download : item.category === "approval" ? ShieldCheck
    : item.category === "action" ? Activity : item.category === "goal_plan" ? Target : item.category === "onboarding" ? ListChecks : FileClock;
  return (
    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full", cls)} aria-hidden>
      <Ico className="h-4.5 w-4.5" />
    </span>
  );
}

/** Tải CSV nhật ký (GET có cookie phiên). Server kiểm quyền audit.export và tự ghi nhật ký cho việc xuất. */
async function downloadAuditCsv(params: Record<string, string | number | null | undefined>) {
  const res = await fetch(`/api/v1/audit-events/export${qs(params)}`, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.status === 401 && typeof window !== "undefined") window.location.href = `/login?return_to=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    throw new ApiError(res.status, body, res.headers.get("x-request-id"));
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "nhat-ky.csv";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { rows: Number(res.headers.get("x-export-rows") ?? 0), redacted: res.headers.get("x-pii-redacted") === "true", truncated: res.headers.get("x-export-truncated") === "true" };
}

// ===========================================================================
// S20 Quản trị và nhật ký
// ===========================================================================

const AUDIT_DEFAULTS = { aq: "", areq: "", acorr: "", aaction: "", aactor: "", arole: "", adays: "30" };

export function SettingsScreen() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ tab: "members", mq: "", mrole: "", mstatus: "", msort: "", cmp: "tenant_admin,auditor", trace: "", ...AUDIT_DEFAULTS });
  const tab: SettingsTab = (SETTINGS_TABS as readonly string[]).includes(f.tab) ? (f.tab as SettingsTab) : "members";
  const summary = useApi<Summary>("/settings/summary");
  const [exporting, setExporting] = React.useState(false);
  const canExport = can("audit.export");

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const r = await downloadAuditCsv({ q: f.aq, request_id: f.areq, correlation_id: f.acorr, action: f.aaction, actor: f.aactor, role: f.arole, days: f.adays === "all" ? null : f.adays });
      toast.push({ tone: "success", title: `Đã xuất ${number(r.rows)} dòng nhật ký`, detail: `${r.redacted ? "Email và số điện thoại đã được che vì bạn không có quyền xuất dữ liệu cá nhân. " : ""}${r.truncated ? "Đã cắt ở 10.000 dòng, hãy thu hẹp bộ lọc. " : ""}Việc xuất đã được ghi vào nhật ký.` });
    } catch (e) {
      toast.push({ tone: "danger", title: "Không xuất được nhật ký", detail: errText(e) });
    } finally {
      setExporting(false);
    }
  };

  const s = summary.data;
  return (
    <>
      <PageHeader
        title="Quản trị và nhật ký"
        subtitle="Quản lý thành viên, phân quyền, nhật ký hoạt động và bảo mật hệ thống."
        actions={
          <>
            {can("org.read") ? (
              <Link href="/onboarding" className="inline-flex h-10 items-center gap-2 rounded-md border border-transparent px-3 text-sm font-semibold text-primary hover:bg-subtle">
                <Rocket className="h-4 w-4" aria-hidden /> Thiết lập lần đầu
              </Link>
            ) : null}
            <Button icon={<Settings className="h-4 w-4" />} onClick={() => setF({ tab: "security" })} disabledReason={can("member.read") || can("audit.read") ? null : "Bạn không có quyền xem cấu hình bảo mật"}>
              Cấu hình lưu trữ
            </Button>
            <Button variant="primary" icon={<Download className="h-4 w-4" />} loading={exporting} onClick={exportCsv} disabledReason={canExport ? null : "Cần quyền xuất nhật ký (audit.export)"}>
              Xuất nhật ký
            </Button>
          </>
        }
      />
      <Tabs<SettingsTab>
        className="mb-4"
        value={tab}
        onChange={(v) => setF({ tab: v })}
        tabs={[
          { key: "members", label: <span className="inline-flex items-center gap-2"><Users className="h-4 w-4" aria-hidden />Thành viên</span> },
          { key: "roles", label: <span className="inline-flex items-center gap-2"><ShieldCheck className="h-4 w-4" aria-hidden />Phân quyền</span> },
          { key: "audit", label: <span className="inline-flex items-center gap-2"><Clock3 className="h-4 w-4" aria-hidden />Nhật ký</span> },
          { key: "security", label: <span className="inline-flex items-center gap-2"><Lock className="h-4 w-4" aria-hidden />Bảo mật</span> }
        ]}
      />
      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Tổng thành viên" icon={<Users className="h-6 w-6" />} value={s?.members ? number(s.members.total) : s ? "Không có quyền xem" : "..."} footnote={s?.members ? <p className="mt-1 text-[13px] text-muted">{s.members.added_30d ? `+${s.members.added_30d} trong 30 ngày qua` : "Không có thành viên mới trong 30 ngày"}{s.members.revoked ? ` · ${s.members.revoked} đã thu hồi` : ""}</p> : null} />
        <MetricCard label="Vai trò đang dùng" icon={<ShieldCheck className="h-6 w-6" />} value={s?.members ? number(s.members.roles_in_use) : s ? "Không có quyền xem" : "..."} footnote={s ? <p className="mt-1 text-[13px] text-muted">trên {s.roles_defined} vai trò hệ thống</p> : null} />
        <MetricCard label="Quyền hệ thống" icon={<KeyRound className="h-6 w-6" />} value={s ? number(s.permissions_total) : "..."} footnote={<p className="mt-1 text-[13px] text-muted">Định nghĩa trong mã, không sửa từ giao diện</p>} />
        <MetricCard label="Sự kiện nhật ký (30 ngày)" icon={<FileClock className="h-6 w-6" />} value={s?.audit ? number(s.audit.last_30d) : s ? "Không có quyền xem" : "..."} change={s?.audit ? s.audit.change : undefined} changeLabel="so với 30 ngày trước" />
      </div>
      {summary.error && summary.error.status !== 403 ? <Notice tone="warning" className="mb-3" title="Không tải được thẻ tóm tắt">{summary.error.message}</Notice> : null}
      {tab === "members" ? <MembersTab f={f} setF={setF} onSummaryChange={summary.reload} /> : null}
      {tab === "roles" ? <RolesTab compare={f.cmp} setCompare={(v) => setF({ cmp: v })} /> : null}
      {tab === "audit" ? <AuditTab f={f} setF={setF} onExport={exportCsv} exporting={exporting} /> : null}
      {tab === "security" ? <SecurityTab /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Tab Thành viên
// ---------------------------------------------------------------------------

type SetF = (patch: Record<string, string | null>) => void;

function MembersTab({ f, setF, onSummaryChange }: { f: Record<string, string>; setF: SetF; onSummaryChange: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const [search, setSearch] = React.useState(f.mq);
  React.useEffect(() => {
    const t = setTimeout(() => {
      if (search !== f.mq) setF({ mq: search });
    }, 300);
    return () => clearTimeout(t);
  }, [search, f.mq, setF]);
  const state = useApi<MembersData>(`/memberships${qs({ q: f.mq, role: f.mrole, status: f.mstatus, sort: f.msort, limit: 200 })}`);
  const [selected, setSelected] = React.useState<string[]>([]);
  React.useEffect(() => setSelected([]), [f.mq, f.mrole, f.mstatus]);
  const [invite, setInvite] = React.useState(false);
  const [editing, setEditing] = React.useState<MemberItem | null>(null);
  const [revoking, setRevoking] = React.useState<MemberItem | null>(null);

  const revoke = useAction(async (key: string, m: MemberItem, reason: string) => (await api.patch<{ sessions_revoked: number }>(`/memberships/${m.id}`, { status: "revoked", reason, version: m.version }, key)).data);

  const d = state.data;
  const sel = d?.items.filter((m) => selected.includes(m.id)) ?? [];
  const one = sel.length === 1 ? sel[0] : null;
  const canManage = Boolean(d?.can_manage);
  const assignReason = !canManage ? "Bạn không có quyền quản lý thành viên" : !one ? "Chọn đúng một thành viên trong bảng" : one.edit_reason;
  const revokeReason = assignReason ?? (one && one.status === "revoked" ? "Thành viên này đã bị thu hồi quyền" : null);
  const refresh = () => {
    state.reload();
    onSummaryChange();
  };

  const cols: Column<MemberItem>[] = [
    { key: "name", header: "Thành viên", sortable: true, sticky: true, cell: (m) => (
      <div className="flex min-w-[180px] items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-white" aria-hidden>{initials(m.name)}</span>
        <div className="min-w-0">
          <p className="truncate font-semibold text-navy">{m.name}{m.is_self ? <span className="ml-1 text-xs font-normal text-muted">(bạn)</span> : null}</p>
          {m.invited_by_name ? <p className="truncate text-xs text-muted">Mời bởi {m.invited_by_name}</p> : null}
        </div>
      </div>
    ) },
    { key: "email", header: "Email", sortable: true, cell: (m) => <span className="text-[13px]">{m.email}</span> },
    { key: "roles", header: "Vai trò", cell: (m) => <div className="flex max-w-[220px] flex-wrap gap-1">{m.roles.map((r) => <span key={r.key} className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">{r.label}</span>)}</div> },
    { key: "scope", header: "Phạm vi", hideable: true, cell: (m) => <span className={cn("text-xs", m.scope.brand_ids || m.scope.account_ids ? "font-semibold text-warning" : "text-muted")}>{m.scope.label}</span> },
    { key: "status", header: "Trạng thái", sortable: true, cell: (m) => <StatusBadge tone={STATUS_TONE[m.status] ?? "neutral"}>{m.status_label}</StatusBadge> },
    { key: "last_login_at", header: "Lần đăng nhập cuối", sortable: true, hideable: true, cell: (m) => <span className="whitespace-nowrap text-xs">{m.last_login_at ? dateTime(m.last_login_at) : "Chưa đăng nhập"}</span> },
    { key: "actions", header: <span className="sr-only">Thao tác</span>, cell: (m) => (
      <span onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" icon={<UserCog className="h-4 w-4" />} aria-label={`Sửa quyền ${m.name}`} disabledReason={m.edit_reason} onClick={() => setEditing(m)}>Sửa</Button>
      </span>
    ) }
  ];

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
      <div className="min-w-0 xl:col-span-2">
        <Card
          title={`Danh sách thành viên${d ? ` (${d.items.length})` : ""}`}
          icon={<Users className="h-5 w-5" />}
          actions={
            <>
              <Button size="sm" variant="primary" icon={<UserPlus className="h-4 w-4" />} disabledReason={canManage ? null : "Bạn không có quyền mời thành viên"} onClick={() => setInvite(true)}>Mời người dùng</Button>
              <Button size="sm" icon={<KeyRound className="h-4 w-4" />} disabledReason={assignReason} onClick={() => one && setEditing(one)}>Gán quyền</Button>
              <Button size="sm" icon={<Ban className="h-4 w-4" />} disabledReason={revokeReason} onClick={() => one && setRevoking(one)}>Thu hồi quyền</Button>
            </>
          }
        >
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <div className="relative min-w-[220px] flex-1">
              <label htmlFor="m-search" className="sr-only">Tìm theo email, tên, vai trò</label>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input id="m-search" className="pl-9" placeholder="Tìm theo email, tên, vai trò..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Field label="Vai trò" htmlFor="m-role" className="w-44">
              <Select id="m-role" value={f.mrole} onChange={(e) => setF({ mrole: e.target.value })}>
                <option value="">Tất cả</option>
                {d?.roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </Select>
            </Field>
            <Field label="Trạng thái" htmlFor="m-status" className="w-40">
              <Select id="m-status" value={f.mstatus} onChange={(e) => setF({ mstatus: e.target.value })}>
                <option value="">Tất cả</option>
                <option value="active">Đang hoạt động</option>
                <option value="invited">Đã mời</option>
                <option value="revoked">Đã thu hồi</option>
              </Select>
            </Field>
          </div>
          <MetaBar meta={state.meta} onRefresh={state.reload} label="Danh sách thành viên" />
          <div className="mt-3">
            <ApiState state={state}>
              {(data) => (
                <DataTable
                  caption="Danh sách thành viên"
                  columns={cols}
                  rows={data.items}
                  rowKey={(m) => m.id}
                  selectable={data.can_manage}
                  selected={selected}
                  onSelectedChange={setSelected}
                  isRowSelectable={(m) => !m.edit_reason}
                  sort={f.msort}
                  onSortChange={(v) => setF({ msort: v })}
                  dense
                  footer={{ total: data.items.length, source: "Thành viên doanh nghiệp (đọc lại mỗi request)", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                  empty={<EmptyState title="Không có thành viên khớp bộ lọc" description="Đổi bộ lọc hoặc mời thêm người dùng." action={data.can_manage ? <Button size="sm" variant="primary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setInvite(true)}>Mời người dùng</Button> : undefined} />}
                  mobileCard={(m) => (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2"><p className="font-semibold text-navy">{m.name}</p><StatusBadge tone={STATUS_TONE[m.status] ?? "neutral"}>{m.status_label}</StatusBadge></div>
                      <p className="break-all text-xs text-muted">{m.email}</p>
                      <div className="flex flex-wrap gap-1">{m.roles.map((r) => <span key={r.key} className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">{r.label}</span>)}</div>
                      <p className="text-xs text-muted">{m.scope.label}</p>
                      <Button size="sm" variant="ghost" icon={<UserCog className="h-4 w-4" />} disabledReason={m.edit_reason} onClick={() => setEditing(m)}>Sửa quyền</Button>
                    </div>
                  )}
                />
              )}
            </ApiState>
          </div>
          {d && !d.can_manage ? <Notice tone="info" className="mt-3" title="Chế độ chỉ xem">Bạn xem được danh sách nhưng không có quyền mời, gán hay thu hồi quyền.</Notice> : null}
        </Card>
      </div>
      <div className="min-w-0 space-y-4">
        {can("audit.read") ? <ActivityPanel onOpenAudit={(patch) => setF({ tab: "audit", ...patch })} /> : <Notice tone="info" title="Nhật ký hoạt động">Bạn không có quyền xem nhật ký.</Notice>}
      </div>
      {d ? <InviteModal open={invite} onClose={() => setInvite(false)} data={d} onDone={() => { setInvite(false); refresh(); }} /> : null}
      {d && editing ? <EditMemberDrawer member={editing} data={d} onClose={() => setEditing(null)} onDone={() => { setEditing(null); setSelected([]); refresh(); }} /> : null}
      <ConfirmDialog
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        tone="danger"
        requireReason
        loading={revoke.pending}
        title="Thu hồi quyền thành viên"
        confirmLabel="Thu hồi quyền"
        description={revoking ? (
          <div className="space-y-2">
            <p>Thu hồi toàn bộ quyền của <b>{revoking.name}</b> ({revoking.email}) tại doanh nghiệp này.</p>
            <ul className="list-disc space-y-1 pl-5 text-[13px] text-muted">
              <li>Mọi phiên đăng nhập của người này tại doanh nghiệp bị vô hiệu ngay.</li>
              <li>Tab đang mở không thể tiếp tục duyệt hay thao tác: server kiểm tra lại quyền ở mỗi request.</li>
              <li>Thao tác được ghi vào nhật ký bất biến kèm lý do.</li>
            </ul>
          </div>
        ) : null}
        onConfirm={async (reason) => {
          if (!revoking) return;
          const r = await revoke.run(revoking, reason);
          if (r) {
            toast.push({ tone: "success", title: `Đã thu hồi quyền của ${revoking.name}`, detail: `${r.sessions_revoked} phiên đăng nhập bị vô hiệu.` });
            setRevoking(null);
            setSelected([]);
            refresh();
          } else if (revoke.error) toast.push({ tone: "danger", title: "Không thu hồi được", detail: revoke.error.message });
        }}
      />
    </div>
  );
}

function ActivityPanel({ onOpenAudit }: { onOpenAudit: (patch: Record<string, string>) => void }) {
  const state = useApi<AuditData>("/audit-events?limit=5");
  const [req, setReq] = React.useState("");
  return (
    <Card title="Nhật ký hoạt động" icon={<Clock3 className="h-5 w-5" />} actions={<StatusBadge tone="info" icon={<Lock className="h-3.5 w-3.5" aria-hidden />}>Bất biến</StatusBadge>}>
      <form className="relative mb-3" onSubmit={(e) => { e.preventDefault(); if (req.trim()) onOpenAudit({ areq: req.trim(), adays: "all" }); }}>
        <label htmlFor="act-req" className="sr-only">Tìm theo Request ID</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input id="act-req" className="pl-9" placeholder="Tìm theo Request ID rồi nhấn Enter" value={req} onChange={(e) => setReq(e.target.value)} />
      </form>
      <ApiState state={state} skeletonRows={4}>
        {(d) => d.items.length ? (
          <ol className="space-y-3">
            {d.items.map((e) => (
              <li key={e.id} className="flex gap-3">
                <EventIcon item={e} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <p className="text-sm font-semibold text-navy">{e.action_label}</p>
                    <span className="text-xs text-muted">{dateTime(e.occurred_at)}</span>
                  </div>
                  <p className="line-clamp-2 text-[13px] text-text">{e.summary}</p>
                  <p className="text-xs text-muted">Bởi: {e.actor_name}{e.request_id ? <> · Request ID: <button type="button" className="font-mono text-primary hover:underline" onClick={() => onOpenAudit({ areq: e.request_id!, adays: "all" })}>{e.request_id}</button></> : null}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : <EmptyState title="Chưa có sự kiện" />}
      </ApiState>
      <button type="button" onClick={() => onOpenAudit({})} className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
        Xem toàn bộ nhật ký <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
    </Card>
  );
}

function ScopeEditor({ data, value, onChange, idPrefix }: { data: MembersData; value: { mode: "all" | "limited"; brand_ids: string[]; account_ids: string[] }; onChange: (v: { mode: "all" | "limited"; brand_ids: string[]; account_ids: string[] }) => void; idPrefix: string }) {
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-semibold text-navy">Phạm vi thương hiệu và tài khoản</legend>
      <p className="text-xs text-muted">Phạm vi độc lập với vai trò: vai trò quyết định được làm gì, phạm vi quyết định làm ở đâu.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="radio" name={`${idPrefix}-scope`} checked={value.mode === "all"} disabled={data.my_scope_limited} onChange={() => onChange({ mode: "all", brand_ids: [], account_ids: [] })} className="h-4 w-4 accent-[var(--color-primary)]" />
        Toàn doanh nghiệp{data.my_scope_limited ? <span className="text-xs text-muted">(bạn chỉ có phạm vi giới hạn)</span> : null}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="radio" name={`${idPrefix}-scope`} checked={value.mode === "limited"} onChange={() => onChange({ ...value, mode: "limited" })} className="h-4 w-4 accent-[var(--color-primary)]" />
        Giới hạn theo thương hiệu hoặc tài khoản
      </label>
      {value.mode === "limited" ? (
        <div className="grid grid-cols-1 gap-3 rounded-md border border-border bg-subtle/40 p-3 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-muted">Thương hiệu (gồm thương hiệu con)</p>
            <div className="space-y-1.5">{data.brands.map((b) => <Checkbox key={b.id} label={b.name} checked={value.brand_ids.includes(b.id)} onChange={() => onChange({ ...value, brand_ids: toggle(value.brand_ids, b.id) })} />)}</div>
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold uppercase text-muted">Tài khoản quảng cáo</p>
            <div className="max-h-48 space-y-1.5 overflow-y-auto">{data.accounts.length ? data.accounts.map((a) => <Checkbox key={a.id} label={a.name} checked={value.account_ids.includes(a.id)} onChange={() => onChange({ ...value, account_ids: toggle(value.account_ids, a.id) })} />) : <p className="text-xs text-muted">Chưa có tài khoản quảng cáo</p>}</div>
          </div>
        </div>
      ) : null}
    </fieldset>
  );
}

function RolePicker({ data, value, onChange, keep = [] }: { data: MembersData; value: string[]; onChange: (v: string[]) => void; keep?: string[] }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold text-navy">Vai trò <span className="text-danger" aria-hidden>*</span></legend>
      <p className="mb-2 text-xs text-muted">
        {data.can_grant_any
          ? "Bạn cấp được mọi vai trò cho người khác. Vai trò có nhãn \"Vượt quyền của bạn\" cần ghi lý do và được ghi một dòng nhật ký riêng."
          : "Chỉ cấp được vai trò có tập quyền nằm trong quyền của bạn. Không tự nâng quyền."}
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {data.roles.map((r) => {
          const checked = value.includes(r.key);
          const kept = keep.includes(r.key);
          const lockedAdd = !r.grantable && !checked && !kept;
          const beyond = r.grantable && r.beyond_my_permissions && !kept;
          const description = lockedAdd
            ? `Không cấp được: thiếu ${missingText(r.missing_permissions)}`
            : beyond
              ? `Vượt quyền của bạn: ${missingText(r.missing_permissions)}${r.budget_beyond.length ? ". Có quyền ngân sách" : ""}`
              : undefined;
          return (
            <div key={r.key} className={cn("rounded-md border px-3 py-2", checked ? (beyond ? "border-warning/60 bg-warning-soft/40" : "border-primary/40 bg-primary-soft/40") : "border-border")}>
              <Checkbox label={r.label} checked={checked} disabled={lockedAdd} onChange={(v) => onChange(v ? [...value, r.key] : value.filter((x) => x !== r.key))} description={description} />
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

function missingText(list: string[]) {
  return `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` và ${list.length - 3} quyền khác` : ""}`;
}

/** Vai trò đang chọn mà vượt quyền người cấp (chỉ tính vai trò được cấp thêm). */
function beyondRoles(data: MembersData, roles: string[], already: string[] = []) {
  return data.roles.filter((r) => roles.includes(r.key) && !already.includes(r.key) && r.beyond_my_permissions);
}

function BeyondGrantNotice({ roles }: { roles: RoleOption[] }) {
  if (!roles.length) return null;
  const budget = [...new Set(roles.flatMap((r) => r.budget_beyond))];
  return (
    <Notice tone="warning" title="Cấp vai trò vượt quyền của bạn">
      {roles.map((r) => r.label).join(", ")} có quyền bạn không có. Cần ghi lý do; hệ thống ghi thêm một dòng nhật ký riêng "Cấp vai trò vượt quyền người cấp".
      {budget.length ? ` Vai trò này có quyền ngân sách: ${budget.join(", ")}.` : ""}
    </Notice>
  );
}

const REASON_MIN = 5;

function scopeBody(v: { mode: "all" | "limited"; brand_ids: string[]; account_ids: string[] }) {
  return v.mode === "all" ? { brand_ids: null, account_ids: null } : { brand_ids: v.brand_ids.length ? v.brand_ids : null, account_ids: v.account_ids.length ? v.account_ids : null };
}

function InviteModal({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: MembersData; onDone: () => void }) {
  const toast = useToast();
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [roles, setRoles] = React.useState<string[]>([]);
  const [reason, setReason] = React.useState("");
  const [scope, setScope] = React.useState<{ mode: "all" | "limited"; brand_ids: string[]; account_ids: string[] }>({ mode: data.my_scope_limited ? "limited" : "all", brand_ids: [], account_ids: [] });
  React.useEffect(() => {
    if (open) {
      setEmail("");
      setName("");
      setRoles([]);
      setReason("");
      setScope({ mode: data.my_scope_limited ? "limited" : "all", brand_ids: [], account_ids: [] });
    }
  }, [open, data.my_scope_limited]);
  const beyond = beyondRoles(data, roles);
  const act = useAction(async (key: string) => (await api.post<{ note_vi: string; status: string }>("/memberships/invite", { email: email.trim(), name: name.trim(), roles, scope: scopeBody(scope), ...(beyond.length && reason.trim() ? { reason: reason.trim() } : {}) }, key)).data);
  const fe = act.error?.fieldErrors ?? {};
  const domainOk = !data.invite_domain || email.trim().toLowerCase().endsWith(`@${data.invite_domain}`);
  const why = !email.trim() ? "Nhập email" : !domainOk ? `Bản demo chỉ mời email @${data.invite_domain}` : name.trim().length < 2 ? "Nhập họ tên" : roles.length === 0 ? "Chọn ít nhất một vai trò" : scope.mode === "limited" && !scope.brand_ids.length && !scope.account_ids.length ? "Chọn thương hiệu hoặc tài khoản cho phạm vi giới hạn" : beyond.length && reason.trim().length < REASON_MIN ? `Nhập lý do cấp vai trò vượt quyền của bạn (ít nhất ${REASON_MIN} ký tự)` : null;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Mời người dùng"
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button variant="primary" icon={<UserPlus className="h-4 w-4" />} loading={act.pending} disabledReason={why} onClick={async () => {
            const r = await act.run();
            if (r) {
              toast.push({ tone: "success", title: `Đã mời ${email.trim()}`, detail: r.note_vi });
              onDone();
            }
          }}>Gửi lời mời</Button>
        </>
      }
    >
      <div className="space-y-4">
        {data.invite_domain ? <Notice tone="info" title="Bản demo">Chỉ mời được email @{data.invite_domain}. Thành viên được kích hoạt ngay, không gửi email thật.</Notice> : null}
        {act.error && !Object.keys(fe).length ? <Notice tone="danger" title="Không mời được">{act.error.message}</Notice> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Email" required htmlFor="inv-email" error={fe.email ?? (!domainOk && email ? `Dùng email @${data.invite_domain}` : null)}>
            <Input id="inv-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={`ten@${data.invite_domain ?? "congty.vn"}`} invalid={Boolean(fe.email)} />
          </Field>
          <Field label="Họ tên" required htmlFor="inv-name" error={fe.name}>
            <Input id="inv-name" value={name} onChange={(e) => setName(e.target.value)} invalid={Boolean(fe.name)} />
          </Field>
        </div>
        <RolePicker data={data} value={roles} onChange={setRoles} />
        <BeyondGrantNotice roles={beyond} />
        {beyond.length ? (
          <Field label="Lý do cấp vai trò vượt quyền của bạn" required htmlFor="inv-reason" error={fe.reason} hint="Lưu vào nhật ký, người kiểm toán đọc được">
            <Input id="inv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} invalid={Boolean(fe.reason)} placeholder="Ví dụ: Trưởng marketing mới nhận việc từ 01/12" />
          </Field>
        ) : null}
        <ScopeEditor data={data} value={scope} onChange={setScope} idPrefix="inv" />
      </div>
    </Modal>
  );
}

function EditMemberDrawer({ member, data, onClose, onDone }: { member: MemberItem; data: MembersData; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const initialRoles = member.roles.map((r) => r.key);
  const initialScope = { mode: (member.scope.brand_ids || member.scope.account_ids ? "limited" : "all") as "all" | "limited", brand_ids: member.scope.brand_ids ?? [], account_ids: member.scope.account_ids ?? [] };
  const [roles, setRoles] = React.useState<string[]>(initialRoles);
  const [scope, setScope] = React.useState(initialScope);
  const [reason, setReason] = React.useState("");
  const rolesChanged = [...roles].sort().join(",") !== [...initialRoles].sort().join(",");
  const scopeChanged = JSON.stringify(scopeBody(scope)) !== JSON.stringify(scopeBody(initialScope));
  const isRevoked = member.status === "revoked";
  // Kích hoạt lại = cấp lại toàn bộ vai trò; sửa thường = chỉ vai trò thêm mới
  const beyond = beyondRoles(data, roles, isRevoked ? [] : initialRoles);
  const reasonMissing = beyond.length > 0 && reason.trim().length < REASON_MIN ? `Nhập lý do cấp vai trò vượt quyền của bạn (ít nhất ${REASON_MIN} ký tự)` : null;
  const save = useAction(async (key: string) => (await api.patch<{ version: number }>(`/memberships/${member.id}`, { ...(rolesChanged ? { roles } : {}), ...(scopeChanged ? { scope: scopeBody(scope) } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}), version: member.version }, key)).data);
  const reactivate = useAction(async (key: string) => (await api.patch<{ version: number }>(`/memberships/${member.id}`, { status: "active", ...(rolesChanged ? { roles } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}), version: member.version }, key)).data);
  const why = member.edit_reason ?? (isRevoked ? "Thành viên đã bị thu hồi. Dùng Kích hoạt lại." : !rolesChanged && !scopeChanged ? "Chưa có thay đổi" : roles.length === 0 ? "Chọn ít nhất một vai trò" : scope.mode === "limited" && !scope.brand_ids.length && !scope.account_ids.length ? "Chọn thương hiệu hoặc tài khoản" : reasonMissing);
  const err = save.error ?? reactivate.error;
  const fe = err?.fieldErrors ?? {};
  return (
    <Drawer
      open
      onClose={onClose}
      title={`Gán quyền: ${member.name}`}
      width={600}
      footer={
        <>
          <Button onClick={onClose}>Đóng</Button>
          {isRevoked ? (
            <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={reactivate.pending} disabledReason={member.edit_reason ?? (roles.length ? reasonMissing : "Chọn ít nhất một vai trò")} onClick={async () => {
              const r = await reactivate.run();
              if (r) {
                toast.push({ tone: "success", title: `Đã kích hoạt lại ${member.name}` });
                onDone();
              }
            }}>Kích hoạt lại</Button>
          ) : (
            <Button variant="primary" icon={<Check className="h-4 w-4" />} loading={save.pending} disabledReason={why} onClick={async () => {
              const r = await save.run();
              if (r) {
                toast.push({ tone: "success", title: `Đã cập nhật quyền của ${member.name}`, detail: "Có hiệu lực ngay ở thao tác kế tiếp của người dùng." });
                onDone();
              }
            }}>Lưu thay đổi</Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-md border border-border bg-subtle/40 p-3 text-sm">
          <p className="font-semibold text-navy">{member.name}</p>
          <p className="text-muted">{member.email}</p>
          <p className="mt-1"><StatusBadge tone={STATUS_TONE[member.status] ?? "neutral"}>{member.status_label}</StatusBadge></p>
        </div>
        {err && !fe.reason ? <Notice tone="danger" title="Không lưu được">{err.message}</Notice> : null}
        <RolePicker data={data} value={roles} onChange={setRoles} keep={isRevoked ? [] : initialRoles} />
        <BeyondGrantNotice roles={beyond} />
        {!isRevoked ? <ScopeEditor data={data} value={scope} onChange={setScope} idPrefix="edit" /> : null}
        {!isRevoked || beyond.length ? (
          <Field label={beyond.length ? "Lý do cấp vai trò vượt quyền của bạn" : "Ghi chú (tuỳ chọn, lưu vào nhật ký)"} required={beyond.length > 0} htmlFor="edit-reason" error={fe.reason}>
            <Input id="edit-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} invalid={Boolean(fe.reason)} />
          </Field>
        ) : null}
        <Notice tone="info" title="Hiệu lực">Chỉ phần bạn đổi được gửi lên. Quyền được kiểm tra lại ở mỗi request nên thay đổi áp dụng ngay, kể cả với tab đang mở của người dùng.</Notice>
      </div>
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// Tab Phân quyền (chỉ đọc)
// ---------------------------------------------------------------------------

function RolesTab({ compare, setCompare }: { compare: string; setCompare: (v: string) => void }) {
  const state = useApi<RolesData>("/roles");
  const [detail, setDetail] = React.useState<string | null>(null);
  const picked = compare.split(",").filter(Boolean);
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
      <div className="min-w-0 space-y-4 xl:col-span-2">
        <MetaBar meta={state.meta} onRefresh={state.reload} label="Ma trận phân quyền" />
        <ApiState state={state}>
          {(d) => {
            const cols = d.roles.filter((r) => picked.includes(r.key));
            return (
              <Card title="Ma trận phân quyền" icon={<ShieldCheck className="h-5 w-5" />} subtitle="Chỉ đọc: vai trò và quyền được định nghĩa trong mã, có kiểm thử.">
                <fieldset className="mb-4">
                  <legend className="mb-1.5 text-sm font-semibold text-navy">So sánh vai trò</legend>
                  <div className="flex flex-wrap gap-1.5">
                    {d.roles.map((r) => {
                      const on = picked.includes(r.key);
                      return (
                        <button key={r.key} type="button" aria-pressed={on} onClick={() => setCompare((on ? picked.filter((x) => x !== r.key) : [...picked, r.key]).join(","))} className={cn("rounded-full border px-2.5 py-1 text-xs font-semibold", on ? "border-primary bg-primary text-white" : "border-border-strong bg-surface text-navy hover:bg-subtle")}>
                          {on ? <Check className="mr-1 inline h-3 w-3" aria-hidden /> : null}{r.label}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
                {cols.length === 0 ? <EmptyState title="Chọn ít nhất một vai trò để so sánh" /> : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full min-w-[520px] border-collapse text-sm">
                      <caption className="sr-only">Ma trận nhóm chức năng theo vai trò</caption>
                      <thead className="bg-table-head">
                        <tr>
                          <th scope="col" className="px-3 py-3 text-left font-semibold text-navy">Nhóm chức năng</th>
                          {cols.map((r) => <th key={r.key} scope="col" className="px-3 py-3 text-center"><span className="inline-block rounded-md bg-primary px-3 py-1 text-xs font-bold text-white">{r.label}</span></th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {d.groups.map((g) => (
                          <React.Fragment key={g.key}>
                            <tr className="border-t border-border">
                              <th scope="row" className="px-3 py-2.5 text-left font-medium text-text">
                                <button type="button" onClick={() => setDetail(detail === g.key ? null : g.key)} aria-expanded={detail === g.key} className="inline-flex items-center gap-2 hover:text-primary">
                                  <span className="text-muted">{GROUP_ICON[g.key]}</span>{g.label}
                                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", detail === g.key && "rotate-180")} aria-hidden />
                                </button>
                              </th>
                              {cols.map((r) => {
                                const lv = r.groups.find((x) => x.key === g.key)?.level ?? "none";
                                return <td key={r.key} className="px-3 py-2.5 text-center"><StatusBadge tone={LEVEL[lv].tone}>{LEVEL[lv].label}</StatusBadge></td>;
                              })}
                            </tr>
                            {detail === g.key ? g.permissions.map((p) => (
                              <tr key={p.key} className="border-t border-border bg-subtle/40">
                                <td className="py-1.5 pl-10 pr-3 text-[13px] text-text">{p.label}{p.budget ? <span className="ml-1.5 rounded bg-warning-soft px-1.5 text-[11px] font-semibold text-warning">ngân sách</span> : null}<span className="ml-1.5 font-mono text-[11px] text-muted">{p.key}</span></td>
                                {cols.map((r) => <td key={r.key} className="py-1.5 text-center">{r.permissions.includes(p.key) ? <CheckCircle2 className="mx-auto h-4 w-4 text-success" aria-label="Có" /> : <span className="text-xs text-muted" aria-label="Không">Không</span>}</td>)}
                              </tr>
                            )) : null}
                          </React.Fragment>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="mt-2 text-xs text-muted">Bấm tên nhóm để xem từng quyền. Tổng {d.permissions_total} quyền hệ thống.</p>
              </Card>
            );
          }}
        </ApiState>
        {state.data ? (
          <Notice tone="warning" title="Quyền vượt ngân sách không phát sinh từ quyền quản trị giao diện">
            <ul className="list-disc space-y-1 pl-4">{state.data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </Notice>
        ) : null}
      </div>
      <div className="min-w-0">
        {state.data ? (
          <Card title="Vai trò hệ thống" icon={<KeyRound className="h-5 w-5" />}>
            <ul className="divide-y divide-border">
              {state.data.roles.map((r) => (
                <li key={r.key} className="py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-navy">{r.label}{state.data!.my_roles.includes(r.key) ? <span className="ml-1 text-xs font-normal text-muted">(vai trò của bạn)</span> : null}</p>
                    <span className="text-xs text-muted">{r.member_count} thành viên · {r.permissions.length} quyền</span>
                  </div>
                  <p className="text-xs text-muted">{r.description}</p>
                  <p className="mt-1">{r.budget_authority ? <StatusBadge tone="warning">Có quyền tác động ngân sách</StatusBadge> : <StatusBadge tone="neutral">Không có quyền ngân sách</StatusBadge>}</p>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab Nhật ký
// ---------------------------------------------------------------------------

function AuditTab({ f, setF, onExport, exporting }: { f: Record<string, string>; setF: SetF; onExport: () => void; exporting: boolean }) {
  const { can } = useSession();
  // Chồng cursor gắn với bộ lọc: đổi bộ lọc thì quay về trang đầu ngay, không tải trang cũ
  const filterKey = [f.aq, f.areq, f.acorr, f.aaction, f.aactor, f.arole, f.adays].join("|");
  const [pg, setPg] = React.useState<{ key: string; stack: string[] }>({ key: filterKey, stack: [] });
  const cursors = pg.key === filterKey ? pg.stack : [];
  const setCursors = (fn: (c: string[]) => string[]) => setPg({ key: filterKey, stack: fn(cursors) });
  const cursor = cursors[cursors.length - 1] ?? "";
  const allowed = can("audit.read");
  const state = useApi<AuditData>(!allowed ? null : `/audit-events${qs({ q: f.aq, request_id: f.areq, correlation_id: f.acorr, action: f.aaction, actor: f.aactor, role: f.arole, days: f.adays === "all" ? null : f.adays, cursor, limit: 20 })}`);
  const [draft, setDraft] = React.useState({ aq: f.aq, areq: f.areq, acorr: f.acorr });
  React.useEffect(() => setDraft({ aq: f.aq, areq: f.areq, acorr: f.acorr }), [f.aq, f.areq, f.acorr]);
  const [open, setOpen] = React.useState<AuditItem | null>(null);
  const hasFilter = Boolean(f.aq || f.areq || f.acorr || f.aaction || f.aactor || f.arole || f.adays !== "30");
  if (!allowed) return <ApiState state={{ data: null, loading: false, reload: () => undefined, error: new ApiError(403, { error: { code: "TENANT_FORBIDDEN", message_vi: "Cần quyền xem nhật ký (audit.read)." } }, null) }}>{() => null}</ApiState>;
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
      <div className="min-w-0 xl:col-span-2">
        <Card
          title="Nhật ký hoạt động"
          icon={<Clock3 className="h-5 w-5" />}
          subtitle={state.data?.immutable_note ?? "Nhật ký append-only."}
          actions={
            <>
              <StatusBadge tone="info" icon={<Lock className="h-3.5 w-3.5" aria-hidden />}>Bất biến</StatusBadge>
              <Button size="sm" icon={<Download className="h-4 w-4" />} loading={exporting} onClick={onExport} disabledReason={can("audit.export") ? null : "Cần quyền xuất nhật ký (audit.export)"}>Xuất CSV theo bộ lọc</Button>
            </>
          }
        >
          <form className="mb-3 grid grid-cols-1 gap-3 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); setF({ aq: draft.aq.trim(), areq: draft.areq.trim(), acorr: draft.acorr.trim() }); }}>
            <Field label="Tìm nội dung" htmlFor="a-q"><Input id="a-q" value={draft.aq} onChange={(e) => setDraft({ ...draft, aq: e.target.value })} placeholder="Tên, hành động, đối tượng..." /></Field>
            <Field label="Request ID" htmlFor="a-req"><Input id="a-req" className="font-mono" value={draft.areq} onChange={(e) => setDraft({ ...draft, areq: e.target.value })} placeholder="req_..." /></Field>
            <Field label="Correlation ID" htmlFor="a-corr"><Input id="a-corr" className="font-mono" value={draft.acorr} onChange={(e) => setDraft({ ...draft, acorr: e.target.value })} placeholder="corr_..." /></Field>
            <Field label="Hành động" htmlFor="a-action">
              <Select id="a-action" value={f.aaction} onChange={(e) => setF({ aaction: e.target.value })}>
                <option value="">Tất cả</option>
                {state.data?.facets.actions.map((a) => <option key={a.key} value={a.key}>{a.label} ({a.count})</option>)}
              </Select>
            </Field>
            <Field label="Người thực hiện" htmlFor="a-actor">
              <Select id="a-actor" value={f.aactor} onChange={(e) => setF({ aactor: e.target.value })}>
                <option value="">Tất cả</option>
                {state.data?.facets.actors.map((a) => <option key={a.key} value={a.key}>{a.label} ({a.count})</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Vai trò" htmlFor="a-role">
                <Select id="a-role" value={f.arole} onChange={(e) => setF({ arole: e.target.value })}>
                  <option value="">Tất cả</option>
                  {state.data?.facets.roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                </Select>
              </Field>
              <Field label="Thời gian" htmlFor="a-days">
                <Select id="a-days" value={f.adays} onChange={(e) => setF({ adays: e.target.value })}>
                  <option value="7">7 ngày qua</option>
                  <option value="30">30 ngày qua</option>
                  <option value="90">90 ngày qua</option>
                  <option value="all">Toàn bộ</option>
                </Select>
              </Field>
            </div>
            <div className="flex flex-wrap gap-2 md:col-span-3">
              <Button type="submit" size="sm" variant="primary" icon={<Search className="h-4 w-4" />}>Tìm</Button>
              <Button size="sm" variant="ghost" disabledReason={hasFilter ? null : "Đang không lọc"} onClick={() => setF({ ...AUDIT_DEFAULTS })}>Xoá bộ lọc</Button>
            </div>
          </form>
          <MetaBar meta={state.meta} onRefresh={state.reload} label="Nhật ký" />
          <div className="mt-3">
            <ApiState state={state}>
              {(d) => d.items.length === 0 ? (
                <EmptyState title="Không có sự kiện khớp bộ lọc" description="Thử mở rộng thời gian hoặc xoá bớt điều kiện lọc." action={hasFilter ? <Button size="sm" onClick={() => setF({ ...AUDIT_DEFAULTS, adays: "all" })}>Xem toàn bộ nhật ký</Button> : undefined} />
              ) : (
                <>
                  <ol className="relative space-y-1 border-l border-border pl-4">
                    {d.items.map((e) => (
                      <li key={e.id} className="relative">
                        <span className="absolute -left-[21px] top-5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-primary" aria-hidden />
                        <button type="button" onClick={() => setOpen(e)} className="flex w-full gap-3 rounded-md px-2 py-2.5 text-left hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">
                          <EventIcon item={e} />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                              <span className="text-sm font-semibold text-navy">{e.action_label}</span>
                              <span className="text-xs text-muted">{dateTime(e.occurred_at)}</span>
                            </span>
                            <span className="block text-[13px] text-text">{e.summary}</span>
                            <span className="block text-xs text-muted">Bởi: {e.actor_name}{e.actor_kind === "system" ? " (hệ thống)" : ""} · Request ID: <span className="font-mono">{e.request_id ?? "không có"}</span></span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                    <span>{state.page?.total ?? d.items.length} sự kiện · Nguồn: audit_events (append-only){state.meta?.request_id ? ` · Mã yêu cầu ${state.meta.request_id}` : ""}</span>
                    <span className="flex gap-1">
                      <Button size="sm" variant="ghost" disabledReason={cursors.length ? null : "Đang ở trang đầu"} onClick={() => setCursors((c) => c.slice(0, -1))}>Trước</Button>
                      <Button size="sm" variant="ghost" disabledReason={state.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => state.page?.next_cursor && setCursors((c) => [...c, state.page!.next_cursor!])}>Sau <ChevronRight className="h-4 w-4" aria-hidden /></Button>
                    </span>
                  </div>
                </>
              )}
            </ApiState>
          </div>
        </Card>
      </div>
      <div className="min-w-0 space-y-4">
        <TraceCard corr={f.trace} setCorr={(v) => setF({ trace: v })} />
        {state.data?.export_redacts_pii ? <Notice tone="info" title="Xuất nhật ký theo quyền">Bạn không có quyền xuất dữ liệu cá nhân: email và số điện thoại trong file CSV sẽ được che. Mọi lần xuất đều được ghi vào nhật ký.</Notice> : null}
      </div>
      {open ? (
        <Drawer open onClose={() => setOpen(null)} title={open.action_label} width={560} footer={
          <>
            <Button onClick={() => setOpen(null)}>Đóng</Button>
            <Button variant="primary" icon={<GitBranch className="h-4 w-4" />} onClick={() => { setF({ trace: open.correlation_id }); setOpen(null); }}>Truy nguyên chuỗi</Button>
          </>
        }>
          <div className="space-y-3 text-sm">
            <Notice tone="info" title="Bản ghi bất biến">Không thể sửa hay xoá sự kiện này từ giao diện hay API.</Notice>
            <dl className="divide-y divide-border">
              {([
                ["Thời điểm", dateTime(open.occurred_at)],
                ["Người thực hiện", `${open.actor_name} (${open.actor})`],
                ["Hành động", `${open.action_label} · ${open.action}`],
                ["Đối tượng", `${open.object_type} · ${open.object_id}`],
                ["Nội dung", open.summary],
                ["Request ID", open.request_id ?? "không có"],
                ["Correlation ID", open.correlation_id],
                ["Hash trước", open.before_hash ?? "không có"],
                ["Hash sau", open.after_hash ?? "không có"],
                ["Mã sự kiện", open.id]
              ] as [string, string][]).map(([k, v]) => (
                <div key={k} className="grid grid-cols-3 gap-3 py-2">
                  <dt className="text-muted">{k}</dt>
                  <dd className="col-span-2 break-all font-medium text-navy">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Drawer>
      ) : null}
    </div>
  );
}

function TraceCard({ corr, setCorr }: { corr: string; setCorr: (v: string) => void }) {
  const [draft, setDraft] = React.useState(corr);
  React.useEffect(() => setDraft(corr), [corr]);
  const state = useApi<TraceData>(corr ? `/audit-events/trace${qs({ correlation_id: corr })}` : null);
  return (
    <Card title="Truy nguyên chuỗi quyết định" icon={<GitBranch className="h-5 w-5" />} subtitle="KPI → đề xuất → duyệt → lệnh → kết quả theo correlation ID">
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setCorr(draft.trim()); }}>
        <label htmlFor="trace-corr" className="sr-only">Correlation ID</label>
        <Input id="trace-corr" className="font-mono" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="corr_..." />
        <Button type="submit" size="md" variant="primary" disabledReason={draft.trim().length >= 3 ? null : "Nhập correlation ID"}>Truy nguyên</Button>
      </form>
      {!corr ? (
        <p className="text-[13px] text-muted">Mở một sự kiện trong nhật ký rồi bấm Truy nguyên chuỗi, hoặc dán correlation ID vào ô trên.</p>
      ) : (
        <ApiState state={state} skeletonRows={5}>
          {(d) => (
            <div className="space-y-3">
              {d.complete ? <StatusBadge tone="success">Đủ 5 mắt xích</StatusBadge> : <StatusBadge tone="warning">Thiếu: {d.missing.join(", ")}</StatusBadge>}
              <ol className="space-y-3">
                {d.stages.map((s, i) => (
                  <li key={s.key} className="relative rounded-md border border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="flex items-center gap-2 text-sm font-bold text-navy">
                        <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold", s.found ? "bg-success text-white" : "bg-subtle text-muted")}>{s.found ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}</span>
                        {s.label}
                      </p>
                      {s.found ? (s.href ? <Link href={s.href} className="text-xs font-semibold text-primary hover:underline">Mở</Link> : null) : <StatusBadge tone="neutral">Không có trong chuỗi</StatusBadge>}
                    </div>
                    {s.link_reason ? <p className="mt-1 text-[11px] text-muted">Liên kết: {s.link_reason}</p> : null}
                    {s.items.map((it) => (
                      <div key={it.id} className="mt-1.5 text-[13px]">
                        <p className="font-semibold text-text">{it.title}</p>
                        <p className="text-xs text-muted">{it.detail}{it.at ? ` · ${dateTime(it.at)}` : ""}</p>
                      </div>
                    ))}
                    {s.metrics?.length ? <p className="mt-1 text-xs text-muted">Chỉ tiêu: {s.metrics.map((m) => `${m.metric_key} = ${m.unit === "money" ? `${number(Number(m.target))} đ` : number(Number(m.target))}`).join(" · ")}</p> : null}
                    {s.events.length ? <p className="mt-1 text-[11px] text-muted">Sự kiện: {s.events.map((e) => e.id).join(", ")}</p> : null}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </ApiState>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Tab Bảo mật
// ---------------------------------------------------------------------------

function SecurityTab() {
  const toast = useToast();
  const state = useApi<SecurityData>("/settings/security");
  const [pendingFourEyes, setPendingFourEyes] = React.useState<boolean | null>(null);
  const [retention, setRetention] = React.useState<{ raw: number; audit: number } | null>(null);
  const [confirmRetention, setConfirmRetention] = React.useState(false);
  const [revokeSession, setRevokeSession] = React.useState<SecurityData["sessions"][number] | null>(null);
  React.useEffect(() => {
    if (state.data) setRetention({ raw: state.data.retention.raw_retention_days, audit: state.data.retention.audit_retention_months });
  }, [state.data]);
  const patch = useAction(async (key: string, body: Record<string, unknown>) => (await api.patch<SecurityData & { changed: string[] }>("/settings/security", body, key)).data);
  const revoke = useAction(async (key: string, handle: string, reason: string) => (await api.post<{ revoked: boolean }>("/settings/sessions/revoke", { handle, reason }, key)).data);

  return (
    <>
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Cấu hình bảo mật" />
      <div className="mt-3">
        <ApiState state={state}>
          {(d) => {
            const retentionChanged = retention && (retention.raw !== d.retention.raw_retention_days || retention.audit !== d.retention.audit_retention_months);
            return (
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Chính sách bốn mắt" icon={<Eye className="h-5 w-5" />} subtitle="Người tạo đề xuất khác người duyệt">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-semibold text-navy">{d.four_eyes ? "Đang bật" : "Đang tắt"}</p>
                      <p className="mt-1 text-[13px] text-muted">{d.four_eyes_note}</p>
                    </div>
                    <Toggle label="Chính sách bốn mắt" checked={d.four_eyes} onChange={(v) => setPendingFourEyes(v)} disabled={!d.can_edit || (d.four_eyes && !d.can_disable_four_eyes)} disabledReason={d.edit_reason ?? (d.four_eyes ? d.disable_four_eyes_reason ?? undefined : undefined)} />
                  </div>
                  {d.four_eyes && !d.can_disable_four_eyes && d.can_edit ? <p className="mt-2 text-xs text-warning">{d.disable_four_eyes_reason}</p> : null}
                  {!d.can_edit ? <p className="mt-2 text-xs text-muted">{d.edit_reason}</p> : null}
                </Card>
                <Card title="Thời hạn lưu trữ" icon={<Database className="h-5 w-5" />} subtitle={d.retention.is_default ? "Đang dùng mặc định hệ thống" : `Cập nhật ${dateTime(d.retention.updated_at)}`}>
                  {retention ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field label="Dữ liệu thô (số liệu nền tảng, sự kiện)" htmlFor="ret-raw">
                        <Select id="ret-raw" value={String(retention.raw)} disabled={!d.can_edit} onChange={(e) => setRetention({ ...retention, raw: Number(e.target.value) })}>
                          {d.retention.options.raw_retention_days.map((o) => <option key={o} value={o}>{o} ngày</option>)}
                        </Select>
                      </Field>
                      <Field label="Nhật ký hoạt động" htmlFor="ret-audit" hint={`Tối thiểu ${d.retention.min_audit_months} tháng`}>
                        <Select id="ret-audit" value={String(retention.audit)} disabled={!d.can_edit} onChange={(e) => setRetention({ ...retention, audit: Number(e.target.value) })}>
                          {d.retention.options.audit_retention_months.map((o) => <option key={o} value={o}>{o} tháng</option>)}
                        </Select>
                      </Field>
                    </div>
                  ) : null}
                  <Notice tone="info" className="mt-3">{d.retention.purge_job.reason}</Notice>
                  <div className="mt-3 flex justify-end">
                    <Button variant="primary" icon={<Check className="h-4 w-4" />} disabledReason={d.edit_reason ?? (retentionChanged ? null : "Chưa có thay đổi")} onClick={() => setConfirmRetention(true)}>Lưu cấu hình lưu trữ</Button>
                  </div>
                </Card>
                <Card title="Phiên đăng nhập" icon={<Timer className="h-5 w-5" />} subtitle={`Thời hạn phiên ${d.session.max_hours} giờ · ${d.session.reason}`} className="xl:col-span-2">
                  {d.sessions.length === 0 ? <EmptyState title="Không có phiên đang hoạt động" /> : (
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full min-w-[560px] border-collapse text-sm">
                        <caption className="sr-only">Phiên đăng nhập đang hoạt động</caption>
                        <thead className="bg-table-head"><tr>
                          <th scope="col" className="px-3 py-2.5 text-left font-semibold text-navy">Người dùng</th>
                          <th scope="col" className="px-3 py-2.5 text-left font-semibold text-navy">Bắt đầu</th>
                          <th scope="col" className="px-3 py-2.5 text-left font-semibold text-navy">Hết hạn</th>
                          <th scope="col" className="px-3 py-2.5 text-right font-semibold text-navy"><span className="sr-only">Thao tác</span></th>
                        </tr></thead>
                        <tbody>
                          {d.sessions.map((s) => (
                            <tr key={s.handle} className="border-t border-border">
                              <td className="px-3 py-2"><p className="font-semibold text-navy">{s.name}{s.is_current ? <span className="ml-1 text-xs font-normal text-muted">(phiên này)</span> : null}</p><p className="text-xs text-muted">{s.email}</p></td>
                              <td className="px-3 py-2 text-xs">{dateTime(s.created_at)}</td>
                              <td className="px-3 py-2 text-xs">{dateTime(s.expires_at)}</td>
                              <td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" icon={<Ban className="h-4 w-4" />} disabledReason={d.edit_reason ?? (s.is_current ? "Đây là phiên bạn đang dùng, hãy dùng Đăng xuất" : null)} onClick={() => setRevokeSession(s)}>Thu hồi</Button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
                <Card title="Chính sách tự động hiện hành" icon={<ShieldCheck className="h-5 w-5" />}>
                  {d.policy ? (
                    <div className="space-y-1 text-sm">
                      <p><span className="text-muted">Phiên bản:</span> <b className="text-navy">v{d.policy.policy_version}</b></p>
                      <p><span className="text-muted">Mức tự động:</span> <b className="text-navy">{AUTONOMY_LABEL[d.policy.autonomy] ?? d.policy.autonomy}</b></p>
                      <p><span className="text-muted">Duyệt lúc:</span> {dateTime(d.policy.approved_at)}</p>
                      <Link href="/automation" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Xem tự động hoá <ChevronRight className="h-4 w-4" aria-hidden /></Link>
                    </div>
                  ) : <EmptyState title="Chưa có chính sách tự động được duyệt" description="Hệ thống ở chế độ quan sát và đề xuất." />}
                </Card>
                <Notice tone="info" title="Nguyên tắc">Mọi thay đổi bảo mật cần xác nhận và lý do, được ghi vào nhật ký bất biến. Nhật ký không có API sửa hay xoá.</Notice>
                <ConfirmDialog
                  open={pendingFourEyes !== null}
                  onClose={() => setPendingFourEyes(null)}
                  tone={pendingFourEyes ? "primary" : "danger"}
                  requireReason
                  loading={patch.pending}
                  title={pendingFourEyes ? "Bật chính sách bốn mắt" : "Tắt chính sách bốn mắt"}
                  confirmLabel={pendingFourEyes ? "Bật bốn mắt" : "Tắt bốn mắt"}
                  description={pendingFourEyes ? "Người tạo đề xuất sẽ không tự duyệt được đề xuất của mình. Áp dụng ngay ở lần duyệt kế tiếp." : "Khi tắt, người có quyền duyệt có thể tự duyệt đề xuất do chính mình tạo. Chỉ người có quyền duyệt chính sách tự động mới tắt được."}
                  onConfirm={async (reason) => {
                    const r = await patch.run({ four_eyes: pendingFourEyes, reason, version: d.version });
                    setPendingFourEyes(null);
                    if (r) {
                      toast.push({ tone: "success", title: r.four_eyes ? "Đã bật chính sách bốn mắt" : "Đã tắt chính sách bốn mắt", detail: "Thay đổi đã được ghi nhật ký." });
                      state.setData(r);
                    } else if (patch.error) toast.push({ tone: "danger", title: "Không lưu được", detail: patch.error.message });
                  }}
                />
                <ConfirmDialog
                  open={confirmRetention}
                  onClose={() => setConfirmRetention(false)}
                  tone="warning"
                  requireReason
                  loading={patch.pending}
                  title="Cập nhật thời hạn lưu trữ"
                  confirmLabel="Lưu cấu hình"
                  description={retention ? <p>Dữ liệu thô: {d.retention.raw_retention_days} → <b>{retention.raw} ngày</b>. Nhật ký: {d.retention.audit_retention_months} → <b>{retention.audit} tháng</b>.</p> : null}
                  onConfirm={async (reason) => {
                    if (!retention) return;
                    const r = await patch.run({ raw_retention_days: retention.raw, audit_retention_months: retention.audit, reason, version: d.version });
                    setConfirmRetention(false);
                    if (r) {
                      toast.push({ tone: "success", title: "Đã cập nhật thời hạn lưu trữ", detail: "Thay đổi đã được ghi nhật ký." });
                      state.setData(r);
                    } else if (patch.error) toast.push({ tone: "danger", title: "Không lưu được", detail: patch.error.message });
                  }}
                />
                <ConfirmDialog
                  open={Boolean(revokeSession)}
                  onClose={() => setRevokeSession(null)}
                  tone="danger"
                  requireReason
                  loading={revoke.pending}
                  title="Thu hồi phiên đăng nhập"
                  confirmLabel="Thu hồi phiên"
                  description={revokeSession ? <p>Phiên của <b>{revokeSession.name}</b> bắt đầu {dateTime(revokeSession.created_at)} sẽ bị đăng xuất ở request kế tiếp.</p> : null}
                  onConfirm={async (reason) => {
                    if (!revokeSession) return;
                    const r = await revoke.run(revokeSession.handle, reason);
                    setRevokeSession(null);
                    if (r) {
                      toast.push({ tone: "success", title: "Đã thu hồi phiên đăng nhập" });
                      state.reload();
                    } else if (revoke.error) toast.push({ tone: "danger", title: "Không thu hồi được", detail: revoke.error.message });
                  }}
                />
              </div>
            );
          }}
        </ApiState>
      </div>
    </>
  );
}

// ===========================================================================
// S22 Thiết lập doanh nghiệp lần đầu
// ===========================================================================

type StepKey = "company" | "brands" | "knowledge" | "connections" | "crm" | "goals";
interface OnbStep { key: StepKey; index: number; label: string; title: string; description: string; optional: boolean; href: string | null; href_label: string | null; status: "done" | "skipped" | "pending"; evidence: string; missing: string | null; done_by: string | null }
interface OnbCapability { key: string; label: string; ready: boolean; step: string; reason: string }
interface OnboardingData {
  tenant: { id: string; name: string; legal_name: string | null; sector: string | null; timezone: string; currency: string; is_demo: boolean; version: number };
  profile: { legal_form: string | null; tax_code: string | null; website: string | null; staff_size: string | null; address: string | null; owner_user_id: string | null };
  owner: { user_id: string; name: string; email: string; phone_masked: string | null; roles: string[]; active: boolean } | null;
  owner_options: { user_id: string; name: string; email: string; phone_masked: string | null; roles: string[] }[];
  steps: OnbStep[];
  progress: { done: number; total: number; pct: number };
  current_step: StepKey | null;
  missing: { step: StepKey; label: string; detail: string | null; optional: boolean; skipped: boolean }[];
  capabilities: OnbCapability[];
  completed_at: string | null;
  default_autonomy: string;
  accounts_by_autonomy: Record<string, number>;
  options: { timezones: string[]; currencies: { code: string; label: string }[]; legal_forms: string[]; staff_sizes: string[]; sectors: string[] };
  currency_locked: boolean;
  currency_locked_reason: string | null;
  can_manage: boolean;
  manage_reason: string | null;
  complete_reason: string | null;
}
interface CompleteResult { completed_at: string | null; already_completed: boolean; default_autonomy: string; accounts_by_autonomy: Record<string, number>; autonomy_raised: number; missing_capabilities: OnbCapability[]; state: OnboardingData }

const STEP_ICON: Record<StepKey, React.ReactNode> = {
  company: <Building className="h-5 w-5" aria-hidden />,
  brands: <Layers className="h-5 w-5" aria-hidden />,
  knowledge: <BrainCircuit className="h-5 w-5" aria-hidden />,
  connections: <Activity className="h-5 w-5" aria-hidden />,
  crm: <Database className="h-5 w-5" aria-hidden />,
  goals: <Target className="h-5 w-5" aria-hidden />
};

interface CompanyForm { name: string; legal_name: string; legal_form: string; tax_code: string; sector: string; website: string; staff_size: string; address: string; owner_user_id: string; timezone: string; currency: string }

function formFrom(d: OnboardingData): CompanyForm {
  return {
    name: d.tenant.name ?? "",
    legal_name: d.tenant.legal_name ?? "",
    legal_form: d.profile.legal_form ?? "",
    tax_code: d.profile.tax_code ?? "",
    sector: d.tenant.sector ?? "",
    website: d.profile.website ?? "",
    staff_size: d.profile.staff_size ?? "",
    address: d.profile.address ?? "",
    owner_user_id: d.profile.owner_user_id ?? "",
    timezone: d.tenant.timezone || "Asia/Ho_Chi_Minh",
    currency: d.tenant.currency || "VND"
  };
}

export function OnboardingScreen() {
  const state = useApi<OnboardingData>("/onboarding");
  const [f, setF] = useUrlState({ step: "" });
  const d = state.data;
  return (
    <>
      <PageHeader
        title="Thiết lập doanh nghiệp lần đầu"
        subtitle="Hoàn tất 6 bước cơ bản để sẵn sàng sử dụng TAKI ADS AI OS."
        actions={d ? (
          <div className="w-[min(360px,100%)]">
            <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
              <span className="font-semibold text-navy">Tiến độ thiết lập: {d.progress.done}/{d.progress.total}</span>
              <span className="rounded-md border border-border px-2 py-0.5 text-xs font-bold text-navy">{percent(d.progress.pct, 0)}</span>
            </div>
            <ProgressBar value={d.progress.done} max={d.progress.total} tone={d.progress.done === d.progress.total ? "success" : "info"} label={`Tiến độ thiết lập ${d.progress.done} trên ${d.progress.total} bước`} />
          </div>
        ) : undefined}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Trạng thái thiết lập" />
      <div className="mt-3">
        <ApiState state={state} skeletonRows={10}>
          {(data) => <OnboardingBody data={data} stepParam={f.step} setStep={(s) => setF({ step: s })} onData={(n) => state.setData(n)} reload={state.reload} />}
        </ApiState>
      </div>
    </>
  );
}

function OnboardingBody({ data, stepParam, setStep, onData, reload }: { data: OnboardingData; stepParam: string; setStep: (s: string) => void; onData: (d: OnboardingData) => void; reload: () => void }) {
  const toast = useToast();
  const stepKeys = data.steps.map((s) => s.key) as string[];
  const active: StepKey = (stepKeys.includes(stepParam) ? stepParam : data.current_step ?? "company") as StepKey;
  const step = data.steps.find((s) => s.key === active)!;
  const [form, setForm] = React.useState<CompanyForm>(() => formFrom(data));
  const [dirty, setDirty] = React.useState(false);
  const [confirmComplete, setConfirmComplete] = React.useState(false);
  const [result, setResult] = React.useState<CompleteResult | null>(null);
  React.useEffect(() => {
    if (!dirty) setForm(formFrom(data));
  }, [data, dirty]);
  const set = (k: keyof CompanyForm, v: string) => {
    setForm((x) => ({ ...x, [k]: v }));
    setDirty(true);
  };

  const save = useAction(async (key: string) => (await api.patch<OnboardingData>("/onboarding", {
    step: "company",
    data: { ...form, legal_name: form.legal_name || null, legal_form: form.legal_form || null, tax_code: form.tax_code || null, website: form.website || null, staff_size: form.staff_size || null, address: form.address || null },
    version: data.tenant.version
  }, key)).data);
  const skip = useAction(async (key: string, s: StepKey) => (await api.post<OnboardingData>("/onboarding/skip", { step: s }, key)).data);
  const complete = useAction(async (key: string) => (await api.post<CompleteResult>("/onboarding/complete", {}, key)).data);

  const nextAfter = (d: OnboardingData, from: StepKey): StepKey | null => {
    const i = d.steps.findIndex((s) => s.key === from);
    return (d.steps.slice(i + 1).find((s) => s.status !== "done")?.key ?? d.steps.find((s) => s.status !== "done" && s.key !== from)?.key ?? null) as StepKey | null;
  };

  const fe = save.error?.fieldErrors ?? {};
  const err = (k: string) => fe[`data.${k}`] ?? null;
  const requiredMissing = !form.name.trim() ? "Nhập tên doanh nghiệp" : !form.sector.trim() ? "Nhập lĩnh vực hoạt động" : !form.timezone ? "Chọn múi giờ" : !form.currency ? "Chọn tiền tệ" : !form.owner_user_id ? "Chọn người sở hữu" : null;
  const owner = data.owner_options.find((o) => o.user_id === form.owner_user_id) ?? (data.owner && data.owner.user_id === form.owner_user_id ? data.owner : null);
  const allDone = data.progress.done === data.progress.total;

  const onPrimary = async () => {
    if (active === "company") {
      const r = await save.run();
      if (r) {
        setDirty(false);
        onData(r);
        toast.push({ tone: "success", title: "Đã lưu thông tin doanh nghiệp", detail: "Thay đổi đã được ghi nhật ký." });
        const n = nextAfter(r, "company");
        if (n) setStep(n);
      } else if (save.error && !Object.keys(save.error.fieldErrors ?? {}).length) toast.push({ tone: "danger", title: "Không lưu được", detail: save.error.message });
      return;
    }
    const n = nextAfter(data, active);
    if (n) setStep(n);
  };
  const primaryLabel = active === "company" ? "Lưu và tiếp tục" : "Tiếp tục";
  const primaryReason = active === "company" ? (data.manage_reason ?? requiredMissing) : nextAfter(data, active) ? null : "Không còn bước nào chưa hoàn thành";
  const skipReason = !data.can_manage ? data.manage_reason : !step.optional ? "Bước bắt buộc, không bỏ qua được" : step.status === "done" ? "Bước đã có dữ liệu thật, không cần bỏ qua" : step.status === "skipped" ? "Bước này đã được bỏ qua" : null;

  return (
    <>
      {data.completed_at ? <Notice tone="success" className="mb-4" title={`Đã hoàn tất thiết lập lúc ${dateTime(data.completed_at)}`}>Chế độ mặc định: {AUTONOMY_LABEL[data.default_autonomy] ?? data.default_autonomy}. Các bước còn thiếu vẫn được giữ trong checklist để bổ sung sau.</Notice> : null}
      {result ? (
        <Notice tone="info" className="mb-4" title={result.already_completed ? "Thiết lập đã hoàn tất trước đó" : "Đã hoàn tất thiết lập ở chế độ quan sát"}>
          Không tài khoản nào được nâng mức tự động ({result.autonomy_raised} thay đổi). Phân bố hiện tại: {Object.entries(result.accounts_by_autonomy).map(([k, v]) => `${AUTONOMY_LABEL[k] ?? k} ${v}`).join(", ") || "chưa có tài khoản"}.
          {result.missing_capabilities.length ? ` Năng lực chưa đủ dữ liệu: ${result.missing_capabilities.map((c) => c.label).join("; ")}.` : ""}
        </Notice>
      ) : null}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[280px_minmax(0,1fr)] 2xl:grid-cols-[300px_minmax(0,1fr)_340px]">
        {/* Stepper */}
        <Card title={`Quy trình thiết lập (${data.progress.total} bước)`} bodyClassName="p-3">
          <ol className="relative">
            {data.steps.map((s, i) => {
              const isActive = s.key === active;
              return (
                <li key={s.key} className="relative">
                  {i < data.steps.length - 1 ? <span className={cn("absolute left-[27px] top-12 h-[calc(100%-32px)] w-0.5", s.status === "done" ? "bg-success" : "bg-border")} aria-hidden /> : null}
                  <button type="button" onClick={() => setStep(s.key)} aria-current={isActive ? "step" : undefined} className={cn("relative flex w-full items-start gap-3 rounded-lg px-2 py-3 text-left transition-colors", isActive ? "bg-primary-soft" : "hover:bg-subtle")}>
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold", s.status === "done" ? "border-success bg-success text-white" : isActive ? "border-primary bg-primary text-white" : s.status === "skipped" ? "border-dashed border-warning bg-surface text-warning" : "border-border-strong bg-surface text-muted")}>
                      {s.status === "done" ? <Check className="h-4 w-4" aria-hidden /> : s.status === "skipped" ? <SkipForward className="h-4 w-4" aria-hidden /> : s.index}
                    </span>
                    <span className="min-w-0">
                      <span className={cn("block text-[15px] font-semibold", isActive ? "text-primary" : "text-navy")}>{s.index}. {s.label}</span>
                      <span className={cn("block text-xs", s.status === "done" ? "text-success" : s.status === "skipped" ? "text-warning" : "text-muted")}>
                        {s.status === "done" ? "Hoàn tất" : s.status === "skipped" ? "Đã bỏ qua, còn thiếu" : isActive ? "Đang thực hiện" : "Chưa thực hiện"}{s.optional ? " · Tuỳ chọn" : " · Bắt buộc"}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Card>

        {/* Nội dung bước */}
        <div className="min-w-0 space-y-4">
          {active === "company" ? (
            <Card title="Thông tin doanh nghiệp" icon={<Building className="h-5 w-5" />} subtitle="Cung cấp thông tin cơ bản về doanh nghiệp để cá nhân hoá trải nghiệm.">
              {!data.can_manage ? <Notice tone="info" className="mb-3" title="Chế độ chỉ xem">{data.manage_reason}</Notice> : null}
              {save.error && !Object.keys(fe).length ? <Notice tone="danger" className="mb-3" title="Không lưu được">{save.error.message}</Notice> : null}
              <fieldset disabled={!data.can_manage} className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Tên doanh nghiệp" required htmlFor="c-name" error={err("name")}>
                  <Input id="c-name" value={form.name} onChange={(e) => set("name", e.target.value)} invalid={Boolean(err("name"))} maxLength={160} />
                </Field>
                <Field label="Loại hình doanh nghiệp" htmlFor="c-form" error={err("legal_form")}>
                  <Select id="c-form" value={form.legal_form} onChange={(e) => set("legal_form", e.target.value)}>
                    <option value="">Chọn loại hình</option>
                    {data.options.legal_forms.map((o) => <option key={o} value={o}>{o}</option>)}
                  </Select>
                </Field>
                <Field label="Mã số thuế" htmlFor="c-tax" error={err("tax_code")} hint="10 số hoặc 10 số kèm -xxx">
                  <Input id="c-tax" inputMode="numeric" value={form.tax_code} onChange={(e) => set("tax_code", e.target.value)} invalid={Boolean(err("tax_code"))} maxLength={14} />
                </Field>
                <Field label="Lĩnh vực hoạt động" required htmlFor="c-sector" error={err("sector")}>
                  <Input id="c-sector" list="c-sector-list" value={form.sector} onChange={(e) => set("sector", e.target.value)} invalid={Boolean(err("sector"))} maxLength={120} />
                  <datalist id="c-sector-list">{data.options.sectors.map((o) => <option key={o} value={o} />)}</datalist>
                </Field>
                <Field label="Website" htmlFor="c-web" error={err("website")}>
                  <Input id="c-web" type="url" value={form.website} onChange={(e) => set("website", e.target.value)} placeholder="https://" invalid={Boolean(err("website"))} />
                </Field>
                <Field label="Quy mô nhân sự" htmlFor="c-staff" error={err("staff_size")}>
                  <Select id="c-staff" value={form.staff_size} onChange={(e) => set("staff_size", e.target.value)}>
                    <option value="">Chọn quy mô</option>
                    {data.options.staff_sizes.map((o) => <option key={o} value={o}>{o} nhân sự</option>)}
                  </Select>
                </Field>
                <Field label="Tên pháp lý" htmlFor="c-legal" className="md:col-span-2" error={err("legal_name")}>
                  <Input id="c-legal" value={form.legal_name} onChange={(e) => set("legal_name", e.target.value)} maxLength={200} />
                </Field>
                <Field label="Địa chỉ trụ sở" htmlFor="c-addr" className="md:col-span-2" error={err("address")}>
                  <div className="relative">
                    <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                    <Input id="c-addr" className="pl-9" value={form.address} onChange={(e) => set("address", e.target.value)} maxLength={300} />
                  </div>
                </Field>
                <Field label="Người sở hữu" required htmlFor="c-owner" error={err("owner_user_id")} hint="Chọn từ thành viên đang hoạt động">
                  <Select id="c-owner" value={form.owner_user_id} onChange={(e) => set("owner_user_id", e.target.value)} invalid={Boolean(err("owner_user_id"))}>
                    <option value="">Chọn người sở hữu</option>
                    {data.owner_options.map((o) => <option key={o.user_id} value={o.user_id}>{o.name} · {o.roles.join(", ")}</option>)}
                  </Select>
                </Field>
                <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2 md:pt-6">
                  <p className="flex items-center gap-2 truncate text-muted"><Mail className="h-4 w-4 shrink-0" aria-hidden />{owner?.email ?? "Chưa chọn"}</p>
                  <p className="flex items-center gap-2 text-muted"><Phone className="h-4 w-4 shrink-0" aria-hidden />{owner?.phone_masked ?? "Chưa có"}</p>
                </div>
                <Field label="Múi giờ" required htmlFor="c-tz" error={err("timezone")} hint="Biên ngày của báo cáo theo múi giờ này">
                  <Select id="c-tz" value={form.timezone} onChange={(e) => set("timezone", e.target.value)} invalid={Boolean(err("timezone"))}>
                    {data.options.timezones.map((o) => <option key={o} value={o}>{o === "Asia/Ho_Chi_Minh" ? "(GMT+07:00) Asia/Ho_Chi_Minh" : o}</option>)}
                  </Select>
                </Field>
                <Field label="Tiền tệ" required htmlFor="c-cur" error={err("currency")} hint={data.currency_locked ? data.currency_locked_reason ?? undefined : undefined}>
                  <Select id="c-cur" value={form.currency} disabled={data.currency_locked} onChange={(e) => set("currency", e.target.value)} invalid={Boolean(err("currency"))}>
                    {data.options.currencies.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                  </Select>
                </Field>
              </fieldset>
            </Card>
          ) : (
            <Card title={step.title} icon={STEP_ICON[step.key]} subtitle={step.description} actions={<StatusBadge tone={step.status === "done" ? "success" : step.status === "skipped" ? "warning" : "pending"}>{step.status === "done" ? "Đã có dữ liệu" : step.status === "skipped" ? "Đã bỏ qua" : "Chưa có dữ liệu"}</StatusBadge>}>
              <div className="space-y-3">
                <div className="rounded-md border border-border bg-subtle/40 p-3">
                  <p className="text-xs font-semibold uppercase text-muted">Dữ liệu hiện có</p>
                  <p className="mt-1 text-sm font-semibold text-navy">{step.evidence}</p>
                </div>
                {step.missing ? <Notice tone={step.status === "skipped" ? "warning" : "info"} title="Việc còn thiếu">{step.missing}{step.status === "skipped" ? ". Bỏ qua không được coi là đã có dữ liệu." : ""}</Notice> : null}
                {data.capabilities.filter((c) => c.step === step.key).length ? (
                  <div>
                    <p className="mb-1.5 text-sm font-semibold text-navy">Năng lực phụ thuộc bước này</p>
                    <ul className="space-y-1.5">{data.capabilities.filter((c) => c.step === step.key).map((c) => <CapabilityRow key={c.key} c={c} />)}</ul>
                  </div>
                ) : null}
                {step.href ? (
                  <Link href={step.href} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle">
                    {step.href_label} <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                ) : null}
                <p className="text-xs text-muted">Trạng thái bước được tính từ dữ liệu thật trong hệ thống, không phải từ việc đánh dấu thủ công.</p>
              </div>
            </Card>
          )}
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button size="lg" icon={<SkipForward className="h-4 w-4" />} loading={skip.pending} disabledReason={skipReason} onClick={async () => {
              const r = await skip.run(active);
              if (r) {
                onData(r);
                toast.push({ tone: "info", title: `Đã bỏ qua bước ${step.label}`, detail: "Việc còn thiếu vẫn giữ trong checklist." });
                const n = nextAfter(r, active);
                if (n) setStep(n);
              } else if (skip.error) toast.push({ tone: "danger", title: "Không bỏ qua được", detail: skip.error.message });
            }}>Bỏ qua bước tuỳ chọn</Button>
            <Button size="lg" variant="primary" loading={save.pending} disabledReason={primaryReason} onClick={onPrimary}>
              {primaryLabel} <ArrowRight className="h-4 w-4" aria-hidden />
            </Button>
            <Button size="lg" variant={allDone ? "primary" : "secondary"} icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={data.complete_reason} onClick={() => setConfirmComplete(true)}>
              {data.completed_at ? "Xem lại hoàn tất" : "Hoàn tất thiết lập"}
            </Button>
          </div>
        </div>

        {/* Checklist */}
        <div className="min-w-0 space-y-4 lg:col-span-2 2xl:col-span-1">
          <Card title={`Checklist thiết lập (${data.progress.total} bước)`} icon={<ListChecks className="h-5 w-5" />}>
            <ul className="divide-y divide-border">
              {data.steps.map((s) => (
                <li key={s.key} className="flex items-start gap-3 py-2.5">
                  <span className={cn("mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border-2", s.status === "done" ? "border-success bg-success text-white" : s.status === "skipped" ? "border-dashed border-warning" : "border-border-strong")} aria-hidden>
                    {s.status === "done" ? <Check className="h-3.5 w-3.5" /> : null}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-navy">{s.label}<span className="sr-only">{s.status === "done" ? ": hoàn tất" : s.status === "skipped" ? ": đã bỏ qua" : ": chưa xong"}</span></span>
                    <span className="block text-xs text-muted">{s.evidence}{s.optional ? " (tuỳ chọn)" : ""}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Việc còn thiếu" icon={<Info className="h-5 w-5" />}>
            {data.missing.length ? (
              <ul className="space-y-2">
                {data.missing.map((m) => (
                  <li key={m.step} className="flex items-start gap-2 text-sm">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
                    <span className="min-w-0">
                      <button type="button" onClick={() => setStep(m.step)} className="text-left font-semibold text-navy hover:text-primary">{m.detail ?? m.label}</button>
                      <span className="block text-xs text-muted">{m.label}{m.optional ? " · tuỳ chọn" : " · bắt buộc"}{m.skipped ? " · đã bỏ qua" : ""}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-success">Đã đủ dữ liệu cho cả sáu bước.</p>}
          </Card>
          <Card title="Năng lực theo dữ liệu hiện có" icon={<ShieldCheck className="h-5 w-5" />}>
            <ul className="space-y-2">{data.capabilities.map((c) => <CapabilityRow key={c.key} c={c} />)}</ul>
          </Card>
        </div>
      </div>
      <ConfirmDialog
        open={confirmComplete}
        onClose={() => setConfirmComplete(false)}
        title="Hoàn tất thiết lập"
        confirmLabel={data.completed_at ? "Đóng" : "Hoàn tất ở chế độ quan sát"}
        loading={complete.pending}
        description={
          <div className="space-y-2">
            <p>Hệ thống chỉ bật <b>chế độ quan sát</b> mặc định: đọc số liệu, cảnh báo và đề xuất. Không tài khoản nào được nâng mức tự động; mọi thay đổi trên nền tảng vẫn cần duyệt.</p>
            {data.capabilities.some((c) => !c.ready) ? (
              <div>
                <p className="font-semibold text-navy">Năng lực chưa đủ dữ liệu</p>
                <ul className="list-disc space-y-1 pl-5 text-[13px]">{data.capabilities.filter((c) => !c.ready).map((c) => <li key={c.key}>{c.label}: {c.reason}</li>)}</ul>
              </div>
            ) : null}
          </div>
        }
        onConfirm={async () => {
          if (data.completed_at) {
            setConfirmComplete(false);
            return;
          }
          const r = await complete.run();
          setConfirmComplete(false);
          if (r) {
            setResult(r);
            onData(r.state);
            toast.push({ tone: "success", title: "Đã hoàn tất thiết lập", detail: "Chế độ quan sát mặc định. Việc còn thiếu vẫn giữ trong checklist." });
          } else if (complete.error) {
            toast.push({ tone: "danger", title: "Chưa hoàn tất được", detail: complete.error.message });
            reload();
          }
        }}
      />
    </>
  );
}

function CapabilityRow({ c }: { c: OnbCapability }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {c.ready ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />}
      <span className="min-w-0">
        <span className="block font-semibold text-navy">{c.label} <span className={cn("ml-1 text-xs font-semibold", c.ready ? "text-success" : "text-warning")}>{c.ready ? "Sẵn sàng" : "Chưa đủ dữ liệu"}</span></span>
        <span className="block text-xs text-muted">{c.reason}</span>
      </span>
    </li>
  );
}
