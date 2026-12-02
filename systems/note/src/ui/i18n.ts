// Nội địa hóa: tiếng Việt là ngôn ngữ nguồn; khóa là chính chuỗi tiếng Việt để mã dễ đọc.
// Thêm ngôn ngữ: thêm một bảng như EN rồi thêm lựa chọn trong Cài đặt.
export type Lang = 'vi' | 'en';
const EN: Record<string, string> = {
  'Trang chủ': 'Home', 'Inbox': 'Inbox', 'Tìm kiếm': 'Search', 'Việc của tôi': 'My tasks', 'Thông báo': 'Notifications',
  'KHÔNG GIAN': 'SPACES', 'WORKSPACE': 'WORKSPACE', 'Đồ thị tri thức': 'Knowledge graph', 'Duyệt tài liệu': 'Approvals', 'Tệp đính kèm': 'Files',
  'Thùng rác': 'Trash', 'Cài đặt': 'Settings', 'Quản trị': 'Admin', 'Chụp': 'Capture', 'Chia sẻ': 'Share', 'Quay lại': 'Back', 'Tiến': 'Forward',
  'Workspace đội nhóm': 'Team workspace', 'Workspace cá nhân': 'Personal workspace', 'Chủ sở hữu': 'Owner', 'Thành viên': 'Member', 'Khách': 'Guest',
  'Lưu trên máy': 'Saved on device', 'Chờ đồng bộ': 'Pending sync', 'Đã đồng bộ': 'Synced', 'Cần xử lý': 'Needs attention',
  'Tạo mới': 'New', 'Trang': 'Page', 'Cơ sở dữ liệu': 'Database', 'Freeform': 'Freeform', 'Mind Map': 'Mind Map',
  'Ghi lại điều đang làm': 'Capture what you are working on', 'Chụp một vùng rồi đưa ảnh vào đúng đoạn ghi chú.': 'Capture a region and drop it right where you are writing.',
  'Chụp vùng': 'Capture region', 'Tài liệu gần đây': 'Recent documents', 'Dự án ghim và đầu việc': 'Pinned projects and tasks',
  'Hôm nay': 'Today', 'Sắp tới': 'Upcoming', 'Quá hạn': 'Overdue', 'Đang chờ': 'Waiting', 'Chưa có hạn': 'No due date', 'Hoàn thành': 'Done', 'Lịch': 'Calendar', 'Tất cả việc nhóm': 'All team tasks',
  'Cần làm': 'To do', 'Đang làm': 'In progress', 'Chờ phản hồi': 'Waiting for reply',
  'Giao diện và tiếp cận': 'Appearance and accessibility', 'Ngôn ngữ': 'Language', 'Chủ đề': 'Theme', 'Cỡ chữ': 'Font size', 'Mật độ': 'Density', 'Giảm chuyển động': 'Reduce motion', 'Múi giờ': 'Time zone', 'Định dạng ngày': 'Date format',
  'Mở': 'Open', 'Tạo': 'Create', 'Tìm tài liệu hoặc gõ lệnh…': 'Search documents or type a command…', 'Chụp vùng màn hình': 'Capture screen region',
  'Bỏ qua điều hướng': 'Skip navigation', 'Đổi người dùng demo (kiểm tra quyền)': 'Switch demo user (permission check)', 'Tạo hoặc tham gia workspace': 'Create or join a workspace',
  'Chào {name}. Đây là những tài liệu và đầu việc gần nhất.': 'Hello {name}. Here are your latest documents and tasks.',
  'Đang xem': 'Viewing', 'Thu gọn / mở thanh bên': 'Collapse / expand sidebar', 'Tài liệu đang mở': 'Open documents',
};
import EXTRA from './i18n-en.json';

// Bảng đầy đủ: chuỗi khung (EN) + chuỗi các màn nội dung (i18n-en.json, trích từ mã nguồn)
const DICT: Record<string, string> = { ...(EXTRA as Record<string, string>), ...EN };
const esc = (x: string) => x.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const PATTERNS: [RegExp, string][] = Object.entries(DICT).filter(([k]) => /\{\d\}/.test(k)).flatMap(([k, v]) => {
  try { return [[new RegExp('^' + esc(k).replace(/\{(\d)\}/g, '(.+?)') + '$', 's'), v] as [RegExp, string]]; } catch { return []; }
});
const VI_CHARS = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

/** Dịch một chuỗi giao diện (giữ khoảng trắng hai đầu). undefined = không có bản dịch. */
export function translateUi(text: string): string | undefined {
  const core = text.trim();
  if (!core || !VI_CHARS.test(core)) return undefined;
  const norm = core.replace(/\s+/g, ' ');
  let hit = DICT[core] ?? DICT[norm];
  if (hit === undefined) for (const [re, v] of PATTERNS) { const m = norm.match(re); if (m) { hit = v.replace(/\{(\d)\}/g, (_, i) => { const g = m[+i + 1] ?? ''; return translateUi(g) ?? g; }); break; } }
  return hit === undefined ? undefined : text.replace(core, hit);
}

// ---- Dịch theo DOM: áp cho mọi màn (kể cả màn chưa gọi t()), không đụng nội dung người dùng ----
const ATTRS = ['placeholder', 'aria-label', 'title', 'data-placeholder', 'alt'];
const origText = new WeakMap<Text, string>();
const origAttr = new WeakMap<Element, Record<string, string>>();
const SKIP = 'textarea, input, [contenteditable], code, pre, [data-no-translate], .blocks .editable, .fmtview';
let observer: MutationObserver | null = null;

function skip(el: Element | null) { return !el || !!el.closest(SKIP); }
function doText(n: Text) {
  if (skip(n.parentElement)) return;
  const v = n.nodeValue ?? '';
  const tr = translateUi(v);
  if (tr !== undefined && tr !== v) { origText.set(n, v); n.nodeValue = tr; }
}
function doAttrs(el: Element) {
  if (el.closest('[data-no-translate]')) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a); if (!v) continue;
    const tr = translateUi(v);
    if (tr !== undefined && tr !== v) { const o = origAttr.get(el) ?? {}; o[a] = v; origAttr.set(el, o); el.setAttribute(a, tr); }
  }
}
function walk(root: Node) {
  if (root.nodeType === 3) return doText(root as Text);
  if (root.nodeType !== 1) return;
  const el = root as Element;
  doAttrs(el);
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeType === 3 ? doText(n as Text) : doAttrs(n as Element);
}
function restore(root: Node) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.nodeType === 3) { const o = origText.get(n as Text); if (o !== undefined) { (n as Text).nodeValue = o; origText.delete(n as Text); } }
    else { const o = origAttr.get(n as Element); if (o) { for (const [a, v] of Object.entries(o)) (n as Element).setAttribute(a, v); origAttr.delete(n as Element); } }
  }
}
function startDomTranslation() {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === 'characterData') doText(m.target as Text);
      else if (m.type === 'attributes') doAttrs(m.target as Element);
      else m.addedNodes.forEach(walk);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  walk(document.body);
}
function stopDomTranslation() { observer?.disconnect(); observer = null; restore(document.body); }

let lang: Lang = 'vi';
export function setLang(l: Lang) {
  const changed = l !== lang;
  lang = l; document.documentElement.lang = l;
  if (typeof document === 'undefined' || !document.body) return;
  if (l === 'en') startDomTranslation(); else if (changed) stopDomTranslation();
}
export function getLang() { return lang; }
export function t(vi: string, vars?: Record<string, string | number>): string {
  let s = lang === 'en' ? EN[vi] ?? vi : vi;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace('{' + k + '}', String(v));
  return s;
}
/** Tỉ lệ chuỗi khung đã có bản dịch (báo cáo phạm vi dịch). */
export const coverage = () => Object.keys(DICT).length;
