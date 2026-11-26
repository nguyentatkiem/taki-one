"use client";
/**
 * AppShell: header 64px trắng, sidebar 240px trắng. Dưới 1200px sidebar thu gọn icon; dưới 768px thành drawer.
 * Đổi doanh nghiệp tải lại toàn trang để xoá selection và cache scope cũ (T64).
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell, BrainCircuit, Building2, Boxes, ChartNoAxesColumn, Layers, Megaphone, Filter, TriangleAlert, CircleCheckBig, Zap, Shuffle, Image as ImageIcon, FlaskConical,
  Bot, Settings, Search, ChevronDown, Menu, X, LogOut, Smartphone, Database, ShieldCheck, Activity, Rocket, Home
} from "lucide-react";
import { cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";

interface NavItem { href: string; label: string; icon: React.ComponentType<{ className?: string }>; perm?: Permission; match?: string[] }
const NAV: { group: string; items: NavItem[] }[] = [
  { group: "Điều hành", items: [
    { href: "/overview", label: "Tổng quan", icon: Home, perm: "overview.read" },
    { href: "/organizations", label: "Doanh nghiệp", icon: Building2, perm: "overview.read" },
    { href: "/knowledge", label: "Bộ não doanh nghiệp", icon: BrainCircuit, perm: "knowledge.read" },
    { href: "/products", label: "Sản phẩm", icon: Boxes, perm: "product.read" }
  ] },
  { group: "Quảng cáo", items: [
    { href: "/goals", label: "KPI & ngân sách", icon: ChartNoAxesColumn, perm: "goal.read" },
    { href: "/ad-accounts", label: "Tài khoản quảng cáo", icon: Layers, perm: "account.read", match: ["/connections"] },
    { href: "/campaigns", label: "Chiến dịch", icon: Megaphone, perm: "campaign.read" },
    { href: "/revenue", label: "Phễu & doanh thu", icon: Filter, perm: "revenue.read" },
    { href: "/alerts", label: "Cảnh báo", icon: TriangleAlert, perm: "alert.read" }
  ] },
  { group: "AI & nội dung", items: [
    { href: "/recommendations", label: "Đề xuất & duyệt", icon: CircleCheckBig, perm: "recommendation.read" },
    { href: "/automation", label: "Tự động hoá", icon: Zap, perm: "automation.read" },
    { href: "/allocation", label: "Điều phối ngân sách", icon: Shuffle, perm: "allocation.read" },
    { href: "/creatives", label: "Xưởng nội dung", icon: ImageIcon, perm: "creative.read" },
    { href: "/campaign-builder", label: "Tạo chiến dịch", icon: Rocket, perm: "campaign_draft.manage" },
    { href: "/experiments", label: "Thử nghiệm", icon: FlaskConical, perm: "experiment.read" },
    { href: "/assistant", label: "Trợ lý AI", icon: Bot, perm: "assistant.use" }
  ] },
  { group: "Hệ thống", items: [
    { href: "/data-sources", label: "Nguồn dữ liệu", icon: Database, perm: "data.read" },
    { href: "/data-quality", label: "Chất lượng dữ liệu", icon: ShieldCheck, perm: "data.read" },
    { href: "/operations", label: "Thực thi & dừng khẩn cấp", icon: Activity, perm: "operations.read" },
    { href: "/settings", label: "Quản trị", icon: Settings, perm: "member.read", match: ["/onboarding"] }
  ] }
];

function Logo({ compact }: { compact?: boolean }) {
  return (
    <Link href="/overview" className="flex items-center gap-2.5" aria-label="TAKI ADS AI OS, về Tổng quan">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-lg font-black text-white">T</span>
      {compact ? null : <span className="text-lg font-extrabold tracking-tight text-navy">TAKI ADS AI OS</span>}
    </Link>
  );
}

function Sidebar({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const path = usePathname();
  const { can } = useSession();
  return (
    <nav aria-label="Điều hướng chính" className="space-y-5 py-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.perm || can(i.perm));
        if (!items.length) return null;
        return (
          <div key={g.group}>
            {collapsed ? <div className="mx-3 mb-2 border-t border-border" /> : <p className="mb-1.5 px-4 text-xs font-bold uppercase tracking-wide text-navy">{g.group}</p>}
            <ul className="space-y-0.5">
              {items.map((i) => {
                const active = path === i.href || path.startsWith(`${i.href}/`) || (i.match ?? []).some((m) => path.startsWith(m));
                const Ico = i.icon;
                return (
                  <li key={i.href}>
                    <Link href={i.href} onClick={onNavigate} aria-current={active ? "page" : undefined} title={collapsed ? i.label : undefined} className={cn("mx-2 flex items-center gap-3 rounded-md px-3 py-2 text-[14px] font-medium transition-colors", active ? "bg-primary-soft font-semibold text-primary" : "text-text hover:bg-subtle", collapsed && "justify-center px-0")}>
                      <Ico className="h-[18px] w-[18px] shrink-0" aria-hidden />
                      {collapsed ? <span className="sr-only">{i.label}</span> : <span className="truncate">{i.label}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function GlobalSearch() {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [items, setItems] = React.useState<{ type: string; id: string; title: string; href: string }[]>([]);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      api.get<{ items: { type: string; id: string; title: string; href: string }[] }>(`/search?q=${encodeURIComponent(q.trim())}`).then((r) => setItems(r.data.items)).catch(() => setItems([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="relative w-full max-w-xl">
      <label className="sr-only" htmlFor="global-search">Tìm kiếm</label>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input id="global-search" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Tìm chiến dịch, đề xuất, cảnh báo, nội dung..." className="h-10 w-full rounded-md border border-border-strong bg-surface pl-9 pr-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none" />
      {open && items.length ? (
        <ul className="absolute left-0 right-0 top-11 z-50 max-h-80 overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-xl" role="listbox">
          {items.map((i) => (
            <li key={`${i.type}-${i.id}`}>
              <button type="button" onMouseDown={() => router.push(i.href)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-subtle">
                <span className="truncate text-navy">{i.title}</span>
                <span className="shrink-0 text-xs text-muted">{i.type}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function TenantSwitcher() {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  if (!session?.current) return null;
  const switchTo = async (id: string) => {
    try {
      await api.post("/auth/select-tenant", { tenant_id: id });
      window.location.href = "/overview";
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} className="flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-3 text-sm font-bold text-navy hover:bg-subtle">
        <Layers className="h-4 w-4 text-primary" aria-hidden />
        <span className="max-w-[160px] truncate">{session.current.tenant.name}</span>
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <div className="absolute right-0 top-12 z-50 w-72 rounded-lg border border-border bg-surface p-2 shadow-xl">
          <p className="px-2 pb-1 text-xs font-semibold text-muted">Chọn doanh nghiệp</p>
          {session.workspaces.map((w) => (
            <button key={w.tenant_id} type="button" onClick={() => switchTo(w.tenant_id)} className={cn("flex w-full flex-col items-start rounded-md px-2 py-2 text-left text-sm hover:bg-subtle", w.tenant_id === session.current!.tenant.id && "bg-primary-soft")}>
              <span className="font-semibold text-navy">{w.name}</span>
              <span className="text-xs text-muted">{w.roles.join(", ")}</span>
            </button>
          ))}
          {err ? <p className="px-2 py-1 text-xs text-danger">{err}</p> : null}
        </div>
      ) : null}
    </div>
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
        <ChevronDown className="hidden h-4 w-4 text-muted sm:block" aria-hidden />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 top-12 z-50 w-64 rounded-lg border border-border bg-surface p-2 shadow-xl">
          <div className="px-2 pb-2">
            <p className="font-semibold text-navy">{session.user.name}</p>
            <p className="text-xs text-muted">{session.user.email}</p>
            <p className="mt-1 text-xs text-muted">{session.current?.role_labels.join(", ")}</p>
          </div>
          <Link role="menuitem" href="/mobile/overview" className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-subtle">
            <Smartphone className="h-4 w-4" aria-hidden /> Giao diện di động
          </Link>
          <button role="menuitem" type="button" onClick={async () => { await api.post("/auth/logout"); window.location.href = "/login"; }} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-danger hover:bg-subtle">
            <LogOut className="h-4 w-4" aria-hidden /> Đăng xuất
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Bell2() {
  const [n, setN] = React.useState<number | null>(null);
  React.useEffect(() => {
    api.get<{ counts: Record<string, number> }>("/alerts/summary").then((r) => setN(Object.values(r.data.counts ?? {}).reduce((a, b) => a + b, 0))).catch(() => setN(null));
  }, []);
  return (
    <Link href="/alerts" className="relative flex h-10 w-10 items-center justify-center rounded-md hover:bg-subtle" aria-label={`Cảnh báo${n ? `, ${n} đang mở` : ""}`}>
      <Bell className="h-5 w-5 text-navy" aria-hidden />
      {n ? <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-danger" /> : null}
    </Link>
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
      <header className="sticky top-0 z-40 flex h-16 items-center gap-3 border-b border-border bg-surface px-4 md:px-6">
        <button type="button" className="rounded-md p-2 hover:bg-subtle md:hidden" onClick={() => setDrawer(true)} aria-label="Mở điều hướng">
          <Menu className="h-5 w-5" />
        </button>
        <div className="hidden w-[216px] shrink-0 xl:block"><Logo /></div>
        <div className="xl:hidden"><Logo compact /></div>
        <div className="mx-2 hidden h-8 w-px bg-border md:block" />
        <div className="hidden flex-1 md:block"><GlobalSearch /></div>
        <div className="ml-auto flex items-center gap-2">
          {session?.mode === "demo" ? <span className="hidden rounded-full border border-warning/40 bg-warning-soft px-2 py-1 text-[11px] font-bold text-warning lg:inline" title="Không gọi API nền tảng thật, không chi tiền thật">CHẾ ĐỘ DEMO</span> : null}
          <TenantSwitcher />
          <Bell2 />
          <UserMenu />
        </div>
      </header>
      <div className="flex">
        <aside className="sticky top-16 hidden h-[calc(100vh-64px)] w-[72px] shrink-0 overflow-y-auto border-r border-border bg-surface md:block xl:w-[240px]">
          <div className="hidden xl:block"><Sidebar /></div>
          <div className="xl:hidden"><Sidebar collapsed /></div>
        </aside>
        <main id="main" className="min-w-0 flex-1 px-4 py-5 md:px-6 md:py-6">
          {session ? children : <div className="p-10 text-center text-muted" role="status">Đang tải phiên làm việc...</div>}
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
