// Smoke test giao diện thật: mở từng màn, bắt lỗi console/JS, chụp ảnh màn hình.
import { createRequire } from 'node:module';
let chromium;
try { ({ chromium } = await import('playwright')); } catch { ({ chromium } = createRequire(import.meta.url)('playwright')); }
const BASE = process.env.BASE ?? 'http://127.0.0.1:3960/';
const OUT = process.env.OUT ?? 'test/e2e/shots';
import fs from 'node:fs';
fs.mkdirSync(OUT, { recursive: true });
const routes = process.argv.slice(2).length ? process.argv.slice(2) : ['home', 'item/it_page_sop_onboarding', 'item/it_board_landing', 'item/it_map_agent', 'item/it_db_kho_sop', 'inbox', 'search?q=chao mung', 'tasks', 'notifications', 'approvals', 'files', 'trash', 'settings', 'admin', 'members', 'sync', 'automation', 'integrations', 'import', 'templates', 'ask', 'capture', 'scan', 'graph', 'item/it_page_hop_tuan', 'item/it_proj_ai', 'item/it_page_sop_onboarding/share', 'onboarding'];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.goto(BASE);
await page.waitForSelector('.app, .splash', { timeout: 15000 });
let fail = 0;
for (const r of routes) {
  const before = errors.length;
  await page.evaluate((h) => { location.hash = '#/' + h; }, r);
  await page.waitForTimeout(600);
  const name = r.replace(/[^a-z0-9]+/gi, '_');
  await page.screenshot({ path: `${OUT}/${name}.png` });
  const ok = errors.length === before;
  if (!ok) fail++;
  console.log(`${ok ? '✓' : '✗'} #/${r}${ok ? '' : ' → ' + errors.slice(before).join(' | ')}`);
}
await browser.close();
console.log(fail ? `${fail} màn có lỗi` : 'Tất cả màn mở không lỗi');
process.exit(fail ? 1 : 0);
