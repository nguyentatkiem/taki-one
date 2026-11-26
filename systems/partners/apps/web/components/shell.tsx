"use client";
/**
 * Khung ứng dụng nhân viên (ảnh M01-M32):
 * - Máy tính ≥1024px: thanh bên trắng (TAKI · 10 · PARTNER OS, thẻ "Kênh đối tác / Không gian mô phỏng", 11 mục: Tổng quan, Đối tác,
 *   Chương trình, Công cụ giới thiệu, Lead và ghi nhận, Đơn và hoa hồng, Đối soát, Chi trả, Chất lượng kênh, Trợ lý AI, Quản trị;
 *   người dùng ở đáy) + thanh trên (breadcrumb "Đối tác / Mxx", tìm kiếm trong phạm vi quyền, nhãn DỮ LIỆU MÔ PHỎNG, ảnh đại diện).
 * - Máy tính bảng 768-1023px: thanh 84px chỉ icon. Điện thoại <768px: đầu trang + nút mở menu (ngăn kéo), không tràn ngang.
 * Cổng đối tác (M33-M40) dùng khung riêng ở components/portal-shell.tsx.
 * Mục điều hướng ẩn khi không có quyền; server vẫn kiểm tra lại.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3, Bell, Building2, CalendarDays, CheckSquare, Columns3, FileText, Home, LayoutGrid, LogOut, Mail, Menu, Search, Settings2, Sparkles, User, Users, WifiOff, X
} from "lucide-react";
import { cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api, useApi } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";
import { RealtimeProvider, useRealtime, useRealtimeStatus, useOnline } from "@/lib/realtime";
import { screenFor } from "@/lib/screens";
import { Avatar } from "./common";

interface NavItem { href: string; label: string; icon: React.ComponentType<{ className?: string }>; perms?: Permission[]; badge?: keyof Badges; match: RegExp; hrefFor?: (can: (p: Permission) => boolean) => string }

export const NAV: NavItem[] = [
  { href: "/dashboard", label: "Tổng quan", icon: Home, perms: ["dashboard.read"], match: /^\/dashboard/ },
  { href: "/partners", label: "Đối tác", icon: CheckSquare, perms: ["partner.read", "application.review"], badge: "applications_pending", match: /^\/(partners|applications|agreements)/ },
  { href: "/programs", label: "Chương trình", icon: User, perms: ["program.read"], match: /^\/(programs|policies|tiers)/ },
  { href: "/campaigns", label: "Công cụ giới thiệu", icon: Users, perms: ["program.read", "link.manage"], match: /^\/(campaigns|assets|links|coupons)/ },
  { href: "/leads", label: "Lead và ghi nhận", icon: Columns3, perms: ["lead.read", "attribution.read"], badge: "lead_cases_open", match: /^\/(leads|lead-cases|attribution)/ },
  { href: "/orders", label: "Đơn và hoa hồng", icon: CalendarDays, perms: ["order.read", "commission.read"], badge: "exceptions_open", match: /^\/(orders|ledger|refunds)/ },
  { href: "/periods", label: "Đối soát", icon: Mail, perms: ["statement.read", "dispute.read", "period.manage"], badge: "disputes_open", match: /^\/(periods|statements|disputes)/ },
  { href: "/payouts", label: "Chi trả", icon: FileText, perms: ["payout.read"], badge: "approvals_pending", match: /^\/payouts/ },
  { href: "/performance", label: "Chất lượng kênh", icon: BarChart3, perms: ["report.read", "risk.read"], badge: "risk_open", match: /^\/(performance|ranking|risk)/ },
  { href: "/assistant", label: "Trợ lý AI", icon: Sparkles, perms: ["ai.use"], match: /^\/assistant/ },
  { href: "/admin/permissions", label: "Quản trị", icon: Settings2, perms: ["acl.inspect", "audit.read", "admin.integrations", "admin.ops", "source.ingest"], match: /^\/admin/, hrefFor: (can) => (can("acl.inspect") || can("audit.read") ? "/admin/permissions" : "/admin/integrations") }
];

export interface Badges { notifications: number; applications_pending: number; approvals_pending: number; disputes_open: number; lead_cases_open: number; risk_open: number; exceptions_open: number }

interface Chrome { mobileTopBar?: boolean; mobileBottomTabs?: boolean }
const ChromeCtx = React.createContext<{ set: (c: Chrome) => void; badges: Badges | null; refreshBadges: () => void }>({ set: () => undefined, badges: null, refreshBadges: () => undefined });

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
    <Link href="/dashboard" className="block" aria-label="TAKI Partner OS, về Tổng quan">
      <span className="block text-[34px] font-extrabold leading-none tracking-tight text-primary">TAKI</span>
      {compact ? null : <span className="mt-1.5 block text-[11px] font-bold tracking-[0.04em] text-navy">10 · PARTNER OS</span>}
    </Link>
  );
}

function BadgeDot({ n }: { n: number }) {
  if (!n) return null;
  return <span className="ml-auto min-w-[20px] rounded-full bg-primary px-1.5 text-center text-[11px] font-bold leading-5 text-white" aria-label={`${n} việc`}>{n > 99 ? "99+" : n}</span>;
}

function SideNav({ badges, compact, onNavigate }: { badges: Badges | null; compact: boolean; onNavigate?: () => void }) {
  const path = usePathname();
  const { can } = useSession();
  return (
    <nav aria-label="Điều hướng chính" className="min-h-0 flex-1 overflow-y-auto">
      <ul className={cn("space-y-1", compact ? "px-2" : "px-3")}>
        {visibleNav(can).map((i) => {
          const active = i.match.test(path);
          const Icon = i.icon;
          const n = i.badge && badges ? badges[i.badge] : 0;
          return (
            <li key={i.href}>
              <Link
                href={i.hrefFor ? i.hrefFor(can) : i.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                title={compact ? i.label : undefined}
                className={cn(
                  "relative flex items-center rounded-lg transition-colors",
                  compact ? "mx-auto h-12 w-12 justify-center" : "gap-3 px-3 py-2.5 text-[15px]",
                  active ? "bg-primary-soft font-semibold text-primary" : "text-navy hover:bg-subtle"
                )}
              >
                <Icon className="h-5 w-5 shrink-0" aria-hidden />
                {compact ? <span className="sr-only">{i.label}</span> : <span>{i.label}</span>}
                {compact ? (n ? <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary" aria-label={`${n} việc`} /> : null) : <BadgeDot n={n} />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function UserBox({ compact }: { compact: boolean }) {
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
  const logout = async () => {
    await api.post("/auth/logout", {});
    window.location.href = "/login";
  };
  return (
    <div ref={ref} className="relative mx-3 mt-3 border-t border-border pt-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" className={cn("flex w-full items-center gap-3 rounded-lg p-1.5 text-left hover:bg-subtle", compact && "justify-center")}>
        <Avatar member={me} size={40} />
        {compact ? null : (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold text-navy">{me.display_name}</span>
            <span className="block truncate text-xs text-muted">{session?.current?.role_labels.join(", ")}</span>
          </span>
        )}
      </button>
      {open ? (
        <div role="menu" className="absolute bottom-full left-0 z-50 mb-2 w-64 rounded-lg border border-border bg-surface p-1.5 text-sm shadow-lg">
          <div className="border-b border-border px-3 py-2">
            <p className="font-semibold text-navy">{me.full_name}</p>
            <p className="text-xs text-muted">{me.title ?? ""}</p>
            <p className="mt-1 text-xs text-muted">Đơn vị: {me.org_name ?? "chưa gán"} · phạm vi theo vai trò</p>
          </div>
          {(session?.workspaces.length ?? 0) > 1 ? <Link role="menuitem" href="/login?step=workspace" className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle"><Building2 className="h-4 w-4" aria-hidden />Đổi doanh nghiệp</Link> : null}
          <Link role="menuitem" href="/screens" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle"><LayoutGrid className="h-4 w-4" aria-hidden />Danh mục 40 màn hình</Link>
          <button role="menuitem" type="button" onClick={logout} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-danger hover:bg-danger-soft"><LogOut className="h-4 w-4" aria-hidden />Đăng xuất</button>
        </div>
      ) : null}
    </div>
  );
}

function TopBar({ badges }: { badges: Badges | null }) {
  const router = useRouter();
  const path = usePathname();
  const { session } = useSession();
  const [q, setQ] = React.useState("");
  const scr = screenFor(path);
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
  return (
    <header className="sticky top-0 z-30 hidden h-[60px] items-center gap-5 border-b border-border bg-surface px-6 md:flex">
      <span className="hidden whitespace-nowrap text-sm text-muted lg:block">Đối tác{scr ? ` / ${scr.code}` : ""}</span>
      <form role="search" className="relative max-w-xl flex-1" onSubmit={(e) => { e.preventDefault(); router.push(`/search?q=${encodeURIComponent(q.trim())}`); }}>
        <label htmlFor="global-search" className="sr-only">Tìm đối tác, đơn, bảng kê trong phạm vi của bạn</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input id="global-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm đối tác, đơn, bảng kê… (Ctrl K)" className="h-10 w-full rounded-lg border border-border bg-bg pl-9 pr-3 text-sm outline-none focus:border-primary focus:bg-surface" />
      </form>
      <div className="ml-auto flex items-center gap-3">
        {session?.current?.tenant.is_demo ? <span className="rounded-md bg-primary-soft px-3 py-1.5 text-xs font-bold tracking-wide text-primary">DỮ LIỆU MÔ PHỎNG</span> : null}
        <Link href="/notifications" className="relative grid h-10 w-10 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label={`Thông báo${badges?.notifications ? `, ${badges.notifications} chưa đọc` : ""}`}>
          <Bell className="h-5 w-5" aria-hidden />
          {badges?.notifications ? <span className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-primary px-1 text-center text-[10px] font-bold leading-[18px] text-white">{badges.notifications > 99 ? "99+" : badges.notifications}</span> : null}
        </Link>
        {session?.current?.member ? <Avatar member={session.current.member} size={40} /> : null}
      </div>
    </header>
  );
}

function MobileTopBar({ badges }: { badges: Badges | null }) {
  const { session } = useSession();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border bg-surface px-4 pt-[env(safe-area-inset-top)] md:hidden">
        <button type="button" onClick={() => setOpen(true)} className="grid h-11 w-11 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label="Mở menu điều hướng" aria-expanded={open}>
          <Menu className="h-6 w-6" aria-hidden />
        </button>
        <Link href="/dashboard" className="flex items-baseline gap-2" aria-label="TAKI Partner OS, về Tổng quan">
          <span className="text-[28px] font-extrabold leading-none text-primary">TAKI</span>
          <span className="text-sm font-bold text-navy">PARTNER OS</span>
        </Link>
        {session?.current?.member ? <Avatar member={session.current.member} size={40} /> : <span className="w-10" />}
      </header>
      {open ? (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Menu điều hướng">
          <button type="button" className="absolute inset-0 bg-navy/40" aria-label="Đóng menu" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[280px] max-w-[85vw] flex-col bg-surface pb-4 pt-5">
            <div className="mb-4 flex items-center justify-between px-5"><Logo /><button type="button" onClick={() => setOpen(false)} className="grid h-11 w-11 place-items-center rounded-lg hover:bg-subtle" aria-label="Đóng menu"><X className="h-5 w-5" aria-hidden /></button></div>
            <SideNav badges={badges} compact={false} onNavigate={() => setOpen(false)} />
            <UserBox compact={false} />
          </div>
        </div>
      ) : null}
    </>
  );
}

function ConnectionBanner() {
  const status = useRealtimeStatus();
  const online = useOnline();
  if (online && status !== "offline") return null;
  return (
    <div role="status" className="flex items-center gap-2 bg-warning-soft px-4 py-2 text-sm text-warning">
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
      Đang ngoại tuyến: chỉ xem dữ liệu đã tải (có nhãn thời điểm) và giữ nháp ít nhạy cảm. Lệnh duyệt, gửi chi hay xác nhận bảng kê KHÔNG được xếp hàng tự chạy lại khi có mạng.
    </div>
  );
}

function ShellInner({ children }: { children: React.ReactNode }) {
  const { session } = useSession();
  const path = usePathname();
  const [chrome, setChrome] = React.useState<Chrome>({});
  const badgesState = useApi<Badges>(session?.current ? "/badges" : null, { pollMs: 30000 });
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshBadges = React.useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => badgesState.reload(), 400);
  }, [badgesState]);
  useRealtime(["notification.created", "approval.updated", "payout.updated", "dispute.updated", "badge.changed", "resync"], () => refreshBadges());
  const ctxValue = React.useMemo(() => ({ set: setChrome, badges: badgesState.data, refreshBadges }), [badgesState.data, refreshBadges]);
  if (!session?.current) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg" aria-busy="true">
        <div className="flex items-center gap-3 text-muted"><span className="h-3 w-3 animate-pulse rounded-full bg-primary" />Đang tải kênh đối tác…</div>
      </div>
    );
  }
  const badges = badgesState.data;
  const scr = screenFor(path);
  return (
    <ChromeCtx.Provider value={ctxValue}>
      <div className="flex min-h-screen bg-bg">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Bỏ qua tới nội dung</a>
        <aside className="sticky top-0 hidden h-screen w-[84px] shrink-0 flex-col border-r border-border bg-surface py-5 md:flex lg:hidden">
          <div className="mb-6 flex justify-center"><Logo compact /></div>
          <SideNav badges={badges} compact />
          <UserBox compact />
        </aside>
        <aside className="sticky top-0 hidden h-screen w-[212px] shrink-0 flex-col border-r border-border bg-surface pb-4 pt-6 lg:flex">
          <div className="mb-5 px-5"><Logo /></div>
          <div className="mx-3 mb-5 rounded-xl border border-border px-4 py-3">
            <p className="truncate text-[15px] font-bold text-navy">{session.current.tenant.short_name}</p>
            <p className="truncate text-xs text-muted">{session.current.tenant.is_demo ? "Không gian mô phỏng" : session.current.tenant.name}</p>
          </div>
          <SideNav badges={badges} compact={false} />
          <UserBox compact={false} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          {chrome.mobileTopBar === false ? null : <MobileTopBar badges={badges} />}
          <TopBar badges={badges} />
          <ConnectionBanner />
          <main id="main" className={cn("min-w-0 flex-1 px-4 pb-10 pt-5 md:px-6 md:pb-6 md:pt-7 lg:px-10")}>
            {children}
            <footer className="mt-10 hidden items-center justify-between gap-4 border-t border-border pt-4 text-xs text-muted md:flex">
              <span>{scr ? `${scr.code} / M40 · ` : ""}THIẾT KẾ 1.0 · 24/11/2026</span>
              <span>Nguồn rõ · Tính đúng · Chỉ có đối soát{session.current.tenant.is_demo ? " · dữ liệu mô phỏng" : ""}</span>
            </footer>
          </main>
        </div>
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
