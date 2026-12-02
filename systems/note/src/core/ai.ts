import { NoteApp, ValidationError, PermissionError } from './app';
import type { Block, ID, Task } from './types';
import { blocksOf } from './workspace';
import { createTask } from './tasks';
import { SearchIndex } from './search';
import { canRead } from './permissions';
import { fold } from './util';
import { insertBlock } from './pages';

/**
 * AI có nguồn và bước duyệt. Mặc định chạy mô hình quy tắc local (offline, không gửi dữ liệu ra ngoài).
 * Mọi đề xuất trả về bản nháp + nguồn; chỉ ghi khi người dùng duyệt.
 */
export interface AiSource { itemId: ID; blockId?: ID; quote: string }
export interface TaskSuggestion { key: string; title: string; assigneeId?: ID; due?: number; source: AiSource; evidence: { assignee?: string; due?: string } }

export function aiStatus(app: NoteApp) {
  const ws = app.workspace;
  if (!ws?.aiEnabled) return { enabled: false, where: 'Đã tắt trong workspace' };
  return { enabled: true, where: ws.aiProvider === 'local' ? 'Xử lý trên máy (mô hình quy tắc local, chạy cả khi offline)' : 'Claude qua dịch vụ đồng bộ (cần mạng; khi offline dùng mô hình local)' };
}

function ensureAi(app: NoteApp) { if (!app.workspace?.aiEnabled) throw new ValidationError('AI đã bị tắt trong workspace này'); }

const ACTION_RE = /(cần|phải|sẽ|nhờ|giao|làm|kiểm tra|gửi|chuẩn bị|hoàn thành|cập nhật|liên hệ|viết|review|rà soát|todo|action)/i;

/** Trích việc từ biên bản: người phụ trách / hạn chỉ điền khi có bằng chứng trong văn bản. */
export function suggestTasksFromMeeting(app: NoteApp, pageId: ID): TaskSuggestion[] {
  ensureAi(app);
  app.require(pageId, 'view', 'dùng AI trên tài liệu');
  const blocks = blocksOf(app, pageId);
  const members = app.store.list('member', (m) => m.workspaceId === app.workspaceId && m.active);
  let inNext = false;
  const out: TaskSuggestion[] = [];
  for (const b of blocks) {
    if (b.type.startsWith('heading')) { inNext = /việc tiếp theo|action|việc cần làm|next/i.test(fold(b.text)) || /việc tiếp theo/i.test(b.text); continue; }
    const text = b.text.trim();
    if (!text || b.props.refId) continue;
    const isCandidate = (b.type === 'todo' && !b.props.checked) || (inNext && ['bullet', 'numbered', 'paragraph', 'todo'].includes(b.type)) || (ACTION_RE.test(text) && /^(@|-|\*)?\s*\p{L}/u.test(text) && text.length < 200 && b.type !== 'heading1');
    if (!isCandidate) continue;
    const ev: TaskSuggestion['evidence'] = {};
    let assigneeId: ID | undefined;
    const mention = text.match(/@([\p{L}\d_.-]+)/u);
    if (mention) {
      const m = members.find((m) => fold(m.name).replace(/\s+/g, '').startsWith(fold(mention[1])));
      if (m && canRead(app.store, m.userId, pageId)) { assigneeId = m.userId; ev.assignee = mention[0]; }
    }
    let due: number | undefined;
    const dm = text.match(/(?:hạn|trước|deadline|đến)\s*(?:ngày)?\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/i);
    if (dm) {
      const y = dm[3] ? Number(dm[3]) : new Date(app.store.now()).getFullYear();
      due = new Date(y, Number(dm[2]) - 1, Number(dm[1]), 17, 0).getTime();
      ev.due = dm[0];
    }
    const title = text.replace(/@[\p{L}\d_.-]+/gu, '').replace(/(?:hạn|trước|deadline|đến)\s*(?:ngày)?\s*\d{1,2}\/\d{1,2}(?:\/\d{4})?/i, '').replace(/^[-*•\s]+/, '').replace(/\s{2,}/g, ' ').trim();
    if (!title) continue;
    out.push({ key: b.id, title, assigneeId, due, source: { itemId: pageId, blockId: b.id, quote: text }, evidence: ev });
  }
  return out;
}

/** Ghi các đề xuất đã duyệt. Không duyệt → không tạo gì. */
export function applyTaskSuggestions(app: NoteApp, suggestions: TaskSuggestion[], approvedKeys: string[]): Task[] {
  const chosen = suggestions.filter((s) => approvedKeys.includes(s.key));
  return app.store.tx('ai:applyTasks', () => chosen.map((s) => {
    const t = createTask(app, { title: s.title, assigneeId: s.assigneeId, due: s.due, source: { kind: 'block', id: s.source.blockId!, itemId: s.source.itemId, label: 'AI từ biên bản' } });
    const b = s.source.blockId ? app.store.get(s.source.blockId, 'block') : undefined;
    if (b && app.role(b.pageId) !== 'view' && app.role(b.pageId) !== 'comment') app.store.patch<'block'>(b.id, { props: { ...b.props, refId: t.id, refKind: 'task' } });
    app.audit('ai:createTask', t.id);
    return t;
  }));
}

export function summarize(app: NoteApp, pageId: ID) {
  ensureAi(app);
  app.require(pageId, 'view', 'tóm tắt');
  const blocks = blocksOf(app, pageId).filter((b) => b.text.trim() && b.type !== 'code');
  const headings = blocks.filter((b) => b.type.startsWith('heading')).map((b) => b.text);
  const sentences = blocks.filter((b) => !b.type.startsWith('heading')).map((b) => b.text.split(/(?<=[.!?])\s/)[0]).filter((s) => s.length > 20).slice(0, 4);
  const lines = [headings.length ? `Tài liệu gồm các phần: ${headings.join(', ')}.` : '', ...sentences.map((s) => '• ' + s)].filter(Boolean);
  return { draft: lines.join('\n') || 'Tài liệu chưa đủ nội dung để tóm tắt.', sources: blocks.slice(0, 6).map((b) => ({ itemId: pageId, blockId: b.id, quote: b.text.slice(0, 120) })) };
}

export function makeChecklist(app: NoteApp, pageId: ID) {
  ensureAi(app);
  app.require(pageId, 'view', 'tạo checklist');
  const items = blocksOf(app, pageId).filter((b) => ['numbered', 'bullet', 'paragraph'].includes(b.type) && b.text.trim() && b.text.length < 160).slice(0, 15);
  return { draft: items.map((b) => ({ type: 'todo' as const, text: b.text.replace(/[.。]$/, '') })), sources: items.map((b) => ({ itemId: pageId, blockId: b.id, quote: b.text })) };
}

export function suggestTags(app: NoteApp, pageId: ID) {
  ensureAi(app);
  const text = fold(blocksOf(app, pageId).map((b) => b.text).join(' '));
  const stop = new Set(['va', 'cua', 'cho', 'cac', 'nhung', 'trong', 'duoc', 'voi', 'mot', 'khong', 'nay', 'the', 'and', 'for', 'la', 'de', 'tu', 'khi', 'co', 'thi']);
  const freq = new Map<string, number>();
  for (const w of text.split(/[^a-z0-9]+/)) if (w.length > 3 && !stop.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w);
}

/** Áp bản nháp (sau khi duyệt) thành các khối — không ghi đè nội dung cũ. */
export function applyDraftBlocks(app: NoteApp, pageId: ID, draft: { type: Block['type']; text: string }[], afterId?: ID) {
  app.require(pageId, 'edit', 'áp dụng đề xuất AI');
  return app.store.tx('ai:applyBlocks', () => { let after = afterId; return draft.map((d) => { const b = insertBlock(app, pageId, { afterId: after, type: d.type, text: d.text }); after = b.id; return b; }); });
}

/** Hỏi đáp có trích dẫn theo quyền người hỏi; không có nguồn → không đủ dữ liệu. */
export function ask(app: NoteApp, question: string, scopeItemId?: ID) {
  ensureAi(app);
  app.requireMember();
  const idx = new SearchIndex(app);
  const stop = new Set(['la', 'gi', 'nao', 'the', 'nhu', 'co', 'khong', 'bao', 'nhieu', 'o', 'dau', 'ai', 'can', 'nhung', 'cua', 'cho', 'va', 'de']);
  const terms = fold(question).split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !stop.has(t));
  const hitsMap = new Map<string, { itemId: ID | null; id: ID; snippet: string; title: string; score: number; blockId?: ID }>();
  for (const t of terms) for (const h of idx.search(t, {}, 30).hits) {
    if (scopeItemId && h.itemId !== scopeItemId) {
      let cur = h.itemId ? app.store.get(h.itemId, 'item') : undefined; let inScope = false;
      while (cur) { if (cur.id === scopeItemId) { inScope = true; break; } cur = cur.parentId ? app.store.get(cur.parentId, 'item') : undefined; }
      if (!inScope) continue;
    }
    const k = h.id;
    const prev = hitsMap.get(k);
    hitsMap.set(k, { itemId: h.itemId, id: h.id, snippet: h.snippet, title: h.title, score: (prev?.score ?? 0) + 1, blockId: h.anchor?.blockId });
  }
  const ranked = [...hitsMap.values()].filter((h) => h.score >= Math.max(1, Math.ceil(terms.length / 2))).sort((a, b) => b.score - a.score).slice(0, 4);
  if (!ranked.length) return { status: 'insufficient' as const, answer: 'Không đủ dữ liệu trong phạm vi bạn có quyền để trả lời câu hỏi này.', citations: [] };
  return {
    status: 'ok' as const,
    answer: ranked.map((r, i) => `${r.snippet} [${i + 1}]`).join('\n'),
    citations: ranked.map((r, i) => ({ n: i + 1, itemId: r.itemId, blockId: r.blockId, title: r.title })),
  };
}

/** Phân nhóm sticky theo từ khóa chung (đề xuất, chưa áp dụng). */
export function suggestStickyGroups(app: NoteApp, boardId: ID) {
  ensureAi(app);
  const st = app.store.list('boardObject', (o) => o.boardId === boardId && o.type === 'sticky' && !!o.text.trim());
  const groups = new Map<string, ID[]>();
  for (const s of st) {
    const words = fold(s.text).split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    const key = words.find((w) => st.filter((o) => fold(o.text).includes(w)).length > 1) ?? 'khác';
    groups.set(key, [...(groups.get(key) ?? []), s.id]);
  }
  return [...groups.entries()].map(([label, ids]) => ({ label, ids }));
}

export function draftMapFromPage(app: NoteApp, pageId: ID) {
  ensureAi(app);
  app.require(pageId, 'view', 'chuyển thành sơ đồ');
  const lines: string[] = [];
  for (const b of blocksOf(app, pageId)) {
    if (b.type === 'heading1') lines.push('# ' + b.text);
    else if (b.type === 'heading2') lines.push('## ' + b.text);
    else if (b.type === 'heading3') lines.push('### ' + b.text);
    else if (['bullet', 'numbered', 'todo'].includes(b.type) && b.text.trim()) lines.push('- ' + b.text);
  }
  return lines.join('\n');
}

export { PermissionError };
