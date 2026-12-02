import { NoteApp, ValidationError, PermissionError } from './app';
import type { Asset, Block, BlockType, Comment, ID, InboxItem, Item, Version } from './types';
import { between, fold, uid } from './util';
import { stripInline } from './inline';
import { blocksOf } from './workspace';
import { canRead, canEdit } from './permissions';

export function insertBlock(app: NoteApp, pageId: ID, opts: { afterId?: ID | null; type?: BlockType; text?: string; props?: Block['props']; parentBlockId?: ID | null; id?: ID }): Block {
  app.require(pageId, 'edit', 'sửa trang');
  const blocks = blocksOf(app, pageId);
  let order: number;
  if (opts.afterId === null) order = between(undefined, blocks[0]?.order);
  else if (opts.afterId) { const i = blocks.findIndex((b) => b.id === opts.afterId); if (i < 0) throw new ValidationError('Khối neo không còn'); order = between(blocks[i].order, blocks[i + 1]?.order); }
  else order = between(blocks[blocks.length - 1]?.order, undefined);
  return app.store.create('block', app.workspaceId, { id: opts.id, pageId, parentBlockId: opts.parentBlockId ?? null, order, type: opts.type ?? 'paragraph', text: opts.text ?? '', props: opts.props ?? {} });
}

export function updateBlock(app: NoteApp, id: ID, patch: Partial<Pick<Block, 'text' | 'type' | 'props'>>) {
  const b = app.store.get(id, 'block');
  if (!b) throw new ValidationError('Khối đã bị xóa');
  app.require(b.pageId, 'edit', 'sửa trang');
  const next: Partial<Block> = { ...patch };
  if (patch.type && patch.type !== b.type) {
    // Giữ định dạng hợp lệ khi chuyển loại
    if (patch.type !== 'todo' && b.props.checked !== undefined) next.props = { ...b.props, ...(patch.props ?? {}), checked: undefined };
    if (patch.type === 'divider') next.text = '';
  }
  if (patch.props) next.props = { ...b.props, ...patch.props };
  const res = app.store.patch<'block'>(id, next);
  markOrphans(app, b.pageId);
  return res;
}

export function deleteBlocks(app: NoteApp, ids: ID[]) {
  app.store.tx('deleteBlocks', () => {
    for (const id of ids) {
      const b = app.store.get(id, 'block');
      if (!b) continue;
      app.require(b.pageId, 'edit', 'xóa khối');
      for (const c of app.store.list('block', (c) => c.parentBlockId === id)) app.store.destroy(c.id);
      app.store.destroy(id);
    }
    const b0 = ids.map((i) => app.store.getRaw(i) as Block | undefined).find(Boolean);
    if (b0) markOrphans(app, b0.pageId);
  });
}

export function moveBlocks(app: NoteApp, ids: ID[], afterId: ID | null, pageId?: ID) {
  const first = app.store.get(ids[0], 'block');
  if (!first) return;
  const target = pageId ?? first.pageId;
  app.require(first.pageId, 'edit', 'di chuyển khối');
  app.require(target, 'edit', 'di chuyển khối');
  app.store.tx('moveBlocks', () => {
    const rest = blocksOf(app, target).filter((b) => !ids.includes(b.id));
    let prev = afterId === null ? undefined : rest.find((b) => b.id === afterId)?.order;
    const nextIdx = afterId === null ? 0 : rest.findIndex((b) => b.id === afterId) + 1;
    const next = rest[nextIdx]?.order;
    for (const id of ids) {
      const o = between(prev, next);
      app.store.patch<'block'>(id, { order: o, pageId: target });
      prev = o;
    }
  });
}

/** Di chuyển bằng bàn phím: lên/xuống một vị trí. */
export function nudgeBlock(app: NoteApp, id: ID, dir: -1 | 1) {
  const b = app.store.get(id, 'block');
  if (!b) return;
  const bl = blocksOf(app, b.pageId);
  const i = bl.findIndex((x) => x.id === id);
  if (dir === -1 && i > 0) moveBlocks(app, [id], i - 2 >= 0 ? bl[i - 2].id : null);
  if (dir === 1 && i < bl.length - 1) moveBlocks(app, [id], bl[i + 1].id);
}

export function duplicateBlocks(app: NoteApp, ids: ID[]) {
  return app.store.tx('dupBlocks', () => {
    let after = ids[ids.length - 1];
    const out: Block[] = [];
    for (const id of ids) {
      const b = app.store.get(id, 'block')!;
      const n = insertBlock(app, b.pageId, { afterId: after, type: b.type, text: b.text, props: { ...b.props } });
      after = n.id; out.push(n);
    }
    return out;
  });
}

/** Dán: làm sạch HTML về text + nhận Markdown cơ bản. */
export function parseMarkdownToBlocks(md: string): { type: BlockType; text: string; props?: Block['props'] }[] {
  const out: { type: BlockType; text: string; props?: Block['props'] }[] = [];
  const lines = md.replace(/\r/g, '').split('\n');
  let code: string[] | null = null; let lang = '';
  for (const line of lines) {
    if (code) {
      if (line.startsWith('```')) { out.push({ type: 'code', text: code.join('\n'), props: { lang } }); code = null; } else code.push(line);
      continue;
    }
    if (line.startsWith('```')) { code = []; lang = line.slice(3).trim(); continue; }
    if (!line.trim()) continue;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,3})\s+(.*)/))) out.push({ type: (['heading1', 'heading2', 'heading3'] as const)[m[1].length - 1], text: m[2] });
    else if ((m = line.match(/^\s*[-*]\s+\[( |x)\]\s+(.*)/i))) out.push({ type: 'todo', text: m[2], props: { checked: m[1].toLowerCase() === 'x' } });
    else if ((m = line.match(/^\s*[-*+]\s+(.*)/))) out.push({ type: 'bullet', text: m[1] });
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) out.push({ type: 'numbered', text: m[1] });
    else if ((m = line.match(/^>\s?(.*)/))) out.push({ type: 'quote', text: m[1] });
    else if (/^(-{3,}|\*{3,})$/.test(line.trim())) out.push({ type: 'divider', text: '' });
    else out.push({ type: 'paragraph', text: line });
  }
  if (code) out.push({ type: 'code', text: code.join('\n'), props: { lang } });
  return out;
}

export function sanitizeHtmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<h1[^>]*>/gi, '# ').replace(/<h2[^>]*>/gi, '## ').replace(/<h3[^>]*>/gi, '### ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function pasteText(app: NoteApp, pageId: ID, afterId: ID | null, text: string, asMarkdown = true): Block[] {
  return app.store.tx('paste', () => {
    let after = afterId;
    const out: Block[] = [];
    const parts: { type: BlockType; text: string; props?: Block['props'] }[] = asMarkdown ? parseMarkdownToBlocks(text) : text.split('\n').filter(Boolean).map((t) => ({ type: 'paragraph' as BlockType, text: t }));
    for (const p of parts) { const b = insertBlock(app, pageId, { afterId: after, type: p.type, text: p.text, props: p.props }); after = b.id; out.push(b); }
    return out;
  });
}

export function toc(app: NoteApp, pageId: ID) {
  return blocksOf(app, pageId).filter((b) => b.type.startsWith('heading')).map((b) => ({ id: b.id, text: b.text, level: Number(b.type.slice(-1)) }));
}

export function wordCount(app: NoteApp, pageId: ID) {
  const text = blocksOf(app, pageId).map((b) => stripInline(b.text)).join(' ');
  return { words: text.split(/\s+/).filter(Boolean).length, chars: text.length };
}

export function findInPage(app: NoteApp, pageId: ID, q: string) {
  const fq = fold(q);
  if (!fq) return [];
  const out: { blockId: ID; index: number }[] = [];
  for (const b of blocksOf(app, pageId)) {
    const ft = fold(b.text);
    let i = ft.indexOf(fq);
    while (i >= 0) { out.push({ blockId: b.id, index: i }); i = ft.indexOf(fq, i + fq.length); }
  }
  return out;
}

export function replaceInPage(app: NoteApp, pageId: ID, q: string, rep: string) {
  let n = 0;
  app.store.tx('replace', () => {
    for (const b of blocksOf(app, pageId)) {
      if (!b.text.includes(q)) continue;
      const parts = b.text.split(q); n += parts.length - 1;
      updateBlock(app, b.id, { text: parts.join(rep) });
    }
  });
  return n;
}

// ---------- Wiki link / backlink ----------
const WIKI = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
export function wikiLinks(text: string) { return [...text.matchAll(WIKI)].map((m) => ({ title: m[1], id: m[2] })); }

export function resolveWiki(app: NoteApp, title: string, id?: string) {
  if (id) return app.store.get(id, 'item');
  const f = fold(title);
  return app.store.list('item', (i) => i.workspaceId === app.workspaceId && fold(i.title) === f && i.itemType !== 'record')[0];
}

export function backlinks(app: NoteApp, itemId: ID): { item: Item; blockId?: ID; via: string }[] {
  const target = app.store.get(itemId, 'item');
  if (!target) return [];
  const ft = fold(target.title);
  const out: { item: Item; blockId?: ID; via: string }[] = [];
  const seen = new Set<string>();
  for (const b of app.store.list('block', (b) => b.workspaceId === app.workspaceId && b.pageId !== itemId)) {
    const hit = wikiLinks(b.text).some((l) => l.id === itemId || (!l.id && fold(l.title) === ft)) || b.props.refId === itemId;
    if (!hit) continue;
    const page = app.store.get(b.pageId, 'item');
    if (!page || !canRead(app.store, app.userId, page.id) || seen.has(page.id + b.id)) continue;
    seen.add(page.id + b.id);
    out.push({ item: page, blockId: b.id, via: 'Trang' });
  }
  for (const o of app.store.list('boardObject', (o) => o.refId === itemId)) {
    const board = app.store.get(o.boardId, 'item');
    if (board && canRead(app.store, app.userId, board.id)) out.push({ item: board, via: 'Freeform' });
  }
  for (const n of app.store.list('mapNode', (n) => n.refId === itemId)) {
    const map = app.store.get(n.mapId, 'item');
    if (map && canRead(app.store, app.userId, map.id)) out.push({ item: map, via: 'Mind Map' });
  }
  return out;
}

// ---------- Ảnh chụp: chèn đúng vị trí, có dự phòng Inbox ----------
export interface CaptureTarget { workspaceId: ID; pageId?: ID; afterBlockId?: ID | null; boardId?: ID; mapNodeId?: ID; recordId?: ID }

/**
 * Chèn chuỗi ảnh vừa chụp vào đích đã ghi trước khi chụp.
 * - Đích hợp lệ: chèn theo thứ tự sau khối neo.
 * - Khối neo mất nhưng trang còn: chèn cuối trang và báo vị trí thay thế.
 * - Trang đóng/xóa/mất quyền: đưa vào Inbox của workspace.
 */
export function insertCapturedAssets(app: NoteApp, target: CaptureTarget, assetIds: ID[]): { placed: 'target' | 'fallback-end' | 'inbox'; blockIds: ID[]; inboxId?: ID; message: string } {
  const assets = assetIds.map((id) => app.store.get(id, 'asset')).filter(Boolean) as Asset[];
  if (!assets.length) throw new ValidationError('Không có ảnh để chèn');
  const ordered = [...assets].sort((a, b) => (a.capture?.seq ?? 0) - (b.capture?.seq ?? 0));
  const toInbox = (reason: string) => app.store.tx('captureInbox', () => {
    const inbox = app.store.create('inbox', app.workspaceId, { type: 'image', text: `${ordered.length} ảnh chụp`, assetIds: ordered.map((a) => a.id), tags: ['ảnh chụp'], ownerId: app.userId, reason });
    for (const a of ordered) app.store.patch<'asset'>(a.id, { ownerItemId: null });
    return { placed: 'inbox' as const, blockIds: [], inboxId: inbox.id, message: `Đích không khả dụng (${reason}). Ảnh đã được lưu trong Inbox.` };
  });

  if (target.boardId) {
    const board = app.store.get(target.boardId, 'item');
    if (!board || !canEdit(app.store, app.userId, board.id)) return toInbox('board không còn hoặc mất quyền');
    return app.store.tx('captureBoard', () => {
      let x = 0;
      const ids: ID[] = [];
      for (const a of ordered) {
        app.store.patch<'asset'>(a.id, { ownerItemId: board.id });
        const w = Math.min(480, a.width ?? 320); const h = a.width ? (w * (a.height ?? 240)) / a.width : 240;
        ids.push(app.store.create('boardObject', app.workspaceId, { boardId: board.id, type: 'image', x, y: 0, w, h, z: Date.now(), text: a.caption, color: '#fff', assetId: a.id }).id);
        x += w + 24;
      }
      return { placed: 'target' as const, blockIds: ids, message: `Đã chèn ${ids.length} ảnh vào board` };
    });
  }
  const pageId = target.pageId ?? target.recordId;
  if (target.mapNodeId) {
    const node = app.store.get(target.mapNodeId, 'mapNode');
    if (!node || !canEdit(app.store, app.userId, node.mapId)) return toInbox('node không còn hoặc mất quyền');
    app.store.tx('captureNode', () => { app.store.patch<'mapNode'>(node.id, { assetId: ordered[0].id }); for (const a of ordered) app.store.patch<'asset'>(a.id, { ownerItemId: node.mapId }); });
    return { placed: 'target', blockIds: [], message: 'Đã gắn ảnh vào node' };
  }
  if (!pageId) return toInbox('không có đích');
  const page = app.store.get(pageId, 'item');
  if (!page || page.trashedAt || !canEdit(app.store, app.userId, pageId) || page.workspaceId !== target.workspaceId) return toInbox('trang đã đóng, bị xóa hoặc thu hồi quyền');

  return app.store.tx('insertCapturedAssets', () => {
    let after: ID | null | undefined = target.afterBlockId;
    let placed: 'target' | 'fallback-end' = 'target';
    if (after && !app.store.get(after, 'block')) { after = undefined; placed = 'fallback-end'; }
    const ids: ID[] = [];
    for (const a of ordered) {
      app.store.patch<'asset'>(a.id, { ownerItemId: pageId });
      const b = insertBlock(app, pageId, { afterId: after, type: 'image', props: { assetId: a.id, caption: a.caption } });
      ids.push(b.id); after = b.id;
    }
    return { placed, blockIds: ids, message: placed === 'target' ? `Đã chèn ${ids.length} ảnh tại vị trí đang viết` : `Đoạn đích đã thay đổi. ${ids.length} ảnh được chèn ở cuối trang.` };
  });
}

// ---------- Bình luận & đề xuất ----------
export function addComment(app: NoteApp, itemId: ID, body: string, anchor: Comment['anchor'] = {}, opts: { threadId?: ID; suggestion?: { blockId: ID; newText: string } } = {}): Comment {
  app.require(itemId, 'comment', 'bình luận');
  if (!body.trim() && !opts.suggestion) throw new ValidationError('Bình luận trống');
  const mentions = [...body.matchAll(/@([\p{L}\d_.-]+)/gu)].map((m) => m[1]);
  const members = app.store.list('member', (m) => m.workspaceId === app.workspaceId && m.active);
  const mentionIds = members.filter((m) => mentions.some((x) => fold(m.name).replace(/\s+/g, '').startsWith(fold(x)))).map((m) => m.userId);
  return app.store.tx('comment', () => {
    const id = uid('com');
    const c = app.store.create('comment', app.workspaceId, { id, itemId, threadId: opts.threadId ?? id, anchor, body, authorId: app.userId, resolved: false, mentions: mentionIds, suggestion: opts.suggestion ? { ...opts.suggestion, status: 'open' } : undefined });
    const item = app.store.get(itemId, 'item')!;
    for (const u of mentionIds) if (canRead(app.store, u, itemId)) app.notify(u, 'mention', `${app.member?.name} nhắc bạn trong "${item.title}"`, itemId, 'mention:' + c.id + ':' + u);
    if (opts.threadId) {
      const root = app.store.get(opts.threadId, 'comment');
      if (root && root.authorId !== app.userId) app.notify(root.authorId, 'reply', `${app.member?.name} trả lời bình luận của bạn`, itemId, 'reply:' + c.id);
    }
    return c;
  });
}

export function resolveThread(app: NoteApp, threadId: ID, resolved: boolean) {
  const root = app.store.get(threadId, 'comment');
  if (!root) return;
  app.require(root.itemId, 'comment', 'giải quyết bình luận');
  app.store.tx('resolve', () => { for (const c of app.store.list('comment', (c) => c.threadId === threadId)) app.store.patch<'comment'>(c.id, { resolved }); });
}

export function decideSuggestion(app: NoteApp, commentId: ID, accept: boolean) {
  const c = app.store.get(commentId, 'comment');
  if (!c?.suggestion) throw new ValidationError('Không có đề xuất');
  app.require(c.itemId, 'edit', 'duyệt đề xuất');
  app.store.tx('suggestion', () => {
    if (accept) {
      const b = app.store.get(c.suggestion!.blockId, 'block');
      if (!b) throw new ValidationError('Đoạn gốc đã bị xóa, không áp dụng được đề xuất');
      updateBlock(app, b.id, { text: c.suggestion!.newText });
    }
    app.store.patch<'comment'>(c.id, { suggestion: { ...c.suggestion!, status: accept ? 'accepted' : 'rejected' }, resolved: true });
  });
}

/** Đánh dấu bình luận mất mốc khi khối bị xóa hoặc đoạn trích không còn. */
export function markOrphans(app: NoteApp, pageId: ID) {
  for (const c of app.store.list('comment', (c) => c.itemId === pageId && !!c.anchor.blockId)) {
    const b = app.store.get(c.anchor.blockId!, 'block');
    const orphan = !b || (!!c.anchor.quote && !b.text.includes(c.anchor.quote));
    if (!!c.orphaned !== orphan) app.store.patch<'comment'>(c.id, { orphaned: orphan });
  }
}

// ---------- Phiên bản ----------
export function snapshotPage(app: NoteApp, itemId: ID, label: string, vkind: Version['vkind'] = 'auto', readonly = false): Version {
  const item = app.require(itemId, 'view', 'tạo phiên bản');
  const blocks = blocksOf(app, itemId);
  const number = app.store.list('version', (v) => v.itemId === itemId).length + 1;
  return app.store.create('version', app.workspaceId, { itemId, number, label, vkind, snapshot: structuredClone({ item, blocks }), authorId: app.userId, readonly });
}

export function versionsOf(app: NoteApp, itemId: ID) {
  app.require(itemId, 'view', 'xem lịch sử');
  return app.store.list('version', (v) => v.itemId === itemId).sort((a, b) => b.number - a.number);
}

export function diffBlocks(a: Block[], b: Block[]) {
  const out: { type: 'add' | 'del' | 'same' | 'mod'; text: string; old?: string }[] = [];
  const bm = new Map(b.map((x) => [x.id, x]));
  const am = new Map(a.map((x) => [x.id, x]));
  for (const x of a) {
    const y = bm.get(x.id);
    if (!y) out.push({ type: 'del', text: x.text });
    else if (y.text !== x.text || y.type !== x.type) out.push({ type: 'mod', text: y.text, old: x.text });
    else out.push({ type: 'same', text: x.text });
  }
  for (const y of b) if (!am.has(y.id)) out.push({ type: 'add', text: y.text });
  return out;
}

/** Phục hồi tạo phiên bản mới (không xóa lịch sử). */
export function restoreVersion(app: NoteApp, versionId: ID) {
  const v = app.store.get(versionId, 'version');
  if (!v) throw new ValidationError('Không tìm thấy phiên bản');
  app.require(v.itemId, 'edit', 'phục hồi phiên bản');
  return app.store.tx('restoreVersion', () => {
    snapshotPage(app, v.itemId, 'Trước khi phục hồi v' + v.number, 'auto');
    for (const b of blocksOf(app, v.itemId)) app.store.destroy(b.id);
    const missing: string[] = [];
    for (const b of v.snapshot.blocks) {
      if (b.props.assetId && !app.store.get(b.props.assetId, 'asset')) missing.push(b.props.assetId);
      const { id, rev, createdAt, updatedAt, createdBy, kind, workspaceId, ...rest } = b;
      app.store.create('block', app.workspaceId, { ...rest, pageId: v.itemId });
    }
    app.store.patch<'item'>(v.itemId, { title: v.snapshot.item.title, docStatus: v.itemId && app.store.get(v.itemId, 'item')?.docStatus === 'published' ? 'draft' : app.store.get(v.itemId, 'item')?.docStatus });
    snapshotPage(app, v.itemId, 'Phục hồi từ v' + v.number, 'restore');
    return { missingAssets: missing };
  });
}

// ---------- Mẫu ----------
export const BUILTIN_TEMPLATES: { key: string; title: string; icon: string; blocks: { type: BlockType; text: string }[] }[] = [
  { key: 'meeting', title: 'Ghi chú họp', icon: '🗓️', blocks: [
    { type: 'heading2', text: 'Thông tin' }, { type: 'paragraph', text: 'Thời gian: ' }, { type: 'paragraph', text: 'Thành phần: ' },
    { type: 'heading2', text: 'Nội dung' }, { type: 'bullet', text: '' },
    { type: 'heading2', text: 'Quyết định' }, { type: 'bullet', text: '' },
    { type: 'heading2', text: 'Việc tiếp theo' }, { type: 'todo', text: '' }] },
  { key: 'sop', title: 'SOP', icon: '📘', blocks: [
    { type: 'heading2', text: 'Mục đích' }, { type: 'paragraph', text: '' }, { type: 'heading2', text: 'Phạm vi' }, { type: 'paragraph', text: '' },
    { type: 'heading2', text: 'Các bước' }, { type: 'numbered', text: '' }, { type: 'heading2', text: 'Kiểm tra' }, { type: 'todo', text: '' }] },
  { key: 'lesson', title: 'Giáo án', icon: '🎓', blocks: [{ type: 'heading2', text: 'Mục tiêu bài học' }, { type: 'bullet', text: '' }, { type: 'heading2', text: 'Hoạt động' }, { type: 'numbered', text: '' }, { type: 'heading2', text: 'Đánh giá' }, { type: 'paragraph', text: '' }] },
  { key: 'journal', title: 'Nhật ký', icon: '📓', blocks: [{ type: 'heading2', text: 'Hôm nay' }, { type: 'paragraph', text: '' }, { type: 'heading2', text: 'Bài học' }, { type: 'bullet', text: '' }] },
  { key: 'report', title: 'Báo cáo', icon: '📊', blocks: [{ type: 'heading2', text: 'Tóm tắt' }, { type: 'paragraph', text: '' }, { type: 'heading2', text: 'Số liệu' }, { type: 'table', text: '' }, { type: 'heading2', text: 'Đề xuất' }, { type: 'bullet', text: '' }] },
  { key: 'brief', title: 'Brief', icon: '🧾', blocks: [{ type: 'heading2', text: 'Bối cảnh' }, { type: 'paragraph', text: '' }, { type: 'heading2', text: 'Mục tiêu' }, { type: 'bullet', text: '' }, { type: 'heading2', text: 'Đầu ra' }, { type: 'todo', text: '' }] },
  { key: 'checklist', title: 'Checklist', icon: '✅', blocks: [{ type: 'todo', text: '' }, { type: 'todo', text: '' }, { type: 'todo', text: '' }] },
];

export function createFromTemplate(app: NoteApp, key: string, parentId: ID | null, title?: string, id?: ID): Item {
  const custom = app.store.get(key, 'item');
  return app.store.tx('fromTemplate', () => {
    if (custom?.isTemplate) {
      const { createItem } = require_workspace();
      const p = createItem(app, { id, itemType: custom.itemType, title: title ?? custom.title.replace(/^Mẫu:\s*/, ''), parentId, extra: { templateKind: custom.id } });
      for (const b of blocksOf(app, p.id)) app.store.destroy(b.id);
      for (const b of blocksOf(app, custom.id)) insertBlock(app, p.id, { type: b.type, text: b.text, props: { ...b.props } });
      return p;
    }
    const t = BUILTIN_TEMPLATES.find((t) => t.key === key);
    if (!t) throw new ValidationError('Không có mẫu ' + key);
    const { createItem } = require_workspace();
    const p = createItem(app, { id, itemType: 'page', title: title ?? t.title, parentId, icon: t.icon, extra: { templateKind: key, ...(key === 'meeting' ? { meeting: { date: app.store.now(), attendees: [app.userId] } } : {}) } });
    for (const b of blocksOf(app, p.id)) app.store.destroy(b.id);
    for (const b of t.blocks) insertBlock(app, p.id, { type: b.type, text: b.text });
    return p;
  });
}
import * as wsmod from './workspace';
function require_workspace() { return wsmod; }

export function saveAsTemplate(app: NoteApp, pageId: ID) {
  const p = app.require(pageId, 'view', 'lưu mẫu');
  return app.store.tx('saveTemplate', () => {
    const t = app.store.create('item', app.workspaceId, { itemType: p.itemType, title: 'Mẫu: ' + p.title, parentId: null, order: 0, visibility: 'workspace', pinnedBy: [], favoriteBy: [], tags: ['mẫu'], ownerId: app.userId, isTemplate: true, icon: p.icon });
    for (const b of blocksOf(app, pageId)) insertBlock(app, t.id, { type: b.type, text: b.text, props: { ...b.props } });
    return t;
  });
}

// ---------- Inbox ----------
export function quickCapture(app: NoteApp, opts: { type: InboxItem['type']; text: string; assetIds?: ID[]; tags?: string[] }) {
  app.requireMember();
  return app.store.create('inbox', app.workspaceId, { type: opts.type, text: opts.text, assetIds: opts.assetIds ?? [], tags: opts.tags ?? [], ownerId: app.userId });
}

export function inboxList(app: NoteApp) {
  return app.store.list('inbox', (i) => i.workspaceId === app.workspaceId && i.ownerId === app.userId).sort((a, b) => b.createdAt - a.createdAt);
}

export function moveInboxToPage(app: NoteApp, inboxId: ID, pageId: ID) {
  const it = app.store.get(inboxId, 'inbox');
  if (!it || it.ownerId !== app.userId) throw new PermissionError();
  const page = app.require(pageId, 'edit', 'chuyển vào trang');
  return app.store.tx('inboxToPage', () => {
    if (it.assetIds.length) insertCapturedAssets(app, { workspaceId: app.workspaceId, pageId }, it.assetIds);
    if (it.text && !(it.type === 'image' && it.assetIds.length)) insertBlock(app, pageId, { type: it.type === 'link' ? 'link' : 'paragraph', text: it.text, props: it.type === 'link' ? { url: it.text } : {} });
    app.store.patch<'inbox'>(inboxId, { processed: { targetId: pageId, targetTitle: page.title, at: app.store.now(), as: 'page' } });
  });
}
