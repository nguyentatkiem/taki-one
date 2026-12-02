// TAKI ONE NOTE desktop (Electron). Nạp bản web đã build qua giao thức riêng taki:// (origin ổn định cho IndexedDB),
// thêm năng lực hệ điều hành: phím tắt chụp toàn cục, chụp màn hình/cửa sổ, chọn thư mục dữ liệu.
const { app, BrowserWindow, globalShortcut, desktopCapturer, ipcMain, protocol, net, screen, dialog, systemPreferences, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { toAccelerator, checkDataDir } = require('./lib.cjs');

const DIST = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'dist');
const CONFIG = path.join(app.getPath('appData'), 'taki-one-note-desktop.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } };
const writeCfg = (c) => { fs.mkdirSync(path.dirname(CONFIG), { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2)); };

// Thư mục dữ liệu do người dùng chọn (phải đặt trước khi app ready)
const cfg = readCfg();
if (cfg.dataDir) app.setPath('userData', cfg.dataDir);
if (process.env.TAKI_NOTE_USER_DATA) app.setPath('userData', process.env.TAKI_NOTE_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: 'taki', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

let win = null;
let hotkey = cfg.hotkey ?? 'CommandOrControl+Shift+4';

let registered = null;
function registerHotkey(hk) {
  const acc = toAccelerator(hk);
  if (registered === acc) return { ok: true, accelerator: acc, conflict: false };
  let ok = false;
  try { ok = globalShortcut.register(acc, () => captureAndSend('hotkey')); } catch { ok = false; }
  // Hệ điều hành/ứng dụng khác đang giữ tổ hợp → báo xung đột, giữ phím cũ
  if (ok) { if (registered) globalShortcut.unregister(registered); registered = acc; }
  return { ok, accelerator: acc, conflict: !ok };
}

async function grabScreens() {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    return { error: 'permission', guide: 'macOS: Cài đặt hệ thống → Quyền riêng tư & Bảo mật → Ghi màn hình → bật TAKI ONE NOTE, rồi mở lại ứng dụng.' };
  }
  const displays = screen.getAllDisplays();
  const maxW = Math.max(...displays.map((d) => Math.round(d.size.width * d.scaleFactor)));
  const maxH = Math.max(...displays.map((d) => Math.round(d.size.height * d.scaleFactor)));
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxW, height: maxH } });
  // Ghép nguồn với màn hình theo display_id để biết tỉ lệ DPI từng màn
  return { screens: sources.map((s) => { const d = displays.find((x) => String(x.id) === s.display_id) ?? displays[0]; return { id: s.id, name: s.name, scaleFactor: d.scaleFactor, bounds: d.bounds, png: s.thumbnail.toPNG() }; }) };
}

async function grabWindows() {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1200 }, fetchWindowIcons: false });
  return sources.filter((s) => !s.thumbnail.isEmpty()).map((s) => ({ id: s.id, name: s.name, png: s.thumbnail.toPNG() }));
}

async function captureAndSend(trigger) {
  if (!win) return;
  const r = await grabScreens();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  win.webContents.send('taki:native-capture', { trigger, ...r });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 900, minHeight: 600, title: 'TAKI ONE NOTE', show: !process.env.TAKI_NOTE_HIDDEN,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // Liên kết ngoài mở bằng trình duyệt hệ thống, không mở cửa sổ mới trong app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('taki://')) e.preventDefault(); });
  win.loadURL('taki://app/index.html');
}

app.whenReady().then(() => {
  protocol.handle('taki', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(fs.existsSync(file) ? file : path.join(DIST, 'index.html')).toString());
  });
  ipcMain.handle('taki:capture-screens', () => grabScreens());
  ipcMain.handle('taki:capture-windows', () => grabWindows());
  ipcMain.handle('taki:set-hotkey', (_e, hk) => { const r = registerHotkey(hk); if (r.ok) { hotkey = hk; writeCfg({ ...readCfg(), hotkey: hk }); } return r; });
  ipcMain.handle('taki:info', () => ({ platform: process.platform, dataDir: app.getPath('userData'), hotkey, version: app.getVersion(), session: process.env.XDG_SESSION_TYPE ?? null }));
  ipcMain.handle('taki:choose-data-dir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Chọn thư mục dữ liệu TAKI ONE NOTE', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const check = checkDataDir(r.filePaths[0]);
    if (!check.ok) return check;
    writeCfg({ ...readCfg(), dataDir: r.filePaths[0] });
    return { ok: true, restart: true, dataDir: r.filePaths[0] };
  });
  ipcMain.handle('taki:relaunch', () => { app.relaunch(); app.exit(0); });
  // getDisplayMedia trong ứng dụng (dùng cho chụp cuộn): cấp màn hình chính; trên macOS dùng hộp chọn của hệ thống
  require('electron').session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const primary = String(screen.getPrimaryDisplay().id);
      cb({ video: sources.find((s) => s.display_id === primary) ?? sources[0] });
    } catch { cb({}); }
  }, { useSystemPicker: true });
  createWindow();
  const r = registerHotkey(hotkey);
  if (!r.ok) win.webContents.once('did-finish-load', () => win.webContents.send('taki:hotkey-conflict', r));
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
