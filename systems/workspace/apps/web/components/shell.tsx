"use client";
/**
 * Khung ứng dụng (đặc tả mục 3, 20):
 * - Máy tính ≥1024px: thanh điều hướng dọc (Chat, Bảng tin, Công việc, Dự án, Lịch, Tài liệu, Danh bạ, Hiệu suất, Phê duyệt,
 *   Trợ lý AI, Quản trị theo quyền) + thanh trên có tìm kiếm toàn cục, nút tạo mới, thông báo, tài khoản.
 * - Máy tính bảng 768-1023px: thanh ứng dụng 72px chỉ icon + nhãn nhỏ.
 * - Điện thoại <768px: năm mục dưới đáy (Chat, Bảng tin, Công việc, Thông báo, Cá nhân); ngăn phải thành trang chi tiết.
 * Trang có thể yêu cầu tràn viền (chat) hoặc ẩn thanh trên điện thoại (màn hội thoại có nút quay lại riêng) qua useChrome.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell, BookOpen, Bot, Building2, CalendarDays, CheckSquare, ChevronDown, ClipboardCheck, FileText, FolderKanban, LayoutGrid, LogOut, MessageCircle, Newspaper, Plus,
  Search, Settings2, ShieldCheck, Sparkles, Target, User, UserCog, Users, WifiOff, Workflow, X
} from "lucide-react";
import { cn, ToastProvider } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { api, useApi } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";
import { RealtimeProvider, useRealtime, useRealtimeStatus, useOnline } from "@/lib/realtime";
import { Avatar } from "./common";

interface NavItem { href: string; label: string; icon: React.ComponentType<{ className?: string }>; perms?: Permission[]; badge?: "chat" | "approvals" | "notifications"; match?: RegExp; guest?: boolean }

export const NAV: NavItem[] = [
  { href: "/chat", label: "Chat", icon: MessageCircle, badge: "chat", match: /^\/chat/, guest: true },
  { href: "/feed", label: "Bảng tin", icon: Newspaper, perms: ["feed.read"], match: /^\/(feed|communities|announcements)/ },
  { href: "/tasks", label: "Công việc", icon: CheckSquare, match: /^\/tasks/, guest: true },
  { href: "/projects", label: "Dự án", icon: FolderKanban, perms: ["task.use"], match: /^\/projects/ },
  { href: "/calendar", label: "Lịch", icon: CalendarDays, match: /^\/(calendar|meetings)/, guest: true },
  { href: "/documents", label: "Tài liệu", icon: FileText, match: /^\/(documents|files)/, guest: true },
  { href: "/directory", label: "Danh bạ", icon: Users, perms: ["directory.read"], match: /^\/directory/ },
  { href: "/performance/goals", label: "Hiệu suất", icon: Target, perms: ["performance.self"], match: /^\/performance/ },
  { href: "/approvals", label: "Phê duyệt", icon: ClipboardCheck, perms: ["approval.request", "approval.decide"], badge: "approvals", match: /^\/approvals/ },
  { href: "/assistant", label: "Trợ lý AI", icon: Sparkles, perms: ["ai.use"], match: /^\/assistant/ }
];

export const ADMIN_NAV: NavItem[] = [
  { href: "/automation", label: "AI & tự động hoá", icon: Workflow, perms: ["ai.manage", "automation.manage"], match: /^\/automation/ },
  { href: "/admin/members", label: "Thành viên & quyền", icon: UserCog, perms: ["admin.members", "admin.roles", "member.offboard"], match: /^\/admin\/members/ },
  { href: "/admin/security", label: "Bảo mật & tích hợp", icon: ShieldCheck, perms: ["admin.security", "admin.integrations", "audit.read"], match: /^\/admin\/security/ }
];

const MOBILE_TABS = [
  { href: "/chat", label: "Chat", icon: MessageCircle, badge: "chat" as const, match: /^\/chat/ },
  { href: "/feed", label: "Bảng tin", icon: Newspaper, match: /^\/(feed|communities|announcements)/ },
  { href: "/tasks", label: "Công việc", icon: CheckSquare, match: /^\/(tasks|projects)/ },
  { href: "/notifications", label: "Thông báo", icon: Bell, badge: "notifications" as const, match: /^\/(notifications|approvals)/ },
  { href: "/me", label: "Cá nhân", icon: User, match: /^\/(me|performance|assistant|calendar|meetings|documents|directory)/ }
];

interface Badges { chat_conversations: number; notifications: number; approvals_pending: number; tasks_overdue: number }

interface Chrome { fullBleed?: boolean; mobileTopBar?: boolean; mobileBottomTabs?: boolean }
const ChromeCtx = React.createContext<{ set: (c: Chrome) => void; badges: Badges | null; refreshBadges: () => void }>({ set: () => undefined, badges: null, refreshBadges: () => undefined });

/** Trang yêu cầu kiểu khung: tràn viền (chat), ẩn thanh trên/dưới trên điện thoại (phòng họp, hội thoại). */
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

function visible(item: NavItem, can: (p: Permission) => boolean, isGuest: boolean): boolean {
  if (isGuest) return Boolean(item.guest);
  return !item.perms || item.perms.some((p) => can(p));
}

function Logo({ compact }: { compact?: boolean }) {
  return (
    <Link href="/chat" className="flex items-center gap-2.5 text-white" aria-label="TAKI WORKSPACE, về Chat">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/15">
        <MessageCircle className="h-5 w-5" aria-hidden />
      </span>
      {compact ? null : (
        <span className="leading-none">
          <span className="block text-[17px] font-extrabold tracking-wide">TAKI</span>
          <span className="block text-[11px] font-bold tracking-[0.12em] text-white/85">WORKSPACE</span>
        </span>
      )}
    </Link>
  );
}

function BadgeDot({ n }: { n: number }) {
  if (!n) return null;
  return <span className="ml-auto min-w-[20px] rounded-full bg-danger px-1.5 text-center text-[11px] font-bold leading-5 text-white">{n > 99 ? "99+" : n}</span>;
}

function SideNav({ badges, compact }: { badges: Badges | null; compact: boolean }) {
  const path = usePathname();
  const { can, session } = useSession();
  const isGuest = Boolean(session?.current?.is_guest);
  const count = (b?: NavItem["badge"]) => (!b || !badges ? 0 : b === "chat" ? badges.chat_conversations : b === "approvals" ? badges.approvals_pending : badges.notifications);
  const admin = ADMIN_NAV.filter((i) => visible(i, can, isGuest));
  const renderItem = (i: NavItem) => {
    const active = i.match ? i.match.test(path) : path === i.href;
    const Icon = i.icon;
    const n = count(i.badge);
    return (
      <li key={i.href}>
        <Link
          href={i.href}
          aria-current={active ? "page" : undefined}
          className={cn(
            "relative flex items-center rounded-lg transition-colors",
            compact ? "mx-auto h-14 w-14 flex-col justify-center gap-0.5 text-[10px]" : "gap-3 px-3 py-2.5 text-[14px] font-medium",
            active ? "bg-white font-semibold text-primary" : "text-white/90 hover:bg-white/10 hover:text-white"
          )}
          title={compact ? i.label : undefined}
        >
          <Icon className={cn("shrink-0", compact ? "h-5 w-5" : "h-[18px] w-[18px]")} aria-hidden />
          <span className={cn(compact && "max-w-[64px] truncate")}>{i.label}</span>
          {compact ? (n ? <span className="absolute right-1 top-1 min-w-[16px] rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-4 text-white">{n > 9 ? "9+" : n}</span> : null) : <BadgeDot n={n} />}
        </Link>
      </li>
    );
  };
  return (
    <nav aria-label="Điều hướng chính" className="flex min-h-0 flex-1 flex-col">
      <ul className={cn("space-y-1", compact ? "px-1" : "px-3")}>{NAV.filter((i) => visible(i, can, isGuest)).map(renderItem)}</ul>
      {admin.length ? (
        <>
          {!compact ? <p className="mt-5 px-6 text-[11px] font-bold uppercase tracking-wider text-white/60">Quản trị</p> : <div className="mx-4 my-3 border-t border-white/20" />}
          <ul className={cn("mt-1 space-y-1", compact ? "px-1" : "px-3")}>{admin.map(renderItem)}</ul>
        </>
      ) : null}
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
  const logout = async () => {
    await api.post("/auth/logout", {});
    window.location.href = "/login";
  };
  const presenceLabel: Record<string, string> = { online: "Đang hoạt động", away: "Tạm vắng", busy: "Đang bận", in_meeting: "Đang họp", offline: "Ngoại tuyến", focus: "Tập trung" };
  return (
    <div ref={ref} className="relative mt-2 border-t border-white/15 p-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" className={cn("flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left text-white hover:bg-white/10", compact && "justify-center")}>
        <Avatar member={{ ...me, online: true }} size={36} ring />
        {compact ? null : (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold">{me.display_name}</span>
            <span className="block truncate text-[11px] text-white/75">{presenceLabel[me.presence] ?? "Đang hoạt động"}</span>
          </span>
        )}
        {compact ? null : <ChevronDown className="h-4 w-4 text-white/70" aria-hidden />}
      </button>
      {open ? (
        <div role="menu" className="absolute bottom-full left-3 z-50 mb-2 w-64 rounded-lg border border-border bg-surface p-1.5 text-sm text-text shadow-lg">
          <div className="border-b border-border px-3 py-2">
            <p className="font-semibold text-navy">{me.full_name}</p>
            <p className="text-xs text-muted">{me.title ?? ""}{session?.current?.tenant ? ` · ${session.current.tenant.short_name}` : ""}</p>
            <p className="mt-1 text-xs text-muted">{session?.current?.role_labels.join(", ")}</p>
          </div>
          <Link role="menuitem" href="/me" className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle" onClick={() => setOpen(false)}><Settings2 className="h-4 w-4" aria-hidden />Cá nhân và cài đặt</Link>
          {(session?.workspaces.length ?? 0) > 1 ? <Link role="menuitem" href="/login?step=workspace" className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle"><Building2 className="h-4 w-4" aria-hidden />Đổi doanh nghiệp</Link> : null}
          <Link role="menuitem" href="/screens" className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-subtle" onClick={() => setOpen(false)}><LayoutGrid className="h-4 w-4" aria-hidden />Danh mục 40 màn hình</Link>
          <button role="menuitem" type="button" onClick={logout} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-danger hover:bg-danger-soft"><LogOut className="h-4 w-4" aria-hidden />Đăng xuất</button>
        </div>
      ) : null}
    </div>
  );
}

const CREATE_ITEMS: { href: string; label: string; perms?: Permission[]; guest?: boolean }[] = [
  { href: "/chat/new", label: "Tin nhắn mới", guest: true },
  { href: "/chat/new-group", label: "Nhóm hoặc kênh mới", perms: ["chat.create_group"] },
  { href: "/tasks/new", label: "Công việc", perms: ["task.use"] },
  { href: "/meetings/new", label: "Cuộc họp", perms: ["meeting.create"] },
  { href: "/feed/compose", label: "Bài viết", perms: ["feed.post"] },
  { href: "/approvals?new=1", label: "Yêu cầu phê duyệt", perms: ["approval.request"] }
];

function TopBar({ badges }: { badges: Badges | null }) {
  const router = useRouter();
  const { can, session } = useSession();
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const isGuest = Boolean(session?.current?.is_guest);
  const ref = React.useRef<HTMLDivElement>(null);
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
  const items = CREATE_ITEMS.filter((i) => (isGuest ? i.guest : !i.perms || i.perms.some((p) => can(p))));
  return (
    <header className="sticky top-0 z-30 hidden h-14 items-center gap-3 border-b border-border bg-surface px-4 md:flex lg:px-6">
      <form
        role="search"
        className="relative max-w-xl flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          router.push(`/search?q=${encodeURIComponent(q.trim())}`);
        }}
      >
        <label htmlFor="global-search" className="sr-only">Tìm kiếm toàn cục</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input id="global-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={isGuest ? "Tìm trong hội thoại của bạn" : "Tìm người, tin nhắn, tệp, bài viết, công việc (Ctrl K)"} className="h-9 w-full rounded-lg border border-border bg-bg pl-9 pr-3 text-sm outline-none focus:border-primary focus:bg-surface" />
      </form>
      <div className="ml-auto flex items-center gap-2">
        <div ref={ref} className="relative">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-strong">
            <Plus className="h-4 w-4" aria-hidden />Tạo mới
          </button>
          {open ? (
            <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border border-border bg-surface p-1.5 text-sm shadow-lg">
              {items.map((i) => (
                <Link key={i.href} role="menuitem" href={i.href} onClick={() => setOpen(false)} className="block rounded-md px-3 py-2 hover:bg-subtle">{i.label}</Link>
              ))}
            </div>
          ) : null}
        </div>
        <Link href="/notifications" className="relative grid h-9 w-9 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label={`Thông báo${badges?.notifications ? `, ${badges.notifications} chưa đọc` : ""}`}>
          <Bell className="h-5 w-5" aria-hidden />
          {badges?.notifications ? <span className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-[18px] text-white">{badges.notifications > 99 ? "99+" : badges.notifications}</span> : null}
        </Link>
      </div>
    </header>
  );
}

function MobileTopBar() {
  const router = useRouter();
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between bg-primary px-4 pt-[env(safe-area-inset-top)] md:hidden">
      <Logo />
      <div className="flex items-center gap-1 text-white">
        <button type="button" onClick={() => router.push("/search")} className="grid h-11 w-11 place-items-center rounded-lg hover:bg-white/10" aria-label="Tìm kiếm"><Search className="h-5 w-5" aria-hidden /></button>
        <Link href="/chat/new" className="grid h-11 w-11 place-items-center rounded-lg hover:bg-white/10" aria-label="Tạo mới"><Plus className="h-5 w-5" aria-hidden /></Link>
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
          const n = t.badge === "chat" ? badges?.chat_conversations ?? 0 : t.badge === "notifications" ? badges?.notifications ?? 0 : 0;
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={active ? "page" : undefined} className={cn("relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium", active ? "text-primary" : "text-muted")}>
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
      Mất kết nối mạng. Bản nháp và tin chưa gửi được giữ lại; hệ thống tự gửi lại và đồng bộ khi có mạng.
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
  useRealtime(["message.created", "notification.created", "notification.updated", "receipt.updated", "approval.updated", "badge.changed", "resync"], () => refreshBadges());
  const ctxValue = React.useMemo(() => ({ set: setChrome, badges: badgesState.data, refreshBadges }), [badgesState.data, refreshBadges]);
  if (!session?.current) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg" aria-busy="true">
        <div className="flex items-center gap-3 text-muted"><span className="h-3 w-3 animate-pulse rounded-full bg-primary" />Đang tải không gian làm việc…</div>
      </div>
    );
  }
  const badges = badgesState.data;
  return (
    <ChromeCtx.Provider value={ctxValue}>
      <div className="flex min-h-screen bg-bg">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Bỏ qua tới nội dung</a>
        {/* Máy tính bảng: thanh 72px */}
        <aside className="sticky top-0 hidden h-screen w-[76px] shrink-0 flex-col bg-rail py-3 md:flex lg:hidden">
          <div className="mb-3 flex justify-center"><Logo compact /></div>
          <div className="min-h-0 flex-1 overflow-y-auto"><SideNav badges={badges} compact /></div>
          <AccountMenu compact />
        </aside>
        {/* Máy tính: thanh có nhãn */}
        <aside className="sticky top-0 hidden h-screen w-[216px] shrink-0 flex-col bg-rail py-4 lg:flex">
          <div className="mb-5 px-5"><Logo /></div>
          <div className="min-h-0 flex-1 overflow-y-auto"><SideNav badges={badges} compact={false} /></div>
          <AccountMenu compact={false} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          {chrome.mobileTopBar === false ? null : <MobileTopBar />}
          <TopBar badges={badges} />
          <ConnectionBanner />
          <main id="main" className={cn("min-w-0 flex-1", chrome.fullBleed ? "" : "p-4 md:p-6", chrome.mobileBottomTabs === false ? "" : "pb-20 md:pb-0", !chrome.fullBleed && "md:pb-6")}>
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

export { X as CloseIcon, BookOpen, Bot };
