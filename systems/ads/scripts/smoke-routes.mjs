#!/usr/bin/env node
/** Smoke test: đăng nhập demo, gọi 32 route web và API chính trên server đang chạy. */
const WEB = process.env.WEB_ORIGIN ?? "http://127.0.0.1:3560";
const ROUTES = [
  "/login", "/overview", "/organizations", "/knowledge", "/knowledge/conflicts/cf_price_abs", "/products", "/goals", "/goals/new", "/ad-accounts", "/connections/new",
  "/data-sources", "/data-quality", "/campaigns", "/campaigns/cmp_meta_hn_lead", "/revenue", "/alerts", "/recommendations", "/recommendations/rec_meta_budget",
  "/automation", "/automation/policies/new", "/allocation", "/allocation/scenarios/scn_a", "/creatives", "/creatives/crv_hook_report", "/campaign-builder",
  "/campaign-builder/review", "/experiments", "/assistant", "/settings", "/onboarding", "/operations", "/mobile/overview"
];
const APIS = [
  "/api/v1/overview", "/api/v1/organizations", "/api/v1/knowledge/documents", "/api/v1/knowledge/conflicts/cf_price_abs", "/api/v1/products", "/api/v1/goal-plans", "/api/v1/ad-accounts",
  "/api/v1/data-sources", "/api/v1/data-quality", "/api/v1/campaigns", "/api/v1/campaigns/cmp_meta_hn_lead", "/api/v1/revenue/funnel", "/api/v1/alerts", "/api/v1/recommendations",
  "/api/v1/recommendations/rec_meta_budget", "/api/v1/automation-rules", "/api/v1/automation-policies", "/api/v1/allocations", "/api/v1/creatives", "/api/v1/campaign-drafts",
  "/api/v1/experiments", "/api/v1/lessons", "/api/v1/assistant/threads", "/api/v1/reports", "/api/v1/memberships", "/api/v1/audit-events", "/api/v1/onboarding", "/api/v1/operations", "/api/v1/emergency-stops"
];
async function loginAs(email) {
  const login = await fetch(`${WEB}/api/v1/auth/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  await fetch(`${WEB}/api/v1/auth/select-tenant`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ tenant_id: "tn_taki_demo" }) });
  return cookie;
}
// API theo vai trò: đạt nếu ít nhất một vai trò hợp lệ đọc được (CEO + quản trị, hoặc Marketing lead)
const cookies = [await loginAs("nguyenkhanh@example.com"), await loginAs("minhanh@example.com")];
const cookie = cookies[0];
let fail = 0;
for (const r of ROUTES) {
  const res = await fetch(`${WEB}${r}`, { headers: { cookie } });
  const ok = res.status === 200;
  if (!ok) fail++;
  console.log(`${ok ? "OK " : "LỖI"} ${res.status} web ${r}`);
}
for (const r of APIS) {
  const codes = [];
  for (const c of cookies) codes.push((await fetch(`${WEB}${r}`, { headers: { cookie: c } })).status);
  const ok = codes.includes(200);
  if (!ok) fail++;
  console.log(`${ok ? "OK " : "LỖI"} ${codes.join("/")} api ${r}`);
}
console.log(fail ? `\n${fail} route lỗi` : "\nTất cả route đạt");
process.exit(fail ? 1 : 0);
