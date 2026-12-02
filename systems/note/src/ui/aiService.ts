// Máy khách cho AI qua dịch vụ (Claude). Chỉ gửi nội dung người dùng đang đọc được; kết quả là bản nháp chờ duyệt.
import type { NoteApp } from '../core/app';
import type { ID } from '../core/types';
import { blocksOf } from '../core/workspace';
import { SearchIndex } from '../core/search';
import type { TaskSuggestion } from '../core/ai';

export type ServiceTask = 'summarize' | 'rewrite' | 'translate' | 'checklist' | 'extract_tasks' | 'image_steps' | 'ask';
export interface ServiceResult { status: 'ok' | 'insufficient' | 'refused' | 'error'; draft?: string; items?: { title: string; assignee: string | null; due: string | null; evidence: string }[]; citations?: number[]; model?: string; message?: string }

const cfg = () => { try { return { url: localStorage.getItem('taki:syncUrl') ?? '', token: localStorage.getItem('taki:syncToken') ?? '' }; } catch { return { url: '', token: '' }; } };
export const serviceAvailable = (app: NoteApp) => app.workspace?.aiProvider === 'service' && !!cfg().url;

export async function callAi(body: Record<string, unknown>): Promise<ServiceResult> {
  const { url, token } = cfg();
  if (!url) return { status: 'error', message: 'Chưa cấu hình dịch vụ (Đồng bộ → URL dịch vụ).' };
  const r = await fetch(url + '/api/ai', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) return { status: 'error', message: 'Không kết nối được dịch vụ.' };
  if (!r.ok) return { status: 'error', message: (await r.json().catch(() => ({})))?.error ?? 'HTTP ' + r.status };
  return r.json();
}

export const pageText = (app: NoteApp, pageId: ID) => {
  app.require(pageId, 'view', 'dùng AI');
  return blocksOf(app, pageId).map((b) => (b.type.startsWith('heading') ? '#'.repeat(Number(b.type.slice(-1))) + ' ' : b.type === 'todo' ? '- [ ] ' : b.type === 'bullet' ? '- ' : '') + b.text).filter((t) => t.trim()).join('\n');
};

export async function serviceTasks(app: NoteApp, pageId: ID): Promise<TaskSuggestion[] | ServiceResult> {
  const members = app.store.list('member', (m) => m.workspaceId === app.workspaceId && m.active);
  const r = await callAi({ task: 'extract_tasks', text: pageText(app, pageId), members: members.map((m) => m.name.replace(' (demo)', '')), today: new Date().toISOString().slice(0, 10) });
  if (r.status !== 'ok') return r;
  const blocks = blocksOf(app, pageId);
  return (r.items ?? []).map((it, i) => {
    const m = it.assignee ? members.find((x) => x.name.replace(' (demo)', '').toLowerCase() === it.assignee!.toLowerCase()) : undefined;
    const due = it.due && /^\d{4}-\d{2}-\d{2}$/.test(it.due) ? new Date(it.due + 'T17:00:00').getTime() : undefined;
    const blk = blocks.find((b) => b.text && (it.evidence.includes(b.text.slice(0, 30)) || b.text.includes(it.evidence.slice(0, 30))));
    return { key: 'svc' + i, title: it.title, assigneeId: m?.userId, due, source: { itemId: pageId, blockId: blk?.id, quote: it.evidence }, evidence: { assignee: m ? it.assignee! : undefined, due: due ? it.due! : undefined } };
  });
}

/** Hỏi đáp: lấy nguồn bằng chỉ mục theo quyền của người hỏi rồi mới gửi đi. */
export async function serviceAsk(app: NoteApp, question: string) {
  const idx = new SearchIndex(app);
  const seen = new Set<string>(); const sources: { n: number; title: string; text: string; itemId: ID | null; blockId?: ID }[] = [];
  for (const term of question.split(/\s+/).filter((w) => w.length > 2)) for (const h of idx.search(term, {}, 8).hits) {
    const key = h.anchor?.blockId ?? h.id; if (seen.has(key) || sources.length >= 8) continue; seen.add(key);
    sources.push({ n: sources.length + 1, title: h.title, text: h.snippet.replace(/^…|…$/g, ''), itemId: h.itemId, blockId: h.anchor?.blockId });
  }
  const r = await callAi({ task: 'ask', question, sources: sources.map(({ n, title, text }) => ({ n, title, text })) });
  return { ...r, sources };
}
