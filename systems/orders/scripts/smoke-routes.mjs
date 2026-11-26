#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 40 màn (apps/web/lib/screens.ts) trả 200, các API đọc chính trả 200 theo vai trò,
 * và các ca quyền (quản trị kỹ thuật không đọc tiền, Sales không thấy đơn người khác, cổng khách không gọi được API nội bộ).
 * Dùng: pnpm smoke (WEB=http://127.0.0.1:3890 API=http://127.0.0.1:3891)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3890";
const API = process.env.API ?? "http://127.0.0.1:3891";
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
async function check(label, url, cookie, expect = 200) {
  const r = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  const ok = Array.isArray(expect) ? expect.includes(r.status) : r.status === expect;
  if (!ok) fail++;
  console.log(`${ok ? "✓" : "✗"} ${r.status} ${label} ${url.replace(WEB, "").replace(API, "")}`);
  return r;
}

const lananh = await login("lananh@taki.demo");
console.log(`\n40 màn (${screens.length}) với tài khoản Lan Anh:`);
for (const s of screens) if (!s.path.startsWith("/portal")) await check(`${s.code} ${s.title}`, `${WEB}${s.path}`, lananh);
for (const s of screens) if (s.path.startsWith("/portal")) await check(`${s.code} ${s.title} (cổng khách, chưa đăng nhập → trang/chuyển hướng)`, `${WEB}${s.path}`, null, [200, 307, 308]);

const reads = ["/me", "/badges", "/reference", "/orders", "/orders/ord_201", "/crm/opportunities", "/contracts", "/contracts/ctr_202", "/contract-templates", "/orders/ord_201/schedule", "/payment-requests", "/payments", "/payments/rcpt_tx005", "/reconciliation", "/reconciliation/exceptions", "/receivables", "/reminders", "/refunds", "/invoices", "/handoff", "/dashboard?dataset=DEMO-A", "/my-work", "/approvals?box=to_me", "/approvals/apr_305", "/reports", "/admin/policies", "/ai/agents"];
console.log("\nAPI đọc (Lan Anh, trưởng tài chính):");
for (const p of reads) await check("GET", `${API}/api/v1${p}`, lananh);

const huy = await login("huy@taki.demo");
console.log("\nQuyền (quản trị kỹ thuật không đọc tiền/tài liệu):");
await check("Đơn DH-201", `${API}/api/v1/orders/ord_201`, huy, [403, 404]);
await check("Khoản thu", `${API}/api/v1/payments/rcpt_tx001`, huy, [403, 404]);
await check("Kết nối", `${API}/api/v1/admin/integrations`, huy, 200);

const tuan = await login("tuan@taki.demo");
console.log("\nQuyền (Sales chỉ thấy đơn mình):");
await check("DH-201 của Minh Anh", `${API}/api/v1/orders/ord_201`, tuan, 404);
await check("DH-203 của Tuấn", `${API}/api/v1/orders/ord_203`, tuan, 200);

console.log("\nCổng khách không dùng phiên nhân viên:");
await check("Đơn qua cổng khi chưa đăng nhập", `${API}/api/v1/portal/orders`, null, [401, 403]);

console.log(fail ? `\n${fail} kiểm tra thất bại` : "\nTất cả đạt");
process.exit(fail ? 1 : 0);
