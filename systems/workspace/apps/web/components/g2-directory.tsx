"use client";
/**
 * M16 Danh bạ và hồ sơ nhân viên (G2): danh sách bên trái (tìm có dấu/không dấu theo tên, email, chức danh, chuyên môn; lọc phòng ban,
 * chức danh, trạng thái; A-Z) và hồ sơ bên phải (Nhắn tin, Gọi, Đặt lịch, thông tin liên hệ được phép, giới thiệu, công việc chung).
 * Điện thoại: danh sách → trang hồ sơ /directory/[id]. Không hiển thị lương, giấy tờ hay dữ liệu nhạy cảm.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CalendarPlus, ChevronDown, ChevronRight, Copy, MapPin, MessageCircle, Network, Pencil, Phone, Search, Users } from "lucide-react";
import { Button, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { Avatar, MemberPicker, PersonLabel, PresenceDot, StatusPill, type MemberLite } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useIsMobile } from "./g2-shared";

interface DirItem { id: string; display_name: string; full_name: string; title: string | null; department: { id: string; name: string } | null; presence: string; presence_label: string; online: boolean; avatar_color: string | null; avatar_url: string | null; kind: "employee" | "guest"; status: string; email: string | null }
interface DirList { items: DirItem[]; total: number; facets: { departments: { id: string; name: string; count: number }[]; titles: { title: string; count: number }[]; statuses: { key: string; label: string }[] } }
interface Profile {
  id: string; employee_code: string | null; full_name: string; display_name: string; avatar_url: string | null; avatar_color: string | null; title: string | null; department: { id: string; name: string; code: string } | null;
  branch: { id: string; name: string; address: string | null } | null; work_location: string | null; manager: MemberLite | null; direct_reports: MemberLite[]; timezone: string; work_hours: string | null;
  contact_methods: { key: string; label: string }[]; email: string | null; phone_ext: string | null; bio: string | null; skills: string[]; status: string; presence: string; presence_label: string; presence_note: string | null; online: boolean;
  joined_at: string | null; shared_tasks: { id: string; code: string; title: string; status: string; status_label: string; due_at: string | null; progress: number; project_name: string | null; assignee: MemberLite | null }[];
  is_self: boolean; can: { message: boolean; call: boolean; schedule: boolean; edit_self: boolean; manage: boolean }; version: number | null; note: string;
}

const DEPT_TONE = ["bg-primary-soft text-primary", "bg-success-soft text-success", "bg-warning-soft text-warning", "bg-ai-soft text-ai", "bg-cyan-soft text-cyan", "bg-danger-soft text-danger"];
function deptClass(id: string | undefined): string {
  if (!id) return "bg-subtle text-muted";
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return DEPT_TONE[h % DEPT_TONE.length];
}

export function DirectoryScreen() {
  const mobile = useIsMobile();
  const router = useRouter();
  const [u, setU] = useUrlState({ q: "", department_id: "", title: "", status: "", sort: "name", id: "" });
  const [qInput, setQInput] = React.useState(u.q);
  const [orgOpen, setOrgOpen] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => { if (qInput !== u.q) setU({ q: qInput || null }); }, 250);
    return () => clearTimeout(t);
  }, [qInput, u.q, setU]);
  const state = useApi<DirList>(`/directory${qs({ q: u.q, department_id: u.department_id, title: u.title, status: u.status, sort: u.sort, limit: 200 })}`);
  const selected = u.id || state.data?.items[0]?.id || "";
  const pick = (id: string) => (mobile ? router.push(`/directory/${id}`) : setU({ id }));
  return (
    <div>
      <PageHeader title="Danh bạ nhân sự" subtitle="Tìm đồng nghiệp theo tên, email, chức danh hoặc chuyên môn (có dấu hoặc không dấu)" actions={<Button icon={<Network className="h-4 w-4" />} onClick={() => setOrgOpen(true)}>Sơ đồ tổ chức</Button>} />
      <div className="mb-3 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3 shadow-card">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <input aria-label="Tìm theo tên, email hoặc chức danh" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Tìm theo tên, email hoặc chức danh…" className="h-10 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-sm outline-none focus:border-primary" />
        </div>
        <Field label="Phòng ban" htmlFor="dir-dept" className="w-44">
          <Select id="dir-dept" value={u.department_id} onChange={(e) => setU({ department_id: e.target.value || null })}>
            <option value="">Tất cả</option>
            {(state.data?.facets.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name} ({d.count})</option>)}
          </Select>
        </Field>
        <Field label="Chức danh" htmlFor="dir-title" className="w-48">
          <Select id="dir-title" value={u.title} onChange={(e) => setU({ title: e.target.value || null })}>
            <option value="">Tất cả</option>
            {(state.data?.facets.titles ?? []).map((t) => <option key={t.title} value={t.title}>{t.title} ({t.count})</option>)}
          </Select>
        </Field>
        <Field label="Trạng thái" htmlFor="dir-status" className="w-44">
          <Select id="dir-status" value={u.status} onChange={(e) => setU({ status: e.target.value || null })}>
            <option value="">Tất cả</option>
            <option value="available">Có thể liên hệ</option>
            {(state.data?.facets.statuses ?? []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
        <section aria-label="Danh sách nhân sự" className="min-w-0 rounded-lg border border-border bg-surface shadow-card">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <p className="text-sm font-bold text-navy">Danh sách ({state.data?.total ?? 0})</p>
            <label className="flex items-center gap-1 text-sm text-muted" htmlFor="dir-sort"><span className="sr-only">Sắp xếp</span>
              <select id="dir-sort" value={u.sort} onChange={(e) => setU({ sort: e.target.value === "name" ? null : e.target.value })} className="h-9 rounded border border-border bg-surface px-2 text-sm text-navy">
                <option value="name">A - Z</option>
                <option value="-name">Z - A</option>
                <option value="department">Theo phòng ban</option>
              </select>
            </label>
          </div>
          <ApiState state={state} skeletonRows={8}>
            {(d) => d.items.length ? (
              <ul className="max-h-[calc(100vh-300px)] min-h-[200px] overflow-y-auto p-2">
                {d.items.map((m) => {
                  const active = !mobile && m.id === selected;
                  return (
                    <li key={m.id}>
                      <button type="button" onClick={() => pick(m.id)} aria-current={active ? "true" : undefined} className={cn("flex min-h-[56px] w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left", active ? "bg-primary-soft" : "hover:bg-subtle")}>
                        <span className="relative"><Avatar member={m} size={40} /><PresenceDot member={m} className="absolute -bottom-0.5 -right-0.5" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-navy">{m.display_name}</span>
                          <span className="block truncate text-xs text-muted">{m.title ?? ""}</span>
                        </span>
                        {m.department ? <span className={cn("shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold", deptClass(m.department.id))}>{m.department.name}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : <EmptyState title="Không tìm thấy người phù hợp" description="Thử tìm không dấu, theo email hoặc bỏ bớt bộ lọc." icon={<Users className="h-6 w-6" />} />}
          </ApiState>
        </section>
        {!mobile ? (
          <section aria-label="Hồ sơ nhân viên" className="min-w-0">
            {selected ? <ProfilePanel key={selected} id={selected} onChanged={state.reload} /> : <div className="rounded-lg border border-border bg-surface p-6 shadow-card"><EmptyState title="Chọn một người để xem hồ sơ" icon={<Users className="h-6 w-6" />} /></div>}
          </section>
        ) : null}
      </div>
      <OrgDrawer open={orgOpen} onClose={() => setOrgOpen(false)} onPick={(id) => { setOrgOpen(false); pick(id); }} />
    </div>
  );
}

/** Trang hồ sơ riêng (điện thoại hoặc liên kết trực tiếp). */
export function ProfileScreen({ id }: { id: string }) {
  return (
    <div>
      <Link href="/directory" className="mb-3 inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-navy hover:text-primary"><ArrowLeft className="h-4 w-4" aria-hidden />Danh bạ</Link>
      <ProfilePanel id={id} />
    </div>
  );
}

export function ProfilePanel({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const state = useApi<Profile>(`/directory/${id}`);
  return (
    <ApiState state={state} skeletonRows={8}>
      {(p) => <ProfileBody p={p} reload={() => { state.reload(); onChanged?.(); }} />}
    </ApiState>
  );
}

function ProfileBody({ p, reload }: { p: Profile; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [editOpen, setEditOpen] = React.useState(false);
  const [adminOpen, setAdminOpen] = React.useState(false);
  const dm = useAction(async (key: string) => api.post<{ id: string }>("/conversations/dm", { member_id: p.id }, key));
  const message = async () => {
    const r = await dm.run();
    if (r?.data?.id) router.push(`/chat/${r.data.id}`);
  };
  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); toast.push({ tone: "success", title: `Đã sao chép ${label}` }); } catch { toast.push({ tone: "info", title: text }); }
  };
  const offboarded = p.status !== "active";
  const info = [
    { label: "Mã nhân viên", value: p.employee_code ?? "N/A" },
    { label: "Phòng ban", value: p.department?.name ?? "N/A" },
    { label: "Quản lý trực tiếp", value: p.manager ? <PersonLabel member={p.manager} size={24} href={`/directory/${p.manager.id}`} /> : "Không có" },
    { label: "Email công việc", value: p.email ? <span className="inline-flex items-center gap-1.5"><a href={`mailto:${p.email}`} className="text-primary hover:underline">{p.email}</a><button type="button" onClick={() => copy(p.email!, "email")} className="rounded p-1 text-muted hover:bg-subtle" aria-label="Sao chép email"><Copy className="h-3.5 w-3.5" /></button></span> : "Không công khai" },
    { label: "Số nội bộ", value: p.phone_ext ?? "Không công khai" },
    { label: "Địa điểm làm việc", value: [p.work_location, p.branch?.address].filter(Boolean).join(" · ") || "N/A" },
    { label: "Múi giờ", value: p.timezone === "Asia/Ho_Chi_Minh" ? "Giờ Việt Nam (GMT+7)" : p.timezone },
    { label: "Giờ làm việc", value: p.work_hours ?? "Chưa cập nhật" },
    { label: "Liên hệ được phép", value: p.contact_methods.map((c) => c.label).join(", ") || "Không có" }
  ];
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar member={p} size={76} />
          <div className="min-w-0 flex-1">
            <h2 className="text-2xl font-extrabold text-navy">{p.display_name}</h2>
            <p className="text-sm text-muted">{p.full_name}</p>
            <p className="mt-1 flex items-center gap-1.5 text-sm"><PresenceDot member={p} /><span className="text-navy">{p.presence_label}</span>{p.presence_note ? <span className="text-muted">· {p.presence_note}</span> : null}</p>
            <p className="mt-0.5 text-sm font-semibold text-navy">{p.title}</p>
          </div>
          {offboarded ? <StatusBadge tone="neutral">Đã nghỉ việc</StatusBadge> : null}
        </div>
        <p className="mt-2 text-xs text-muted">Trạng thái chỉ thể hiện khả năng liên hệ, không dùng đánh giá hiệu suất.</p>
        {!p.is_self ? (
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Button variant="primary" size="lg" icon={<MessageCircle className="h-4 w-4" />} loading={dm.pending} disabledReason={p.can.message ? null : offboarded ? "Nhân viên đã nghỉ việc" : "Người này không nhận tin nhắn"} onClick={message}>Nhắn tin</Button>
            {p.can.call && p.phone_ext ? (
              <a href={`tel:${p.phone_ext}`} className="inline-flex h-12 items-center justify-center gap-2 rounded-md border border-border-strong bg-surface px-5 text-[15px] font-semibold text-navy hover:bg-subtle"><Phone className="h-4 w-4" aria-hidden />Gọi {p.phone_ext}</a>
            ) : (
              <Button size="lg" icon={<Phone className="h-4 w-4" />} disabledReason={offboarded ? "Nhân viên đã nghỉ việc" : "Không có phương thức gọi được phép"}>Gọi</Button>
            )}
            {p.can.schedule ? (
              <Link href={`/meetings/new?attendees=${encodeURIComponent(p.id)}`} className="inline-flex h-12 items-center justify-center gap-2 rounded-md border border-border-strong bg-surface px-5 text-[15px] font-semibold text-navy hover:bg-subtle"><CalendarPlus className="h-4 w-4" aria-hidden />Đặt lịch</Link>
            ) : <Button size="lg" icon={<CalendarPlus className="h-4 w-4" />} disabledReason="Nhân viên đã nghỉ việc">Đặt lịch</Button>}
          </div>
        ) : <Notice tone="info" className="mt-4">Đây là hồ sơ của bạn. Bạn có thể cập nhật giới thiệu, chuyên môn và giờ làm việc.</Notice>}
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-bold text-navy">Thông tin</h3>
            {p.can.manage && !offboarded ? <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setAdminOpen(true)}>Sửa tổ chức</Button> : null}
          </div>
          <KeyValue items={info} />
        </div>
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="font-bold text-navy">Giới thiệu</h3>
              {(p.can.edit_self || p.can.manage) && !offboarded ? <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setEditOpen(true)}>Sửa</Button> : null}
            </div>
            <p className="whitespace-pre-wrap rounded-md bg-subtle px-3 py-2 text-sm text-text">{p.bio || "Chưa có giới thiệu."}</p>
            {p.skills.length ? (
              <div className="mt-3">
                <p className="mb-1 text-xs font-semibold text-muted">Chuyên môn</p>
                <ul className="flex flex-wrap gap-1.5">{p.skills.map((s) => <li key={s} className="rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-semibold text-primary">{s}</li>)}</ul>
              </div>
            ) : null}
          </div>
          {p.direct_reports.length ? (
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
              <h3 className="mb-2 font-bold text-navy">Cấp dưới trực tiếp ({p.direct_reports.length})</h3>
              <ul className="grid gap-2 sm:grid-cols-2">{p.direct_reports.map((m) => <li key={m.id}><PersonLabel member={m} size={28} href={`/directory/${m.id}`} /></li>)}</ul>
            </div>
          ) : null}
        </div>
      </div>
      <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
        <h3 className="mb-1 font-bold text-navy">{p.is_self ? "Công việc của bạn" : "Công việc chung bạn được xem"}</h3>
        <p className="mb-2 text-xs text-muted">Chỉ gồm công việc bạn có quyền xem; sơ đồ tổ chức không tự cấp quyền đọc chat hay công việc.</p>
        {p.shared_tasks.length ? (
          <ul className="divide-y divide-border">
            {p.shared_tasks.map((t) => (
              <li key={t.id}>
                <Link href={`/tasks/${t.id}`} className="flex flex-wrap items-center gap-2 py-2 hover:bg-subtle">
                  <span className="text-xs font-semibold text-muted">{t.code}</span>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-navy">{t.title}</span>
                  {t.project_name ? <span className="text-xs text-muted">{t.project_name}</span> : null}
                  {t.due_at ? <span className="text-xs text-muted">Hạn {dmy(t.due_at)}</span> : null}
                  <StatusPill status={t.status} label={t.status_label} />
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có công việc chung trong phạm vi bạn được xem.</p>}
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted"><MapPin className="h-3.5 w-3.5" aria-hidden />{p.note}{p.joined_at ? ` Ngày vào: ${dmy(p.joined_at)}.` : ""}</p>
      {editOpen ? <EditSelfModal p={p} onClose={() => setEditOpen(false)} onSaved={reload} /> : null}
      {adminOpen ? <EditAdminModal p={p} onClose={() => setAdminOpen(false)} onSaved={reload} /> : null}
    </div>
  );
}

function EditSelfModal({ p, onClose, onSaved }: { p: Profile; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [bio, setBio] = React.useState(p.bio ?? "");
  const [skills, setSkills] = React.useState(p.skills.join(", "));
  const [hours, setHours] = React.useState(p.work_hours ?? "");
  const save = useAction(async (key: string) => api.patch(`/directory/${p.id}`, { bio: bio.trim() || null, skills: skills.split(",").map((s) => s.trim()).filter(Boolean), work_hours: hours.trim() || null, expected_version: p.version }, key));
  const submit = async () => {
    const r = await save.run();
    if (r) { toast.push({ tone: "success", title: "Đã cập nhật hồ sơ" }); onSaved(); onClose(); }
    else if (save.error?.code === "VERSION_CONFLICT") onSaved();
  };
  return (
    <Modal open onClose={onClose} title="Sửa giới thiệu" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={p.version === null ? "Không có quyền sửa" : null} onClick={submit}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Giới thiệu" htmlFor="ed-bio" hint="Tối đa 600 ký tự"><Textarea id="ed-bio" rows={4} maxLength={600} value={bio} onChange={(e) => setBio(e.target.value)} /></Field>
        <Field label="Chuyên môn (ngăn cách bằng dấu phẩy)" htmlFor="ed-skills"><Input id="ed-skills" value={skills} onChange={(e) => setSkills(e.target.value)} /></Field>
        <Field label="Giờ làm việc" htmlFor="ed-hours"><Input id="ed-hours" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="08:30 - 17:30" /></Field>
      </div>
    </Modal>
  );
}

function EditAdminModal({ p, onClose, onSaved }: { p: Profile; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const ref = useApi<{ departments: { id: string; name: string }[] }>("/reference");
  const [title, setTitle] = React.useState(p.title ?? "");
  const [dept, setDept] = React.useState(p.department?.id ?? "");
  const [mgr, setMgr] = React.useState<MemberLite[]>(p.manager ? [p.manager] : []);
  const [reason, setReason] = React.useState("");
  const save = useAction(async (key: string) => api.patch(`/directory/${p.id}`, { title: title.trim(), department_id: dept || undefined, manager_id: mgr[0]?.id ?? null, expected_version: p.version, reason: reason.trim() || undefined }, key));
  const submit = async () => {
    const r = await save.run();
    if (r) { toast.push({ tone: "success", title: "Đã cập nhật thông tin tổ chức", detail: "Thay đổi được ghi nhật ký" }); onSaved(); onClose(); }
    else if (save.error?.code === "VERSION_CONFLICT") onSaved();
  };
  return (
    <Modal open onClose={onClose} title={`Sửa thông tin tổ chức: ${p.full_name}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={title.trim().length < 2 ? "Nhập chức danh" : reason.trim().length < 5 ? "Nhập lý do (ghi nhật ký)" : null} onClick={submit}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Chức danh" htmlFor="ad-title" required><Input id="ad-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Phòng ban" htmlFor="ad-dept">
          <Select id="ad-dept" value={dept} onChange={(e) => setDept(e.target.value)}>
            {(ref.data?.departments ?? (p.department ? [p.department] : [])).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Field>
        <MemberPicker label="Quản lý trực tiếp" value={mgr} onChange={setMgr} exclude={[p.id]} />
        <Field label="Lý do thay đổi" htmlFor="ad-reason" required><Input id="ad-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Notice tone="info">Đổi quản lý hoặc phòng ban không tự cấp quyền đọc chat cá nhân.</Notice>
      </div>
    </Modal>
  );
}

interface OrgNode { member: MemberLite; manager_id: string | null; department_id: string | null; reports: number }

function OrgDrawer({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (id: string) => void }) {
  const state = useApi<{ nodes: OrgNode[]; departments: { id: string; name: string }[]; note: string }>(open ? "/directory/org" : null);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const toggle = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const render = (nodes: OrgNode[], all: OrgNode[], depth: number): React.ReactNode => (
    <ul className={cn(depth > 0 && "ml-4 border-l border-border pl-3")}>
      {nodes.map((n) => {
        const kids = all.filter((x) => x.manager_id === n.member.id);
        const isOpen = !collapsed.has(n.member.id);
        return (
          <li key={n.member.id} className="py-0.5">
            <div className="flex items-center gap-1">
              {kids.length ? <button type="button" onClick={() => toggle(n.member.id)} className="grid h-8 w-8 place-items-center rounded text-muted hover:bg-subtle" aria-label={`${isOpen ? "Thu gọn" : "Mở"} cấp dưới của ${n.member.display_name}`} aria-expanded={isOpen}>{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button> : <span className="w-8" />}
              <button type="button" onClick={() => onPick(n.member.id)} className="min-w-0 flex-1 rounded px-1 py-1 text-left hover:bg-subtle"><PersonLabel member={n.member} size={28} sub={`${n.member.title ?? ""}${kids.length ? ` · ${kids.length} cấp dưới` : ""}`} /></button>
            </div>
            {kids.length && isOpen ? render(kids, all, depth + 1) : null}
          </li>
        );
      })}
    </ul>
  );
  return (
    <Drawer open={open} onClose={onClose} title="Sơ đồ tổ chức" width={560}>
      <ApiState state={state} skeletonRows={8}>
        {(d) => (
          <div className="space-y-3">
            <Notice tone="info">{d.note}</Notice>
            {render(d.nodes.filter((n) => !n.manager_id), d.nodes, 0)}
          </div>
        )}
      </ApiState>
    </Drawer>
  );
}
