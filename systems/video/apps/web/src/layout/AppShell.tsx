import { PLATFORM_LABELS, ROLE_LABELS } from '@tva/contracts';
import { Button, cx, DemoBadge, formatRelative, Select, useToast } from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bell, Bot, CalendarCheck2, ChevronDown, Clapperboard, Flame, FolderOpen, Home, Layers, LogOut, Menu, Palette, PanelLeftClose, PanelLeftOpen, Radar, Search, Settings, ShieldAlert, Sparkles, TrendingUp, X,
} from 'lucide-react';
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { api, errorText, useApi } from '../lib/api';
import { UnsavedChangesGuard, useGlobalFilters, useKeepGlobal, useUrlState } from '../lib/filters';
import { useSession } from '../lib/session';

export const NAV: { to: string; label: string; icon: ReactNode; match: string[] }[] = [
  { to: '/overview', label: 'Tổng quan', icon: <Home className="size-[18px]" />, match: ['/overview'] },
  { to: '/brands', label: 'Thương hiệu & kênh', icon: <Layers className="size-[18px]" />, match: ['/brands', '/channels'] },
  { to: '/radar', label: 'Radar thị trường', icon: <Radar className="size-[18px]" />, match: ['/radar'] },
  { to: '/opportunities', label: 'Cơ hội viral', icon: <Flame className="size-[18px]" />, match: ['/opportunities'] },
  { to: '/skills', label: 'Thư viện skill', icon: <Sparkles className="size-[18px]" />, match: ['/skills'] },
  { to: '/styles', label: 'Phong cách video', icon: <Palette className="size-[18px]" />, match: ['/styles'] },
  { to: '/agents', label: 'Quản lý agent', icon: <Bot className="size-[18px]" />, match: ['/agents'] },
  { to: '/production', label: 'Xưởng sản xuất', icon: <Clapperboard className="size-[18px]" />, match: ['/production'] },
  { to: '/approvals', label: 'Duyệt & lịch đăng', icon: <CalendarCheck2 className="size-[18px]" />, match: ['/approvals', '/calendar'] },
  { to: '/analytics', label: 'Hiệu quả & cải tiến', icon: <TrendingUp className="size-[18px]" />, match: ['/analytics', '/learning'] },
  { to: '/assets', label: 'Kho tài nguyên', icon: <FolderOpen className="size-[18px]" />, match: ['/assets'] },
  { to: '/settings', label: 'Cài đặt', icon: <Settings className="size-[18px]" />, match: ['/settings', '/operations'] },
];

function Logo({ compact }: { compact?: boolean }) {
  return (
    <Link to="/overview" className="flex items-center gap-2 font-bold tracking-tight text-ink">
      <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-white">
        <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden><path d="M7 4.5v15l12-7.5z" /></svg>
      </span>
      {!compact && <span className="text-[15px]">TAKI VIDEO AGENT</span>}
    </Link>
  );
}

function Sidebar({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const keep = useKeepGlobal();
  const { pathname } = useLocation();
  return (
    <nav aria-label="Điều hướng chính" className="flex flex-col gap-1 p-3">
      {NAV.map((n) => {
        const active = n.match.some((m) => pathname === m || pathname.startsWith(m + '/'));
        return (
          <NavLink
            key={n.to}
            to={keep(n.to)}
            onClick={onNavigate}
            title={collapsed ? n.label : undefined}
            className={cx(
              'flex items-center gap-3 rounded-input px-3 py-2.5 text-[14px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary',
              active ? 'bg-primary text-white shadow-sm' : 'text-slate-700 hover:bg-slate-100',
              collapsed && 'justify-center px-0',
            )}
          >
            {n.icon}
            {!collapsed && <span className="truncate">{n.label}</span>}
          </NavLink>
        );
      })}
    </nav>
  );
}

function WorkspaceSwitcher() {
  const { me } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-[13px] whitespace-nowrap text-muted 2xl:inline">Không gian làm việc:</span>
      <Select
        aria-label="Chọn workspace"
        className="h-9 w-auto min-w-[120px] max-w-[170px] font-medium"
        value={me.workspace?.id ?? ''}
        options={me.workspaces.map((w) => ({ value: w.id, label: w.name }))}
        onChange={async (e) => {
          try {
            await api.post('/session/workspace', { workspace_id: e.target.value });
            qc.clear();
            nav('/overview');
          } catch (err) {
            toast({ tone: 'error', title: 'Không đổi được workspace', body: errorText(err) });
          }
        }}
      />
      {me.workspace?.is_demo && <DemoBadge label="Dữ liệu demo" className="px-2 py-1 text-[12px] whitespace-nowrap" />}
    </div>
  );
}

function GlobalFilters({ stacked }: { stacked?: boolean }) {
  const [f, set] = useUrlState({ brand: '', channel: '', period: '7d' });
  const brands = useApi<any[]>(['shell', 'brands'], '/brands?limit=100&status=active');
  const channels = useApi<any[]>(['shell', 'channels', f.brand], `/channels?limit=100${f.brand ? `&brand_id=${f.brand}` : ''}`);
  return (
    <div className={stacked ? 'flex flex-col gap-2 [&_select]:max-w-none' : 'hidden items-center gap-2 lg:flex'}>
      <Select aria-label="Khoảng thời gian" className={stacked ? 'h-9' : 'hidden h-9 w-auto max-w-[130px] xl:block'} value={f.period} onChange={(e) => set({ period: e.target.value })} options={[
        { value: '24h', label: '24 giờ qua' }, { value: '7d', label: '7 ngày qua' }, { value: '30d', label: '30 ngày qua' }, { value: '90d', label: '90 ngày qua' },
      ]} />
      <Select aria-label="Thương hiệu" className="h-9 w-auto max-w-[200px]" value={f.brand} placeholder="Tất cả thương hiệu" onChange={(e) => set({ brand: e.target.value, channel: '' })} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} />
      <Select aria-label="Kênh" className="h-9 w-auto max-w-[190px]" value={f.channel} placeholder="Tất cả kênh" onChange={(e) => set({ channel: e.target.value })} options={(channels.data ?? []).map((c) => ({ value: c.id, label: `${c.name} · ${PLATFORM_LABELS[c.platform] ?? c.platform}` }))} />
    </div>
  );
}

function GlobalSearch() {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [debounced, setDebounced] = useState('');
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(t);
  }, [term]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const res = useApi<any[]>(['search', debounced], debounced.length >= 2 ? `/search?q=${encodeURIComponent(debounced)}` : null);
  const TYPE: Record<string, string> = { video: 'Video', opportunity: 'Cơ hội', brand: 'Thương hiệu', channel: 'Kênh', skill: 'Skill', style: 'Phong cách', agent: 'Agent', asset: 'Tài nguyên', competitor: 'Đối thủ' };
  return (
    <div className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
      <input
        ref={inputRef}
        value={term}
        onChange={(e) => { setTerm(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Tìm video, nhiệm vụ, ý tưởng…"
        aria-label="Tìm kiếm"
        className="h-9 w-full rounded-input border border-line bg-slate-50 pr-12 pl-9 text-sm focus:border-primary focus:bg-white focus:outline-none"
      />
      <kbd className="absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border border-line bg-white px-1.5 text-[11px] text-muted sm:block">⌘K</kbd>
      {open && debounced.length >= 2 && (
        <div className="absolute top-11 right-0 left-0 z-40 max-h-96 overflow-y-auto rounded-card border border-line bg-surface p-1 shadow-lg">
          {res.isFetching && !res.data ? (
            <p className="p-3 text-[13px] text-muted">Đang tìm…</p>
          ) : res.error ? (
            <p className="p-3 text-[13px] text-danger">{res.error.message}</p>
          ) : !res.data?.length ? (
            <p className="p-3 text-[13px] text-muted">Không có kết quả cho “{debounced}”</p>
          ) : (
            res.data.map((r) => (
              <button key={`${r.type}-${r.id}`} type="button" onMouseDown={() => { nav(keep(r.link)); setOpen(false); setTerm(''); }} className="flex w-full items-center gap-3 rounded-input px-3 py-2 text-left hover:bg-slate-50">
                <span className="w-20 shrink-0 text-[11px] font-semibold text-muted uppercase">{TYPE[r.type] ?? r.type}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{r.name}</span>
                {r.sub && <span className="shrink-0 text-[12px] text-muted">{r.sub}</span>}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const q = useApi<any[]>(['notifications'], '/notifications', { refetchInterval: 30_000 });
  const qc = useQueryClient();
  const keep = useKeepGlobal();
  const unread = (q.data ?? []).filter((n) => !n.read_at).length;
  return (
    <div className="relative">
      <button type="button" aria-label={`Thông báo, ${unread} chưa đọc`} onClick={() => setOpen((o) => !o)} className="relative rounded-full p-2 text-slate-600 hover:bg-slate-100">
        <Bell className="size-5" />
        {unread > 0 && <span className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-danger text-[10px] font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="absolute top-11 right-0 z-40 w-[min(92vw,380px)] rounded-card border border-line bg-surface shadow-lg">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <p className="font-semibold">Thông báo</p>
            <button type="button" onClick={() => setOpen(false)} aria-label="Đóng"><X className="size-4 text-muted" /></button>
          </div>
          <ul className="max-h-96 divide-y divide-line overflow-y-auto">
            {!q.data?.length && <li className="p-4 text-[13px] text-muted">Không có thông báo cần xử lý.</li>}
            {q.data?.map((n) => (
              <li key={n.id} className={cx('flex gap-3 px-4 py-3 text-[13px]', !n.read_at && 'bg-blue-50/40')}>
                <span className={cx('mt-1 size-2 shrink-0 rounded-full', n.severity === 'error' || n.severity === 'critical' ? 'bg-danger' : n.severity === 'warning' ? 'bg-amber-500' : 'bg-primary')} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{n.title}</p>
                  {n.body && <p className="mt-0.5 line-clamp-2 text-muted">{n.body}</p>}
                  <p className="mt-1 text-[12px] text-muted">{formatRelative(n.created_at)}</p>
                  <div className="mt-1.5 flex gap-3">
                    {n.link && <Link to={keep(n.link)} onClick={() => { api.post(`/notifications/${n.id}/read`).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })); setOpen(false); }} className="font-medium text-primary hover:underline">Xử lý</Link>}
                    <button type="button" className="text-muted hover:text-ink" onClick={() => api.post(`/notifications/${n.id}/resolve`).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))}>Đánh dấu đã xử lý</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 rounded-full py-1 pr-2 pl-1 hover:bg-slate-100" aria-haspopup="menu" aria-expanded={open}>
        <span className="flex size-8 items-center justify-center rounded-full bg-primary/10 text-[13px] font-bold text-primary">{me.user.name.split(' ').slice(-1)[0]?.[0] ?? 'U'}</span>
        <span className="hidden text-sm font-medium md:inline">{me.user.name}</span>
        <ChevronDown className="size-4 text-muted" />
      </button>
      {open && (
        <div role="menu" className="absolute top-11 right-0 z-40 w-64 rounded-card border border-line bg-surface p-1 shadow-lg">
          <div className="px-3 py-2 text-[13px]">
            <p className="font-medium">{me.user.name}</p>
            <p className="text-muted">{me.user.email}</p>
            {me.membership && <p className="mt-1 text-muted">Vai trò: <b className="text-ink">{ROLE_LABELS[me.membership.role]}</b>{me.membership.channel_scope ? ` · ${me.membership.channel_scope.length} kênh` : ''}</p>}
          </div>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); nav('/settings?tab=account'); }} className="flex w-full items-center gap-2 rounded-input px-3 py-2 text-sm hover:bg-slate-50"><Settings className="size-4" /> Tài khoản</button>
          <button type="button" role="menuitem" onClick={async () => { await api.post('/auth/logout'); qc.clear(); nav('/login'); }} className="flex w-full items-center gap-2 rounded-input px-3 py-2 text-sm text-danger hover:bg-red-50"><LogOut className="size-4" /> Đăng xuất</button>
        </div>
      )}
    </div>
  );
}

export function AppShell() {
  const { me } = useSession();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('tva.sidebar') === 'collapsed'; } catch { return false; }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMobileOpen(false), [pathname]);
  useGlobalFilters();
  const toggle = () => {
    setCollapsed((c) => {
      try { localStorage.setItem('tva.sidebar', c ? 'open' : 'collapsed'); } catch { /* bỏ qua */ }
      return !c;
    });
  };
  return (
    <div className="min-h-dvh">
      <UnsavedChangesGuard />
      <header className="sticky top-0 z-30 flex h-header items-center gap-3 border-b border-line bg-surface px-3 md:px-5">
        <button type="button" className="rounded p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Mở menu"><Menu className="size-5" /></button>
        <div className="hidden w-[220px] shrink-0 lg:block"><Logo /></div>
        <div className="lg:hidden"><Logo compact /></div>
        <div className="hidden md:block"><WorkspaceSwitcher /></div>
        <GlobalFilters />
        <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
          <div className="hidden min-w-[200px] flex-1 justify-end sm:flex"><GlobalSearch /></div>
          <Notifications />
          <UserMenu />
        </div>
      </header>
      {me.workspace?.emergency_stop && (
        <div role="alert" className="flex items-center gap-2 bg-danger px-4 py-2 text-[13px] font-medium text-white">
          <ShieldAlert className="size-4" /> Hệ thống đang DỪNG KHẨN: chặn xuất bản, chặn lần chạy mới và bước trả phí.
          <Link to="/settings?tab=operations" className="ml-auto underline">Mở cài đặt vận hành</Link>
        </div>
      )}
      <div className="flex">
        <aside className={cx('sticky top-header hidden h-[calc(100dvh-var(--spacing-header))] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface lg:flex', collapsed ? 'w-[72px]' : 'w-sidebar')}>
          <div className="flex-1"><Sidebar collapsed={collapsed} /></div>
          <button type="button" onClick={toggle} className="m-3 flex items-center justify-center gap-2 rounded-input py-2 text-[13px] text-muted hover:bg-slate-100" aria-label={collapsed ? 'Mở rộng menu' : 'Thu gọn menu'}>
            {collapsed ? <PanelLeftOpen className="size-4" /> : <><PanelLeftClose className="size-4" /> Thu gọn</>}
          </button>
        </aside>
        {mobileOpen && (
          <div className="fixed inset-0 z-40 bg-slate-900/30 lg:hidden" onClick={() => setMobileOpen(false)}>
            <div className="h-full w-[280px] overflow-y-auto bg-surface" onClick={(e) => e.stopPropagation()}>
              <div className="flex h-header items-center justify-between border-b border-line px-4"><Logo /><button type="button" onClick={() => setMobileOpen(false)} aria-label="Đóng menu"><X className="size-5" /></button></div>
              <div className="space-y-2 border-b border-line p-3"><WorkspaceSwitcher /><GlobalFilters stacked /></div>
              <Sidebar collapsed={false} onNavigate={() => setMobileOpen(false)} />
            </div>
          </div>
        )}
        <main className="min-w-0 flex-1 px-4 py-5 pb-24 md:px-6 md:pb-8">
          <Suspense fallback={<div className="p-10 text-center text-muted">Đang tải màn hình…</div>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md py-20 text-center">
      <p className="text-4xl font-bold text-primary">404</p>
      <p className="mt-2 text-muted">Không tìm thấy trang hoặc trang nằm ngoài phạm vi của bạn.</p>
      <Link to="/overview" className="mt-4 inline-block"><Button variant="primary">Về Tổng quan</Button></Link>
    </div>
  );
}
