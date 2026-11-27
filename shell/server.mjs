#!/usr/bin/env node
/**
 * TAKI ONE · vỏ điều hành. Node thuần, không dependency.
 * - Đăng nhập một lần: xác thực tài khoản TAKI ONE rồi xin phiên ở 9 app qua /api/taki/v1/sso, chuyển Set-Cookie về trình duyệt.
 * - Gateway số liệu: gom /api/taki/v1/summary của 9 app (song song, cache 15 giây, kiểm hợp đồng, không thay bằng số giả).
 * - Phục vụ giao diện public/ và atlas thiết kế design/.
 */
import http from "node:http";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { MODULES, SHELL_PORT, moduleById } from "./registry.mjs";
import { createBrain } from "./brain.mjs";
import { createFeedback, FB_KINDS, FB_STATUS } from "./feedback.mjs";
import { approvalsToken, callApp, financeToken, pickSessionCookies, signAssertion, summaryToken, validateApprovals, validateFinance, validateSummary } from "./bridge.mjs";
import { loadEnv } from "./env.mjs";

const ROOT = resolve(import.meta.dirname, "..");
loadEnv(join(ROOT, ".env"));

const SECRET = process.env.TAKI_ONE_SECRET ?? "";
const HOST = process.env.TAKI_ONE_HOST ?? "127.0.0.1";
const COOKIE = "taki_one_sid";
const SESSION_HOURS = 12;
const DATA = process.env.TAKI_ONE_DATA_DIR ?? join(ROOT, ".data");
const USERS_FILE = join(DATA, "users.json");
const SSO_MAP = JSON.parse(readFileSync(join(ROOT, "config/sso-map.json"), "utf8"));

/* ---------- Người dùng ---------- */

export function hashPassword(pw, salt = randomBytes(16).toString("hex")) {
  const h = scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$16384$8$1$${salt}$${h}`;
}
function verifyPassword(pw, stored) {
  const [algo, N, r, p, salt, hash] = String(stored ?? "").split("$");
  if (algo !== "scrypt" || !hash) {
    scryptSync(pw, "taki-one-dummy", 32); // giữ thời gian phản hồi đều khi không có tài khoản
    return false;
  }
  const h = scryptSync(pw, salt, 32, { N: Number(N), r: Number(r), p: Number(p) });
  const exp = Buffer.from(hash, "hex");
  return exp.length === h.length && timingSafeEqual(exp, h);
}
function loadUsers() {
  if (!existsSync(USERS_FILE)) {
    const email = process.env.TAKI_ONE_ADMIN_EMAIL;
    const pw = process.env.TAKI_ONE_ADMIN_PASSWORD;
    if (!email || !pw) return [];
    mkdirSync(DATA, { recursive: true });
    const users = [{ email: email.toLowerCase(), name: process.env.TAKI_ONE_ADMIN_NAME || "Quản trị TAKI ONE", role: "owner", passwordHash: hashPassword(pw), status: "active" }];
    writeFileSync(USERS_FILE, JSON.stringify({ users }, null, 2), { mode: 0o600 });
    return users;
  }
  return JSON.parse(readFileSync(USERS_FILE, "utf8")).users ?? [];
}
let USERS = loadUsers();

/** Email dùng ở từng app cho một người dùng TAKI ONE: riêng (users.json → map) rồi tới mặc định config/sso-map.json. */
function appEmailFor(user, moduleId) {
  return user.map?.[moduleId] ?? SSO_MAP.default?.[moduleId] ?? null;
}

/* ---------- Phiên ---------- */

const sessions = new Map(); // sid → { email, expiresAt }
const sign = (sid) => `${sid}.${createHmac("sha256", SECRET).update(sid).digest("base64url")}`;
function readSession(req) {
  const raw = parseCookies(req.headers.cookie)[COOKIE];
  if (!raw) return null;
  const sid = raw.slice(0, raw.lastIndexOf("."));
  const a = Buffer.from(raw);
  const b = Buffer.from(sign(sid));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const s = sessions.get(sid);
  if (!s || s.expiresAt < Date.now()) return null;
  const user = USERS.find((u) => u.email === s.email && u.status === "active");
  return user ? { sid, user } : null;
}
function parseCookies(h = "") {
  const out = {};
  for (const part of h.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/* ---------- Đăng nhập một lần vào các app ---------- */

async function ssoModule(user, m) {
  const email = appEmailFor(user, m.id);
  if (!email) return { id: m.id, ok: false, error: "Chưa gán tài khoản app cho người dùng này", cookies: [] };
  const r = await callApp(m.apiPort, { method: "POST", path: "/api/taki/v1/sso", body: { assertion: signAssertion(SECRET, { aud: m.id, email }) } });
  if (r.status !== 200) return { id: m.id, ok: false, email, error: r.error ?? r.body?.error ?? r.body?.code ?? `HTTP ${r.status}`, cookies: [] };
  const cookies = pickSessionCookies(r.headers["set-cookie"], m.cookie);
  if (!cookies.length) return { id: m.id, ok: false, email, error: "App không trả cookie phiên", cookies: [] };
  return { id: m.id, ok: true, email, tenantId: r.body?.data?.tenant_id ?? null, user: r.body?.data?.user ?? null, cookies };
}

/* ---------- Gateway số liệu ---------- */

const cache = new Map(); // key → { at, promise }
async function fetchSummary(m, email) {
  const r = await callApp(m.apiPort, {
    path: "/api/taki/v1/summary",
    headers: { authorization: `Bearer ${summaryToken(SECRET, m.id)}`, ...(email ? { "x-taki-one-email": email } : {}) }
  });
  const base = { id: m.id, ms: r.ms, checkedAt: new Date().toISOString() };
  if (r.status === 0) return { ...base, status: "offline", error: r.error };
  if (r.status === 404) return { ...base, status: "not_configured", error: "App chưa bật cầu nối (thiếu TAKI_ONE_SECRET hoặc chưa cập nhật)" };
  if (r.status !== 200) return { ...base, status: "error", error: `HTTP ${r.status}` };
  const v = validateSummary(r.body, m.id);
  return v.ok ? { ...base, status: "connected", ...v.value } : { ...base, status: "error", error: `Sai hợp đồng: ${v.error}` };
}
/* ---------- Trợ lý AI, bộ não DNA, vòng góp ý ---------- */
const canManage = (u) => ["owner", "admin"].includes(u?.role);
let brain, feedback;
function services() {
  brain ??= createBrain({ dataDir: DATA, secret: SECRET, modules: MODULES, callApp, appEmailFor });
  feedback ??= createFeedback({ dataDir: DATA });
  return { brain, feedback };
}
const fmtMetric = (m) => (m.unit === "VND" ? `${new Intl.NumberFormat("vi-VN").format(m.value)} đ` : m.unit === "percent" ? `${m.value}%` : new Intl.NumberFormat("vi-VN").format(m.value));
async function liveContext(user) {
  const [sum, ap] = await Promise.all([summaries(user).catch(() => []), approvals(user).catch(() => null)]);
  const metrics = sum.map((s) => {
    const m = MODULES.find((x) => x.id === s.id);
    if (s.status !== "connected") return `[S-${s.id}] ${m.short}: chưa đọc được (${s.error ?? s.status})`;
    return `[S-${s.id}] ${m.short} (${s.tenantName ?? ""}; trang chính: ${(s.links ?? []).slice(0, 5).map((l) => `${s.id}:${l.path} ${l.label}`).join(", ")}): ${s.metrics.map((x) => `${x.label} = ${fmtMetric(x)}`).join("; ")}`;
  }).join("\n");
  const fin = await finance(user).catch(() => null);
  const finLine = fin?.status === "connected"
    ? `\n[S-finance] Công nợ hệ Đơn hàng chốt ${fin.asOf}: phải thu ${fin.totals.receivableVnd ?? "?"} đ, quá hạn ${fin.totals.overdueVnd ?? "?"} đ. Các đợt còn phải thu: ${fin.receivables.slice(0, 20).map((r) => `${r.orderCode} ${r.installment ?? ""} (${r.customer ?? "?"}, hạn ${r.dueDate ?? "?"}, còn ${r.remainingVnd} đ, ${r.status}, trang orders:${r.path})`).join("; ")}`
    : "";
  const approvalsLine = (ap ? `[S-approvals] Yêu cầu chờ duyệt: tổng ${ap.total}, quá hạn ${ap.overdue}; theo hệ: ${ap.modules.map((x) => `${x.id} ${x.total}`).join(", ")}` : "") + finLine;
  return { metrics, approvalsLine };
}

/* ---------- Tài chính (A02, chỉ hệ Đơn hàng) ---------- */
const financeCache = new Map();
async function finance(user) {
  const m = MODULES.find((x) => x.id === "orders");
  const hit = financeCache.get(user.email);
  if (hit && Date.now() - hit.at < 15_000) return hit.promise;
  const email = appEmailFor(user, m.id);
  const promise = callApp(m.apiPort, { path: "/api/taki/v1/finance", headers: { authorization: `Bearer ${financeToken(SECRET, m.id)}`, ...(email ? { "x-taki-one-email": email } : {}) } }).then((r) => {
    if (r.status === 0) return { status: "offline", error: r.error };
    if (r.status === 404) return { status: "not_configured", error: "Hệ Đơn hàng chưa có API tài chính" };
    if (r.status === 403) return { status: "forbidden", error: `Tài khoản ${email} không có quyền xem công nợ trong hệ Đơn hàng` };
    if (r.status !== 200) return { status: "error", error: `HTTP ${r.status}` };
    const v = validateFinance(r.body, m.id);
    return v.ok ? { status: "connected", account: email, ...v.value } : { status: "error", error: `Sai hợp đồng: ${v.error}` };
  });
  financeCache.set(user.email, { at: Date.now(), promise });
  return promise;
}
function summaries(user) {
  const key = user.email;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return hit.promise;
  const promise = Promise.all(MODULES.map((m) => fetchSummary(m, appEmailFor(user, m.id)))).then((list) => { recordHistory(list); return list; });
  cache.set(key, { at: Date.now(), promise });
  return promise;
}

/* ---------- Yêu cầu chờ duyệt (gộp 9 app) ---------- */

const approvalCache = new Map();
async function fetchApprovals(m, email) {
  const r = await callApp(m.apiPort, { path: "/api/taki/v1/approvals", headers: { authorization: `Bearer ${approvalsToken(SECRET, m.id)}`, ...(email ? { "x-taki-one-email": email } : {}) } });
  if (r.status === 0) return { id: m.id, status: "offline", error: r.error, total: 0, items: [] };
  if (r.status === 404) return { id: m.id, status: "not_configured", error: "App chưa có API yêu cầu chờ duyệt", total: 0, items: [] };
  if (r.status !== 200) return { id: m.id, status: "error", error: `HTTP ${r.status}`, total: 0, items: [] };
  const v = validateApprovals(r.body, m.id);
  return v.ok ? { id: m.id, status: "connected", total: v.value.total, items: v.value.items } : { id: m.id, status: "error", error: `Sai hợp đồng: ${v.error}`, total: 0, items: [] };
}
async function approvals(user) {
  const hit = approvalCache.get(user.email);
  if (hit && Date.now() - hit.at < 15_000) return hit.promise;
  const promise = Promise.all(MODULES.map((m) => fetchApprovals(m, appEmailFor(user, m.id)))).then((mods) => {
    const items = mods.flatMap((x) => x.items).sort((a, b) => (a.status === b.status ? (b.createdAt ?? "").localeCompare(a.createdAt ?? "") : a.status === "overdue" ? -1 : 1));
    return { modules: mods.map(({ items: _i, ...x }) => x), items, total: mods.reduce((n, x) => n + x.total, 0), overdue: items.filter((i) => i.status === "overdue").length };
  });
  approvalCache.set(user.email, { at: Date.now(), promise });
  return promise;
}

/* ---------- Lịch sử số liệu: mỗi ngày một ảnh chụp, dùng cho so sánh và biểu đồ ---------- */

const HISTORY_FILE = join(DATA, "history.json");
const vnDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(d);
function readHistory() {
  try { return JSON.parse(readFileSync(HISTORY_FILE, "utf8")); } catch { return {}; }
}
function recordHistory(list) {
  const day = vnDate();
  const h = readHistory();
  const snap = h[day] ?? {};
  for (const s of list) if (s.status === "connected") snap[s.id] = Object.fromEntries(s.metrics.map((m) => [m.key, m.value]));
  h[day] = snap;
  const days = Object.keys(h).sort();
  for (const d of days.slice(0, Math.max(0, days.length - 400))) delete h[d];
  try { mkdirSync(DATA, { recursive: true }); writeFileSync(HISTORY_FILE, JSON.stringify(h)); } catch (e) { console.error("Không ghi được lịch sử:", e.message); }
}

async function health() {
  return Promise.all(
    MODULES.map(async (m) => {
      const [api, web] = await Promise.all([
        callApp(m.apiPort, { path: m.healthPath ?? "/api/v1/health", timeoutMs: 3000 }),
        callApp(m.webPort, { method: "HEAD", path: "/", timeoutMs: 3000 })
      ]);
      return { id: m.id, api: { up: api.status > 0 && api.status < 500, status: api.status, ms: api.ms, error: api.error }, web: { up: web.status > 0 && web.status < 500, status: web.status, ms: web.ms, error: web.error } };
    })
  );
}

/* ---------- HTTP ---------- */

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".md": "text/plain; charset=utf-8" };
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()"
};

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  const data = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, { ...SECURITY_HEADERS, "cache-control": "no-store", ...(isJson ? { "content-type": "application/json; charset=utf-8" } : {}), ...headers });
  res.end(data);
}
function serveStatic(res, baseDir, rel) {
  const file = normalize(join(baseDir, rel));
  if (!file.startsWith(baseDir) || !existsSync(file) || !statSync(file).isFile()) return false;
  const ext = extname(file);
  const csp = ext === ".html" ? { "content-security-policy": `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; frame-src http://${HOST}:* http://localhost:* http://127.0.0.1:*; connect-src 'self'` } : {};
  res.writeHead(200, { ...SECURITY_HEADERS, ...csp, "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": ext === ".html" ? "no-store" : "no-cache" });
  res.end(readFileSync(file));
  return true;
}
async function readJson(req, limit = 16 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("Body quá lớn"), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { throw Object.assign(new Error("JSON không hợp lệ"), { status: 400 }); }
}
/** Chống CSRF: thao tác ghi phải cùng origin với vỏ. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const attempts = new Map(); // ip → [timestamps]
function rateLimited(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  attempts.set(ip, list);
  return list.length >= 10;
}

const expireCookie = (name) => `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;
const publicModule = (m, host) => ({ id: m.id, name: m.name, short: m.short, group: m.group, icon: m.icon, desc: m.desc, repo: m.repo, webUrl: `http://${host}:${m.webPort}`, webPort: m.webPort, apiPort: m.apiPort });

/** Tạo phiên TAKI ONE + đăng nhập một lần vào 9 hệ, trả cookie. */
async function completeLogin(res, user) {
  const sid = randomBytes(24).toString("hex");
  sessions.set(sid, { email: user.email, expiresAt: Date.now() + SESSION_HOURS * 3600_000 });
  const results = await Promise.all(MODULES.map((m) => ssoModule(user, m)));
  const cookies = [`${COOKIE}=${sign(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`, ...results.flatMap((r) => r.cookies)];
  return send(res, 200, { data: { user: { email: user.email, name: user.name, role: user.role }, sso: results.map(({ cookies: _c, ...r }) => r) } }, { "set-cookie": cookies });
}
/**
 * Đăng nhập demo một chạm: chỉ khi mở TAKI ONE ngay trên máy này (kết nối loopback và Host là 127.0.0.1/localhost,
 * chống DNS rebinding), và .env không đặt TAKI_ONE_DEMO_LOGIN=0. Mật khẩu không bao giờ gửi xuống trình duyệt.
 */
function demoAllowed(req) {
  if (process.env.TAKI_ONE_DEMO_LOGIN === "0") return false;
  const ip = req.socket.remoteAddress ?? "";
  const loop = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  const host = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return loop && ["127.0.0.1", "localhost", "::1"].includes(host);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const path = url.pathname;
      const hostname = (req.headers.host ?? `${HOST}:${SHELL_PORT}`).split(":")[0];

      if (path === "/api/one/health") return send(res, 200, { data: { ok: true, configured: SECRET.length >= 32, users: USERS.length } });

      if (path === "/api/one/demo-accounts") {
        if (!demoAllowed(req) || SECRET.length < 32) return send(res, 200, { data: { enabled: false, accounts: [] } });
        return send(res, 200, { data: { enabled: true, accounts: USERS.filter((u) => u.status === "active").map((u) => ({ email: u.email, name: u.name, role: u.role })) } });
      }
      if (path === "/api/one/demo-login" && req.method === "POST") {
        if (!sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        if (!demoAllowed(req)) return send(res, 403, { error: "DEMO_DISABLED", message: "Đăng nhập một chạm chỉ dùng được ngay trên máy chạy TAKI ONE." });
        if (SECRET.length < 32) return send(res, 503, { error: "NOT_CONFIGURED", message: "Chưa chạy npm run setup (thiếu TAKI_ONE_SECRET)." });
        const email = String((await readJson(req)).email ?? "").trim().toLowerCase();
        const user = USERS.find((u) => u.email === email && u.status === "active");
        if (!user) return send(res, 404, { error: "NOT_FOUND", message: "Không có tài khoản này." });
        return completeLogin(res, user);
      }

      if (path === "/api/one/login" && req.method === "POST") {
        if (!sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        if (SECRET.length < 32) return send(res, 503, { error: "NOT_CONFIGURED", message: "Chưa chạy npm run setup (thiếu TAKI_ONE_SECRET)." });
        const ip = req.socket.remoteAddress ?? "?";
        if (rateLimited(ip)) return send(res, 429, { error: "RATE_LIMITED", message: "Sai quá nhiều lần, thử lại sau 10 phút." });
        const body = await readJson(req);
        const email = String(body.email ?? "").trim().toLowerCase();
        const user = USERS.find((u) => u.email === email);
        const ok = verifyPassword(String(body.password ?? ""), user?.passwordHash);
        if (!user || !ok || user.status !== "active") {
          attempts.get(ip).push(Date.now());
          return send(res, 401, { error: "AUTH_FAILED", message: "Email hoặc mật khẩu không đúng." });
        }
        return completeLogin(res, user);
      }

      const session = readSession(req);
      if (path.startsWith("/api/one/") && !session) return send(res, 401, { error: "AUTH_REQUIRED" });

      if (path === "/api/one/me") return send(res, 200, { data: { user: { email: session.user.email, name: session.user.name, role: session.user.role }, accounts: Object.fromEntries(MODULES.map((m) => [m.id, appEmailFor(session.user, m.id)])) } });
      if (path === "/api/one/modules") return send(res, 200, { data: MODULES.map((m) => publicModule(m, hostname)) });
      if (path === "/api/one/summary") return send(res, 200, { data: await summaries(session.user), generatedAt: new Date().toISOString() });
      if (path === "/api/one/status") return send(res, 200, { data: await health() });
      if (path === "/api/one/approvals") return send(res, 200, { data: await approvals(session.user) });
      if (path === "/api/one/history") return send(res, 200, { data: readHistory() });
      if (path === "/api/one/finance") return send(res, 200, { data: await finance(session.user) });

      /* ----- Trợ lý AI + bộ não + góp ý ----- */
      if (path.startsWith("/api/one/ai/") || path.startsWith("/api/one/brain") || path.startsWith("/api/one/feedback")) {
        const { brain: B, feedback: F } = services();
        const u = session.user, write = req.method !== "GET";
        if (write && !sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        const manageOnly = () => { if (!canManage(u)) throw Object.assign(new Error("Chỉ quản trị TAKI ONE được làm thao tác này"), { status: 403 }); };
        try {
          if (path === "/api/one/ai/ask" && req.method === "POST") {
            const b = await readJson(req);
            const live = await liveContext(u);
            return send(res, 200, { data: await B.ask(u, { question: b.question, page: String(b.page ?? "").slice(0, 300), history: Array.isArray(b.history) ? b.history : [], liveMetrics: live.metrics, approvalsLine: live.approvalsLine }) });
          }
          if (path === "/api/one/ai/vote" && req.method === "POST") return send(res, 200, { data: B.vote(u, await readJson(req)) });
          if (path === "/api/one/ai/stats") return send(res, 200, { data: B.aiStats() });
          if (path === "/api/one/brain" && req.method === "GET") return send(res, 200, { data: { ...B.stats(), canManage: canManage(u) } });
          if (path === "/api/one/brain/sync" && req.method === "POST") { manageOnly(); return send(res, 200, { data: await B.sync(u) }); }
          if (path === "/api/one/brain/upload" && req.method === "POST") { manageOnly(); return send(res, 200, { data: B.upload(u, await readJson(req)) }); }
          if (path === "/api/one/brain/archive" && req.method === "POST") { manageOnly(); return send(res, 200, { data: { archived: B.archiveUpload(String((await readJson(req)).group ?? "")) } }); }
          if (path === "/api/one/brain/lesson" && req.method === "POST") { manageOnly(); const b = await readJson(req); return send(res, 200, { data: B.decideLesson(u, String(b.id ?? ""), b.status, b.correction) }); }
          if (path === "/api/one/feedback" && req.method === "GET") return send(res, 200, { data: { items: F.list(), stats: F.stats(), kinds: FB_KINDS, statuses: FB_STATUS, canManage: canManage(u) } });
          if (path === "/api/one/feedback" && req.method === "POST") return send(res, 200, { data: F.add(u, await readJson(req)) });
          if (path === "/api/one/feedback/move" && req.method === "POST") { manageOnly(); const b = await readJson(req); return send(res, 200, { data: F.move(u, String(b.id ?? ""), b.status, b.note) }); }
          return send(res, 404, { error: "NOT_FOUND" });
        } catch (e) {
          return send(res, e.status ?? 500, { error: e.status ? "BAD_REQUEST" : "SERVER_ERROR", message: e.message });
        }
      }

      if (path.startsWith("/api/one/sso/") && req.method === "POST") {
        if (!sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        const m = moduleById(path.split("/").pop());
        if (!m) return send(res, 404, { error: "NOT_FOUND" });
        const r = await ssoModule(session.user, m);
        return send(res, r.ok ? 200 : 502, { data: { ...r, cookies: undefined } }, r.cookies.length ? { "set-cookie": r.cookies } : {});
      }

      if (path === "/api/one/logout" && req.method === "POST") {
        if (!sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        const browserCookies = parseCookies(req.headers.cookie);
        await Promise.all(
          MODULES.map((m) => {
            const v = browserCookies[m.cookie];
            if (!v) return null;
            return callApp(m.apiPort, { method: "POST", path: m.logoutPath ?? "/api/v1/auth/logout", headers: { cookie: `${m.cookie}=${encodeURIComponent(v)}`, origin: `http://${hostname}:${m.webPort}`, ...(m.logoutHeaders ?? {}) }, body: {} });
          })
        );
        sessions.delete(session.sid);
        cache.delete(session.user.email);
        approvalCache.delete(session.user.email);
        return send(res, 200, { data: { ok: true } }, { "set-cookie": [expireCookie(COOKIE), ...MODULES.map((m) => expireCookie(m.cookie))] });
      }

      if (path.startsWith("/api/")) return send(res, 404, { error: "NOT_FOUND" });

      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "METHOD_NOT_ALLOWED" });
      if (path.startsWith("/design/") && serveStatic(res, join(ROOT, "design"), path.slice("/design/".length))) return;
      if (path !== "/" && serveStatic(res, join(ROOT, "public"), path.slice(1))) return;
      // SPA: mọi đường dẫn còn lại trả index.html (định tuyến bằng hash)
      serveStatic(res, join(ROOT, "public"), "index.html");
    } catch (e) {
      send(res, e.status ?? 500, { error: e.status ? "BAD_REQUEST" : "INTERNAL", message: e.status ? e.message : "Lỗi máy chủ TAKI ONE" });
      if (!e.status) console.error(e);
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createServer().listen(SHELL_PORT, HOST, () => {
    console.log(`TAKI ONE ready · http://${HOST}:${SHELL_PORT} · ${USERS.length} tài khoản · cầu nối ${SECRET.length >= 32 ? "đã cấu hình" : "CHƯA cấu hình (npm run setup)"}`);
  });
}
