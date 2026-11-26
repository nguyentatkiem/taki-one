"use client";
/**
 * M40 Cá nhân và cài đặt (máy tính: trang cài đặt; điện thoại: tab "Cá nhân"): hồ sơ, trạng thái làm việc, khung giờ yên tĩnh,
 * bảo mật và thiết bị (thu hồi phiên, xác thực 2 lớp, đổi mật khẩu), thông báo theo loại và kênh (id="thong-bao"), ngôn ngữ, giao diện,
 * Lưu theo phiên bản (409 thì tải lại), Đăng xuất, liên kết nhanh Lịch, Tài liệu, Hiệu suất và AI, Trợ lý AI.
 */
import * as React from "react";
import Link from "next/link";
import { Bell, CalendarDays, ChevronRight, FileText, Globe, KeyRound, LineChart, LogOut, Monitor, Moon, Palette, Shield, Smartphone, Sparkles, UserRound } from "lucide-react";
import { Button, Card, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, Toggle, cn, useToast } from "@taki/design-system";
import { api, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { ApiState, PageHeader } from "@/components/page";
import { Avatar, PresenceDot } from "@/components/common";
import { g7Api, useMutate } from "@/components/g7-shared";

type Ch = { in_app: boolean; push: boolean; email: boolean };
interface Prefs { quiet_enabled: boolean; quiet_start: string; quiet_end: string; channels: Record<string, Ch>; hide_on_lockscreen: boolean; enter_to_send: boolean; language: string; appearance: string; version: number; updated_at: string | null }
interface Profile {
  member: { id: string; full_name: string; display_name: string; email: string; title: string | null; employee_code: string | null; department_name: string | null; manager: { display_name: string } | null; avatar_color: string | null; avatar_url: string | null; kind: string; guest_expires_at: string | null; timezone: string; work_hours: string | null; work_location: string | null; bio: string | null; skills: string[]; presence: string; presence_note: string | null; version: number };
  prefs: Prefs;
  categories: { key: string; label: string; description: string; in_app_locked: boolean }[];
  channels: { key: keyof Ch; label: string }[];
  languages: { key: string; label: string; available: boolean; reason?: string }[];
  appearances: { key: string; label: string; available: boolean; reason?: string }[];
  devices: { id: string; device: string; platform: string | null; ip: string | null; created_at: string; last_seen_at: string | null; current: boolean }[];
  security: { mfa_enabled: boolean; mfa_required_by_tenant: boolean; has_password: boolean };
  quiet_hours_note: string;
}

const PRESENCE_OPTIONS = [
  { key: "online", label: "Đang hoạt động" },
  { key: "busy", label: "Đang bận" },
  { key: "in_meeting", label: "Đang họp" },
  { key: "focus", label: "Tập trung" },
  { key: "away", label: "Tạm vắng" },
  { key: "offline", label: "Ẩn (ngoại tuyến)" }
];

function prefsBody(p: Prefs) {
  return { quiet_enabled: p.quiet_enabled, quiet_start: p.quiet_start, quiet_end: p.quiet_end, channels: p.channels, hide_on_lockscreen: p.hide_on_lockscreen, enter_to_send: p.enter_to_send, language: p.language, appearance: p.appearance };
}

export function MeScreen() {
  const profile = useApi<Profile>("/me/profile");
  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title={<><span className="md:hidden">Cá nhân</span><span className="hidden md:inline">Cá nhân và cài đặt</span></>} subtitle="Hồ sơ, trạng thái, giờ yên tĩnh, thiết bị và tuỳ chọn ứng dụng" />
      <ApiState state={profile}>{(p) => <MeBody p={p} reload={profile.reload} />}</ApiState>
    </div>
  );
}

function MeBody({ p, reload }: { p: Profile; reload: () => void }) {
  const { reload: reloadSession } = useSession();
  const toast = useToast();
  const { run, busy, dialog } = useMutate();
  const [form, setForm] = React.useState<Prefs>(p.prefs);
  const [openRow, setOpenRow] = React.useState<string | null>(null);
  const [pwOpen, setPwOpen] = React.useState(false);
  const [profileOpen, setProfileOpen] = React.useState(false);
  React.useEffect(() => { setForm(p.prefs); }, [p.prefs]);
  React.useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash === "#thong-bao") {
      setOpenRow("notify");
      setTimeout(() => document.getElementById("thong-bao")?.scrollIntoView({ block: "start" }), 80);
    }
  }, []);
  const dirty = JSON.stringify(prefsBody(form)) !== JSON.stringify(prefsBody(p.prefs));
  const set = (patch: Partial<Prefs>) => setForm((f) => ({ ...f, ...patch }));
  const setCh = (cat: string, ch: keyof Ch, v: boolean) => setForm((f) => ({ ...f, channels: { ...f.channels, [cat]: { ...(f.channels[cat] ?? { in_app: true, push: true, email: false }), [ch]: v } } }));
  const save = async () => {
    const r = await run("save", (key) => g7Api("PUT", "/me/preferences", { ...prefsBody(form), expected_version: p.prefs.version }, key), { success: "Đã lưu cài đặt", onConflict: reload });
    if (r) { reload(); reloadSession(); }
  };
  const quietInvalid = form.quiet_enabled && form.quiet_start === form.quiet_end ? "Giờ bắt đầu và kết thúc phải khác nhau" : null;
  const crossesMidnight = form.quiet_start > form.quiet_end;
  const setPresence = async (presence: string) => {
    if (await run("presence", (key) => g7Api("POST", "/presence", { presence }, key), { success: "Đã đổi trạng thái làm việc" })) { reload(); reloadSession(); }
  };
  const logout = async () => {
    try {
      await api.post("/auth/logout", {});
    } finally {
      window.location.href = "/login";
    }
  };
  const m = p.member;
  return (
    <div className="grid grid-cols-1 gap-5 pb-24 md:grid-cols-[320px_minmax(0,1fr)] md:pb-0">
      {dialog}
      <div className="min-w-0 space-y-5">
        <Card bodyClassName="flex items-center gap-4 md:flex-col md:items-start">
          <Avatar member={m as any} size={76} />
          <div className="min-w-0">
            <p className="text-xl font-extrabold text-navy">{m.display_name}</p>
            <p className="text-sm text-muted">{m.title ?? (m.kind === "guest" ? "Khách" : "")}</p>
            <p className="break-all text-sm text-muted">{m.email}</p>
            {m.department_name ? <p className="text-xs text-muted">{m.department_name}{m.manager ? ` · Quản lý: ${m.manager.display_name}` : ""}</p> : null}
            {m.kind === "guest" && m.guest_expires_at ? <StatusBadge tone="warning" className="mt-1">Khách, hết hạn {dmy(m.guest_expires_at)}</StatusBadge> : null}
          </div>
        </Card>
        <Card title="Giới thiệu và chuyên môn" actions={<Button size="sm" variant="link" onClick={() => setProfileOpen(true)}>Sửa</Button>}>
          <p className="whitespace-pre-wrap text-sm text-text">{m.bio || <span className="text-muted">Chưa có giới thiệu.</span>}</p>
          {m.skills.length ? <p className="mt-2 flex flex-wrap gap-1">{m.skills.map((s) => <StatusBadge key={s} tone="neutral" icon={false}>{s}</StatusBadge>)}</p> : null}
          <p className="mt-2 text-xs text-muted">Giờ làm việc: {m.work_hours ?? "chưa cập nhật"} · Múi giờ {m.timezone}</p>
        </Card>
        <Card title="Mở nhanh" bodyClassName="p-0">
          <ul className="divide-y divide-border">
            {[
              { href: "/calendar", label: "Lịch", icon: CalendarDays },
              { href: "/documents", label: "Tài liệu", icon: FileText },
              { href: "/me/performance", label: "Hiệu suất và AI", icon: LineChart },
              { href: "/assistant", label: "Trợ lý AI", icon: Sparkles }
            ].map((l) => (
              <li key={l.href}><Link href={l.href} className="flex min-h-12 items-center gap-3 px-5 py-3 text-[15px] font-semibold text-navy hover:bg-subtle"><l.icon className="h-5 w-5 text-primary" aria-hidden /><span className="flex-1">{l.label}</span><ChevronRight className="h-4 w-4 text-muted" aria-hidden /></Link></li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="min-w-0 space-y-5">
        <Card bodyClassName="p-0">
          <ul className="divide-y divide-border">
            <li className="flex flex-wrap items-center gap-3 px-5 py-4">
              <UserRound className="h-5 w-5 text-navy" aria-hidden />
              <label htmlFor="me-presence" className="flex-1 text-[15px] font-semibold text-navy">Trạng thái làm việc</label>
              <span className="flex items-center gap-2"><PresenceDot member={{ presence: m.presence } as any} /><Select id="me-presence" className="w-auto" value={m.presence} disabled={busy === "presence"} onChange={(e) => setPresence(e.target.value)}>{PRESENCE_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</Select></span>
              <p className="w-full pl-8 text-xs text-muted">Trạng thái chỉ thể hiện khả năng liên hệ, không dùng để đánh giá hiệu suất.</p>
            </li>
            <li className="px-5 py-4">
              <button type="button" className="flex w-full items-center gap-3 text-left" aria-expanded={openRow === "quiet"} onClick={() => setOpenRow(openRow === "quiet" ? null : "quiet")}>
                <Moon className="h-5 w-5 text-navy" aria-hidden />
                <span className="flex-1 text-[15px] font-semibold text-navy">Khung giờ yên tĩnh</span>
                <span className="text-sm text-text">{form.quiet_enabled ? `${form.quiet_start} - ${form.quiet_end}${crossesMidnight ? " (hôm sau)" : ""}` : "Đang tắt"}</span>
                <ChevronRight className={cn("h-4 w-4 text-muted transition-transform", openRow === "quiet" && "rotate-90")} aria-hidden />
              </button>
              <p className="mt-1 pl-8 text-xs text-muted">{p.quiet_hours_note}</p>
              {openRow === "quiet" ? (
                <div className="mt-3 grid grid-cols-1 gap-3 pl-8 sm:grid-cols-3">
                  <div className="flex items-center gap-2 sm:col-span-3"><Toggle checked={form.quiet_enabled} onChange={(v) => set({ quiet_enabled: v })} label="Bật khung giờ yên tĩnh" /><span className="text-sm">Bật khung giờ yên tĩnh</span></div>
                  <Field label="Bắt đầu" htmlFor="q-start"><Input id="q-start" type="time" value={form.quiet_start} disabled={!form.quiet_enabled} onChange={(e) => set({ quiet_start: e.target.value })} /></Field>
                  <Field label="Kết thúc" htmlFor="q-end" error={quietInvalid}><Input id="q-end" type="time" value={form.quiet_end} disabled={!form.quiet_enabled} onChange={(e) => set({ quiet_end: e.target.value })} /></Field>
                  <p className="self-end text-xs text-muted">Theo múi giờ {m.timezone}</p>
                </div>
              ) : null}
            </li>
          </ul>
        </Card>

        <Card title="Bảo mật & thiết bị" icon={<Shield className="h-5 w-5" />} bodyClassName="p-0">
          <ul className="divide-y divide-border">
            <li className="px-5 py-4">
              <button type="button" className="flex w-full items-center gap-3 text-left" aria-expanded={openRow === "devices"} onClick={() => setOpenRow(openRow === "devices" ? null : "devices")}>
                <Monitor className="h-5 w-5 text-navy" aria-hidden />
                <span className="flex-1"><span className="block text-[15px] font-semibold text-navy">Thiết bị đã đăng nhập ({p.devices.length})</span><span className="text-xs text-muted">{p.devices.map((d) => `${d.device}${d.current ? " (hiện tại)" : ""}`).join(", ")}</span></span>
                <ChevronRight className={cn("h-4 w-4 text-muted transition-transform", openRow === "devices" && "rotate-90")} aria-hidden />
              </button>
              {openRow === "devices" ? (
                <ul className="mt-3 space-y-2 pl-8">
                  {p.devices.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">{/ios|android/i.test(d.platform ?? "") ? <Smartphone className="h-4 w-4 shrink-0 text-muted" aria-hidden /> : <Monitor className="h-4 w-4 shrink-0 text-muted" aria-hidden />}<span className="min-w-0"><span className="block font-semibold text-navy">{d.device}{d.current ? " · Phiên này" : ""}</span><span className="text-xs text-muted">{d.ip ?? ""} · hoạt động {d.last_seen_at ? `${timeOf(d.last_seen_at)} ${dmy(d.last_seen_at)}` : "chưa rõ"}</span></span></span>
                      <Button size="sm" variant="ghost" loading={busy === `rv:${d.id}`} disabledReason={d.current ? "Dùng Đăng xuất để kết thúc phiên này" : null} onClick={async () => { if (await run(`rv:${d.id}`, (key) => g7Api("POST", `/me/sessions/${d.id}/revoke`, {}, key), { success: "Đã đăng xuất thiết bị" })) reload(); }}>Đăng xuất thiết bị</Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
            <li className="flex items-center gap-3 px-5 py-4">
              <KeyRound className="h-5 w-5 text-navy" aria-hidden />
              <span className="flex-1"><span className="block text-[15px] font-semibold text-navy">Xác thực 2 lớp (2FA)</span><span className="text-xs text-muted">{p.security.mfa_required_by_tenant ? "Doanh nghiệp bắt buộc xác thực 2 lớp" : "Bật/tắt cần xác thực lại"}</span></span>
              <Toggle checked={p.security.mfa_enabled} label="Xác thực 2 lớp" disabled={busy === "mfa" || (p.security.mfa_required_by_tenant && p.security.mfa_enabled)} disabledReason="Doanh nghiệp bắt buộc xác thực 2 lớp" onChange={async (v) => { if (await run("mfa", (key) => g7Api("POST", "/me/mfa", { enabled: v }, key), { success: v ? "Đã bật xác thực 2 lớp" : "Đã tắt xác thực 2 lớp" }, true)) reload(); }} />
            </li>
            <li>
              <button type="button" className="flex min-h-12 w-full items-center gap-3 px-5 py-4 text-left hover:bg-subtle" onClick={() => setPwOpen(true)}>
                <Shield className="h-5 w-5 text-navy" aria-hidden /><span className="flex-1 text-[15px] font-semibold text-navy">Đổi mật khẩu</span><ChevronRight className="h-4 w-4 text-muted" aria-hidden />
              </button>
            </li>
          </ul>
        </Card>

        <Card title="Tuỳ chọn ứng dụng" id="thong-bao" bodyClassName="p-0">
          <ul className="divide-y divide-border">
            <li className="px-5 py-4">
              <button type="button" className="flex w-full items-center gap-3 text-left" aria-expanded={openRow === "notify"} onClick={() => setOpenRow(openRow === "notify" ? null : "notify")}>
                <Bell className="h-5 w-5 text-navy" aria-hidden />
                <span className="flex-1"><span className="block text-[15px] font-semibold text-navy">Thông báo</span><span className="text-xs text-muted">Công việc, nhắc lịch, đề cập, phê duyệt theo kênh</span></span>
                <ChevronRight className={cn("h-4 w-4 text-muted transition-transform", openRow === "notify" && "rotate-90")} aria-hidden />
              </button>
              {openRow === "notify" ? (
                <div className="mt-3 space-y-3 md:pl-8">
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Thông báo theo loại và kênh</caption>
                      <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left font-semibold text-navy">Loại</th>{p.channels.map((c) => <th key={c.key} scope="col" className="px-2 py-2 text-center font-semibold text-navy">{c.label}</th>)}</tr></thead>
                      <tbody>
                        {p.categories.map((cat) => (
                          <tr key={cat.key} className="border-t border-border">
                            <th scope="row" className="px-3 py-2 text-left font-normal"><span className="block font-semibold text-navy">{cat.label}</span><span className="text-xs text-muted">{cat.description}</span></th>
                            {p.channels.map((c) => {
                              const locked = c.key === "in_app" && cat.in_app_locked;
                              const val = locked ? true : Boolean(form.channels[cat.key]?.[c.key]);
                              return <td key={c.key} className="px-2 py-2 text-center"><span className="inline-flex"><Toggle checked={val} label={`${cat.label}: ${c.label}`} disabled={locked} disabledReason="Luôn có trong ứng dụng để không mất yêu cầu cá nhân" onChange={(v) => setCh(cat.key, c.key, v)} /></span></td>;
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-sm"><span><span className="font-semibold text-navy">Ẩn nội dung trên màn hình khoá</span><span className="block text-xs text-muted">Thông báo đẩy chỉ hiện tiêu đề chung</span></span><Toggle checked={form.hide_on_lockscreen} onChange={(v) => set({ hide_on_lockscreen: v })} label="Ẩn nội dung trên màn hình khoá" /></div>
                  <div className="flex items-center justify-between gap-3 text-sm"><span><span className="font-semibold text-navy">Enter để gửi tin</span><span className="block text-xs text-muted">Tắt thì Enter xuống dòng, Ctrl hoặc Cmd + Enter để gửi</span></span><Toggle checked={form.enter_to_send} onChange={(v) => set({ enter_to_send: v })} label="Enter để gửi tin" /></div>
                </div>
              ) : null}
            </li>
            <li className="flex items-center gap-3 px-5 py-4">
              <Globe className="h-5 w-5 text-navy" aria-hidden />
              <label htmlFor="me-lang" className="flex-1 text-[15px] font-semibold text-navy">Ngôn ngữ</label>
              <Select id="me-lang" className="w-auto" value={form.language} onChange={(e) => set({ language: e.target.value })}>{p.languages.map((l) => <option key={l.key} value={l.key} disabled={!l.available}>{l.label}{l.available ? "" : ` (${l.reason ?? "chưa hỗ trợ"})`}</option>)}</Select>
            </li>
            <li className="flex items-center gap-3 px-5 py-4">
              <Palette className="h-5 w-5 text-navy" aria-hidden />
              <label htmlFor="me-appearance" className="flex-1 text-[15px] font-semibold text-navy">Giao diện</label>
              <Select id="me-appearance" className="w-auto" value={form.appearance} onChange={(e) => set({ appearance: e.target.value })}>{p.appearances.map((a) => <option key={a.key} value={a.key} disabled={!a.available}>{a.label}{a.available ? "" : ` (${a.reason ?? "chưa hỗ trợ"})`}</option>)}</Select>
            </li>
          </ul>
        </Card>

        {dirty ? <Notice tone="info">Bạn có thay đổi chưa lưu.</Notice> : null}
        <div className="fixed inset-x-0 bottom-16 z-20 flex gap-2 border-t border-border bg-surface p-3 md:static md:border-0 md:bg-transparent md:p-0">
          <Button variant="primary" size="lg" className="flex-1 md:flex-none" loading={busy === "save"} disabledReason={!dirty ? "Chưa có thay đổi" : quietInvalid} onClick={save}>Lưu</Button>
          <Button variant="secondary" size="lg" icon={<LogOut className="h-4 w-4" />} onClick={logout}>Đăng xuất</Button>
        </div>
        {p.prefs.updated_at ? <p className="text-xs text-muted">Lưu lần cuối {timeOf(p.prefs.updated_at)} {dmy(p.prefs.updated_at)} · phiên bản {p.prefs.version}</p> : null}
      </div>
      {pwOpen ? <PasswordDialog onClose={() => setPwOpen(false)} onDone={(n) => { setPwOpen(false); toast.push({ tone: "success", title: "Đã đổi mật khẩu", detail: n ? `Đã đăng xuất ${n} phiên khác` : undefined }); reload(); }} /> : null}
      {profileOpen ? <ProfileDialog m={m} onClose={() => setProfileOpen(false)} onSaved={() => { setProfileOpen(false); reload(); }} /> : null}
    </div>
  );
}

function PasswordDialog({ onClose, onDone }: { onClose: () => void; onDone: (revoked: number) => void }) {
  const [cur, setCur] = React.useState("");
  const [next, setNext] = React.useState("");
  const [again, setAgain] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const { run, busy, dialog } = useMutate();
  const invalid = !cur ? "Nhập mật khẩu hiện tại" : next.length < 10 ? "Mật khẩu mới tối thiểu 10 ký tự" : !/\d/.test(next) || !/[A-Za-zÀ-ỹ]/.test(next) ? "Mật khẩu mới cần có cả chữ và số" : next !== again ? "Nhập lại mật khẩu mới chưa khớp" : null;
  const submit = async () => {
    setErr(null);
    const r = await run("pw", (key) => g7Api<{ other_sessions_revoked: number }>("POST", "/me/password", { current_password: cur, new_password: next }, key), { handle: (e) => { if (e.fieldErrors?.current_password || e.fieldErrors?.new_password) { setErr(e.message); return true; } return false; } });
    if (r) onDone(r.data.other_sessions_revoked);
  };
  return (
    <Modal open onClose={onClose} title="Đổi mật khẩu" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "pw"} disabledReason={invalid} onClick={submit}>Đổi mật khẩu</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Field label="Mật khẩu hiện tại" htmlFor="pw-cur" error={err}><Input id="pw-cur" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label="Mật khẩu mới" htmlFor="pw-new" hint="Tối thiểu 10 ký tự, có chữ và số"><Input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field label="Nhập lại mật khẩu mới" htmlFor="pw-again"><Input id="pw-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
        <p className="text-xs text-muted">Sau khi đổi, các thiết bị khác sẽ phải đăng nhập lại.</p>
      </div>
    </Modal>
  );
}

function ProfileDialog({ m, onClose, onSaved }: { m: Profile["member"]; onClose: () => void; onSaved: () => void }) {
  const [bio, setBio] = React.useState(m.bio ?? "");
  const [skills, setSkills] = React.useState(m.skills.join(", "));
  const [hours, setHours] = React.useState(m.work_hours ?? "");
  const { run, busy, dialog } = useMutate();
  const list = skills.split(",").map((s) => s.trim()).filter(Boolean);
  return (
    <Modal open onClose={onClose} title="Giới thiệu và chuyên môn" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "pf"} disabledReason={list.length > 12 ? "Tối đa 12 chuyên môn" : list.some((s) => s.length > 40) ? "Mỗi chuyên môn tối đa 40 ký tự" : null} onClick={async () => { if (await run("pf", (key) => g7Api("PATCH", "/me/profile", { bio: bio.trim() || null, skills: list, work_hours: hours.trim() || null, expected_version: m.version }, key), { success: "Đã lưu hồ sơ", onConflict: onSaved })) onSaved(); }}>Lưu</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Field label="Giới thiệu" htmlFor="pf-bio"><Textarea id="pf-bio" rows={4} maxLength={500} value={bio} onChange={(e) => setBio(e.target.value)} /></Field>
        <Field label="Chuyên môn" htmlFor="pf-skills" hint="Cách nhau bằng dấu phẩy; dùng cho tìm kiếm danh bạ"><Input id="pf-skills" value={skills} onChange={(e) => setSkills(e.target.value)} /></Field>
        <Field label="Giờ làm việc" htmlFor="pf-hours"><Input id="pf-hours" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="08:30 - 17:30" /></Field>
        <p className="text-xs text-muted">Hồ sơ không chứa lương, giấy tờ hay dữ liệu nhạy cảm. Họ tên, chức danh, phòng ban do nhân sự cập nhật.</p>
      </div>
    </Modal>
  );
}
