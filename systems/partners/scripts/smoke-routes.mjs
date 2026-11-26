#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 32 màn nhân viên + 8 màn cổng đối tác trả 200, API đọc chính trả 200 theo vai trò,
 * và các ca quyền: admin kỹ thuật không đọc tài khoản nhận tiền, đối tác không đọc chéo, token đối tác không gọi được endpoint quản trị,
 * doanh nghiệp khác không thấy dữ liệu TAKI.
 * Dùng: pnpm smoke (WEB=http://127.0.0.1:3930 API=http://127.0.0.1:3931)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3930";
const API = process.env.API ?? "http://127.0.0.1:3931";
const src = readFileSync(new URL("../apps/web/lib/screens.ts", import.meta.url), "utf8");
const screens = [...src.matchAll(/code: "(M\d\d)", title: "([^"]+)", path: "([^"]+)", group: "(G\d)", device: "(\w+)"/g)].map((m) => ({ code: m[1], title: m[2], path: m[3], device: m[5] }));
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

async function loginPartner(email) {
  const r = await fetch(`${API}/api/v1/portal/auth/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error(`Không đăng nhập cổng được ${email}`);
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

const lananh = await login("lananh@taki.demo");
const minhan = await loginPartner("minhan@doitac.demo");
console.log(`\n40 màn (${screens.length}): M01-M32 với Lan Anh, M33-M40 với đối tác P-001 Minh An`);
for (const s of screens) await check(`${s.code} ${s.title}`, `${WEB}${s.path}`, s.device === "mobile" ? minhan : lananh);

const reads = ["/me", "/badges", "/reference", "/dashboard", "/partners", "/partners/P-001", "/applications", "/applications/AP-001", "/agreements/AGR-001", "/programs", "/policies/POL-01", "/tiers", "/campaigns", "/assets", "/referral-links", "/coupons", "/leads", "/lead-cases/LD-010", "/attribution/O-001", "/orders", "/orders/O-004/calculation", "/commission-ledger", "/ledger/verify", "/refunds/REF-004", "/periods/2026-11", "/statements", "/disputes", "/payout-batches", "/risk", "/reports/performance", "/reports/ranking", "/admin/integrations", "/source-events/inbox"];
console.log("\nAPI đọc (Lan Anh, quản lý đối tác):");
for (const p of reads) await check("GET", `${API}/api/v1${p}`, lananh, p === "/source-events/inbox" ? [200, 403] : 200);

console.log("\nCổng đối tác (P-001):");
for (const p of ["/portal/me", "/portal/home", "/portal/links", "/portal/referrals", "/portal/commission", "/portal/statements", "/portal/payout-profile"]) await check("GET", `${API}/api/v1${p}`, minhan);
await check("Token đối tác gọi endpoint quản trị", `${API}/api/v1/dashboard`, minhan, 401);
await check("Đơn O-003 của P-002", `${API}/api/v1/portal/orders/O-003`, minhan, 404);

const hoa = await login("hoa@taki.demo");
console.log("\nKiểm soát nội bộ:");
await check("Phân quyền và nhật ký", `${API}/api/v1/admin/permissions`, hoa, 200);
await check("Phân quyền (Lan Anh không có acl.inspect)", `${API}/api/v1/admin/permissions`, lananh, 403);

const huy = await login("huy@taki.demo");
console.log("\nAdmin kỹ thuật không đọc tài khoản nhận tiền (AC03):");
await check("Tài khoản P-001", `${API}/api/v1/payout-profiles?partner=P-001`, huy, [403, 404]);
await check("Kết nối", `${API}/api/v1/admin/integrations`, huy, 200);

const thanh = await login("thanh@beta.demo");
console.log("\nCách ly doanh nghiệp (Beta có đơn O-001 trùng mã):");
await check("Đối tác P-001 của TAKI", `${API}/api/v1/partners/P-001`, thanh, 404);
await check("Dòng O-001-L1 của TAKI", `${API}/api/v1/orders/O-001-L1`, thanh, 404);

console.log(fail ? `\n${fail} kiểm tra thất bại` : "\nTất cả đạt");
process.exit(fail ? 1 : 0);
