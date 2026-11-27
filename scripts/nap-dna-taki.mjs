#!/usr/bin/env node
/**
 * Nạp DNA thật của TAKI từ 2 skill trên máy (taki-business-dna, taki-dna) vào bộ não trợ lý TAKI ONE.
 * Mỗi mục "## …" thành một tài liệu riêng; TẤT CẢ gắn nhãn CHƯA CHỐT vì skill ghi rõ nhiều số/giá chờ CEO xác nhận.
 * Chạy lại an toàn: gỡ bản nạp cũ cùng nguồn trước khi nạp bản mới.
 *   node scripts/nap-dna-taki.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readJsonFile, writeJsonFile } from "../shell/store.mjs";
import { createBrain } from "../shell/brain.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DATA = process.env.TAKI_ONE_DATA_DIR ?? join(ROOT, ".data");
const SK = join(homedir(), ".claude/skills");
const SOURCES = [
  { file: join(SK, "taki-business-dna/SKILL.md"), label: "Skill taki-business-dna", kind: "dna", prefix: "TAKI Business DNA" },
  { file: join(SK, "taki-dna/SKILL.md"), label: "Skill taki-dna", kind: "dna", prefix: "TAKI DNA" },
  { file: join(SK, "taki-dna/references/san-pham.md"), label: "Skill taki-dna", kind: "product", prefix: "Danh mục sản phẩm TAKI" },
  { file: join(SK, "taki-dna/references/khach-hang.md"), label: "Skill taki-dna", kind: "dna", prefix: "Khách hàng TAKI" },
  { file: join(SK, "taki-dna/references/he-sinh-thai.md"), label: "Skill taki-dna", kind: "dna", prefix: "Hệ sinh thái TAKI" },
  { file: join(SK, "taki-dna/references/giong-thuong-hieu.md"), label: "Skill taki-dna", kind: "dna", prefix: "Giọng thương hiệu TAKI" }
];

const brain = createBrain({ dataDir: DATA, secret: "x", modules: [], callApp: async () => ({ status: 404 }), appEmailFor: () => null });
const FILE = join(DATA, "brain.json");
const b = readJsonFile(FILE, { sources: {}, uploads: [], lessons: [] });
const labels = new Set(SOURCES.map((s) => s.label));
let removed = 0;
for (const u of b.uploads) if (!u.archived && labels.has(u.sourceLabel)) { u.archived = true; removed++; }
writeJsonFile(FILE, b);

const user = { name: "Nạp DNA tự động", email: "system@taki.one" };
let n = 0, parts = 0;
for (const s of SOURCES) {
  if (!existsSync(s.file)) { console.log(`Bỏ qua (không có file): ${s.file}`); continue; }
  const raw = readFileSync(s.file, "utf8").replace(/^---[\s\S]*?\n---\n/, ""); // bỏ frontmatter
  const sections = raw.split(/\n(?=## )/).map((x) => x.trim()).filter((x) => x.length > 80);
  for (const sec of sections) {
    const head = (sec.match(/^#+\s*(.+)/)?.[1] ?? "Tổng quan").replace(/[⚠️]/g, "").trim().slice(0, 120);
    const r = brain.upload(user, { kind: s.kind, title: `${s.prefix} · ${head}`, text: sec.slice(0, 60000), unconfirmed: true, sourceLabel: s.label });
    n++; parts += r.parts;
  }
}
console.log(`Đã gỡ ${removed} đoạn cũ, nạp ${n} mục (${parts} đoạn), tất cả gắn nhãn CHƯA CHỐT.`);
