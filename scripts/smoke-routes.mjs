#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 40 màn (apps/web/lib/screens.ts) trả 200, các API đọc chính trả 200 theo vai trò,
 * và các ca quyền cốt lõi. Dùng: pnpm smoke (WEB=http://127.0.0.1:3870 API=http://127.0.0.1:3871)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3870";
const API = process.env.API ?? "http://127.0.0.1:3871";
const src = readFileSync(new URL("../apps/web/lib/screens.ts", import.meta.url), "utf8");
const screens = [...src.matchAll(/code: "(M\d\d)", title: "([^"]+)", path: "([^"]+)"/g)].map((m) => ({ code: m[1], title: m[2], path: m[3] }));
const fixtures = readFileSync(new URL("../packages/fixtures/src/world.ts", import.meta.url), "utf8");
const PASSWORD = /DEMO_PASSWORD = "([^"]+)"/.exec(fixtures)[1];
const MFA = /DEMO_MFA_CODE = "([^"]+)"/.exec(fixtures)[1];

async function login(email, tenant) {
  let r = await fetch(`${API}/api/v1/auth/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD, tenant_hint: tenant }) });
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
async function check(label, url, cookie, expect = 200) {
  const r = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  const ok = Array.isArray(expect) ? expect.includes(r.status) : r.status === expect;
  if (!ok) fail++;
  console.log(`${ok ? "✓" : "✗"} ${r.status} ${label} ${url.replace(WEB, "").replace(API, "")}`);
}

const trung = await login("trung@taki.demo");
console.log(`\n40 màn (${screens.length}) với Giám đốc kinh doanh:`);
for (const s of screens) await check(`${s.code} ${s.title}`, `${WEB}${s.path}`, trung);

const ma = await login("minhanh@taki.demo");
const reads = [
  "/me", "/badges", "/reference", "/members/picker?q=minh", "/notifications",
  "/leads", "/leads/lead_103", "/customers", "/customers/cus_minhan", "/customers/cus_minhan/timeline", "/search?q=minh%20an",
  "/opportunities?pipeline_id=pl_b2b", "/opportunities/opp_102", "/activities", "/inbox/threads", "/quotes", "/quotes/quo_102",
  "/dashboard", "/workspace", "/forecast", "/assistant/threads", "/assistant/meta", "/ai/drafts", "/segments", "/renewals", "/products", "/approvals", "/orders", "/payments"
];
console.log("\nAPI đọc (Minh Anh, sales):");
for (const p of reads) await check("GET", `${API}/api/v1${p}`, ma);

const hung = await login("hung@taki.demo");
console.log("\nAPI trưởng nhóm (Đức Hùng):");
for (const p of ["/routing/queue", "/routing/load", "/imports", "/reports/team", "/approvals"]) await check("GET", `${API}/api/v1${p}`, hung);

console.log("\nQuyền bản ghi:");
await check("Sales không xem hàng chờ chia lead", `${API}/api/v1/routing/queue`, ma, 403);
await check("Sales không đọc cơ hội người khác (OPP-109)", `${API}/api/v1/opportunities/opp_109`, ma, 404);
await check("Sales không đọc lead người khác (LD-105)", `${API}/api/v1/leads/lead_105`, ma, 404);
const huy = await login("huy@taki.demo");
await check("Quản trị kỹ thuật không đọc hồ sơ khách", `${API}/api/v1/customers/cus_minhan`, huy, [403, 404]);
console.log("\nQuản trị (quản trị kỹ thuật):");
for (const p of ["/admin/overview", "/admin/roles", "/admin/integrations", "/admin/webhooks", "/admin/audit", "/admin/backups", "/agents"]) await check("GET", `${API}/api/v1${p}`, huy);
const linh = await login("linh@taki.demo");
await check("Tài chính đọc cơ hội thắng để đối soát", `${API}/api/v1/opportunities/opp_101`, linh, 200);
await check("Tài chính không đọc cơ hội đang mở", `${API}/api/v1/opportunities/opp_102`, linh, 404);
const beta = await login("an@beta.demo");
await check("Beta không thấy khách TAKI", `${API}/api/v1/customers/cus_minhan`, beta, 404);

console.log(fail ? `\n${fail} kiểm tra thất bại` : "\nTất cả đạt");
process.exit(fail ? 1 : 0);
