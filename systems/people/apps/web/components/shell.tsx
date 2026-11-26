"use client";
/**
 * AppShell theo PEOPLE_01: header 64px (logo, tìm kiếm Ctrl+K, chọn pháp nhân, chuông, tài khoản), sidebar 232px 13 nhóm.
 * Nhóm đang mở hiện các màn con. Dưới 1280px sidebar thu gọn icon; dưới 768px thành drawer.
 * Đổi pháp nhân hoặc doanh nghiệp tải lại toàn trang để bỏ response cũ và cache phạm vi cũ.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3, Bell, Building2, CalendarDays, ChevronDown, Clock, GraduationCap, Home, Landmark, LogOut, Menu, Network, Plane, Search, Settings, ShieldCheck,
  Sparkles, Target, Users, Wallet, X
} from "lucide-react";
import { Button, Field, Input, Modal, cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";

interface NavLeaf { href: string; label: string; perms?: Permission[]; match?: RegExp }
interface NavGroup { key: string; label: string; icon: React.ComponentType<{ className?: string }>; items: NavLeaf[] }

/** 40 màn S01-S40 theo nhóm menu của đặc tả (screen_contracts.json, trường nav). */
export const NAV: NavGroup[] = [
  { key: "overview", label: "Tổng quan", icon: Home, items: [{ href: "/overview", label: "Tổng quan nhân sự", perms: ["overview.read"] }] },
  { key: "people", label: "Nhân sự", icon: Users, items: [
    { href: "/employees", label: "Danh sách nhân sự", perms: ["employee.read"], match: /^\/employees\/[^/]+$/ },
    { href: "/onboarding", label: "Tiếp nhận và thử việc", perms: ["onboarding.manage", "employee.read"] },
    { href: "/contracts", label: "Hợp đồng và hồ sơ", perms: ["contract.read"] },
    { href: "/offboarding", label: "Nghỉ việc và bàn giao", perms: ["offboarding.manage", "employee.read"] },
    { href: "/me", label: "Cổng nhân viên", perms: ["self.portal"] }
  ] },
  { key: "org", label: "Tổ chức", icon: Network, items: [{ href: "/organization", label: "Cơ cấu và định biên", perms: ["org.read"] }] },
  { key: "time", label: "Chấm công", icon: Clock, items: [
    { href: "/attendance", label: "Tổng quan chấm công", perms: ["time.read"] },
    { href: "/attendance/events", label: "Nhật ký chấm công gốc", perms: ["time.read", "audit.read"] },
    { href: "/attendance/exceptions", label: "Ngoại lệ và giải trình", perms: ["time.read", "self.portal"] },
    { href: "/clock", label: "Chấm công di động", perms: ["self.portal"] },
    { href: "/overtime", label: "Làm thêm và công tác", perms: ["time.read", "self.portal"] },
    { href: "/timesheets", label: "Bảng công tháng", perms: ["time.read", "self.portal"] },
    { href: "/time-periods", label: "Khoá kỳ công", perms: ["time.read", "time.close"] }
  ] },
  { key: "shifts", label: "Ca làm", icon: CalendarDays, items: [
    { href: "/shifts", label: "Thư viện ca và quy tắc", perms: ["time.read"] },
    { href: "/rosters", label: "Xếp ca và đổi ca", perms: ["time.read", "roster.manage"] }
  ] },
  { key: "leave", label: "Nghỉ phép", icon: Plane, items: [{ href: "/leave", label: "Nghỉ phép và số dư", perms: ["time.read", "self.portal"] }] },
  { key: "payroll", label: "Tính lương", icon: Wallet, items: [
    { href: "/payroll/runs", label: "Kỳ tính lương", perms: ["payroll.read"], match: /^\/payroll\/runs\// },
    { href: "/payroll/validation", label: "Đối soát và kiểm tra", perms: ["payroll.read"] },
    { href: "/payroll/approval", label: "Phê duyệt và khoá", perms: ["payroll.read"] },
    { href: "/payments", label: "Chi trả và đối soát", perms: ["payroll.read", "treasury.reconcile"] },
    { href: "/payslips", label: "Phiếu lương và khiếu nại", perms: ["payroll.read", "ticket.handle", "self.portal"] },
    { href: "/compensation", label: "Cơ cấu thu nhập", perms: ["comp.read"] },
    { href: "/variable-pay", label: "Thưởng và hoa hồng", perms: ["variable_pay.manage", "variable_pay.approve", "payroll.read"] },
    { href: "/payroll/policies", label: "Chính sách và công thức", perms: ["payroll.read", "policy.manage"] }
  ] },
  { key: "statutory", label: "Thuế & BH", icon: Landmark, items: [
    { href: "/statutory-rules", label: "Bộ quy tắc thuế và BH", perms: ["statutory.read", "rulepack.manage", "rulepack.review"] },
    { href: "/tax-insurance", label: "Hồ sơ thuế, BH, người phụ thuộc", perms: ["statutory.read"] }
  ] },
  { key: "performance", label: "Hiệu suất", icon: Target, items: [
    { href: "/performance/strategy", label: "Chiến lược và OKR", perms: ["performance.read", "self.portal"] },
    { href: "/performance/metrics", label: "Thư viện KPI", perms: ["performance.read"] },
    { href: "/performance/scorecards", label: "Giao KPI và cam kết", perms: ["performance.read", "self.portal"] },
    { href: "/performance/checkins", label: "Check-in và bằng chứng", perms: ["performance.read", "self.portal"] },
    { href: "/performance/reviews", label: "Đánh giá và 360", perms: ["performance.read", "self.portal"] },
    { href: "/performance/calibration", label: "Hiệu chỉnh đánh giá", perms: ["calibration.decide", "performance.manage"] }
  ] },
  { key: "development", label: "Phát triển", icon: GraduationCap, items: [{ href: "/development", label: "Năng lực và phát triển", perms: ["performance.read", "development.manage", "self.portal"] }] },
  { key: "agents", label: "AI Agent", icon: Sparkles, items: [{ href: "/agents", label: "AI Agent và cải tiến", perms: ["agent.read"] }] },
  { key: "reports", label: "Báo cáo", icon: BarChart3, items: [{ href: "/analytics", label: "Phân tích nguồn lực và chi phí", perms: ["analytics.read"] }] },
  { key: "admin", label: "Quản trị", icon: Settings, items: [
    { href: "/approvals", label: "Hộp phê duyệt và uỷ quyền", perms: ["approval.read"] },
    { href: "/settings", label: "Quản trị và bảo vệ dữ liệu", perms: ["settings.read", "audit.read", "privacy.manage"] }
  ] }
];

function isActive(path: string, i: NavLeaf): boolean {
  if (path === i.href) return true;
  if (i.match?.test(path)) return true;
  // /attendance không bắt /attendance/events; các màn con có href riêng
  return false;
}

function Logo({ compact, light }: { compact?: boolean; light?: boolean }) {
  return (
    <Link href="/overview" className="flex items-center gap-2.5" aria-label="TAKI PEOPLE OS, về Tổng quan">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-lg font-black text-white">T</span>
      {compact ? null : <span className={cn("whitespace-nowrap text-lg font-extrabold tracking-tight", light ? "text-white" : "text-navy")}>TAKI PEOPLE OS</span>}
    </Link>
  );
}

function Sidebar({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const path = usePathname();
  const { canAny } = useSession();
  return (
    <nav aria-label="Điều hướng chính" className="space-y-1 py-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.perms || canAny(...i.perms));
        if (!items.length) return null;
        const active = items.some((i) => isActive(path, i));
        const Ico = g.icon;
        return (
          <div key={g.key}>
            <Link href={items[0].href} onClick={onNavigate} aria-current={active && items.length === 1 ? "page" : undefined} title={collapsed ? g.label : undefined} className={cn("mx-2 flex items-center gap-3 rounded-md px-3 py-2 text-[15px] font-medium transition-colors", active ? "bg-primary-soft text-primary" : "text-text hover:bg-subtle", collapsed && "justify-center px-0")}>
              <Ico className="h-[18px] w-[18px] shrink-0" aria-hidden />
              {collapsed ? <span className="sr-only">{g.label}</span> : <span className="truncate">{g.label}</span>}
            </Link>
            {active && !collapsed && items.length > 1 ? (
              <ul className="mb-1 mt-1 space-y-0.5 border-l border-border pl-2" style={{ marginLeft: 30 }}>
                {items.map((i) => {
                  const on = isActive(path, i);
                  return (
                    <li key={i.href}>
                      <Link href={i.href} onClick={onNavigate} aria-current={on ? "page" : undefined} className={cn("block rounded-md px-2.5 py-1.5 text-[13.5px]", on ? "bg-primary text-white font-semibold" : "text-muted hover:bg-subtle hover:text-text")}>
                        {i.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}

interface SearchHit { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; position_title: string | null }

function GlobalSearch() {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [items, setItems] = React.useState<SearchHit[]>([]);
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLInputElement>(null);
  const screens = React.useMemo(() => NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.label }))), []);
  const { canAny } = useSession();
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  React.useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      api.get<{ employees: SearchHit[] }>(`/search?q=${encodeURIComponent(q.trim())}`).then((r) => setItems(r.data.employees)).catch(() => setItems([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  const term = q.trim().toLowerCase();
  const screenHits = term.length >= 2 ? screens.filter((s) => (!s.perms || canAny(...s.perms)) && s.label.toLowerCase().includes(term)).slice(0, 5) : [];
  return (
    <div className="relative w-full max-w-xl">
      <label className="sr-only" htmlFor="global-search">Tìm kiếm nhân sự, màn hình</label>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input ref={ref} id="global-search" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Tìm kiếm nhân sự, hồ sơ, ca làm, bảng lương, KPI..." className="h-10 w-full rounded-md border border-border-strong bg-surface pl-9 pr-16 text-sm placeholder:text-muted focus:border-primary focus:outline-none" />
      <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-border bg-subtle px-1.5 py-0.5 text-[11px] text-muted lg:block">Ctrl + K</kbd>
      {open && (items.length || screenHits.length) ? (
        <ul className="absolute left-0 right-0 top-11 z-50 max-h-80 overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-xl" role="listbox">
          {items.map((i) => (
            <li key={i.employment_id}>
              <button type="button" onMouseDown={() => router.push(`/employees/${i.employment_id}`)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-subtle">
                <span className="truncate text-navy"><b>{i.employee_code}</b> · {i.full_name}</span>
                <span className="shrink-0 text-xs text-muted">{i.unit_name ?? "Nhân sự"}</span>
              </button>
            </li>
          ))}
          {screenHits.map((s) => (
            <li key={s.href}>
              <button type="button" onMouseDown={() => router.push(s.href)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-subtle">
                <span className="truncate text-navy">{s.label}</span>
                <span className="shrink-0 text-xs text-muted">Màn hình · {s.group}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function EntitySwitcher() {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  if (!session?.current) return null;
  const cur = session.current;
  const pick = async (id: string) => {
    try {
      await api.post("/auth/select-entity", { legal_entity_id: id });
      window.location.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const pickTenant = async (id: string) => {
    try {
      await api.post("/auth/select-tenant", { tenant_id: id });
      window.location.href = "/overview";
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} className="flex h-10 min-w-0 items-center gap-2 rounded-md border border-white/30 bg-white/10 px-2 text-sm text-white hover:bg-white/20 sm:px-3">
        <Building2 className="h-4 w-4" aria-hidden />
        <span className="max-w-[96px] truncate font-bold sm:max-w-[180px]">{cur.entity?.short_name ?? cur.tenant.name}</span>
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <div className="absolute right-0 top-12 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-2 shadow-xl">
          <p className="px-2 pb-1 text-xs font-semibold text-muted">{cur.tenant.name} · pháp nhân được giao</p>
          {cur.entities.map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p.id)} className={cn("flex w-full flex-col items-start rounded-md px-2 py-2 text-left text-sm hover:bg-subtle", p.id === cur.entity?.id && "bg-primary-soft")}>
              <span className="font-semibold text-navy">{p.short_name}</span>
              <span className="text-xs text-muted">{p.name}</span>
            </button>
          ))}
          <p className="px-2 pt-2 text-xs text-muted">Phạm vi: {cur.scope.mode === "entity" ? "toàn pháp nhân" : cur.scope.mode === "units" ? "đơn vị được giao" : "chỉ hồ sơ của tôi"} · Vai trò: {cur.role_labels.join(", ")}</p>
          {session.workspaces.length > 1 ? (
            <div className="mt-2 border-t border-border pt-2">
              <p className="px-2 pb-1 text-xs font-semibold text-muted">Đổi doanh nghiệp (dữ liệu tách riêng)</p>
              {session.workspaces.filter((w) => w.tenant_id !== cur.tenant.id).map((w) => (
                <button key={w.tenant_id} type="button" onClick={() => pickTenant(w.tenant_id)} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-subtle">
                  <Building2 className="h-4 w-4 text-muted" aria-hidden />
                  <span className="font-semibold text-navy">{w.name}</span>
                </button>
              ))}
            </div>
          ) : null}
          {err ? <p className="px-2 py-1 text-xs text-danger">{err}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Xác thực lại (MFA demo) cho thao tác nhạy cảm: xuất tệp, đổi tài khoản nhận, duyệt lương. */
export function StepUpDialog({ open, onClose, onVerified }: { open: boolean; onClose: () => void; onVerified: () => void }) {
  const [code, setCode] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demoCode, setDemoCode] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) api.get<{ step_up_demo_code: string | null }>("/auth/demo-users").then((r) => setDemoCode(r.data.step_up_demo_code)).catch(() => undefined);
  }, [open]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setErr(null);
    try {
      await api.post("/auth/step-up", { code });
      onVerified();
      onClose();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Xác thực lại để tiếp tục">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Thao tác nhạy cảm cần xác thực lại trong 15 phút gần nhất.{demoCode ? ` Bản demo: nhập mã ${demoCode}.` : ""}</p>
        <Field label="Mã xác thực" htmlFor="step-up-code" error={err}>
          <Input id="step-up-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} invalid={Boolean(err)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={pending} icon={<ShieldCheck className="h-4 w-4" />}>Xác thực</Button>
        </div>
      </form>
    </Modal>
  );
}

function UserMenu() {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  if (!session) return null;
  const initials = session.user.name.split(" ").filter(Boolean).map((p) => p[0]).slice(-2).join("").toUpperCase();
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} className="flex items-center gap-1.5" aria-label="Tài khoản">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">{initials}</span>
        <ChevronDown className="hidden h-4 w-4 text-white sm:block" aria-hidden />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 top-12 z-50 w-64 rounded-lg border border-border bg-surface p-2 shadow-xl">
          <div className="px-2 pb-2">
            <p className="font-semibold text-navy">{session.user.name}</p>
            <p className="text-xs text-muted">{session.user.email}</p>
            <p className="mt-1 text-xs text-muted">{session.current?.role_labels.join(", ")}</p>
            {session.current?.self ? <p className="mt-1 text-xs text-muted">Hồ sơ: {session.current.self.employee_code}</p> : null}
          </div>
          {session.current?.permissions.includes("self.portal") ? (
            <Link role="menuitem" href="/me" className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-subtle">
              <Users className="h-4 w-4" aria-hidden /> Cổng nhân viên của tôi
            </Link>
          ) : null}
          <button role="menuitem" type="button" onClick={async () => { await api.post("/auth/logout"); window.location.href = "/login"; }} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-danger hover:bg-subtle">
            <LogOut className="h-4 w-4" aria-hidden /> Đăng xuất
          </button>
        </div>
      ) : null}
    </div>
  );
}

function NotificationBell() {
  const [items, setItems] = React.useState<{ id: string; title: string; link: string | null; read_at: string | null }[]>([]);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    api.get<{ id: string; title: string; link: string | null; read_at: string | null }[]>("/notifications").then((r) => setItems(r.data)).catch(() => setItems([]));
  }, []);
  const unread = items.filter((i) => !i.read_at).length;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} className="relative flex h-10 w-10 items-center justify-center rounded-md text-white hover:bg-white/10" aria-label={`Thông báo${unread ? `, ${unread} chưa đọc` : ""}`} aria-expanded={open}>
        <Bell className="h-5 w-5" aria-hidden />
        {unread ? <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-danger" /> : null}
      </button>
      {open ? (
        <div className="absolute right-0 top-12 z-50 w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-2 shadow-xl">
          <p className="px-2 pb-1 text-xs font-semibold text-muted">Thông báo (không chứa số tiền)</p>
          {items.length ? items.map((n) => (
            <Link key={n.id} href={n.link ?? "#"} className={cn("block rounded-md px-2 py-2 text-sm hover:bg-subtle", !n.read_at && "font-semibold text-navy")}>{n.title}</Link>
          )) : <p className="px-2 py-2 text-sm text-muted">Không có thông báo mới</p>}
        </div>
      ) : null}
    </div>
  );
}

function ShellInner({ children }: { children: React.ReactNode }) {
  const [drawer, setDrawer] = React.useState(false);
  const { session } = useSession();
  const path = usePathname();
  React.useEffect(() => setDrawer(false), [path]);
  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[80] focus:rounded focus:bg-primary focus:px-3 focus:py-2 focus:text-white">Bỏ qua điều hướng</a>
      <header className="sticky top-0 z-40 flex h-16 items-center gap-3 bg-navy px-4 text-white md:px-6">
        <button type="button" className="rounded-md p-2 text-white hover:bg-white/10 md:hidden" onClick={() => setDrawer(true)} aria-label="Mở điều hướng">
          <Menu className="h-5 w-5" />
        </button>
        <div className="hidden w-[208px] shrink-0 xl:block"><Logo light /></div>
        <div className="xl:hidden"><Logo compact /></div>
        <div className="mx-2 hidden h-8 w-px bg-white/20 md:block" />
        <div className="hidden flex-1 md:block"><GlobalSearch /></div>
        <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
          {session?.mode === "demo" ? <span className="hidden rounded-full border border-white/30 bg-white/10 px-2 py-1 text-[11px] font-bold text-white lg:inline" title="Dữ liệu minh hoạ; không kết nối máy chấm công, thuế, BH hay ngân hàng thật">CHẾ ĐỘ DEMO</span> : null}
          <EntitySwitcher />
          <NotificationBell />
          <UserMenu />
        </div>
      </header>
      <div className="flex">
        <aside className="sticky top-16 hidden h-[calc(100vh-64px)] w-[72px] shrink-0 overflow-y-auto border-r border-border bg-surface md:block xl:w-[232px]">
          <div className="hidden xl:block"><Sidebar /></div>
          <div className="xl:hidden"><Sidebar collapsed /></div>
        </aside>
        <main id="main" className="min-w-0 flex-1 px-4 py-5 md:px-6 md:py-6">
          {session ? children : <div className="p-10 text-center text-muted" role="status">Đang tải phiên làm việc...</div>}
          <p className="mt-8 text-xs italic text-muted">Số liệu minh hoạ. KPI không tự quyết định lương hoặc kỷ luật. Kết quả tính lương dùng rule pack chưa được chuyên viên xác minh, không dùng để trả lương thật.</p>
        </main>
      </div>
      {drawer ? (
        <div className="fixed inset-0 z-50 bg-navy/40 md:hidden" onClick={() => setDrawer(false)}>
          <div className="h-full w-[280px] overflow-y-auto bg-surface" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Điều hướng">
            <div className="flex h-16 items-center justify-between border-b border-border px-4">
              <Logo />
              <button type="button" onClick={() => setDrawer(false)} aria-label="Đóng điều hướng" className="rounded-md p-2 hover:bg-subtle"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-3"><GlobalSearch /></div>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <ToastProvider>
        <ShellInner>{children}</ShellInner>
      </ToastProvider>
    </SessionProvider>
  );
}
