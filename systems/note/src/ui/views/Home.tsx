import React, { useState } from 'react';
import { useRt, go, itemHref, useCmd, initials } from '../runtime';
import { Topbar, Icon, ICON, TYPE_LABEL, crumbsFor, useCreate } from '../App';
import { recentItems, children, createItem, createWorkspace, togglePin, renameItem } from '../../core/workspace';
import { myTasks, visibleTasks } from '../../core/tasks';
import { BUILTIN_TEMPLATES, createFromTemplate } from '../../core/pages';
import { BOARD_TEMPLATES, applyBoardTemplate } from '../../core/board';
import { canRead } from '../../core/permissions';
import { fmtDate } from '../../core/util';
import { TASK_STATUS_LABEL, type Item, type ItemType } from '../../core/types';
import { NoteApp } from '../../core/app';
import { t } from '../i18n';

export function NewMenu({ parentId, onClose }: { parentId: string | null; onClose(): void }) {
  const create = useCreate();
  const types: ItemType[] = ['page', 'database', 'board', 'map'];
  return (
    <div className="menu pop" role="menu" style={{ right: 0, top: 44 }}>
      {types.map((t) => <button key={t} role="menuitem" className="menuitem" onClick={() => { onClose(); create(t, parentId); }}><Icon c={ICON[t]} />{TYPE_LABEL[t]}</button>)}
      <div className="rule" />
      <a className="menuitem" href="#/templates" onClick={onClose}><Icon c="❏" />Từ thư viện mẫu</a>
      <a className="menuitem" href="#/import" onClick={onClose}><Icon c="⇪" />Nhập dữ liệu</a>
    </div>
  );
}

export function HomeView() {
  const { rt } = useRt();
  const [menu, setMenu] = useState(false);
  const recent = recentItems(rt.app, 6);
  const pinned = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.pinnedBy.includes(rt.userId)).filter((i) => canRead(rt.store, rt.userId, i.id));
  const projects = pinned.length ? pinned : rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && (i.itemType === 'project' || i.itemType === 'database')).filter((i) => canRead(rt.store, rt.userId, i.id)).slice(0, 3);
  const mt = myTasks(rt.app);
  const mine = [...mt.overdue, ...mt.today, ...mt.upcoming];
  const due = (mine.length ? mine : visibleTasks(rt.app).filter((x) => x.status !== 'done').sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity))).slice(0, 4);
  const name = rt.app.member?.name.replace(' (demo)', '') ?? '';
  const sub = (i: Item) => {
    const parent = i.parentId ? rt.store.get(i.parentId, 'item')?.title : '';
    if (i.itemType === 'board') return `${parent} · ${rt.store.list('boardObject', (o) => o.boardId === i.id && o.type === 'frame').length} khung`;
    if (i.itemType === 'map') return `${parent} · ${rt.store.list('mapNode', (n) => n.mapId === i.id && n.parentId !== null && rt.store.get(n.parentId, 'mapNode')?.parentId === null).length} nhánh`;
    if (i.itemType === 'database') return `${parent} · ${rt.store.list('item', (r) => r.databaseId === i.id && r.itemType === 'record').length} bản ghi`;
    return `${parent} · Sửa ${new Date(i.updatedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;
  };
  const empty = !recent.length;
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Trang chủ' }]} />
      <main className="main tinted" id="main-content">
        <div className="body scroll">
          <div className="heading">
            <div><h1>{t('Trang chủ')}</h1><p>{t('Chào {name}. Đây là những tài liệu và đầu việc gần nhất.', { name })}</p></div>
            <div style={{ position: 'relative' }}>
              <button className="btn primary" onClick={() => setMenu(!menu)} aria-haspopup="menu"><Icon c="+" />{t('Tạo mới')}</button>
              {menu && <NewMenu parentId={null} onClose={() => setMenu(false)} />}
            </div>
          </div>
          <div className="card row" style={{ padding: 16 }}>
            <span className="symbol big"><Icon c="⊡" /></span>
            <div className="fill"><h2>{t('Ghi lại điều đang làm')}</h2><p>{t('Chụp một vùng rồi đưa ảnh vào đúng đoạn ghi chú.')}</p></div>
            <span className="key">Ctrl / ⌘ + ⇧ + 4</span>
            <button className="btn primary" onClick={() => window.dispatchEvent(new CustomEvent('taki:capture'))}><Icon c="⊡" />{t('Chụp vùng')}</button>
          </div>
          {empty ? (
            <div className="card centerstate" style={{ marginTop: 22 }}>
              <span className="symbol big"><Icon c="▧" /></span>
              <h2>Workspace chưa có tài liệu</h2>
              <p>Tạo trang đầu tiên hoặc bắt đầu từ một mẫu có sẵn.</p>
              <div className="row"><button className="btn primary" onClick={() => setMenu(true)}>Tạo trang</button><a className="btn" href="#/templates">Dùng mẫu</a></div>
            </div>
          ) : (
            <>
              <h2 className="section">{t('Tài liệu gần đây')}</h2>
              <div className="grid g3">
                {recent.map((i) => (
                  <a key={i.id} className="card" href={itemHref(i.id)}>
                    <div className="row"><span className="symbol"><Icon c={ICON[i.itemType]} /></span><h3 className="ellipsis">{i.title}</h3></div>
                    <p style={{ marginTop: 10 }}>{sub(i)}</p>
                    <div className="row bold" style={{ marginTop: 8, fontSize: 12 }}><Icon c="↗" />Mở {TYPE_LABEL[i.itemType].toLowerCase()}</div>
                  </a>
                ))}
              </div>
              <h2 className="section">{t('Dự án ghim và đầu việc')}</h2>
              <div className="grid g2">
                <div className="card list">
                  {projects.map((p) => (
                    <a key={p.id} className="listrow" href={itemHref(p.id)}>
                      <span className="symbol"><Icon c={ICON[p.itemType]} /></span>
                      <div className="listcopy"><strong>{p.title}</strong><small>{TYPE_LABEL[p.itemType]} · {children(rt.app, p.id, { includeRecords: true }).length} mục</small></div>
                    </a>
                  ))}
                  {!projects.length && <p className="muted">Chưa ghim dự án nào.</p>}
                </div>
                <div className="card list">
                  {due.map((tk) => (
                    <a key={tk.id} className="listrow" href={tk.source ? itemHref(tk.source.id) : '#/tasks'}>
                      <span className="symbol"><Icon c={tk.status === 'done' ? '✓' : '◷'} /></span>
                      <div className="listcopy"><strong>{tk.title}</strong><small>{rt.store.list('member', (m) => m.userId === tk.assigneeId)[0]?.name.replace(' (demo)', '') ?? 'Chưa giao'} · {fmtDate(tk.due)}</small></div>
                      <span className={'chip ' + (tk.due && tk.due < Date.now() ? 'red' : 'blue')}>{t(TASK_STATUS_LABEL[tk.status])}</span>
                    </a>
                  ))}
                  {!due.length && <p className="muted">Không có việc sắp đến hạn.</p>}
                </div>
              </div>
            </>
          )}
        </div>
      </main>
    </>
  );
}

/** D04 — Không gian / dự án / thư mục. */
export function ProjectView({ item }: { item: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const [menu, setMenu] = useState(false);
  const kids = children(rt.app, item.id);
  const [title, setTitle] = useState(item.title);
  return (
    <>
      <Topbar crumbs={crumbsFor(rt.app, item.id)} extra={<a className="btn" href={itemHref(item.id) + '/share'}><Icon c="♙" />Chia sẻ</a>} />
      <main className="main tinted" id="main-content">
        <div className="body scroll">
          <div className="heading">
            <div className="fill">
              <input className="titleinput" aria-label="Tên" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== item.title && run(() => renameItem(rt.app, item.id, title))} />
              <p>{TYPE_LABEL[item.itemType]} · {kids.length} mục · Chủ sở hữu {rt.store.list('member', (m) => m.userId === item.ownerId)[0]?.name ?? ''}</p>
            </div>
            <button className="btn" onClick={() => run(() => togglePin(rt.app, item.id))}>{item.pinnedBy.includes(rt.userId) ? '★ Đã ghim' : '☆ Ghim'}</button>
            <div style={{ position: 'relative' }}>
              <button className="btn primary" onClick={() => setMenu(!menu)}><Icon c="+" />Tạo trong đây</button>
              {menu && <NewMenu parentId={item.id} onClose={() => setMenu(false)} />}
            </div>
          </div>
          <div className="grid g3">
            {kids.map((k) => (
              <a key={k.id} className="card" href={itemHref(k.id)}>
                <div className="row"><span className="symbol"><Icon c={ICON[k.itemType]} /></span><div className="fill"><h3>{k.title}</h3><small>{TYPE_LABEL[k.itemType]}{k.docStatus ? ' · ' + ({ draft: 'Nháp', pending: 'Chờ duyệt', published: 'Đã ban hành', archived: 'Lưu trữ' } as any)[k.docStatus] : ''}</small></div></div>
              </a>
            ))}
            {!kids.length && <div className="card centerstate"><p>Chưa có nội dung. Tạo trang, cơ sở dữ liệu, Freeform hoặc Mind Map.</p></div>}
          </div>
        </div>
      </main>
    </>
  );
}

/** D05 — Thư viện mẫu. */
export function TemplatesView() {
  const { rt } = useRt();
  const run = useCmd();
  const custom = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && !!i.isTemplate);
  const parent = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.itemType === 'project')[0]?.id ?? null;
  const [target, setTarget] = useState<string | null>(parent);
  const containers = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['space', 'project', 'folder'].includes(i.itemType));
  return (
    <>
      <Topbar crumbs={[{ label: 'Thư viện mẫu' }]} />
      <main className="main tinted" id="main-content">
        <div className="body scroll">
          <div className="heading"><div><h1>Thư viện mẫu</h1><p>Mẫu tạo đúng loại mục, quyền theo nơi tạo.</p></div>
            <label className="row">Tạo vào <select className="field" value={target ?? ''} onChange={(e) => setTarget(e.target.value || null)}><option value="">(Gốc)</option>{containers.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
          </div>
          <h2 className="section">Trang</h2>
          <div className="grid g4">
            {BUILTIN_TEMPLATES.map((t) => (
              <button key={t.key} className="card tile" onClick={() => { const p = run(() => createFromTemplate(rt.app, t.key, target)); if (p) go(itemHref(p.id)); }}>
                <span className="symbol">{t.icon}</span><h3>{t.title}</h3><small>{t.blocks.length} khối</small>
              </button>
            ))}
          </div>
          <h2 className="section">Freeform</h2>
          <div className="grid g4">
            {Object.entries(BOARD_TEMPLATES).map(([k, t]) => (
              <button key={k} className="card tile" onClick={() => { const b = run(() => { const b = createItem(rt.app, { itemType: 'board', title: t.title, parentId: target }); applyBoardTemplate(rt.app, b.id, k); return b; }); if (b) go(itemHref(b.id)); }}>
                <span className="symbol"><Icon c="▦" /></span><h3>{t.title}</h3><small>{t.objects.length} đối tượng</small>
              </button>
            ))}
          </div>
          <h2 className="section">Mẫu của workspace</h2>
          <div className="grid g4">
            {custom.map((t) => <button key={t.id} className="card tile" onClick={() => { const p = run(() => createFromTemplate(rt.app, t.id, target)); if (p) go(itemHref(p.id)); }}><span className="symbol"><Icon c={ICON[t.itemType]} /></span><h3>{t.title}</h3></button>)}
            {!custom.length && <p className="muted">Chưa có. Mở một trang → ⋯ → "Lưu làm mẫu".</p>}
          </div>
        </div>
      </main>
    </>
  );
}

/** D01/D02 — Bắt đầu sử dụng, tạo workspace. */
export function OnboardingView() {
  const { rt, setWorkspace } = useRt();
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'personal' | 'team'>('personal');
  const [start, setStart] = useState<'templates' | 'empty' | 'import'>('templates');
  const create = () => {
    const ws = createWorkspace(rt.store, { name: name.trim() || 'Workspace của tôi', mode, userId: rt.userId, userName: rt.app.member?.name ?? 'Tôi' });
    const app = new NoteApp(rt.store, rt.userId, ws.id);
    const sp = createItem(app, { itemType: 'space', title: 'Không gian chính', parentId: null });
    if (start === 'templates') { createFromTemplate(app, 'meeting', sp.id); createFromTemplate(app, 'sop', sp.id); }
    setWorkspace(ws.id);
    if (start === 'import') setTimeout(() => go('#/import'), 50);
  };
  return (
    <div className="splash">
      <section>
        <div className="brand"><span className="logo" /><span>TAKI ONE NOTE</span></div>
        {step === 0 ? (
          <>
            <h1>Chụp, ghi, nối ý và giao việc trong một nơi</h1>
            <p>Trang ghi chú, cơ sở dữ liệu, Freeform và Mind Map dùng chung một thư viện tài liệu. Chế độ cá nhân chạy ngay trên máy, không cần đăng nhập.</p>
            <div className="row choice"><button className="btn primary" onClick={() => setStep(1)}>Bắt đầu</button><a className="btn" href="#/home">Mở workspace demo</a></div>
          </>
        ) : (
          <div className="stack">
            <h1>Tạo workspace</h1>
            <label><span className="label">Tên workspace</span><input className="field" style={{ width: '100%' }} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Nhóm đào tạo" /></label>
            <fieldset className="stack"><legend className="label">Loại</legend>
              <label className="row"><input type="radio" checked={mode === 'personal'} onChange={() => setMode('personal')} /> Cá nhân — lưu trên máy, không cần tài khoản</label>
              <label className="row"><input type="radio" checked={mode === 'team'} onChange={() => setMode('team')} /> Đội nhóm — đồng bộ khi đã cấu hình dịch vụ</label>
            </fieldset>
            <fieldset className="stack"><legend className="label">Bắt đầu với</legend>
              <label className="row"><input type="radio" checked={start === 'templates'} onChange={() => setStart('templates')} /> Bộ mẫu (họp, SOP)</label>
              <label className="row"><input type="radio" checked={start === 'import'} onChange={() => setStart('import')} /> Nhập dữ liệu</label>
              <label className="row"><input type="radio" checked={start === 'empty'} onChange={() => setStart('empty')} /> Trống</label>
            </fieldset>
            <div className="row"><button className="btn" onClick={() => setStep(0)}>Quay lại</button><button className="btn primary" onClick={create}>Tạo workspace</button></div>
          </div>
        )}
      </section>
      <section className="showcase">
        <div className="grid g2 previewtiles">
          {['Trang', 'Freeform', 'Mind Map', 'Cơ sở dữ liệu'].map((t) => <div key={t} className="card"><strong>{t}</strong><div className="miniLines"><i /><i /><i /><i /></div></div>)}
        </div>
      </section>
    </div>
  );
}

export { initials };
