#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 40 màn (apps/web/lib/screens.ts) trả 200, các API đọc chính trả 200 theo vai trò,
 * và các ca quyền (admin kỹ thuật không đọc nội dung, Sales không thấy tài liệu Nhân sự, doanh nghiệp khác không thấy dữ liệu TAKI).
 * Dùng: pnpm smoke (WEB=http://127.0.0.1:3910 API=http://127.0.0.1:3911)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3910";
const API = process.env.API ?? "http://127.0.0.1:3911";
const src = readFileSync(new URL("../apps/web/lib/screens.ts", import.meta.url), "utf8");
const screens = [...src.matchAll(/code: "(M\d\d)", title: "([^"]+)", path: "([^"]+)"/g)].map((m) => ({ code: m[1], title: m[2], path: m[3] }));
const fixtures = readFileSync(new URL("../packages/fixtures/src/world.ts", import.meta.url), "utf8");
const PASSWORD = /DEMO_PASSWORD = "([^"]+)"/.exec(fixtures)[1];
const MFA = /DEMO_MFA_CODE = "([^"]+)"/.exec(fixtures)[1];

async function login(email) {
  let r = await fetch(`${API}/api/v1/auth/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }) });
  let body = await r.json();
  if (body.data?.mfa_required) {
    r = await fetch(`${API}/api/v1/auth/mfa`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge_id: body.data.challenge_id, code: MFA }) });
    body = await r.json();
  }
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error(`Không đăng nhập được ${email}: ${JSON.stringify(body).slice(0, 200)}`);
  return cookie;
}

let fail = 0;
async function check(label, url, cookie, expect = 200, init = {}) {
  const r = await fetch(url, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) }, redirect: "manual" });
  const ok = Array.isArray(expect) ? expect.includes(r.status) : r.status === expect;
  if (!ok) fail++;
  console.log(`${ok ? "✓" : "✗"} ${r.status} ${label} ${url.replace(WEB, "").replace(API, "")}`);
  return r;
}
const post = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const lananh = await login("lananh@taki.demo");
console.log(`\n40 màn (${screens.length}) với tài khoản Lan Anh:`);
for (const s of screens) await check(`${s.code} ${s.title}`, `${WEB}${s.path}`, lananh);

const reads = ["/me", "/badges", "/reference", "/library", "/collections", "/imports", "/imports/imp_001", "/duplicates", "/documents/doc_kb002", "/documents/doc_kb002/versions", "/approvals", "/releases", "/dna", "/dna/questions", "/dna/inheritance", "/sops", "/runs/run_001", "/reading", "/feedback", "/bundles", "/eval/datasets", "/dashboard", "/my-work", "/health/repository", "/admin/permissions", "/source/anc_kb002v1_s3"];
console.log("\nAPI đọc (Lan Anh, quản trị tri thức):");
for (const p of reads) await check("GET", `${API}/api/v1${p}`, lananh);
await check("POST /search", `${API}/api/v1/search`, lananh, 200, post({ query: "tiếp nhận lead", filters: {} }));
await check("POST /answers", `${API}/api/v1/answers`, lananh, 200, post({ question: "Lead thiếu thông tin thì làm gì?", scope: {} }));

const huy = await login("huy@taki.demo");
console.log("\nQuyền (admin kỹ thuật không tự có quyền đọc nội dung):");
await check("Nguồn KB-001", `${API}/api/v1/source/anc_kb001v1_s6`, huy, [403, 404]);
await check("Đọc KB-002", `${API}/api/v1/documents/doc_kb002`, huy, [403, 404]);
await check("Kết nối", `${API}/api/v1/admin/integrations`, huy, 200);

const minhanh = await login("minhanh@taki.demo");
console.log("\nQuyền (Sales không đọc tài liệu Nhân sự mức Hạn chế):");
await check("KB-003", `${API}/api/v1/documents/doc_kb003`, minhanh, 404);
await check("Nguồn KB-003", `${API}/api/v1/source/anc_kb003v1_s2`, minhanh, 404);
await check("KB-002", `${API}/api/v1/documents/doc_kb002`, minhanh, 200);

const thanh = await login("thanh@beta.demo");
console.log("\nCách ly doanh nghiệp (Beta có mã KB-001 trùng):");
await check("doc_kb001 của TAKI", `${API}/api/v1/documents/doc_kb001`, thanh, 404);

console.log(fail ? `\n${fail} kiểm tra thất bại` : "\nTất cả đạt");
process.exit(fail ? 1 : 0);
