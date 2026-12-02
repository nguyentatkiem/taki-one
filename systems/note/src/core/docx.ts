// Xuất/nhập DOCX (Office Open XML) tối giản, không phụ thuộc thư viện.
import { cellRole } from './table';
import type { NoteApp } from './app';
import type { BlobStore } from './assets';
import type { Block, BlockType, ID } from './types';
import { blocksOf } from './workspace';
import { parseInline, type Inline } from './inline';
import { zip, unzip, text } from './zip';

const x = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const run = (t: string, rpr = '') => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${x(t)}</w:t></w:r>`;
function runs(nodes: Inline[], rpr = ''): string {
  return nodes.map((n) => {
    switch (n.t) {
      case 'text': return run(n.v, rpr);
      case 'bold': return runs(n.c, rpr + '<w:b/>');
      case 'italic': return runs(n.c, rpr + '<w:i/>');
      case 'strike': return runs(n.c, rpr + '<w:strike/>');
      case 'code': return run(n.v, rpr + '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>');
      case 'link': return runs(n.c, rpr + '<w:u w:val="single"/><w:color w:val="2155D9"/>');
      case 'wiki': return run(n.title, rpr + '<w:u w:val="dotted"/>');
    }
  }).join('');
}
const para = (style: string | null, body: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${body}</w:p>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:lang w:val="vi-VN"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/><w:color w:val="4E607B"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:sz w:val="18"/></w:rPr></w:style>
</w:styles>`;

export async function pageToDocx(app: NoteApp, blobs: BlobStore | null, pageId: ID): Promise<Uint8Array> {
  const page = app.require(pageId, 'view', 'xuất');
  const media: { name: string; data: Uint8Array; rid: string }[] = [];
  const body: string[] = [para('Title', run(page.title))];
  let n = 0;
  for (const b of blocksOf(app, pageId)) {
    if (b.type !== 'numbered') n = 0;
    const r = runs(parseInline(b.text));
    switch (b.type) {
      case 'heading1': body.push(para('Heading1', r)); break;
      case 'heading2': body.push(para('Heading2', r)); break;
      case 'heading3': body.push(para('Heading3', r)); break;
      case 'bullet': body.push(para('ListBullet', run('• ') + r)); break;
      case 'numbered': body.push(para('ListNumber', run(`${++n}. `) + r)); break;
      case 'todo': body.push(para('ListBullet', run(b.props.checked ? '☑ ' : '☐ ') + r)); break;
      case 'quote': case 'callout': body.push(para('Quote', r)); break;
      case 'code': for (const line of b.text.split('\n')) body.push(para('Code', run(line))); break;
      case 'divider': body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="DCE5F2"/></w:pBdr></w:pPr></w:p>'); break;
      case 'table': {
        const rows = b.props.rows ?? [];
        body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="DCE5F2"/>`).join('')}</w:tblBorders></w:tblPr>${rows.map((row, ri) => `<w:tr>${row.map((c, ci) => {
          const role = cellRole(b.props.merges, ri, ci);
          const p = `<w:p>${ri === 0 ? run(c, '<w:b/>') : runs(parseInline(c))}</w:p>`;
          if (role.kind === 'anchor') return `<w:tc><w:tcPr>${role.cs > 1 ? `<w:gridSpan w:val="${role.cs}"/>` : ''}${role.rs > 1 ? '<w:vMerge w:val="restart"/>' : ''}</w:tcPr>${p}</w:tc>`;
          if (role.kind === 'hidden') return ci === role.by.c ? `<w:tc><w:tcPr>${role.by.cs > 1 ? `<w:gridSpan w:val="${role.by.cs}"/>` : ''}<w:vMerge/></w:tcPr><w:p/></w:tc>` : '';
          return `<w:tc>${p}</w:tc>`;
        }).join('')}</w:tr>`).join('')}</w:tbl>`);
        break;
      }
      case 'image': {
        const a = app.store.get(b.props.assetId, 'asset');
        const blob = a && blobs ? await blobs.get(a.id) : undefined;
        if (a && blob && /png|jpeg|gif/.test(blob.mime)) {
          const ext = blob.mime.includes('png') ? 'png' : blob.mime.includes('gif') ? 'gif' : 'jpeg';
          const rid = 'rIdImg' + (media.length + 1);
          media.push({ name: `image${media.length + 1}.${ext}`, data: blob.bytes, rid });
          const wEmu = Math.round(Math.min(6, (a.width ?? 600) / 96) * 914400), hEmu = Math.round(wEmu * ((a.height ?? 400) / (a.width ?? 600)));
          body.push(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${wEmu}" cy="${hEmu}"/><wp:docPr id="${media.length}" name="${x(a.name)}" descr="${x(a.altText || b.props.caption || '')}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${media.length}" name="${x(a.name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
          if (b.props.caption) body.push(para('Caption', run(b.props.caption)));
        } else body.push(para(null, run('[Ảnh: ' + (b.props.caption || a?.name || 'không khả dụng') + ']', '<w:i/>')));
        break;
      }
      case 'ref': { const e: any = app.store.get(b.props.refId); body.push(para('ListBullet', run(e?.title ? `${e.status === 'done' ? '☑' : '☐'} ${e.title}` : '[tham chiếu không khả dụng]'))); break; }
      default: if (b.text.trim() || b.type === 'paragraph') body.push(para(null, r));
    }
  }
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((m) => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join('')}</Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(page.title)}</dc:title><dc:creator>TAKI ONE NOTE</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date(page.createdAt).toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`;
  return zip([
    { name: '[Content_Types].xml', data: text(ct) }, { name: '_rels/.rels', data: text(rels) },
    { name: 'word/document.xml', data: text(doc) }, { name: 'word/styles.xml', data: text(STYLES) }, { name: 'word/_rels/document.xml.rels', data: text(docRels) },
    { name: 'docProps/core.xml', data: text(core) },
    ...media.map((m) => ({ name: 'word/media/' + m.name, data: m.data })),
  ]);
}

const unx = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export interface DocxParsed { title?: string; blocks: { type: BlockType; text: string; props?: Block['props'] }[]; images: { rid: string; data: Uint8Array; name: string }[]; warnings: string[] }

/** Đọc DOCX: đoạn, tiêu đề, danh sách, trích dẫn, bảng, đậm/nghiêng/gạch, ảnh nhúng. */
export async function parseDocx(bytes: Uint8Array): Promise<DocxParsed> {
  const files = await unzip(bytes);
  const get = (n: string) => files.find((f) => f.name === n);
  const docF = get('word/document.xml');
  if (!docF) throw new Error('Không phải tệp DOCX (thiếu word/document.xml)');
  const xml = new TextDecoder().decode(docF.data);
  const relsF = get('word/_rels/document.xml.rels');
  const rels = new Map<string, string>();
  if (relsF) for (const m of new TextDecoder().decode(relsF.data).matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels.set(m[1], m[2]);
  const stylesF = get('word/styles.xml');
  const styleNames = new Map<string, string>();
  if (stylesF) for (const m of new TextDecoder().decode(stylesF.data).matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>[\s\S]*?<w:name w:val="([^"]+)"/g)) styleNames.set(m[1], m[2].toLowerCase());
  const out: DocxParsed = { blocks: [], images: [], warnings: [] };
  const runText = (p: string) => {
    let s = '';
    for (const r of p.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>|<w:hyperlink\b[^>]*>([\s\S]*?)<\/w:hyperlink>/g)) {
      if (r[2]) { s += runText(r[2]); continue; }
      const body = r[1];
      let t = [...body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)].map((m) => (m[0] === '<w:tab/>' ? '\t' : m[0] === '<w:br/>' ? '\n' : unx(m[1] ?? ''))).join('');
      if (!t) continue;
      const rpr = body.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? '';
      const on = (tag: string) => new RegExp(`<w:${tag}(?:\\s+w:val="(?:true|1|on)")?\\s*/>`).test(rpr);
      const lead = t.match(/^\s*/)![0], trail = t.match(/\s*$/)![0]; const core = t.trim();
      if (core) { let c = core; if (on('strike')) c = `~~${c}~~`; if (on('i')) c = `*${c}*`; if (on('b')) c = `**${c}**`; t = lead + c + trail; }
      s += t;
    }
    return s.replace(/\*\*\*\*/g, '');
  };
  // Duyệt khối cấp thân: bảng và đoạn theo thứ tự
  const bodyXml = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? '';
  for (const m of bodyXml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:p\b[^>]*\/>/g)) {
    if (m[1] !== undefined) {
      // Ô gộp: gridSpan (ngang) và vMerge (dọc) → lưới đầy đủ + danh sách vùng gộp
      const rows: string[][] = []; const merges: { r: number; c: number; rs: number; cs: number }[] = [];
      [...m[1].matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)].forEach((tr, ri) => {
        const row: string[] = []; let col = 0;
        for (const tc of tr[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
          const span = +(tc[1].match(/<w:gridSpan w:val="(\d+)"/)?.[1] ?? 1);
          const vm = tc[1].match(/<w:vMerge(?: w:val="(\w+)")?\/>/);
          const text = [...tc[1].matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((pp) => runText(pp[1])).join(' ').trim().replace(/^\*\*([\s\S]*)\*\*$/, '$1');
          if (vm && vm[1] !== 'restart') { const up = merges.find((x) => x.c === col && x.r + x.rs === ri); if (up) up.rs++; }
          else if (span > 1 || vm) merges.push({ r: ri, c: col, rs: 1, cs: span });
          row.push(vm && vm[1] !== 'restart' ? '' : text); for (let k = 1; k < span; k++) row.push('');
          col += span;
        }
        rows.push(row);
      });
      if (rows.length) out.blocks.push({ type: 'table', text: '', props: { rows, ...(merges.some((x) => x.rs * x.cs > 1) ? { merges: merges.filter((x) => x.rs * x.cs > 1) } : {}) } });
      continue;
    }
    const p = m[2] ?? '';
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? '';
    const sname = styleNames.get(style) ?? style.toLowerCase();
    const isList = /<w:numPr>/.test(p) || /list/.test(sname);
    for (const d of p.matchAll(/r:embed="([^"]+)"/g)) {
      const target = rels.get(d[1]);
      const f = target && get('word/' + target.replace(/^\.?\//, ''));
      if (f) { out.images.push({ rid: d[1], data: f.data, name: target!.split('/').pop()! }); out.blocks.push({ type: 'image', text: '', props: { caption: '', url: 'docx:' + d[1] } }); }
      else out.warnings.push('Không tìm thấy ảnh ' + d[1]);
    }
    const t = runText(p);
    if (!t.trim()) continue;
    let type: BlockType = 'paragraph';
    if (/^title$|^tiêu đề$/.test(sname)) { if (!out.title) { out.title = t.replace(/\*+/g, '').trim(); continue; } type = 'heading1'; }
    else if (/heading 1|^heading1$/.test(sname)) type = 'heading1';
    else if (/heading 2|^heading2$/.test(sname)) type = 'heading2';
    else if (/heading [3-9]|^heading[3-9]$/.test(sname)) type = 'heading3';
    else if (/quote|trích/.test(sname)) type = 'quote';
    else if (/number/.test(sname)) type = 'numbered';
    else if (isList) type = 'bullet';
    let txt = t;
    if (type === 'bullet' || type === 'numbered') txt = txt.replace(/^\s*(?:[•·\-–]|\d+[.)])\s+/, '');
    if (/^\s*[☐☑]\s/.test(txt)) { out.blocks.push({ type: 'todo', text: txt.replace(/^\s*[☐☑]\s/, ''), props: { checked: /^\s*☑/.test(txt) } }); continue; }
    out.blocks.push({ type, text: txt.trim() });
  }
  if (/<w:ins\b|<w:del\b/.test(xml)) out.warnings.push('Tài liệu có theo dõi thay đổi — đã lấy nội dung hiện tại');
  if (/<w:footnoteReference/.test(xml)) out.warnings.push('Chú thích cuối trang chưa được nhập');
  return out;
}
