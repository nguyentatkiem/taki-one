#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 40 route web trả 200 và các API đọc chính trả 200 với phiên demo.
 * Dùng: pnpm smoke (WEB=http://127.0.0.1:3790 API=http://127.0.0.1:3791)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3790";
const API = process.env.API ?? "http://127.0.0.1:3791";
const DEMO_IDS = { "/briefs/:id": "/briefs/br_ai_agent", "/content/:id/edit": "/content/cnt_ai_agent/edit", "/reviews/:id": "/reviews/cnt_seo_ai_search", "/publishing/:id": "/publishing/cs_publish_timeout", "/technical/urls/:id": "/technical/urls/url_blog_chot" };
const contracts = JSON.parse(readFileSync(new URL("../docs/spec/screen_contracts.json", import.meta.url), "utf8"));
const routes = [...contracts.map((c) => DEMO_IDS[c.route] ?? c.route), "/briefs", "/reviews", "/publishing", "/login"];

const login = await fetch(`${API}/api/v1/auth/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lan@example.com" }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
if (!cookie) {
  console.error("Không đăng nhập được API demo");
  process.exit(1);
}
let fail = 0;
for (const r of routes) {
  const res = await fetch(`${WEB}${r}`, { headers: { cookie }, redirect: "manual" });
  const ok = res.status === 200;
  if (!ok) fail++;
  console.log(`${ok ? "OK " : "LỖI"} web ${res.status} ${r}`);
}
const apis = ["/api/v1/me", "/api/v1/overview", "/api/v1/changesets", "/api/v1/changesets/cs_publish_timeout", "/api/v1/automation/freezes", "/api/v1/alerts/summary", "/api/v1/search?q=ai"];
for (const a of apis) {
  const res = await fetch(`${API}${a}`, { headers: { cookie } });
  const ok = res.status === 200;
  if (!ok) fail++;
  console.log(`${ok ? "OK " : "LỖI"} api ${res.status} ${a}`);
}
console.log(fail ? `\n${fail} lỗi` : `\nTất cả ${routes.length + apis.length} kiểm tra đạt`);
process.exit(fail ? 1 : 0);
