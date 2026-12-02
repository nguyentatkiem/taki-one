import React, { useMemo, useState } from 'react';
import { useRt, useCmd, go, itemHref, initials } from '../runtime';
import { Topbar, Icon, crumbsFor } from '../App';
import * as D from '../../core/database';
import { idsToNames, namesToIds, parseFormula } from '../../core/formula';
import { databaseToCsv, databaseToXls } from '../../core/io';
import { canEdit } from '../../core/permissions';
import { fmtDate, uid } from '../../core/util';
import type { FilterCond, FilterGroup, Item, Property, PropType, View } from '../../core/types';
import { PageDoc } from './Page';

const PT: [PropType, string][] = [['text', 'Văn bản'], ['number', 'Số'], ['currency', 'Tiền tệ'], ['date', 'Ngày'], ['due', 'Hạn'], ['person', 'Người phụ trách'], ['select', 'Chọn một'], ['multiSelect', 'Chọn nhiều'], ['status', 'Trạng thái'], ['checkbox', 'Checkbox'], ['url', 'URL'], ['file', 'Tệp'], ['formula', 'Công thức'], ['relation', 'Quan hệ'], ['rollup', 'Rollup']];
const LAYOUTS: [View['layout'], string, string][] = [['table', 'Bảng', '▥'], ['kanban', 'Kanban', '▦'], ['calendar', 'Lịch', '◷'], ['timeline', 'Timeline', '═'], ['gallery', 'Gallery', '▣'], ['list', 'Danh sách', '☰']];
const COLORS = ['#94a3b8', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7'];

export function fmtValue(rt: any, p: Property, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  switch (p.type) {
    case 'date': case 'due': return typeof v === 'number' ? fmtDate(v) : String(v);
    case 'currency': return Number(v).toLocaleString('vi-VN') + ' ₫';
    case 'number': return Number(v).toLocaleString('vi-VN');
    case 'checkbox': return v ? '✓' : '';
    case 'person': return rt.store.list('member', (m: any) => m.userId === v)[0]?.name.replace(' (demo)', '') ?? String(v);
    case 'select': case 'status': return p.options?.find((o) => o.id === v)?.label ?? String(v);
    case 'multiSelect': return (v as string[]).map((x) => p.options?.find((o) => o.id === x)?.label ?? x).join(', ');
    case 'relation': return (v as string[]).map((id) => rt.store.get(id, 'item')?.title ?? '🔒').join(', ');
    default: return String(v);
  }
}

export function DatabaseView({ db }: { db: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const editable = canEdit(rt.store, rt.userId, db.id);
  const views = D.views(rt.app, db.id);
  const [viewId, setViewId] = useState(views[0]?.id);
  const v = views.find((x) => x.id === viewId) ?? views[0];
  const [panel, setPanel] = useState<null | 'props' | 'filter' | 'import' | 'bulk' | 'form' | 'report'>(null);
  const [selRows, setSelRows] = useState<string[]>([]);
  const [newView, setNewView] = useState(false);
  if (!v) return null;
  const res = D.runView(rt.app, v.id);
  const csvDl = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + databaseToCsv(rt.app, db.id)], { type: 'text/csv' })); a.download = db.title + '.csv'; a.click(); };
  return (
    <>
      <Topbar crumbs={crumbsFor(rt.app, db.id)} extra={<a className="btn" href={itemHref(db.id) + '/share'}><Icon c="♙" />Chia sẻ</a>} />
      <main className="main tinted" id="main-content">
        <div className="body scroll" style={{ maxWidth: 'none' }}>
          <div className="heading">
            <div><h1>{db.title}</h1><p>{res.records.length} bản ghi trong view · mỗi bản ghi là một trang</p></div>
            <div className="row wrap">
              {editable && <button className="btn" onClick={() => setPanel(panel === 'import' ? null : 'import')}>⇪ Nhập CSV</button>}
              <button className="btn" onClick={csvDl}>⇩ Xuất CSV</button>
              <button className="btn" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([databaseToXls(rt.app, db.id)], { type: 'application/vnd.ms-excel' })); a.download = db.title + '.xls'; a.click(); }}>⇩ Excel</button>
              <button className="btn" onClick={() => setPanel(panel === 'form' ? null : 'form')}>Biểu mẫu</button>
              <button className="btn" onClick={() => setPanel(panel === 'report' ? null : 'report')}>Báo cáo</button>
              {editable && <button className="btn primary" onClick={() => { const r = run(() => D.addRecord(rt.app, db.id, {}, 'Bản ghi mới')); if (r) go(itemHref(r.id)); }}><Icon c="+" />Bản ghi</button>}
            </div>
          </div>
          <div className="tabbar" role="tablist">
            {views.map((x) => <button key={x.id} role="tab" aria-selected={x.id === v.id} className={'tab btn-reset ' + (x.id === v.id ? 'on' : '')} onClick={() => setViewId(x.id)}>{LAYOUTS.find((l) => l[0] === x.layout)?.[2]} {x.name}</button>)}
            {editable && <div style={{ position: 'relative' }}><button className="tab btn-reset" onClick={() => setNewView(!newView)}>＋ View</button>
              {newView && <div className="menu pop" style={{ top: 40 }}>{LAYOUTS.map(([l, n, ic]) => <button key={l} className="menuitem" onClick={() => { const nv = run(() => D.addView(rt.app, db.id, n, l)); if (nv) setViewId(nv.id); setNewView(false); }}>{ic} {n}</button>)}</div>}</div>}
            <div className="right row">
              <button className={'btn ' + (panel === 'filter' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'filter' ? null : 'filter')}>⚲ Lọc/sắp xếp{v.filter.conds.length ? ` (${v.filter.conds.length})` : ''}</button>
              {editable && <button className={'btn ' + (panel === 'props' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'props' ? null : 'props')}>⚙ Thuộc tính</button>}
              {editable && selRows.length > 0 && <button className="btn soft" onClick={() => setPanel('bulk')}>Sửa {selRows.length} hàng</button>}
            </div>
          </div>
          {panel === 'filter' && <FilterPanel view={v} props={res.allProps} editable={editable} />}
          {panel === 'props' && <PropsPanel db={db} view={v} />}
          {panel === 'import' && <ImportPanel db={db} onDone={() => setPanel(null)} />}
          {panel === 'bulk' && <BulkPanel ids={selRows} props={res.allProps} onDone={() => { setPanel(null); setSelRows([]); }} />}
          {panel === 'form' && <FormPanel db={db} props={res.allProps} />}
          {panel === 'report' && <ReportPanel db={db} props={res.allProps} />}
          {v.layout === 'table' && <TableLayout res={res} editable={editable} sel={selRows} setSel={setSelRows} />}
          {v.layout === 'kanban' && <KanbanLayout res={res} view={v} editable={editable} />}
          {v.layout === 'calendar' && <CalendarLayout res={res} view={v} editable={editable} />}
          {v.layout === 'timeline' && <TimelineLayout res={res} view={v} />}
          {(v.layout === 'gallery' || v.layout === 'list') && <GalleryLayout res={res} list={v.layout === 'list'} />}
        </div>
      </main>
    </>
  );
}

function Cell({ r, p, editable }: { r: Item; p: Property; editable: boolean }) {
  const { rt } = useRt();
  const run = useCmd();
  const cv = D.cellValue(rt.app, r, p);
  if (cv.error) return <span className="danger" title={cv.error}>⚠ {cv.error}</span>;
  const v = cv.value;
  const set = (val: unknown) => run(() => D.setValue(rt.app, r.id, p.id, val));
  if (!editable || p.type === 'formula' || p.type === 'rollup') return <span>{fmtValue(rt, p, v)}</span>;
  switch (p.type) {
    case 'title': return <span className="row"><input className="cellinput bold" aria-label={p.name} defaultValue={r.title} key={r.title} onBlur={(e) => e.target.value !== r.title && set(e.target.value)} /><a className="btn ghost tinybtn" href={itemHref(r.id)} aria-label="Mở trang bản ghi">↗</a></span>;
    case 'checkbox': return <input type="checkbox" aria-label={p.name} checked={!!v} onChange={(e) => set(e.target.checked)} />;
    case 'number': case 'currency': return <input className="cellinput" type="number" aria-label={p.name} defaultValue={v as number ?? ''} key={String(v)} onBlur={(e) => set(e.target.value === '' ? null : Number(e.target.value))} />;
    case 'date': case 'due': return <input className="cellinput" type="date" aria-label={p.name} value={typeof v === 'number' ? new Date(v).toISOString().slice(0, 10) : ''} onChange={(e) => set(e.target.value ? Date.parse(e.target.value) : null)} />;
    case 'select': case 'status': return <select className="cellinput" aria-label={p.name} value={(v as string) ?? ''} onChange={(e) => set(e.target.value || null)}><option value="">—</option>{p.options?.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>;
    case 'multiSelect': return <select multiple className="cellinput" aria-label={p.name} value={(v as string[]) ?? []} onChange={(e) => set([...e.target.selectedOptions].map((o) => o.value))}>{p.options?.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>;
    case 'person': return <select className="cellinput" aria-label={p.name} value={(v as string) ?? ''} onChange={(e) => set(e.target.value || null)}><option value="">—</option>{rt.store.list('member', (m) => m.workspaceId === rt.workspaceId && m.active).map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}</select>;
    case 'relation': { const opts = D.relationOptions(rt.app, p.id); return <select multiple className="cellinput" aria-label={p.name} value={(v as string[]) ?? []} onChange={(e) => set([...e.target.selectedOptions].map((o) => o.value))}>{opts.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>; }
    case 'url': return <input className="cellinput" aria-label={p.name} defaultValue={(v as string) ?? ''} key={String(v)} placeholder="https://" onBlur={(e) => e.target.value !== (v ?? '') && set(e.target.value || null)} />;
    default: return <input className="cellinput" aria-label={p.name} defaultValue={(v as string) ?? ''} key={String(v)} onBlur={(e) => e.target.value !== (v ?? '') && set(e.target.value)} />;
  }
}

function TableLayout({ res, editable, sel, setSel }: { res: ReturnType<typeof D.runView>; editable: boolean; sel: string[]; setSel(s: string[]): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const [limit, setLimit] = useState(200);
  return (
    <div className="tablewrap scrollx">
      <table>
        <thead><tr>{editable && <th style={{ width: 28 }}><input type="checkbox" aria-label="Chọn tất cả" checked={sel.length === res.records.length && sel.length > 0} onChange={(e) => setSel(e.target.checked ? res.records.map((r) => r.id) : [])} /></th>}
          {res.props.map((p) => <th key={p.id} scope="col">{p.name}{p.required ? ' *' : ''} <span className="tiny">· {PT.find((x) => x[0] === p.type)?.[1] ?? 'Tiêu đề'}</span></th>)}</tr></thead>
        <tbody>
          {res.records.slice(0, limit).map((r) => (
            <tr key={r.id} className={sel.includes(r.id) ? 'selected' : ''}>
              {editable && <td><input type="checkbox" aria-label="Chọn hàng" checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} /></td>}
              {res.props.map((p) => <td key={p.id}><Cell r={r} p={p} editable={editable && rt.app.role(r.id) !== 'view'} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {res.records.length > limit && <button className="btn ghost" onClick={() => setLimit(limit + 200)}>Hiện thêm ({res.records.length - limit})</button>}
      {editable && <button className="btn ghost" onClick={() => run(() => D.addRecord(rt.app, res.view.databaseId, {}, ''))}>＋ Hàng mới</button>}
    </div>
  );
}

function Card({ r, res }: { r: Item; res: ReturnType<typeof D.runView> }) {
  const { rt } = useRt();
  return (
    <a className="kanCard" href={itemHref(r.id)} draggable onDragStart={(e) => e.dataTransfer.setData('text/rec', r.id)}>
      <strong>{r.title || 'Không tên'}</strong>
      {res.props.filter((p) => p.type !== 'title' && p.id !== res.view.groupBy).slice(0, 3).map((p) => { const v = fmtValue(rt, p, D.cellValue(rt.app, r, p).value); return v ? <div key={p.id} className="tiny">{p.name}: {v}</div> : null; })}
    </a>
  );
}

function KanbanLayout({ res, view, editable }: { res: ReturnType<typeof D.runView>; view: View; editable: boolean }) {
  const { rt } = useRt();
  const run = useCmd();
  if (!res.groups) return <div className="hint warn">Chọn trường nhóm (Trạng thái / Chọn một / Checkbox) trong Lọc/sắp xếp để dùng Kanban.</div>;
  return (
    <div className="kanban" style={{ gridTemplateColumns: `repeat(${res.groups.length}, minmax(220px,1fr))` }}>
      {res.groups.map((g) => (
        <section key={g.key} className="lane" aria-label={g.label} onDragOver={(e) => editable && e.preventDefault()} onDrop={(e) => { const id = e.dataTransfer.getData('text/rec'); if (id) run(() => D.moveCard(rt.app, view.id, id, g.key)); }}>
          <div className="row spread"><strong><span className="dot" style={{ background: g.color || '#94a3b8' }} /> {g.label}</strong><small>{g.records.length}</small></div>
          {g.records.map((r) => <Card key={r.id} r={r} res={res} />)}
          {editable && <button className="btn ghost tinybtn" style={{ marginTop: 8 }} onClick={() => run(() => { const rec = D.addRecord(rt.app, view.databaseId, {}, 'Bản ghi mới'); if (g.key) D.moveCard(rt.app, view.id, rec.id, g.key); })}>＋ Thêm</button>}
        </section>
      ))}
    </div>
  );
}

function CalendarLayout({ res, view, editable }: { res: ReturnType<typeof D.runView>; view: View; editable: boolean }) {
  const { rt } = useRt();
  const run = useCmd();
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  if (!view.dateProp) return <div className="hint warn">Chọn trường ngày cho view lịch trong Lọc/sắp xếp.</div>;
  const start = new Date(month); start.setDate(1 - ((month.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const same = (a: Date, t?: number) => !!t && new Date(t).toDateString() === a.toDateString();
  return (
    <div className="stack">
      <div className="row"><button className="btn" aria-label="Tháng trước" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button><strong>Tháng {month.getMonth() + 1}/{month.getFullYear()}</strong><button className="btn" aria-label="Tháng sau" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button><small className="muted">Kéo bản ghi sang ngày khác để đổi {rt.store.get(view.dateProp, 'property')?.name}</small></div>
      <div className="calendar">
        {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((d) => <div key={d} className="dayhead">{d}</div>)}
        {days.map((d) => (
          <div key={d.toISOString()} className={d.getMonth() !== month.getMonth() ? 'muted' : ''} onDragOver={(e) => editable && e.preventDefault()} onDrop={(e) => { const id = e.dataTransfer.getData('text/rec'); if (!id) return; const r = run(() => D.moveOnCalendar(rt.app, view.id, id, d.getTime() + 9 * 3600e3)); if (r?.needsConfirm && confirm('Thao tác này đổi cả ngày bắt đầu và ngày kết thúc. Tiếp tục?')) run(() => D.moveOnCalendar(rt.app, view.id, id, d.getTime() + 9 * 3600e3, true)); }}>
            {d.getDate()}
            {res.records.filter((r) => same(d, r.values?.[view.dateProp!] as number)).map((r) => <a key={r.id} href={itemHref(r.id)} className="event" draggable onDragStart={(e) => e.dataTransfer.setData('text/rec', r.id)}>{r.title}</a>)}
          </div>
        ))}
      </div>
    </div>
  );
}

function TimelineLayout({ res, view }: { res: ReturnType<typeof D.runView>; view: View }) {
  const { rt } = useRt();
  const run = useCmd();
  const gridRef = React.useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ id: string; mode: 'move' | 'end'; x0: number; s: number; e: number; dx: number } | null>(null);
  if (!view.dateProp) return <div className="hint warn">Chọn trường ngày cho timeline.</div>;
  const ts = res.records.map((r) => r.values?.[view.dateProp!] as number).filter(Boolean);
  if (!ts.length) return <div className="hint">Chưa có bản ghi có ngày.</div>;
  const ends = view.endDateProp ? res.records.map((r) => r.values?.[view.endDateProp!] as number).filter(Boolean) : [];
  const min = Math.min(...ts) - 3 * 864e5, max = Math.max(...ts, ...ends) + 10 * 864e5;
  const pct = (t: number) => ((t - min) / (max - min)) * 100;
  const msPerPx = () => (max - min) / (gridRef.current?.getBoundingClientRect().width || 1);
  const day = 864e5;
  const finish = () => {
    if (!drag) return;
    const shift = Math.round((drag.dx * msPerPx()) / day) * day;
    if (shift) run(() => rt.store.tx('timeline', () => {
      if (drag.mode === 'move') { D.setValue(rt.app, drag.id, view.dateProp!, drag.s + shift); if (view.endDateProp && drag.e) D.setValue(rt.app, drag.id, view.endDateProp, drag.e + shift); }
      else if (view.endDateProp) D.setValue(rt.app, drag.id, view.endDateProp, Math.max(drag.s + day, drag.e + shift));
    }));
    setDrag(null);
  };
  return (
    <div className="timeline" onPointerMove={(ev) => drag && setDrag({ ...drag, dx: ev.clientX - drag.x0 })} onPointerUp={finish} onPointerLeave={finish}>
      {res.records.map((r, i) => {
        const s0 = r.values?.[view.dateProp!] as number; const e0 = (view.endDateProp && (r.values?.[view.endDateProp] as number)) || (s0 ? s0 + 5 * day : 0);
        const live = drag?.id === r.id ? Math.round((drag.dx * msPerPx()) / day) * day : 0;
        const s = drag?.id === r.id && drag.mode === 'move' ? s0 + live : s0;
        const e = drag?.id === r.id ? Math.max(s0 + day, e0 + live) : e0;
        return (
          <div key={r.id} className="timerow"><div><a href={itemHref(r.id)}><strong>{r.title}</strong></a><div className="tiny">{fmtDate(s)}{view.endDateProp && r.values?.[view.endDateProp] ? ' → ' + fmtDate(e) : ''}</div></div>
            <div className="timegrid" ref={i === 0 ? gridRef : undefined}>{s ? (
              <span className={'timebar drag ' + ['', 'teal', 'violet'][i % 3]} style={{ left: pct(s) + '%', width: Math.max(4, pct(e) - pct(s)) + '%' }} tabIndex={0} aria-label={`${r.title}: kéo để đổi ngày, mũi tên trái/phải để dời 1 ngày`}
                onPointerDown={(ev) => { ev.currentTarget.setPointerCapture(ev.pointerId); setDrag({ id: r.id, mode: 'move', x0: ev.clientX, s: s0, e: view.endDateProp ? (r.values?.[view.endDateProp] as number) ?? 0 : 0, dx: 0 }); }}
                onKeyDown={(ev) => { if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { const d = ev.key === 'ArrowLeft' ? -day : day; run(() => rt.store.tx('timelineKey', () => { D.setValue(rt.app, r.id, view.dateProp!, s0 + d); if (view.endDateProp && r.values?.[view.endDateProp]) D.setValue(rt.app, r.id, view.endDateProp, (r.values[view.endDateProp] as number) + d); })); } }}>
                {r.title}
                {view.endDateProp && <i className="timegrip" aria-hidden="true" onPointerDown={(ev) => { ev.stopPropagation(); (ev.currentTarget.parentElement as HTMLElement).setPointerCapture(ev.pointerId); setDrag({ id: r.id, mode: 'end', x0: ev.clientX, s: s0, e: e0, dx: 0 }); }} />}
              </span>) : <small className="muted">Chưa có ngày</small>}</div></div>);
      })}
      <div className="tiny" style={{ padding: 8 }}>{fmtDate(min)} → {fmtDate(max)} · {rt.store.get(view.dateProp, 'property')?.name}{view.endDateProp ? ' → ' + rt.store.get(view.endDateProp, 'property')?.name + ' · kéo mép phải để đổi độ dài' : ' · chọn "Ngày kết thúc" trong Lọc/sắp xếp để kéo giãn'}</div>
    </div>
  );
}

function GalleryLayout({ res, list }: { res: ReturnType<typeof D.runView>; list: boolean }) {
  const { rt } = useRt();
  if (list) return <div className="card list">{res.records.map((r) => <a key={r.id} className="listrow" href={itemHref(r.id)}><Icon c="▤" /><div className="listcopy"><strong>{r.title}</strong><small>{res.props.filter((p) => p.type !== 'title').slice(0, 3).map((p) => fmtValue(rt, p, D.cellValue(rt.app, r, p).value)).filter(Boolean).join(' · ')}</small></div></a>)}</div>;
  return <div className="grid g4">{res.records.map((r) => <Card key={r.id} r={r} res={res} />)}</div>;
}

/** Nhóm lọc lồng nhau AND/OR (tối đa 3 tầng). */
function GroupEditor({ g, props, editable, depth, onChange, onRemove }: { g: FilterGroup; props: Property[]; editable: boolean; depth: number; onChange(g: FilterGroup): void; onRemove?(): void }) {
  const setAt = (i: number, c: FilterCond | FilterGroup) => onChange({ ...g, conds: g.conds.map((x, j) => (j === i ? c : x)) });
  const del = (i: number) => onChange({ ...g, conds: g.conds.filter((_, j) => j !== i) });
  return (
    <div className={'filtergroup d' + depth}>
      <div className="row wrap">
        <select className="field" aria-label="Kiểu nhóm" value={g.mode} disabled={!editable} onChange={(e) => onChange({ ...g, mode: e.target.value as any })}><option value="and">Thỏa TẤT CẢ (AND)</option><option value="or">Thỏa MỘT (OR)</option></select>
        {editable && <button className="btn" onClick={() => onChange({ ...g, conds: [...g.conds, { propId: props[0].id, op: 'contains', value: '' }] })}>＋ Điều kiện</button>}
        {editable && depth < 2 && <button className="btn" onClick={() => onChange({ ...g, conds: [...g.conds, { mode: g.mode === 'and' ? 'or' : 'and', conds: [] }] })}>＋ Nhóm con</button>}
        {onRemove && editable && <button className="btn ghost" onClick={onRemove}>Xóa nhóm</button>}
      </div>
      {g.conds.map((c, i) => 'mode' in c ? (
        <GroupEditor key={i} g={c} props={props} editable={editable} depth={depth + 1} onChange={(n) => setAt(i, n)} onRemove={() => del(i)} />
      ) : (
        <div key={i} className="row wrap">
          <select className="field" aria-label="Thuộc tính" value={c.propId} disabled={!editable} onChange={(e) => setAt(i, { ...c, propId: e.target.value })}>{props.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <select className="field" aria-label="Phép so sánh" value={c.op} disabled={!editable} onChange={(e) => setAt(i, { ...c, op: e.target.value as any })}>{[['contains', 'chứa'], ['eq', 'bằng'], ['neq', 'khác'], ['gt', '>'], ['lt', '<'], ['empty', 'trống'], ['notEmpty', 'không trống'], ['checked', 'đã chọn']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {!['empty', 'notEmpty', 'checked'].includes(c.op) && (props.find((p) => p.id === c.propId)?.options ? <select className="field" aria-label="Giá trị" value={String(c.value ?? '')} disabled={!editable} onChange={(e) => setAt(i, { ...c, value: e.target.value })}><option value="">—</option>{props.find((p) => p.id === c.propId)!.options!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select> : <input className="field" aria-label="Giá trị" defaultValue={String(c.value ?? '')} readOnly={!editable} onBlur={(e) => setAt(i, { ...c, value: ['number', 'currency'].includes(props.find((p) => p.id === c.propId)?.type ?? '') ? Number(e.target.value) : e.target.value })} />)}
          {editable && <button className="btn ghost" aria-label="Xóa điều kiện" onClick={() => del(i)}>✕</button>}
        </div>
      ))}
    </div>
  );
}

function FilterPanel({ view, props, editable }: { view: View; props: Property[]; editable: boolean }) {
  const { rt } = useRt();
  const run = useCmd();
  const upd = (p: Partial<View>) => run(() => D.updateView(rt.app, view.id, p));
  return (
    <div className="card stack" style={{ marginBottom: 14 }}>
      <strong>Lọc</strong>
      <GroupEditor g={view.filter} props={props} editable={editable} depth={0} onChange={(g) => upd({ filter: g })} />
      <div className="row wrap"><strong>Sắp xếp</strong>
        {view.sorts.map((s, i) => <span key={i} className="chip blue">{props.find((p) => p.id === s.propId)?.name} {s.dir === 'asc' ? '↑' : '↓'} <button className="btn-reset" onClick={() => upd({ sorts: view.sorts.filter((_, j) => j !== i) })}>✕</button></span>)}
        <select className="field" value="" onChange={(e) => { const [id, dir] = e.target.value.split('|'); if (id) upd({ sorts: [...view.sorts, { propId: id, dir: dir as any }] }); }}><option value="">＋ Thêm cột sắp xếp</option>{props.flatMap((p) => [<option key={p.id + 'a'} value={p.id + '|asc'}>{p.name} ↑</option>, <option key={p.id + 'd'} value={p.id + '|desc'}>{p.name} ↓</option>])}</select>
      </div>
      <div className="row wrap"><strong>Nhóm theo</strong><select className="field" value={view.groupBy ?? ''} onChange={(e) => upd({ groupBy: e.target.value || undefined })}><option value="">Không nhóm</option>{props.filter((p) => ['select', 'status', 'checkbox', 'person', 'multiSelect'].includes(p.type)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <strong>Trường ngày</strong><select className="field" value={view.dateProp ?? ''} onChange={(e) => upd({ dateProp: e.target.value || undefined })}><option value="">—</option>{props.filter((p) => p.type === 'date' || p.type === 'due').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <strong>Ngày kết thúc</strong><select className="field" value={view.endDateProp ?? ''} onChange={(e) => upd({ endDateProp: e.target.value || undefined })}><option value="">—</option>{props.filter((p) => p.type === 'date' || p.type === 'due').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select className="field" value={view.layout} onChange={(e) => upd({ layout: e.target.value as any })}>{LAYOUTS.map(([l, n]) => <option key={l} value={l}>Bố cục: {n}</option>)}</select>
      </div>
      <div className="row wrap"><strong>Cột hiện</strong>{props.filter((p) => p.type !== 'title').map((p) => <label key={p.id} className="row"><input type="checkbox" checked={!view.hidden.includes(p.id)} onChange={(e) => upd({ hidden: e.target.checked ? view.hidden.filter((h) => h !== p.id) : [...view.hidden, p.id] })} />{p.name}</label>)}</div>
      <small className="muted">Mọi thay đổi được lưu vào saved view “{view.name}”.</small>
    </div>
  );
}

function PropsPanel({ db, view }: { db: Item; view: View }) {
  const { rt } = useRt();
  const run = useCmd();
  const props = D.properties(rt.app, db.id);
  const [name, setName] = useState('');
  const [type, setType] = useState<PropType>('text');
  const [formula, setFormula] = useState('');
  const [rel, setRel] = useState('');
  const [roll, setRoll] = useState({ rel: '', target: '', fn: 'count' as any });
  const [preview, setPreview] = useState<null | { id: string; to?: PropType; data: ReturnType<typeof D.previewPropertyChange> }>(null);
  let fErr = '';
  if (type === 'formula' && formula) { try { parseFormula(namesToIds(formula, props)); } catch (e: any) { fErr = e.message; } }
  const dbs = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.itemType === 'database');
  return (
    <div className="card stack" style={{ marginBottom: 14 }}>
      <h3>Thuộc tính</h3>
      {props.map((p) => (
        <div key={p.id} className="row wrap">
          <input className="field" defaultValue={p.name} aria-label="Tên thuộc tính" onBlur={(e) => e.target.value !== p.name && run(() => rt.store.patch(p.id, { name: e.target.value } as any))} />
          <span className="chip">{PT.find((x) => x[0] === p.type)?.[1] ?? 'Tiêu đề'}</span>
          {p.type === 'formula' && <code className="tiny">{idsToNames(p.formula ?? '', props)}</code>}
          {p.type !== 'title' && <>
            <label className="row"><input type="checkbox" checked={!!p.required} onChange={(e) => run(() => rt.store.patch(p.id, { required: e.target.checked } as any))} />Bắt buộc</label>
            <select className="field" value="" onChange={(e) => e.target.value && setPreview({ id: p.id, to: e.target.value as PropType, data: D.previewPropertyChange(rt.app, p.id, e.target.value as PropType) })}><option value="">Đổi kiểu…</option>{PT.filter((x) => !['formula', 'relation', 'rollup'].includes(x[0])).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <button className="btn ghost" onClick={() => setPreview({ id: p.id, data: D.previewPropertyChange(rt.app, p.id) })}>Xóa…</button>
          </>}
          {(p.type === 'select' || p.type === 'multiSelect' || p.type === 'status') && <button className="btn ghost" onClick={() => { const l = prompt('Thêm lựa chọn'); if (l) run(() => rt.store.patch(p.id, { options: [...(p.options ?? []), { id: uid('opt'), label: l, color: COLORS[(p.options?.length ?? 0) % COLORS.length] }] } as any)); }}>＋ Lựa chọn</button>}
        </div>
      ))}
      {preview && (
        <div className="hint warn stack">
          <strong>{preview.to ? `Đổi sang ${PT.find((x) => x[0] === preview.to)?.[1]}` : 'Xóa thuộc tính'}: ảnh hưởng {preview.data.affected} hàng{preview.to ? `, ${preview.data.lossy} hàng không chuyển được (giá trị gốc được giữ ở trường dự phòng)` : ''}</strong>
          {preview.data.samples.map((s, i) => <small key={i}>{s.title}: {String(s.from)} → {s.to === null ? '∅' : String(s.to)}</small>)}
          <div className="row"><button className="btn primary" onClick={() => { run(() => preview.to ? D.changePropertyType(rt.app, preview.id, preview.to) : D.deleteProperty(rt.app, preview.id), 'Đã áp dụng'); setPreview(null); }}>Xác nhận</button><button className="btn" onClick={() => setPreview(null)}>Hủy</button></div>
        </div>
      )}
      <div className="rule" />
      <div className="row wrap">
        <input className="field" placeholder="Tên thuộc tính mới" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="field" value={type} onChange={(e) => setType(e.target.value as PropType)}>{PT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        {type === 'formula' && <input className={'field ' + (fErr ? 'invalid' : '')} style={{ minWidth: 280 }} placeholder='prop("Số bước") * 15' value={formula} onChange={(e) => setFormula(e.target.value)} aria-invalid={!!fErr} />}
        {type === 'relation' && <select className="field" value={rel} onChange={(e) => setRel(e.target.value)}><option value="">Liên kết tới CSDL…</option>{dbs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>}
        {type === 'rollup' && <>
          <select className="field" value={roll.rel} onChange={(e) => setRoll({ ...roll, rel: e.target.value })}><option value="">Qua quan hệ…</option>{props.filter((p) => p.type === 'relation').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          {roll.rel && <select className="field" value={roll.target} onChange={(e) => setRoll({ ...roll, target: e.target.value })}><option value="">Trường đích…</option>{D.properties(rt.app, rt.store.get(roll.rel, 'property')!.relationDatabaseId!).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
          <select className="field" value={roll.fn} onChange={(e) => setRoll({ ...roll, fn: e.target.value })}><option value="count">Đếm</option><option value="sum">Tổng</option><option value="min">Nhỏ nhất</option><option value="max">Lớn nhất</option><option value="latest">Ngày gần nhất</option></select>
        </>}
        <button className="btn primary" disabled={!name || !!fErr} onClick={() => { run(() => D.addProperty(rt.app, db.id, { name, type, formula: type === 'formula' ? formula : undefined, relationDatabaseId: type === 'relation' ? rel : undefined, rollup: type === 'rollup' ? { relationPropId: roll.rel, targetPropId: roll.target || roll.rel, fn: roll.fn } : undefined }), 'Đã thêm thuộc tính'); setName(''); setFormula(''); }}>Thêm</button>
      </div>
      {fErr && <small className="danger">Lỗi công thức: {fErr}</small>}
      <small className="muted">Công thức: prop("Tên"), + - * /, so sánh, if(), concat(), len(), round(), min(), max(), days(), now(). Tham chiếu được lưu bằng ID nên đổi tên thuộc tính không làm hỏng công thức. View đang dùng: {view.name}.</small>
    </div>
  );
}

function ImportPanel({ db, onDone }: { db: Item; onDone(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const props = D.properties(rt.app, db.id);
  const [csv, setCsv] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [key, setKey] = useState('');
  const [dup, setDup] = useState<'skip' | 'update'>('skip');
  const [batch] = useState(() => uid('lo'));
  const [result, setResult] = useState<ReturnType<typeof D.importCsv> | null>(null);
  const [dry, setDry] = useState<ReturnType<typeof D.importCsv> | null>(null);
  const header = csv ? csv.split(/\r?\n/)[0].split(',').map((h) => h.replace(/^"|"$/g, '').trim()) : [];
  const load = async (f: File) => { const t = (await f.text()).replace(/^﻿/, ''); setCsv(t); const h = t.split(/\r?\n/)[0].split(',').map((x) => x.replace(/^"|"$/g, '').trim()); const m: Record<string, string> = {}; h.forEach((c) => { const p = props.find((p) => p.name.toLowerCase() === c.toLowerCase()); if (p) m[c] = p.id; }); setMapping(m); setKey(h[0]); setResult(null); setDry(null); };
  const reportDl = () => { if (!result) return; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['Dòng,Khóa,Kết quả,Ghi chú\n' + result.results.map((r) => [r.row, r.key ?? '', r.status, (r.message ?? '').replace(/,/g, ';')].join(',')).join('\n')], { type: 'text/csv' })); a.download = 'ket-qua-nhap.csv'; a.click(); };
  return (
    <div className="card stack" style={{ marginBottom: 14 }}>
      <h3>Nhập CSV / bảng tính</h3>
      <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} />
      {header.length > 0 && <>
        <div className="grid g3">{header.map((h) => <label key={h} className="row"><span className="fill">{h} →</span><select className="field" value={mapping[h] ?? ''} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}><option value="">Bỏ qua</option>{props.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>)}</div>
        <div className="row wrap"><label className="row">Cột khóa <select className="field" value={key} onChange={(e) => setKey(e.target.value)}><option value="">Không</option>{header.map((h) => <option key={h}>{h}</option>)}</select></label>
          <label className="row">Khi trùng <select className="field" value={dup} onChange={(e) => setDup(e.target.value as any)}><option value="skip">Bỏ qua</option><option value="update">Cập nhật</option></select></label>
          <button className="btn" onClick={() => setDry(run(() => D.importCsv(rt.app, db.id, csv, { mapping, keyColumn: key || undefined, onDuplicate: dup, dryRun: true, batchKey: batch })) ?? null)}>Xem trước</button>
          <button className="btn primary" onClick={() => setResult(run(() => D.importCsv(rt.app, db.id, csv, { mapping, keyColumn: key || undefined, onDuplicate: dup, batchKey: batch })) ?? null)}>{result ? 'Nhập lại (bỏ qua dòng đã thành công)' : 'Nhập'}</button></div>
      </>}
      {dry && !result && <div className="hint">Xem trước: tạo {dry.summary.created}, cập nhật {dry.summary.updated}, bỏ qua {dry.summary.skipped}, lỗi {dry.summary.errors}{dry.results.filter((r) => r.status === 'error').slice(0, 5).map((r) => <div key={r.row}>Dòng {r.row}: {r.message}</div>)}</div>}
      {result && (
        <div className={'hint ' + (result.summary.errors ? 'warn' : 'ok') + ' stack'}>
          <strong>{result.summary.errors ? 'Nhập thành công một phần' : 'Nhập hoàn tất'}: tạo {result.summary.created}, cập nhật {result.summary.updated}, bỏ qua {result.summary.skipped}, lỗi {result.summary.errors}</strong>
          {result.results.filter((r) => r.status === 'error').map((r) => <small key={r.row}>Dòng {r.row}: {r.message}</small>)}
          <div className="row"><button className="btn" onClick={reportDl}>Tải báo cáo kết quả</button><button className="btn" onClick={onDone}>Đóng</button></div>
        </div>
      )}
    </div>
  );
}

function BulkPanel({ ids, props, onDone }: { ids: string[]; props: Property[]; onDone(): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const editableProps = props.filter((p) => !['title', 'formula', 'rollup', 'relation'].includes(p.type));
  const [pid, setPid] = useState(editableProps[0]?.id);
  const [val, setVal] = useState<any>('');
  const p = props.find((x) => x.id === pid);
  const value = p && ['number', 'currency'].includes(p.type) ? Number(val) : p?.type === 'checkbox' ? val === 'true' : p && ['date', 'due'].includes(p.type) ? Date.parse(val) : val || null;
  const pv = p ? D.bulkEditPreview(rt.app, ids, p.id, value) : null;
  return (
    <div className="card stack" style={{ marginBottom: 14 }}>
      <h3>Sửa hàng loạt {ids.length} bản ghi</h3>
      <div className="row wrap">
        <select className="field" value={pid} onChange={(e) => { setPid(e.target.value); setVal(''); }}>{editableProps.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        {p?.options ? <select className="field" value={val} onChange={(e) => setVal(e.target.value)}><option value="">—</option>{p.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
          : p?.type === 'person' ? <select className="field" value={val} onChange={(e) => setVal(e.target.value)}><option value="">—</option>{rt.store.list('member', (m) => m.workspaceId === rt.workspaceId).map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}</select>
          : <input className="field" type={p && ['date', 'due'].includes(p.type) ? 'date' : p && ['number', 'currency'].includes(p.type) ? 'number' : 'text'} value={val} onChange={(e) => setVal(e.target.value)} />}
      </div>
      {pv && <small>Xem trước: {pv.ok.length} hàng sẽ cập nhật{pv.errors.length ? `, ${pv.errors.length} hàng lỗi (${pv.errors.slice(0, 3).map((e) => e.title + ': ' + e.error).join('; ')})` : ''}</small>}
      <div className="row"><button className="btn primary" disabled={!pv?.ok.length} onClick={() => { const r = run(() => D.bulkEditApply(rt.app, ids, pid!, value)); if (r) { alert(`Đã cập nhật ${r.ok.length} hàng, lỗi ${r.errors.length}`); onDone(); } }}>Áp dụng</button><button className="btn" onClick={onDone}>Hủy</button></div>
    </div>
  );
}

function FormPanel({ db, props }: { db: Item; props: Property[] }) {
  const { rt } = useRt();
  const run = useCmd();
  const fields = props.filter((p) => !['formula', 'rollup', 'relation', 'file'].includes(p.type));
  const [vals, setVals] = useState<Record<string, any>>({});
  const [opKey, setOpKey] = useState(() => uid('form'));
  const [done, setDone] = useState<string | null>(null);
  const title = props.find((p) => p.type === 'title')!;
  const submit = () => {
    const v: Record<string, unknown> = {};
    for (const p of fields) { const x = vals[p.id]; if (x === undefined || x === '' || p.type === 'title') continue; v[p.id] = ['number', 'currency'].includes(p.type) ? Number(x) : ['date', 'due'].includes(p.type) ? Date.parse(x) : p.type === 'checkbox' ? !!x : x; }
    const r = run(() => D.submitForm(rt.app, db.id, opKey, v, vals[title.id] ?? ''));
    if (r) setDone(r.duplicate ? 'Biểu mẫu này đã được gửi trước đó — không tạo bản ghi trùng.' : 'Đã gửi. Cảm ơn bạn!');
  };
  return (
    <div className="card stack narrowform" style={{ marginBottom: 14 }}>
      <h3>Biểu mẫu nội bộ: {db.title}</h3>
      {done ? <><div className="hint ok">{done}</div><div className="row"><button className="btn" onClick={submit}>Gửi lại (thử chống trùng)</button><button className="btn primary" onClick={() => { setDone(null); setVals({}); setOpKey(uid('form')); }}>Gửi biểu mẫu mới</button></div></> : <>
        {fields.map((p) => <label key={p.id}><span className="label">{p.name}{p.required || p.type === 'title' ? ' *' : ''}</span>
          {p.options ? <select className="field" style={{ width: '100%' }} value={vals[p.id] ?? ''} onChange={(e) => setVals({ ...vals, [p.id]: e.target.value })}><option value="">—</option>{p.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
            : p.type === 'checkbox' ? <input type="checkbox" checked={!!vals[p.id]} onChange={(e) => setVals({ ...vals, [p.id]: e.target.checked })} />
            : p.type === 'person' ? <select className="field" style={{ width: '100%' }} value={vals[p.id] ?? ''} onChange={(e) => setVals({ ...vals, [p.id]: e.target.value })}><option value="">—</option>{rt.store.list('member', (m) => m.workspaceId === rt.workspaceId).map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}</select>
            : <input className="field" style={{ width: '100%' }} type={['date', 'due'].includes(p.type) ? 'date' : ['number', 'currency'].includes(p.type) ? 'number' : 'text'} value={vals[p.id] ?? ''} onChange={(e) => setVals({ ...vals, [p.id]: e.target.value })} />}</label>)}
        <div className="row"><button className="btn primary" onClick={() => { if (!vals[title.id]) { alert('Vui lòng nhập ' + title.name); return; } if (confirm('Xác nhận gửi biểu mẫu?')) submit(); }}>Gửi</button></div>
      </>}
    </div>
  );
}

function ReportPanel({ db, props }: { db: Item; props: Property[] }) {
  const { rt } = useRt();
  const groupable = props.filter((p) => ['select', 'status', 'person', 'checkbox', 'multiSelect'].includes(p.type));
  const nums = props.filter((p) => ['number', 'currency', 'formula'].includes(p.type));
  const [g, setG] = useState(groupable[0]?.id);
  const [vp, setVp] = useState<string>('');
  if (!g) return <div className="hint">Cần một trường nhóm (chọn một/trạng thái/người) để vẽ báo cáo.</div>;
  const data = D.chartData(rt.app, db.id, g, vp || undefined, vp ? 'sum' : 'count');
  const max = Math.max(1, ...data.rows.map((r) => r.value));
  return (
    <div className="card stack" style={{ marginBottom: 14 }}>
      <div className="row wrap"><h3>Báo cáo</h3><select className="field" value={g} onChange={(e) => setG(e.target.value)}>{groupable.map((p) => <option key={p.id} value={p.id}>Theo {p.name}</option>)}</select>
        <select className="field" value={vp} onChange={(e) => setVp(e.target.value)}><option value="">Đếm bản ghi</option>{nums.map((p) => <option key={p.id} value={p.id}>Tổng {p.name}</option>)}</select>
        <small className="right">Tổng {data.total} bản ghi · đơn vị: {data.unit}</small></div>
      <div className="chart" role="img" aria-label={'Biểu đồ: ' + data.rows.map((r) => `${r.label} ${r.value}`).join(', ')}>
        {data.rows.map((r) => <div key={r.label} className="bar" style={{ height: (r.value / max) * 100 + '%' }} title={`${r.label}: ${r.value}`}><span>{r.label} · {r.value.toLocaleString('vi-VN')}</span></div>)}
      </div>
    </div>
  );
}

/** D42 — Chi tiết bản ghi: thuộc tính + trang. */
export function RecordView({ record }: { record: Item }) {
  const { rt } = useRt();
  const db = rt.store.get(record.databaseId, 'item');
  const props = db ? D.properties(rt.app, db.id) : [];
  const editable = canEdit(rt.store, rt.userId, record.id);
  const [panel, setPanel] = useState<any>(null);
  return (
    <>
      <Topbar crumbs={crumbsFor(rt.app, record.id)} />
      <main className="main" id="main-content">
        <div className="scroll" style={{ height: '100%' }}>
          <div className="doc" style={{ paddingBottom: 0 }}>
            <div className="card" style={{ marginBottom: 8 }}>
              <table><tbody>{props.filter((p) => p.type !== 'title').map((p) => <tr key={p.id}><th scope="row" style={{ width: 180 }}>{p.name}</th><td><Cell r={record} p={p} editable={editable} /></td></tr>)}</tbody></table>
            </div>
          </div>
          <PageDoc page={record} panel={panel} setPanel={setPanel} setFocusMode={() => {}} />
        </div>
      </main>
    </>
  );
}

export const _x = [useMemo, initials];
