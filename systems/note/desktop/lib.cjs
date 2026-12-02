// Hàm thuần (kiểm thử được không cần Electron)
const fs = require('node:fs');
const path = require('node:path');

/** "Ctrl+Shift+4" → "CommandOrControl+Shift+4" (Electron accelerator). */
function toAccelerator(hk) {
  return String(hk).split('+').map((p) => p.trim()).filter(Boolean).map((p) => {
    const k = p.toLowerCase();
    if (k === 'ctrl' || k === 'cmd' || k === 'command' || k === 'commandorcontrol') return 'CommandOrControl';
    if (k === 'alt' || k === 'option') return 'Alt';
    if (k === 'shift') return 'Shift';
    return p.length === 1 ? p.toUpperCase() : p;
  }).join('+');
}

/**
 * Chỉ nhận thư mục trống hoặc thư mục dữ liệu TAKI ONE NOTE đã có (có dấu hiệu của Chromium profile),
 * để không ghi đè dữ liệu khác của người dùng.
 */
function checkDataDir(dir) {
  if (!fs.existsSync(dir)) return { ok: true, fresh: true };
  const entries = fs.readdirSync(dir).filter((n) => !n.startsWith('.'));
  if (!entries.length) return { ok: true, fresh: true };
  const looksLikeProfile = ['IndexedDB', 'Local Storage', 'Preferences'].some((n) => fs.existsSync(path.join(dir, n)));
  if (looksLikeProfile) return { ok: true, fresh: false };
  return { ok: false, error: 'Thư mục đã có tệp khác. Hãy chọn thư mục trống hoặc thư mục dữ liệu TAKI ONE NOTE cũ để tránh ghi đè.' };
}

module.exports = { toAccelerator, checkDataDir };
