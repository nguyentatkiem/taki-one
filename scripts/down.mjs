#!/usr/bin/env node
/** Tắt các tiến trình do npm run up bật (theo .data/pids.json). Không đụng tiến trình khác, không tắt Postgres Docker. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const PIDS = join(resolve(import.meta.dirname, ".."), ".data/pids.json");
if (!existsSync(PIDS)) { console.log("Không có tiến trình nào do TAKI ONE bật."); process.exit(0); }
const pids = JSON.parse(readFileSync(PIDS, "utf8"));
const only = process.argv.slice(2);
for (const [key, pid] of Object.entries(pids)) {
  if (only.length && !only.some((o) => key === o || key.startsWith(`${o}-`))) continue;
  try { process.kill(-pid, "SIGTERM"); console.log(`  tắt ${key} (pid ${pid})`); }
  catch { try { process.kill(pid, "SIGTERM"); console.log(`  tắt ${key} (pid ${pid})`); } catch { console.log(`  ${key}: đã dừng từ trước`); } }
  delete pids[key];
}
writeFileSync(PIDS, JSON.stringify(pids, null, 2));
