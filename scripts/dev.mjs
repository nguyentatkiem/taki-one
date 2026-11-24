#!/usr/bin/env node
/**
 * Chạy API (3891) + web (3890) cùng lúc. --prod: build web rồi chạy bản production.
 * Bản demo dùng PGlite nhúng (.data/pglite), tự nạp dữ liệu minh hoạ lần đầu, worker chạy trong API.
 */
import { spawn } from "node:child_process";

const prod = process.argv.includes("--prod");
const procs = [];
function run(name, cmd, args, env = {}) {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env }, shell: false });
  const tag = (s) => s.toString().split("\n").filter(Boolean).map((l) => `[${name}] ${l}`).join("\n");
  p.stdout.on("data", (d) => console.log(tag(d)));
  p.stderr.on("data", (d) => console.error(tag(d)));
  p.on("exit", (code) => {
    console.log(`[${name}] thoát (${code})`);
    for (const o of procs) if (o !== p) o.kill("SIGTERM");
    process.exit(code ?? 0);
  });
  procs.push(p);
}
run("api", "pnpm", ["--filter", "@taki/api", prod ? "start" : "dev"]);
run("web", "pnpm", ["--filter", "@taki/web", prod ? "start" : "dev"]);
const stop = () => { for (const p of procs) p.kill("SIGTERM"); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
