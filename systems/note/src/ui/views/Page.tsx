import { cellRole, normalizeRect, mergeCells, splitCell, insertRow, deleteRow, insertCol, deleteCol } from '../../core/table';
import { Resizer } from '../Resizer';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRt, useCmd, go, itemHref, useAssetUrl, useRoute, initials, usePeers } from '../runtime';
import { Topbar, Icon, ICON, crumbsFor } from '../App';
import { blocksOf, duplicateTree, trashItem, renameItem, togglePin, toggleFavorite } from '../../core/workspace';
import * as P from '../../core/pages';
import { readReference, setTaskStatus, taskFromSource, referencesTo } from '../../core/tasks';
import { createAsset, ocrText } from '../../core/assets';
import { submitApproval, approveAndPublish, returnToDraft, approvalNote, draftChangedSinceSubmit } from '../../core/approvals';
import { summarize, makeChecklist, suggestTags, suggestTasksFromMeeting, applyTaskSuggestions, applyDraftBlocks, aiStatus, draftMapFromPage, type TaskSuggestion } from '../../core/ai';
import { pageToMarkdown, pageToHtml, pageToDocx } from '../../core/io';
import { createItem } from '../../core/workspace';
import { importOutline, parseMarkdownOutline, rootOf } from '../../core/mindmap';
import { similarItems } from '../../core/search';
import { canEdit } from '../../core/permissions';
import { fmtDate } from '../../core/util';
import { TASK_STATUS_LABEL, type Block, type BlockType, type Item, type TaskStatus } from '../../core/types';
import { AnnotateModal } from './Capture';
import { parseInline, hasInline, toggleWrap, type Inline } from '../../core/inline';
import { MeetingTools } from './Work';
import { serviceAvailable, callAi, pageText, serviceTasks } from '../aiService';

export const SLASH: { type: BlockType; label: string; icon: string; keys: string }[] = [
  { type: 'paragraph', label: 'Văn bản', icon: '¶', keys: 'van ban text' },
  { type: 'heading1', label: 'Tiêu đề 1', icon: 'H1', keys: 'tieu de heading h1' },
  { type: 'heading2', label: 'Tiêu đề 2', icon: 'H2', keys: 'tieu de heading h2' },
  { type: 'heading3', label: 'Tiêu đề 3', icon: 'H3', keys: 'tieu de heading h3' },
  { type: 'bullet', label: 'Danh sách', icon: '•', keys: 'danh sach bullet list' },
  { type: 'numbered', label: 'Danh sách số', icon: '1.', keys: 'so numbered' },
  { type: 'todo', label: 'Checklist', icon: '☑', keys: 'checklist todo viec' },
  { type: 'quote', label: 'Trích dẫn', icon: '❝', keys: 'trich dan quote' },
  { type: 'callout', label: 'Callout', icon: '💡', keys: 'callout chu y' },
  { type: 'toggle', label: 'Toggle', icon: '▸', keys: 'toggle an hien' },
  { type: 'divider', label: 'Đường kẻ', icon: '—', keys: 'divider ke' },
  { type: 'toc', label: 'Mục lục', icon: '☰', keys: 'muc luc toc' },
  { type: 'table', label: 'Bảng', icon: '▦', keys: 'bang table' },
  { type: 'code', label: 'Code', icon: '</>', keys: 'code ma' },
  { type: 'math', label: 'Công thức toán', icon: '∑', keys: 'toan math latex' },
  { type: 'link', label: 'Link preview', icon: '↗', keys: 'link url' },
  { type: 'image', label: 'Ảnh / tệp', icon: '▣', keys: 'anh image file tep pdf audio video' },
  { type: 'childPage', label: 'Trang con', icon: '▧', keys: 'trang con page' },
  { type: 'embed', label: 'Nhúng Board/Map/CSDL', icon: '▦', keys: 'nhung embed board map' },
  { type: 'synced', label: 'Khối đồng bộ', icon: '⟳', keys: 'dong bo synced' },
];

declare global { interface Window { __takiCaptureTarget?: { workspaceId: string; pageId?: string; afterBlockId?: string | null; boardId?: string; mapNodeId?: string } } }

export function PageView({ page, focusBlock }: { page: Item; focusBlock?: string }) {
  const { rt } = useRt();
  const { query } = useRoute();
  const split = query.get('split');
  const [panel, setPanel] = useState<null | 'comments' | 'history' | 'links' | 'ai' | 'approval'>(null);
  const [focusMode, setFocusMode] = useState(false);
  const splitItem = split ? rt.store.get(split, 'item') : undefined;
  return (
    <>
      <Topbar crumbs={crumbsFor(rt.app, page.id)} extra={<a className="btn" href={itemHref(page.id) + '/share'}><Icon c="♙" />Chia sẻ</a>} />
      <main className={'main ' + (focusMode ? 'focusmode' : '')} id="main-content">
        {splitItem ? (
          <div className="splitdoc">
            <section className="scroll"><PageDoc page={page} focusBlock={focusBlock} panel={panel} setPanel={setPanel} setFocusMode={setFocusMode} /></section>
            <section className="scroll">
              <div className="row" style={{ padding: 8 }}><a className="btn ghost" href={itemHref(page.id)}>✕ Đóng bên phải</a></div>
              {splitItem.itemType === 'page' ? <PageDoc page={splitItem} panel={null} setPanel={() => {}} setFocusMode={() => {}} /> : <p className="muted" style={{ padding: 20 }}>Chế độ cạnh nhau hỗ trợ trang. <a href={itemHref(splitItem.id)}>Mở {splitItem.title}</a></p>}
            </section>
          </div>
        ) : (
          <div className={'scroll ' + (panel ? 'haspanel' : '')} style={{ height: '100%' }}>
            <PageDoc page={page} focusBlock={focusBlock} panel={panel} setPanel={setPanel} setFocusMode={setFocusMode} />
          </div>
        )}
        {panel && !splitItem && (
          <aside className="inspector scroll" aria-label="Bảng bên">
            <Resizer cssVar="--panel-w" storageKey="taki:panelW" min={260} max={640} def={322} edge="right" label="Đổi độ rộng bảng bên" />
            <div className="row spread"><h2>{{ comments: 'Bình luận', history: 'Lịch sử phiên bản', links: 'Wiki và backlink', ai: 'Trợ lý AI', approval: 'Duyệt và ban hành' }[panel]}</h2><button className="btn ghost square" aria-label="Đóng" onClick={() => setPanel(null)}>✕</button></div>
            {panel === 'comments' && <CommentsPanel page={page} />}
            {panel === 'history' && <HistoryPanel page={page} />}
            {panel === 'links' && <LinksPanel page={page} />}
            {panel === 'ai' && <AiPanel page={page} />}
            {panel === 'approval' && <ApprovalPanel page={page} />}
          </aside>
        )}
      </main>
    </>
  );
}

const STATUS: Record<string, [string, string]> = { draft: ['Nháp', ''], pending: ['Chờ duyệt', 'amber'], published: ['Đã ban hành', 'green'], archived: ['Lưu trữ', 'purple'] };

export function PageDoc({ page, focusBlock, panel, setPanel, setFocusMode }: { page: Item; focusBlock?: string; panel: any; setPanel(p: any): void; setFocusMode(f: (x: boolean) => boolean): void }) {
  const { rt, toast } = useRt();
  const run = useCmd();
  const editable = canEdit(rt.store, rt.userId, page.id);
  const blocks = blocksOf(rt.app, page.id);
  const [title, setTitle] = useState(page.title);
  const [selected, setSelected] = useState<string[]>([]);
  const [menu, setMenu] = useState(false);
  const [find, setFind] = useState<{ q: string; r: string } | null>(null);
  const [annotate, setAnnotate] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | undefined>(focusBlock);
  useEffect(() => setTitle(page.title), [page.id, page.title]);
  useEffect(() => { if (focusBlock) setTimeout(() => document.getElementById('b-' + focusBlock)?.scrollIntoView({ block: 'center' }), 50); }, [focusBlock]);
  // Ghi đích chèn ảnh chụp trước khi chụp
  useEffect(() => { window.__takiCaptureTarget = { workspaceId: rt.workspaceId, pageId: page.id, afterBlockId: focusId ?? blocks[blocks.length - 1]?.id }; });
  const owner = rt.store.list('member', (m) => m.userId === page.ownerId)[0];
  const parent = page.parentId ? rt.store.get(page.parentId, 'item') : undefined;
  const st = STATUS[page.docStatus ?? 'draft'];
  const toc = P.toc(rt.app, page.id);
  const wc = P.wordCount(rt.app, page.id);
  const hits = find?.q ? P.findInPage(rt.app, page.id, find.q) : [];
  const bookmark = rt.store.meta['bookmark:' + rt.userId + ':' + page.id] as string | undefined;

  const onPasteFiles = async (files: File[], afterId: string | null) => {
    const ids: string[] = [];
    for (const [i, f] of files.entries()) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const dims = f.type.startsWith('image/') ? await imageSize(f) : undefined;
      const a = await createAsset(rt.app, rt.blobs, { bytes, mime: f.type, name: f.name || `dan-${Date.now()}.png`, width: dims?.w, height: dims?.h, capture: { mode: 'paste', at: Date.now(), seq: i, batchId: 'paste' } }).catch((e) => { toast({ text: e.message, kind: 'error' }); return undefined; });
      if (a) ids.push(a.id);
    }
    if (!ids.length) return;
    const imgs = ids.filter((id) => rt.store.get(id, 'asset')!.mime.startsWith('image/'));
    if (imgs.length) { const r = run(() => P.insertCapturedAssets(rt.app, { workspaceId: rt.workspaceId, pageId: page.id, afterBlockId: afterId }, imgs)); if (r) toast({ text: r.message, kind: r.placed === 'target' ? 'ok' : 'warn' }); }
    for (const id of ids.filter((x) => !imgs.includes(x))) {
      const a = rt.store.get(id, 'asset')!;
      const type: BlockType = a.mime === 'application/pdf' ? 'pdf' : a.mime.startsWith('audio/') ? 'audio' : a.mime.startsWith('video/') ? 'video' : 'file';
      run(() => { rt.store.patch(id, { ownerItemId: page.id } as any); P.insertBlock(rt.app, page.id, { afterId, type, props: { assetId: id } }); });
    }
  };

  const exportFile = (name: string, text: string, mime: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name; a.click(); };

  return (
    <div className="doc" onKeyDown={(e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); setFind({ q: '', r: '' }); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); rt.store.actorId = rt.userId; rt.store.undo(); }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); rt.store.redo(); }
    }}>
      <div className="row spread doctools" role="toolbar" aria-label="Công cụ trang">
        <span className="symbol docmark big"><Icon c={page.icon && page.icon.length < 3 ? page.icon : ICON.page} /></span>
        <div className="row">
          <button className={'btn ' + (panel === 'comments' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'comments' ? null : 'comments')}><Icon c="✎" />Bình luận ({rt.store.list('comment', (c) => c.itemId === page.id && !c.resolved && c.threadId === c.id).length})</button>
          <button className={'btn ' + (panel === 'history' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'history' ? null : 'history')}><Icon c="◷" />Lịch sử</button>
          <button className={'btn ' + (panel === 'links' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'links' ? null : 'links')}><Icon c="⇄" />Backlink</button>
          <button className={'btn ' + (panel === 'approval' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'approval' ? null : 'approval')}><Icon c="✓" />Duyệt</button>
          <button className={'btn ' + (panel === 'ai' ? 'soft' : 'ghost')} onClick={() => setPanel(panel === 'ai' ? null : 'ai')}><Icon c="✦" />AI</button>
          <div style={{ position: 'relative' }}>
            <button className="btn ghost square" aria-label="Thêm thao tác" aria-haspopup="menu" onClick={() => setMenu(!menu)}>⋯</button>
            {menu && (
              <div className="menu pop" role="menu" style={{ right: 0, top: 40, width: 250 }} onClick={() => setMenu(false)}>
                <button className="menuitem" onClick={() => setFind({ q: '', r: '' })}>⌕ Tìm và thay thế <span className="key right">Ctrl F</span></button>
                <button className="menuitem" onClick={() => setFocusMode((x) => !x)}>◎ Chế độ tập trung</button>
                <button className="menuitem" onClick={() => { const id = window.__takiCaptureTarget?.afterBlockId; rt.store.meta['bookmark:' + rt.userId + ':' + page.id] = id; rt.store.flush(); toast({ text: 'Đã đánh dấu vị trí đọc', kind: 'ok' }); }}>🔖 Đánh dấu vị trí đọc</button>
                <button className="menuitem" onClick={() => window.print()}>⎙ In / xem trước bản in</button>
                <button className="menuitem" onClick={() => { const other = prompt('Mở cạnh nhau: nhập tên trang'); const it = other && rt.store.list('item', (i) => i.itemType === 'page' && i.title.toLowerCase().includes(other.toLowerCase()) && i.id !== page.id)[0]; if (it) go(itemHref(page.id, 'split=' + it.id)); }}>◫ Mở cạnh tài liệu khác</button>
                <button className="menuitem" onClick={() => run(() => togglePin(rt.app, page.id))}>{page.pinnedBy.includes(rt.userId) ? '★ Bỏ ghim' : '☆ Ghim'}</button>
                <button className="menuitem" onClick={() => run(() => toggleFavorite(rt.app, page.id))}>{page.favoriteBy.includes(rt.userId) ? '♥ Bỏ yêu thích' : '♡ Yêu thích'}</button>
                <button className="menuitem" onClick={() => { const c = run(() => duplicateTree(rt.app, page.id, { linkMode: 'remap' })); if (c) go(itemHref(c.id)); }}>⧉ Nhân bản</button>
                <button className="menuitem" onClick={() => run(() => P.saveAsTemplate(rt.app, page.id), 'Đã lưu vào thư viện mẫu')}>❏ Lưu làm mẫu</button>
                <button className="menuitem" onClick={() => exportFile(page.title + '.md', pageToMarkdown(rt.app, page.id), 'text/markdown')}>⇩ Xuất Markdown</button>
                <button className="menuitem" onClick={() => exportFile(page.title + '.html', pageToHtml(rt.app, page.id), 'text/html')}>⇩ Xuất HTML</button>
                <button className="menuitem" onClick={async () => { const d = await pageToDocx(rt.app, rt.blobs, page.id).catch((e) => { toast({ text: e.message, kind: 'error' }); return null; }); if (d) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([d as any], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })); a.download = page.title + '.docx'; a.click(); } }}>⇩ Xuất Word (.docx)</button>
                <div className="rule" />
                <button className="menuitem danger" onClick={() => { if (confirm('Chuyển trang vào thùng rác?')) { run(() => trashItem(rt.app, page.id)); go('#/home'); } }}>⌫ Xóa vào thùng rác</button>
              </div>
            )}
          </div>
        </div>
      </div>
      <input className="titleinput h1" aria-label="Tiêu đề trang" value={title} readOnly={!editable} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== page.title && run(() => renameItem(rt.app, page.id, title))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (document.querySelector('.blk [contenteditable]') as HTMLElement)?.focus(); } }} />
      <div className="row metadata wrap">
        <span className="avatar">{initials(owner?.name)}</span><small>{owner?.name.replace(' (demo)', '')} · {parent?.title}</small>
        <span className={'chip ' + st[1]}>{st[0]}</span>
        {page.reviewDue && <small>Rà soát {fmtDate(page.reviewDue)}</small>}
        {page.tags.map((t) => <span key={t} className="chip blue">#{t}</span>)}
        <small className="right">{wc.words} từ · {wc.chars} ký tự</small>
        {!editable && <span className="chip amber">Chỉ xem</span>}
        {bookmark && <button className="btn ghost" onClick={() => document.getElementById('b-' + bookmark)?.scrollIntoView({ block: 'center' })}>🔖 Tới vị trí đã đánh dấu</button>}
      </div>
      {page.meeting && <MeetingTools page={page} />}
      {find && (
        <div className="hint row" role="search">
          <input className="field" autoFocus placeholder="Tìm trong trang" value={find.q} onChange={(e) => setFind({ ...find, q: e.target.value })} />
          <input className="field" placeholder="Thay bằng" value={find.r} onChange={(e) => setFind({ ...find, r: e.target.value })} />
          <small>{hits.length} kết quả</small>
          <button className="btn" disabled={!editable || !find.q} onClick={() => { const n = run(() => P.replaceInPage(rt.app, page.id, find.q, find.r)); toast({ text: `Đã thay ${n ?? 0} chỗ` }); }}>Thay tất cả</button>
          <button className="btn ghost" onClick={() => setFind(null)}>✕</button>
        </div>
      )}
      {toc.length > 2 && !blocks.some((b) => b.type === 'toc') && (
        <nav className="outline" aria-label="Mục lục"><h3>Mục lục</h3><div className="row wrap">{toc.map((t, i) => <a key={t.id} href={`#b-${t.id}`} onClick={(e) => { e.preventDefault(); document.getElementById('b-' + t.id)?.scrollIntoView({ behavior: 'smooth' }); }}><small>{String(i + 1).padStart(2, '0')} {t.text}</small></a>)}</div></nav>
      )}
      {selected.length > 1 && editable && (
        <div className="hint row">
          <span>Đã chọn {selected.length} khối</span>
          <button className="btn" onClick={() => run(() => P.duplicateBlocks(rt.app, selected))}>Nhân bản</button>
          <button className="btn" onClick={() => { navigator.clipboard?.writeText(selected.map((id) => rt.store.get(id, 'block')?.text).join('\n')); toast({ text: 'Đã copy' }); }}>Copy</button>
          <select className="field" onChange={(e) => { const t = e.target.value as BlockType; run(() => rt.store.tx('bulkType', () => selected.forEach((id) => P.updateBlock(rt.app, id, { type: t })))); }} defaultValue=""><option value="" disabled>Chuyển loại…</option>{SLASH.filter((s) => !['image', 'childPage', 'embed', 'synced', 'toc'].includes(s.type)).map((s) => <option key={s.type} value={s.type}>{s.label}</option>)}</select>
          <button className="btn" onClick={() => run(() => rt.store.tx('cols', () => selected.forEach((id, i) => P.updateBlock(rt.app, id, { props: { column: i % 2 } }))))}>Chia 2 cột</button>
          <button className="btn danger" onClick={() => { run(() => P.deleteBlocks(rt.app, selected)); setSelected([]); }}>Xóa</button>
          <button className="btn ghost" onClick={() => setSelected([])}>Bỏ chọn</button>
        </div>
      )}
      <div className="blocks" role="list" onDragOver={(e) => e.preventDefault()} onDrop={async (e) => {
        if (e.dataTransfer.files.length) { e.preventDefault(); await onPasteFiles([...e.dataTransfer.files], blocks[blocks.length - 1]?.id ?? null); }
      }}>
        {blocks.map((b, i) => (
          <BlockView key={b.id} b={b} prev={blocks[i - 1]} index={i} blocks={blocks} page={page} editable={editable} highlight={hits.some((h) => h.blockId === b.id)} focused={focusBlock === b.id}
            selected={selected.includes(b.id)} onSelect={(shift) => setSelected((s) => shift ? (s.includes(b.id) ? s.filter((x) => x !== b.id) : [...s, b.id]) : [b.id])}
            onFocus={() => { setFocusId(b.id); rt.presence.update({ blockId: b.id }); }} onPasteFiles={onPasteFiles} onAnnotate={setAnnotate} />
        ))}
        {editable && <button className="addblock" onClick={() => { const nb = run(() => P.insertBlock(rt.app, page.id, {})); if (nb) setTimeout(() => focusBlockEl(nb.id), 0); }}>＋ Thêm khối (gõ "/" để chọn loại)</button>}
      </div>
      {annotate && <AnnotateModal assetId={annotate} onClose={() => setAnnotate(null)} />}
    </div>
  );
}

export function focusBlockEl(id: string, atEnd = true) {
  const el = document.querySelector(`#b-${id} [contenteditable]`) as HTMLElement | null;
  if (!el) return;
  el.focus();
  if (atEnd) { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); }
}

async function imageSize(f: Blob): Promise<{ w: number; h: number } | undefined> {
  try { const b = await createImageBitmap(f); return { w: b.width, h: b.height }; } catch { return undefined; }
}

export function InlineView({ nodes }: { nodes: Inline[] }): JSX.Element {
  return <>{nodes.map((n, i) => {
    switch (n.t) {
      case 'text': return <React.Fragment key={i}>{n.v}</React.Fragment>;
      case 'bold': return <strong key={i}><InlineView nodes={n.c} /></strong>;
      case 'italic': return <em key={i}><InlineView nodes={n.c} /></em>;
      case 'strike': return <s key={i}><InlineView nodes={n.c} /></s>;
      case 'code': return <code key={i} className="icode">{n.v}</code>;
      case 'link': return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer" onMouseDown={(e) => e.stopPropagation()}><InlineView nodes={n.c} /></a>;
      case 'wiki': return <span key={i} className="wikiref">{n.title}</span>;
    }
  })}</>;
}

/** Bọc vùng chọn bằng ký hiệu định dạng (Ctrl+B/I/E, Ctrl+Shift+X, Ctrl+K). */
function wrapSelection(el: HTMLElement, mark: string, onChange: (t: string) => void, link?: string) {
  const sel = getSelection(); if (!sel || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  const pre = document.createRange(); pre.selectNodeContents(el); pre.setEnd(r.startContainer, r.startOffset);
  const start = pre.toString().length, end = start + r.toString().length;
  const text = el.textContent ?? '';
  let res: { text: string; start: number; end: number };
  if (link) { const label = text.slice(start, end) || 'liên kết'; const ins = `[${label}](${link})`; res = { text: text.slice(0, start) + ins + text.slice(end), start: start + 1, end: start + 1 + label.length }; }
  else res = toggleWrap(text, start, end, mark);
  el.textContent = res.text;
  const node = el.firstChild; if (node) { const nr = document.createRange(); nr.setStart(node, Math.min(res.start, res.text.length)); nr.setEnd(node, Math.min(res.end, res.text.length)); sel.removeAllRanges(); sel.addRange(nr); }
  onChange(res.text);
}

function Editable({ text, onChange, onKey, onPaste, className, placeholder, readOnly, onFocus, onBlur, label }: { text: string; onChange(t: string): void; onKey?(e: React.KeyboardEvent<HTMLDivElement>): void; onPaste?(e: React.ClipboardEvent): void; className?: string; placeholder?: string; readOnly?: boolean; onFocus?(): void; onBlur?(): void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [focused, setFocused] = useState(false);
  useLayoutEffect(() => { if (ref.current && document.activeElement !== ref.current && ref.current.textContent !== text) ref.current.textContent = text; }, [text]);
  const showFmt = !focused && hasInline(text);
  return (
    <div className="editwrap">
      {showFmt && <div className={'editable fmtview ' + (className ?? '')} aria-hidden="true" onMouseDown={(e) => { if ((e.target as HTMLElement).tagName === 'A') return; e.preventDefault(); ref.current?.focus(); }}><InlineView nodes={parseInline(text)} /></div>}
    <div ref={ref} className={'editable ' + (showFmt ? 'fmthidden ' : '') + (className ?? '')} contentEditable={!readOnly} suppressContentEditableWarning role="textbox" aria-label={label} aria-multiline="true" data-placeholder={placeholder} spellCheck
      onFocus={() => { setFocused(true); onFocus?.(); }}
      onBlur={() => { setFocused(false); onBlur?.(); }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={(e) => { composing.current = false; onChange((e.target as HTMLElement).textContent ?? ''); }}
      onInput={(e) => { if (!composing.current) onChange((e.target as HTMLElement).textContent ?? ''); }}
      onKeyDown={(e) => {
        if (composing.current || (e.nativeEvent as any).isComposing) return;
        const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
        if (mod && !readOnly && (k === 'b' || k === 'i' || k === 'e' || (k === 'x' && e.shiftKey))) { e.preventDefault(); wrapSelection(e.currentTarget, k === 'b' ? '**' : k === 'i' ? '*' : k === 'e' ? '`' : '~~', onChange); return; }
        if (mod && k === 'k' && !readOnly) { e.preventDefault(); e.stopPropagation(); const el = e.currentTarget; const u = prompt('Địa chỉ liên kết (https://…)'); if (u && /^(https?:\/\/|mailto:)/.test(u)) wrapSelection(el, '', onChange, u); return; }
        onKey?.(e);
      }}
      onPaste={onPaste} />
    </div>
  );
}

/** Đặt nội dung do người khác sửa mà giữ con trỏ của mình (ánh xạ qua tiền tố/hậu tố chung). */
function setRemoteText(el: HTMLElement, next: string) {
  const prev = el.textContent ?? '';
  const sel = getSelection();
  let caret = -1;
  if (document.activeElement === el && sel && sel.rangeCount) { const r = sel.getRangeAt(0); const pre = document.createRange(); pre.selectNodeContents(el); pre.setEnd(r.endContainer, r.endOffset); caret = pre.toString().length; }
  let p = 0; while (p < prev.length && p < next.length && prev[p] === next[p]) p++;
  let s = 0; while (s < prev.length - p && s < next.length - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++;
  el.textContent = next;
  if (caret < 0) return;
  const mapped = caret <= p ? caret : caret >= prev.length - s ? next.length - (prev.length - caret) : next.length - s;
  const node = el.firstChild; if (!node) return;
  const r = document.createRange(); r.setStart(node, Math.min(mapped, node.textContent?.length ?? 0)); r.collapse(true);
  sel!.removeAllRanges(); sel!.addRange(r);
}

function caretAtStart() { const s = getSelection(); return !!s && s.anchorOffset === 0 && s.isCollapsed; }

function BlockView({ b, prev, index, blocks, page, editable, highlight, focused, selected, onSelect, onFocus, onPasteFiles, onAnnotate }: { b: Block; prev?: Block; index: number; blocks: Block[]; page: Item; editable: boolean; highlight: boolean; focused: boolean; selected: boolean; onSelect(shift: boolean): void; onFocus(): void; onPasteFiles(f: File[], after: string | null): Promise<void>; onAnnotate(id: string): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const [slash, setSlash] = useState<string | null>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [hover, setHover] = useState(false);
  const timer = useRef<any>();
  const save = (text: string) => {
    clearTimeout(timer.current);
    if (text.startsWith('/')) { setSlash(text.slice(1)); setSlashIdx(0); } else setSlash(null);
    // Markdown nhanh
    const md = text.match(/^(#{1,3}|[-*]|1\.|\[\]|>)\s$/);
    if (md && b.type === 'paragraph') {
      const map: Record<string, BlockType> = { '#': 'heading1', '##': 'heading2', '###': 'heading3', '-': 'bullet', '*': 'bullet', '1.': 'numbered', '[]': 'todo', '>': 'quote' };
      run(() => P.updateBlock(rt.app, b.id, { type: map[md[1]], text: '' }));
      setTimeout(() => focusBlockEl(b.id), 0);
      return;
    }
    ce?.local(b.id, text);
    // Đang cùng sửa: chỉ một thiết bị (người ghi) lưu xuống kho, tránh ghi đè các bản trung gian
    if (ce && !ce.isWriter(b.id)) return;
    timer.current = setTimeout(() => run(() => P.updateBlock(rt.app, b.id, { text })), 250);
  };
  const flush = () => { clearTimeout(timer.current); const el = document.querySelector(`#b-${b.id} [contenteditable]`) as HTMLElement | null; if (el && el.textContent !== b.text && !el.textContent?.startsWith('/') && (!ce || ce.isWriter(b.id) || !ce.active(b.id).length)) run(() => P.updateBlock(rt.app, b.id, { text: el.textContent ?? '' })); };
  useEffect(() => () => clearTimeout(timer.current), []);
  // F11 — cùng sửa từng ký tự: vào phiên khi bắt đầu sửa khối, nhận thay đổi của người khác ngay khi gõ
  const ce = editable ? rt.presence.coedit : undefined;
  const joinCoedit = () => {
    if (!ce || ce.sessions.has(b.id)) return;
    const el = document.querySelector(`#b-${b.id} [contenteditable]`) as HTMLElement | null;
    ce.join(b.id, el?.textContent ?? b.text);
    ce.subscribe(b.id, (text) => {
      const el = document.querySelector(`#b-${b.id} [contenteditable]`) as HTMLElement | null;
      if (!el || el.textContent === text) return;
      setRemoteText(el, text);
      if (ce.isWriter(b.id)) { clearTimeout(timer.current); timer.current = setTimeout(() => run(() => P.updateBlock(rt.app, b.id, { text })), 250); }
    });
  };
  const leaveCoedit = () => { if (!ce?.sessions.has(b.id)) return; const others = ce.active(b.id).length; flush(); if (!others) ce.leave(b.id); else setTimeout(() => { if (document.activeElement?.closest(`#b-${b.id}`)) return; flush(); ce.leave(b.id); }, 1500); };
  useEffect(() => () => { if (ce?.sessions.has(b.id)) ce.leave(b.id); }, [ce, b.id]);
  const options = slash !== null ? SLASH.filter((s) => (s.label + ' ' + s.keys).toLowerCase().includes(slash.toLowerCase()) || s.keys.includes(slash.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase())) : [];
  const applySlash = (t: BlockType) => {
    setSlash(null);
    const el = document.querySelector(`#b-${b.id} [contenteditable]`) as HTMLElement | null; if (el) el.textContent = '';
    if (t === 'image') { const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.onchange = () => onPasteFiles([...(inp.files ?? [])], b.id); inp.click(); run(() => P.updateBlock(rt.app, b.id, { text: '' })); return; }
    if (t === 'childPage') { const c = run(() => createItem(rt.app, { itemType: 'page', title: 'Trang con', parentId: page.id })); if (c) run(() => P.updateBlock(rt.app, b.id, { type: 'childPage', text: '', props: { refId: c.id, refKind: 'item' } })); return; }
    if (t === 'embed' || t === 'synced') { const q = prompt(t === 'embed' ? 'Tên board, map hoặc cơ sở dữ liệu cần nhúng' : 'Nhập đoạn văn cần đồng bộ (một phần nội dung khối nguồn)'); if (!q) return;
      if (t === 'embed') { const it = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['board', 'map', 'database', 'page'].includes(i.itemType) && i.title.toLowerCase().includes(q.toLowerCase()))[0]; if (it) run(() => P.updateBlock(rt.app, b.id, { type: 'embed', text: '', props: { refId: it.id, refKind: 'item' } })); }
      else { const src = rt.store.list('block', (x) => x.workspaceId === rt.workspaceId && x.id !== b.id && x.text.toLowerCase().includes(q.toLowerCase()))[0]; if (src) run(() => P.updateBlock(rt.app, b.id, { type: 'synced', text: '', props: { syncedFrom: src.id } })); }
      return; }
    if (t === 'table') { run(() => P.updateBlock(rt.app, b.id, { type: 'table', text: '', props: { rows: [['Cột 1', 'Cột 2', 'Cột 3'], ['', '', ''], ['', '', '']] } })); return; }
    run(() => P.updateBlock(rt.app, b.id, { type: t, text: '' }));
    setTimeout(() => focusBlockEl(b.id), 0);
  };
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (slash !== null && options.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIdx((slashIdx + 1) % options.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIdx((slashIdx - 1 + options.length) % options.length); return; }
      if (e.key === 'Enter') { e.preventDefault(); applySlash(options[slashIdx].type); return; }
      if (e.key === 'Escape') { setSlash(null); return; }
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); flush(); run(() => P.nudgeBlock(rt.app, b.id, e.key === 'ArrowUp' ? -1 : 1)); setTimeout(() => focusBlockEl(b.id), 0); return; }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      const s = getSelection(); const off = s?.anchorOffset ?? el.textContent!.length;
      const full = el.textContent ?? ''; const before = full.slice(0, off), after = full.slice(off);
      el.textContent = before;
      const keep: BlockType = ['bullet', 'numbered', 'todo'].includes(b.type) && full.trim() ? b.type : 'paragraph';
      const nb = run(() => rt.store.tx('split', () => { P.updateBlock(rt.app, b.id, { text: before }); return P.insertBlock(rt.app, page.id, { afterId: b.id, type: keep, text: after }); }));
      if (nb) setTimeout(() => focusBlockEl(nb.id, false), 0);
      return;
    }
    if (e.key === 'Backspace' && caretAtStart() && el.textContent === '' ) {
      e.preventDefault();
      if (b.type !== 'paragraph') { run(() => P.updateBlock(rt.app, b.id, { type: 'paragraph' })); return; }
      if (prev) { run(() => P.deleteBlocks(rt.app, [b.id])); setTimeout(() => focusBlockEl(prev.id), 0); }
      return;
    }
    if (e.key === 'ArrowUp' && caretAtStart() && prev) { e.preventDefault(); focusBlockEl(prev.id); }
    if (e.key === 'ArrowDown' && blocks[index + 1] && getSelection()?.anchorOffset === (el.textContent?.length ?? 0)) { e.preventDefault(); focusBlockEl(blocks[index + 1].id, false); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'd') { e.preventDefault(); flush(); run(() => P.duplicateBlocks(rt.app, [b.id])); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && b.type === 'todo') { e.preventDefault(); run(() => P.updateBlock(rt.app, b.id, { props: { checked: !b.props.checked } })); }
  };
  const onPaste = async (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (files.length) { e.preventDefault(); await onPasteFiles(files, b.id); return; }
    const html = e.clipboardData.getData('text/html');
    const text = html ? P.sanitizeHtmlToText(html) : e.clipboardData.getData('text/plain');
    if (text.includes('\n')) { e.preventDefault(); flush(); run(() => P.pasteText(rt.app, page.id, b.id, text, true)); }
    else if (html) { e.preventDefault(); document.execCommand('insertText', false, text); }
  };
  const comments = rt.store.list('comment', (c) => c.anchor.blockId === b.id && !c.resolved && c.threadId === c.id).length;
  const numbered = b.type === 'numbered' ? (() => { let n = 1; for (let i = index - 1; i >= 0 && blocks[i].type === 'numbered'; i--) n++; return n; })() : 0;
  const placeholder = index === 0 && blocks.length === 1 ? 'Gõ nội dung, hoặc "/" để chọn loại khối' : b.type.startsWith('heading') ? 'Tiêu đề' : '';
  const textEl = (cls = '') => <Editable label={`Khối ${index + 1}`} text={b.text} onChange={save} onKey={onKey} onPaste={onPaste} className={cls} placeholder={placeholder} readOnly={!editable} onFocus={() => { joinCoedit(); onFocus(); }} onBlur={leaveCoedit} />;
  let body: React.ReactNode;
  switch (b.type) {
    case 'heading1': body = <h1 className="blkh">{textEl()}</h1>; break;
    case 'heading2': body = <h2 className="blkh">{textEl()}</h2>; break;
    case 'heading3': body = <h3 className="blkh">{textEl()}</h3>; break;
    case 'bullet': body = <div className="row top"><span className="bullet">•</span>{textEl('fill')}</div>; break;
    case 'numbered': body = <div className="row top"><span className="bullet">{numbered}.</span>{textEl('fill')}</div>; break;
    case 'todo': body = <div className="check"><input type="checkbox" aria-label="Hoàn thành" checked={!!b.props.checked} disabled={!editable} onChange={() => run(() => P.updateBlock(rt.app, b.id, { props: { checked: !b.props.checked } }))} />{textEl('fill ' + (b.props.checked ? 'done' : ''))}
      {editable && b.text && !b.props.refId && <button className="btn ghost tinybtn hoveronly" onClick={() => run(() => taskFromSource(rt.app, { kind: 'block', id: b.id }), 'Đã tạo công việc có liên kết nguồn')}>→ Việc</button>}
      {b.props.refId && <TaskChip id={b.props.refId} />}</div>; break;
    case 'quote': body = <blockquote>{textEl()}</blockquote>; break;
    case 'callout': body = <div className="hint">💡 {textEl('fill')}</div>; break;
    case 'toggle': body = <details open={!b.props.collapsed} onToggle={(e) => editable && (e.target as HTMLDetailsElement).open === !!b.props.collapsed && run(() => P.updateBlock(rt.app, b.id, { props: { collapsed: !(e.target as HTMLDetailsElement).open } }))}><summary>{textEl('inline')}</summary><textarea className="field" style={{ width: '100%' }} defaultValue={b.props.caption ?? ''} readOnly={!editable} placeholder="Nội dung ẩn" onBlur={(e) => run(() => P.updateBlock(rt.app, b.id, { props: { caption: e.target.value } }))} /></details>; break;
    case 'divider': body = <hr />; break;
    case 'toc': body = <nav className="outline"><h3>Mục lục</h3>{P.toc(rt.app, page.id).map((t) => <div key={t.id} style={{ paddingLeft: (t.level - 1) * 14 }}><a href={'#b-' + t.id} onClick={(e) => { e.preventDefault(); document.getElementById('b-' + t.id)?.scrollIntoView({ behavior: 'smooth' }); }}>{t.text}</a></div>)}</nav>; break;
    case 'code': body = <pre className="code"><textarea aria-label="Code" className="codearea" defaultValue={b.text} readOnly={!editable} spellCheck={false} onFocus={onFocus} onBlur={(e) => e.target.value !== b.text && run(() => P.updateBlock(rt.app, b.id, { text: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); } }} rows={Math.max(2, b.text.split('\n').length)} /></pre>; break;
    case 'math': body = <div className="math">∑ {textEl('mono')}</div>; break;
    case 'table': body = <TableBlock b={b} editable={editable} />; break;
    case 'link': body = <div className="card row"><span className="symbol"><Icon c="↗" /></span><div className="fill">{textEl()}{b.props.url && <a href={b.props.url} target="_blank" rel="noopener noreferrer" className="tiny">{b.props.url}</a>}</div>{editable && <button className="btn ghost" onClick={() => { const u = prompt('URL', b.props.url ?? b.text); if (u && /^https?:\/\//.test(u)) run(() => P.updateBlock(rt.app, b.id, { props: { url: u } })); }}>Sửa URL</button>}</div>; break;
    case 'image': body = <ImageBlock b={b} editable={editable} onAnnotate={onAnnotate} />; break;
    case 'file': case 'pdf': case 'audio': case 'video': body = <FileBlock b={b} />; break;
    case 'childPage': { const it = rt.store.get(b.props.refId, 'item'); body = <a className="live row" href={it ? itemHref(it.id) : undefined}><Icon c="▧" />{it?.title ?? 'Trang con đã bị xóa'}</a>; break; }
    case 'embed': body = <EmbedBlock b={b} />; break;
    case 'synced': { const src = rt.store.get(b.props.syncedFrom, 'block'); body = <div className="synced"><small className="blue">⟳ Khối đồng bộ từ {src ? rt.store.get(src.pageId, 'item')?.title : '(nguồn đã xóa)'}</small><p className="block">{src?.text ?? ''}</p></div>; break; }
    case 'ref': body = <RefBlock b={b} />; break;
    default: body = <p className="block">{textEl()}</p>;
  }
  const links = P.wikiLinks(b.text);
  const editors = usePeers(page.id).filter((p) => p.blockId === b.id);
  return (
    <div id={'b-' + b.id} role="listitem" className={'blk ' + (selected ? 'sel ' : '') + (highlight ? 'hit ' : '') + (focused ? 'flash ' : '') + (b.props.column !== undefined ? 'col' + b.props.column : '')}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { const id = e.dataTransfer.getData('text/taki-block'); if (id && id !== b.id) { e.preventDefault(); e.stopPropagation(); run(() => P.moveBlocks(rt.app, [id], b.id)); } }}>
      {editable && (
        <div className={'handle ' + (hover || selected ? 'show' : '')}>
          <button className="btn ghost square tinybtn" aria-label="Chọn khối" draggable onDragStart={(e) => e.dataTransfer.setData('text/taki-block', b.id)} onClick={(e) => onSelect(e.shiftKey)} title="Kéo để di chuyển · Shift+click để chọn nhiều · Alt+↑/↓ để di chuyển bằng bàn phím">⋮⋮</button>
          <button className="btn ghost square tinybtn" aria-label="Bình luận khối" onClick={() => { const q = getSelection()?.toString(); const body = prompt(q ? `Bình luận về "${q}"` : 'Bình luận cho khối này'); if (body) run(() => P.addComment(rt.app, page.id, body, { blockId: b.id, quote: q || undefined }), 'Đã thêm bình luận'); }}>✎{comments ? <sup>{comments}</sup> : null}</button>
        </div>
      )}
      {editors.length > 0 && <span className="peerflag" style={{ background: editors[0].color }} title={editors.map((e) => e.name).join(', ') + ' đang sửa'}>{editors.map((e) => e.name).join(', ')} đang sửa</span>}
      {body}
      {links.length > 0 && <div className="row wrap" style={{ gap: 6 }}>{links.map((l, i) => { const t = P.resolveWiki(rt.app, l.title, l.id); return t ? <a key={i} className="chip blue" href={itemHref(t.id)}>↗ {l.title}</a> : <button key={i} className="chip" onClick={() => { const c = run(() => createItem(rt.app, { itemType: 'page', title: l.title, parentId: page.parentId })); if (c) go(itemHref(c.id)); }}>＋ Tạo "{l.title}"</button>; })}</div>}
      {slash !== null && options.length > 0 && (
        <div className="menu pop slashmenu" role="listbox" aria-label="Lệnh khối">
          {options.map((o, i) => <button key={o.type} role="option" aria-selected={i === slashIdx} className={'menuitem ' + (i === slashIdx ? 'on' : '')} onMouseDown={(e) => { e.preventDefault(); applySlash(o.type); }}><span className="slashicon">{o.icon}</span>{o.label}</button>)}
        </div>
      )}
    </div>
  );
}

function TaskChip({ id }: { id: string }) {
  const { rt } = useRt();
  const r = readReference(rt.app, id);
  if (r.state !== 'ok') return <span className="chip">🔒 Không có quyền xem</span>;
  return <span className="chip blue">{TASK_STATUS_LABEL[(r.entity as any).status as TaskStatus]}</span>;
}

function RefBlock({ b }: { b: Block }) {
  const { rt } = useRt();
  const run = useCmd();
  const r = readReference(rt.app, b.props.refId);
  if (r.state === 'forbidden') return <div className="live muted">🔒 Nội dung được tham chiếu nằm ngoài quyền của bạn</div>;
  if (r.state === 'missing') return <div className="live muted">⚠ Đối tượng tham chiếu đã bị xóa</div>;
  const e: any = (r as any).entity;
  if (e.kind === 'task') {
    const assignee = rt.store.list('member', (m) => m.userId === e.assigneeId)[0];
    const places = referencesTo(rt.app, e.id).length;
    return (
      <div className="live row" aria-label="Thẻ việc sống">
        <input type="checkbox" aria-label="Hoàn thành" checked={e.status === 'done'} onChange={() => run(() => setTaskStatus(rt.app, e.id, e.status === 'done' ? 'todo' : 'done'))} />
        <div className="fill"><strong className={e.status === 'done' ? 'done' : ''}>{e.title}</strong><div className="tiny">{assignee?.name.replace(' (demo)', '') ?? 'Chưa giao'} · {e.due ? 'Hạn ' + fmtDate(e.due) : 'Không hạn'} · Thẻ sống, hiện ở {places} nơi</div></div>
        <select className="field" aria-label="Trạng thái" value={e.status} onChange={(ev) => run(() => setTaskStatus(rt.app, e.id, ev.target.value as TaskStatus))}>{Object.entries(TASK_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {e.source && <a className="btn ghost" href={itemHref(e.source.id)}>Nguồn</a>}
      </div>
    );
  }
  return <a className="live row" href={itemHref(e.id)}><Icon c={ICON[e.itemType] ?? '↗'} />{e.title ?? e.label}</a>;
}

function EmbedBlock({ b }: { b: Block }) {
  const { rt } = useRt();
  const r = readReference(rt.app, b.props.refId);
  if (r.state !== 'ok') return <div className="live muted">🔒 Nội dung nhúng không khả dụng với quyền hiện tại</div>;
  const it: Item = (r as any).entity;
  const count = it.itemType === 'board' ? rt.store.list('boardObject', (o) => o.boardId === it.id).length + ' đối tượng' : it.itemType === 'map' ? rt.store.list('mapNode', (n) => n.mapId === it.id).length + ' node' : it.itemType === 'database' ? rt.store.list('item', (x) => x.databaseId === it.id && x.itemType === 'record').length + ' bản ghi' : '';
  return <a className="card row embed" href={itemHref(it.id)}><span className="symbol big"><Icon c={ICON[it.itemType]} /></span><div><strong>{it.title}</strong><div className="tiny">Nhúng sống · {count}</div></div><span className="right btn soft">Mở ↗</span></a>;
}

function TableBlock({ b, editable }: { b: Block; editable: boolean }) {
  const { rt } = useRt();
  const run = useCmd();
  const rows = b.props.rows ?? [['']];
  const merges = b.props.merges ?? [];
  const [sel, setSel] = useState<{ r0: number; c0: number; r1: number; c1: number } | null>(null);
  const save = (t: { rows: string[][]; merges: typeof merges }) => run(() => P.updateBlock(rt.app, b.id, { props: { rows: t.rows, merges: t.merges } }));
  const set = (r: number, c: number, v: string) => { const n = rows.map((x) => [...x]); n[r][c] = v; save({ rows: n, merges }); };
  const area = sel ? normalizeRect(merges, sel) : null;
  const inSel = (r: number, c: number) => !!area && r >= area.r0 && r <= area.r1 && c >= area.c0 && c <= area.c1;
  const pick = (r: number, c: number, shift: boolean) => setSel((x) => (shift && x ? { ...x, r1: r, c1: c } : { r0: r, c0: c, r1: r, c1: c }));
  const at = area ?? { r0: rows.length - 1, c0: rows[0].length - 1, r1: rows.length - 1, c1: rows[0].length - 1 };
  const anchorSel = sel ? cellRole(merges, sel.r0, sel.c0) : null;
  return (
    <div className="tablewrap" data-testid="table-block"><table><tbody>
      {rows.map((row, ri) => <tr key={ri}>{row.map((cell, ci) => {
        const role = cellRole(merges, ri, ci);
        if (role.kind === 'hidden') return null;
        const Tag = ri === 0 ? 'th' : 'td';
        return <Tag key={ci} rowSpan={role.kind === 'anchor' ? role.rs : undefined} colSpan={role.kind === 'anchor' ? role.cs : undefined} className={inSel(ri, ci) ? 'cellsel' : undefined}
          onMouseDown={(e) => { if (editable && e.shiftKey) { e.preventDefault(); pick(ri, ci, true); } }}>
          <input className="cellinput" aria-label={`Ô ${ri + 1},${ci + 1}`} defaultValue={cell} key={cell} readOnly={!editable} onFocus={(e) => { if (!(e.nativeEvent as any).shiftKey) pick(ri, ci, false); }} onBlur={(e) => e.target.value !== cell && set(ri, ci, e.target.value)} />
        </Tag>;
      })}</tr>)}
    </tbody></table>
    {editable && <div className="row wrap" style={{ padding: 6 }}>
      <button className="btn ghost tinybtn" onClick={() => save(insertRow(rows, merges, at.r1 + 1))}>＋ Hàng</button>
      <button className="btn ghost tinybtn" onClick={() => save(insertCol(rows, merges, at.c1 + 1))}>＋ Cột</button>
      {area && <>
        <button className="btn ghost tinybtn" disabled={area.r0 === area.r1 && area.c0 === area.c1} onClick={() => { try { save(mergeCells(rows, merges, area)); setSel({ r0: area.r0, c0: area.c0, r1: area.r0, c1: area.c0 }); } catch (e: any) { alert(e.message); } }}>⊞ Gộp ô</button>
        {anchorSel?.kind === 'anchor' && <button className="btn ghost tinybtn" onClick={() => save({ rows, merges: splitCell(merges, sel!.r0, sel!.c0) })}>⊟ Tách ô</button>}
        <button className="btn ghost tinybtn" disabled={rows.length <= 1} onClick={() => { save(deleteRow(rows, merges, area.r0)); setSel(null); }}>－ Hàng</button>
        <button className="btn ghost tinybtn" disabled={rows[0].length <= 1} onClick={() => { save(deleteCol(rows, merges, area.c0)); setSel(null); }}>－ Cột</button>
        <small className="muted">Shift+bấm để chọn nhiều ô</small>
      </>}
    </div>}
    </div>
  );
}

export function ImageBlock({ b, editable, onAnnotate }: { b: Block; editable: boolean; onAnnotate(id: string): void }) {
  const { rt } = useRt();
  const run = useCmd();
  const a = rt.store.get(b.props.assetId, 'asset');
  const url = useAssetUrl(a?.id);
  const [ocr, setOcr] = useState(false);
  if (!a) return <div className="hint warn">⚠ Ảnh không còn trong thư viện. <a href="#/trash">Kiểm tra thùng rác</a> hoặc phục hồi phiên bản trước.</div>;
  return (
    <figure className="imgblock">
      <div className="imgwrap">
        {url ? <AnnotatedImage src={url} asset={a} /> : <div className="skeleton" style={{ height: 160 }} aria-label="Đang tải ảnh" />}
        <div className="imgtools row">
          {editable && <button className="btn tinybtn" onClick={() => onAnnotate(a.id)}>✎ Chú thích</button>}
          <button className="btn tinybtn" onClick={() => setOcr(!ocr)}>OCR · {({ none: 'Không', queued: 'Đang chờ', processing: 'Đang xử lý', done: 'Có kết quả', failed: 'Lỗi' } as any)[a.ocrStatus]}</button>
        </div>
      </div>
      <figcaption><input className="caption cellinput" aria-label="Chú thích ảnh" defaultValue={b.props.caption ?? a.caption} readOnly={!editable} placeholder="Thêm chú thích" onBlur={(e) => run(() => P.updateBlock(rt.app, b.id, { props: { caption: e.target.value } }))} /></figcaption>
      {ocr && <OcrPanel assetId={a.id} pageId={b.pageId} afterId={b.id} />}
    </figure>
  );
}

export function AnnotatedImage({ src, asset, onClickRegion }: { src: string; asset: { annotations: any[]; width?: number; height?: number; crop?: any; rotate?: number; altText: string; name: string }; onClickRegion?: () => void }) {
  const w = asset.width ?? 800, h = asset.height ?? 500;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="annot" role="img" aria-label={asset.altText || asset.name} onClick={onClickRegion} style={{ transform: asset.rotate ? `rotate(${asset.rotate}deg)` : undefined }}>
      <image href={src} x={0} y={0} width={w} height={h} />
      <AnnotationShapes shapes={asset.annotations} />
    </svg>
  );
}

export function AnnotationShapes({ shapes }: { shapes: any[] }) {
  return (
    <>
      <defs><marker id="arrowhead" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#dd3c58" /></marker></defs>
      {shapes.map((s, i) => {
        switch (s.t) {
          case 'arrow': return <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.color} strokeWidth={4} markerEnd="url(#arrowhead)" />;
          case 'rect': return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} fill="none" stroke={s.color} strokeWidth={3} rx={4} />;
          case 'highlight': return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} fill="#ffe14d66" />;
          case 'blur': return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} fill="#9aa8c0" opacity={0.92} />;
          case 'redact': return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} fill="#101a30" />;
          case 'step': return <g key={i}><circle cx={s.x} cy={s.y} r={16} fill="#fff" stroke="#dd3c58" strokeWidth={3} /><text x={s.x} y={s.y + 6} textAnchor="middle" fontSize={17} fontWeight={700} fill="#be1935">{s.n}</text></g>;
          case 'text': return <text key={i} x={s.x} y={s.y} fontSize={22} fontWeight={700} fill={s.color}>{s.text}</text>;
          case 'pen': return <polyline key={i} points={s.points.map((p: any) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={s.color} strokeWidth={4} strokeLinecap="round" />;
        }
        return null;
      })}
    </>
  );
}

export function OcrPanel({ assetId, pageId, afterId }: { assetId: string; pageId?: string; afterId?: string }) {
  const { rt } = useRt();
  const run = useCmd();
  const a = rt.store.get(assetId, 'asset')!;
  const [text, setText] = useState(ocrText(a));
  useEffect(() => setText(ocrText(a)), [a.ocrStatus, a.ocrWords.length]);
  return (
    <div className="card stack" style={{ marginTop: 8 }}>
      {a.ocrStatus === 'failed' && <div className="hint error">OCR lỗi. Ảnh gốc vẫn được giữ. Thử lại hoặc nhập nội dung thủ công.</div>}
      {(a.ocrStatus === 'queued' || a.ocrStatus === 'processing') && <div className="hint">OCR {a.ocrStatus === 'queued' ? 'đang chờ trong hàng đợi' : 'đang xử lý'} (Việt + Anh)…</div>}
      <textarea className="field" rows={4} aria-label="Văn bản OCR" value={text} onChange={(e) => setText(e.target.value)} placeholder="Chưa có văn bản nhận diện" />
      <div className="row wrap">
        <button className="btn" onClick={() => run(() => { rt.store.patch(assetId, { ocrTextEdited: text } as any); }, 'Đã lưu bản sửa OCR')}>Lưu bản sửa</button>
        <button className="btn" onClick={() => { navigator.clipboard?.writeText(text); }}>Copy</button>
        {pageId && <button className="btn" onClick={() => run(() => P.insertBlock(rt.app, pageId, { afterId, text }), 'Đã tạo khối văn bản')}>Tạo khối văn bản</button>}
        <button className="btn ghost" onClick={() => run(() => rt.store.patch(assetId, { ocrStatus: 'queued' } as any), 'Đã đưa vào hàng đợi OCR')}>Thử lại</button>
        <small className="muted">Chữ OCR được đánh chỉ mục riêng, không lẫn với nội dung soạn.</small>
      </div>
    </div>
  );
}

function FileBlock({ b }: { b: Block }) {
  const { rt } = useRt();
  const a = rt.store.get(b.props.assetId, 'asset');
  const url = useAssetUrl(a?.id);
  if (!a) return <div className="hint warn">⚠ Tệp không còn.</div>;
  return (
    <div className="card">
      <div className="row"><span className="symbol"><Icon c="▤" /></span><div className="fill"><strong>{a.name}</strong><div className="tiny">{a.mime} · {(a.size / 1024).toFixed(1)} KB · {({ local: 'Trên máy', pending: 'Đang tải lên', uploaded: 'Đã tải lên', failed: 'Tải lỗi — thử lại' } as any)[a.uploadState]}</div></div>{url && <a className="btn" href={url} download={a.name}>Tải về</a>}</div>
      {url && b.type === 'pdf' && <iframe title={a.name} src={url} style={{ width: '100%', height: 420, border: 0, marginTop: 8 }} sandbox="" />}
      {url && b.type === 'audio' && <audio controls src={url} style={{ width: '100%', marginTop: 8 }} />}
      {url && b.type === 'video' && <video controls src={url} style={{ width: '100%', marginTop: 8 }} />}
    </div>
  );
}

// ---------- Bảng bên ----------
function CommentsPanel({ page }: { page: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const [body, setBody] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const roots = rt.store.list('comment', (c) => c.itemId === page.id && c.threadId === c.id && (showResolved || !c.resolved)).sort((a, b) => a.createdAt - b.createdAt);
  const name = (u: string) => rt.store.list('member', (m) => m.userId === u)[0]?.name.replace(' (demo)', '') ?? u;
  return (
    <div className="stack">
      <label className="row"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Hiện luồng đã giải quyết</label>
      {roots.map((c) => {
        const replies = rt.store.list('comment', (r) => r.threadId === c.id && r.id !== c.id).sort((a, b) => a.createdAt - b.createdAt);
        const blk = c.anchor.blockId ? rt.store.get(c.anchor.blockId, 'block') : undefined;
        return (
          <div key={c.id} className="card stack">
            {c.orphaned ? <div className="hint warn">Đoạn gốc đã bị sửa hoặc xóa — luồng thảo luận được giữ lại.</div> : c.anchor.quote ? <a className="tiny" href={'#b-' + c.anchor.blockId} onClick={(e) => { e.preventDefault(); document.getElementById('b-' + c.anchor.blockId)?.scrollIntoView({ block: 'center' }); }}>“{c.anchor.quote}”</a> : blk ? <small className="muted">Khối: {blk.text.slice(0, 50)}</small> : null}
            {[c, ...replies].map((r) => <div key={r.id}><strong>{name(r.authorId)}</strong> <small>{new Date(r.createdAt).toLocaleString('vi-VN')}</small><p>{r.body}</p>
              {r.suggestion && <div className="stack"><div className="diff add">{r.suggestion.newText}</div>{r.suggestion.status === 'open' ? <div className="row"><button className="btn primary" onClick={() => run(() => P.decideSuggestion(rt.app, r.id, true))}>Chấp nhận</button><button className="btn" onClick={() => run(() => P.decideSuggestion(rt.app, r.id, false))}>Từ chối</button></div> : <small>{r.suggestion.status === 'accepted' ? 'Đã chấp nhận' : 'Đã từ chối'}</small>}</div>}</div>)}
            <div className="row"><input className="field fill" placeholder="Trả lời… (@ để nhắc)" onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLInputElement).value) { run(() => P.addComment(rt.app, page.id, (e.target as HTMLInputElement).value, c.anchor, { threadId: c.id })); (e.target as HTMLInputElement).value = ''; } }} />
              <button className="btn" onClick={() => run(() => P.resolveThread(rt.app, c.id, !c.resolved))}>{c.resolved ? 'Mở lại' : 'Giải quyết'}</button></div>
          </div>
        );
      })}
      {!roots.length && <p className="muted">Chưa có bình luận. Chọn đoạn văn rồi bấm ✎ cạnh khối để bình luận theo đoạn.</p>}
      <textarea className="field" placeholder="Bình luận chung cho trang… (@Tên để nhắc)" value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="row"><button className="btn primary" disabled={!body.trim()} onClick={() => { run(() => P.addComment(rt.app, page.id, body)); setBody(''); }}>Gửi</button>
        <button className="btn" onClick={() => { const id = window.__takiCaptureTarget?.afterBlockId; const blk = id && rt.store.get(id, 'block'); if (!blk) return; const t = prompt('Đề xuất nội dung mới cho khối đang chọn', blk.text); if (t !== null) run(() => P.addComment(rt.app, page.id, 'Đề xuất chỉnh sửa', { blockId: blk.id }, { suggestion: { blockId: blk.id, newText: t } })); }}>Đề xuất sửa khối đang chọn</button></div>
    </div>
  );
}

function HistoryPanel({ page }: { page: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const vs = P.versionsOf(rt.app, page.id);
  const [sel, setSel] = useState<string | null>(vs[0]?.id ?? null);
  const v = sel ? rt.store.get(sel, 'version') : undefined;
  const diff = v ? P.diffBlocks(v.snapshot.blocks, blocksOf(rt.app, page.id)) : [];
  const name = (u: string) => rt.store.list('member', (m) => m.userId === u)[0]?.name.replace(' (demo)', '') ?? u;
  return (
    <div className="stack">
      <button className="btn" onClick={() => run(() => P.snapshotPage(rt.app, page.id, 'Lưu thủ công'), 'Đã tạo phiên bản')}>＋ Tạo phiên bản bây giờ</button>
      <div className="list">{vs.map((x) => <button key={x.id} className={'listrow btn-reset ' + (sel === x.id ? 'active' : '')} onClick={() => setSel(x.id)}><div className="listcopy"><strong>v{x.number} · {x.label}</strong><small>{name(x.authorId)} · {new Date(x.createdAt).toLocaleString('vi-VN')}</small></div>{x.vkind === 'published' && <span className="chip green">Ban hành</span>}{x.readonly && <span className="chip">Chỉ đọc</span>}</button>)}</div>
      {!vs.length && <p className="muted">Chưa có phiên bản. Phiên bản được tạo khi gửi duyệt, phục hồi hoặc lưu thủ công.</p>}
      {v && <>
        <h3>So với hiện tại</h3>
        {diff.filter((d) => d.type !== 'same').map((d, i) => <div key={i} className={'diff ' + (d.type === 'add' ? 'add' : d.type === 'del' ? 'del' : '')}>{d.type === 'mod' ? <><span className="del diff">{d.old}</span><span className="add diff">{d.text}</span></> : d.text || '(khối trống)'}</div>)}
        {!diff.some((d) => d.type !== 'same') && <p className="muted">Không có khác biệt.</p>}
        <button className="btn primary" onClick={() => { const r = run(() => P.restoreVersion(rt.app, v.id)); if (r?.missingAssets.length) alert(`${r.missingAssets.length} tệp trong phiên bản này không còn. Kiểm tra thùng rác hoặc gói sao lưu.`); }}>Phục hồi (tạo phiên bản mới)</button>
      </>}
    </div>
  );
}

function LinksPanel({ page }: { page: Item }) {
  const { rt } = useRt();
  const bl = P.backlinks(rt.app, page.id);
  const sim = similarItems(rt.app, page.id);
  const outgoing = blocksOf(rt.app, page.id).flatMap((b) => P.wikiLinks(b.text)).map((l) => ({ l, t: P.resolveWiki(rt.app, l.title, l.id) }));
  return (
    <div className="stack">
      <h3>Liên kết đến trang này ({bl.length})</h3>
      {bl.map((x, i) => <a key={i} className="listrow" href={itemHref(x.blockId ?? x.item.id)}><Icon c={ICON[x.item.itemType]} /><div className="listcopy"><strong>{x.item.title}</strong><small>{x.via}</small></div></a>)}
      {!bl.length && <p className="muted">Chưa có. Gõ [[{page.title}]] ở trang khác để liên kết.</p>}
      <h3>Trang này liên kết tới</h3>
      {outgoing.map((o, i) => o.t ? <a key={i} className="listrow" href={itemHref(o.t.id)}>↗ {o.l.title}</a> : <div key={i} className="listrow muted">⚠ {o.l.title} (chưa có trang)</div>)}
      <h3>Trang tương tự / có thể trùng nội dung</h3>
      {sim.map((s) => <a key={s.item.id} className="listrow" href={itemHref(s.item.id)}><div className="listcopy"><strong>{s.item.title}</strong><small>Độ giống {(s.score * 100).toFixed(0)}%</small></div></a>)}
      {!sim.length && <p className="muted">Không có gợi ý.</p>}
      <h3>Thẻ và rà soát</h3>
      <TagEditor page={page} />
    </div>
  );
}

function TagEditor({ page }: { page: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  return (
    <div className="stack">
      <input className="field" defaultValue={page.tags.join(', ')} aria-label="Thẻ" placeholder="sop, onboarding" onBlur={(e) => run(() => rt.store.patch(page.id, { tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) } as any))} />
      <label><span className="label">Hạn rà soát</span><input type="date" className="field" defaultValue={page.reviewDue ? new Date(page.reviewDue).toISOString().slice(0, 10) : ''} onChange={(e) => run(() => rt.store.patch(page.id, { reviewDue: e.target.value ? Date.parse(e.target.value) : undefined } as any))} /></label>
    </div>
  );
}

function ApprovalPanel({ page }: { page: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId && m.active && m.userId !== rt.userId && m.role !== 'guest');
  const [rev, setRev] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [days, setDays] = useState(90);
  const pending = rt.store.list('approval', (a) => a.itemId === page.id && a.status === 'pending')[0];
  const history = rt.store.list('approval', (a) => a.itemId === page.id).sort((a, b) => b.createdAt - a.createdAt);
  const v = pending ? rt.store.get(pending.versionId, 'version') : undefined;
  const isReviewer = pending && (pending.reviewerIds.includes(rt.userId) || rt.app.isAdmin);
  const name = (u: string) => rt.store.list('member', (m) => m.userId === u)[0]?.name.replace(' (demo)', '') ?? u;
  return (
    <div className="stack">
      <div className="row"><span className={'chip ' + STATUS[page.docStatus ?? 'draft'][1]}>{STATUS[page.docStatus ?? 'draft'][0]}</span><small>Nháp → Chờ duyệt → Đã ban hành → Lưu trữ</small></div>
      {page.publishedVersionId && <a className="hint ok" href="#" onClick={(e) => e.preventDefault()}>Bản ban hành: v{rt.store.get(page.publishedVersionId, 'version')?.number} · {fmtDate(rt.store.get(page.publishedVersionId, 'version')?.publishedAt)} · duyệt bởi {name(rt.store.get(page.publishedVersionId, 'version')?.approvedBy ?? '')}</a>}
      {pending && v ? (
        <>
          <div className="hint warn">Đang chờ duyệt v{v.number} — người duyệt: {pending.reviewerIds.map(name).join(', ')}</div>
          {draftChangedSinceSubmit(rt.app, pending.id) && <div className="hint">Bản nháp đã thay đổi sau khi gửi. Người duyệt đang xem đúng snapshot đã gửi; muốn xét thay đổi mới hãy gửi lại.</div>}
          <details><summary>Xem snapshot đã gửi (chỉ đọc)</summary><div className="card">{v.snapshot.blocks.map((b) => <p key={b.id} className="block">{b.text}</p>)}</div></details>
          {pending.notes.map((n, i) => <div key={i}><strong>{name(n.by)}</strong>: {n.text}</div>)}
          <input className="field" placeholder="Nhận xét hoặc lý do trả về" value={reason} onChange={(e) => setReason(e.target.value)} />
          {isReviewer ? (
            <div className="row wrap">
              <label className="row">Rà soát sau <input type="number" className="field" style={{ width: 70 }} value={days} onChange={(e) => setDays(+e.target.value)} /> ngày</label>
              <button className="btn primary" onClick={() => run(() => approveAndPublish(rt.app, pending.id, days), 'Đã ban hành')}>Duyệt và ban hành</button>
              <button className="btn" onClick={() => { run(() => returnToDraft(rt.app, pending.id, reason)); setReason(''); }}>Trả về nháp</button>
            </div>
          ) : <button className="btn" disabled={!reason} onClick={() => { run(() => approvalNote(rt.app, pending.id, reason)); setReason(''); }}>Gửi nhận xét</button>}
          <button className="btn ghost" onClick={() => run(() => submitApproval(rt.app, page.id, pending.reviewerIds), 'Đã gửi lại phiên bản mới')}>Gửi lại phiên bản hiện tại</button>
        </>
      ) : (
        <>
          <span className="label">Chọn người duyệt</span>
          {members.map((m) => <label key={m.id} className="row"><input type="checkbox" checked={rev.includes(m.userId)} onChange={(e) => setRev(e.target.checked ? [...rev, m.userId] : rev.filter((x) => x !== m.userId))} />{m.name}</label>)}
          <button className="btn primary" disabled={!rev.length} onClick={() => run(() => submitApproval(rt.app, page.id, rev, reason), 'Đã gửi duyệt — snapshot chỉ đọc đã được tạo')}>Gửi duyệt</button>
        </>
      )}
      <h3>Lịch sử duyệt</h3>
      {history.map((a) => <div key={a.id} className="listrow"><div className="listcopy"><strong>v{rt.store.get(a.versionId, 'version')?.number} · {({ pending: 'Chờ duyệt', approved: 'Đã ban hành', returned: 'Trả về', superseded: 'Đã thay bằng bản mới' } as any)[a.status]}</strong><small>{a.reason ?? ''} {a.decidedBy ? '· ' + name(a.decidedBy) : ''}</small></div></div>)}
    </div>
  );
}

function AiPanel({ page }: { page: Item }) {
  const { rt, toast } = useRt();
  const run = useCmd();
  const st = aiStatus(rt.app);
  const [draft, setDraft] = useState<null | { title: string; text?: string; blocks?: { type: any; text: string }[]; sources: { blockId?: string; quote: string }[] }>(null);
  const [sug, setSug] = useState<TaskSuggestion[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  if (!st.enabled) return <div className="hint warn">AI đã tắt trong workspace. Quản trị viên bật lại trong Cài đặt.</div>;
  const svc = serviceAvailable(rt.app) && rt.online;
  const viaService = async (label: string, body: Record<string, unknown>, asBlocks = false) => {
    setBusy(label);
    const r = await callAi({ ...body, text: body.text ?? pageText(rt.app, page.id) });
    setBusy('');
    if (r.status !== 'ok' && r.status !== 'insufficient') { toast({ text: r.status === 'refused' ? 'Mô hình từ chối yêu cầu này.' : r.message ?? 'Lỗi AI', kind: 'error' }); return; }
    const d = r.draft ?? '';
    setDraft(asBlocks ? { title: label + ' · ' + r.model, blocks: d.split('\n').filter((l) => l.trim()).map((l) => ({ type: /^- \[ \]/.test(l) ? 'todo' : 'paragraph', text: l.replace(/^- \[ \]\s*/, '') })), sources: [] } : { title: label + ' · ' + r.model, text: d, sources: [] });
  };
  return (
    <div className="stack">
      <div className="hint"><span>Nơi xử lý: {svc ? st.where : 'Xử lý trên máy (mô hình quy tắc local)'}. AI chỉ ghi sau khi bạn duyệt.{busy && ` Đang chạy: ${busy}…`}</span></div>
      {svc && (
        <div className="row wrap">
          <button className="btn soft" disabled={!!busy} onClick={() => viaService('Tóm tắt', { task: 'summarize' })}>✦ Tóm tắt</button>
          <button className="btn soft" disabled={!!busy} onClick={() => viaService('Viết lại', { task: 'rewrite' })}>✦ Viết lại</button>
          <button className="btn soft" disabled={!!busy} onClick={() => viaService('Dịch sang tiếng Anh', { task: 'translate', targetLang: 'tiếng Anh' })}>✦ Dịch (EN)</button>
          <button className="btn soft" disabled={!!busy} onClick={() => viaService('Checklist', { task: 'checklist' }, true)}>✦ Checklist</button>
          <button className="btn soft" disabled={!!busy} onClick={async () => { setBusy('Trích việc'); const r = await serviceTasks(rt.app, page.id); setBusy(''); if (Array.isArray(r)) { setSug(r); setChosen([]); } else toast({ text: r.message ?? 'Lỗi AI', kind: 'error' }); }}>✦ Trích việc</button>
          <button className="btn soft" disabled={!!busy} onClick={async () => { const img = blocksOf(rt.app, page.id).find((b) => b.type === 'image'); const blob = img && (await rt.blobs.get(img.props.assetId!)); if (!blob) { toast({ text: 'Trang chưa có ảnh', kind: 'warn' }); return; } let s = ''; for (const c of blob.bytes) s += String.fromCharCode(c); await viaService('Hướng dẫn từ ảnh', { task: 'image_steps', text: '-', image: { mediaType: blob.mime, base64: btoa(s) } }); }}>✦ Hướng dẫn từ ảnh</button>
        </div>
      )}
      {svc && <small className="muted">Bộ nút dưới đây chạy mô hình quy tắc trên máy (không gửi dữ liệu ra ngoài):</small>}
      <div className="row wrap">
        <button className="btn" onClick={() => { const r = run(() => summarize(rt.app, page.id)); if (r) setDraft({ title: 'Tóm tắt', text: r.draft, sources: r.sources }); }}>Tóm tắt</button>
        <button className="btn" onClick={() => { const r = run(() => makeChecklist(rt.app, page.id)); if (r) setDraft({ title: 'Checklist', blocks: r.draft, sources: r.sources }); }}>Tạo checklist</button>
        <button className="btn" onClick={() => { const r = run(() => suggestTasksFromMeeting(rt.app, page.id)); if (r) { setSug(r); setChosen([]); } }}>Trích việc từ biên bản</button>
        <button className="btn" onClick={() => { const t = run(() => suggestTags(rt.app, page.id)); if (t) setDraft({ title: 'Gợi ý thẻ', text: t.join(', '), sources: [] }); }}>Gợi ý thẻ</button>
        <button className="btn" onClick={() => { const md = run(() => draftMapFromPage(rt.app, page.id)); if (md !== undefined) setDraft({ title: 'Sơ đồ nháp (Markdown → Mind Map)', text: md, sources: [] }); }}>Chuyển thành sơ đồ nháp</button>
        <a className="btn" href="#/ask">Hỏi đáp kho tri thức</a>
      </div>
      {draft && (
        <div className="card stack">
          <h3>Bản nháp: {draft.title}</h3>
          {draft.text !== undefined && <pre className="diff add" style={{ whiteSpace: 'pre-wrap' }}>{draft.text}</pre>}
          {draft.blocks?.map((b, i) => <div key={i} className="diff add">☐ {b.text}</div>)}
          {draft.sources.length > 0 && <details><summary>Nguồn ({draft.sources.length})</summary>{draft.sources.map((s, i) => <a key={i} className="tiny" style={{ display: 'block' }} href={'#b-' + s.blockId} onClick={(e) => { e.preventDefault(); document.getElementById('b-' + s.blockId)?.scrollIntoView({ block: 'center' }); }}>[{i + 1}] {s.quote}</a>)}</details>}
          <div className="row">
            <button className="btn primary" onClick={() => {
              if (draft.title === 'Gợi ý thẻ') run(() => rt.store.patch(page.id, { tags: [...new Set([...page.tags, ...draft.text!.split(', ')])] } as any), 'Đã thêm thẻ');
              else if (draft.title.startsWith('Sơ đồ')) { const m = run(() => { const m = createItem(rt.app, { itemType: 'map', title: page.title + ' (sơ đồ)', parentId: page.parentId }); importOutline(rt.app, m.id, rootOf(rt.app, m.id).id, parseMarkdownOutline(draft.text!)); return m; }); if (m) go(itemHref(m.id)); }
              else run(() => applyDraftBlocks(rt.app, page.id, draft.blocks ?? [{ type: 'callout', text: draft.text! }]), 'Đã chèn vào cuối trang');
              setDraft(null);
            }}>Duyệt và áp dụng</button>
            <button className="btn" onClick={() => setDraft(null)}>Bỏ</button>
          </div>
        </div>
      )}
      {sug && (
        <div className="card stack">
          <h3>Đề xuất việc ({sug.length})</h3>
          {sug.map((s) => <label key={s.key} className="check"><input type="checkbox" checked={chosen.includes(s.key)} onChange={(e) => setChosen(e.target.checked ? [...chosen, s.key] : chosen.filter((x) => x !== s.key))} />
            <div><strong>{s.title}</strong><div className="tiny">Phụ trách: {s.assigneeId ? rt.store.list('member', (m) => m.userId === s.assigneeId)[0]?.name + ` (bằng chứng: "${s.evidence.assignee}")` : 'để trống — không có bằng chứng'} · Hạn: {s.due ? fmtDate(s.due) + ` ("${s.evidence.due}")` : 'để trống'}</div><div className="tiny muted">Nguồn: “{s.source.quote}”</div></div></label>)}
          <div className="row"><button className="btn primary" disabled={!chosen.length} onClick={() => { run(() => applyTaskSuggestions(rt.app, sug, chosen), `Đã tạo ${chosen.length} việc có liên kết nguồn`); setSug(null); }}>Tạo {chosen.length} việc đã chọn</button><button className="btn" onClick={() => setSug(null)}>Bỏ</button></div>
        </div>
      )}
    </div>
  );
}

export const _unused = useMemo;
