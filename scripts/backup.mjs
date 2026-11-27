#!/usr/bin/env node
/**
 * Sao lưu TAKI ONE: dữ liệu vỏ (.data, bỏ log), dữ liệu PGlite của 8 hệ (systems/<hệ>/.data), và pg_dump cơ sở dữ liệu Video.
 * Mỗi lần ra một thư mục ~/TAKI-ONE-backups/YYYY-MM-DD_HHMM, giữ 14 bản mới nhất.
 *   node scripts/backup.mjs            (đổi nơi lưu: TAKI_ONE_BACKUP_DIR=…)
 * Lưu ý: PGlite được nén khi đang chạy; muốn bản chắc chắn nhất thì chạy lúc vắng người (lịch tự động 02:00).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const BASE = process.env.TAKI_ONE_BACKUP_DIR ?? join(homedir(), "TAKI-ONE-backups");
const stamp = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 16).replace("T", "_").replace(":", "");
const OUT = join(BASE, stamp);
mkdirSync(OUT, { recursive: true });
const report = [];
const tar = (name, cwd, what, extra = []) => {
  const r = spawnSync("tar", ["-czf", join(OUT, `${name}.tgz`), ...extra, what], { cwd });
  report.push(`${name}: ${r.status === 0 ? `${(statSync(join(OUT, `${name}.tgz`)).size / 1e6).toFixed(1)} MB` : `LỖI ${String(r.stderr).slice(0, 120)}`}`);
};
tar("shell", ROOT, ".data", ["--exclude", ".data/logs"]);
for (const sys of readdirSync(join(ROOT, "systems"))) {
  if (existsSync(join(ROOT, "systems", sys, ".data"))) tar(sys, join(ROOT, "systems", sys), ".data");
}
// Video: Postgres trong Docker
const env = existsSync(join(ROOT, "systems/video/.env")) ? readFileSync(join(ROOT, "systems/video/.env"), "utf8") : "";
const url = env.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim();
if (url) {
  const r = spawnSync("docker", ["exec", "taki-video-agent-db", "pg_dump", "--no-owner", "-Fc", url.replace("127.0.0.1:5495", "127.0.0.1:5432")], { maxBuffer: 1 << 30 });
  if (r.status === 0) { writeFileSync(join(OUT, "video.pgdump"), r.stdout); report.push(`video: ${(r.stdout.length / 1e6).toFixed(1)} MB`); }
  else report.push(`video: LỖI ${String(r.stderr).slice(0, 160)}`);
}
writeFileSync(join(OUT, "README.txt"), `Bản sao lưu TAKI ONE ${stamp}\n${report.join("\n")}\n\nKhôi phục một hệ: tắt hệ (npm run down), giải nén <hệ>.tgz vào systems/<hệ>/, bật lại.\nKhôi phục Video: docker exec -i taki-video-agent-db pg_restore --clean --no-owner -d <DATABASE_URL> < video.pgdump\n`);
// Giữ 14 bản mới nhất
const all = readdirSync(BASE).filter((d) => /^\d{4}-\d{2}-\d{2}_\d{4}$/.test(d)).sort();
for (const d of all.slice(0, Math.max(0, all.length - 14))) rmSync(join(BASE, d), { recursive: true, force: true });
console.log(`Sao lưu xong: ${OUT}\n${report.join("\n")}`);
if (report.some((x) => x.includes("LỖI"))) process.exit(1);
