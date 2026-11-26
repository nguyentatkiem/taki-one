#!/usr/bin/env node
/**
 * Tạo .env cho TAKI ONE lần đầu: khoá cầu nối chung và tài khoản quản trị.
 * Không in mật khẩu ra màn hình; mở file .env để xem. Chạy lại không ghi đè giá trị đã có.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const file = join(ROOT, ".env");
const current = existsSync(file) ? readFileSync(file, "utf8") : "";
const has = (k) => new RegExp(`^${k}=.+`, "m").test(current);
const lines = [];
const add = (k, v, note) => { if (!has(k)) lines.push(`${note ? `# ${note}\n` : ""}${k}=${v}`); };

add("TAKI_ONE_SECRET", randomBytes(32).toString("hex"), "Khoá HMAC chung giữa vỏ và 9 hệ thống. Đổi khoá thì chạy lại npm run up.");
add("TAKI_ONE_ADMIN_NAME", '"Nguyễn Tất Kiểm"', "Tài khoản quản trị TAKI ONE (chỉ dùng lần đầu để tạo .data/users.json)");
add("TAKI_ONE_ADMIN_EMAIL", "admin@taki.one");
add("TAKI_ONE_ADMIN_PASSWORD", randomBytes(9).toString("base64url"));
add("TAKI_ONE_PORT", "4100");

if (lines.length) {
  writeFileSync(file, (current && !current.endsWith("\n") ? current + "\n" : current) + lines.join("\n") + "\n");
  chmodSync(file, 0o600);
  console.log(`Đã ghi ${lines.length} biến vào ${file}. Mở file này để xem email và mật khẩu quản trị.`);
} else {
  console.log(`.env đã đủ biến, không thay đổi (${file}).`);
}
