"use client";
/**
 * M31 Quản trị thành viên và quyền: thành viên (tìm, lọc, chọn hàng loạt), ngăn chi tiết (thông tin, phiên đăng nhập, quyền truy cập:
 * vai trò + ma trận Xem/Tạo/Sửa/Xoá/Quản trị), đổi quyền cần xác thực lại và lý do, mời thành viên (khách: hạn ≤ 90 ngày, nhóm chỉ định),
 * vai trò, phòng ban, khách, nghỉ việc và bàn giao (AC15). Điện thoại: ngăn phải thành trang chi tiết có nút quay lại.
 */
import * as React from "react";
import { ArrowLeft, Building2, Check, LogOut, MoreHorizontal, Plus, RotateCcw, ShieldCheck, UserMinus, UserPlus, Users, X } from "lucide-react";
import { AuditTimeline, Button, Card, Checkbox, ConfirmDialog, DataTable, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StatusBadge, Tabs, Textarea, cn, useToast, type Column } from "@taki/design-system";
import { ROLES } from "@taki/contracts";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dmy, timeOf } from "@/lib/format";
import { ApiState, PageHeader } from "@/components/page";
import { Avatar, EmptyHint, MemberPicker, PersonLabel, SearchBox, type MemberLite } from "@/components/common";
import { g7Api, useMutate, useServerNow } from "@/components/g7-shared";

interface RoleRef { key: string; label: string; description: string }
interface Item { id: string; full_name: string; display_name: string; email: string; title: string | null; employee_code: string | null; department_id: string | null; department_name: string | null; avatar_color: string | null; avatar_url: string | null; kind: "employee" | "guest"; status: string; status_label: string; membership_status: string | null; roles: RoleRef[]; guest_company: string | null; guest_expires_at: string | null; last_seen_at: string | null; membership_version: number; member_version: number }
interface ListResp { items: Item[]; counts: { members: number; guests: number; offboarded: number; suspended: number; departments: number; roles: number; invitations_pending: number }; can: { members: boolean; roles: boolean; offboard: boolean } }
interface Matrix { module: string; label: string; view: boolean; create: boolean; edit: boolean; delete: boolean; admin: boolean }
interface Session { id: string; device: string; platform: string | null; ip: string | null; created_at: string; last_seen_at: string | null; current: boolean }
interface Detail extends Item { phone_ext: string | null; work_location: string | null; work_hours: string | null; timezone: string; joined_at: string | null; offboarded_at: string | null; manager: MemberLite | null; valid_to: string | null; permission_matrix: Matrix[]; sessions: Session[]; offboarding: { id: string; status: string; effective_at: string }[]; guest_conversations: { id: string; name: string | null }[]; history: { id: string; action: string; summary: string; reason: string | null; actor_name: string | null; at: string }[]; is_self: boolean }
interface Dep { id: string; code: string; name: string; color: string | null; parent_id: string | null; parent_name: string | null; head: MemberLite | null; member_count: number; version: number }
interface Invite { id: string; email: string; full_name: string | null; roles: RoleRef[]; kind: string; department_name: string | null; title: string | null; guest_expires_at: string | null; status: string; invited_by: MemberLite | null; expires_at: string; created_at: string }
interface RoleCard extends RoleRef { privileged: boolean; member_count: number; matrix: Matrix[] }
interface CaseRow { id: string; member: MemberLite | null; initiated_by: MemberLite | null; status: string; effective_at: string; pending_items: number; created_at: string; completed_at: string | null }
interface CaseDetail { id: string; member: MemberLite | null; initiated_by: MemberLite | null; default_handover: MemberLite | null; reason: string | null; status: string; effective_at: string; steps: { key: string; label: string; status: string; count: number | null; at: string }[]; items: { id: string; object_type: string; title: string; role: string | null; to_member: MemberLite | null; status: string; status_label: string; done_at: string | null; done_by: MemberLite | null; note: string | null; object_exists: boolean; link: string | null; can_transfer: boolean }[] }

type TabKey = "members" | "roles" | "departments" | "guests" | "offboarding";
const ROLE_KEYS = Object.keys(ROLES);
const PRIVILEGED = new Set(["it_admin", "director", "hr", "hr_reviewer"]);
const OBJ_LABEL: Record<string, string> = { task: "Công việc", conversation: "Nhóm chat", document: "Tài liệu", project: "Dự án", scheduled_message: "Tin hẹn giờ", approval: "Phê duyệt", meeting: "Cuộc họp" };
const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = { active: "success", suspended: "warning", offboarded: "neutral", invited: "info" };

export function MembersScreen() {
  const [url, setUrl] = useUrlState({ tab: "members", member: "", case: "" });
  const tab = (["members", "roles", "departments", "guests", "offboarding"].includes(url.tab) ? url.tab : "members") as TabKey;
  const counts = useApi<ListResp>("/admin/members?limit=1");
  const [invite, setInvite] = React.useState<null | "employee" | "guest">(null);
  const c = counts.data?.counts;
  const can = counts.data?.can;
  return (
    <div className="mx-auto max-w-[1440px]">
      <PageHeader
        title="Thành viên và quyền"
        subtitle="Quản lý thành viên, phòng ban, vai trò và quyền truy cập"
        actions={<Button variant="primary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setInvite(tab === "guests" ? "guest" : "employee")} disabledReason={can && !can.members ? "Cần quyền quản trị thành viên" : null}>Mời thành viên</Button>}
      />
      {counts.error ? <ApiState state={counts}>{() => null}</ApiState> : null}
      <Tabs<TabKey>
        className="mb-5"
        value={tab}
        onChange={(v) => setUrl({ tab: v, member: null })}
        tabs={[
          { key: "members", label: `Thành viên (${c?.members ?? "…"})` },
          { key: "roles", label: `Vai trò (${c?.roles ?? "…"})` },
          { key: "departments", label: `Phòng ban (${c?.departments ?? "…"})` },
          { key: "guests", label: `Khách (${c?.guests ?? "…"})` },
          { key: "offboarding", label: "Nghỉ việc và bàn giao" }
        ]}
      />
      {tab === "members" || tab === "guests" ? <MembersTab key={tab} kind={tab === "guests" ? "guest" : "employee"} selected={url.member} onSelect={(id) => setUrl({ member: id || null })} can={can} onChanged={counts.reload} onOpenCase={(id) => setUrl({ tab: "offboarding", case: id, member: null })} /> : null}
      {tab === "roles" ? <RolesTab /> : null}
      {tab === "departments" ? <DepartmentsTab canEdit={Boolean(can?.members)} /> : null}
      {tab === "offboarding" ? <OffboardingTab selected={url.case} onSelect={(id) => setUrl({ case: id || null })} canAct={Boolean(can?.offboard)} /> : null}
      {invite ? <InviteDialog kind={invite} onClose={() => setInvite(null)} onSaved={() => { setInvite(null); counts.reload(); }} /> : null}
    </div>
  );
}

// ============================================================== Thành viên

function MembersTab({ kind, selected, onSelect, can, onChanged, onOpenCase }: { kind: "employee" | "guest"; selected: string; onSelect: (id: string) => void; can: ListResp["can"] | undefined; onChanged: () => void; onOpenCase: (id: string) => void }) {
  const [f, setF] = React.useState({ q: "", department_id: "", role: "", status: "" });
  const [q, setQ] = React.useState("");
  React.useEffect(() => { const t = setTimeout(() => setF((x) => ({ ...x, q })), 250); return () => clearTimeout(t); }, [q]);
  const list = useApi<ListResp>(`/admin/members${qs({ kind, q: f.q, department_id: f.department_id, role: f.role, status: f.status, limit: 200 })}`);
  const deps = useApi<Dep[]>("/admin/departments");
  const [sel, setSel] = React.useState<string[]>([]);
  const [bulk, setBulk] = React.useState<null | "role" | "dept" | "remove">(null);
  const reload = () => { list.reload(); onChanged(); };
  const cols: Column<Item>[] = [
    { key: "name", header: kind === "guest" ? "Khách" : "Thành viên", cell: (r) => <PersonLabel member={{ ...r, kind: r.kind } as any} sub={r.email} /> },
    ...(kind === "guest" ? [{ key: "company", header: "Đơn vị", cell: (r: Item) => r.guest_company ?? "" }] : [{ key: "dep", header: "Phòng ban", cell: (r: Item) => r.department_name ?? <span className="text-muted">Chưa xếp</span> }]),
    { key: "roles", header: "Vai trò", cell: (r) => <span className="flex flex-wrap gap-1">{r.roles.map((x) => <StatusBadge key={x.key} tone={PRIVILEGED.has(x.key) ? "info" : "neutral"} icon={false}>{x.label}</StatusBadge>)}</span> },
    { key: "kind", header: "Loại", cell: (r) => (r.kind === "guest" ? "Khách" : "Nhân viên") },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={STATUS_TONE[r.status] ?? "neutral"}>{r.status_label}</StatusBadge> },
    { key: "exp", header: "Hết hạn (khách)", cell: (r) => (r.guest_expires_at ? dmy(r.guest_expires_at) : <span className="text-muted">Không áp dụng</span>) },
    { key: "menu", header: <span className="sr-only">Chi tiết</span>, cell: (r) => <Button size="sm" variant="ghost" aria-label={`Mở chi tiết ${r.full_name}`} icon={<MoreHorizontal className="h-4 w-4" />} onClick={() => onSelect(r.id)} /> }
  ];
  const showDetail = Boolean(selected);
  return (
    <div className={cn("grid grid-cols-1 gap-5", showDetail && "lg:grid-cols-[minmax(0,1fr)_400px]")}>
      <div className={cn("min-w-0 space-y-4", showDetail && "hidden lg:block")}>
        {kind === "employee" ? <InvitationsCard /> : null}
        <Card bodyClassName="space-y-4">
          <div className="flex flex-wrap gap-3">
            <SearchBox value={q} onChange={setQ} placeholder="Tìm theo tên, email…" className="w-full sm:w-64" />
            {kind === "employee" ? (
              <Select aria-label="Lọc phòng ban" className="w-auto min-w-[170px]" value={f.department_id} onChange={(e) => setF((x) => ({ ...x, department_id: e.target.value }))}>
                <option value="">Tất cả phòng ban</option>
                {(deps.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            ) : null}
            <Select aria-label="Lọc vai trò" className="w-auto min-w-[160px]" value={f.role} onChange={(e) => setF((x) => ({ ...x, role: e.target.value }))}>
              <option value="">Tất cả vai trò</option>
              {ROLE_KEYS.map((k) => <option key={k} value={k}>{ROLES[k].label}</option>)}
            </Select>
            <Select aria-label="Lọc trạng thái" className="w-auto min-w-[160px]" value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))}>
              <option value="">Đang làm việc và tạm khoá</option>
              <option value="active">Đang hoạt động</option>
              <option value="suspended">Tạm khoá</option>
              <option value="offboarded">Đã nghỉ việc</option>
              <option value="all">Tất cả trạng thái</option>
            </Select>
          </div>
          {list.error ? <ApiState state={list}>{() => null}</ApiState> : (
            <DataTable
              columns={cols}
              rows={list.data?.items ?? []}
              rowKey={(r) => r.id}
              loading={list.loading && !list.data}
              selectable={Boolean(can?.members || can?.roles)}
              selected={sel}
              onSelectedChange={setSel}
              isRowSelectable={(r) => r.status !== "offboarded"}
              onRowClick={(r) => onSelect(r.id)}
              caption={kind === "guest" ? "Danh sách khách" : "Danh sách thành viên"}
              empty={<EmptyHint icon={<Users className="h-6 w-6" />} title="Không có thành viên phù hợp bộ lọc" />}
              mobileCard={(r) => (
                <div className="flex items-center justify-between gap-2">
                  <PersonLabel member={r as any} sub={`${r.department_name ?? r.guest_company ?? ""} · ${r.roles.map((x) => x.label).join(", ")}`} />
                  <StatusBadge tone={STATUS_TONE[r.status] ?? "neutral"}>{r.status_label}</StatusBadge>
                </div>
              )}
            />
          )}
          {sel.length ? (
            <div className="sticky bottom-20 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-surface p-3 shadow-card md:bottom-4">
              <span className="text-sm font-semibold text-navy">Đã chọn {sel.length} thành viên</span>
              <Button size="sm" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => setBulk("role")} disabledReason={can?.roles ? null : "Cần quyền quản trị vai trò"}>Đổi vai trò</Button>
              {kind === "employee" ? <Button size="sm" icon={<Building2 className="h-4 w-4" />} onClick={() => setBulk("dept")} disabledReason={can?.members ? null : "Cần quyền quản trị thành viên"}>Chuyển phòng ban</Button> : null}
              <Button size="sm" variant="danger" icon={<UserMinus className="h-4 w-4" />} onClick={() => setBulk("remove")} disabledReason={can?.members ? null : "Cần quyền quản trị thành viên"}>Gỡ khỏi không gian</Button>
              <Button size="sm" variant="ghost" onClick={() => setSel([])}>Bỏ chọn</Button>
            </div>
          ) : null}
        </Card>
      </div>
      {showDetail ? (
        <div className="min-w-0">
          <MemberDetail id={selected} onClose={() => onSelect("")} onChanged={reload} can={can} onOpenCase={onOpenCase} />
        </div>
      ) : null}
      {bulk ? <BulkDialog action={bulk} ids={sel} kind={kind} deps={deps.data ?? []} onClose={() => setBulk(null)} onDone={() => { setBulk(null); setSel([]); reload(); }} /> : null}
    </div>
  );
}

function InvitationsCard() {
  const inv = useApi<Invite[]>("/admin/invitations");
  const { run, busy, dialog } = useMutate();
  const pending = (inv.data ?? []).filter((i) => i.status === "pending");
  if (!pending.length) return null;
  return (
    <Card title={`Lời mời đang chờ (${pending.length})`} subtitle="Lời mời có hạn dùng 7 ngày, gắn doanh nghiệp và vai trò được cấp" bodyClassName="p-0">
      {dialog}
      <ul className="divide-y divide-border">
        {pending.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
            <span className="min-w-0"><span className="font-semibold text-navy">{i.full_name ?? i.email}</span> <span className="text-muted">{i.email}</span><br /><span className="text-xs text-muted">{i.kind === "guest" ? "Khách" : i.department_name ?? ""} · {i.roles.map((r) => r.label).join(", ")} · hết hạn lời mời {dmy(i.expires_at)}</span></span>
            <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" />} loading={busy === i.id} onClick={async () => { if (await run(i.id, (key) => g7Api("DELETE", `/admin/invitations/${i.id}`, undefined, key), { success: "Đã thu hồi lời mời" })) inv.reload(); }}>Thu hồi</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function BulkDialog({ action, ids, kind, deps, onClose, onDone }: { action: "role" | "dept" | "remove"; ids: string[]; kind: "employee" | "guest"; deps: Dep[]; onClose: () => void; onDone: () => void }) {
  const [roles, setRoles] = React.useState<string[]>(kind === "guest" ? ["guest"] : ["employee"]);
  const [dep, setDep] = React.useState("");
  const [reason, setReason] = React.useState("");
  const { run, busy, dialog } = useMutate();
  const toast = useToast();
  const submit = async () => {
    const body = action === "role" ? { member_ids: ids, action: "change_role", roles, reason } : action === "dept" ? { member_ids: ids, action: "move_department", department_id: dep, reason } : { member_ids: ids, action: "suspend", reason };
    const r = await run("bulk", (key) => g7Api<{ ok: number; failed: number; results: { id: string; ok: boolean; error: string | null }[] }>("POST", "/admin/members/bulk", body, key), {}, action === "role");
    if (!r) return;
    const errs = r.data.results.filter((x) => !x.ok);
    toast.push(errs.length ? { tone: "warning", title: `Đã xử lý ${r.data.ok}, không xử lý được ${r.data.failed}`, detail: errs.slice(0, 3).map((e) => e.error).join("; ") } : { tone: "success", title: `Đã xử lý ${r.data.ok} thành viên` });
    onDone();
  };
  const invalid = reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : action === "role" && !roles.length ? "Chọn vai trò" : action === "dept" && !dep ? "Chọn phòng ban" : null;
  return (
    <Modal open onClose={onClose} title={action === "role" ? `Đổi vai trò cho ${ids.length} thành viên` : action === "dept" ? `Chuyển phòng ban ${ids.length} thành viên` : `Gỡ ${ids.length} thành viên khỏi không gian`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant={action === "remove" ? "danger" : "primary"} loading={busy === "bulk"} disabledReason={invalid} onClick={submit}>Xác nhận</Button></>}>
      {dialog}
      <div className="space-y-4">
        {action === "role" ? (
          <>
            <Notice tone="info">Đổi vai trò yêu cầu xác thực lại. Không gỡ được quản trị kỹ thuật cuối cùng; khách chỉ có vai trò Khách.</Notice>
            <RolePicker value={roles} onChange={setRoles} guest={kind === "guest"} />
          </>
        ) : null}
        {action === "dept" ? (
          <Field label="Phòng ban mới" htmlFor="bk-dep"><Select id="bk-dep" value={dep} onChange={(e) => setDep(e.target.value)}><option value="">Chọn phòng ban</option>{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
        ) : null}
        {action === "remove" ? <Notice tone="warning">Tạm khoá tài khoản và thu hồi phiên đăng nhập ngay. Lịch sử được giữ nguyên. Khi nhân viên nghỉ hẳn, dùng Nghỉ việc ở ngăn chi tiết để bàn giao công việc, nhóm và tài liệu.</Notice> : null}
        <Field label="Lý do" htmlFor="bk-reason" required><Textarea id="bk-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function RolePicker({ value, onChange, guest }: { value: string[]; onChange: (v: string[]) => void; guest: boolean }) {
  if (guest) return <p className="text-sm text-muted">Khách chỉ có vai trò Khách; quyền vào nhóm được chỉ định.</p>;
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold text-navy">Vai trò</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {ROLE_KEYS.filter((k) => k !== "guest").map((k) => (
          <Checkbox key={k} label={`${ROLES[k].label}${PRIVILEGED.has(k) ? " (đặc quyền)" : ""}`} description={ROLES[k].description} checked={value.includes(k)} onChange={(v) => onChange(v ? [...value, k] : value.filter((x) => x !== k))} />
        ))}
      </div>
    </fieldset>
  );
}

function MemberDetail({ id, onClose, onChanged, can, onOpenCase }: { id: string; onClose: () => void; onChanged: () => void; can: ListResp["can"] | undefined; onOpenCase: (id: string) => void }) {
  const d = useApi<Detail>(`/admin/members/${id}`);
  const [inner, setInner] = React.useState<"info" | "access">("info");
  const { run, busy, dialog } = useMutate();
  const [confirm, setConfirm] = React.useState<null | "suspend" | "reactivate">(null);
  const [offboard, setOffboard] = React.useState(false);
  const [extend, setExtend] = React.useState(false);
  const reload = () => { d.reload(); onChanged(); };
  return (
    <section className="rounded-lg border border-border bg-surface shadow-card lg:sticky lg:top-4" aria-label="Chi tiết thành viên">
      {dialog}
      <ApiState state={d}>
        {(m) => (
          <>
            <div className="flex items-start gap-3 border-b border-border p-4">
              <Button variant="ghost" className="lg:hidden" aria-label="Quay lại danh sách" icon={<ArrowLeft className="h-4 w-4" />} onClick={onClose} />
              <Avatar member={m as any} size={48} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold text-navy">{m.full_name}</p>
                <p className="text-sm text-muted">{[m.department_name ?? m.guest_company, m.title].filter(Boolean).join(" · ")}</p>
                <p className="mt-1 flex flex-wrap gap-1"><StatusBadge tone={STATUS_TONE[m.status] ?? "neutral"}>{m.status_label}</StatusBadge>{m.kind === "guest" ? <StatusBadge tone="warning">Khách</StatusBadge> : null}</p>
              </div>
              <Button variant="ghost" className="hidden lg:inline-flex" aria-label="Đóng chi tiết" icon={<X className="h-4 w-4" />} onClick={onClose} />
            </div>
            <Tabs className="px-4" value={inner} onChange={setInner} tabs={[{ key: "info", label: "Thông tin" }, { key: "access", label: "Quyền truy cập" }]} />
            <div className="space-y-5 p-4">
              {inner === "info" ? (
                <>
                  <KeyValue items={[
                    { label: "Email", value: <span className="break-all">{m.email}</span> },
                    { label: "Mã nhân viên", value: m.employee_code ?? "Không có" },
                    { label: "Quản lý trực tiếp", value: m.manager?.display_name ?? "Không có" },
                    { label: "Nơi làm việc", value: m.work_location ?? "Chưa cập nhật" },
                    { label: "Giờ làm việc", value: m.work_hours ?? "Chưa cập nhật" },
                    { label: "Ngày vào", value: m.joined_at ? dmy(m.joined_at) : "Chưa cập nhật" },
                    ...(m.kind === "guest" ? [{ label: "Hết hạn khách", value: m.guest_expires_at ? dmy(m.guest_expires_at) : "Chưa đặt" }] : []),
                    ...(m.offboarded_at ? [{ label: "Nghỉ việc từ", value: dmy(m.offboarded_at) }] : [])
                  ]} />
                  {m.kind === "guest" && m.guest_conversations.length ? <p className="text-sm"><span className="font-semibold text-navy">Nhóm được chỉ định: </span>{m.guest_conversations.map((c) => c.name ?? c.id).join(", ")}</p> : null}
                  <div>
                    <h3 className="mb-2 text-sm font-bold text-navy">Phiên đăng nhập ({m.sessions.length})</h3>
                    {m.sessions.length ? (
                      <ul className="space-y-2">
                        {m.sessions.map((s) => (
                          <li key={s.id} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                            <span className="min-w-0"><span className="block truncate font-semibold text-navy">{s.device}{s.current ? " (phiên của bạn)" : ""}</span><span className="text-xs text-muted">{s.ip ?? ""} · hoạt động {s.last_seen_at ? `${timeOf(s.last_seen_at)} ${dmy(s.last_seen_at)}` : "chưa rõ"}</span></span>
                            <Button size="sm" variant="ghost" icon={<LogOut className="h-4 w-4" />} loading={busy === s.id} disabledReason={!can?.members ? "Cần quyền quản trị thành viên" : s.current ? "Dùng Đăng xuất cho phiên của chính bạn" : null} onClick={async () => { if (await run(s.id, (key) => g7Api("POST", `/admin/sessions/${s.id}/revoke`, { reason: "Quản trị thu hồi phiên" }, key), { success: "Đã thu hồi phiên" })) d.reload(); }}>Thu hồi</Button>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Không có phiên đang hoạt động.</p>}
                  </div>
                  {m.offboarding.length ? (
                    <Notice tone="info" title="Hồ sơ nghỉ việc">
                      {m.offboarding.map((o) => <button key={o.id} type="button" className="block text-left text-primary underline" onClick={() => onOpenCase(o.id)}>{o.status === "completed" ? "Đã hoàn tất" : "Đang bàn giao"} · hiệu lực {dmy(o.effective_at)}</button>)}
                    </Notice>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {m.status === "active" ? <Button size="sm" icon={<UserMinus className="h-4 w-4" />} onClick={() => setConfirm("suspend")} disabledReason={!can?.members ? "Cần quyền quản trị thành viên" : m.is_self ? "Không tự khoá tài khoản của mình" : null}>Tạm khoá</Button> : null}
                    {m.status === "suspended" ? <Button size="sm" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setConfirm("reactivate")} disabledReason={can?.members ? null : "Cần quyền quản trị thành viên"}>Mở khoá</Button> : null}
                    {m.kind === "guest" && m.status === "active" ? <Button size="sm" onClick={() => setExtend(true)} disabledReason={can?.members ? null : "Cần quyền quản trị thành viên"}>Đổi hạn khách</Button> : null}
                    {m.status !== "offboarded" && m.kind === "employee" ? <Button size="sm" variant="danger" icon={<LogOut className="h-4 w-4" />} onClick={() => setOffboard(true)} disabledReason={!can?.offboard ? "Cần quyền làm thủ tục nghỉ việc" : m.is_self ? "Không tự làm thủ tục nghỉ việc cho chính mình" : null}>Nghỉ việc</Button> : null}
                  </div>
                  {m.history.length ? (
                    <div>
                      <h3 className="mb-2 text-sm font-bold text-navy">Lịch sử thay đổi</h3>
                      <AuditTimeline items={m.history.map((h) => ({ at: `${timeOf(h.at)} ${dmy(h.at)}`, title: h.summary, actor: h.actor_name ?? undefined, detail: h.reason ? `Lý do: ${h.reason}` : undefined }))} />
                    </div>
                  ) : null}
                </>
              ) : (
                <AccessEditor m={m} canEdit={Boolean(can?.roles) && m.status !== "offboarded"} onSaved={reload} />
              )}
            </div>
            <ConfirmDialog
              open={Boolean(confirm)}
              onClose={() => setConfirm(null)}
              title={confirm === "suspend" ? `Tạm khoá ${m.full_name}` : `Mở khoá ${m.full_name}`}
              description={confirm === "suspend" ? "Thu hồi mọi phiên đăng nhập ngay; dữ liệu và lịch sử được giữ nguyên." : "Thành viên đăng nhập lại được với vai trò hiện có."}
              confirmLabel={confirm === "suspend" ? "Tạm khoá" : "Mở khoá"}
              tone={confirm === "suspend" ? "danger" : "primary"}
              requireReason
              loading={busy === "susp"}
              onConfirm={async (reason) => { if (await run("susp", (key) => g7Api("POST", `/admin/members/${m.id}/${confirm}`, { reason }, key), { success: confirm === "suspend" ? "Đã tạm khoá" : "Đã mở khoá" })) { setConfirm(null); reload(); } }}
            />
            {offboard ? <OffboardDialog m={m} onClose={() => setOffboard(false)} onDone={(caseId) => { setOffboard(false); reload(); onOpenCase(caseId); }} /> : null}
            {extend ? <GuestExpiryDialog m={m} onClose={() => setExtend(false)} onSaved={() => { setExtend(false); reload(); }} /> : null}
          </>
        )}
      </ApiState>
    </section>
  );
}

function AccessEditor({ m, canEdit, onSaved }: { m: Detail; canEdit: boolean; onSaved: () => void }) {
  const [roles, setRoles] = React.useState<string[]>(m.roles.map((r) => r.key));
  const [reason, setReason] = React.useState("");
  const { run, busy, dialog } = useMutate();
  React.useEffect(() => { setRoles(m.roles.map((r) => r.key)); }, [m.roles, m.membership_version]);
  const dirty = roles.slice().sort().join(",") !== m.roles.map((r) => r.key).sort().join(",");
  const save = async () => {
    const r = await run("roles", (key) => g7Api("PATCH", `/admin/members/${m.id}/roles`, { roles, reason: reason.trim(), expected_version: m.membership_version }, key), { success: "Đã đổi vai trò", onConflict: onSaved }, true);
    if (r) { setReason(""); onSaved(); }
  };
  const mark = (v: boolean, label: string) => (v ? <Check className="mx-auto h-4 w-4 text-success" aria-label={`Có quyền ${label}`} /> : <span className="mx-auto block h-3 w-3 rounded-sm border border-border-strong" aria-label={`Không có quyền ${label}`} />);
  return (
    <div className="space-y-4">
      {dialog}
      <div>
        <h3 className="mb-1 text-sm font-bold text-navy">Vai trò hiện tại</h3>
        <p className="flex flex-wrap gap-1">{m.roles.map((r) => <StatusBadge key={r.key} tone="info" icon={false}>{r.label}</StatusBadge>)}</p>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-navy">Ma trận quyền (theo không gian làm việc)</h3>
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <caption className="sr-only">Ma trận quyền theo vai trò</caption>
            <thead className="bg-table-head"><tr>{["Quyền", "Xem", "Tạo", "Sửa", "Xoá", "Quản trị"].map((h) => <th key={h} scope="col" className="px-2 py-2 text-left font-semibold text-navy first:pl-3">{h}</th>)}</tr></thead>
            <tbody>
              {m.permission_matrix.map((x) => (
                <tr key={x.module} className="border-t border-border">
                  <th scope="row" className="px-3 py-2 text-left font-medium text-text">{x.label}</th>
                  <td className="px-2 py-2">{mark(x.view, "Xem")}</td><td className="px-2 py-2">{mark(x.create, "Tạo")}</td><td className="px-2 py-2">{mark(x.edit, "Sửa")}</td><td className="px-2 py-2">{mark(x.delete, "Xoá")}</td><td className="px-2 py-2">{mark(x.admin, "Quản trị")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-xs text-muted">Quyền nội dung (hội thoại, tài liệu, đánh giá cá nhân) kiểm tra riêng theo từng đối tượng; vai trò quản trị không tự cho đọc chat riêng.</p>
      </div>
      {canEdit ? (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <RolePicker value={roles} onChange={setRoles} guest={m.kind === "guest"} />
          <Field label="Lý do thay đổi" htmlFor="ae-reason" required><Textarea id="ae-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <p className="text-xs text-muted">Đổi quyền yêu cầu xác thực lại trong 15 phút gần nhất và được ghi nhật ký.</p>
          <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} loading={busy === "roles"} disabledReason={!dirty ? "Chưa thay đổi vai trò" : !roles.length ? "Chọn ít nhất một vai trò" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null} onClick={save}>Lưu thay đổi quyền</Button>
        </div>
      ) : <p className="text-sm text-muted">Bạn không có quyền sửa vai trò hoặc thành viên đã nghỉ việc.</p>}
    </div>
  );
}

function OffboardDialog({ m, onClose, onDone }: { m: Detail; onClose: () => void; onDone: (caseId: string) => void }) {
  const serverNow = useServerNow();
  const [when, setWhen] = React.useState<"now" | "date">("now");
  const [date, setDate] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [to, setTo] = React.useState<MemberLite[]>(m.manager ? [m.manager] : []);
  const { run, busy, dialog } = useMutate();
  const toast = useToast();
  const today = new Date(serverNow()).toISOString().slice(0, 10);
  const submit = async () => {
    const r = await run("off", (key) => g7Api<{ case_id: string; sessions: number; scheduled_stopped: number; items: number; deferred: boolean }>("POST", `/admin/members/${m.id}/offboard`, { reason: reason.trim(), default_handover_member_id: to[0]?.id ?? null, ...(when === "date" && date ? { effective_at: new Date(`${date}T17:30:00+07:00`).toISOString() } : {}) }, key), {});
    if (!r) return;
    const x = r.data;
    toast.push({ tone: "success", title: x.deferred ? "Đã lên lịch nghỉ việc" : "Đã khoá tài khoản và lập danh sách bàn giao", detail: x.deferred ? "Các bước khoá tài khoản chạy tự động vào ngày hiệu lực." : `Thu hồi ${x.sessions} phiên, dừng ${x.scheduled_stopped} tin hẹn giờ, ${x.items} mục bàn giao. Lịch sử được giữ nguyên.` });
    onDone(x.case_id);
  };
  return (
    <Modal open onClose={onClose} title={`Nghỉ việc: ${m.full_name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="danger" loading={busy === "off"} disabledReason={reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : when === "date" && (!date || date < today) ? "Chọn ngày hiệu lực từ hôm nay" : null} onClick={submit}>Xác nhận nghỉ việc</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Notice tone="warning" title="Điều sẽ xảy ra">
          <ul className="list-disc space-y-0.5 pl-4">
            <li>Khoá tài khoản và thu hồi mọi phiên, đăng nhập lại sẽ thất bại.</li>
            <li>Dừng tin hẹn giờ và quy tắc tự động của người nghỉ (ghi rõ lý do dừng).</li>
            <li>Việc đang mở, nhóm đang sở hữu, tài liệu, dự án, hồ sơ chờ duyệt vào danh sách bàn giao.</li>
            <li>Không xoá lịch sử tin nhắn, công việc, tài liệu; giữ theo chính sách lưu trữ.</li>
          </ul>
        </Notice>
        <SegmentedControl label="Thời điểm hiệu lực" value={when} onChange={setWhen} options={[{ key: "now", label: "Ngay bây giờ" }, { key: "date", label: "Chọn ngày" }]} />
        {when === "date" ? <Field label="Ngày hiệu lực (17:30)" htmlFor="ob-date"><Input id="ob-date" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} /></Field> : null}
        <MemberPicker label="Người nhận bàn giao mặc định" value={to} onChange={(v) => setTo(v.slice(-1))} exclude={[m.id]} />
        <Field label="Lý do" htmlFor="ob-reason" required><Textarea id="ob-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function GuestExpiryDialog({ m, onClose, onSaved }: { m: Detail; onClose: () => void; onSaved: () => void }) {
  const serverNow = useServerNow();
  const today = new Date(serverNow()).toISOString().slice(0, 10);
  const max = new Date(serverNow() + 89 * 86_400_000).toISOString().slice(0, 10);
  const [date, setDate] = React.useState(m.guest_expires_at ? m.guest_expires_at.slice(0, 10) : "");
  const [reason, setReason] = React.useState("");
  const { run, busy, dialog } = useMutate();
  return (
    <Modal open onClose={onClose} title={`Hạn khách: ${m.full_name}`} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "ext"} disabledReason={!date || date <= today || date > max ? "Chọn ngày trong vòng 90 ngày tới" : reason.trim().length < 5 ? "Nhập lý do" : null} onClick={async () => { if (await run("ext", (key) => g7Api("POST", `/admin/members/${m.id}/guest-expiry`, { guest_expires_at: new Date(`${date}T23:59:00+07:00`).toISOString(), reason: reason.trim() }, key), { success: "Đã đổi hạn khách" })) onSaved(); }}>Lưu</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Field label="Hết hạn vào ngày" htmlFor="ge-date" hint="Tối đa 90 ngày kể từ hôm nay"><Input id="ge-date" type="date" min={today} max={max} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Lý do" htmlFor="ge-reason" required><Textarea id="ge-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// ============================================================== Mời thành viên

function InviteDialog({ kind: initialKind, onClose, onSaved }: { kind: "employee" | "guest"; onClose: () => void; onSaved: () => void }) {
  const serverNow = useServerNow();
  const [kind, setKind] = React.useState<"employee" | "guest">(initialKind);
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [roles, setRoles] = React.useState<string[]>(["employee"]);
  const [dep, setDep] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [exp, setExp] = React.useState("");
  const [convs, setConvs] = React.useState<string[]>([]);
  const deps = useApi<Dep[]>("/admin/departments");
  const guestConvs = useApi<{ id: string; name: string | null }[]>(kind === "guest" ? "/admin/guest-conversations" : null);
  const { run, busy, dialog } = useMutate();
  const today = new Date(serverNow()).toISOString().slice(0, 10);
  const max = new Date(serverNow() + 89 * 86_400_000).toISOString().slice(0, 10);
  const privileged = kind === "employee" && roles.some((r) => PRIVILEGED.has(r));
  const invalid = !/^\S+@\S+\.\S+$/.test(email) ? "Nhập email hợp lệ" : name.trim().length < 2 ? "Nhập họ tên" : kind === "employee" && !dep ? "Chọn phòng ban" : kind === "employee" && !roles.length ? "Chọn vai trò" : kind === "guest" && (!exp || exp <= today || exp > max) ? "Khách cần ngày hết hạn trong 90 ngày tới" : kind === "guest" && !convs.length ? "Khách chỉ vào nhóm được chỉ định: chọn ít nhất một nhóm" : null;
  const submit = async () => {
    const body = { email: email.trim(), full_name: name.trim(), kind, roles: kind === "guest" ? ["guest"] : roles, department_id: kind === "employee" ? dep : null, title: title.trim() || null, guest_expires_at: kind === "guest" ? new Date(`${exp}T23:59:00+07:00`).toISOString() : null, conversation_ids: kind === "guest" ? convs : [] };
    const r = await run("inv", (key) => g7Api<{ delivery_note: string }>("POST", "/admin/invitations", body, key), { success: "Đã tạo lời mời" }, privileged);
    if (r) onSaved();
  };
  return (
    <Modal open onClose={onClose} title="Mời thành viên" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<UserPlus className="h-4 w-4" />} loading={busy === "inv"} disabledReason={invalid} onClick={submit}>Gửi lời mời</Button></>}>
      {dialog}
      <div className="space-y-4">
        <SegmentedControl label="Loại thành viên" value={kind} onChange={(v) => { setKind(v); setRoles(v === "guest" ? ["guest"] : ["employee"]); }} options={[{ key: "employee", label: "Nhân viên" }, { key: "guest", label: "Khách ngoài doanh nghiệp" }]} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Email" htmlFor="iv-email" required><Input id="iv-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Họ tên" htmlFor="iv-name" required><Input id="iv-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          {kind === "employee" ? (
            <Field label="Phòng ban" htmlFor="iv-dep" required><Select id="iv-dep" value={dep} onChange={(e) => setDep(e.target.value)}><option value="">Chọn phòng ban</option>{(deps.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          ) : (
            <Field label="Hết hạn quyền khách" htmlFor="iv-exp" required hint="Bắt buộc, tối đa 90 ngày"><Input id="iv-exp" type="date" min={today} max={max} value={exp} onChange={(e) => setExp(e.target.value)} /></Field>
          )}
          <Field label="Chức danh" htmlFor="iv-title"><Input id="iv-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        </div>
        {kind === "employee" ? <RolePicker value={roles} onChange={setRoles} guest={false} /> : (
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-navy">Nhóm được chỉ định</legend>
            {guestConvs.data?.length ? (
              <div className="space-y-1">{guestConvs.data.map((c) => <Checkbox key={c.id} label={c.name ?? c.id} checked={convs.includes(c.id)} onChange={(v) => setConvs((x) => (v ? [...x, c.id] : x.filter((y) => y !== c.id)))} />)}</div>
            ) : <p className="text-sm text-muted">Chưa có nhóm nào bật cho phép khách. Chủ nhóm bật tuỳ chọn này ở cài đặt nhóm.</p>}
          </fieldset>
        )}
        {privileged ? <Notice tone="info">Cấp vai trò đặc quyền cần xác thực lại.</Notice> : null}
        <p className="text-xs text-muted">Lời mời có hạn dùng 7 ngày, gắn với doanh nghiệp và vai trò được cấp. Khách không tìm được danh bạ hay dữ liệu toàn công ty.</p>
      </div>
    </Modal>
  );
}

// ============================================================== Vai trò, phòng ban

function RolesTab() {
  const roles = useApi<RoleCard[]>("/admin/roles");
  return (
    <ApiState state={roles}>
      {(list) => (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.map((r) => (
            <Card key={r.key} title={<span className="flex items-center gap-2">{r.label}{r.privileged ? <StatusBadge tone="info">Đặc quyền</StatusBadge> : null}</span>} subtitle={`${r.member_count} thành viên`}>
              <p className="mb-3 text-sm text-muted">{r.description}</p>
              <ul className="space-y-1 text-sm">
                {r.matrix.map((x) => (
                  <li key={x.module} className="flex items-center justify-between gap-2">
                    <span className="text-text">{x.label}</span>
                    <span className="text-xs text-muted">{[x.view && "Xem", x.create && "Tạo", x.edit && "Sửa", x.delete && "Xoá", x.admin && "Quản trị"].filter(Boolean).join(" · ") || "Không có"}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </ApiState>
  );
}

function DepartmentsTab({ canEdit }: { canEdit: boolean }) {
  const deps = useApi<Dep[]>("/admin/departments");
  const [edit, setEdit] = React.useState<Dep | "new" | null>(null);
  return (
    <Card title="Phòng ban" actions={<Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEdit("new")} disabledReason={canEdit ? null : "Cần quyền quản trị thành viên"}>Thêm phòng ban</Button>} bodyClassName="p-0">
      <ApiState state={deps}>
        {(list) => (
          <DataTable
            columns={[
              { key: "code", header: "Mã", cell: (d) => <span className="font-semibold text-navy">{d.code}</span> },
              { key: "name", header: "Tên phòng ban", cell: (d) => <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-full" style={{ background: d.color ?? "#c5d1e3" }} aria-hidden />{d.name}</span> },
              { key: "head", header: "Trưởng phòng", cell: (d) => <PersonLabel member={d.head as any} size={26} /> },
              { key: "parent", header: "Trực thuộc", cell: (d) => d.parent_name ?? "" },
              { key: "count", header: "Thành viên", align: "right", cell: (d) => d.member_count },
              { key: "act", header: "", cell: (d) => <Button size="sm" variant="ghost" onClick={() => setEdit(d)} disabledReason={canEdit ? null : "Cần quyền quản trị thành viên"}>Sửa</Button> }
            ] as Column<Dep>[]}
            rows={list}
            rowKey={(d) => d.id}
            caption="Danh sách phòng ban"
            mobileCard={(d) => <div className="flex items-center justify-between"><span><span className="font-semibold text-navy">{d.name}</span><span className="block text-xs text-muted">{d.code} · {d.member_count} thành viên · {d.head?.display_name ?? "Chưa có trưởng phòng"}</span></span><Button size="sm" variant="ghost" onClick={() => setEdit(d)} disabledReason={canEdit ? null : "Cần quyền quản trị thành viên"}>Sửa</Button></div>}
          />
        )}
      </ApiState>
      {edit ? <DepDialog dep={edit === "new" ? null : edit} all={deps.data ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); deps.reload(); }} /> : null}
    </Card>
  );
}

function DepDialog({ dep, all, onClose, onSaved }: { dep: Dep | null; all: Dep[]; onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = React.useState(dep?.code ?? "");
  const [name, setName] = React.useState(dep?.name ?? "");
  const [parent, setParent] = React.useState(dep?.parent_id ?? "");
  const [head, setHead] = React.useState<MemberLite[]>(dep?.head ? [dep.head] : []);
  const [color, setColor] = React.useState(dep?.color ?? "#1260E8");
  const { run, busy, dialog } = useMutate();
  const invalid = !dep && !/^[A-Za-z0-9]{2,10}$/.test(code) ? "Mã 2-10 chữ hoặc số" : name.trim().length < 2 ? "Nhập tên phòng ban" : null;
  const save = async () => {
    const body = { name: name.trim(), parent_id: parent || null, head_member_id: head[0]?.id ?? null, color };
    const r = dep
      ? await run("dep", (key) => g7Api("PATCH", `/admin/departments/${dep.id}`, { ...body, expected_version: dep.version }, key), { success: "Đã lưu phòng ban", onConflict: onSaved })
      : await run("dep", (key) => g7Api("POST", "/admin/departments", { ...body, code: code.toUpperCase() }, key), { success: "Đã thêm phòng ban" });
    if (r) onSaved();
  };
  return (
    <Modal open onClose={onClose} title={dep ? `Sửa phòng ban ${dep.name}` : "Thêm phòng ban"} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "dep"} disabledReason={invalid} onClick={save}>Lưu</Button></>}>
      {dialog}
      <div className="space-y-4">
        {!dep ? <Field label="Mã" htmlFor="dp-code" required><Input id="dp-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={10} /></Field> : null}
        <Field label="Tên phòng ban" htmlFor="dp-name" required><Input id="dp-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Trực thuộc" htmlFor="dp-parent"><Select id="dp-parent" value={parent} onChange={(e) => setParent(e.target.value)}><option value="">Không</option>{all.filter((d) => d.id !== dep?.id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
        <MemberPicker label="Trưởng phòng" value={head} onChange={(v) => setHead(v.slice(-1))} />
        <Field label="Màu nhận diện" htmlFor="dp-color"><Input id="dp-color" type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-10 w-20 p-1" /></Field>
      </div>
    </Modal>
  );
}

// ============================================================== Nghỉ việc và bàn giao

function OffboardingTab({ selected, onSelect, canAct }: { selected: string; onSelect: (id: string) => void; canAct: boolean }) {
  const cases = useApi<CaseRow[]>("/admin/offboarding");
  const cur = selected || cases.data?.[0]?.id || "";
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
      <Card title="Hồ sơ nghỉ việc" bodyClassName="p-2" className={cn(selected && "hidden lg:block")}>
        <ApiState state={cases}>
          {(list) => list.length ? (
            <ul className="space-y-1">
              {list.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => onSelect(c.id)} className={cn("flex w-full items-center justify-between gap-2 rounded-lg px-3 py-3 text-left", c.id === cur ? "bg-primary-soft" : "hover:bg-subtle")}>
                    <PersonLabel member={c.member as any} sub={`Hiệu lực ${dmy(c.effective_at)}`} />
                    {c.status === "completed" ? <StatusBadge tone="success">Hoàn tất</StatusBadge> : <StatusBadge tone="warning">{c.pending_items} mục chờ</StatusBadge>}
                  </button>
                </li>
              ))}
            </ul>
          ) : <EmptyHint title="Chưa có hồ sơ nghỉ việc" />}
        </ApiState>
      </Card>
      <div className={cn("min-w-0", !selected && "hidden lg:block")}>
        {selected ? <Button variant="ghost" className="mb-2 lg:hidden" icon={<ArrowLeft className="h-4 w-4" />} onClick={() => onSelect("")}>Danh sách hồ sơ</Button> : null}
        {cur ? <CaseDetailView id={cur} canAct={canAct} onChanged={cases.reload} /> : null}
      </div>
    </div>
  );
}

function CaseDetailView({ id, canAct, onChanged }: { id: string; canAct: boolean; onChanged: () => void }) {
  const d = useApi<CaseDetail>(`/admin/offboarding/${id}`);
  const { run, busy, dialog } = useMutate();
  const [targets, setTargets] = React.useState<Record<string, MemberLite[]>>({});
  const act = async (itemId: string, body: Record<string, unknown>, msg: string) => {
    if (await run(itemId, (key) => g7Api("POST", `/admin/handover/${itemId}`, body, key), { success: msg })) { d.reload(); onChanged(); }
  };
  return (
    <ApiState state={d}>
      {(c) => (
        <Card title={<span className="flex flex-wrap items-center gap-2">Nghỉ việc: {c.member?.full_name ?? ""}{c.status === "completed" ? <StatusBadge tone="success">Hoàn tất</StatusBadge> : <StatusBadge tone="warning">Đang bàn giao</StatusBadge>}</span>} subtitle={`Hiệu lực ${timeOf(c.effective_at)} ${dmy(c.effective_at)} · Người thực hiện ${c.initiated_by?.display_name ?? ""}${c.reason ? ` · Lý do: ${c.reason}` : ""}`}>
          {dialog}
          <div className="space-y-5">
            <ol className="space-y-2">
              {c.steps.map((s) => (
                <li key={s.key} className="flex items-start gap-2 text-sm">
                  {s.status === "done" ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Đã xong" /> : <span className="mt-1 h-3 w-3 shrink-0 rounded-full border-2 border-warning" aria-label="Đang chờ" />}
                  <span>{s.label}{s.count !== null ? ` (${s.count})` : ""}</span>
                </li>
              ))}
              {!c.steps.length ? <li className="text-sm text-muted">Các bước sẽ chạy tự động vào thời điểm hiệu lực.</li> : null}
            </ol>
            <div>
              <h3 className="mb-2 text-sm font-bold text-navy">Danh sách bàn giao ({c.items.length})</h3>
              {c.items.length ? (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {c.items.map((i) => (
                    <li key={i.id} className="space-y-2 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 text-sm">
                          <span className="text-xs font-semibold uppercase text-muted">{OBJ_LABEL[i.object_type] ?? i.object_type}{i.role === "reviewer" ? " · người duyệt" : ""}</span>
                          <span className="block font-semibold text-navy">{i.link ? <a href={i.link} className="hover:underline">{i.title}</a> : i.title}</span>
                          {!i.object_exists ? <span className="text-xs text-muted">Bản ghi gốc không còn trong hệ thống minh hoạ</span> : null}
                        </span>
                        <StatusBadge tone={i.status === "pending" ? "warning" : i.status === "transferred" ? "success" : "neutral"}>{i.status_label}{i.to_member && i.status === "transferred" ? `: ${i.to_member.display_name}` : ""}</StatusBadge>
                      </div>
                      {i.status === "pending" ? (
                        <div className="flex flex-wrap items-end gap-2">
                          {i.can_transfer ? (
                            <div className="min-w-[220px] flex-1"><MemberPicker label="Chuyển cho" value={targets[i.id] ?? (i.to_member ? [i.to_member] : [])} onChange={(v) => setTargets((x) => ({ ...x, [i.id]: v.slice(-1) }))} /></div>
                          ) : null}
                          {i.can_transfer ? <Button size="sm" variant="primary" loading={busy === i.id} disabledReason={!canAct ? "Cần quyền làm thủ tục nghỉ việc" : !(targets[i.id]?.[0] ?? i.to_member) ? "Chọn người nhận" : null} onClick={() => act(i.id, { action: "transfer", to_member_id: (targets[i.id]?.[0] ?? i.to_member)!.id }, "Đã chuyển giao")}>Chuyển giao</Button> : null}
                          <Button size="sm" variant="ghost" disabledReason={canAct ? null : "Cần quyền làm thủ tục nghỉ việc"} onClick={() => act(i.id, { action: "stop" }, "Đã dừng mục này")}>Dừng</Button>
                          <Button size="sm" variant="ghost" disabledReason={canAct ? null : "Cần quyền làm thủ tục nghỉ việc"} onClick={() => act(i.id, { action: "keep" }, "Đã giữ nguyên")}>Giữ nguyên</Button>
                        </div>
                      ) : i.done_at ? <p className="text-xs text-muted">{i.done_by?.display_name ?? ""} · {timeOf(i.done_at)} {dmy(i.done_at)}{i.note ? ` · ${i.note}` : ""}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Không có mục cần bàn giao.</p>}
            </div>
          </div>
        </Card>
      )}
    </ApiState>
  );
}
