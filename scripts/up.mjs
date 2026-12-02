#!/usr/bin/env node
/**
 * Bật toàn bộ TAKI ONE: 9 hệ thống (API + web) và vỏ ở cổng 4100.
 *   node scripts/up.mjs            bật tất cả (build web Next.js nếu chưa build hoặc đổi origin)
 *   node scripts/up.mjs crm seo    chỉ bật các hệ thống chỉ định (vỏ luôn bật)
 *   node scripts/up.mjs --rebuild  build lại web
 * Tiến trình chạy nền, log ở .data/logs/, pid ở .data/pids.json. Tắt bằng npm run down.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join, resolve } from "node:path";
import { loadEnv } from "../shell/env.mjs";
import { MODULES, SHELL_PORT } from "../shell/registry.mjs";

const ROOT = resolve(import.meta.dirname, "..");
loadEnv(join(ROOT, ".env"));
const SECRET = process.env.TAKI_ONE_SECRET ?? "";
if (SECRET.length < 32) {
  console.error("Thiếu TAKI_ONE_SECRET. Chạy: npm run setup");
  process.exit(1);
}
const ORIGIN = `http://127.0.0.1:${SHELL_PORT},http://localhost:${SHELL_PORT}`;
const args = process.argv.slice(2);
const rebuild = args.includes("--rebuild");
const only = args.filter((a) => !a.startsWith("--"));
const targets = MODULES.filter((m) => !only.length || only.includes(m.id));

const LOGS = join(ROOT, ".data/logs");
mkdirSync(LOGS, { recursive: true });
const PIDS = join(ROOT, ".data/pids.json");
const pids = existsSync(PIDS) ? JSON.parse(readFileSync(PIDS, "utf8")) : {};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const portBusy = (port) => new Promise((res) => {
  const s = net.connect({ host: "127.0.0.1", port }, () => { s.destroy(); res(true); });
  s.on("error", () => res(false));
});
const env = { ...process.env, TAKI_ONE_SECRET: SECRET, TAKI_ONE_ORIGIN: ORIGIN };
delete env.NODE_ENV; // API demo dùng cookie không secure trên http://127.0.0.1

function start(key, cwd, cmd, cmdArgs) {
  if (pids[key] && alive(pids[key])) return console.log(`  ${key}: đang chạy (pid ${pids[key]})`);
  const out = openSync(join(LOGS, `${key}.log`), "a");
  const p = spawn(cmd, cmdArgs, { cwd, env, detached: true, stdio: ["ignore", out, out] });
  p.unref();
  pids[key] = p.pid;
  console.log(`  ${key}: bật (pid ${p.pid}) · log .data/logs/${key}.log`);
}

function buildNext(m) {
  const dir = join(ROOT, "systems", m.dir, "apps/web");
  const stamp = join(dir, ".next/.taki-one-origin");
  if (!rebuild && existsSync(join(dir, ".next/BUILD_ID")) && existsSync(stamp) && readFileSync(stamp, "utf8") === ORIGIN) return true;
  console.log(`  ${m.id}: build web Next.js (lần đầu mất 1–3 phút)…`);
  const r = spawnSync("pnpm", ["--filter", "@taki/web", "build"], { cwd: join(ROOT, "systems", m.dir), env, stdio: ["ignore", openSync(join(LOGS, `${m.id}-build.log`), "w"), openSync(join(LOGS, `${m.id}-build.log`), "a")] });
  if (r.status !== 0) { console.error(`  ${m.id}: build lỗi, xem .data/logs/${m.id}-build.log`); return false; }
  writeFileSync(stamp, ORIGIN);
  return true;
}

console.log(`TAKI ONE · bật ${targets.length} hệ thống`);
for (const m of targets) {
  const cwd = join(ROOT, "systems", m.dir);
  const busy = [];
  for (const [kind, port] of [["api", m.apiPort], ["web", m.webPort]]) {
    if (pids[`${m.id}-${kind}`] && alive(pids[`${m.id}-${kind}`])) continue;
    if (await portBusy(port)) busy.push(`${kind} :${port}`);
  }
  if (busy.length) { console.warn(`  ${m.id}: BỎ QUA, cổng đang bị tiến trình khác giữ (${busy.join(", ")}). Tắt bản cũ của app rồi chạy lại.`); continue; }
  if (m.kind === "note") {
    // TAKI ONE NOTE: dịch vụ đồng bộ (cầu nối TAKI ONE) + web Vite tĩnh
    if (!existsSync(join(cwd, "node_modules"))) spawnSync("npm", ["ci"], { cwd, stdio: "inherit" });
    const built = existsSync(join(cwd, "dist/index.html")) && existsSync(join(cwd, "dist-server/main.js"));
    if (rebuild || !built) { console.log("  note: build web + dịch vụ…"); spawnSync("npm", ["run", "build"], { cwd, env, stdio: "ignore" }); spawnSync("npm", ["run", "build:server"], { cwd, env, stdio: "ignore" }); }
    start(`${m.id}-api`, cwd, process.execPath, ["dist-server/main.js"]);
    start(`${m.id}-web`, cwd, "npx", ["vite", "preview", "--port", String(m.webPort), "--strictPort", "--host", "127.0.0.1"]);
  } else if (m.kind === "next") {
    if (!existsSync(join(cwd, "node_modules"))) spawnSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], { cwd, stdio: "inherit" });
    start(`${m.id}-api`, cwd, "pnpm", ["--filter", "@taki/api", "start"]);
    if (buildNext(m)) start(`${m.id}-web`, cwd, "pnpm", ["--filter", "@taki/web", "start"]);
  } else {
    // TAKI VIDEO AGENT: Postgres Docker + API + worker + web Vite
    if (!(await portBusy(5495))) {
      const db = spawnSync("docker", ["compose", "up", "-d", "db"], { cwd, stdio: "ignore" });
      if (db.status !== 0) spawnSync("docker", ["start", "taki-video-agent-db"], { stdio: "ignore" });
      if (!(await portBusy(5495))) console.warn("  video: Postgres cổng 5495 chưa chạy. Mở Docker Desktop rồi chạy lại.");
    }
    if (!existsSync(join(cwd, ".env"))) console.warn("  video: thiếu systems/video/.env (chép từ .env.example rồi điền).");
    start(`${m.id}-api`, cwd, "pnpm", ["--filter", "@tva/api", "start"]);
    start(`${m.id}-worker`, cwd, "pnpm", ["--filter", "@tva/worker", "start"]);
    start(`${m.id}-web`, cwd, "pnpm", ["--filter", "@tva/web", "dev"]);
  }
  writeFileSync(PIDS, JSON.stringify(pids, null, 2));
}

if (pids.shell && alive(pids.shell)) console.log(`  shell: đang chạy (pid ${pids.shell})`);
else if (await portBusy(SHELL_PORT)) console.warn(`  shell: cổng ${SHELL_PORT} đang bị tiến trình khác giữ.`);
else start("shell", ROOT, process.execPath, ["shell/server.mjs"]);
writeFileSync(PIDS, JSON.stringify(pids, null, 2));

// Chờ API sẵn sàng tối đa 90 giây
const deadline = Date.now() + 90_000;
const pending = new Set(targets.map((m) => m.id));
while (pending.size && Date.now() < deadline) {
  for (const id of [...pending]) {
    const m = MODULES.find((x) => x.id === id);
    if ((await portBusy(m.apiPort)) && (await portBusy(m.webPort))) pending.delete(id);
  }
  if (pending.size) await new Promise((r) => setTimeout(r, 1500));
}
console.log(pending.size ? `Chưa lên sau 90 giây: ${[...pending].join(", ")} (xem log)` : "Cả hệ thống đã lên.");
console.log(`Mở http://127.0.0.1:${SHELL_PORT}`);
