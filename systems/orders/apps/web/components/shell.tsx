"use client";
/**
 * Khung ứng dụng (đặc tả mục 16, ảnh M01-M40):
 * - Máy tính ≥1024px: thanh bên trắng (logo TAKI · GIAO DỊCH DOANH NGHIỆP, thẻ doanh nghiệp, nhóm Tổng quan, Đơn hàng, Hợp đồng,
 *   Phê duyệt, Thu tiền, Đối soát, Công nợ, Hoàn tiền, Chứng từ, Bàn giao, Trợ lý AI, Quản trị; người dùng ở đáy) + thanh trên
 *   (breadcrumb "Giao dịch / Mxx", tìm kiếm, nhãn DỮ LIỆU MÔ PHỎNG, ảnh đại diện).
 * - Máy tính bảng 768-1023px: thanh 76px chỉ icon.
 * - Điện thoại <768px: đầu trang TAKI GIAO DỊCH + năm mục dưới đáy (Hôm nay, Đơn hàng, Duyệt, Thu tiền, Thêm), chữ ≥16px, chạm ≥44px.
 * Mục điều hướng ẩn khi không có quyền; server vẫn kiểm tra lại.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3, Bell, Building2, CalendarClock, CheckSquare, ClipboardCheck, Columns3, FileText, Home, LayoutGrid, LogOut, Menu, PackageCheck, ReceiptText, RotateCcw, Search, Settings2, Sparkles, WifiOff
} from "lucide-react";
import { cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api, useApi } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";
import { RealtimeProvider, useRealtime, useRealtimeStatus, useOnline } from "@/lib/realtime";
import { screenFor } from "@/lib/screens";
import { Avatar } from "./common";

interface NavItem { href: string; label: string; icon: React.ComponentType<{ className?: string }>; perms?: Permission[]; badge?: keyof Badges; match: RegExp }

export const NAV: NavItem[] = [
  { href: "/dashboard", label: "Tổng quan", icon: Home, perms: ["dashboard.read"], match: /^\/(dashboard|my-work|reports)/ },
  { href: "/orders", label: "Đơn hàng", icon: FileText, perms: ["order.read"], match: /^\/orders(?!\/[^/]+\/schedule)/ },
  { href: "/contracts", label: "Hợp đồng", icon: FileText, perms: ["contract.read"], match: /^\/contracts/ },
  { href: "/approvals", label: "Phê duyệt", icon: CheckSquare, perms: ["approval.decide", "order.adjust.request", "refund.request", "contract.draft", "schedule.manage", "bank_account.propose"], badge: "approvals_pending", match: /^\/approvals/ },
  { href: "/payments", label: "Thu tiền", icon: BarChart3, perms: ["receipt.read", "payment_request.create"], badge: "receipts_pending", match: /^\/(payments|payment-requests|orders\/[^/]+\/schedule)/ },
  { href: "/reconciliation", label: "Đối soát", icon: Columns3, perms: ["reconcile.run", "exception.manage"], badge: "exceptions_open", match: /^\/reconciliation/ },
  { href: "/receivables", label: "Công nợ", icon: CalendarClock, perms: ["ar.read"], match: /^\/receivables/ },
  { href: "/refunds", label: "Hoàn tiền", icon: RotateCcw, perms: ["refund.request", "refund.execute", "dispute.manage", "approval.decide"], match: /^\/refunds/ },
  { href: "/invoices", label: "Chứng từ", icon: ReceiptText, perms: ["invoice.request", "invoice.manage"], match: /^\/invoices/ },
  { href: "/handoff", label: "Bàn giao", icon: PackageCheck, perms: ["fulfillment.read"], match: /^\/handoff/ },
  { href: "/assistant", label: "Trợ lý AI", icon: Sparkles, perms: ["ai.use"], match: /^\/assistant/ },
  { href: "/admin/policies", label: "Quản trị", icon: Settings2, perms: ["admin.policies", "admin.integrations", "admin.roles", "audit.read", "approval.decide"], match: /^\/admin/ }
];

const MOBILE_TABS = [
  { href: "/my-work", label: "Hôm nay", icon: Home, match: /^\/(my-work|dashboard)/ },
  { href: "/orders", label: "Đơn hàng", icon: FileText, match: /^\/orders/ },
  { href: "/approvals", label: "Duyệt", icon: ClipboardCheck, match: /^\/approvals/ },
  { href: "/payments", label: "Thu tiền", icon: BarChart3, match: /^\/(payments|payment-requests)/ },
  { href: "/more", label: "Thêm", icon: Menu, match: /^\/(more|receivables|refunds|reconciliation|invoices|handoff|contracts|assistant|admin|reports|screens)/ }
];

export interface Badges { notifications: number; approvals_pending: number; exceptions_open: number; receipts_pending: number }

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
    <Link href="/dashboard" className="block" aria-label="TAKI Giao dịch doanh nghiệp, về Tổng quan">
      <span className="block text-[34px] font-extrabold leading-none tracking-tight text-primary">TAKI</span>
      {compact ? null : <span className="mt-1.5 block text-[11px] font-bold tracking-[0.04em] text-navy">GIAO DỊCH DOANH NGHIỆP</span>}
    </Link>
  );
}

function BadgeDot({ n }: { n: number }) {
  if (!n) return null;
  return <span className="ml-auto min-w-[20px] rounded-full bg-primary px-1.5 text-center text-[11px] font-bold leading-5 text-white" aria-label={`${n} việc`}>{n > 99 ? "99+" : n}</span>;
}

function SideNav({ badges, compact }: { badges: Badges | null; compact: boolean }) {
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
                href={i.href}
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
            <p className="mt-1 text-xs text-muted">Pháp nhân: {session?.current?.legal_entities.map((l) => l.short_name).join(", ") || "không có"}</p>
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
      <span className="hidden whitespace-nowrap text-sm text-muted lg:block">Giao dịch{scr ? ` / ${scr.code}` : ""}</span>
      <form role="search" className="relative max-w-xl flex-1" onSubmit={(e) => { e.preventDefault(); router.push(`/orders?q=${encodeURIComponent(q.trim())}`); }}>
        <label htmlFor="global-search" className="sr-only">Tìm đơn hàng, hợp đồng, giao dịch</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input id="global-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm đơn hàng, hợp đồng, giao dịch... (Ctrl K)" className="h-10 w-full rounded-lg border border-border bg-bg pl-9 pr-3 text-sm outline-none focus:border-primary focus:bg-surface" />
      </form>
      <div className="ml-auto flex items-center gap-3">
        {session?.current?.tenant.is_demo ? <span className="rounded-md bg-primary-soft px-3 py-1.5 text-xs font-bold tracking-wide text-primary">DỮ LIỆU MÔ PHỎNG</span> : null}
        <Link href="/my-work" className="relative grid h-10 w-10 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label={`Thông báo và việc${badges?.notifications ? `, ${badges.notifications} chưa đọc` : ""}`}>
          <Bell className="h-5 w-5" aria-hidden />
          {badges?.notifications ? <span className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-primary px-1 text-center text-[10px] font-bold leading-[18px] text-white">{badges.notifications > 99 ? "99+" : badges.notifications}</span> : null}
        </Link>
        {session?.current?.member ? <Avatar member={session.current.member} size={40} /> : null}
      </div>
    </header>
  );
}

function MobileTopBar() {
  const { session } = useSession();
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border bg-surface px-4 pt-[env(safe-area-inset-top)] md:hidden">
      <Link href="/my-work" className="flex items-baseline gap-3" aria-label="TAKI Giao dịch, về Hôm nay">
        <span className="text-[30px] font-extrabold leading-none text-primary">TAKI</span>
        <span className="text-base font-bold text-navy">GIAO DỊCH</span>
      </Link>
      {session?.current?.member ? <Avatar member={session.current.member} size={44} /> : null}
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
          const n = t.href === "/approvals" ? badges?.approvals_pending ?? 0 : t.href === "/payments" ? badges?.receipts_pending ?? 0 : 0;
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={active ? "page" : undefined} className={cn("relative flex h-16 flex-col items-center justify-center gap-1 text-[13px]", active ? "font-semibold text-primary" : "text-muted")}>
                <Icon className="h-6 w-6" aria-hidden />
                {t.label}
                {n ? <span className="absolute left-1/2 top-1.5 ml-2 min-w-[18px] rounded-full bg-primary px-1 text-center text-[10px] font-bold leading-[18px] text-white">{n}</span> : null}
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
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
      Đang ngoại tuyến: chỉ xem dữ liệu đã tải (có nhãn thời điểm) và giữ ghi chú nháp. Lệnh duyệt, ký, xác nhận hay chuyển tiền KHÔNG được xếp hàng tự chạy khi có mạng.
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
  useRealtime(["notification.created", "approval.updated", "receipt.updated", "badge.changed", "resync"], () => refreshBadges());
  const ctxValue = React.useMemo(() => ({ set: setChrome, badges: badgesState.data, refreshBadges }), [badgesState.data, refreshBadges]);
  if (!session?.current) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg" aria-busy="true">
        <div className="flex items-center gap-3 text-muted"><span className="h-3 w-3 animate-pulse rounded-full bg-primary" />Đang tải không gian giao dịch…</div>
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
            <p className="truncate text-xs text-muted">{session.current.legal_entities.map((l) => l.short_name).join(" · ") || "Không có pháp nhân được giao"}</p>
          </div>
          <SideNav badges={badges} compact={false} />
          <UserBox compact={false} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          {chrome.mobileTopBar === false ? null : <MobileTopBar />}
          <TopBar badges={badges} />
          <ConnectionBanner />
          <main id="main" className={cn("min-w-0 flex-1 px-4 pb-24 pt-5 md:px-6 md:pb-6 md:pt-7 lg:px-10")}>
            {children}
            <footer className="mt-10 hidden items-center justify-between gap-4 border-t border-border pt-4 text-xs text-muted md:flex">
              <span>{scr ? `${scr.code} / M40 · ` : ""}TAKI Đơn hàng · Hợp đồng · Thanh toán · bản 1.0</span>
              <span>{session.current.tenant.is_demo ? "Dữ liệu mô phỏng · không thực hiện giao dịch thật" : ""}</span>
            </footer>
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
