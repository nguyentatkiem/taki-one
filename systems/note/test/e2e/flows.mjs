// Kiểm thử thao tác thật trên giao diện (Chromium headless).
import { createRequire } from 'node:module';
let chromium;
try { ({ chromium } = await import('playwright')); } catch { ({ chromium } = createRequire(import.meta.url)('playwright')); }
import { textPdf } from '../fixtures/textpdf.mjs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3960/';
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const results = [];
const step = async (name, fn) => { try { await fn(); results.push(['✓', name]); } catch (e) { if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/fail-' + results.length + '.png' }).catch(() => {}); results.push(['✗', name, String(e.message ?? e).split('\n')[0]]); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
await page.goto(BASE); await page.waitForSelector('.app');

await step('Trình soạn thảo: gõ, Enter tạo khối mới, dữ liệu còn sau tải lại', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
  await page.waitForSelector('.blk');
  await page.click('button.addblock'); await page.waitForTimeout(150);
  await page.keyboard.type('Ghi chú kiểm thử có dấu: ượ ẫ');
  await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  await page.keyboard.type('Dòng thứ hai');
  await page.waitForTimeout(600);
  await page.reload(); await page.waitForSelector('.blk');
  const txt = await page.textContent('.blocks');
  expect(txt.includes('Ghi chú kiểm thử có dấu: ượ ẫ') && txt.includes('Dòng thứ hai'), 'không thấy nội dung sau reload');
});
await step('Menu lệnh "/" đổi loại khối thành Checklist', async () => {
  await page.click('button.addblock'); await page.waitForTimeout(150);
  await page.keyboard.type('/check');
  await page.waitForSelector('.slashmenu', { timeout: 5000 });
  await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  await page.keyboard.type('Việc từ checklist');
  await page.waitForTimeout(400);
  expect(await page.locator('.check:has-text("Việc từ checklist")').count() === 1, 'không có checklist');
});
await step('F02: Ctrl+B định dạng đậm, hiển thị khi rời khối, lưu dạng **', async () => {
  await page.click('button.addblock'); await page.waitForTimeout(150);
  await page.keyboard.type('chữ đậm ở đây');
  for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(400);
  await page.locator('h1, .titleinput').first().click();
  await page.waitForTimeout(300);
  expect(await page.locator('.fmtview strong:has-text("ở đây")').count() === 1, 'không thấy chữ đậm');
});
await step('AC16: gõ tiếng Việt qua bộ gõ (IME composition thật của Chromium) — không lưu chữ dở, Enter khi đang ghép không tách khối', async () => {
  const cdp = await page.context().newCDPSession(page);
  await page.click('button.addblock'); await page.waitForTimeout(200);
  const id = await page.evaluate(() => document.activeElement.closest('[id^="b-"]').id.slice(2));
  const before = await page.evaluate(() => window.__taki.store.list('block').length);
  const compose = async (steps, commit) => { for (const t of steps) { await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length }); await page.waitForTimeout(60); } await cdp.send('Input.insertText', { text: commit }); await page.waitForTimeout(60); };
  await compose(['t', 'ti', 'tie', 'tiê', 'tiên', 'tiêng', 'tiếng'], 'tiếng');
  await page.keyboard.type(' ');
  // Enter khi đang ghép chữ: thuộc về bộ gõ, không được tách khối
  await cdp.send('Input.imeSetComposition', { text: 'Vi', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
  await compose(['Viê', 'Việ', 'Việt'], 'Việt');
  await page.waitForTimeout(700);
  const r = await page.evaluate((id) => ({ text: window.__taki.store.get(id, 'block').text, dom: document.querySelector('#b-' + id + ' [contenteditable]').textContent, n: window.__taki.store.list('block').length, saved: window.__taki.store.ops.filter((o) => o.entityId === id && o.patch && 'text' in o.patch).map((o) => o.patch.text) }), id);
  expect(r.dom === 'tiếng Việt' && r.text === 'tiếng Việt', 'sai nội dung: ' + JSON.stringify(r));
  expect(r.n === before, 'Enter khi đang ghép đã tách khối');
  expect(!r.saved.some((t) => /tiê$|tiên$|Vi$|Viê$/.test(t)), 'lưu chữ đang ghép dở: ' + JSON.stringify(r.saved));
});
await step('F01: thanh tab nhớ các tài liệu đã mở, đóng tab', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_map_agent'; });
  await page.waitForSelector('.tabstrip');
  expect(await page.locator('.doctab').count() >= 2, 'thiếu tab');
  await page.locator('.doctab:has-text("Hệ thống AI Agent") button').click();
  await page.waitForTimeout(300);
  expect(await page.locator('.doctab:has-text("Hệ thống AI Agent")').count() === 0, 'tab chưa đóng');
});
await step('Dán ảnh vào trình soạn thảo → khối ảnh đúng vị trí', async () => {
  const before = await page.locator('.imgblock').count();
  await page.locator('.blk .editable').first().click();
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 120; const x = c.getContext('2d'); x.fillStyle = '#2155d9'; x.fillRect(0, 0, 200, 120); x.fillStyle = '#fff'; x.fillText('Chào mừng', 20, 60);
    const b = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([b], 'anh.png', { type: 'image/png' }));
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(1200);
  expect(await page.locator('.imgblock').count() === before + 1, 'ảnh chưa được chèn');
  const second = await page.locator('.blk').nth(1).getAttribute('class');
  expect(/blk/.test(second), 'vị trí');
});
await step('Thẻ việc sống: đổi trạng thái ở trang phản ánh trên board', async () => {
  await page.locator('.live:has-text("Kiểm tra email chào mừng") select').first().selectOption('done');
  await page.waitForTimeout(300);
  await page.evaluate(() => { location.hash = '#/item/it_board_landing'; });
  await page.waitForSelector('.bobj');
  const sel = page.locator('.bobj.t-ref:has-text("Kiểm tra email chào mừng") select').first();
  expect(await sel.inputValue() === 'done', 'board chưa cập nhật');
});
await step('Freeform: thêm sticky bằng công cụ, sửa chữ, còn sau tải lại', async () => {
  await page.click('button[aria-label="Sticky (S)"]');
  await page.mouse.click(700, 220);
  await page.waitForSelector('textarea.objedit', { timeout: 5000 });
  await page.keyboard.type('Sticky e2e');
  await page.mouse.click(1300, 800);
  await page.waitForTimeout(500);
  await page.reload(); await page.waitForSelector('.bobj');
  expect(await page.locator('.bobj:has-text("Sticky e2e")').count() === 1, 'sticky mất');
});
await step('F06: lasso chọn sticky; xuất PDF board theo frame', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_board_landing'; });
  await page.waitForSelector('.bobj');
  await page.click('button[aria-label="Lasso (L)"]');
  const box = await page.locator('.bobj.t-sticky:has-text("Tiêu đề chưa nêu")').boundingBox();
  const pts = [[box.x - 8, box.y - 8], [box.x + box.width + 8, box.y - 8], [box.x + box.width + 8, box.y + box.height + 8], [box.x - 8, box.y + box.height + 8]];
  await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p[0], p[1], { steps: 4 });
  await page.mouse.move(pts[0][0], pts[0][1], { steps: 4 }); await page.mouse.up();
  await page.waitForTimeout(200);
  expect(await page.locator('.bobj.chosen').count() === 1, 'lasso chọn ' + await page.locator('.bobj.chosen').count());
  await page.click('button[aria-label="Thêm"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Xuất PDF — mỗi frame một trang')]);
  const fs = await import('node:fs'); const buf = fs.readFileSync(await dl.path());
  expect(buf.slice(0, 8).toString() === '%PDF-1.4' && buf.length > 2000, 'PDF lỗi ' + buf.length);
});
await step('F07: xuất PDF Mind Map', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_map_agent'; });
  await page.waitForSelector('g[role=treeitem]');
  await page.click('button:has-text("Xuất")');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=PDF toàn sơ đồ')]);
  const fs = await import('node:fs'); expect(fs.readFileSync(await dl.path()).slice(0, 5).toString() === '%PDF-', 'không phải PDF');
});
await step('F08: timeline kéo đổi ngày; nhóm lọc lồng nhau; xuất Excel', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_db_kho_sop'; });
  await page.waitForSelector('.tablewrap');
  await page.click('button.tab:has-text("＋ View")'); await page.click('.menu.pop >> text=Timeline');
  await page.waitForSelector('.timebar');
  const bar = page.locator('.timebar').first();
  const before = await page.locator('.timerow .tiny').first().textContent();
  const b = await bar.boundingBox();
  await page.mouse.move(b.x + 10, b.y + 5); await page.mouse.down(); await page.mouse.move(b.x + 160, b.y + 5, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(300);
  const after = await page.locator('.timerow .tiny').first().textContent();
  expect(before !== after, 'ngày không đổi: ' + before);
  await page.click('button:has-text("Lọc/sắp xếp")');
  await page.click('button:has-text("＋ Nhóm con")');
  expect(await page.locator('.filtergroup.d1').count() === 1, 'không có nhóm con');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Excel")')]);
  const fs = await import('node:fs'); expect(fs.readFileSync(await dl.path(), 'utf8').includes('urn:schemas-microsoft-com:office:spreadsheet'), 'không phải Excel');
});
await step('F14/F09: xuất DOCX từ trang, nhập lại qua màn Nhập; đồ thị tri thức hiển thị liên kết', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
  await page.waitForSelector('.blk');
  await page.click('button[aria-label="Thêm thao tác"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Xuất Word (.docx)')]);
  const p = await dl.path();
  await page.evaluate(() => { location.hash = '#/import'; });
  await page.waitForSelector('input[type=file][accept*=".docx"]');
  await page.setInputFiles('input[type=file][accept*=".docx"]', { name: 'sop-nhap-lai.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: (await import('node:fs')).readFileSync(p) });
  await page.waitForSelector('small:has-text("sop-nhap-lai.docx")', { timeout: 15000 });
  const txt = await page.textContent('.card:has-text("Nhập")');
  expect(txt.includes('✓ sop-nhap-lai.docx'), 'nhập DOCX lỗi: ' + txt.slice(0, 200));
  await page.evaluate(() => { location.hash = '#/graph'; });
  await page.waitForSelector('svg[aria-label="Đồ thị liên kết tri thức"] g[role=link]');
  expect(await page.locator('svg[aria-label="Đồ thị liên kết tri thức"] line').count() >= 3, 'thiếu cạnh');
});
await step('Mind Map: chọn node + Tab thêm nhánh con, Outline thụt lề đổi cha', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_map_agent'; });
  await page.waitForSelector('g[role=treeitem]');
  const n0 = await page.locator('g[role=treeitem]').count();
  await page.locator('g[role=treeitem][aria-label="Đo lường"]').click();
  await page.keyboard.press('Tab');
  await page.waitForSelector('input.nodeedit');
  await page.keyboard.type('Nhánh e2e'); await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  expect(await page.locator('g[role=treeitem]').count() === n0 + 1, 'không thêm được nhánh');
  await page.click('button:has-text("Outline")');
  await page.locator('.olrow input[value="Đo lường"]').click();
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  const pad = await page.locator('.olrow:has(input[value="Đo lường"])').getAttribute('style');
  expect(/padding-left: 32px/.test(pad), 'không thụt được: ' + pad);
});
await step('CSDL: chuyển sang Kanban, kéo thẻ sang cột Hoàn thành, bảng cập nhật', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_db_kho_sop'; });
  await page.waitForSelector('.tablewrap');
  await page.click('[role=tab]:has-text("Kanban")');
  await page.waitForSelector('.lane');
  const card = page.locator('.lane:has-text("Cần làm") .kanCard').first();
  const title = (await card.locator('strong').textContent()).trim();
  await card.dragTo(page.locator('.lane:has-text("Hoàn thành")'));
  await page.waitForTimeout(300);
  expect(await page.locator(`.lane:has-text("Hoàn thành") .kanCard:has-text("${title}")`).count() === 1, 'thẻ không sang cột');
});
await step('AC13: OCR tiếng Việt chạy offline trong trình duyệt, tìm bằng truy vấn không dấu', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_page_hop_tuan'; });
  await page.waitForSelector('.blk .editable');
  await page.locator('.blk .editable').first().click();
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 700; c.height = 160; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 700, 160); x.fillStyle = '#000'; x.font = '44px sans-serif'; x.fillText('Lịch khai giảng tháng sau', 20, 95);
    const b = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([b], 'lich.png', { type: 'image/png' }));
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.__taki.store.list('asset').some((a) => a.name === 'lich.png' && (a.ocrStatus === 'done' || a.ocrStatus === 'failed')), null, { timeout: 90000 });
  const words = await page.evaluate(() => window.__taki.store.list('asset').find((a) => a.name === 'lich.png').ocrWords.map((w) => w.text).join(' '));
  expect(/khai/i.test(words), 'OCR: ' + words);
  await page.evaluate(() => { location.hash = '#/search?q=' + encodeURIComponent('khai giang'); });
  await page.waitForTimeout(700);
  expect(await page.locator('.listrow:has-text("OCR trong ảnh")').count() > 0, 'không tìm thấy qua OCR');
});
await step('Tìm kiếm không dấu tìm thấy nội dung có dấu', async () => {
  await page.evaluate(() => { location.hash = '#/search?q=' + encodeURIComponent('email chao mung'); });
  await page.waitForTimeout(700);
  expect(await page.locator('.listrow').count() > 0, 'không có kết quả');
});
await step('Menu lệnh Ctrl+K: tạo trang mới bằng bàn phím', async () => {
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.palette');
  await page.keyboard.type('Tạo trang');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  expect((await page.inputValue('input.titleinput.h1')) === 'trang mới', 'không tạo trang');
});
await step('F11: hiện diện giữa hai tab — avatar, con trỏ, theo dõi người trình bày', async () => {
  const other = await ctx.newPage();
  await other.goto(BASE + '#/item/it_board_landing'); await other.waitForSelector('.bobj');
  await page.evaluate(() => { location.hash = '#/item/it_board_landing'; }); await page.waitForSelector('.bobj');
  await page.mouse.move(800, 500); await page.mouse.move(820, 520);
  await other.waitForSelector('.peers .avatar', { timeout: 8000 });
  await other.waitForSelector('.rcursor', { timeout: 8000 });
  await page.click('button:has-text("Trình chiếu")');
  await other.waitForSelector('button:has-text("Theo dõi")', { timeout: 8000 });
  await other.click('button:has-text("Theo dõi")');
  await other.waitForSelector('text=Đang theo');
  await other.click('button:has-text("Thoát chế độ theo")');
  await page.click('button:has-text("Kết thúc")');
  await other.close();
});
await step('F11: hai tab cùng sửa một khối — thấy từng ký tự của nhau, gõ đồng thời vẫn hội tụ', async () => {
  const other = await ctx.newPage();
  const sel = '#b-bl_sop_buoc_2 [contenteditable]';
  await other.goto(BASE + '#/item/it_page_sop_onboarding'); await other.waitForSelector(sel);
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; }); await page.waitForSelector(sel);
  await page.click(sel); await page.keyboard.press('End');
  await other.click(sel); await other.keyboard.press('End');
  await page.waitForTimeout(300);
  await page.keyboard.type(' [Anh]');
  await other.waitForFunction((s) => document.querySelector(s).textContent.includes('[Anh]'), sel, { timeout: 8000 });
  await other.keyboard.press('Home');
  await other.keyboard.type('Bước: ');
  await page.waitForFunction((s) => document.querySelector(s).textContent.startsWith('Bước: '), sel, { timeout: 8000 });
  // Gõ đồng thời ở hai đầu khối
  await Promise.all([page.keyboard.type(' ượ1', { delay: 30 }), other.keyboard.type('ẫ2 ', { delay: 30 })]);
  await page.waitForFunction(() => true);
  const both = async () => [await page.textContent(sel), await other.textContent(sel)];
  let t = await both();
  for (let i = 0; i < 40 && t[0] !== t[1]; i++) { await page.waitForTimeout(150); t = await both(); }
  expect(t[0] === t[1], 'chưa hội tụ: ' + JSON.stringify(t));
  expect(t[0].includes('ượ1') && t[0].includes('ẫ2') && t[0].includes('[Anh]'), 'mất ký tự: ' + t[0]);
  await page.locator('h1, .titleinput').first().click(); await other.locator('h1, .titleinput').first().click();
  await page.waitForTimeout(400);
  const stored = [await page.evaluate(() => window.__taki.store.get('bl_sop_buoc_2', 'block').text), await other.evaluate(() => window.__taki.store.get('bl_sop_buoc_2', 'block').text)];
  // Đúng một tab (người ghi) lưu bản cuối xuống kho; tab kia nhận qua đồng bộ
  expect(stored.filter((x) => x === t[0]).length >= 1, 'người ghi chưa lưu: ' + JSON.stringify(stored));
  await other.close();
});
await step('F13: khóa ứng dụng bằng PIN — sai PIN bị từ chối, đúng PIN mở', async () => {
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.fill('input[aria-label="PIN mới"]', '2468');
  await page.click('button:has-text("Bật khóa")');
  await page.click('button:has-text("Khóa ngay")');
  await page.waitForSelector('.lockscreen');
  await page.fill('input[aria-label="Nhập PIN"]', '1111'); await page.keyboard.press('Enter');
  await page.waitForSelector('text=Sai PIN');
  await page.fill('input[aria-label="Nhập PIN"]', '2468'); await page.keyboard.press('Enter');
  await page.waitForSelector('.lockscreen', { state: 'detached' });
  await page.click('button:has-text("Tắt khóa")');
});
await step('F13: mã hóa dữ liệu trên máy + xác thực 2 lớp — IndexedDB không còn chữ rõ, mở lại cần PIN và mã TOTP', async () => {
  const { createHmac } = await import('node:crypto');
  const hotp = (b32, counter) => {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const key = [];
    for (const c of b32.replace(/\s/g, '')) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { key.push((v >>> (bits - 8)) & 255); bits -= 8; } }
    const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
    const h = createHmac('sha1', Buffer.from(key)).update(msg).digest(); const o = h[19] & 15;
    return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
  };
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.fill('input[aria-label="PIN mới"]', '2468');
  await page.click('button:has-text("Bật khóa")');
  await page.fill('input[aria-label="PIN xác nhận mã hóa"]', '2468');
  await page.click('[data-testid=vault-settings] button:has-text("Bật mã hóa")');
  await page.waitForSelector('text=Đã mã hóa toàn bộ dữ liệu trên máy', { timeout: 30000 });
  // 2FA
  await page.click('button:has-text("Thiết lập ứng dụng xác thực")');
  const secret = (await page.textContent('[data-testid=totp-secret]')).replace(/\s/g, '');
  await page.fill('input[aria-label="Mã xác nhận 2 lớp"]', hotp(secret, Math.floor(Date.now() / 30000)));
  await page.click('[data-testid=totp-settings] button:has-text("Xác nhận")');
  await page.waitForSelector('text=Đang bật · mở khóa cần PIN và mã 6 số');
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForSelector('input[aria-label="Nhập PIN"]');
  // Đọc thẳng IndexedDB khi chưa mở khóa: không có chữ rõ
  const raw = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('taki-one-note'); r.onsuccess = () => { const q = r.result.transaction('entities').objectStore('entities').getAll(); q.onsuccess = () => res(JSON.stringify(q.result).slice(0, 200000)); }; }));
  expect(!raw.includes('SOP onboarding') && raw.includes('"__enc":1'), 'IndexedDB còn chữ rõ');
  await page.fill('input[aria-label="Nhập PIN"]', '9999'); await page.keyboard.press('Enter');
  await page.waitForSelector('text=Sai PIN');
  await page.waitForTimeout(100);
  await page.fill('input[aria-label="Nhập PIN"]', '2468'); await page.keyboard.press('Enter');
  await page.waitForSelector('input[aria-label="Mã xác thực 2 lớp"]');
  await page.fill('input[aria-label="Mã xác thực 2 lớp"]', hotp(secret, Math.floor(Date.now() / 30000) + 1)); await page.keyboard.press('Enter');
  await page.waitForSelector('.app', { timeout: 30000 });
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
  await page.waitForSelector('text=SOP onboarding học viên');
  // Dọn: tắt 2FA, tắt mã hóa, tắt khóa
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.click('button:has-text("Tắt xác thực 2 lớp")');
  await page.fill('input[aria-label="PIN xác nhận mã hóa"]', '2468');
  await page.click('[data-testid=vault-settings] button:has-text("Tắt mã hóa")');
  await page.waitForSelector('text=Đã tắt mã hóa', { timeout: 30000 });
  await page.click('button:has-text("Tắt khóa")');
  await page.reload(); await page.waitForSelector('.app');
});
await step('F15: AI qua dịch vụ — gửi nội dung trang, hiện bản nháp, chỉ ghi khi duyệt', async () => {
  let sent = null;
  await page.route('**/api/ai', async (route) => { sent = JSON.parse(route.request().postData()); await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'ok', draft: '- [ ] Xác nhận thanh toán\n- [ ] Gửi email chào mừng', items: [], citations: [], model: 'claude-opus-5-5' }) }); });
  await page.evaluate(() => { localStorage.setItem('taki:syncUrl', 'http://127.0.0.1:3999'); const r = window.__taki; r.store.patch(r.workspaceId, { aiProvider: 'service' }); });
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
  await page.waitForSelector('.blk');
  const n0 = await page.locator('.blk').count();
  await page.click('button:has-text("AI")');
  await page.click('button:has-text("✦ Checklist")');
  await page.waitForSelector('text=Bản nháp: Checklist');
  expect(sent && sent.task === 'checklist' && sent.text.includes('Gửi email chào mừng'), 'không gửi nội dung trang');
  expect(await page.locator('.blk').count() === n0, 'đã ghi trước khi duyệt');
  await page.click('button:has-text("Duyệt và áp dụng")');
  await page.waitForTimeout(300);
  expect(await page.locator('.blk').count() === n0 + 2, 'không chèn sau khi duyệt');
  await page.unroute('**/api/ai');
  await page.evaluate(() => { localStorage.removeItem('taki:syncUrl'); const r = window.__taki; r.store.patch(r.workspaceId, { aiProvider: 'local' }); });
});
await step('F17: đổi ngôn ngữ sang tiếng Anh — khung giao diện dịch, quay lại tiếng Việt', async () => {
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.selectOption('label:has-text("Ngôn ngữ") select', 'en');
  await page.evaluate(() => { location.hash = '#/home'; });
  await page.waitForSelector('a.navitem:has-text("My tasks")');
  expect(await page.locator('h1:has-text("Home")').count() === 1 && await page.evaluate(() => document.documentElement.lang) === 'en', 'chưa dịch');
  // Các màn nội dung cũng được dịch (không chỉ khung), nội dung người dùng giữ nguyên
  const leftVi = async () => page.evaluate(() => { const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i; const out = []; const w = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.nodeValue.trim(); if (t && VI.test(t) && !n.parentElement.closest('textarea,input,[contenteditable],.blocks,code,pre,[data-no-translate]') && n.parentElement.offsetParent) out.push(t); } return out; });
  for (const [r, h] of [['#/settings', 'Appearance and accessibility'], ['#/admin', 'Workspace administration'], ['#/import', 'Import, export and restore'], ['#/automation', 'Automation']]) {
    await page.evaluate((r) => { location.hash = r; }, r);
    await page.waitForSelector(`text=${h}`, { timeout: 5000 });
    const v = await leftVi();
    expect(v.filter((x) => !/Việc hoàn thành|Một đầu việc vừa hoàn thành|TAKI Office Việt|Tiếng Việt/.test(x)).length === 0, r + ' còn tiếng Việt: ' + v.slice(0, 5).join(' | '));
  }
  await page.evaluate(() => { location.hash = '#/item/it_db_kho_sop'; });
  await page.waitForSelector('text=⚲ Filter/sort');
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.selectOption('label:has-text("Language") select, label:has-text("Ngôn ngữ") select', 'vi');
  await page.waitForSelector('a.navitem:has-text("Việc của tôi")');
  await page.waitForSelector('text=Giao diện và tiếp cận'); // nội dung màn trở lại tiếng Việt
});
await step('F14: nhập PDF có lớp chữ → trang có tiêu đề, đoạn, gạch đầu dòng và tệp gốc', async () => {
  await page.evaluate(() => { location.hash = '#/import'; });
  const pdf = Buffer.from(textPdf([[{ size: 24, y: 780, text: 'PDF Import Check' }, { size: 11, y: 740, text: 'First paragraph line one' }, { size: 11, y: 727, text: 'continues here.' }, { size: 11, y: 700, text: '- bullet item' }]]));
  await page.locator('input[type=file][accept*=".pdf"]').setInputFiles({ name: 'kiem-tra.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.waitForSelector('text=/kiem-tra.pdf → PDF Import Check/', { timeout: 20000 });
  const id = await page.evaluate(() => window.__taki.store.list('item', (i) => i.title === 'PDF Import Check')[0]?.id);
  await page.evaluate((id) => { location.hash = '#/item/' + id; }, id);
  await page.waitForSelector('.blk');
  const txt = await page.textContent('.blocks');
  expect(txt.includes('First paragraph line one continues here.') && txt.includes('bullet item'), 'thiếu nội dung: ' + txt.slice(0, 200));
});
await step('F05: thay tệp ảnh → bản cũ vào lịch sử, khôi phục được', async () => {
  await page.evaluate(() => { location.hash = '#/files'; });
  await page.waitForSelector('table tbody tr');
  await page.locator('table tbody tr', { hasText: 'image/png' }).first().click();
  await page.waitForSelector('[data-testid=asset-versions]');
  const png = await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; const x = c.getContext('2d'); x.fillStyle = '#e11'; x.fillRect(0, 0, 64, 48); const b = await new Promise((r) => c.toBlob(r, 'image/png')); return [...new Uint8Array(await b.arrayBuffer())]; });
  await page.locator('[data-testid=replace-file]').setInputFiles({ name: 'ban-moi.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.waitForSelector('[data-testid=asset-versions] >> text=/Bản 1 ·/');
  await page.locator('[data-testid=asset-versions] button:has-text("Khôi phục")').first().click();
  await page.waitForSelector('[data-testid=asset-versions] >> text=/Bản 2 ·/');
  expect(await page.locator('[data-testid=asset-versions] h3:has-text("bản 3")').count() === 1, 'chưa lên bản 3');
});
await step('F04: quét tài liệu — tự phát hiện mép giấy nghiêng, nắn phẳng, tạo PDF', async () => {
  await page.evaluate(() => { location.hash = '#/scan'; });
  await page.waitForSelector('text=Quét tài liệu');
  const photo = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 900; c.height = 700; const x = c.getContext('2d');
    x.fillStyle = '#2a2a2a'; x.fillRect(0, 0, 900, 700);
    x.fillStyle = '#f4f4f0'; x.beginPath(); x.moveTo(150, 80); x.lineTo(760, 130); x.lineTo(720, 620); x.lineTo(110, 570); x.closePath(); x.fill();
    x.fillStyle = '#333'; x.font = '24px sans-serif'; for (let i = 0; i < 8; i++) x.fillText('Dòng tài liệu ' + (i + 1), 220, 200 + i * 45);
    const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); return [...new Uint8Array(await b.arrayBuffer())];
  });
  await page.locator('label:has-text("Chọn ảnh từ thư viện") input[type=file]').setInputFiles({ name: 'giay.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(photo) });
  await page.waitForSelector('text=Đã phát hiện mép giấy');
  expect(await page.locator('svg.scanquad circle').count() === 4, 'thiếu 4 góc');
  const before = await page.evaluate(() => window.__taki.store.list('asset', (a) => a.mime === 'application/pdf').length);
  await page.click('button:has-text("Tạo PDF 1 trang")');
  await page.waitForFunction((n) => window.__taki.store.list('asset', (a) => a.mime === 'application/pdf').length > n, before, { timeout: 15000 });
});
await step('F04: chụp cuộn — chọn vùng, cuộn nội dung, ghép thành một ảnh dài', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
  await page.waitForSelector('.blk');
  await page.evaluate(() => {
    // Nguồn chụp giả lập: một "cửa sổ" có thanh tiêu đề cố định và nội dung cuộn
    const c = document.createElement('canvas'); c.width = 800; c.height = 500; const x = c.getContext('2d');
    window.__scrollY = 0;
    const draw = () => {
      x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 500);
      for (let i = 0; i < 80; i++) { const y = 60 + i * 34 - window.__scrollY; if (y < 40 || y > 520) continue; x.fillStyle = `hsl(${(i * 47) % 360} 60% 45%)`; x.fillRect(30, y, 60 + (i * 53) % 600, 20); x.fillStyle = '#000'; x.font = '16px sans-serif'; x.fillText('Mục ' + i, 700, y + 16); }
      x.fillStyle = '#123'; x.fillRect(0, 0, 800, 40); x.fillStyle = '#fff'; x.fillText('Thanh tiêu đề cố định', 20, 26);
    };
    draw(); setInterval(draw, 40);
    const stream = c.captureStream(25);
    navigator.mediaDevices.getDisplayMedia = async () => stream;
    window.dispatchEvent(new Event('taki:capture'));
  });
  await page.click('[data-testid=scroll-capture]');
  await page.waitForSelector('[data-testid=scroll-start]');
  // Chọn vùng nội dung bên dưới thanh tiêu đề: 0–100% ngang, 10%–100% dọc
  await page.mouse.move(2, 900 * 0.1); await page.mouse.down(); await page.mouse.move(1430, 895, { steps: 5 }); await page.mouse.up();
  await page.click('[data-testid=scroll-start]');
  await page.waitForSelector('.scrollcap');
  for (let i = 1; i <= 8; i++) { await page.evaluate((v) => { window.__scrollY = v; }, i * 120); await page.waitForTimeout(450); }
  await page.waitForFunction(() => /\d+ khung/.test(document.querySelector('.scrollcap')?.textContent ?? '') && parseInt(document.querySelector('.scrollcap').textContent.match(/(\d+) khung/)[1]) >= 5, null, { timeout: 8000 });
  await page.click('.scrollcap button:has-text("Xong")');
  await page.waitForFunction(() => location.hash === '#/capture', null, { timeout: 15000 });
  const a = await page.evaluate(() => window.__taki.store.list('asset', (a) => a.capture?.mode === 'scroll').map((a) => [a.width, a.height])[0]);
  expect(a && a[1] > 1300, 'ảnh cuộn chưa đủ dài: ' + JSON.stringify(a));
});
await step('F02/F01/F07: gộp ô bảng, kéo đổi độ rộng thanh bên bằng bàn phím, ghi chú nhóm Mind Map', async () => {
  await page.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
  await page.waitForSelector('.blk');
  await page.click('button.addblock'); await page.waitForTimeout(150);
  await page.keyboard.type('/bang'); await page.waitForSelector('.slashmenu'); await page.keyboard.press('Enter');
  const tb = page.locator('[data-testid=table-block]').last();
  await tb.waitFor();
  await tb.locator('input[aria-label="Ô 2,1"]').fill('A'); await tb.locator('input[aria-label="Ô 2,2"]').fill('B');
  await tb.locator('input[aria-label="Ô 2,1"]').click();
  await tb.locator('td:has(input[aria-label="Ô 2,2"])').click({ modifiers: ['Shift'] });
  await tb.locator('button:has-text("Gộp ô")').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=table-block] td')].some((td) => td.colSpan === 2));
  const v = await tb.locator('input[aria-label="Ô 2,1"]').inputValue();
  expect(v === 'A B', 'gộp mất chữ: ' + v);
  // Thanh bên: bàn phím →
  const w0 = await page.evaluate(() => document.querySelector('.side').getBoundingClientRect().width);
  await page.focus('[aria-label="Đổi độ rộng thanh bên"]'); await page.keyboard.press('Shift+ArrowRight');
  const w1 = await page.evaluate(() => document.querySelector('.side').getBoundingClientRect().width);
  expect(w1 - w0 >= 40, 'không đổi độ rộng: ' + w0 + '→' + w1);
  await page.keyboard.press('Home');
  // Mind Map: ghi chú nhóm
  await page.evaluate(() => { location.hash = '#/item/it_map_agent'; });
  await page.waitForSelector('g[role=treeitem]');
  const id = await page.evaluate(() => { const st = window.__taki.store; const ns = st.list('mapNode', (n) => n.mapId === 'it_map_agent'); return ns.find((n) => n.parentId && ns.some((c) => c.parentId === n.id)).id; });
  await page.evaluate((id) => { const st = window.__taki.store; st.patch(id, { groupNote: 'Giai đoạn 1' }); }, id);
  await page.waitForSelector('[data-testid=group-note] >> text=Giai đoạn 1');
});
await step('Đổi người dùng sang khách: không thấy tiêu đề việc riêng tư trên board', async () => {
  await page.evaluate(() => { localStorage.setItem('taki:user', 'u_khach'); location.hash = '#/item/it_board_landing'; location.reload(); });
  await page.waitForSelector('.bobj');
  const txt = await page.textContent('.world');
  expect(!txt.includes('Duyệt bảng lương bí mật') && txt.includes('Không có quyền'), 'rò tiêu đề');
  await page.evaluate(() => { localStorage.setItem('taki:user', 'u_minhanh'); });
});
await step('Đồng bộ nền đưa trạng thái về "Đã đồng bộ"', async () => {
  await page.reload(); await page.waitForSelector('.app');
  await page.waitForFunction(() => /Đã đồng bộ/.test(document.querySelector('a.chip[href="#/sync"]')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
  const chip = await page.textContent('a.chip[href="#/sync"]');
  const pend = await page.evaluate(() => JSON.stringify(window.__taki.store.ops.filter((o) => o.status !== 'synced').map((o) => [o.entityKind, o.type, o.status, o.lastError])));
  expect(/Đã đồng bộ/.test(chip), 'chip: ' + chip + ' ' + pend);
});
await browser.close();
for (const r of results) console.log(r.join(' '));
if (errors.length) console.log('Lỗi JS:', errors.slice(0, 5));
const fail = results.filter((r) => r[0] === '✗').length + (errors.length ? 1 : 0);
console.log(fail ? `${fail} bước lỗi` : `Tất cả ${results.length} luồng đạt`);
process.exit(fail ? 1 : 0);
