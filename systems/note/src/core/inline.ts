// Định dạng trong dòng dạng Markdown gọn: **đậm**, *nghiêng*, ~~gạch~~, `code`, [chữ](https://url), [[Wiki]].
// Lưu dạng văn bản thuần trong Block.text để đồng bộ/tìm kiếm/xuất không mất dữ liệu.
import { escapeHtml } from './util';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'bold' | 'italic' | 'strike'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; c: Inline[]; href: string }
  | { t: 'wiki'; title: string; id?: string };

const RULES: { re: RegExp; make(m: RegExpExecArray): Inline }[] = [
  { re: /`([^`\n]+)`/y, make: (m) => ({ t: 'code', v: m[1] }) },
  { re: /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/y, make: (m) => ({ t: 'wiki', title: m[1], id: m[2] }) },
  { re: /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/y, make: (m) => ({ t: 'link', c: parseInline(m[1]), href: m[2] }) },
  { re: /\*\*([^*\n](?:[^\n]*?[^*\n])?)\*\*/y, make: (m) => ({ t: 'bold', c: parseInline(m[1]) }) },
  { re: /~~([^~\n]+)~~/y, make: (m) => ({ t: 'strike', c: parseInline(m[1]) }) },
  { re: /\*([^*\s](?:[^*\n]*?[^*\s])?)\*/y, make: (m) => ({ t: 'italic', c: parseInline(m[1]) }) },
];

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  let i = 0;
  while (i < s.length) {
    let matched = false;
    if ('`[*~'.includes(s[i])) {
      for (const r of RULES) {
        r.re.lastIndex = i;
        const m = r.re.exec(s);
        if (m) { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } out.push(r.make(m)); i += m[0].length; matched = true; break; }
      }
    }
    if (!matched) buf += s[i++];
  }
  if (buf) out.push({ t: 'text', v: buf });
  return out;
}

export const hasInline = (s: string) => /`[^`]+`|\*\*[^*]+\*\*|(^|[^*])\*[^*\s][^*]*\*|~~[^~]+~~|\[[^\]]+\]\(https?:|\[\[/.test(s);

export function inlineToHtml(nodes: Inline[]): string {
  return nodes.map((n) => {
    switch (n.t) {
      case 'text': return escapeHtml(n.v);
      case 'bold': return `<strong>${inlineToHtml(n.c)}</strong>`;
      case 'italic': return `<em>${inlineToHtml(n.c)}</em>`;
      case 'strike': return `<s>${inlineToHtml(n.c)}</s>`;
      case 'code': return `<code>${escapeHtml(n.v)}</code>`;
      case 'link': return `<a href="${escapeHtml(n.href)}">${inlineToHtml(n.c)}</a>`;
      case 'wiki': return `<a href="#/item/${escapeHtml(n.id ?? '')}">${escapeHtml(n.title)}</a>`;
    }
  }).join('');
}

/** Văn bản không còn ký hiệu định dạng (dùng cho snippet, đếm từ, OCR so sánh). */
export function stripInline(s: string): string {
  const walk = (ns: Inline[]): string => ns.map((n) => (n.t === 'text' || n.t === 'code' ? n.v : n.t === 'wiki' ? n.title : walk(n.c))).join('');
  return walk(parseInline(s));
}

/** Bọc vùng chọn [start,end) bằng ký hiệu; nếu đã bọc thì gỡ (bật/tắt). */
export function toggleWrap(text: string, start: number, end: number, mark: string): { text: string; start: number; end: number } {
  const before = text.slice(0, start), sel = text.slice(start, end), after = text.slice(end);
  if (before.endsWith(mark) && after.startsWith(mark)) return { text: before.slice(0, -mark.length) + sel + after.slice(mark.length), start: start - mark.length, end: end - mark.length };
  if (sel.startsWith(mark) && sel.endsWith(mark) && sel.length >= mark.length * 2) { const inner = sel.slice(mark.length, -mark.length); return { text: before + inner + after, start, end: start + inner.length }; }
  return { text: before + mark + sel + mark + after, start: start + mark.length, end: end + mark.length };
}
