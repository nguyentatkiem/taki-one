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
import { createHub } from "./hub.mjs";
import { createNotifier } from "./notify.mjs";
import { createSessionStore, otpauthUrl, totpSecret, verifyTotp } from "./auth.mjs";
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
function saveUsers() {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(USERS_FILE, JSON.stringify({ users: USERS }, null, 2), { mode: 0o600 });
}
const ROLES = { owner: "CEO · Chủ sở hữu", admin: "Quản trị", manager: "Quản lý", member: "Nhân viên" };
const publicUser = (u) => ({ email: u.email, name: u.name, role: u.role, roleLabel: ROLES[u.role] ?? u.role, status: u.status, title: u.title ?? null, map: u.map ?? {}, twoFactor: Boolean(u.totp?.enabled), createdAt: u.createdAt ?? null });
const tempPassword = () => randomBytes(9).toString("base64url");

/** Email dùng ở từng app cho một người dùng TAKI ONE: riêng (users.json → map) rồi tới mặc định config/sso-map.json. */
function appEmailFor(user, moduleId) {
  return user.map?.[moduleId] ?? SSO_MAP.default?.[moduleId] ?? null;
}

/* ---------- Phiên ---------- */

const sessions = createSessionStore(DATA); // lưu ra .data/sessions.json (băm mã phiên), khởi động lại không mất phiên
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
let brain, feedback, hub;
export function getHub() {
  hub ??= createHub({ dataDir: DATA, secret: SECRET, modules: MODULES, callApp, emailFor: (id) => SSO_MAP.integration?.[id] ?? SSO_MAP.default?.[id] ?? null, onDelivered: (d) => notifyHook?.("event", d) });
  return hub;
}
let notifier;
function getNotifier() {
  notifier ??= createNotifier({
    dataDir: DATA,
    getContext: async () => {
      const owner = USERS.find((u) => u.role === "owner" && u.status === "active") ?? USERS[0];
      const [summ, ap, fin] = await Promise.all([summaries(owner).catch(() => []), approvals(owner).catch(() => null), finance(owner).catch(() => null)]);
      const fbOpen = services().feedback.stats();
      return { summaries: summ, approvals: ap, finance: fin, feedback: { open: (fbOpen.byStatus.new ?? 0) + (fbOpen.byStatus.doing ?? 0) }, today: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join("/") };
    }
  });
  return notifier;
}
const notifyHook = (kind, d) => { if (kind === "event") getNotifier().onEvent(d).catch(() => {}); };
function searchToken(id) { return createHmac("sha256", SECRET).update(`search:${id}`).digest("hex"); }
async function searchAll(user, q) {
  const lists = await Promise.all(MODULES.map(async (m) => {
    const email = appEmailFor(user, m.id);
    const r = await callApp(m.apiPort, { path: `/api/taki/v1/search?q=${encodeURIComponent(q)}&limit=6`, headers: { authorization: `Bearer ${searchToken(m.id)}`, ...(email ? { "x-taki-one-email": email } : {}) }, timeoutMs: 2500 });
    if (r.status !== 200 || !Array.isArray(r.body?.items)) return { id: m.id, items: [], error: r.status === 404 ? null : r.status ? `HTTP ${r.status}` : "Ngoại tuyến" };
    const okPath = (p) => typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && p.length <= 300;
    return { id: m.id, items: r.body.items.slice(0, 6).filter((i) => i && typeof i.title === "string" && okPath(i.path)).map((i) => ({ type: String(i.type ?? "").slice(0, 40), title: i.title.slice(0, 160), subtitle: typeof i.subtitle === "string" ? i.subtitle.slice(0, 160) : "", path: i.path })) };
  }));
  return lists;
}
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

/** Khi chạy sau HTTPS (máy chủ thật): TAKI_ONE_SECURE_COOKIE=1 thêm cờ Secure cho mọi cookie phiên. */
const secureCookies = (list) => (process.env.TAKI_ONE_SECURE_COOKIE === "1" ? list.map((c) => (/;\s*Secure/i.test(c) ? c : `${c}; Secure`)) : list);
function send(res, status, body, headers = {}) {
  if (headers["set-cookie"]) headers = { ...headers, "set-cookie": secureCookies([].concat(headers["set-cookie"])) };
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
        return send(res, 200, { data: { enabled: true, accounts: USERS.filter((u) => u.status === "active" && !u.totp?.enabled).map((u) => ({ email: u.email, name: u.name, role: u.role, roleLabel: ROLES[u.role] ?? u.role, title: u.title ?? null })) } });
      }
      if (path === "/api/one/demo-login" && req.method === "POST") {
        if (!sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        if (!demoAllowed(req)) return send(res, 403, { error: "DEMO_DISABLED", message: "Đăng nhập một chạm chỉ dùng được ngay trên máy chạy TAKI ONE." });
        if (SECRET.length < 32) return send(res, 503, { error: "NOT_CONFIGURED", message: "Chưa chạy npm run setup (thiếu TAKI_ONE_SECRET)." });
        const email = String((await readJson(req)).email ?? "").trim().toLowerCase();
        const user = USERS.find((u) => u.email === email && u.status === "active");
        if (!user) return send(res, 404, { error: "NOT_FOUND", message: "Không có tài khoản này." });
        if (user.totp?.enabled) return send(res, 403, { error: "TOTP_REQUIRED", message: "Tài khoản đã bật xác thực 2 lớp, hãy đăng nhập bằng mật khẩu và mã." });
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
        if (user.totp?.enabled) {
          if (!body.code) return send(res, 401, { error: "TOTP_REQUIRED", message: "Nhập mã 6 số trong ứng dụng xác thực." });
          if (!verifyTotp(user.totp.secret, body.code)) { attempts.get(ip).push(Date.now()); return send(res, 401, { error: "TOTP_INVALID", message: "Mã xác thực không đúng hoặc đã hết hạn." }); }
        }
        return completeLogin(res, user);
      }

      const session = readSession(req);
      if (path.startsWith("/api/one/") && !session) return send(res, 401, { error: "AUTH_REQUIRED" });

      if (path === "/api/one/me") return send(res, 200, { data: { user: { email: session.user.email, name: session.user.name, role: session.user.role, roleLabel: ROLES[session.user.role] ?? session.user.role, twoFactor: Boolean(session.user.totp?.enabled), canManage: canManage(session.user), mustChangePassword: Boolean(session.user.mustChangePassword) }, accounts: Object.fromEntries(MODULES.map((m) => [m.id, appEmailFor(session.user, m.id)])) } });
      if (path === "/api/one/modules") return send(res, 200, { data: MODULES.map((m) => publicModule(m, hostname)) });
      if (path === "/api/one/summary") return send(res, 200, { data: await summaries(session.user), generatedAt: new Date().toISOString() });
      if (path === "/api/one/status") return send(res, 200, { data: await health() });
      if (path === "/api/one/approvals") return send(res, 200, { data: await approvals(session.user) });
      if (path === "/api/one/history") return send(res, 200, { data: readHistory() });
      if (path === "/api/one/finance") return send(res, 200, { data: await finance(session.user) });

      if (path === "/api/one/search") {
        const q = String(url.searchParams.get("q") ?? "").trim().slice(0, 100);
        return send(res, 200, { data: q.length < 2 ? [] : await searchAll(session.user, q) });
      }
      if (path.startsWith("/api/one/notify")) {
        if (!canManage(session.user)) return send(res, 403, { error: "FORBIDDEN", message: "Chỉ quản trị cấu hình thông báo." });
        if (req.method !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        const N = getNotifier();
        if (path === "/api/one/notify" && req.method === "GET") return send(res, 200, { data: N.settings() });
        if (path === "/api/one/notify/preview") return send(res, 200, { data: { text: await N.composeBrief() } });
        if (path === "/api/one/notify/settings" && req.method === "POST") return send(res, 200, { data: N.update(await readJson(req)) });
        if (path === "/api/one/notify/test" && req.method === "POST") { const r = await N.send(await N.composeBrief()); return send(res, r.ok ? 200 : 400, r.ok ? { data: r } : { error: "NOTIFY_FAILED", message: r.error }); }
        return send(res, 404, { error: "NOT_FOUND" });
      }
      if (path.startsWith("/api/one/events")) {
        if (!canManage(session.user)) return send(res, 403, { error: "FORBIDDEN", message: "Chỉ quản trị xem được trạm liên thông." });
        if (req.method !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        try {
          if (path === "/api/one/events" && req.method === "GET") return send(res, 200, { data: getHub().status() });
          if (path === "/api/one/events/run" && req.method === "POST") { await getHub().tick(); return send(res, 200, { data: getHub().status() }); }
          if (path === "/api/one/events/retry" && req.method === "POST") { const b = await readJson(req); return send(res, 200, { data: await getHub().retry(String(b.eventId ?? ""), String(b.to ?? "")) }); }
        } catch (e) { return send(res, e.status ?? 500, { error: "BAD_REQUEST", message: e.message }); }
        return send(res, 404, { error: "NOT_FOUND" });
      }

      /* ----- Người dùng, mật khẩu, xác thực 2 lớp ----- */
      if (path.startsWith("/api/one/users") || path.startsWith("/api/one/me/")) {
        const u = session.user;
        if (req.method !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "ORIGIN_DENIED" });
        const fail = (status, message) => send(res, status, { error: "BAD_REQUEST", message });
        if (path === "/api/one/me/password" && req.method === "POST") {
          const b = await readJson(req);
          if (!verifyPassword(String(b.oldPassword ?? ""), u.passwordHash)) return fail(400, "Mật khẩu hiện tại không đúng.");
          if (String(b.newPassword ?? "").length < 10) return fail(400, "Mật khẩu mới cần ít nhất 10 ký tự.");
          u.passwordHash = hashPassword(String(b.newPassword)); u.mustChangePassword = false; saveUsers();
          sessions.dropUser(u.email); sessions.set(session.sid, { email: u.email, expiresAt: Date.now() + SESSION_HOURS * 3600_000 });
          return send(res, 200, { data: { ok: true } });
        }
        if (path === "/api/one/me/2fa/setup" && req.method === "POST") {
          if (u.totp?.enabled) return fail(400, "Đã bật xác thực 2 lớp.");
          u.totp = { secret: totpSecret(), enabled: false }; saveUsers();
          return send(res, 200, { data: { secret: u.totp.secret, otpauth: otpauthUrl(u.totp.secret, u.email) } });
        }
        if (path === "/api/one/me/2fa/enable" && req.method === "POST") {
          if (!u.totp?.secret || !verifyTotp(u.totp.secret, (await readJson(req)).code)) return fail(400, "Mã không đúng. Kiểm tra giờ trên điện thoại và thử mã mới.");
          u.totp.enabled = true; saveUsers();
          return send(res, 200, { data: { ok: true } });
        }
        if (path === "/api/one/me/2fa/disable" && req.method === "POST") {
          if (!u.totp?.enabled || !verifyTotp(u.totp.secret, (await readJson(req)).code)) return fail(400, "Mã không đúng.");
          delete u.totp; saveUsers();
          return send(res, 200, { data: { ok: true } });
        }
        if (!canManage(u)) return send(res, 403, { error: "FORBIDDEN", message: "Chỉ quản trị TAKI ONE được quản lý người dùng." });
        if (path === "/api/one/users" && req.method === "GET") return send(res, 200, { data: { users: USERS.map(publicUser), roles: ROLES, defaults: SSO_MAP.default, modules: MODULES.map((m) => ({ id: m.id, short: m.short })) } });
        const b = req.method === "POST" ? await readJson(req) : {};
        const cleanMap = (m) => Object.fromEntries(Object.entries(m && typeof m === "object" ? m : {}).filter(([k, v]) => moduleById(k) && typeof v === "string" && /^[^\s@]+@[^\s@]+$/.test(v.trim())).map(([k, v]) => [k, v.trim().toLowerCase()]));
        if (path === "/api/one/users" && req.method === "POST") {
          const email = String(b.email ?? "").trim().toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, "Email không hợp lệ.");
          if (USERS.some((x) => x.email === email)) return fail(400, "Email đã có.");
          if (!ROLES[b.role] || (b.role === "owner" && u.role !== "owner")) return fail(400, "Vai trò không hợp lệ.");
          const pw = tempPassword();
          USERS.push({ email, name: String(b.name ?? "").trim().slice(0, 80) || email, title: String(b.title ?? "").trim().slice(0, 80) || null, role: b.role, passwordHash: hashPassword(pw), status: "active", map: cleanMap(b.map), mustChangePassword: true, createdAt: new Date().toISOString(), createdBy: u.email });
          saveUsers();
          return send(res, 200, { data: { user: publicUser(USERS.at(-1)), tempPassword: pw } });
        }
        const target = USERS.find((x) => x.email === String(b.email ?? "").trim().toLowerCase());
        if (!target) return fail(404, "Không thấy người dùng.");
        const owners = USERS.filter((x) => x.role === "owner" && x.status === "active");
        if (path === "/api/one/users/update" && req.method === "POST") {
          if (target.role === "owner" && u.role !== "owner") return fail(403, "Chỉ chủ sở hữu được sửa tài khoản chủ sở hữu.");
          if (b.role !== undefined) { if (!ROLES[b.role] || (b.role === "owner" && u.role !== "owner")) return fail(400, "Vai trò không hợp lệ."); if (target.role === "owner" && b.role !== "owner" && owners.length <= 1) return fail(400, "Phải còn ít nhất một chủ sở hữu."); target.role = b.role; }
          if (b.status !== undefined) { if (!["active", "disabled"].includes(b.status)) return fail(400, "Trạng thái không hợp lệ."); if (target.email === u.email && b.status === "disabled") return fail(400, "Không tự khoá chính mình."); if (target.role === "owner" && b.status === "disabled" && owners.length <= 1) return fail(400, "Phải còn ít nhất một chủ sở hữu."); target.status = b.status; if (b.status === "disabled") sessions.dropUser(target.email); }
          if (b.name !== undefined) target.name = String(b.name).trim().slice(0, 80) || target.name;
          if (b.title !== undefined) target.title = String(b.title).trim().slice(0, 80) || null;
          if (b.map !== undefined) target.map = cleanMap(b.map);
          saveUsers();
          cache.delete(target.email); approvalCache.delete(target.email);
          return send(res, 200, { data: { user: publicUser(target) } });
        }
        if (path === "/api/one/users/reset-password" && req.method === "POST") {
          if (target.role === "owner" && u.role !== "owner") return fail(403, "Chỉ chủ sở hữu được đặt lại mật khẩu chủ sở hữu.");
          const pw = tempPassword();
          target.passwordHash = hashPassword(pw); target.mustChangePassword = true; delete target.totp; saveUsers(); sessions.dropUser(target.email);
          return send(res, 200, { data: { tempPassword: pw } });
        }
        return send(res, 404, { error: "NOT_FOUND" });
      }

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
          if (path === "/api/one/ai/stream" && req.method === "POST") {
            const b = await readJson(req);
            const live = await liveContext(u);
            res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
            const out = await B.ask(u, { question: b.question, page: String(b.page ?? "").slice(0, 300), history: Array.isArray(b.history) ? b.history : [], liveMetrics: live.metrics, approvalsLine: live.approvalsLine, onDelta: (t) => res.write(JSON.stringify({ t: "delta", text: t }) + "\n") });
            res.end(JSON.stringify({ t: "done", ...out }) + "\n");
            return;
          }
          if (path === "/api/one/ai/history" && req.method === "GET") return send(res, 200, { data: B.chatHistory(u).slice(-20) });
          if (path === "/api/one/ai/history/clear" && req.method === "POST") { B.clearChat(u); return send(res, 200, { data: { ok: true } }); }
          if (path === "/api/one/ai/draft/task" && req.method === "POST") {
            const b = await readJson(req);
            const title = String(b.title ?? "").trim().slice(0, 120);
            if (!title) throw Object.assign(new Error("Bản nháp thiếu tiêu đề"), { status: 400 });
            const ws = MODULES.find((m) => m.id === "workspace"), email = appEmailFor(u, "workspace");
            const r = await callApp(ws.apiPort, { method: "POST", path: "/api/taki/v1/actions/task", headers: { authorization: `Bearer ${createHmac("sha256", SECRET).update("actions:workspace").digest("hex")}`, "idempotency-key": String(b.key ?? "").slice(0, 80) || randomBytes(12).toString("hex"), ...(email ? { "x-taki-one-email": email } : {}) }, body: { title, description: String(b.description ?? "").slice(0, 4000), dueDate: /^\d{4}-\d{2}-\d{2}$/.test(b.dueDate ?? "") ? b.dueDate : null, assigneeEmail: null, source: "TAKI ONE · Trợ lý" }, timeoutMs: 10_000 });
            if (r.status !== 200 || !r.body?.ok) throw Object.assign(new Error(r.status === 404 ? "Workspace chưa có API tạo việc" : r.body?.message ?? r.body?.error ?? `Workspace trả HTTP ${r.status}`), { status: 502 });
            return send(res, 200, { data: { id: r.body.id, path: r.body.path, account: email } });
          }
          if (path === "/api/one/ai/vote" && req.method === "POST") return send(res, 200, { data: B.vote(u, await readJson(req)) });
          if (path === "/api/one/ai/stats") return send(res, 200, { data: B.aiStats() });
          if (path === "/api/one/brain" && req.method === "GET") return send(res, 200, { data: { ...B.stats(), canManage: canManage(u) } });
          if (path === "/api/one/brain/sync" && req.method === "POST") { manageOnly(); return send(res, 200, { data: await B.sync(u) }); }
          if (path === "/api/one/brain/upload" && req.method === "POST") { manageOnly(); return send(res, 200, { data: B.upload(u, await readJson(req)) }); }
          if (path === "/api/one/brain/archive" && req.method === "POST") { manageOnly(); return send(res, 200, { data: { archived: B.archiveUpload(String((await readJson(req)).group ?? "")) } }); }
          if (path === "/api/one/brain/lesson" && req.method === "POST") { manageOnly(); const b = await readJson(req); return send(res, 200, { data: B.decideLesson(u, String(b.id ?? ""), b.status, b.correction) }); }
          if (path === "/api/one/feedback" && req.method === "GET") return send(res, 200, { data: { items: F.list(), stats: F.stats(), kinds: FB_KINDS, statuses: FB_STATUS, canManage: canManage(u) } });
          if (path === "/api/one/feedback" && req.method === "POST") { const it = F.add(u, await readJson(req)); getNotifier().onFeedback(it).catch(() => {}); return send(res, 200, { data: it }); }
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
    if (SECRET.length >= 32) { getHub().start(); getNotifier().start(); }
    console.log(`TAKI ONE ready · http://${HOST}:${SHELL_PORT} · ${USERS.length} tài khoản · cầu nối ${SECRET.length >= 32 ? "đã cấu hình" : "CHƯA cấu hình (npm run setup)"}`);
  });
}
