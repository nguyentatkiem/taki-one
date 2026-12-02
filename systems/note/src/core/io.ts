import { NoteApp, ValidationError } from './app';
import type { Block, ID, Item } from './types';
import { blocksOf, createItem, children } from './workspace';
import { insertBlock, parseMarkdownToBlocks, sanitizeHtmlToText } from './pages';
import { escapeHtml, csvStringify } from './util';
import { parseInline, inlineToHtml } from './inline';
import { properties, records, cellValue, addProperty, importCsv } from './database';
import { exportMarkdown, exportOpml, importOutline, parseMarkdownOutline, parseOpml, rootOf } from './mindmap';
import { canRead } from './permissions';

/** Ma trận định dạng: mức bảo toàn theo loại đối tượng. */
export const FORMAT_MATRIX: { object: string; format: string; level: 'đầy đủ' | 'một phần' | 'chỉ đọc'; note: string }[] = [
  { object: 'Trang', format: 'Markdown', level: 'một phần', note: 'Giữ tiêu đề, danh sách, checklist, code, trích dẫn; ảnh thành link; callout/toggle thành trích dẫn' },
  { object: 'Trang', format: 'HTML', level: 'một phần', note: 'Giữ cấu trúc khối và ảnh nhúng base64 khi có' },
  { object: 'Trang', format: 'PDF', level: 'chỉ đọc', note: 'In qua trình duyệt từ bản xem trước in' },
  { object: 'Cơ sở dữ liệu', format: 'CSV', level: 'một phần', note: 'Giá trị hiển thị; công thức xuất kết quả, không xuất biểu thức' },
  { object: 'Mind Map', format: 'Markdown/OPML', level: 'một phần', note: 'Giữ cây và thứ tự; mất vị trí chỉnh tay, màu, đường nối phụ' },
  { object: 'Freeform/Mind Map', format: 'PNG/SVG', level: 'chỉ đọc', note: 'Ảnh vùng chọn, frame hoặc toàn bộ' },
  { object: 'Workspace', format: 'Gói sao lưu TAKI (.json)', level: 'đầy đủ', note: 'Giữ ID, quan hệ, tệp, checksum; phục hồi vào workspace mới' },
];

export function pageToMarkdown(app: NoteApp, pageId: ID): string {
  const page = app.require(pageId, 'view', 'xuất');
  const lines: string[] = [`# ${page.title}`, ''];
  let n = 0;
  for (const b of blocksOf(app, pageId)) {
    if (b.type !== 'numbered') n = 0;
    lines.push(blockToMd(app, b, ++n));
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

function blockToMd(app: NoteApp, b: Block, n: number): string {
  switch (b.type) {
    case 'heading1': return `# ${b.text}\n`;
    case 'heading2': return `## ${b.text}\n`;
    case 'heading3': return `### ${b.text}\n`;
    case 'bullet': return `- ${b.text}`;
    case 'numbered': return `${n}. ${b.text}`;
    case 'todo': return `- [${b.props.checked ? 'x' : ' '}] ${b.text}`;
    case 'quote': case 'callout': case 'toggle': return `> ${b.text}\n`;
    case 'divider': return '---\n';
    case 'code': return '```' + (b.props.lang ?? '') + '\n' + b.text + '\n```\n';
    case 'math': return `$$\n${b.text}\n$$\n`;
    case 'image': { const a = app.store.get(b.props.assetId, 'asset'); return `![${a?.altText || b.props.caption || a?.name || 'ảnh'}](assets/${a?.id ?? 'thieu'}-${a?.name ?? ''})\n`; }
    case 'ref': { const e: any = app.store.get(b.props.refId); return e && canRead(app.store, app.userId, e.projectId ?? e.pageId ?? e.id) ? `- [${e.status === 'done' ? 'x' : ' '}] ${e.title ?? ''} ⟨taki:${e.id}⟩` : '- ⟨tham chiếu không khả dụng⟩'; }
    case 'table': return (b.props.rows ?? []).map((r, i) => '| ' + r.join(' | ') + ' |' + (i === 0 ? '\n|' + r.map(() => ' --- |').join('') : '')).join('\n') + '\n';
    case 'link': return `[${b.text || b.props.url}](${b.props.url ?? b.text})`;
    default: return b.text + '\n';
  }
}

export function pageToHtml(app: NoteApp, pageId: ID, assetUrl: (assetId: ID) => string = (id) => `assets/${id}`): string {
  const page = app.require(pageId, 'view', 'xuất');
  const body = blocksOf(app, pageId).map((b) => {
    const t = b.type === 'code' ? escapeHtml(b.text) : inlineToHtml(parseInline(b.text));
    switch (b.type) {
      case 'heading1': return `<h1>${t}</h1>`; case 'heading2': return `<h2>${t}</h2>`; case 'heading3': return `<h3>${t}</h3>`;
      case 'bullet': return `<ul><li>${t}</li></ul>`; case 'numbered': return `<ol><li>${t}</li></ol>`;
      case 'todo': return `<p><input type="checkbox" disabled ${b.props.checked ? 'checked' : ''}> ${t}</p>`;
      case 'quote': return `<blockquote>${t}</blockquote>`; case 'callout': return `<aside class="callout">${t}</aside>`;
      case 'divider': return '<hr>'; case 'code': return `<pre><code>${t}</code></pre>`;
      case 'image': return `<figure><img src="${assetUrl(b.props.assetId!)}" alt="${escapeHtml(app.store.get(b.props.assetId, 'asset')?.altText ?? '')}"><figcaption>${escapeHtml(b.props.caption ?? '')}</figcaption></figure>`;
      default: return `<p>${t}</p>`;
    }
  }).join('\n');
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${escapeHtml(page.title)}</title></head><body><h1>${escapeHtml(page.title)}</h1>\n${body}\n</body></html>`;
}

export function databaseToCsv(app: NoteApp, dbId: ID): string {
  app.require(dbId, 'view', 'xuất');
  const props = properties(app, dbId);
  const rows: unknown[][] = [props.map((p) => p.name)];
  for (const r of records(app, dbId)) rows.push(props.map((p) => {
    const v = cellValue(app, r, p).value;
    if (p.options && v !== null) return (Array.isArray(v) ? v : [v]).map((x) => p.options!.find((o) => o.id === x)?.label ?? x).join(', ');
    if ((p.type === 'date' || p.type === 'due') && typeof v === 'number') return new Date(v).toISOString().slice(0, 10);
    if (p.type === 'relation' && Array.isArray(v)) return v.map((id) => app.store.get(id, 'item')?.title ?? '').join(', ');
    return v;
  }));
  return csvStringify(rows);
}

/** Xuất CSDL dạng bảng tính Excel (SpreadsheetML 2003, mở được bằng Excel/LibreOffice/Numbers). Giữ kiểu số và ngày. */
export function databaseToXls(app: NoteApp, dbId: ID): string {
  const db = app.require(dbId, 'view', 'xuất');
  const props = properties(app, dbId);
  const x = (s: string) => escapeHtml(s);
  const cell = (p: (typeof props)[number], v: unknown) => {
    if (v === null || v === undefined || v === '') return '<Cell/>';
    if ((p.type === 'number' || p.type === 'currency' || p.type === 'formula' || p.type === 'rollup') && typeof v === 'number') return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`;
    if ((p.type === 'date' || p.type === 'due') && typeof v === 'number') return `<Cell ss:StyleID="d"><Data ss:Type="DateTime">${new Date(v).toISOString().slice(0, 19)}</Data></Cell>`;
    if (p.type === 'checkbox') return `<Cell><Data ss:Type="Boolean">${v ? 1 : 0}</Data></Cell>`;
    let s: string;
    if (p.options) s = (Array.isArray(v) ? v : [v]).map((k) => p.options!.find((o) => o.id === k)?.label ?? String(k)).join(', ');
    else if (p.type === 'relation' && Array.isArray(v)) s = v.map((id) => app.store.get(id, 'item')?.title ?? '').join(', ');
    else if (p.type === 'person') s = app.store.list('member', (m) => m.userId === v)[0]?.name ?? String(v);
    else s = String(v);
    return `<Cell><Data ss:Type="String">${x(s)}</Data></Cell>`;
  };
  const rows = records(app, dbId).map((r) => '<Row>' + props.map((p) => cell(p, cellValue(app, r, p).value)).join('') + '</Row>');
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="h"><Font ss:Bold="1"/></Style><Style ss:ID="d"><NumberFormat ss:Format="dd/mm/yyyy"/></Style></Styles><Worksheet ss:Name="${x(db.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '))}"><Table><Row>${props.map((p) => `<Cell ss:StyleID="h"><Data ss:Type="String">${x(p.name)}</Data></Cell>`).join('')}</Row>${rows.join('')}</Table></Worksheet></Workbook>
`;
}

export { exportMarkdown as mapToMarkdown, exportOpml as mapToOpml };

/** Nhập tệp: chọn loại theo đuôi. Trả nhật ký chuyển đổi. */
export async function importFile(app: NoteApp, parentId: ID | null, file: { name: string; text: string }) {
  const log: string[] = [];
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  let item: Item;
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
    const isNotion = /\s[0-9a-f]{32}$/.test(name);
    item = createItem(app, { itemType: 'page', title: isNotion ? name.replace(/\s[0-9a-f]{32}$/, '') : name, parentId });
    const parts = ext === 'txt' ? file.text.split(/\n{2,}/).map((t) => ({ type: 'paragraph' as const, text: t.trim() })) : parseMarkdownToBlocks(file.text);
    app.store.tx('import', () => { for (const b of app.store.list('block', (b) => b.pageId === item.id)) app.store.destroy(b.id); for (const p of parts) insertBlock(app, item.id, p); });
    const imgs = [...file.text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
    if (imgs.length) log.push(`${imgs.length} ảnh tham chiếu ngoài chưa được tải về: ${imgs.slice(0, 3).join(', ')}`);
    if (isNotion) log.push('Nhận diện tệp xuất Notion: đã bỏ mã băm trong tên');
    log.push(`Tạo ${parts.length} khối`);
  } else if (ext === 'html' || ext === 'htm') {
    item = createItem(app, { itemType: 'page', title: file.text.match(/<title>([^<]*)<\/title>/i)?.[1] ?? name, parentId });
    const parts = parseMarkdownToBlocks(sanitizeHtmlToText(file.text));
    app.store.tx('import', () => { for (const b of app.store.list('block', (b) => b.pageId === item.id)) app.store.destroy(b.id); for (const p of parts) insertBlock(app, item.id, p); });
    log.push(`Đã làm sạch HTML, tạo ${parts.length} khối`);
  } else if (ext === 'csv') {
    item = createItem(app, { itemType: 'database', title: name, parentId });
    const header = file.text.split(/\r?\n/)[0].split(',').map((h) => h.replace(/^"|"$/g, '').trim());
    const titleProp = properties(app, item.id)[0];
    const mapping: Record<string, ID> = {};
    header.forEach((h, i) => { mapping[h] = i === 0 ? titleProp.id : addProperty(app, item.id, { name: h, type: 'text' }).id; });
    const r = importCsv(app, item.id, file.text, { mapping, onDuplicate: 'skip' });
    log.push(`Tạo ${r.summary.created} bản ghi, lỗi ${r.summary.errors}`);
  } else if (ext === 'opml') {
    item = createItem(app, { itemType: 'map', title: name, parentId });
    const n = importOutline(app, item.id, rootOf(app, item.id).id, parseOpml(file.text)[0]?.children ?? parseOpml(file.text));
    log.push(`Tạo ${n} node`);
  } else throw new ValidationError(`Chưa hỗ trợ nhập .${ext}. Hỗ trợ: md, txt, html, csv, opml (DOCX/PDF: xem ma trận định dạng)`);
  app.store.create('importJob', app.workspaceId, { source: file.name, status: 'done', results: log.map((m, i) => ({ row: i + 1, status: 'created' as const, message: m })) });
  return { item, log };
}

export function exportWorkspaceMarkdown(app: NoteApp): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  const walk = (parentId: ID | null, prefix: string) => {
    for (const it of children(app, parentId)) {
      const safe = it.title.replace(/[\\/:*?"<>|]/g, '_');
      if (it.itemType === 'page') out.push({ path: `${prefix}${safe}.md`, content: pageToMarkdown(app, it.id) });
      if (it.itemType === 'database') out.push({ path: `${prefix}${safe}.csv`, content: databaseToCsv(app, it.id) });
      if (it.itemType === 'map') out.push({ path: `${prefix}${safe}.opml`, content: exportOpml(app, it.id).text });
      walk(it.id, `${prefix}${safe}/`);
    }
  };
  walk(null, '');
  return out;
}

export { parseMarkdownOutline };
