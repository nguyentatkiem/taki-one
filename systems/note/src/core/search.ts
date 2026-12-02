import type { NoteApp } from './app';
import type { ID } from './types';
import { canReadEntity } from './permissions';
import { fold } from './util';
import { stripInline } from './inline';

export type HitSource = 'title' | 'block' | 'file' | 'comment' | 'ocr' | 'transcript' | 'task' | 'board' | 'map' | 'record';
export interface SearchHit {
  id: ID; // đối tượng khớp
  itemId: ID | null; // mục chứa (để mở)
  source: HitSource;
  title: string;
  snippet: string;
  score: number;
  anchor?: { blockId?: ID; objectId?: ID; nodeId?: ID; assetId?: ID; region?: { x: number; y: number; w: number; h: number }; t?: number };
  itemType?: string;
  updatedAt: number;
  updatedBy: ID;
}

export interface SearchFilters { itemType?: string; spaceId?: ID; editedBy?: ID; since?: number; source?: HitSource }

interface Doc { id: ID; itemId: ID | null; source: HitSource; text: string; folded: string; entity: any; anchor?: SearchHit['anchor'] }

/** Chỉ mục local: phân biệt chữ OCR với chữ người soạn. Lọc quyền trước khi tạo snippet. */
export class SearchIndex {
  private docs = new Map<string, Doc>();
  private builtAt = '';
  constructor(private app: NoteApp) {}

  private build() {
    const s = this.app.store;
    if (this.builtAt === s.version + ':' + s.mutations) return;
    this.docs.clear();
    const add = (key: string, d: Omit<Doc, 'folded'>) => { if (d.text.trim()) this.docs.set(key, { ...d, folded: fold(d.text) }); };
    const ws = this.app.workspaceId;
    for (const e of s.entities.values()) {
      if (e.deletedAt || e.workspaceId !== ws || (e as any).trashedAt) continue;
      switch (e.kind) {
        case 'item': add('i:' + e.id, { id: e.id, itemId: e.id, source: e.itemType === 'record' ? 'record' : 'title', text: e.title + ' ' + e.tags.join(' '), entity: e }); break;
        case 'block': add('b:' + e.id, { id: e.id, itemId: e.pageId, source: 'block', text: (e.type === 'code' ? e.text : stripInline(e.text)) + (e.props.caption ? ' ' + e.props.caption : ''), entity: e, anchor: { blockId: e.id } }); break;
        case 'comment': add('c:' + e.id, { id: e.id, itemId: e.itemId, source: 'comment', text: e.body, entity: e, anchor: { blockId: e.anchor.blockId, objectId: e.anchor.objectId } }); break;
        case 'task': add('t:' + e.id, { id: e.id, itemId: e.projectId ?? e.source?.itemId ?? null, source: 'task', text: e.title + ' ' + (e.note ?? ''), entity: e }); break;
        case 'boardObject': add('o:' + e.id, { id: e.id, itemId: e.boardId, source: 'board', text: e.text, entity: e, anchor: { objectId: e.id } }); break;
        case 'mapNode': add('n:' + e.id, { id: e.id, itemId: e.mapId, source: 'map', text: e.label + ' ' + e.note, entity: e, anchor: { nodeId: e.id } }); break;
        case 'transcript': add('tr:' + e.id, { id: e.id, itemId: e.pageId, source: 'transcript', text: e.text, entity: e, anchor: { t: e.t } }); break;
        case 'asset': {
          add('f:' + e.id, { id: e.id, itemId: e.ownerItemId, source: 'file', text: e.name + ' ' + e.altText + ' ' + e.caption, entity: e, anchor: { assetId: e.id } });
          // Từng từ OCR có vùng riêng để mở đúng chỗ. Vùng đã che không vào chỉ mục.
          const redacts = e.annotations.filter((a) => a.t === 'redact') as { x: number; y: number; w: number; h: number }[];
          const words = e.ocrTextEdited ? [{ text: e.ocrTextEdited, x: 0, y: 0, w: e.width ?? 0, h: e.height ?? 0 }] : e.ocrWords;
          // Gộp từ thành dòng (cùng hàng) để truy vấn nhiều từ khớp được; vùng = khung bao của dòng.
          const kept = words.filter((w) => !redacts.some((r) => w.x < r.x + r.w && w.x + w.w > r.x && w.y < r.y + r.h && w.y + w.h > r.y));
          const lines: typeof kept[] = [];
          for (const w of [...kept].sort((a, b) => a.y - b.y || a.x - b.x)) {
            const line = lines.find((l) => Math.abs((l[0].y + l[0].h / 2) - (w.y + w.h / 2)) < Math.max(l[0].h, w.h) * 0.6);
            if (line) line.push(w); else lines.push([w]);
          }
          lines.forEach((l, i) => {
            l.sort((a, b) => a.x - b.x);
            const x = Math.min(...l.map((w) => w.x)), y = Math.min(...l.map((w) => w.y));
            const region = { x, y, w: Math.max(...l.map((w) => w.x + w.w)) - x, h: Math.max(...l.map((w) => w.y + w.h)) - y };
            add('ocr:' + e.id + ':' + i, { id: e.id, itemId: e.ownerItemId, source: 'ocr', text: l.map((w) => w.text).join(' '), entity: e, anchor: { assetId: e.id, region } });
          });
          break;
        }
      }
    }
    this.builtAt = s.version + ':' + s.mutations;
  }

  search(q: string, filters: SearchFilters = {}, limit = 50): { total: number; hits: SearchHit[] } {
    this.build();
    const fq = fold(q).trim();
    if (!fq) return { total: 0, hits: [] };
    // Truy vấn có dấu → khớp đúng dấu; không dấu → khớp mọi dạng có/không dấu.
    const lower = q.normalize('NFC').toLowerCase().trim();
    const accented = fold(lower) !== lower.replace(/[^\S]+/g, ' ');
    const terms = (accented ? lower : fq).split(/\s+/);
    const exactQ = lower;
    const s = this.app.store;
    const hits: SearchHit[] = [];
    for (const d of this.docs.values()) {
      const hay = accented ? d.text.normalize('NFC').toLowerCase() : d.folded;
      if (!terms.every((t) => hay.includes(t))) continue;
      // Lọc quyền TRƯỚC khi tạo tiêu đề/snippet → không rò.
      if (!canReadEntity(s, this.app.userId, d.entity)) continue;
      if (d.itemId && d.entity.kind !== 'item') {
        const container = s.get(d.itemId, 'item');
        if (!container || container.trashedAt || !canReadEntity(s, this.app.userId, container)) continue;
      }
      const item = d.itemId ? s.get(d.itemId, 'item') : undefined;
      if (filters.itemType && item?.itemType !== filters.itemType) continue;
      if (filters.source && d.source !== filters.source) continue;
      if (filters.editedBy && d.entity.createdBy !== filters.editedBy && item?.createdBy !== filters.editedBy) continue;
      if (filters.since && d.entity.updatedAt < filters.since) continue;
      if (filters.spaceId && item) {
        let cur: any = item; let ok = false; const seen = new Set();
        while (cur && !seen.has(cur.id)) { if (cur.id === filters.spaceId) { ok = true; break; } seen.add(cur.id); cur = cur.parentId ? s.get(cur.parentId, 'item') : undefined; }
        if (!ok) continue;
      }
      let score = 1;
      if (d.source === 'title') score += 5;
      if (d.text.toLowerCase().includes(exactQ)) score += 3; // khớp có dấu chính xác
      if (d.folded.startsWith(fold(terms[0]))) score += 1;
      hits.push({
        id: d.id, itemId: d.itemId, source: d.source, title: item?.title ?? (d.entity.title ?? d.entity.name ?? ''),
        snippet: snippet(d.text, d.folded, fold(terms[0])), score, anchor: d.anchor, itemType: item?.itemType ?? d.entity.kind,
        updatedAt: d.entity.updatedAt, updatedBy: d.entity.createdBy,
      });
    }
    hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    return { total: hits.length, hits: hits.slice(0, limit) };
  }

  autocomplete(prefix: string, limit = 8): { id: ID; title: string; itemType: string }[] {
    const fp = fold(prefix).trim();
    if (!fp) return [];
    return this.app.store.list('item', (i) => i.workspaceId === this.app.workspaceId && fold(i.title).includes(fp))
      .filter((i) => canReadEntity(this.app.store, this.app.userId, i))
      .slice(0, limit).map((i) => ({ id: i.id, title: i.title, itemType: i.itemType }));
  }
}

function snippet(text: string, folded: string, term: string) {
  const i = folded.indexOf(term);
  const start = Math.max(0, i - 40);
  return (start > 0 ? '…' : '') + text.slice(start, start + 140) + (start + 140 < text.length ? '…' : '');
}

/** Gợi ý trùng nội dung (Jaccard trên token). */
export function similarItems(app: NoteApp, itemId: ID, limit = 5) {
  const s = app.store;
  const tok = (id: ID) => new Set(fold(s.list('block', (b) => b.pageId === id).map((b) => b.text).join(' ') + ' ' + (s.get(id, 'item')?.title ?? '')).split(/\W+/).filter((w) => w.length > 2));
  const me = tok(itemId);
  if (!me.size) return [];
  return s.list('item', (i) => i.id !== itemId && i.workspaceId === app.workspaceId && i.itemType === 'page')
    .filter((i) => canReadEntity(s, app.userId, i))
    .map((i) => { const o = tok(i.id); const inter = [...me].filter((w) => o.has(w)).length; return { item: i, score: inter / (me.size + o.size - inter || 1) }; })
    .filter((x) => x.score > 0.15).sort((a, b) => b.score - a.score).slice(0, limit);
}
