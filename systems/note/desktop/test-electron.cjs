// Kiểm thử ứng dụng desktop thật (Electron + Playwright) trong màn hình ảo Xvfb.
const { _electron } = require('playwright');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { toAccelerator, checkDataDir } = require('./lib.cjs');
const assert = (c, m) => { if (!c) throw new Error(m); };
(async () => {
  const results = [];
  const step = async (name, fn) => { try { await fn(); results.push('✓ ' + name); } catch (e) { results.push('✗ ' + name + ' — ' + e.message); } };
  await step('lib: đổi phím tắt sang accelerator, chặn thư mục dữ liệu lạ', async () => {
    assert(toAccelerator('Ctrl+Shift+4') === 'CommandOrControl+Shift+4', 'accelerator');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-')); assert(checkDataDir(d).ok, 'thư mục trống phải nhận');
    fs.writeFileSync(path.join(d, 'luong.xlsx'), 'x'); assert(!checkDataDir(d).ok, 'thư mục có tệp lạ phải từ chối');
    fs.mkdirSync(path.join(d, 'IndexedDB')); assert(checkDataDir(d).ok, 'profile cũ phải nhận');
  });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'taki-desk-'));
  const launch = () => _electron.launch({ executablePath: require('electron'), args: [__dirname, '--no-sandbox'], env: { ...process.env, TAKI_NOTE_USER_DATA: userData } });
  let app = await launch();
  let win = await app.firstWindow();
  await step('mở cửa sổ, nạp web qua taki://, có cầu nối desktop', async () => {
    await win.waitForSelector('.app', { timeout: 30000 });
    assert(win.url().startsWith('taki://app/'), win.url());
    const info = await win.evaluate(() => window.takiDesktop.info());
    assert(info.dataDir === userData, 'userData ' + info.dataDir);
    assert(await win.evaluate(() => typeof window.require === 'undefined'), 'không được lộ Node');
  });
  await step('chụp màn hình qua hệ điều hành (desktopCapturer) → chọn vùng → chèn', async () => {
    await win.evaluate(() => { location.hash = '#/item/it_page_sop_onboarding'; });
    await win.waitForSelector('.blk');
    const r = await win.evaluate(async () => { const x = await window.takiDesktop.captureScreens(); return { n: x.screens?.length ?? 0, err: x.error, bytes: x.screens?.[0]?.png?.length ?? 0, sf: x.screens?.[0]?.scaleFactor }; });
    assert(r.n >= 1 && r.bytes > 1000, JSON.stringify(r));
    await win.click('button:has-text("Chụp")');
    await win.click('text=Toàn màn hình');
    await win.waitForSelector('text=Xem trước chuỗi ảnh', { timeout: 15000 });
    await win.click('button:has-text("Chèn 1 ảnh")');
    await win.waitForSelector('.imgblock', { timeout: 10000 });
  });
  await step('phím tắt toàn cục: đăng ký được; tổ hợp bị giữ báo xung đột', async () => {
    const ok = await win.evaluate(() => window.takiDesktop.setHotkey('Ctrl+Shift+9'));
    assert(ok.ok, JSON.stringify(ok));
    // Một ỨNG DỤNG KHÁC (tiến trình Electron riêng) giữ tổ hợp → đăng ký phải thất bại
    const holderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'holder-'));
    fs.writeFileSync(path.join(holderDir, 'package.json'), '{"main":"h.cjs"}');
    fs.writeFileSync(path.join(holderDir, 'h.cjs'), "const {app,globalShortcut}=require('electron');app.whenReady().then(()=>{console.log('HOLD',globalShortcut.register('CommandOrControl+Shift+8',()=>{}))});");
    const holder = require('node:child_process').spawn(require('electron'), [holderDir, '--no-sandbox', '--user-data-dir=' + holderDir + '/ud'], { env: process.env });
    await new Promise((r) => { holder.stdout.on('data', (d) => { if (String(d).includes('HOLD')) r(); }); setTimeout(r, 8000); });
    const bad = await win.evaluate(() => window.takiDesktop.setHotkey('Ctrl+Shift+8'));
    console.log('XUNG_DOT', JSON.stringify(bad));
    holder.kill();
    assert(bad.conflict === true && bad.ok === false, 'không phát hiện xung đột: ' + JSON.stringify(bad));
    const still = await win.evaluate(() => window.takiDesktop.info());
    assert(still.hotkey === 'Ctrl+Shift+9', 'phải giữ phím cũ khi xung đột: ' + still.hotkey);
    // Mô phỏng nhấn phím tắt: tiến trình chính gửi ảnh chụp, web mở lớp chọn vùng
    await app.evaluate(async ({ BrowserWindow, desktopCapturer }) => { const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 800, height: 600 } }); BrowserWindow.getAllWindows()[0].webContents.send('taki:native-capture', { trigger: 'hotkey', screens: [{ id: s[0].id, name: s[0].name, scaleFactor: 1, png: s[0].thumbnail.toPNG() }] }); });
    await win.waitForSelector('.capture.fixed', { timeout: 10000 });
    await win.keyboard.press('Escape');
  });
  await step('nâng cấp giữ dữ liệu: đóng rồi mở lại, nội dung vẫn còn', async () => {
    await win.evaluate(() => { const r = window.__taki; r.store.patch('it_page_sop_onboarding', { title: 'SOP onboarding — sửa trên desktop' }); });
    await win.waitForTimeout(800);
    await app.close();
    app = await launch(); win = await app.firstWindow();
    await win.waitForSelector('.app', { timeout: 30000 });
    const t = await win.evaluate(() => window.__taki.store.get('it_page_sop_onboarding').title);
    assert(t === 'SOP onboarding — sửa trên desktop', t);
    await win.screenshot({ path: path.join(__dirname, '..', 'test/e2e/shots/desktop.png') }).catch(() => {});
  });
  await app.close();
  for (const r of results) console.log(r);
  const fail = results.filter((r) => r.startsWith('✗')).length;
  console.log(fail ? fail + ' bước lỗi' : 'Desktop: tất cả ' + results.length + ' bước đạt');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
