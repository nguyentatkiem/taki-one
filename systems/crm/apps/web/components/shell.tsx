"use client";
/**
 * Khung ứng dụng TAKI CRM (đặc tả mục 4):
 * - Máy tính ≥1024px: sidebar 220px nền trắng (logo TAKI · CRM & SALES OS, thẻ doanh nghiệp, nhóm "Điều hành bán hàng":
 *   Tổng quan, Bàn làm việc, Lead, Khách hàng, Pipeline, Hoạt động, Hộp thư, Báo giá, Báo cáo, Trợ lý AI, Quản trị theo quyền)
 *   + topbar 68px (breadcrumb CRM / Mxx, tìm kiếm toàn cục, nhãn DỮ LIỆU MÔ PHỎNG, thông báo, tài khoản).
 * - Máy tính bảng 768-1023px: thanh 76px chỉ icon.
 * - Điện thoại <768px: thanh trên gọn + 5 mục dưới đáy (Hôm nay, Lead, Cơ hội, Hộp thư, Thêm); vùng chạm ≥ 44px.
 * Quyền ở UI chỉ để ẩn mục; máy chủ luôn kiểm tra lại.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell, BarChart3, Building2, CalendarDays, CheckSquare, Columns3, FileText, Home, LayoutGrid, LogOut, Mail, MoreHorizontal, Search, Settings2, Sparkles, User, Users, WifiOff
} from "lucide-react";
import { cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api, useApi } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";
import { RealtimeProvider, useRealtime, useRealtimeStatus, useOnline } from "@/lib/realtime";
import { screenOf } from "@/lib/screens";
import { Avatar } from "./common";

interface NavItem { href: string; label: string; icon: React.ComponentType<{ className?: string }>; perms?: Permission[]; badge?: keyof Badges; match: RegExp }

export const NAV: NavItem[] = [
  { href: "/dashboard", label: "Tổng quan", icon: Home, perms: ["report.self", "report.team", "report.org"], match: /^\/dashboard/ },
  { href: "/workspace", label: "Bàn làm việc", icon: CheckSquare, perms: ["lead.accept", "activity.use", "handoff.receive"], badge: "leads_to_accept", match: /^\/workspace/ },
  { href: "/leads", label: "Lead", icon: User, perms: ["lead.read", "lead.create", "lead.import"], badge: "lead_queue", match: /^\/leads/ },
  { href: "/customers", label: "Khách hàng", icon: Users, perms: ["customer.read"], match: /^\/(customers|accounts|segments|renewals|search)/ },
  { href: "/pipeline", label: "Pipeline", icon: Columns3, perms: ["opportunity.read"], match: /^\/(pipeline|opportunities)/ },
  { href: "/activities", label: "Hoạt động", icon: CalendarDays, perms: ["activity.use"], badge: "activities_overdue", match: /^\/(activities|calls)/ },
  { href: "/inbox", label: "Hộp thư", icon: Mail, perms: ["inbox.read"], badge: "inbox_unread", match: /^\/(inbox|sequences)/ },
  { href: "/quotes", label: "Báo giá", icon: FileText, perms: ["quote.create", "quote.approve", "payment.read", "product.read"], badge: "approvals_pending", match: /^\/(quotes|approvals|products|orders|payments)/ },
  { href: "/reports", label: "Báo cáo", icon: BarChart3, perms: ["report.team", "report.org", "report.marketing", "report.self"], match: /^\/(reports|forecast)/ },
  { href: "/assistant", label: "Trợ lý AI", icon: Sparkles, perms: ["ai.use"], match: /^\/assistant/ },
  { href: "/admin", label: "Quản trị", icon: Settings2, perms: ["admin.roles", "admin.integrations", "admin.security", "admin.backup", "agent.configure", "agent.approve", "agent.propose", "pipeline.configure", "routing.manage", "scoring.manage", "audit.read", "data.export", "member.offboard", "webhook.replay"], match: /^\/(admin|agents)/ }
];

const MOBILE_TABS: { href: string; label: string; icon: React.ComponentType<{ className?: string }>; match: RegExp; badge?: keyof Badges }[] = [
  { href: "/workspace", label: "Hôm nay", icon: Home, match: /^\/(workspace|dashboard)/, badge: "leads_to_accept" },
  { href: "/leads", label: "Lead", icon: User, match: /^\/leads/ },
  { href: "/pipeline", label: "Cơ hội", icon: Columns3, match: /^\/(pipeline|opportunities)/ },
  { href: "/inbox", label: "Hộp thư", icon: Mail, match: /^\/inbox/, badge: "inbox_unread" },
  { href: "/more", label: "Thêm", icon: MoreHorizontal, match: /^\/(more|assistant|approvals|customers|accounts|activities|calls|quotes|reports|forecast|admin|agents|products|orders|payments|segments|renewals|sequences|notifications|search)/, badge: "approvals_pending" }
];

export interface Badges { leads_to_accept: number; lead_queue: number; approvals_pending: number; activities_overdue: number; inbox_unread: number; notifications: number }

interface Chrome { fullBleed?: boolean; mobileTopBar?: boolean; mobileBottomTabs?: boolean }
const ChromeCtx = React.createContext<{ set: (c: Chrome) => void; badges: Badges | null; refreshBadges: () => void }>({ set: () => undefined, badges: null, refreshBadges: () => undefined });

/** Trang yêu cầu kiểu khung: tràn viền (hộp thư), ẩn thanh trên/dưới trên điện thoại (màn chi tiết có nút quay lại riêng). */
export function useChrome(c: Chrome) {
  const ctx = React.useContext(ChromeCtx);
  const key = JSON.stringify(c);
  React.useEffect(() => {
    ctx.set(c);
    return () => ctx.set({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

export function useBadges() {
  const ctx = React.useContext(ChromeCtx);
  return { badges: ctx.badges, refresh: ctx.refreshBadges };
}

export function visibleNav(can: (p: Permission) => boolean): NavItem[] {
  return NAV.filter((i) => !i.perms || i.perms.some((p) => can(p)));
}

function Logo({ compact }: { compact?: boolean }) {
  return (
    <Link href="/dashboard" className="block leading-none" aria-label="TAKI CRM & SALES OS, về Tổng quan">
      <span className={cn("block font-extrabold tracking-tight text-primary", compact ? "text-[17px]" : "text-[34px]")}>TAKI</span>
      {compact ? <span className="block text-[9px] font-bold text-navy">CRM</span> : <span className="mt-1 block text-[11px] font-bold tracking-wide text-navy">CRM &amp; SALES OS</span>}
    </Link>
  );
}

function Count({ n, compact }: { n: number; compact?: boolean }) {
  if (!n) return null;
  if (compact) return <span className="absolute right-1 top-1 min-w-[16px] rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-4 text-white">{n > 9 ? "9+" : n}</span>;
  return <span className="ml-auto min-w-[20px] rounded-full bg-danger px-1.5 text-center text-[11px] font-bold leading-5 text-white" aria-label={`${n} cần xử lý`}>{n > 99 ? "99+" : n}</span>;
}

function SideNav({ badges, compact }: { badges: Badges | null; compact: boolean }) {
  const path = usePathname();
  const { can } = useSession();
  return (
    <nav aria-label="Điều hướng chính" className="flex min-h-0 flex-1 flex-col">
      {!compact ? <p className="mb-2 px-5 text-[11px] font-bold uppercase tracking-wider text-muted">Điều hành bán hàng</p> : null}
      <ul className={cn("space-y-1", compact ? "px-1" : "px-3")}>
        {visibleNav(can).map((i) => {
          const active = i.match.test(path);
          const Icon = i.icon;
          const n = i.badge && badges ? badges[i.badge] : 0;
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={active ? "page" : undefined}
                title={compact ? i.label : undefined}
                className={cn(
                  "relative flex items-center rounded-lg transition-colors",
                  compact ? "mx-auto h-14 w-14 flex-col justify-center gap-0.5 text-[10px]" : "min-h-11 gap-3 px-3 py-2.5 text-[15px]",
                  active ? "bg-primary-soft font-semibold text-primary" : "text-navy hover:bg-subtle"
                )}
              >
                <Icon className={cn("shrink-0", compact ? "h-5 w-5" : "h-[19px] w-[19px]")} aria-hidden />
                <span className={cn(compact && "max-w-[64px] truncate")}>{i.label}</span>
                <Count n={n} compact={compact} />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function AccountMenu({ compact }: { compact: boolean }) {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  const me = session?.current?.member;
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  if (!me) return null;
  return (
    <div ref={ref} className="relative mt-2 border-t border-border p-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" className={cn("flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-subtle", compact && "justify-center")}>
        <Avatar member={me} size={38} />
        {compact ? null : (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-semibold text-navy">{me.display_name}</span>
            <span className="block truncate text-xs text-muted">{me.title ?? session?.current?.role_labels.join(", ")}</span>
          </span>
        )}
      </button>
      {open ? <AccountPopup onClose={() => setOpen(false)} className="bottom-full left-3 mb-2" /> : null}
    </div>
  );
}

function AccountPopup({ onClose, className }: { onClose: () => void; className?: string }) {
  const { session } = useSession();
  const me = session?.current?.member;
  const logout = async () => {
    await api.post("/auth/logout", {}).catch(() => undefined);
    // Xoá dữ liệu nháp cục bộ khi đăng xuất (đặc tả mục 17: xoá cache nhạy cảm)
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith("taki_crm_draft")) localStorage.removeItem(k);
    } catch { /* bỏ qua */ }
    window.location.href = "/login";
  };
  if (!me) return null;
  return (
    <div role="menu" className={cn("absolute z-50 w-64 rounded-lg border border-border bg-surface p-1.5 text-sm text-text shadow-lg", className)}>
      <div className="border-b border-border px-3 py-2">
        <p className="font-semibold text-navy">{me.full_name}</p>
        <p className="text-xs text-muted">{me.title ?? ""}{session?.current?.tenant ? ` · ${session.current.tenant.short_name}` : ""}</p>
        <p className="mt-1 text-xs text-muted">{session?.current?.role_labels.join(", ")}</p>
      </div>
      <Link role="menuitem" href="/notifications" onClick={onClose} className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle"><Bell className="h-4 w-4" aria-hidden />Thông báo</Link>
      {(session?.workspaces.length ?? 0) > 1 ? <Link role="menuitem" href="/login?step=workspace" className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle"><Building2 className="h-4 w-4" aria-hidden />Đổi doanh nghiệp</Link> : null}
      <Link role="menuitem" href="/screens" onClick={onClose} className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle"><LayoutGrid className="h-4 w-4" aria-hidden />Danh mục 40 màn hình</Link>
      <button role="menuitem" type="button" onClick={logout} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-danger hover:bg-danger-soft"><LogOut className="h-4 w-4" aria-hidden />Đăng xuất</button>
    </div>
  );
}

function TopBar({ badges }: { badges: Badges | null }) {
  const router = useRouter();
  const path = usePathname();
  const { session } = useSession();
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const screen = screenOf(path);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        document.getElementById("global-search")?.focus();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const me = session?.current?.member;
  return (
    <header className="sticky top-0 z-30 hidden h-[68px] items-center gap-4 border-b border-border bg-surface px-4 md:flex lg:px-8">
      <span className="hidden shrink-0 text-sm text-muted xl:inline">CRM{screen ? ` / ${screen.code}` : ""}</span>
      <form role="search" className="relative max-w-xl flex-1" onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`); }}>
        <label htmlFor="global-search" className="sr-only">Tìm kiếm toàn cục</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input id="global-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm khách hàng, lead, cơ hội… (Ctrl K)" className="h-10 w-full rounded-lg border border-border bg-bg pl-9 pr-3 text-sm outline-none focus:border-primary focus:bg-surface" />
      </form>
      <div className="ml-auto flex items-center gap-3">
        {session?.current?.tenant.is_demo ? <span className="hidden rounded-md bg-primary-soft px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-primary lg:inline">Dữ liệu mô phỏng</span> : null}
        <Link href="/notifications" className="relative grid h-10 w-10 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label={`Thông báo${badges?.notifications ? `, ${badges.notifications} chưa đọc` : ""}`}>
          <Bell className="h-5 w-5" aria-hidden />
          {badges?.notifications ? <span className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-[18px] text-white">{badges.notifications > 99 ? "99+" : badges.notifications}</span> : null}
        </Link>
        <div ref={ref} className="relative">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" aria-label="Tài khoản" className="rounded-full">
            <Avatar member={me} size={40} />
          </button>
          {open ? <AccountPopup onClose={() => setOpen(false)} className="right-0 top-full mt-2" /> : null}
        </div>
      </div>
    </header>
  );
}

function MobileTopBar() {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border bg-surface px-4 pt-[env(safe-area-inset-top)] md:hidden">
      <Link href="/workspace" className="leading-none">
        <span className="block text-[22px] font-extrabold text-primary">TAKI CRM</span>
        {session?.current?.tenant.is_demo ? <span className="block text-[10px] font-bold uppercase tracking-wide text-muted">Dữ liệu mô phỏng</span> : null}
      </Link>
      <div className="relative flex items-center gap-1">
        <Link href="/search" className="grid h-11 w-11 place-items-center rounded-lg text-navy" aria-label="Tìm kiếm"><Search className="h-5 w-5" aria-hidden /></Link>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-label="Tài khoản" aria-expanded={open} className="grid h-11 w-11 place-items-center"><Avatar member={session?.current?.member} size={36} /></button>
        {open ? <AccountPopup onClose={() => setOpen(false)} className="right-0 top-full mt-2" /> : null}
      </div>
    </header>
  );
}

function MobileTabs({ badges }: { badges: Badges | null }) {
  const path = usePathname();
  return (
    <nav aria-label="Điều hướng điện thoại" className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
      <ul className="grid grid-cols-5">
        {MOBILE_TABS.map((t) => {
          const active = t.match.test(path);
          const Icon = t.icon;
          const n = t.badge && badges ? badges[t.badge] : 0;
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={active ? "page" : undefined} className={cn("relative flex h-16 flex-col items-center justify-center gap-1 text-[12px] font-medium", active ? "text-primary" : "text-muted")}>
                <Icon className="h-6 w-6" aria-hidden />
                {t.label}
                {n ? <span className="absolute left-1/2 top-1.5 ml-1.5 min-w-[18px] rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-[18px] text-white">{n > 99 ? "99+" : n}</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ConnectionBanner() {
  const status = useRealtimeStatus();
  const online = useOnline();
  if (online && status !== "offline") return null;
  return (
    <div role="status" className="flex items-center gap-2 bg-warning-soft px-4 py-2 text-sm text-warning">
      <WifiOff className="h-4 w-4" aria-hidden />
      Mất kết nối mạng. Dữ liệu đang hiển thị có thể đã cũ; bản nháp được giữ trên thiết bị và chưa được coi là đã lưu hay đã gửi.
    </div>
  );
}

function TenantCard({ compact }: { compact: boolean }) {
  const { session } = useSession();
  const t = session?.current?.tenant;
  if (!t || compact) return null;
  return (
    <div className="mx-4 mb-6 rounded-xl border border-border bg-surface px-4 py-3">
      <p className="truncate text-[15px] font-bold text-navy">{t.short_name}</p>
      <p className="text-xs text-muted">{t.is_demo ? "Không gian mô phỏng" : "Không gian doanh nghiệp"}</p>
    </div>
  );
}

function ShellInner({ children }: { children: React.ReactNode }) {
  const { session } = useSession();
  const [chrome, setChrome] = React.useState<Chrome>({});
  const badgesState = useApi<Badges>(session?.current ? "/badges" : null, { pollMs: 30000 });
  const refreshTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshBadges = React.useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => badgesState.reload(), 400);
  }, [badgesState]);
  useRealtime(["notification.created", "badge.changed", "lead.assigned", "lead.updated", "approval.updated", "inbox.updated", "activity.updated", "resync"], () => refreshBadges());
  const ctxValue = React.useMemo(() => ({ set: setChrome, badges: badgesState.data, refreshBadges }), [badgesState.data, refreshBadges]);
  if (!session?.current) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg" aria-busy="true">
        <div className="flex items-center gap-3 text-muted"><span className="h-3 w-3 animate-pulse rounded-full bg-primary" />Đang tải không gian CRM…</div>
      </div>
    );
  }
  const badges = badgesState.data;
  return (
    <ChromeCtx.Provider value={ctxValue}>
      <div className="flex min-h-screen bg-bg">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Bỏ qua tới nội dung</a>
        <aside className="sticky top-0 hidden h-screen w-[76px] shrink-0 flex-col border-r border-border bg-surface py-4 md:flex lg:hidden">
          <div className="mb-4 flex justify-center"><Logo compact /></div>
          <div className="min-h-0 flex-1 overflow-y-auto"><SideNav badges={badges} compact /></div>
          <AccountMenu compact />
        </aside>
        <aside className="sticky top-0 hidden h-screen w-[220px] shrink-0 flex-col border-r border-border bg-surface pt-7 lg:flex">
          <div className="mb-7 px-6"><Logo /></div>
          <TenantCard compact={false} />
          <div className="min-h-0 flex-1 overflow-y-auto"><SideNav badges={badges} compact={false} /></div>
          <AccountMenu compact={false} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          {chrome.mobileTopBar === false ? null : <MobileTopBar />}
          <TopBar badges={badges} />
          <ConnectionBanner />
          <main id="main" className={cn("min-w-0 flex-1", chrome.fullBleed ? "" : "px-4 py-5 md:px-8 md:py-7", chrome.mobileBottomTabs === false ? "" : "pb-24 md:pb-7")}>
            {children}
          </main>
        </div>
        {chrome.mobileBottomTabs === false ? null : <MobileTabs badges={badges} />}
      </div>
    </ChromeCtx.Provider>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <SessionProvider>
        <RealtimeProvider>
          <ShellInner>{children}</ShellInner>
        </RealtimeProvider>
      </SessionProvider>
    </ToastProvider>
  );
}
