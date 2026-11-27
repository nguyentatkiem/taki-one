import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBrain } from "../shell/brain.mjs";
import { createFeedback } from "../shell/feedback.mjs";

const dir = mkdtempSync(join(tmpdir(), "brain-test-"));
// Lệnh claude giả: kiểm cờ cách ly, đọc system prompt, trả JSON như claude -p
const fake = join(dir, "fake-claude.mjs");
writeFileSync(fake, `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const a = process.argv.slice(2);
const need = ["-p", "--setting-sources", "--tools", "--system-prompt-file", "--no-session-persistence", "--exclude-dynamic-system-prompt-sections"];
if (!process.env.CLAUDE_CONFIG_DIR || !process.env.CLAUDE_CONFIG_DIR.includes("taki-one-ai-")) { console.log(JSON.stringify({ is_error: true, result: "thiếu thư mục cấu hình riêng" })); process.exit(0); }
if (need.some((f) => !a.includes(f)) || a[a.indexOf("--setting-sources") + 1] !== "" || a[a.indexOf("--tools") + 1] !== "") { console.log(JSON.stringify({ is_error: true, result: "thiếu cờ cách ly" })); process.exit(0); }
const sys = readFileSync(a[a.indexOf("--system-prompt-file") + 1], "utf8");
let q = ""; process.stdin.on("data", (d) => (q += d)); process.stdin.on("end", () => {
  const hit = sys.includes("COACH-AI") && sys.includes("80.000.000");
  console.log(JSON.stringify({ is_error: false, result: hit ? "Coaching AI giá 80.000.000 VND/gói [N1]. [[mở:crm:/products]]" : "Chưa có dữ liệu [env:" + (process.env.ANTHROPIC_BASE_URL ? "leak" : "ok") + "]" }));
});
`);
chmodSync(fake, 0o755);
process.env.TAKI_ONE_CLAUDE_BIN = fake;
delete process.env.ANTHROPIC_API_KEY;

const items = {
  crm: [{ id: "p1", kind: "product", title: "Coaching AI doanh nghiệp (COACH-AI)", text: "SKU: COACH-AI / Giá niêm yết hiện hành: 80.000.000 VND/gói, chưa gồm VAT", status: "active", source: "Danh mục CRM", path: "/products?product=p1", demo: true }],
  knowledge: [{ id: "d1", kind: "dna", title: "Giá trị cung cấp", text: "Giá lấy từ hệ nghiệp vụ có thẩm quyền", status: "verified", source: "DNA-003", path: "/dna", demo: true }]
};
const callApp = async (port, { path }) => ({ status: 200, body: { items: port === 1 ? items.crm : items.knowledge } });
const brain = createBrain({ dataDir: dir, secret: "x".repeat(40), modules: [{ id: "knowledge", apiPort: 2 }, { id: "crm", apiPort: 1 }], callApp, appEmailFor: () => "a@b" });
const user = { email: "ceo@x", name: "CEO", role: "owner" };

test("đồng bộ + hỏi: đúng mục liên quan vào prompt, cờ cách ly đủ, có nguồn", async () => {
  const r = await brain.sync(user);
  assert.deepEqual(r.map((x) => x.count), [1, 1]);
  const a = await brain.ask(user, { question: "Khoá Coaching AI giá bao nhiêu?", page: "test", history: [], liveMetrics: "", approvalsLine: "" });
  assert.match(a.answer, /80\.000\.000/);
  assert.equal(a.sources[0].title, "Coaching AI doanh nghiệp (COACH-AI)");
});

test("👎 tạo bài học chờ duyệt; duyệt xong thì dùng ở lần hỏi sau", async () => {
  const a = await brain.ask(user, { question: "Sứ mệnh công ty là gì?", page: "t", history: [], liveMetrics: "", approvalsLine: "" });
  assert.match(a.answer, /env:ok/); // không rò ANTHROPIC_BASE_URL sang tiến trình con
  const v = brain.vote(user, { id: a.id, vote: "down", correction: "Thắp lửa hoài bão" });
  assert.equal(v.lesson.status, "pending");
  const b2 = await brain.ask(user, { question: "Câu khác", page: "t", history: [], liveMetrics: "", approvalsLine: "" });
  const v2 = brain.vote(user, { id: b2.id, vote: "down" });
  assert.throws(() => brain.decideLesson(user, v2.lesson.id, "approved", " "), /Cần ghi câu trả lời đúng/);
  brain.decideLesson(user, v.lesson.id, "approved", "Thắp lửa hoài bão");
  const s = brain.stats();
  assert.equal(s.counts.lessons, 1);
});

test("nạp tay cắt đoạn và gỡ được", () => {
  const long = Array.from({ length: 6 }, (_, i) => `Đoạn ${i} ` + "nội dung ".repeat(60)).join("\n\n");
  const r = brain.upload(user, { kind: "dna", title: "Sổ tay", text: long });
  assert.ok(r.parts >= 2);
  assert.equal(brain.archiveUpload(r.group), r.parts);
  assert.throws(() => brain.upload(user, { kind: "x", title: "a", text: "b".repeat(30) }));
});

test("góp ý: bắt buộc loại, chuyển trạng thái đúng thứ tự, cần ghi chú khi xử lý xong", () => {
  const F = createFeedback({ dataDir: dir });
  assert.throws(() => F.add(user, { rating: 3 }));
  const it = F.add(user, { module: "orders", path: "/reconciliation", kind: "idea", rating: 4, text: "Thêm xuất Excel" });
  assert.throws(() => F.move(user, it.id, "verified"));
  F.move(user, it.id, "doing");
  assert.throws(() => F.move(user, it.id, "done", ""));
  F.move(user, it.id, "done", "Đã thêm nút");
  F.move(user, it.id, "verified");
  const s = F.stats();
  assert.equal(s.byStatus.verified, 1);
  assert.equal(s.pages[0].path, "/reconciliation");
});

test.after(() => rmSync(dir, { recursive: true, force: true }));
