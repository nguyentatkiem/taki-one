#!/usr/bin/env node
/** Chạy test của vỏ và của từng hệ thống trong systems/. In bảng kết quả; mã thoát khác 0 nếu có hệ thống lỗi. */
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { MODULES } from "../shell/registry.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const only = process.argv.slice(2);
const rows = [];
const run = (name, cwd, cmd, args) => {
  const t = Date.now();
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, FORCE_COLOR: "0" } });
  const out = `${r.stdout}\n${r.stderr}`;
  const m = out.match(/Tests\s+(\d+ passed[^\n]*)/) ?? out.match(/# pass (\d+)/);
  rows.push({ name, ok: r.status === 0, detail: m ? m[1] : r.status === 0 ? "pass" : out.split("\n").filter((l) => /fail|error/i.test(l)).slice(0, 3).join(" | "), s: Math.round((Date.now() - t) / 1000) });
  console.log(`${r.status === 0 ? "✓" : "✗"} ${name} (${rows.at(-1).s}s) ${rows.at(-1).detail}`);
};
if (!only.length || only.includes("shell")) run("shell", ROOT, process.execPath, ["--test", "test/*.test.mjs"]);
const skipped = [];
for (const m of MODULES) {
  if (only.length && !only.includes(m.id)) continue;
  // Video cần Postgres thật (docker compose trong systems/video). Thiếu cấu hình thì báo bỏ qua rõ ràng, không báo đỏ.
  if (m.id === "video" && !process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL) {
    skipped.push(m.id);
    console.log("⊘ video bỏ qua: cần Postgres — chạy `docker compose up -d` trong systems/video rồi đặt TEST_DATABASE_URL");
    continue;
  }
  run(m.id, join(ROOT, "systems", m.dir), "pnpm", ["test"]);
}
// TAKI ONE NOTE dùng npm (chưa có trong registry của vỏ).
if (!only.length || only.includes("note")) run("note", join(ROOT, "systems", "note"), "npm", ["test"]);
const bad = rows.filter((r) => !r.ok);
console.log(bad.length ? `\n${bad.length} phần lỗi: ${bad.map((r) => r.name).join(", ")}` : `\nTất cả ${rows.length} phần pass.${skipped.length ? ` Bỏ qua: ${skipped.join(", ")}.` : ""}`);
process.exit(bad.length ? 1 : 0);
