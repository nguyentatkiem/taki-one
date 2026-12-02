// AC18 (Linux): cài sạch .deb → chạy → nâng cấp giữ dữ liệu → gỡ cài (dữ liệu người dùng được giữ).
const { _electron } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const assert = (c, m) => { if (!c) throw new Error(m); };
const [, , debOld, debNew] = process.argv;
const BIN = '/opt/TAKI ONE NOTE/taki-one-note-desktop';
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'taki-installed-'));
const sh = (cmd, args) => execFileSync(cmd, args, { stdio: 'pipe' }).toString();
const run = async (fn) => { const app = await _electron.launch({ executablePath: BIN, args: ['--no-sandbox'], env: { ...process.env, TAKI_NOTE_USER_DATA: userData } }); const w = await app.firstWindow(); await w.waitForSelector('.app', { timeout: 40000 }); try { return await fn(w, app); } finally { await app.close(); } };
(async () => {
  const out = [];
  try { sh('apt-get', ['remove', '-y', 'taki-one-note-desktop']); } catch {}
  assert(!fs.existsSync(BIN), 'máy phải sạch trước khi cài');
  sh('apt-get', ['install', '-y', '--no-install-recommends', path.resolve(debOld)]);
  assert(fs.existsSync(BIN), 'cài xong phải có tệp chạy');
  out.push('✓ cài sạch ' + path.basename(debOld) + ' → ' + sh('dpkg-query', ['-W', '-f=${Version}', 'taki-one-note-desktop']));
  await run(async (w) => { await w.evaluate(() => window.__taki.store.patch('it_page_sop_onboarding', { title: 'Dữ liệu trước khi nâng cấp' })); await w.waitForTimeout(800); });
  out.push('✓ chạy bản đã cài, ghi dữ liệu');
  sh('apt-get', ['install', '-y', '--no-install-recommends', path.resolve(debNew)]);
  const v = sh('dpkg-query', ['-W', '-f=${Version}', 'taki-one-note-desktop']);
  const title = await run((w) => w.evaluate(() => window.__taki.store.get('it_page_sop_onboarding').title));
  assert(title === 'Dữ liệu trước khi nâng cấp', 'mất dữ liệu sau nâng cấp: ' + title);
  out.push('✓ nâng cấp lên ' + v + ', dữ liệu cũ mở được');
  sh('apt-get', ['remove', '-y', 'taki-one-note-desktop']);
  assert(!fs.existsSync(BIN), 'gỡ cài phải xóa tệp chạy');
  assert(fs.existsSync(path.join(userData, 'IndexedDB')), 'gỡ cài không được xóa dữ liệu người dùng');
  out.push('✓ gỡ cài: xóa ứng dụng, giữ dữ liệu người dùng');
  console.log(out.join('\n')); console.log('AC18 Linux: đạt');
})().catch((e) => { console.error('✗', e.message); process.exit(1); });
