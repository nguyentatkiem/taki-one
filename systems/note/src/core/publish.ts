// Xuất bản trang công khai: người có quyền chọn rõ ảnh và nội dung liên kết nào được công khai.
import type { NoteApp } from './app';
import type { BlobStore } from './assets';
import type { ID } from './types';
import { blocksOf } from './workspace';
import { parseInline, inlineToHtml } from './inline';
import { escapeHtml } from './util';
import { PermissionError } from './store';

export interface PublishOptions { images: boolean; refs: boolean }
export interface PublishPreview { blocks: number; images: number; refsPublic: number; refsHidden: number }

const b64 = (u: Uint8Array) => (typeof Buffer !== 'undefined' ? Buffer.from(u).toString('base64') : btoa(Array.from(u, (c) => String.fromCharCode(c)).join('')));

export async function buildPublicHtml(app: NoteApp, blobs: BlobStore, pageId: ID, opt: PublishOptions): Promise<{ html: string; preview: PublishPreview }> {
  const page = app.require(pageId, 'share', 'xuất bản công khai');
  if (page.visibility === 'private') throw new PermissionError('Trang riêng tư không thể xuất bản công khai. Đổi phạm vi trước.');
  const pv: PublishPreview = { blocks: 0, images: 0, refsPublic: 0, refsHidden: 0 };
  const out: string[] = [];
  for (const b of blocksOf(app, pageId)) {
    pv.blocks++;
    const t = b.type === 'code' ? escapeHtml(b.text) : inlineToHtml(parseInline(b.text).map((n) => (n.t === 'wiki' ? { t: 'text' as const, v: n.title } : n)));
    switch (b.type) {
      case 'heading1': out.push(`<h2>${t}</h2>`); break; case 'heading2': out.push(`<h3>${t}</h3>`); break; case 'heading3': out.push(`<h4>${t}</h4>`); break;
      case 'bullet': out.push(`<ul><li>${t}</li></ul>`); break; case 'numbered': out.push(`<ol><li>${t}</li></ol>`); break;
      case 'todo': out.push(`<p>${b.props.checked ? '☑' : '☐'} ${t}</p>`); break;
      case 'quote': case 'callout': out.push(`<blockquote>${t}</blockquote>`); break;
      case 'divider': out.push('<hr>'); break; case 'code': out.push(`<pre><code>${t}</code></pre>`); break;
      case 'table': out.push(`<table>${(b.props.rows ?? []).map((r, i) => `<tr>${r.map((c) => (i ? `<td>${escapeHtml(c)}</td>` : `<th>${escapeHtml(c)}</th>`)).join('')}</tr>`).join('')}</table>`); break;
      case 'image': {
        if (!opt.images) break;
        const a = app.store.get(b.props.assetId, 'asset'); const blob = a ? await blobs.get(a.id) : undefined;
        if (a && blob && /^image\/(png|jpeg|gif|webp)$/.test(blob.mime)) { pv.images++; out.push(`<figure><img alt="${escapeHtml(a.altText || b.props.caption || '')}" src="data:${blob.mime};base64,${b64(blob.bytes)}"><figcaption>${escapeHtml(b.props.caption ?? '')}</figcaption></figure>`); }
        break;
      }
      case 'ref': case 'embed': case 'synced': case 'childPage': {
        // Chỉ công khai khi được chọn VÀ nguồn nằm trong phạm vi workspace (không riêng tư) — không rò tiêu đề nguồn riêng tư.
        const id = b.props.refId ?? b.props.syncedFrom;
        const e: any = id ? app.store.get(id) : undefined;
        const container = e?.kind === 'task' ? e.projectId ?? e.source?.itemId : e?.kind === 'block' ? e.pageId : e?.id;
        const c = container ? app.store.get(container, 'item') : undefined;
        const ok = opt.refs && e && c && c.visibility !== 'private' && !anyPrivateAncestor(app, c.id);
        if (ok) { pv.refsPublic++; out.push(`<p class="ref">${e.kind === 'task' ? (e.status === 'done' ? '☑ ' : '☐ ') : '↗ '}${escapeHtml(e.title ?? e.text ?? '')}</p>`); }
        else pv.refsHidden++;
        break;
      }
      default: if (b.text.trim()) out.push(`<p>${t}</p>`);
    }
  }
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><meta name="robots" content="noindex"><title>${escapeHtml(page.title)}</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;color:#101a30}img{max-width:100%;border-radius:8px}blockquote{border-left:3px solid #dce5f2;margin:8px 0;padding:2px 12px;color:#4e607b}table{border-collapse:collapse}td,th{border:1px solid #dce5f2;padding:6px 10px}code{background:#f4f7fc;padding:0 4px;border-radius:4px}.ref{color:#2155d9}footer{margin-top:40px;color:#4e607b;font-size:12px}</style></head><body><h1>${escapeHtml(page.title)}</h1>${out.join('\n')}<footer>Xuất bản từ TAKI ONE NOTE · ${new Date().toLocaleDateString('vi-VN')}</footer></body></html>`;
  return { html, preview: pv };
}

function anyPrivateAncestor(app: NoteApp, id: ID) {
  let cur = app.store.get(id, 'item'); const seen = new Set<ID>();
  while (cur && !seen.has(cur.id)) { if (cur.visibility === 'private') return true; seen.add(cur.id); cur = cur.parentId ? app.store.get(cur.parentId, 'item') : undefined; }
  return false;
}
