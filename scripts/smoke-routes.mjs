#!/usr/bin/env node
/**
 * Smoke test khi dev server đang chạy: 40 route web trả 200 và các API đọc chính trả 200 với phiên demo theo vai trò.
 * Dùng: pnpm smoke (WEB=http://127.0.0.1:3790 API=http://127.0.0.1:3791)
 */
import { readFileSync } from "node:fs";

const WEB = process.env.WEB ?? "http://127.0.0.1:3790";
const API = process.env.API ?? "http://127.0.0.1:3791";
const DEMO_IDS = { "/employees/:id": "/employees/emp_nv001", "/payroll/runs/:run/employees/:id": "/payroll/runs/run_2026_10_reg_1/employees/emp_nv001" };
const contracts = JSON.parse(readFileSync(new URL("../docs/spec/screen_contracts.json", import.meta.url), "utf8"));
const routes = [...contracts.map((c) => DEMO_IDS[c.route] ?? c.route), "/login"];

async function login(email) {
  const r = await fetch(`${API}/api/v1/auth/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error(`Không đăng nhập được ${email}`);
  return cookie;
}

let fail = 0;
const lan = await login("lan@example.com");
for (const r of routes) {
  const res = await fetch(`${WEB}${r}`, { headers: { cookie: lan }, redirect: "manual" });
  const ok = res.status === 200;
  if (!ok) fail++;
  console.log(`${ok ? "OK " : "LỖI"} web ${res.status} ${r}`);
}
const checks = [
  ["lan@example.com", ["/api/v1/me", "/api/v1/directory", "/api/v1/reference", "/api/v1/search?q=NV00", "/api/v1/notifications"]],
  ["trang@example.com", ["/api/v1/me", "/api/v1/directory"]],
  ["linh@example.com", ["/api/v1/me", "/api/v1/directory"]]
];
const extra = process.env.SMOKE_APIS ? JSON.parse(process.env.SMOKE_APIS) : [];
for (const [email, apis] of [...checks, ...extra]) {
  const cookie = await login(email);
  for (const a of apis) {
    const res = await fetch(`${API}${a}`, { headers: { cookie } });
    const ok = res.status === 200;
    if (!ok) fail++;
    console.log(`${ok ? "OK " : "LỖI"} api ${res.status} ${email} ${a}`);
  }
}
console.log(fail ? `\n${fail} lỗi` : "\nTất cả kiểm tra đạt");
process.exit(fail ? 1 : 0);
