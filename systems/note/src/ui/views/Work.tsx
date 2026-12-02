import React, { useEffect, useRef, useState } from 'react';
import { useRt, useCmd, go, itemHref, useRoute, useAssetUrl } from '../runtime';
import { Topbar, Icon, ICON, TYPE_LABEL } from '../App';
import { inboxList, moveInboxToPage, quickCapture, insertBlock } from '../../core/pages';
import { createTask, myTasks, setTaskStatus, updateTask, visibleTasks, type MyTaskBucket, runReminders } from '../../core/tasks';
import { insertCapturedAssets } from '../../core/pages';
import { createAsset } from '../../core/assets';
import { ask } from '../../core/ai';
import { fmtDate, fold } from '../../core/util';
import { canEdit } from '../../core/permissions';
import { TASK_STATUS_LABEL, type ID, type Item, type Task, type TaskStatus } from '../../core/types';
import { createReference } from '../../core/tasks';
import { Thumb } from './Capture';
import { t } from '../i18n';
import { serviceAvailable, serviceAsk } from '../aiService';

/** D06 — Inbox. */
export function InboxView() {
  const { rt, toast } = useRt();
  const run = useCmd();
  const items = inboxList(rt.app);
  const [sel, setSel] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [target, setTarget] = useState('');
  const [showDone, setShowDone] = useState(false);
  const shown = items.filter((i) => showDone || !i.processed);
  const targets = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['page', 'board', 'map', 'database'].includes(i.itemType) && !i.isTemplate).filter((i) => canEdit(rt.store, rt.userId, i.id));
  const add = () => {
    if (!text.trim()) return;
    run(() => quickCapture(rt.app, { type: /^https?:\/\//.test(text.trim()) ? 'link' : 'text', text: text.trim() }));
    setText('');
  };
  const moveTo = (ids: string[]) => {
    const t = rt.store.get(target, 'item'); if (!t) return;
    run(() => rt.store.tx('inboxMove', () => {
      for (const id of ids) {
        const it = rt.store.get(id, 'inbox')!;
        if (t.itemType === 'page' || t.itemType === 'record') moveInboxToPage(rt.app, id, t.id);
        else if (t.itemType === 'board') { if (it.assetIds.length) insertCapturedAssets(rt.app, { workspaceId: rt.workspaceId, boardId: t.id }, it.assetIds); if (it.text && !it.assetIds.length) rt.store.create('boardObject', rt.workspaceId, { boardId: t.id, type: it.type === 'link' ? 'link' : 'sticky', url: it.type === 'link' ? it.text : undefined, x: 0, y: -260, w: 200, h: 140, z: Date.now(), text: it.text, color: '#fff0bc' }); rt.store.patch(id, { processed: { targetId: t.id, targetTitle: t.title, at: Date.now(), as: 'board' } } as any); }
        else if (t.itemType === 'map') { const root = rt.store.list('mapNode', (n) => n.mapId === t.id && n.parentId === null)[0]; rt.store.create('mapNode', rt.workspaceId, { mapId: t.id, parentId: root.id, order: 999, label: it.text.slice(0, 60), note: it.text, tags: it.tags, assetId: it.assetIds[0] }); rt.store.patch(id, { processed: { targetId: t.id, targetTitle: t.title, at: Date.now(), as: 'map' } } as any); }
        else if (t.itemType === 'database') { const titleProp = rt.store.list('property', (p) => p.databaseId === t.id && p.type === 'title')[0]; void titleProp; const r = rt.store.create('item', rt.workspaceId, { itemType: 'record', title: it.text.slice(0, 80), parentId: t.id, order: Date.now(), visibility: 'workspace', pinnedBy: [], favoriteBy: [], tags: it.tags, ownerId: rt.userId, databaseId: t.id, values: {} }); insertBlock(rt.app, r.id, { text: it.text }); rt.store.patch(id, { processed: { targetId: r.id, targetTitle: t.title, at: Date.now(), as: 'record' } } as any); }
      }
    }), `Đã chuyển ${ids.length} mục tới ${t.title}`);
    setSel([]);
  };
  const toTask = (ids: string[]) => run(() => rt.store.tx('inboxTask', () => ids.forEach((id) => { const it = rt.store.get(id, 'inbox')!; const tk = createTask(rt.app, { title: it.text.slice(0, 120) || 'Việc từ Inbox', source: { kind: 'inbox', id, itemId: id } }); rt.store.patch(id, { processed: { targetId: tk.id, targetTitle: 'Việc: ' + tk.title, at: Date.now(), as: 'task' } } as any); })), 'Đã tạo việc');
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Inbox' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll narrow">
        <div className="heading"><div><h1>Inbox</h1><p>Ghi nhanh rồi sắp xếp sau. Ảnh không chèn được vào đích cũng nằm ở đây.</p></div></div>
        <div className="card stack">
          <div className="row"><input className="field fill" placeholder="Ghi nhanh văn bản hoặc dán link… (Enter để lưu, dán ảnh trực tiếp)" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()}
            onPaste={async (e) => { const files = [...e.clipboardData.files]; if (!files.length) return; e.preventDefault(); const ids: string[] = []; for (const f of files) { const a = await createAsset(rt.app, rt.blobs, { bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type, name: f.name || 'anh.png' }).catch((er) => { toast({ text: er.message, kind: 'error' }); return undefined; }); if (a) ids.push(a.id); } if (ids.length) run(() => quickCapture(rt.app, { type: 'image', text: `${ids.length} ảnh dán`, assetIds: ids })); }} />
            <label className="btn">Tệp<input type="file" hidden multiple onChange={async (e) => { const ids: string[] = []; for (const f of [...(e.target.files ?? [])]) { const a = await createAsset(rt.app, rt.blobs, { bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type, name: f.name }).catch((er) => { toast({ text: er.message, kind: 'error' }); return undefined; }); if (a) ids.push(a.id); } if (ids.length) run(() => quickCapture(rt.app, { type: rt.store.get(ids[0], 'asset')!.mime.startsWith('image/') ? 'image' : 'file', text: ids.map((i) => rt.store.get(i, 'asset')!.name).join(', '), assetIds: ids })); }} /></label>
            <AudioNote />
            <button className="btn primary" onClick={add}>Lưu</button>
          </div>
        </div>
        <div className="row wrap" style={{ margin: '16px 0' }}>
          <label className="row"><input type="checkbox" checked={sel.length > 0 && sel.length === shown.filter((i) => !i.processed).length} onChange={(e) => setSel(e.target.checked ? shown.filter((i) => !i.processed).map((i) => i.id) : [])} />Chọn tất cả</label>
          {sel.length > 0 && <>
            <select className="field" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Đích chuyển"><option value="">Chuyển tới…</option>{targets.map((t) => <option key={t.id} value={t.id}>{TYPE_LABEL[t.itemType]}: {t.title}</option>)}</select>
            <button className="btn" disabled={!target} onClick={() => moveTo(sel)}>Chuyển {sel.length}</button>
            <button className="btn" onClick={() => toTask(sel)}>→ Việc</button>
            <button className="btn" onClick={() => { const t = prompt('Gắn thẻ'); if (t) run(() => sel.forEach((id) => rt.store.patch(id, { tags: [...new Set([...(rt.store.get(id, 'inbox')!.tags), t])] } as any))); }}>Gắn thẻ</button>
            <button className="btn danger" onClick={() => { run(() => rt.store.tx('inboxDel', () => sel.forEach((id) => rt.store.destroy(id)))); setSel([]); }}>Bỏ vào thùng rác</button>
          </>}
          <label className="row right"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />Hiện mục đã xử lý</label>
        </div>
        <div className="card list">
          {shown.map((i) => (
            <div key={i.id} className={'listrow ' + (sel.includes(i.id) ? 'active' : '')}>
              {!i.processed && <input type="checkbox" aria-label="Chọn" checked={sel.includes(i.id)} onChange={(e) => setSel(e.target.checked ? [...sel, i.id] : sel.filter((x) => x !== i.id))} />}
              <span className="symbol"><Icon c={({ text: '¶', link: '↗', image: '▣', file: '▤', audio: '♪' } as any)[i.type]} /></span>
              <div className="listcopy">
                <strong>{i.type === 'link' ? <a href={i.text} target="_blank" rel="noopener noreferrer">{i.text}</a> : i.text}</strong>
                <small>{new Date(i.createdAt).toLocaleString('vi-VN')}{i.tags.length ? ' · #' + i.tags.join(' #') : ''}{i.reason ? ' · ' + i.reason : ''}</small>
                {i.assetIds.length > 0 && <div className="row" style={{ marginTop: 6 }}>{i.assetIds.slice(0, 4).map((a) => <div key={a} style={{ width: 120 }}>{rt.store.get(a, 'asset')?.mime.startsWith('image/') ? <Thumb id={a} /> : rt.store.get(a, 'asset')?.mime.startsWith('audio/') ? <AudioPlay id={a} /> : <small>{rt.store.get(a, 'asset')?.name}</small>}</div>)}</div>}
              </div>
              {i.processed ? <a className="chip green" href={itemHref(i.processed.targetId)}>Đã xử lý → {i.processed.targetTitle}</a> : <button className="btn ghost" onClick={() => { setSel([i.id]); }}>Chuyển…</button>}
            </div>
          ))}
          {!shown.length && <div className="centerstate"><p>Inbox trống. Ghi nhanh ở ô phía trên hoặc chụp màn hình.</p></div>}
        </div>
      </div></main>
    </>
  );
}

function AudioPlay({ id }: { id: string }) { const u = useAssetUrl(id); return u ? <audio controls src={u} style={{ width: 200 }} /> : null; }

function AudioNote() {
  const { rt, toast } = useRt();
  const run = useCmd();
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  return rec ? <button className="btn danger" onClick={() => rec.stop()}>■ Dừng ghi</button> : (
    <button className="btn" onClick={async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream); const chunks: Blob[] = [];
        mr.ondataavailable = (e) => chunks.push(e.data);
        mr.onstop = async () => { stream.getTracks().forEach((t) => t.stop()); setRec(null); const b = new Blob(chunks, { type: mr.mimeType || 'audio/webm' }); const a = await createAsset(rt.app, rt.blobs, { bytes: new Uint8Array(await b.arrayBuffer()), mime: (mr.mimeType || 'audio/webm').split(';')[0], name: 'ghi-am.webm' }).catch((e) => { toast({ text: e.message, kind: 'error' }); return undefined; }); if (a) run(() => quickCapture(rt.app, { type: 'audio', text: 'Ghi âm ' + new Date().toLocaleTimeString('vi-VN'), assetIds: [a.id] })); };
        mr.start(); setRec(mr);
      } catch { toast({ text: 'Không có quyền micro. Bạn vẫn có thể ghi chú bằng văn bản.', kind: 'warn' }); }
    }}>♪ Ghi âm</button>
  );
}

/** D08 — Tìm kiếm toàn workspace. */
export function SearchView() {
  const { rt } = useRt();
  const { query } = useRoute();
  const [q, setQ] = useState(query.get('q') ?? '');
  const qParam = query.get('q') ?? '';
  useEffect(() => { setQ((cur) => (cur === qParam ? cur : qParam)); }, [qParam]);
  const [type, setType] = useState('');
  const [source, setSource] = useState('');
  const [editedBy, setEditedBy] = useState('');
  const [since, setSince] = useState('');
  const [space, setSpace] = useState('');
  const [loading, setLoading] = useState(false);
  const [deb, setDeb] = useState(q);
  useEffect(() => { setLoading(true); const t = setTimeout(() => { setDeb(q); setLoading(false); }, 180); return () => clearTimeout(t); }, [q]);
  const t0 = performance.now();
  const res = rt.index.search(deb, { itemType: type || undefined, source: (source || undefined) as any, editedBy: editedBy || undefined, since: since ? Date.now() - Number(since) * 864e5 : undefined, spaceId: space || undefined }, 100);
  const ms = Math.round(performance.now() - t0);
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId);
  const spaces = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && (i.itemType === 'space' || i.itemType === 'project'));
  const hl = (s: string) => { const f = fold(s); const t = fold(deb.trim().split(/\s+/)[0] ?? ''); const i = t ? f.indexOf(t) : -1; return i < 0 ? s : <>{s.slice(0, i)}<mark>{s.slice(i, i + t.length)}</mark>{s.slice(i + t.length)}</>; };
  const filtered = !!(type || source || editedBy || since || space);
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Tìm kiếm' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll narrow">
        <div className="heading"><div><h1>Tìm kiếm</h1><p>Tiêu đề, khối, tên tệp, bình luận, chữ OCR và transcript. Gõ có dấu hoặc không dấu.</p></div></div>
        <div className="field search focus"><Icon c="⌕" /><input className="fill bare" autoFocus aria-label="Từ khóa" placeholder="Ví dụ: email chao mung" value={q} onChange={(e) => { setQ(e.target.value); history.replaceState(null, '', '#/search?q=' + encodeURIComponent(e.target.value)); }} /></div>
        <div className="row wrap" style={{ margin: '12px 0' }}>
          <select className="field" value={type} onChange={(e) => setType(e.target.value)} aria-label="Loại"><option value="">Mọi loại</option>{['page', 'board', 'map', 'database', 'record'].map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select>
          <select className="field" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Nguồn khớp"><option value="">Mọi nguồn</option>{[['title', 'Tiêu đề'], ['block', 'Nội dung'], ['ocr', 'Chữ OCR'], ['file', 'Tên tệp'], ['comment', 'Bình luận'], ['transcript', 'Transcript'], ['task', 'Việc'], ['board', 'Freeform'], ['map', 'Mind Map']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <select className="field" value={space} onChange={(e) => setSpace(e.target.value)} aria-label="Không gian"><option value="">Mọi không gian</option>{spaces.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
          <select className="field" value={editedBy} onChange={(e) => setEditedBy(e.target.value)} aria-label="Người tạo"><option value="">Mọi người</option>{members.map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}</select>
          <select className="field" value={since} onChange={(e) => setSince(e.target.value)} aria-label="Thời gian"><option value="">Mọi lúc</option><option value="1">24 giờ</option><option value="7">7 ngày</option><option value="30">30 ngày</option></select>
          {deb && !loading && <small className="right">{res.total} kết quả · {ms} ms</small>}
        </div>
        {loading && q ? <div className="card">{[0, 1, 2].map((i) => <div key={i}><div className="skeleton" style={{ width: '40%' }} /><div className="skeleton" /></div>)}</div>
          : deb && !res.total ? <div className="card centerstate"><h2>Không có kết quả cho “{deb}”</h2><p>Thử bỏ bớt bộ lọc, kiểm tra chính tả hoặc gõ không dấu.</p>{filtered && <button className="btn" onClick={() => { setType(''); setSource(''); setEditedBy(''); setSince(''); setSpace(''); }}>Bỏ lọc</button>}</div>
          : <div className="card list">{res.hits.map((h) => (
            <a key={h.source + h.id + (h.anchor?.region?.x ?? '')} className="listrow" href={h.itemId ? itemHref(h.anchor?.blockId ?? h.itemId) : h.source === 'task' ? '#/tasks' : '#'}>
              <span className="symbol"><Icon c={h.source === 'ocr' ? '◫' : ICON[h.itemType ?? 'page'] ?? '▤'} /></span>
              <div className="listcopy"><strong>{hl(h.title)}</strong><small>{hl(h.snippet)}</small></div>
              <span className={'chip ' + (h.source === 'ocr' ? 'purple' : 'blue')}>{({ title: 'Tiêu đề', block: 'Nội dung', ocr: 'OCR trong ảnh', file: 'Tệp', comment: 'Bình luận', transcript: 'Transcript', task: 'Việc', board: 'Freeform', map: 'Mind Map', record: 'Bản ghi' } as any)[h.source]}</span>
            </a>
          ))}{!deb && <div className="centerstate"><p>Nhập từ khóa để tìm. Mẹo: Ctrl/⌘+K mở menu lệnh nhanh.</p></div>}</div>}
      </div></main>
    </>
  );
}

const BUCKETS: [MyTaskBucket, string][] = [['today', 'Hôm nay'], ['upcoming', 'Sắp tới'], ['overdue', 'Quá hạn'], ['waiting', 'Đang chờ'], ['nodate', 'Chưa có hạn'], ['done', 'Hoàn thành']];

/** D46 — Việc của tôi. */
export function TasksView() {
  const { rt } = useRt();
  const run = useCmd();
  const tz = (rt.store.meta['prefs:' + rt.userId] as any)?.tz as string | undefined;
  const b = myTasks(rt.app, tz);
  const [tab, setTab] = useState<MyTaskBucket | 'all' | 'calendar'>('today');
  const [title, setTitle] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [prio, setPrio] = useState('');
  useEffect(() => { runReminders(rt.app); }, []);
  const list = (tab === 'all' ? visibleTasks(rt.app) : tab === 'calendar' ? [] : b[tab]).filter((t) => !prio || t.priority === prio);
  const task = sel ? rt.store.get(sel, 'task') : undefined;
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Việc của tôi' }]} />
      <main className="main tinted" id="main-content">
        <div className={'body scroll ' + (task ? 'haspanel' : '')}>
          <div className="heading"><div><h1>{t('Việc của tôi')}</h1><p>{b.today.length} hôm nay · {b.overdue.length} quá hạn · {b.upcoming.length} sắp tới</p></div></div>
          <div className="card row"><input className="field fill" placeholder="Thêm việc nhanh… (Enter)" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && title.trim()) { run(() => createTask(rt.app, { title, assigneeId: rt.userId, due: tab === 'today' ? Date.now() + 3600e3 : undefined })); setTitle(''); } }} /></div>
          <div className="tabbar" role="tablist" style={{ marginTop: 14 }}>
            {BUCKETS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={'tab btn-reset ' + (tab === k ? 'on' : '')} onClick={() => setTab(k)}>{t(l)} <span className="chip">{b[k].length}</span></button>)}
            <button role="tab" aria-selected={tab === 'calendar'} className={'tab btn-reset ' + (tab === 'calendar' ? 'on' : '')} onClick={() => setTab('calendar')}>{t('Lịch')}</button>
            <button role="tab" aria-selected={tab === 'all'} className={'tab btn-reset ' + (tab === 'all' ? 'on' : '')} onClick={() => setTab('all')}>{t('Tất cả việc nhóm')}</button>
            <select className="field right" value={prio} onChange={(e) => setPrio(e.target.value)} aria-label="Lọc ưu tiên"><option value="">Mọi mức ưu tiên</option><option value="urgent">Khẩn</option><option value="high">Cao</option><option value="normal">Thường</option><option value="low">Thấp</option></select>
          </div>
          {tab === 'calendar' ? <TaskCalendar tasks={[...b.today, ...b.upcoming, ...b.overdue, ...b.waiting]} onSel={setSel} /> : (
            <div className="card list">
              {list.map((t) => <TaskRow key={t.id} t={t} onSel={() => setSel(t.id)} active={sel === t.id} />)}
              {!list.length && <div className="centerstate"><p>Không có việc trong mục này.</p></div>}
            </div>
          )}
        </div>
        {task && <TaskDetail t={task} onClose={() => setSel(null)} />}
      </main>
    </>
  );
}

function TaskRow({ t, onSel, active }: { t: Task; onSel(): void; active: boolean }) {
  const { rt } = useRt();
  const run = useCmd();
  const src = t.source ? rt.store.get(t.source.itemId, 'item') : undefined;
  const srcHref = t.source ? itemHref(t.source.kind === 'block' ? t.source.id : t.source.itemId) : undefined;
  return (
    <div className={'listrow ' + (active ? 'active' : '')}>
      <input type="checkbox" aria-label="Hoàn thành" checked={t.status === 'done'} onChange={() => run(() => setTaskStatus(rt.app, t.id, t.status === 'done' ? 'todo' : 'done'))} />
      <button className="listcopy btn-reset" onClick={onSel}><strong className={t.status === 'done' ? 'done' : ''}>{t.title}</strong><small>{t.due ? 'Hạn ' + fmtDate(t.due) : 'Chưa có hạn'} · {rt.store.list('member', (m) => m.userId === t.assigneeId)[0]?.name.replace(' (demo)', '') ?? 'Chưa giao'}{t.dependsOn.length ? ` · chờ ${t.dependsOn.length} việc` : ''}{t.repeat ? ' · lặp lại' : ''}</small></button>
      {src && <a className="chip blue" href={srcHref} title="Mở đúng vị trí nguồn">↗ {src.title}</a>}
      <span className={'chip ' + ({ urgent: 'red', high: 'amber', normal: '', low: '' } as any)[t.priority]}>{({ urgent: 'Khẩn', high: 'Cao', normal: 'Thường', low: 'Thấp' } as any)[t.priority]}</span>
      <select className="field" aria-label="Trạng thái" value={t.status} onChange={(e) => run(() => setTaskStatus(rt.app, t.id, e.target.value as TaskStatus))}>{Object.entries(TASK_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
    </div>
  );
}

function TaskCalendar({ tasks, onSel }: { tasks: Task[]; onSel(id: string): void }) {
  const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), 1); start.setDate(1 - ((start.getDay() + 6) % 7));
  const days = Array.from({ length: 35 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  return <div className="calendar">{['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((d) => <div key={d} className="dayhead">{d}</div>)}{days.map((d) => <div key={d.toISOString()} className={d.getMonth() !== now.getMonth() ? 'muted' : ''}>{d.getDate()}{tasks.filter((t) => t.due && new Date(t.due).toDateString() === d.toDateString()).map((t) => <button key={t.id} className="event btn-reset" onClick={() => onSel(t.id)}>{t.title}</button>)}</div>)}</div>;
}

function TaskDetail({ t, onClose }: { t: Task; onClose(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const u = (p: Partial<Task>) => run(() => updateTask(rt.app, t.id, p));
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId && m.active);
  const all = visibleTasks(rt.app).filter((x) => x.id !== t.id);
  const subs = all.filter((x) => x.parentTaskId === t.id);
  const projects = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['project', 'space'].includes(i.itemType));
  return (
    <aside className="inspector scroll" aria-label="Chi tiết việc">
      <div className="row spread"><h2>Chi tiết việc</h2><button className="btn ghost square" aria-label="Đóng" onClick={onClose}>✕</button></div>
      <div className="stack">
        <input className="field" defaultValue={t.title} key={t.id} aria-label="Tên việc" onBlur={(e) => e.target.value !== t.title && u({ title: e.target.value })} />
        <label><span className="label">Người xử lý</span><select className="field" style={{ width: '100%' }} value={t.assigneeId ?? ''} onChange={(e) => u({ assigneeId: e.target.value || undefined })}><option value="">Chưa giao</option>{members.map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}</select></label>
        <div className="grid g2">
          <label><span className="label">Hạn</span><input className="field" type="datetime-local" value={t.due ? new Date(t.due - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : ''} onChange={(e) => u({ due: e.target.value ? new Date(e.target.value).getTime() : undefined })} /></label>
          <label><span className="label">Ưu tiên</span><select className="field" value={t.priority} onChange={(e) => u({ priority: e.target.value as any })}><option value="low">Thấp</option><option value="normal">Thường</option><option value="high">Cao</option><option value="urgent">Khẩn</option></select></label>
          <label><span className="label">Lặp lại</span><select className="field" value={t.repeat ?? ''} onChange={(e) => u({ repeat: (e.target.value || undefined) as any })}><option value="">Không</option><option value="daily">Hằng ngày</option><option value="weekly">Hằng tuần</option><option value="monthly">Hằng tháng</option></select></label>
          <label><span className="label">Dự án</span><select className="field" value={t.projectId ?? ''} onChange={(e) => u({ projectId: e.target.value || undefined })}><option value="">—</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
        </div>
        <label><span className="label">Nhắc việc (theo múi giờ cá nhân)</span><input className="field" type="datetime-local" onChange={(e) => e.target.value && u({ reminders: [...t.reminders, { at: new Date(e.target.value).getTime(), key: 'r' + Date.now() }] })} /></label>
        {t.reminders.map((r) => <small key={r.key}>⏰ {new Date(r.at).toLocaleString('vi-VN')} {r.sentAt ? '· đã nhắc' : ''}</small>)}
        <label><span className="label">Phụ thuộc vào</span><select className="field" style={{ width: '100%' }} value="" onChange={(e) => e.target.value && u({ dependsOn: [...t.dependsOn, e.target.value] })}><option value="">＋ Thêm việc phải xong trước…</option>{all.filter((x) => !t.dependsOn.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
        {t.dependsOn.map((d) => <div key={d} className="row"><small className="fill">⛓ {rt.store.get(d, 'task')?.title ?? '(đã xóa)'} — {TASK_STATUS_LABEL[rt.store.get(d, 'task')?.status ?? 'todo']}</small><button className="btn ghost tinybtn" onClick={() => u({ dependsOn: t.dependsOn.filter((x) => x !== d) })}>✕</button></div>)}
        <h3>Việc con</h3>
        {subs.map((s) => <label key={s.id} className="row"><input type="checkbox" checked={s.status === 'done'} onChange={() => run(() => setTaskStatus(rt.app, s.id, s.status === 'done' ? 'todo' : 'done'))} />{s.title}</label>)}
        <input className="field" placeholder="＋ Việc con (Enter)" onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLInputElement).value) { run(() => createTask(rt.app, { title: (e.target as HTMLInputElement).value, parentTaskId: t.id, projectId: t.projectId, assigneeId: t.assigneeId })); (e.target as HTMLInputElement).value = ''; } }} />
        <textarea className="field" rows={3} placeholder="Ghi chú" defaultValue={t.note ?? ''} key={t.id + 'n'} onBlur={(e) => u({ note: e.target.value })} />
        {t.source && <a className="btn soft" href={itemHref(t.source.kind === 'block' ? t.source.id : t.source.itemId)}>↗ Mở nguồn: {t.source.label ?? 'nội dung gốc'}</a>}
        {t.copiedFrom && <small className="muted">Bản sao độc lập của “{rt.store.get(t.copiedFrom, 'task')?.title}”</small>}
        <div className="row wrap">
          <button className="btn" onClick={() => { const p = prompt('Ghim lên trang/board/map nào? Nhập tên'); const it = p && rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['page', 'board', 'map'].includes(i.itemType) && i.title.toLowerCase().includes(p.toLowerCase()))[0]; if (it) run(() => createReference(rt.app, 'task', t.id, it.itemType === 'page' ? { pageId: it.id } : it.itemType === 'board' ? { boardId: it.id, x: 0, y: -300 } : { mapId: it.id }), 'Đã ghim tham chiếu (cùng ID)'); }}>⌖ Ghim tham chiếu</button>
          <button className="btn" onClick={() => run(() => import('../../core/tasks').then((m) => m.copyTask(rt.app, t.id)), 'Đã tạo bản sao (ID mới)')}>⧉ Tạo bản sao</button>
          <button className="btn danger" onClick={() => { run(() => rt.store.destroy(t.id)); onClose(); }}>Xóa</button>
        </div>
      </div>
    </aside>
  );
}

/** D50 — Thông báo. */
export function NotificationsView() {
  const { rt } = useRt();
  const run = useCmd();
  const ns = rt.store.list('notification', (n) => n.userId === rt.userId && n.workspaceId === rt.workspaceId).sort((a, b) => b.createdAt - a.createdAt);
  const [filter, setFilter] = useState('');
  const prefs: any = rt.store.meta['notifPrefs:' + rt.userId] ?? { inapp: true, email: false, digest: 'instant' };
  const setPrefs = (p: any) => { rt.store.meta['notifPrefs:' + rt.userId] = { ...prefs, ...p }; rt.store.flush(); };
  const muted = (rt.store.meta['mute:' + rt.userId] as string[]) ?? [];
  const shown = ns.filter((n) => !filter || n.type === filter);
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Thông báo' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll narrow">
        <div className="heading"><div><h1>Thông báo</h1><p>{ns.filter((n) => !n.read).length} chưa đọc</p></div><button className="btn" onClick={() => run(() => rt.store.tx('readAll', () => ns.filter((n) => !n.read).forEach((n) => rt.store.patch(n.id, { read: true } as any))))}>Đánh dấu đã đọc tất cả</button></div>
        <div className="row wrap" style={{ marginBottom: 12 }}>
          {[['', 'Tất cả'], ['mention', 'Nhắc tên'], ['reply', 'Phản hồi'], ['assign', 'Giao việc'], ['approval', 'Duyệt'], ['due', 'Nhắc hạn'], ['system', 'Tự động']].map(([k, l]) => <button key={k} className={'btn ' + (filter === k ? 'soft' : 'ghost')} onClick={() => setFilter(k)}>{l}</button>)}
        </div>
        <div className="card list">
          {shown.map((n) => (
            <div key={n.id} className={'listrow ' + (n.read ? '' : 'active')}>
              <span className="symbol"><Icon c={({ mention: '@', reply: '↩', assign: '✓', approval: '✎', due: '⏰', system: '⚙' } as any)[n.type]} /></span>
              <a className="listcopy" href={n.targetId ? (rt.store.get(n.targetId, 'task') ? '#/tasks' : itemHref(n.targetId)) : undefined} onClick={() => !n.read && run(() => rt.store.patch(n.id, { read: true } as any))}><strong>{n.text}</strong><small>{new Date(n.createdAt).toLocaleString('vi-VN')}</small></a>
              {!n.read && <button className="btn ghost tinybtn" onClick={() => run(() => rt.store.patch(n.id, { read: true } as any))}>Đã đọc</button>}
              {n.targetId && <button className="btn ghost tinybtn" onClick={() => { rt.store.meta['mute:' + rt.userId] = muted.includes(n.targetId!) ? muted.filter((x) => x !== n.targetId) : [...muted, n.targetId!]; rt.store.flush(); }}>{muted.includes(n.targetId) ? 'Bỏ tắt tiếng' : 'Tắt tiếng tài liệu'}</button>}
            </div>
          ))}
          {!shown.length && <div className="centerstate"><p>Không có thông báo.</p></div>}
        </div>
        <h2 className="section">Tùy chọn</h2>
        <div className="card stack">
          <label className="row"><input type="checkbox" checked={prefs.inapp} onChange={(e) => setPrefs({ inapp: e.target.checked })} />Trong ứng dụng</label>
          <label className="row"><input type="checkbox" checked={prefs.email} onChange={(e) => setPrefs({ email: e.target.checked })} />Email (cần cấu hình dịch vụ gửi thư — hiện chưa kết nối)</label>
          <label className="row">Tần suất <select className="field" value={prefs.digest} onChange={(e) => setPrefs({ digest: e.target.value })}><option value="instant">Ngay lập tức</option><option value="hourly">Gom mỗi giờ</option><option value="daily">Tóm tắt hằng ngày</option></select></label>
        </div>
      </div></main>
    </>
  );
}

/** D51 — Hỏi đáp kho tri thức có trích dẫn. */
export function AskView() {
  const { rt } = useRt();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState('');
  const [ans, setAns] = useState<ReturnType<typeof ask> | null>(null);
  const [err, setErr] = useState('');
  const projects = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['space', 'project'].includes(i.itemType));
  return (
    <>
      <Topbar crumbs={[{ label: rt.app.workspace?.name ?? '' }, { label: 'Hỏi đáp kho tri thức' }]} />
      <main className="main tinted" id="main-content"><div className="body scroll narrow">
        <div className="heading"><div><h1>Hỏi đáp kho tri thức</h1><p>Trả lời bằng đoạn trích từ tài liệu bạn có quyền đọc, kèm nguồn. Không có nguồn phù hợp → báo không đủ dữ liệu.</p></div></div>
        <div className="card stack">
          <div className="row"><input className="field fill" placeholder="Ví dụ: Quy trình gửi email chào mừng thế nào?" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { try { setAns(ask(rt.app, q, scope || undefined)); setErr(''); } catch (er: any) { setErr(er.message); } } }} />
            <select className="field" value={scope} onChange={(e) => setScope(e.target.value)}><option value="">Toàn workspace</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
            <button className="btn primary" onClick={() => { try { setAns(ask(rt.app, q, scope || undefined)); setErr(''); } catch (er: any) { setErr(er.message); } }}>Hỏi</button>
            {serviceAvailable(rt.app) && <button className="btn soft" onClick={async () => { const r = await serviceAsk(rt.app, q); if (r.status === 'error' || r.status === 'refused') { setErr(r.message ?? 'Mô hình từ chối'); return; } setErr(''); setAns(r.status === 'insufficient' ? { status: 'insufficient', answer: r.draft ?? 'Không đủ dữ liệu.', citations: [] } as any : { status: 'ok', answer: r.draft ?? '', citations: (r.citations ?? []).map((n) => { const s = r.sources.find((x) => x.n === n)!; return { n, itemId: s.itemId, blockId: s.blockId, title: s.title }; }) } as any); }}>✦ Hỏi Claude</button>}</div>
          {err && <div className="hint error">{err}</div>}
          {ans && (ans.status === 'insufficient' ? <div className="hint warn">{ans.answer}</div> : <>
            <div className="hint" style={{ whiteSpace: 'pre-wrap', display: 'block' }}>{ans.answer}</div>
            <h3>Nguồn</h3>{ans.citations.map((c) => <a key={c.n} className="listrow" href={c.itemId ? itemHref(c.blockId ?? c.itemId) : '#/tasks'}>[{c.n}] {c.title}</a>)}
          </>)}
          <small className="muted">“Hỏi”: mô hình quy tắc trên máy. “Hỏi Claude”: gửi câu hỏi kèm tối đa 8 đoạn nguồn bạn có quyền đọc tới dịch vụ AI. Kết quả tính riêng theo quyền từng người hỏi, không dùng bộ nhớ đệm của người khác.</small>
        </div>
      </div></main>
    </>
  );
}

/** D47 — Ghi âm & transcript gắn thời điểm cho biên bản họp. */
export function MeetingTools({ page }: { page: Item }) {
  const { rt, toast } = useRt();
  const run = useCmd();
  const [state, setState] = useState<'idle' | 'rec' | 'error'>('idle');
  const [err, setErr] = useState('');
  const recRef = useRef<{ mr: MediaRecorder; sr?: any; t0: number } | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const segs = rt.store.list('transcript', (s) => s.pageId === page.id).sort((a, b) => a.t - b.t);
  const audioBlock = rt.store.list('block', (b) => b.pageId === page.id && b.type === 'audio')[0];
  const url = useAssetUrl(audioBlock?.props.assetId);
  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream); const chunks: Blob[] = []; const t0 = Date.now();
      mr.ondataavailable = (e) => chunks.push(e.data);
      mr.onstop = async () => { stream.getTracks().forEach((t) => t.stop()); const b = new Blob(chunks, { type: 'audio/webm' }); const a = await createAsset(rt.app, rt.blobs, { bytes: new Uint8Array(await b.arrayBuffer()), mime: 'audio/webm', name: 'bien-ban.webm', ownerItemId: page.id }).catch((e) => { toast({ text: 'Lưu ghi âm thất bại: ' + e.message, kind: 'error' }); return undefined; }); if (a) run(() => insertBlock(rt.app, page.id, { afterId: null, type: 'audio', props: { assetId: a.id } }), 'Đã lưu ghi âm'); setState('idle'); };
      const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      let sr: any;
      if (SR) { sr = new SR(); sr.lang = 'vi-VN'; sr.continuous = true; sr.onresult = (e: any) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) rt.store.create('transcript', rt.workspaceId, { pageId: page.id, t: (Date.now() - t0) / 1000, text: e.results[i][0].transcript.trim() }); }; try { sr.start(); } catch { /* */ } }
      mr.start(); recRef.current = { mr, sr, t0 }; setState('rec');
      if (!SR) toast({ text: 'Trình duyệt không có nhận dạng giọng nói; chỉ ghi âm. Bạn có thể nhập transcript thủ công.', kind: 'warn' });
    } catch (e: any) { setState('error'); setErr(e?.name === 'NotAllowedError' ? 'Không có quyền micro.' : 'Không ghi âm được: ' + (e?.message ?? e)); }
  };
  const stop = () => { recRef.current?.sr?.stop(); recRef.current?.mr.stop(); recRef.current = null; };
  const fmt = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  return (
    <div className="card stack" style={{ margin: '10px 0' }}>
      <div className="row"><strong>Biên bản họp</strong>
        {state === 'rec' ? <><span className="chip red">● Đang ghi</span><button className="btn" onClick={stop}>■ Dừng</button></> : <button className="btn" onClick={start}>● Ghi âm + transcript</button>}
        <button className="btn ghost" onClick={() => { const t = prompt('Thêm đoạn transcript (mm:ss nội dung)', '00:00 '); const m = t?.match(/^(\d+):(\d+)\s+(.*)/); if (m) run(() => rt.store.create('transcript', rt.workspaceId, { pageId: page.id, t: +m[1] * 60 + +m[2], text: m[3] })); }}>＋ Transcript thủ công</button>
      </div>
      {state === 'error' && <div className="hint warn">{err} Phần ghi chú họp vẫn dùng bình thường.</div>}
      {url && <audio ref={audio} controls src={url} style={{ width: '100%' }} />}
      {segs.map((s) => <div key={s.id} className="row top"><button className="btn ghost tinybtn mono" onClick={() => { if (audio.current) { audio.current.currentTime = s.t; audio.current.play(); } }} aria-label={'Nhảy tới ' + fmt(s.t)}>{fmt(s.t)}</button><input className="cellinput fill" defaultValue={s.text} onBlur={(e) => e.target.value !== s.text && run(() => rt.store.patch(s.id, { text: e.target.value } as any))} /></div>)}
    </div>
  );
}

export const _ids: ID[] = [];
void go;
