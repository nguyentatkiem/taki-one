"use client";
/**
 * AppShell theo SEO_01: header 64px (logo, tìm kiếm, chọn dự án, chuông, tài khoản), sidebar 232px nhóm chức năng.
 * Nhóm đang mở hiện các màn con. Dưới 1280px sidebar thu gọn icon; dưới 768px thành drawer.
 * Đổi dự án hoặc doanh nghiệp tải lại toàn trang để bỏ response cũ và cache scope cũ (T006).
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell, BrainCircuit, ChartNoAxesColumn, ChevronDown, Code2, FileText, Gauge, Home, KeyRound, Layers, Link2, LogOut, Menu, Monitor, Search, Settings, Smartphone,
  Sparkles, Swords, TrendingUp, Bot, X, BarChart3, Building2
} from "lucide-react";
import { cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";

interface NavLeaf { href: string; label: string; perm?: Permission; match?: string[] }
interface NavGroup { key: string; label: string; icon: React.ComponentType<{ className?: string }>; items: NavLeaf[] }

export const NAV: NavGroup[] = [
  { key: "overview", label: "Tổng quan", icon: Home, items: [{ href: "/overview", label: "Tổng quan điều hành", perm: "overview.read" }] },
  { key: "website", label: "Website", icon: Monitor, items: [
    { href: "/projects", label: "Danh mục website", perm: "project.read" },
    { href: "/projects/new", label: "Khởi tạo dự án", perm: "project.manage" },
    { href: "/connections", label: "Kết nối & dữ liệu", perm: "connection.read" },
    { href: "/local", label: "SEO địa phương", perm: "specialty.read" }
  ] },
  { key: "brain", label: "Bộ não SEO", icon: BrainCircuit, items: [
    { href: "/knowledge", label: "Bộ não doanh nghiệp", perm: "knowledge.read" },
    { href: "/knowledge/claims", label: "Nguồn & claim", perm: "knowledge.read" }
  ] },
  { key: "kpi", label: "KPI", icon: ChartNoAxesColumn, items: [
    { href: "/goals", label: "KPI & năng lực", perm: "goal.read" },
    { href: "/roadmap", label: "Lộ trình & backlog", perm: "roadmap.read" }
  ] },
  { key: "keywords", label: "Từ khóa", icon: Search, items: [
    { href: "/keywords", label: "Kho từ khóa", perm: "keyword.read" },
    { href: "/keywords/clusters", label: "Phân cụm & ý định", perm: "keyword.read" },
    { href: "/topics", label: "Bản đồ chủ đề", perm: "topic.read" }
  ] },
  { key: "competitors", label: "Đối thủ", icon: Swords, items: [
    { href: "/research/serp", label: "Đối thủ & SERP", perm: "serp.read" },
    { href: "/opportunities", label: "Khoảng trống & cơ hội", perm: "opportunity.read" }
  ] },
  { key: "content", label: "Nội dung", icon: FileText, items: [
    { href: "/content", label: "Kho nội dung", perm: "content.read", match: ["/content/"] },
    { href: "/briefs", label: "Brief", perm: "brief.read" },
    { href: "/reviews", label: "Kiểm duyệt", perm: "review.read" },
    { href: "/assets", label: "Thư viện media", perm: "asset.read" },
    { href: "/calendar", label: "Lịch biên tập", perm: "calendar.read" },
    { href: "/publishing", label: "Xuất bản CMS", perm: "publish.read" },
    { href: "/refresh", label: "Suy giảm & làm mới", perm: "content.read" },
    { href: "/commerce", label: "Sản phẩm & trang mẫu", perm: "specialty.read" }
  ] },
  { key: "technical", label: "Kỹ thuật", icon: Code2, items: [
    { href: "/technical/crawls", label: "Crawl & kiểm toán", perm: "technical.read", match: ["/technical/urls"] },
    { href: "/technical/indexing", label: "Index & sitemap", perm: "index.read" },
    { href: "/technical/performance", label: "Core Web Vitals", perm: "technical.read" },
    { href: "/technical/schema", label: "Schema", perm: "technical.read" },
    { href: "/technical/migrations", label: "Redirect & migration", perm: "migration.read" },
    { href: "/international", label: "Đa ngôn ngữ", perm: "specialty.read" }
  ] },
  { key: "links", label: "Liên kết", icon: Link2, items: [
    { href: "/links/internal", label: "Liên kết nội bộ", perm: "technical.read" },
    { href: "/authority", label: "Backlink & PR", perm: "specialty.read" }
  ] },
  { key: "rankings", label: "Thứ hạng", icon: TrendingUp, items: [{ href: "/rankings", label: "Theo dõi thứ hạng", perm: "rank.read" }] },
  { key: "ai", label: "Hiện diện AI", icon: Sparkles, items: [{ href: "/ai-visibility", label: "Hiện diện tìm kiếm AI", perm: "ai_visibility.read" }] },
  { key: "agents", label: "AI Agent", icon: Bot, items: [
    { href: "/agents", label: "Trung tâm điều phối", perm: "agent.read" },
    { href: "/experiments", label: "Thử nghiệm & bài học", perm: "experiment.read" },
    { href: "/operations", label: "Cảnh báo & vận hành", perm: "operations.read" }
  ] },
  { key: "reports", label: "Báo cáo", icon: BarChart3, items: [
    { href: "/revenue", label: "Chuyển đổi & doanh thu", perm: "revenue.read" },
    { href: "/assistant", label: "Trợ lý CEO", perm: "assistant.use" }
  ] },
  { key: "admin", label: "Quản trị", icon: Settings, items: [{ href: "/policies", label: "Quyền tự động & chi phí", perm: "policy.read" }] }
];

function isActive(path: string, i: NavLeaf): boolean {
  return path === i.href || (i.href !== "/projects" && i.href !== "/content" && i.href !== "/knowledge" && i.href !== "/keywords" && path.startsWith(`${i.href}/`)) || (i.match ?? []).some((m) => path.startsWith(m));
}

function Logo({ compact }: { compact?: boolean }) {
  return (
    <Link href="/overview" className="flex items-center gap-2.5" aria-label="TAKI SEO AGENT OS, về Tổng quan">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-lg font-black text-white">T</span>
      {compact ? null : <span className="whitespace-nowrap text-lg font-extrabold tracking-tight text-navy">TAKI SEO AGENT OS</span>}
    </Link>
  );
}

function Sidebar({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const path = usePathname();
  const { can } = useSession();
  return (
    <nav aria-label="Điều hướng chính" className="space-y-1 py-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.perm || can(i.perm));
        if (!items.length) return null;
        const active = items.some((i) => isActive(path, i));
        const Ico = g.icon;
        return (
          <div key={g.key}>
            <Link href={items[0].href} onClick={onNavigate} aria-current={active && items.length === 1 ? "page" : undefined} title={collapsed ? g.label : undefined} className={cn("mx-2 flex items-center gap-3 rounded-md px-3 py-2 text-[15px] font-medium transition-colors", active ? "bg-primary text-white" : "text-text hover:bg-subtle", collapsed && "justify-center px-0")}>
              <Ico className="h-[18px] w-[18px] shrink-0" aria-hidden />
              {collapsed ? <span className="sr-only">{g.label}</span> : <span className="truncate">{g.label}</span>}
            </Link>
            {active && !collapsed && items.length > 1 ? (
              <ul className="mb-1 mt-1 space-y-0.5 border-l border-border pl-2" style={{ marginLeft: 30 }}>
                {items.map((i) => {
                  const on = isActive(path, i);
                  return (
                    <li key={i.href}>
                      <Link href={i.href} onClick={onNavigate} aria-current={on ? "page" : undefined} className={cn("block rounded-md px-2.5 py-1.5 text-[13.5px]", on ? "bg-primary-soft font-semibold text-primary" : "text-muted hover:bg-subtle hover:text-text")}>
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

function GlobalSearch() {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [items, setItems] = React.useState<{ type: string; id: string; title: string; href: string }[]>([]);
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLInputElement>(null);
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
      api.get<{ items: { type: string; id: string; title: string; href: string }[] }>(`/search?q=${encodeURIComponent(q.trim())}`).then((r) => setItems(r.data.items)).catch(() => setItems([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="relative w-full max-w-xl">
      <label className="sr-only" htmlFor="global-search">Tìm kiếm trong dự án</label>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input ref={ref} id="global-search" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Tìm trong dự án (từ khóa, URL, nội dung, changeset...)" className="h-10 w-full rounded-md border border-border-strong bg-surface pl-9 pr-16 text-sm placeholder:text-muted focus:border-primary focus:outline-none" />
      <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-border bg-subtle px-1.5 py-0.5 text-[11px] text-muted lg:block">Ctrl + K</kbd>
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

function ProjectSwitcher() {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  if (!session?.current) return null;
  const cur = session.current;
  const pick = async (id: string) => {
    try {
      await api.post("/auth/select-project", { project_id: id });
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
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} className="flex h-10 min-w-0 items-center gap-2 rounded-md border border-border-strong bg-surface px-2 text-sm text-navy hover:bg-subtle sm:px-3">
        <Layers className="h-4 w-4 text-primary" aria-hidden />
        <span className="hidden sm:inline">Dự án:</span>
        <span className="max-w-[96px] truncate font-bold sm:max-w-[180px]">{cur.project?.name ?? "Chưa chọn"}</span>
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <div className="absolute right-0 top-12 z-50 w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-2 shadow-xl">
          <p className="px-2 pb-1 text-xs font-semibold text-muted">{cur.tenant.name}</p>
          {cur.projects.map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p.id)} className={cn("flex w-full flex-col items-start rounded-md px-2 py-2 text-left text-sm hover:bg-subtle", p.id === cur.project?.id && "bg-primary-soft")}>
              <span className="font-semibold text-navy">{p.name}</span>
              <span className="text-xs text-muted">{p.industry} · {p.roles.join(", ")}</span>
            </button>
          ))}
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

function UserMenu() {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  if (!session) return null;
  const initials = session.user.name.split(" ").filter(Boolean).map((p) => p[0]).slice(-2).join("").toUpperCase();
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} className="flex items-center gap-1.5" aria-label="Tài khoản">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">{initials}</span>
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 top-12 z-50 w-64 rounded-lg border border-border bg-surface p-2 shadow-xl">
          <div className="px-2 pb-2">
            <p className="font-semibold text-navy">{session.user.name}</p>
            <p className="text-xs text-muted">{session.user.email}</p>
            <p className="mt-1 text-xs text-muted">{session.current?.role_labels.join(", ")}</p>
          </div>
          <Link role="menuitem" href="/assistant" className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-subtle">
            <Smartphone className="h-4 w-4" aria-hidden /> Trợ lý CEO (di động)
          </Link>
          <Link role="menuitem" href="/policies" className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-subtle">
            <KeyRound className="h-4 w-4" aria-hidden /> Quyền & giới hạn
          </Link>
          <button role="menuitem" type="button" onClick={async () => { await api.post("/auth/logout"); window.location.href = "/login"; }} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-danger hover:bg-subtle">
            <LogOut className="h-4 w-4" aria-hidden /> Đăng xuất
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AlertBell() {
  const [n, setN] = React.useState<number | null>(null);
  React.useEffect(() => {
    api.get<{ counts: Record<string, number> }>("/alerts/summary").then((r) => setN(Object.values(r.data.counts ?? {}).reduce((a, b) => a + b, 0))).catch(() => setN(null));
  }, []);
  return (
    <Link href="/operations" className="relative flex h-10 w-10 items-center justify-center rounded-md hover:bg-subtle" aria-label={`Cảnh báo${n ? `, ${n} đang mở` : ""}`}>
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
        <div className="hidden w-[208px] shrink-0 xl:block"><Logo /></div>
        <div className="xl:hidden"><Logo compact /></div>
        <div className="mx-2 hidden h-8 w-px bg-border md:block" />
        <div className="hidden flex-1 md:block"><GlobalSearch /></div>
        <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
          {session?.mode === "demo" ? <span className="hidden rounded-full border border-warning/40 bg-warning-soft px-2 py-1 text-[11px] font-bold text-warning lg:inline" title="Dữ liệu minh hoạ; không gọi Google/CMS thật, không ghi website thật">CHẾ ĐỘ DEMO</span> : null}
          <ProjectSwitcher />
          <AlertBell />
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
          <p className="mt-8 text-xs italic text-muted">Lưu ý: số liệu ở chế độ demo là dữ liệu minh hoạ để trình bày nghiệp vụ. Hệ thống không cam kết thứ hạng, index hay xuất hiện trong câu trả lời AI.</p>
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

export { Gauge };
