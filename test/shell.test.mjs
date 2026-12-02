/**
 * Test vỏ TAKI ONE với một "app giả" làm đúng docs/BRIDGE_CONTRACT.md (kiểm chữ ký, aud, hạn, jti, token summary).
 * Không đụng 9 hệ thống thật, không đụng .data thật.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SECRET = randomBytes(32).toString("hex");
const dataDir = mkdtempSync(join(tmpdir(), "taki-one-test-"));
const seen = new Set();
let fake, shell, base, fakeBroken = new Set();

function verify(assertion) {
  const [p, s] = String(assertion).split(".");
  const exp = createHmac("sha256", SECRET).update(p).digest("base64url");
  if (!s || s.length !== exp.length || !timingSafeEqual(Buffer.from(s), Buffer.from(exp))) return null;
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  if (payload.v !== 1 || payload.exp < Date.now() / 1000 || payload.exp - payload.iat > 120 || seen.has(payload.jti)) return null;
  seen.add(payload.jti);
  return payload;
}

before(async () => {
  fake = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const json = (status, obj, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };
    if (req.url === "/api/taki/v1/sso") {
      const p = verify(JSON.parse(body).assertion);
      if (!p) return json(401, { error: "INVALID_ASSERTION" });
      if (fakeBroken.has(p.aud)) return json(403, { error: "SSO_USER_NOT_FOUND" });
      const { MODULES } = await import("../shell/registry.mjs");
      const m = MODULES.find((x) => x.id === p.aud);
      return json(200, { data: { ok: true, user: { email: p.email, name: "Demo" }, tenant_id: "tn_taki" } }, { "set-cookie": [`${m.cookie}=sess-${p.aud}; Path=/; HttpOnly; SameSite=Lax`, `other_cookie=x; Path=/`] });
    }
    if (req.url === "/api/taki/v1/summary") {
      const auth = req.headers.authorization ?? "";
      const id = ["crm", "orders", "partners", "people", "workspace", "knowledge", "ads", "seo", "video", "note"].find((i) => auth === `Bearer ${createHmac("sha256", SECRET).update(`summary:${i}`).digest("hex")}`);
      if (!id) return json(401, { error: "UNAUTHORIZED" });
      if (id === "seo") return json(200, { schemaVersion: "1.0", moduleId: "seo", tenantId: "t", metrics: [{ key: "a", label: "A", value: "nhiều", unit: "count" }] });
      return json(200, { schemaVersion: "1.0", moduleId: id, tenantId: "tn_taki", tenantName: "TAKI", updatedAt: new Date().toISOString(), metrics: [{ key: "x", label: `Chỉ số ${id}`, value: 1500000, unit: "VND" }], links: [{ label: "Trang", path: "/dashboard" }, { label: "Xấu", path: "//evil.example" }] });
    }
    if (req.url === "/api/v1/auth/logout" || req.url === "/api/v1/health") return json(200, { data: { ok: true } });
    json(404, { error: "NOT_FOUND" });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    TAKI_ONE_SECRET: SECRET, TAKI_ONE_DATA_DIR: dataDir, TAKI_ONE_API_OVERRIDE: String(fake.address().port),
    TAKI_ONE_ADMIN_EMAIL: "admin@test.one", TAKI_ONE_ADMIN_PASSWORD: "dung-mat-khau-123", TAKI_ONE_ADMIN_NAME: "Quản trị thử"
  });
  const { createServer } = await import("../shell/server.mjs");
  shell = createServer();
  await new Promise((r) => shell.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${shell.address().port}`;
});
after(() => { fake.close(); shell.close(); rmSync(dataDir, { recursive: true, force: true }); });

const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, ...headers }, body: JSON.stringify(body) });
const cookiesOf = (res) => res.headers.getSetCookie();
const jar = (list) => list.map((c) => c.split(";")[0]).join("; ");

test("sai mật khẩu bị từ chối, không cấp cookie", async () => {
  const r = await post("/api/one/login", { email: "admin@test.one", password: "sai" });
  assert.equal(r.status, 401);
  assert.equal(cookiesOf(r).length, 0);
});

test("đăng nhập khác origin bị chặn (CSRF)", async () => {
  const r = await post("/api/one/login", { email: "admin@test.one", password: "dung-mat-khau-123" }, { origin: "http://evil.example" });
  assert.equal(r.status, 403);
});

test("chưa đăng nhập thì API trả 401", async () => {
  assert.equal((await fetch(base + "/api/one/summary")).status, 401);
});

test("đăng nhập một lần: cấp phiên vỏ + cookie phiên của đủ 10 app, chỉ chuyển cookie phiên đúng tên", async () => {
  fakeBroken = new Set(["video"]);
  const r = await post("/api/one/login", { email: "ADMIN@test.one", password: "dung-mat-khau-123" });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.data.sso.length, 10);
  assert.equal(body.data.sso.filter((s) => s.ok).length, 9);
  assert.equal(body.data.sso.find((s) => s.id === "video").error, "SSO_USER_NOT_FOUND");
  const names = cookiesOf(r).map((c) => c.split("=")[0]);
  assert.ok(names.includes("taki_one_sid"));
  for (const n of ["taki_crm_sid", "taki_ocp_sid", "taki_pos_sid", "taki_people_sid", "taki_ws_sid", "taki_kos_sid", "taki_sid", "taki_seo_sid", "taki_note_sid"]) assert.ok(names.includes(n), n);
  assert.ok(!names.includes("other_cookie"));
  assert.ok(!names.includes("tva_session"));
  fakeBroken = new Set();

  const cookie = jar(cookiesOf(r));
  const me = await (await fetch(base + "/api/one/me", { headers: { cookie } })).json();
  assert.equal(me.data.user.email, "admin@test.one");
  assert.equal(me.data.accounts.crm, "trung@taki.demo");

  // Summary: kiểm hợp đồng, báo lỗi nguồn sai thay vì nhận số giả; lọc link nguy hiểm
  const sum = await (await fetch(base + "/api/one/summary", { headers: { cookie } })).json();
  const crm = sum.data.find((s) => s.id === "crm");
  assert.equal(crm.status, "connected");
  assert.equal(crm.metrics[0].value, 1500000);
  assert.deepEqual(crm.links.map((l) => l.path), ["/dashboard"]);
  const seo = sum.data.find((s) => s.id === "seo");
  assert.equal(seo.status, "error");
  assert.match(seo.error, /Sai hợp đồng/);

  // Xin lại phiên một app
  const re = await post("/api/one/sso/video", {}, { cookie });
  assert.equal(re.status, 200);
  assert.ok(cookiesOf(re).some((c) => c.startsWith("tva_session=")));

  // Đăng xuất: xoá phiên vỏ và cookie 9 app
  const out = await post("/api/one/logout", {}, { cookie });
  assert.equal(out.status, 200);
  assert.ok(cookiesOf(out).some((c) => c.startsWith("taki_crm_sid=;")));
  assert.equal((await fetch(base + "/api/one/me", { headers: { cookie } })).status, 401);
});

test("cookie phiên vỏ bị sửa thì không dùng được", async () => {
  const r = await fetch(base + "/api/one/me", { headers: { cookie: "taki_one_sid=abc.def" } });
  assert.equal(r.status, 401);
});

test("không phục vụ file ngoài public/ (path traversal)", async () => {
  const r = await fetch(base + "/..%2F.env");
  const text = await r.text();
  assert.ok(!text.includes("TAKI_ONE_SECRET"));
});

test("đăng nhập một chạm: chỉ trên máy này, Host lạ bị chặn, tắt được bằng .env", async () => {
  const list = await (await fetch(base + "/api/one/demo-accounts")).json();
  assert.equal(list.data.enabled, true);
  assert.deepEqual(list.data.accounts.map((a) => a.email), ["admin@test.one"]);
  assert.ok(!JSON.stringify(list).includes("passwordHash"));
  const ok = await post("/api/one/demo-login", { email: "admin@test.one" });
  assert.equal(ok.status, 200);
  assert.ok(cookiesOf(ok).some((c) => c.startsWith("taki_one_sid=")));
  assert.equal((await post("/api/one/demo-login", { email: "admin@test.one" }, { origin: "http://evil.example" })).status, 403);
  assert.equal((await post("/api/one/demo-login", { email: "khong-co@x" })).status, 404);
  // Host giả (DNS rebinding) → tắt
  const port = new URL(base).port;
  const viaHost = await new Promise((resolve) => http.get({ host: "127.0.0.1", port, path: "/api/one/demo-accounts", headers: { host: `evil.example:${port}` } }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => resolve(JSON.parse(b))); }));
  assert.equal(viaHost.data.enabled, false);
  process.env.TAKI_ONE_DEMO_LOGIN = "0";
  try {
    assert.equal((await (await fetch(base + "/api/one/demo-accounts")).json()).data.enabled, false);
    assert.equal((await post("/api/one/demo-login", { email: "admin@test.one" })).status, 403);
  } finally { delete process.env.TAKI_ONE_DEMO_LOGIN; }
});

test("quản lý người dùng: tạo, mật khẩu tạm đăng nhập được, khoá thì mất phiên", async () => {
  const login = await post("/api/one/login", { email: "admin@test.one", password: "dung-mat-khau-123" });
  const ck = jar(cookiesOf(login));
  const add = await post("/api/one/users", { name: "Thu Hà", email: "thuha@test.one", role: "member", map: { orders: "thuha@taki.demo", bad: "x@y" } }, { cookie: ck });
  assert.equal(add.status, 200);
  const { tempPassword, user } = (await add.json()).data;
  assert.deepEqual(user.map, { orders: "thuha@taki.demo" });
  const l2 = await post("/api/one/login", { email: "thuha@test.one", password: tempPassword });
  assert.equal(l2.status, 200);
  const ck2 = jar(cookiesOf(l2));
  const me = await (await fetch(base + "/api/one/me", { headers: { cookie: ck2 } })).json();
  assert.equal(me.data.user.mustChangePassword, true);
  assert.equal(me.data.accounts.orders, "thuha@taki.demo");
  assert.equal((await post("/api/one/users", { name: "x", email: "x@test.one", role: "member" }, { cookie: ck2 })).status, 403, "nhân viên không quản lý được người dùng");
  assert.equal((await post("/api/one/users/update", { email: "thuha@test.one", status: "disabled" }, { cookie: ck })).status, 200);
  assert.equal((await fetch(base + "/api/one/me", { headers: { cookie: ck2 } })).status, 401, "khoá thì phiên cũ hết hiệu lực");
  assert.equal((await post("/api/one/users/update", { email: "admin@test.one", status: "disabled" }, { cookie: ck })).status, 400, "không tự khoá mình");
});
