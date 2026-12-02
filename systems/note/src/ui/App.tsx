import React, { useEffect, useState } from 'react';
import { useRt, useRoute, go, itemHref, initials, useCmd, usePeers } from './runtime';
import { t, setLang } from './i18n';
import { Resizer, applySavedWidths } from './Resizer';
applySavedWidths();
import { children, breadcrumb, createItem, resolveLink } from '../core/workspace';
import type { Item, ItemType } from '../core/types';
import { syncState, SYNC_LABEL } from '../core/sync';
import { HomeView, OnboardingView, TemplatesView, ProjectView } from './views/Home';
import { PageView } from './views/Page';
import { BoardView } from './views/Board';
import { MapView } from './views/MindMap';
import { DatabaseView, RecordView } from './views/Database';
import { InboxView, SearchView, TasksView, NotificationsView, AskView } from './views/Work';
import { TrashView, FilesView, SettingsView, AdminView, MembersView, SyncView, AutomationView, IntegrationsView, ImportExportView, ApprovalsView, ShareView } from './views/Admin';
import { CaptureOverlay, CapturePreview, useCaptureHotkey } from './views/Capture';
import { CommandPalette } from './views/Palette';
import { LinkState, ShareLanding } from './views/States';
import { ScanView } from './views/Scan';
import { GraphView } from './views/Graph';
import { AppLock } from './views/Lock';

export const ICON: Record<string, string> = { space: '▱', folder: '▱', project: '▱', page: '▧', board: '▦', map: '⌘', database: '▥', record: '▤' };
export const TYPE_LABEL: Record<string, string> = { space: 'Không gian', folder: 'Thư mục', project: 'Dự án', page: 'Trang', board: 'Freeform', map: 'Mind Map', database: 'Cơ sở dữ liệu', record: 'Bản ghi' };

export function Icon({ c }: { c: string }) { return <span className="icon" aria-hidden="true">{c}</span>; }

function TreeNode({ item, depth, current }: { item: Item; depth: number; current?: string }) {
  const { rt } = useRt();
  const [open, setOpen] = useState(depth < 2);
  const kids = children(rt.app, item.id);
  return (
    <>
      <div className={'navitem ' + (current === item.id ? 'on' : '')} style={{ paddingLeft: 8 + depth * 12 }} role="treeitem" aria-expanded={kids.length ? open : undefined} aria-selected={current === item.id}>
        {kids.length ? <button className="twisty" aria-label={open ? 'Thu gọn' : 'Mở rộng'} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button> : <span className="twisty" />}
        <a href={itemHref(item.id)} className="row fill" style={{ gap: 9, minWidth: 0 }} draggable onDragStart={(e) => e.dataTransfer.setData('text/taki-item', item.id)}>
          <Icon c={ICON[item.itemType]} /><span className="ellipsis">{item.title || 'Chưa đặt tên'}</span>
        </a>
      </div>
      {open && kids.map((k) => <TreeNode key={k.id} item={k} depth={depth + 1} current={current} />)}
    </>
  );
}

function Sidebar({ current, route }: { current?: string; route: string }) {
  const { rt, setUser, setWorkspace } = useRt();
  const [menu, setMenu] = useState(false);
  const [wsMenu, setWsMenu] = useState(false);
  const ws = rt.app.workspace;
  const roots = children(rt.app, null).filter((i) => !i.isTemplate);
  const me = rt.app.member;
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId && m.active);
  const workspaces = rt.store.list('workspace').filter((w) => rt.store.list('member', (m) => m.workspaceId === w.id && m.userId === rt.userId && m.active).length);
  const unread = rt.store.list('notification', (n) => n.userId === rt.userId && !n.read && n.workspaceId === rt.workspaceId).length;
  const inbox = rt.store.list('inbox', (i) => i.ownerId === rt.userId && !i.processed && i.workspaceId === rt.workspaceId).length;
  const nav = (h: string, ic: string, label: string, badge?: number) => (
    <a className={'navitem ' + (route === h ? 'on' : '')} href={'#/' + h}><Icon c={ic} /><span>{label}</span>{badge ? <span className="badge">{badge}</span> : null}</a>
  );
  return (
    <aside className="side" aria-label="Điều hướng">
      <Resizer cssVar="--side-w" storageKey="taki:sideW" min={190} max={420} def={244} edge="left" label="Đổi độ rộng thanh bên" />
      <div className="brand"><span className="logo" role="button" tabIndex={0} aria-label="Mở thanh bên" onClick={() => document.querySelector('.compact') && window.dispatchEvent(new CustomEvent('taki:sidebar'))} /><span>TAKI ONE NOTE</span><button className="btn ghost square tinybtn right collapsebtn" aria-label="Thu gọn / mở thanh bên" title="Thu gọn thanh bên (Ctrl+\\)" onClick={() => window.dispatchEvent(new CustomEvent('taki:sidebar'))}>⇤</button></div>
      <div style={{ position: 'relative' }}>
        <button className="workspace row btn-reset" onClick={() => setWsMenu(!wsMenu)} aria-haspopup="menu" aria-expanded={wsMenu}>
          <span className="symbol"><Icon c="▱" /></span>
          <div className="fill" style={{ textAlign: 'left' }}><strong>{ws?.name}</strong><div className="tiny">{t(ws?.mode === 'team' ? 'Workspace đội nhóm' : 'Workspace cá nhân')}</div></div>
          <Icon c="⌄" />
        </button>
        {wsMenu && (
          <div className="menu pop" role="menu" style={{ top: 64, left: 0, right: 0 }}>
            {workspaces.map((w) => <button key={w.id} role="menuitem" className="menuitem" onClick={() => { setWsMenu(false); setWorkspace(w.id); }}>{w.id === rt.workspaceId ? '✓ ' : ''}{w.name}</button>)}
            <div className="rule" />
            <button className="menuitem" role="menuitem" onClick={() => { setWsMenu(false); go('#/onboarding'); }}>＋ Tạo hoặc tham gia workspace</button>
          </div>
        )}
      </div>
      <nav className="navgroup" aria-label="Chính">
        {nav('home', '⌂', t('Trang chủ'))}
        {nav('inbox', '▤', 'Inbox', inbox)}
        {nav('search', '⌕', t('Tìm kiếm'))}
        {nav('tasks', '✓', t('Việc của tôi'))}
        {nav('notifications', '♢', 'Thông báo', unread)}
      </nav>
      <nav className="navgroup tree" aria-label="Không gian" role="tree" onDragOver={(e) => e.preventDefault()}>
        <div className="navtitle row spread">{t('KHÔNG GIAN')} <button className="btn ghost square tinybtn" aria-label="Tạo không gian" onClick={() => { const it = createItem(rt.app, { itemType: 'space', title: 'Không gian mới', parentId: null }); go(itemHref(it.id)); }}>＋</button></div>
        {roots.map((r) => <TreeNode key={r.id} item={r} depth={0} current={current} />)}
      </nav>
      <nav className="navgroup" aria-label="Workspace">
        <div className="navtitle">{t('WORKSPACE')}</div>
        {nav('graph', '⌘', t('Đồ thị tri thức'))}
        {nav('approvals', '✎', t('Duyệt tài liệu'))}
        {nav('files', '▤', t('Tệp đính kèm'))}
        {nav('trash', '⌫', t('Thùng rác'))}
        {nav('settings', '⚙', t('Cài đặt'))}
        {rt.app.isAdmin && nav('admin', '▣', t('Quản trị'))}
      </nav>
      <div className="account" style={{ position: 'relative' }}>
        <div className="row">
          <span className="avatar">{initials(me?.name)}</span>
          <div className="fill"><strong>{me?.name?.replace(' (demo)', '')}</strong><br /><small>{ws?.name} · {roleLabel(me?.role)}</small></div>
          <button className="btn ghost square" aria-label="Tài khoản" onClick={() => setMenu(!menu)}>⋯</button>
        </div>
        {menu && (
          <div className="menu pop" role="menu" style={{ bottom: 52, left: 0, right: 0 }}>
            <div className="tiny" style={{ padding: '4px 8px' }}>Đổi người dùng demo (kiểm tra quyền)</div>
            {members.map((m) => <button key={m.id} role="menuitem" className="menuitem" onClick={() => { setMenu(false); setUser(m.userId); }}>{m.userId === rt.userId ? '✓ ' : ''}{m.name} · {roleLabel(m.role)}</button>)}
          </div>
        )}
      </div>
    </aside>
  );
}

export const roleLabel = (r?: string) => t(({ owner: 'Chủ sở hữu', admin: 'Quản trị', member: 'Thành viên', guest: 'Khách' } as any)[r ?? ''] ?? '');

function SyncChip() {
  const { rt } = useRt();
  const ws = rt.app.workspace;
  const st = syncState(rt.store, rt.workspaceId, ws?.mode === 'team');
  const pending = rt.store.ops.filter((o) => o.workspaceId === rt.workspaceId && o.status !== 'synced').length;
  const cls = st === 'attention' ? 'red' : st === 'pending' ? 'amber' : 'green';
  const label = !rt.online && ws?.mode === 'team' ? `Offline · ${pending} ${t('Chờ đồng bộ').toLowerCase()}` : st === 'pending' ? `${t(SYNC_LABEL[st])} · ${pending}` : t(SYNC_LABEL[st]);
  return <a href="#/sync" className={'chip ' + cls} title="Trạng thái lưu và đồng bộ">{label}</a>;
}

// ---------- Tab tài liệu (nhớ theo thiết bị) ----------
const TABS_KEY = 'taki:tabs';
export function readTabs(): string[] { try { return JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]'); } catch { return []; } }
function writeTabs(t: string[]) { try { localStorage.setItem(TABS_KEY, JSON.stringify(t.slice(-8))); } catch { /* */ } window.dispatchEvent(new CustomEvent('taki:tabs')); }
export function openTab(id: string) { const t = readTabs(); if (!t.includes(id)) writeTabs([...t, id]); }
export function closeTab(id: string, current?: string) {
  const t = readTabs(); const i = t.indexOf(id); const n = t.filter((x) => x !== id); writeTabs(n);
  if (id === current) go(n.length ? itemHref(n[Math.min(i, n.length - 1)]) : '#/home');
}
function TabStrip() {
  const { rt } = useRt();
  const [tabs, setTabs] = useState(readTabs);
  const { parts } = useRoute();
  useEffect(() => { const f = () => setTabs(readTabs()); window.addEventListener('taki:tabs', f); return () => window.removeEventListener('taki:tabs', f); }, []);
  const cur = parts[0] === 'item' ? parts[1] : undefined;
  const shown = tabs.map((id) => rt.store.get(id, 'item')).filter(Boolean) as Item[];
  if (shown.length < 2) return null;
  return (
    <div className="tabstrip" role="tablist" aria-label="Tài liệu đang mở">
      {shown.map((it) => (
        <div key={it.id} role="tab" aria-selected={it.id === cur} className={'doctab ' + (it.id === cur ? 'on' : '')} onAuxClick={(e) => { if (e.button === 1) closeTab(it.id, cur); }}>
          <a href={itemHref(it.id)} title={it.title}><Icon c={ICON[it.itemType]} /><span className="ellipsis">{it.title}</span></a>
          <button className="btn-reset" aria-label={'Đóng ' + it.title} onClick={() => closeTab(it.id, cur)}>×</button>
        </div>
      ))}
    </div>
  );
}

function PeerAvatars() {
  const { parts } = useRoute();
  const peers = usePeers(parts[0] === 'item' ? parts[1] : undefined);
  const uniq = [...new Map(peers.map((p) => [p.userId, p])).values()];
  if (!uniq.length) return null;
  return (
    <div className="avatars peers" aria-label={'Đang xem: ' + uniq.map((p) => p.name).join(', ')} title={'Đang xem: ' + uniq.map((p) => p.name + (p.blockId ? ' (đang sửa)' : '')).join(', ')}>
      {uniq.slice(0, 4).map((p) => <span key={p.sessionId} className="avatar" style={{ background: p.color, color: '#fff' }}>{initials(p.name)}</span>)}
      {uniq.length > 4 && <span className="avatar">+{uniq.length - 4}</span>}
    </div>
  );
}

export function Topbar({ crumbs, extra }: { crumbs: { label: string; href?: string }[]; extra?: React.ReactNode }) {
  return (
    <header className="topbar">
      <TabStrip />
      <nav className="crumb" aria-label="Breadcrumb">
        <button className="btn ghost square" aria-label="Quay lại" onClick={() => history.back()}>‹</button>
        <button className="btn ghost square" aria-label="Tiến" onClick={() => history.forward()}>›</button>
        {crumbs.map((c, i) => (
          <React.Fragment key={i}>
            {i > 0 && <span>›</span>}
            {i === crumbs.length - 1 ? <strong>{c.label}</strong> : <a href={c.href}>{c.label}</a>}
          </React.Fragment>
        ))}
      </nav>
      <div className="right row">
        <PeerAvatars />
        <SyncChip />
        <button className="btn soft" onClick={() => window.dispatchEvent(new CustomEvent('taki:capture'))} title="Chụp vùng (Ctrl+Shift+4)"><Icon c="⊡" />{t('Chụp')}</button>
        {extra}
        <button className="btn ghost square" aria-label="Menu lệnh (Ctrl+K)" onClick={() => window.dispatchEvent(new CustomEvent('taki:palette'))}>⋯</button>
      </div>
    </header>
  );
}

export function crumbsFor(rtApp: any, id: string) {
  return breadcrumb(rtApp, id).map((i) => ({ label: i.title, href: itemHref(i.id) }));
}

function ItemRoute({ id, sub }: { id: string; sub?: string }) {
  const { rt } = useRt();
  const link = resolveLink(rt.app, id);
  if (link.state !== 'ok' || !link.item) return <><Topbar crumbs={[{ label: 'Liên kết' }]} /><main className="main tinted"><LinkState id={id} state={link.state} /></main></>;
  const raw: any = rt.store.getRaw(id);
  const item = link.item;
  if (sub === 'share') return <ShareView item={item} />;
  const view: Record<ItemType, JSX.Element> = {
    page: <PageView page={item} focusBlock={raw?.kind === 'block' ? id : undefined} />,
    board: <BoardView board={item} />,
    map: <MapView map={item} />,
    database: <DatabaseView db={item} />,
    record: <RecordView record={item} />,
    space: <ProjectView item={item} />, folder: <ProjectView item={item} />, project: <ProjectView item={item} />,
  };
  return view[item.itemType];
}

export function App() {
  const { rt } = useRt();
  const { parts } = useRoute();
  const [r0, r1, r2] = parts;
  const [compact, setCompact] = useState(() => { try { const v = localStorage.getItem('taki:sidebar'); if (v) return v === 'compact'; } catch { /* */ } return matchMedia('(max-width: 1180px)').matches; });
  useEffect(() => {
    const toggle = () => setCompact((c) => { try { localStorage.setItem('taki:sidebar', c ? 'open' : 'compact'); } catch { /* */ } return !c; });
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === '\\') { e.preventDefault(); toggle(); } };
    window.addEventListener('taki:sidebar', toggle); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('taki:sidebar', toggle); window.removeEventListener('keydown', key); };
  }, []);
  useEffect(() => { if (r0 === 'item' && r1 && (rt.store.getRaw(r1) as any)?.kind === 'item') openTab(r1); }, [r0, r1]);
  useEffect(() => { rt.presence.update({ itemId: r0 === 'item' ? r1 : undefined, blockId: undefined, cursor: undefined, presenting: undefined }); }, [r0, r1, rt.presence]);
  // Báo đường dẫn cho vỏ TAKI ONE khi đang nhúng (không kèm dữ liệu nghiệp vụ)
  useEffect(() => { if (document.documentElement.dataset.takiEmbed === '1') window.parent.postMessage({ type: 'taki-one:route', app: 'note', path: location.pathname + location.hash, title: document.title }, '*'); }, [r0, r1]);
  useCaptureHotkey();
  useEffect(() => {
    const prefs: any = rt.store.meta['prefs:' + rt.userId] ?? {};
    const root = document.documentElement;
    const dark = prefs.theme === 'dark' || (prefs.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.body.classList.toggle('dark', dark);
    root.style.fontSize = (prefs.fontSize ?? 14) + 'px';
    document.body.classList.toggle('reduce-motion', !!prefs.reduceMotion);
    document.body.classList.toggle('dense', prefs.density === 'compact');
    setLang(prefs.lang === 'en' ? 'en' : 'vi');
  });
  useEffect(() => { const f = () => { try { if (localStorage.getItem('taki:sidebar')) return; } catch { /* */ } setCompact(matchMedia('(max-width: 1180px)').matches); }; window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
  const route = r0 ?? 'home';
  let content: JSX.Element;
  switch (route) {
    case 'item': content = <ItemRoute id={r1} sub={r2} />; break;
    case 'inbox': content = <InboxView />; break;
    case 'search': content = <SearchView />; break;
    case 'tasks': content = <TasksView />; break;
    case 'notifications': content = <NotificationsView />; break;
    case 'ask': content = <AskView />; break;
    case 'approvals': content = <ApprovalsView />; break;
    case 'files': content = <FilesView />; break;
    case 'trash': content = <TrashView />; break;
    case 'settings': content = <SettingsView />; break;
    case 'admin': content = <AdminView />; break;
    case 'members': content = <MembersView />; break;
    case 'sync': content = <SyncView />; break;
    case 'automation': content = <AutomationView />; break;
    case 'integrations': content = <IntegrationsView />; break;
    case 'import': content = <ImportExportView />; break;
    case 'templates': content = <TemplatesView />; break;
    case 'capture': content = <CapturePreview />; break;
    case 'onboarding': content = <OnboardingView />; break;
    case 's': content = <ShareLanding token={r1} />; break;
    case 'scan': content = <ScanView />; break;
    case 'graph': content = <GraphView />; break;
    default: content = <HomeView />;
  }
  if (route === 'onboarding') return <>{content}<CaptureOverlay /><CommandPalette /></>;
  const current = route === 'item' ? (rt.store.getRaw(r1) as any)?.kind === 'item' ? r1 : (rt.store.getRaw(r1) as any)?.pageId : undefined;
  return (
    <div className={compact ? 'compact' : ''}>
      <a className="skip" href="#main-content">{t('Bỏ qua điều hướng')}</a>
      <div className="app">
        <Sidebar current={current} route={route} />
        {content}
      </div>
      <nav className="mobilenav" aria-label="Điều hướng mobile">
        <a href="#/home"><Icon c="⌂" />Trang chủ</a>
        <a href="#/inbox"><Icon c="▤" />Inbox</a>
        <a href="#/scan" className="snap"><Icon c="◉" />Quét</a>
        <a href="#/search"><Icon c="⌕" />Tìm</a>
        <a href="#/tasks"><Icon c="✓" />Việc</a>
      </nav>
      <CaptureOverlay />
      <CommandPalette />
      <AppLock />
    </div>
  );
}

export function useCreate() {
  const { rt } = useRt();
  const run = useCmd();
  return (itemType: ItemType, parentId: string | null, title?: string) => {
    const it = run(() => createItem(rt.app, { itemType, title: title ?? ({ page: 'Trang mới', database: 'Cơ sở dữ liệu mới', board: 'Freeform mới', map: 'Mind Map mới' } as any)[itemType] ?? 'Mục mới', parentId }));
    if (it) go(itemHref(it.id));
    return it;
  };
}
