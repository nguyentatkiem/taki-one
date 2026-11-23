#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 40 màn (apps/web/lib/screens.ts) trả 200 và các API đọc chính trả 200
 * với phiên demo theo vai trò. Dùng: pnpm smoke (WEB=http://127.0.0.1:3850 API=http://127.0.0.1:3851)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3850";
const API = process.env.API ?? "http://127.0.0.1:3851";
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
  const ok = r.status === expect;
  if (!ok) fail++;
  console.log(`${ok ? "✓" : "✗"} ${r.status} ${label} ${url.replace(WEB, "").replace(API, "")}`);
}

const nam = await login("nam@taki.demo");
console.log(`\n40 màn (${screens.length}):`);
for (const s of screens) await check(`${s.code} ${s.title}`, `${WEB}${s.path}`, nam);

const reads = ["/me", "/badges", "/reference", "/members/picker?q=minh", "/conversations", "/conversations/cv_marketing/messages", "/documents/doc_tet_plan", "/search?q=de%20cuong%20abs", "/notifications", "/directory", "/tasks", "/projects/prj_tet2027/board", "/approvals?box=to_me", "/calendar?view=week&date=2026-11-24", "/meetings/mtg_tet_planning/minutes", "/feed", "/announcements/ann_work_rules", "/performance/goals?period=2026-11", "/performance/reviews?tab=mine", "/me/profile"];
console.log("\nAPI đọc (Hoàng Nam):");
for (const p of reads) await check("GET", `${API}/api/v1${p}`, nam);

const huy = await login("huy@taki.demo");
console.log("\nQuyền (quản trị kỹ thuật không đọc chat riêng, xem được quản trị):");
await check("DM Nam-Minh Anh", `${API}/api/v1/conversations/cv_dm_nam_minhanh/messages`, huy, 404);
await check("Bảo mật", `${API}/api/v1/admin/security`, huy, 200);
const khoa = await login("khoa@partner.demo", "tn_taki");
console.log("\nQuyền (khách):");
await check("Danh bạ", `${API}/api/v1/directory`, khoa, 403);
await check("Bảng tin", `${API}/api/v1/feed`, khoa, 403);

console.log(fail ? `\n${fail} kiểm tra thất bại` : "\nTất cả đạt");
process.exit(fail ? 1 : 0);
