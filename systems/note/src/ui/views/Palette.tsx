import React, { useEffect, useMemo, useState } from 'react';
import { useRt, go, itemHref } from '../runtime';
import { Icon, ICON } from '../App';
import { createItem } from '../../core/workspace';
import { t } from '../i18n';
import type { ItemType } from '../../core/types';

/** D07 — Menu lệnh nhanh: tìm hoặc chạy lệnh, dùng hoàn toàn bằng bàn phím. */
export function CommandPalette() {
  const { rt } = useRt();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  useEffect(() => { const f = () => { setOpen(true); setQ(''); setI(0); }; window.addEventListener('taki:palette', f); return () => window.removeEventListener('taki:palette', f); }, []);
  const parent = () => { const t = window.__takiCaptureTarget?.pageId; const p = t ? rt.store.get(t, 'item')?.parentId : null; return p ?? rt.store.list('item', (x) => x.workspaceId === rt.workspaceId && x.itemType === 'project')[0]?.id ?? null; };
  const mk = (t: ItemType, l: string) => ({ label: 'Tạo ' + l, icon: ICON[t], run: () => { const it = createItem(rt.app, { itemType: t, title: l + ' mới', parentId: parent() }); go(itemHref(it.id)); } });
  const commands = useMemo(() => [
    mk('page', 'trang'), mk('database', 'cơ sở dữ liệu'), mk('board', 'Freeform'), mk('map', 'Mind Map'),
    { label: 'Chụp vùng màn hình', icon: '⊡', run: () => window.dispatchEvent(new CustomEvent('taki:capture')) },
    ...[['home', 'Trang chủ', '⌂'], ['inbox', 'Inbox', '▤'], ['tasks', 'Việc của tôi', '✓'], ['notifications', 'Thông báo', '♢'], ['search', 'Tìm kiếm', '⌕'], ['ask', 'Hỏi đáp kho tri thức', '✦'], ['graph', 'Đồ thị tri thức', '⌘'], ['approvals', 'Duyệt tài liệu', '✎'], ['templates', 'Thư viện mẫu', '❏'], ['files', 'Tệp đính kèm', '▤'], ['trash', 'Thùng rác', '⌫'], ['sync', 'Đồng bộ & xung đột', '⟳'], ['import', 'Nhập/xuất & sao lưu', '⇪'], ['members', 'Thành viên', '♙'], ['automation', 'Tự động hóa', '⚙'], ['integrations', 'Tích hợp & API', '⇄'], ['settings', 'Cài đặt', '⚙'], ['admin', 'Quản trị', '▣']].map(([h, l, ic]) => ({ label: t('Mở') + ' ' + t(l), icon: ic, run: () => go('#/' + h) })),
  ], [rt]);
  if (!open) return null;
  const items = rt.index.autocomplete(q, 6).map((x) => ({ label: x.title, icon: ICON[x.itemType], run: () => go(itemHref(x.id)) }));
  const fq = q.toLowerCase();
  const list = [...items, ...commands.filter((c) => !fq || c.label.toLowerCase().includes(fq)), ...(q ? [{ label: `Tìm “${q}” trong workspace`, icon: '⌕', run: () => go('#/search?q=' + encodeURIComponent(q)) }] : [])].slice(0, 14);
  const exec = (k: number) => { const c = list[k]; if (!c) return; setOpen(false); try { c.run(); } catch (e: any) { alert(e.message); } };
  return (
    <div className="shade fixed" onMouseDown={() => setOpen(false)}>
      <div className="modal palette" role="dialog" aria-modal="true" aria-label="Menu lệnh nhanh" onMouseDown={(e) => e.stopPropagation()}>
        <div className="field search" style={{ border: 0, borderBottom: '1px solid var(--line)', borderRadius: 0 }}><Icon c="⌕" />
          <input autoFocus className="bare fill" placeholder={t('Tìm tài liệu hoặc gõ lệnh…')} value={q} aria-activedescendant={'pc-' + i} aria-controls="pc-list"
            onChange={(e) => { setQ(e.target.value); setI(0); }}
            onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((i + 1) % list.length); } if (e.key === 'ArrowUp') { e.preventDefault(); setI((i - 1 + list.length) % list.length); } if (e.key === 'Enter') exec(i); if (e.key === 'Escape') setOpen(false); }} />
          <span className="key">Esc</span></div>
        <div id="pc-list" role="listbox" className="modalbody" style={{ maxHeight: 420, overflow: 'auto', padding: 8 }}>
          {list.map((c, k) => <button key={k} id={'pc-' + k} role="option" aria-selected={k === i} className={'menuitem ' + (k === i ? 'on' : '')} onMouseEnter={() => setI(k)} onClick={() => exec(k)}><Icon c={c.icon} />{c.label}</button>)}
          {!list.length && <p className="muted" style={{ padding: 8 }}>Không có kết quả.</p>}
        </div>
      </div>
    </div>
  );
}
