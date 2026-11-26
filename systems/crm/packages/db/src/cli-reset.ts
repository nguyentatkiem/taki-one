/** Xoá dữ liệu PGlite demo và nạp lại dữ liệu mô phỏng. Không chạy trên DATABASE_URL thật. */
import { rmSync, existsSync } from "node:fs";
import { resolve, basename } from "node:path";
import { openDb } from "./client";
import { seedFixtures } from "./seed";

const dir = resolve(process.env.PGLITE_DIR ?? resolve(import.meta.dirname, "../../../.data/pglite"));
if (process.env.DATABASE_URL) {
  console.error("Từ chối reset: DATABASE_URL đang trỏ tới Postgres thật. Reset chỉ dành cho PGlite demo.");
  process.exit(1);
}
if (basename(dir) !== "pglite") {
  console.error(`Từ chối reset: thư mục dữ liệu phải tên 'pglite' (nhận: ${dir})`);
  process.exit(1);
}
if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
const t0 = Date.now();
const db = await openDb({ dataDir: dir });
const r = await seedFixtures(db);
await db.close();
console.log(`Đã nạp lại dữ liệu mô phỏng: ${r.rows} dòng / ${r.tables} bảng trong ${Date.now() - t0} ms → ${dir}`);
